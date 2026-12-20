import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CORRODE_TIDE_ABYSS_FILL,
  drawCorrodeTideOverlay,
  drawDungeonTile,
  drawDungeonViewport,
  drawPlayerToken,
  disposeTileCaches,
  traceCorrodeTideCornerTicks,
  traceCorrodeTideSurgeRim,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';
import { FLOOR_THEMES, getFloorMinimapPalette } from '../src/render/floorThemes';
import { PALETTE, withAlpha } from '../src/render/palette';

interface RecordedOp {
  readonly op: string;
  readonly style?: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly lineCap?: CanvasLineCap;
  readonly xs?: readonly number[];
  readonly ys?: readonly number[];
  readonly segments?: readonly (readonly [number, number, number, number])[];
  readonly rects?: readonly (readonly [number, number, number, number])[];
}

function createOpRecorder(opts?: { readonly throwOnFill?: boolean }) {
  const ops: RecordedOp[] = [];
  const gradStops: string[] = [];
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let globalAlpha = 1;
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let pendingXs: number[] = [];
  let pendingYs: number[] = [];
  let pendingSegments: Array<readonly [number, number, number, number]> = [];
  let pendingRects: Array<readonly [number, number, number, number]> = [];
  let curX = 0;
  let curY = 0;
  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    globalAlpha: number;
    globalCompositeOperation: GlobalCompositeOperation;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
  }> = [];

  const ctx = {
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
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      globalCompositeOperation = v;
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
    save() {
      stack.push({ fillStyle, strokeStyle, lineWidth, globalAlpha, globalCompositeOperation, lineCap, lineJoin });
    },
    restore() {
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        globalAlpha = prev.globalAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
      }
    },
    beginPath() {
      pendingXs = [];
      pendingYs = [];
      pendingSegments = [];
      pendingRects = [];
    },
    closePath() {},
    clip() {},
    moveTo(x: number, y: number) {
      pendingXs.push(x);
      pendingYs.push(y);
      curX = x;
      curY = y;
    },
    lineTo(x: number, y: number) {
      pendingXs.push(x);
      pendingYs.push(y);
      pendingSegments.push([curX, curY, x, y]);
      curX = x;
      curY = y;
    },
    rect(x: number, y: number, w: number, h: number) {
      pendingXs.push(x, x + w);
      pendingYs.push(y, y + h);
      pendingRects.push([x, y, w, h]);
    },
    arc() {},
    ellipse() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    translate() {},
    scale() {},
    setLineDash() {},
    fillRect(x: number, y: number, w: number, h: number) {
      ops.push({ op: 'fillRect', style: String(fillStyle), alpha: globalAlpha, lineWidth, xs: [x, x + w], ys: [y, y + h] });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      ops.push({ op: 'strokeRect', style: String(strokeStyle), alpha: globalAlpha, lineWidth, xs: [x, x + w], ys: [y, y + h] });
    },
    fill() {
      if (opts?.throwOnFill === true) {
        throw new Error('simulated ctx.fill failure');
      }
      ops.push({ op: 'fill', style: String(fillStyle), alpha: globalAlpha, lineWidth, xs: [...pendingXs], ys: [...pendingYs] });
    },
    stroke() {
      ops.push({
        op: 'stroke',
        style: String(strokeStyle),
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        xs: [...pendingXs],
        ys: [...pendingYs],
        segments: [...pendingSegments],
        rects: [...pendingRects],
      });
    },
    createRadialGradient() {
      return {
        addColorStop(_offset: number, color: string) {
          gradStops.push(color);
        },
      };
    },
    createLinearGradient() {
      return {
        addColorStop(_offset: number, color: string) {
          gradStops.push(color);
        },
      };
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, ops, gradStops, getSaveDepth: () => stack.length };
}

type Rgb = readonly [number, number, number];
type CvdMat = readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];

const CVD_MODES: readonly (readonly [string, CvdMat])[] = [
  ['Protanopia', [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]]],
  ['Deuteranopia', [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]]],
  ['Tritanopia', [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]]],
];

function hexToRgb(hex: string): Rgb {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}
function lin(c: number): number {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}
function rgbLum(rgb: Rgb): number {
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}
function simLum(rgb: Rgb, m: CvdMat): number {
  const lr = lin(rgb[0]);
  const lg = lin(rgb[1]);
  const lb = lin(rgb[2]);
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  const nr = clamp(m[0][0] * lr + m[0][1] * lg + m[0][2] * lb);
  const ng = clamp(m[1][0] * lr + m[1][1] * lg + m[1][2] * lb);
  const nb = clamp(m[2][0] * lr + m[2][1] * lg + m[2][2] * lb);
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}
function blendRgb(fg: Rgb, bg: Rgb, a: number): Rgb {
  return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)];
}
function cr(l1: number, l2: number): number {
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
function parseStyleColor(style: string, globalAlpha: number): { rgb: Rgb; alpha: number } {
  if (style.startsWith('#')) return { rgb: hexToRgb(style), alpha: globalAlpha };
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)$/.exec(style);
  if (m === null) throw new Error(`Unexpected style: ${style}`);
  return {
    rgb: [Number(m[1]), Number(m[2]), Number(m[3])],
    alpha: (m[4] !== undefined ? Number(m[4]) : 1) * globalAlpha,
  };
}

function buildEwDoorwayCells(fog: 'visible' | 'explored'): readonly DungeonRenderCell[] {
  return [
    { x: 0, y: 0, walkable: false, fog, marker: 'none', hasLantern: false },
    { x: 1, y: 0, walkable: false, fog, marker: 'none', hasLantern: false },
    { x: 2, y: 0, walkable: false, fog, marker: 'none', hasLantern: false },
    { x: 0, y: 1, walkable: true, fog, marker: 'none', hasLantern: false, isCorridor: false },
    { x: 1, y: 1, walkable: true, fog, marker: 'none', hasLantern: false, isCorridor: true },
    { x: 2, y: 1, walkable: true, fog, marker: 'none', hasLantern: false, isCorridor: false },
    { x: 0, y: 2, walkable: false, fog, marker: 'none', hasLantern: false },
    { x: 1, y: 2, walkable: false, fog, marker: 'none', hasLantern: false },
    { x: 2, y: 2, walkable: false, fog, marker: 'none', hasLantern: false },
  ];
}

afterEach(() => {
  disposeTileCaches();
});

describe('Commit 98 tiles.ts & floorThemes.ts polish (Audit a5978c61 #1/#2/#3, 9912cc3a P2, @mon-core R56-4 Part 1, 0358735e #1 P1)', () => {
  it('[a5978c61 #1 P1] 10-arg standalone drawCorrodeTideOverlay clears E/W doorway sills identically across explored/calm/warning/surge', () => {
    const mask = [false, false, false, false, true, false, false, false, false];
    const tileSize = 48;
    const minSafeX = tileSize + tileSize * 0.13;
    const maxSafeX = tileSize * 2 - tileSize * 0.13;

    for (const [fog, phase] of [
      ['explored', 'calm'],
      ['visible', 'calm'],
      ['visible', 'warning'],
      ['visible', 'surge'],
    ] as const) {
      const cells = buildEwDoorwayCells(fog);
      const rec = createOpRecorder();
      // Standard 10-arg standalone call (gridCells, cellLookup, allCells all omitted!)
      drawCorrodeTideOverlay(rec.ctx, { phase, floodedMask: mask }, 3, 3, cells, 0, 0, tileSize, FLOOR_THEMES[4], 0.25);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ops.length, `${fog}/${phase} must emit tide ops`).toBeGreaterThan(0);

      for (const op of rec.ops) {
        const xs = op.xs ?? [];
        const halfLw = op.op === 'stroke' ? op.lineWidth * 0.5 : 0;
        for (const x of xs) {
          expect(x - halfLw, `10-arg standalone ${fog}/${phase} must clear West doorway sill`).toBeGreaterThanOrEqual(minSafeX - 1e-6);
          expect(x + halfLw, `10-arg standalone ${fog}/${phase} must clear East doorway sill`).toBeLessThanOrEqual(maxSafeX + 1e-6);
        }
      }
    }
  });

  it('[a5978c61 #2 P1] 4F explored corrodeTide ticks clear WCAG 1.4.11 >= 3.0:1 across Normal + Machado P/D/T while staying strictly dimmer than calm < warning < surge', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const abyss = hexToRgb(p4.abyssBg);
    const fb = hexToRgb(p4.floorBase);
    const fw = hexToRgb(p4.floorWash);
    const expFb = blendRgb(abyss, fb, 0.5);
    const expFw = blendRgb(abyss, fw, 0.5);

    const expCell: DungeonRenderCell = { x: 0, y: 0, walkable: true, fog: 'explored', marker: 'none', hasLantern: false };
    const visCell: DungeonRenderCell = { x: 0, y: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: false };

    const expRec = createOpRecorder();
    drawCorrodeTideOverlay(expRec.ctx, { phase: 'calm', floodedMask: [true] }, 1, 1, [expCell], 0, 0, 48, FLOOR_THEMES[4], 0);
    const calmRec = createOpRecorder();
    drawCorrodeTideOverlay(calmRec.ctx, { phase: 'calm', floodedMask: [true] }, 1, 1, [visCell], 0, 0, 48, FLOOR_THEMES[4], 0);
    const warnTroughRec = createOpRecorder();
    drawCorrodeTideOverlay(
      warnTroughRec.ctx,
      { phase: 'warning', floodedMask: [true] },
      1,
      1,
      [visCell],
      0,
      0,
      48,
      FLOOR_THEMES[4],
      (3 * Math.PI) / (2 * 5.2),
    );

    const expOp = expRec.ops.find((o) => o.op === 'stroke');
    const calmOp = calmRec.ops.find((o) => o.op === 'stroke');
    const warnOp = warnTroughRec.ops.find((o) => o.op === 'stroke');
    expect(expOp).toBeDefined();
    expect(calmOp).toBeDefined();
    expect(warnOp).toBeDefined();

    const expC = parseStyleColor(expOp!.style!, expOp!.alpha);
    const calmC = parseStyleColor(calmOp!.style!, calmOp!.alpha);
    const warnC = parseStyleColor(warnOp!.style!, warnOp!.alpha);

    expect(expC.alpha).toBeLessThan(calmC.alpha);
    expect(calmC.alpha).toBeLessThan(warnC.alpha);

    for (const [label, ground] of [
      ['veiled floorBase', expFb],
      ['veiled floorWash', expFw],
    ] as const) {
      const comp = blendRgb(expC.rgb, ground, expC.alpha);
      expect(cr(rgbLum(comp), rgbLum(ground)), `4F explored tide vs ${label} [Normal]`).toBeGreaterThanOrEqual(3.0);
      for (const [mode, mat] of CVD_MODES) {
        expect(cr(simLum(comp, mat), simLum(ground, mat)), `4F explored tide vs ${label} [${mode}]`).toBeGreaterThanOrEqual(3.0);
      }
    }
  });

  it('[a5978c61 #3 P2] eliminates double-compositing of explored room seals and calm visible static room seals on flooded 4F tiles', () => {
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < 5; y += 1) {
      for (let x = 0; x < 5; x += 1) {
        const isWall = x === 0 || y === 0 || x === 4 || y === 4;
        const isExpSeal = x === 1 && y === 1;
        const isCalmSeal = x === 3 && y === 3;
        cells.push({
          x,
          y,
          walkable: !isWall,
          fog: isExpSeal ? 'explored' : 'visible',
          marker: isExpSeal ? 'sanctuary' : isCalmSeal ? 'relic' : 'none',
          hasLantern: false,
        });
      }
    }
    const floodedMask = new Array<boolean>(25).fill(false);
    floodedMask[1 * 5 + 1] = true; // explored sanctuary
    floodedMask[3 * 5 + 3] = true; // visible relic

    const makeView = (phase: 'calm' | 'warning' | 'surge'): DungeonRenderView => ({
      width: 5,
      height: 5,
      floor: 4,
      playerX: 2,
      playerY: 2,
      cells,
      corrodeTide: { phase, floodedMask },
    });

    // Direct canvas mode (no document): static pass + dynamic Pass 2a both emit onto rec.ops.
    // On 'calm': BOTH explored sanctuary seal and visible relic seal must draw ONCE (never double-composited!).
    const calmRec = createOpRecorder();
    drawDungeonViewport(calmRec.ctx, makeView('calm'), 400, 320, 0.2, { skipPlayerToken: true });
    const expSanctuaryStrokes = calmRec.ops.filter(
      (o) => o.op === 'stroke' && o.style === withAlpha(PALETTE.jadeBright, 0.48) && o.alpha < 0.9,
    );
    const visRelicStrokes = calmRec.ops.filter((o) => o.op === 'stroke' && o.style === PALETTE.jadeBright);
    expect(expSanctuaryStrokes, 'explored sanctuary seal on flooded tile must draw ONCE (0.78), never double-composited').toHaveLength(1);
    expect(expSanctuaryStrokes[0]!.alpha).toBeCloseTo(0.78, 4);
    expect(visRelicStrokes, 'visible static relic seal on calm flooded tile must draw ONCE, never double-composited').toHaveLength(1);

    // On 'surge': explored seal STILL draws ONCE (no wash on explored tiles), while visible relic seal re-stamps above surge wash!
    const surgeRec = createOpRecorder();
    drawDungeonViewport(surgeRec.ctx, makeView('surge'), 400, 320, 0.2, { skipPlayerToken: true });
    const surgeExpSanctuaryStrokes = surgeRec.ops.filter(
      (o) => o.op === 'stroke' && o.style === withAlpha(PALETTE.jadeBright, 0.48) && o.alpha < 0.9,
    );
    expect(surgeExpSanctuaryStrokes, 'explored sanctuary seal must stay single-pass even during surge').toHaveLength(1);
    const surgeWashIdx = surgeRec.ops.findIndex((o) => o.op === 'fill' && o.style === withAlpha(CORRODE_TIDE_ABYSS_FILL, 0.58));
    expect(surgeWashIdx).toBeGreaterThan(-1);
    expect(
      surgeRec.ops.slice(surgeWashIdx + 1).some((o) => o.op === 'stroke' && o.style === PALETTE.jadeBright),
      'visible relic seal must still re-stamp above surge flood wash',
    ).toBe(true);
  });

  it('[9912cc3a P2] guards corner ticks/brackets against opposite-sill inset inversion across explored/calm/warning', () => {
    const mask = [false, false, false, false, true, false, false, false, false];
    for (const tileSize of [1.5, 16] as const) {
      for (const [fog, phase] of [
        ['explored', 'calm'],
        ['visible', 'calm'],
        ['visible', 'warning'],
      ] as const) {
        const cells = buildEwDoorwayCells(fog);
        const rec = createOpRecorder();
        drawCorrodeTideOverlay(rec.ctx, { phase, floodedMask: mask }, 3, 3, cells, 0, 0, tileSize, FLOOR_THEMES[4], 0.25, cells, null);
        expect(rec.getSaveDepth()).toBe(0);
        const tx0 = tileSize;
        const tx1 = tileSize * 2;
        const ty0 = tileSize;
        const ty1 = tileSize * 2;
        for (const op of rec.ops) {
          if (op.op === 'stroke') {
            const xs = op.xs ?? [];
            const ys = op.ys ?? [];
            for (const x of xs) {
              expect(x, `tileSize=${tileSize} ${fog}/${phase} x within tile`).toBeGreaterThanOrEqual(tx0);
              expect(x, `tileSize=${tileSize} ${fog}/${phase} x within tile`).toBeLessThanOrEqual(tx1);
            }
            for (const y of ys) {
              expect(y, `tileSize=${tileSize} ${fog}/${phase} y within tile`).toBeGreaterThanOrEqual(ty0);
              expect(y, `tileSize=${tileSize} ${fog}/${phase} y within tile`).toBeLessThanOrEqual(ty1);
            }
            // Verify non-inverted corner ordering when 4 L-ticks (12 vertices) are emitted:
            // top-left corner x (idx 1) < top-right corner x (idx 4), top y (idx 1) < bottom y (idx 7).
            if (xs.length === 12 && ys.length === 12) {
              expect(xs[1]!, `tileSize=${tileSize} ${fog}/${phase} non-inverted x0 < x1`).toBeLessThan(xs[4]!);
              expect(ys[1]!, `tileSize=${tileSize} ${fog}/${phase} non-inverted y0 < y1`).toBeLessThan(ys[7]!);
            }
          }
        }
      }
    }

    // Structural guard parity with surge (rx1 > rx0 && ry1 > ry0):
    // explored & calm L-ticks guard with `if (x1 > x0 && y1 > y0)` (2 sites),
    // warning L-brackets guard with `if (bx1 > bx0 && by1 > by0)` (1 site).
    const src = readFileSync(resolve('src/render/tiles.ts'), 'utf8');
    const fnStart = src.indexOf('function drawCorrodeTideOverlayInternal');
    const fnEnd = src.indexOf('\nfunction ', fnStart + 1);
    const fnBody = src.slice(fnStart, fnEnd > fnStart ? fnEnd : src.length);
    expect(fnBody.match(/if \(x1 > x0 && y1 > y0\)/g)).toHaveLength(2);
    expect(fnBody.match(/if \(bx1 > bx0 && by1 > by0\)/g)).toHaveLength(1);
    expect(fnBody.match(/if \(rx1 > rx0 && ry1 > ry0\)/g)).toHaveLength(1);
  });

  it('[@mon-core R56-4 Part 1] drawFloorRoomSeal (exit/boss) & drawPlayerToken use ctx.globalAlpha + solid strokeStyle with 0 dynamic withAlpha churn across 200 timestamps', () => {
    // Warm up static cache constants & ctx-keyed gradient caches once before spying
    const rec = createOpRecorder();
    drawDungeonTile(rec.ctx, { floor: 5, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'exit', hasLantern: false }, 0, 0, 48, 0);
    drawDungeonTile(rec.ctx, { floor: 5, gridX: 3, gridY: 2, walkable: true, fog: 'visible', marker: 'boss', hasLantern: false }, 0, 0, 48, 0);
    drawPlayerToken(rec.ctx, 96, 96, 48, 0);

    const setSpy = vi.spyOn(Map.prototype, 'set');
    const seenRgba = new Set<string>();
    let firstFrameRgbaCount = 0;
    const seenPulsingAlphas = new Set<string>();
    try {
      for (let i = 1; i <= 200; i += 1) {
        const t = i * 0.0371;
        rec.ops.length = 0;
        rec.gradStops.length = 0;
        rec.ctx.globalAlpha = 0.85;
        drawDungeonTile(rec.ctx, { floor: 5, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'exit', hasLantern: false }, 0, 0, 48, t);
        drawDungeonTile(rec.ctx, { floor: 5, gridX: 3, gridY: 2, walkable: true, fog: 'visible', marker: 'boss', hasLantern: false }, 0, 0, 48, t);
        drawPlayerToken(rec.ctx, 96, 96, 48, t);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.globalAlpha).toBeCloseTo(0.85, 6);

        for (const op of rec.ops) {
          if (op.style !== undefined && op.style.startsWith('rgba(')) {
            seenRgba.add(op.style);
          }
          if (
            op.op === 'stroke' &&
            (op.style === PALETTE.amberBright || op.style === PALETTE.amberPrimary) &&
            op.alpha < 0.84
          ) {
            seenPulsingAlphas.add(op.alpha.toFixed(3));
          }
        }
        for (const stop of rec.gradStops) {
          if (stop.startsWith('rgba(')) {
            seenRgba.add(stop);
          }
        }
        if (i === 1) {
          firstFrameRgbaCount = seenRgba.size;
        }
      }
      expect(setSpy, '200 distinct animation timestamps on steady ctx must cause 0 Map.set writes').not.toHaveBeenCalled();
      expect(
        seenRgba.size,
        '200 distinct animation timestamps must produce 0 new rgba(...) strings beyond frame 1',
      ).toBe(firstFrameRgbaCount);
      expect(
        seenPulsingAlphas.size,
        'pulsing rings/crest/halo must modulate ctx.globalAlpha on solid strokeStyle',
      ).toBeGreaterThan(20);
    } finally {
      setSpy.mockRestore();
    }

    // Static source check: no dynamic pulse arithmetic inside withAlpha(...) in drawFloorRoomSeal / drawPlayerToken
    const src = readFileSync(resolve('src/render/tiles.ts'), 'utf8');
    expect(src).not.toMatch(/withAlpha\([^)]*\bpulse\b[^)]*\)/);
  });

  it('[0358735e #1 P1] 2F-5F minimap wallVisible & floorVisible clear foeOchre >= 3.0:1 (Normal & Deutan) and widen floorVisible/floorExplored >= 1.125 while preserving all contrast invariants & Floor 1 PALETTE lock', () => {
    const f1 = getFloorMinimapPalette(1);
    expect(f1).toEqual({
      bg: PALETTE.bgAbyss,
      wallVisible: PALETTE.inkWash,
      wallExplored: PALETTE.inkMid,
      floorVisible: PALETTE.bgPanel,
      floorExplored: PALETTE.bgIndigo,
      wallRim: PALETTE.textMuted,
      wallRimExplored: withAlpha(PALETTE.textMuted, 0.88),
      floorLantern: withAlpha(PALETTE.amberPrimary, 0.09),
    });

    const deutanMat = CVD_MODES.find(([name]) => name === 'Deuteranopia')![1];
    const foeRgb = hexToRgb(PALETTE.foeOchre);
    const dangerRgb = hexToRgb(PALETTE.dangerCoral);
    const amberRgb = hexToRgb(PALETTE.amberBright);
    const jadeRgb = hexToRgb(PALETTE.jadeBright);

    for (const floor of [2, 3, 4, 5] as const) {
      const mm = getFloorMinimapPalette(floor);
      const bgRgb = hexToRgb(mm.bg);
      const feRgb = hexToRgb(mm.floorExplored);
      const fvRgb = hexToRgb(mm.floorVisible);
      const weRgb = hexToRgb(mm.wallExplored);
      const wvRgb = hexToRgb(mm.wallVisible);
      const rimRgb = hexToRgb(mm.wallRim);

      expect(cr(rgbLum(foeRgb), rgbLum(wvRgb)), `${floor}F CR(foeOchre, wallVisible) [Normal]`).toBeGreaterThanOrEqual(3.0);
      expect(cr(simLum(foeRgb, deutanMat), simLum(wvRgb, deutanMat)), `${floor}F CR(foeOchre, wallVisible) [Deutan]`).toBeGreaterThanOrEqual(3.0);
      expect(cr(rgbLum(dangerRgb), rgbLum(wvRgb)), `${floor}F CR(dangerCoral, wallVisible) [Normal]`).toBeGreaterThanOrEqual(3.3);
      expect(cr(rgbLum(fvRgb), rgbLum(feRgb)), `${floor}F CR(floorVisible, floorExplored)`).toBeGreaterThanOrEqual(1.125);
      expect(cr(rgbLum(feRgb), rgbLum(bgRgb)), `${floor}F CR(floorExplored, bg) [Normal]`).toBeGreaterThanOrEqual(1.18);
      for (const [mode, mat] of CVD_MODES) {
        expect(cr(simLum(feRgb, mat), simLum(bgRgb, mat)), `${floor}F CR(floorExplored, bg) [${mode}]`).toBeGreaterThanOrEqual(1.18);
      }
      expect(cr(rgbLum(weRgb), rgbLum(feRgb)), `${floor}F CR(wallExplored, floorExplored)`).toBeGreaterThanOrEqual(1.45);
      expect(cr(rgbLum(wvRgb), rgbLum(fvRgb)), `${floor}F CR(wallVisible, floorVisible)`).toBeGreaterThanOrEqual(1.65);
      expect(cr(rgbLum(rimRgb), rgbLum(wvRgb)), `${floor}F CR(wallRim, wallVisible)`).toBeGreaterThanOrEqual(4.0);
      expect(cr(rgbLum(rimRgb), rgbLum(fvRgb)), `${floor}F CR(wallRim, floorVisible)`).toBeGreaterThanOrEqual(5.5);

      const rimExpOnWall = blendRgb(rimRgb, weRgb, 0.72);
      const rimExpOnFloor = blendRgb(rimRgb, feRgb, 0.72);
      expect(cr(rgbLum(rimExpOnWall), rgbLum(weRgb)), `${floor}F wallRimExplored over wallExplored [Normal]`).toBeGreaterThanOrEqual(3.0);
      expect(cr(rgbLum(rimExpOnFloor), rgbLum(weRgb)), `${floor}F wallRimExplored over floorExplored vs wallExplored [Normal]`).toBeGreaterThanOrEqual(3.0);
      for (const [mode, mat] of CVD_MODES) {
        expect(cr(simLum(rimExpOnWall, mat), simLum(weRgb, mat)), `${floor}F wallRimExplored over wallExplored [${mode}]`).toBeGreaterThanOrEqual(3.0);
        expect(cr(simLum(rimExpOnFloor, mat), simLum(weRgb, mat)), `${floor}F wallRimExplored over floorExplored vs wallExplored [${mode}]`).toBeGreaterThanOrEqual(3.0);
      }

      for (const [fgName, fgRgb] of [
        ['amberBright', amberRgb],
        ['jadeBright', jadeRgb],
      ] as const) {
        for (const [bgName, groundRgb] of [
          ['wallVisible', wvRgb],
          ['floorVisible', fvRgb],
        ] as const) {
          expect(cr(rgbLum(fgRgb), rgbLum(groundRgb)), `${floor}F CR(${fgName}, ${bgName}) [Normal]`).toBeGreaterThanOrEqual(4.5);
          for (const [mode, mat] of CVD_MODES) {
            expect(cr(simLum(fgRgb, mat), simLum(groundRgb, mat)), `${floor}F CR(${fgName}, ${bgName}) [${mode}]`).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });

  it('[43eced51 #1 P1] drawLanternLightPool radial-gradient fallback (when getLanternGlowSprite() is null) uses constant stops + ctx.globalAlpha with 0 dynamic rgba churn across 20 frames and exception-safe save/restore', () => {
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < 5; y += 1) {
      for (let x = 0; x < 5; x += 1) {
        const isWall = x === 0 || y === 0 || x === 4 || y === 4;
        cells.push({
          x,
          y,
          walkable: !isWall,
          fog: 'visible',
          marker: 'none',
          hasLantern: (x === 1 && y === 1) || (x === 2 && y === 0),
        });
      }
    }
    const view: DungeonRenderView = {
      width: 5,
      height: 5,
      floor: 3,
      playerX: 2,
      playerY: 2,
      cells,
      patrolLanterns: [{ x: 3, y: 3, lightRadius: 3 }],
    };

    const rec = createOpRecorder();
    // Warm up static Tier-1 alpha slots and ctx-keyed caches on frame 0.
    drawDungeonViewport(rec.ctx, view, 400, 320, 0);
    drawDungeonTile(
      rec.ctx,
      { floor: 1, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
      0,
      0,
      48,
      0,
    );
    expect(rec.getSaveDepth()).toBe(0);

    const expectedLightPoolStops = new Set([
      withAlpha(PALETTE.amberBright, 1),
      withAlpha(PALETTE.amberPrimary, 0.68),
      withAlpha(PALETTE.amberMuted, 0.28),
      withAlpha(PALETTE.amberMuted, 0),
    ]);

    const setSpy = vi.spyOn(Map.prototype, 'set');
    const delSpy = vi.spyOn(Map.prototype, 'delete');
    const seenRgba = new Set<string>();
    const seenSconceStops = new Set<string>();
    const seenPoolAlphas = new Set<string>();
    let firstFrameRgbaCount = 0;

    try {
      for (let k = 1; k <= 20; k += 1) {
        const t = k * 0.2371;
        rec.ops.length = 0;
        rec.gradStops.length = 0;
        rec.ctx.globalAlpha = 0.85;

        drawDungeonViewport(rec.ctx, view, 400, 320, t);
        expect(rec.getSaveDepth(), `viewport frame ${k} saveDepth`).toBe(0);
        expect(rec.ctx.globalAlpha, `viewport frame ${k} globalAlpha`).toBeCloseTo(0.85, 6);

        for (const op of rec.ops) {
          if (op.style !== undefined && op.style.startsWith('rgba(')) {
            seenRgba.add(op.style);
          }
          if (op.op === 'fill' && op.style === '[object Object]' && op.alpha < 0.84) {
            seenPoolAlphas.add(op.alpha.toFixed(4));
          }
        }
        for (const stop of rec.gradStops) {
          if (stop.startsWith('rgba(')) {
            seenRgba.add(stop);
          }
        }

        // Also isolate standalone drawDungeonTile -> drawLanternSconce -> drawLanternLightPool fallback
        // and verify its exact bounded 4-stop set.
        const sconceStart = rec.gradStops.length;
        drawDungeonTile(
          rec.ctx,
          { floor: 1, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
          0,
          0,
          48,
          t,
        );
        expect(rec.getSaveDepth(), `sconce frame ${k} saveDepth`).toBe(0);
        expect(rec.ctx.globalAlpha, `sconce frame ${k} globalAlpha`).toBeCloseTo(0.85, 6);
        const sconceStops = rec.gradStops.slice(sconceStart);
        expect(sconceStops.length, `sconce frame ${k} must emit 4 radial-gradient fallback stops`).toBe(4);
        for (const stop of sconceStops) {
          seenSconceStops.add(stop);
          seenRgba.add(stop);
          expect(
            expectedLightPoolStops.has(stop),
            `drawLanternLightPool fallback stop ${stop} must belong to exact constant 4-stop set`,
          ).toBe(true);
        }

        if (k === 1) {
          firstFrameRgbaCount = seenRgba.size;
        }
      }

      expect(setSpy, '20 frames of fallback lantern pools must cause 0 Map.set writes').not.toHaveBeenCalled();
      expect(delSpy, '20 frames of fallback lantern pools must cause 0 Map.delete calls').not.toHaveBeenCalled();
      expect(
        seenRgba.size,
        `20 frames must emit 0 new rgba(...) strings beyond frame 1 (frame1=${firstFrameRgbaCount}, total=${seenRgba.size})`,
      ).toBe(firstFrameRgbaCount);
      expect(seenSconceStops).toEqual(expectedLightPoolStops);
      expect(
        seenPoolAlphas.size,
        'fallback lantern light pools must still animate peakAlpha via ctx.globalAlpha',
      ).toBeGreaterThanOrEqual(15);
    } finally {
      setSpy.mockRestore();
      delSpy.mockRestore();
    }

    // Exception safety: when ctx.fill() throws inside drawLanternLightPool fallback,
    // saveDepth returns to 0 and caller globalAlpha + fillStyle are restored!
    const errRec = createOpRecorder({ throwOnFill: true });
    errRec.ctx.globalAlpha = 0.77;
    errRec.ctx.fillStyle = '#123456';
    expect(() =>
      drawDungeonTile(
        errRec.ctx,
        { floor: 1, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
        0,
        0,
        48,
        0.5,
      ),
    ).toThrow('simulated ctx.fill failure');
    expect(errRec.getSaveDepth()).toBe(0);
    expect(errRec.ctx.globalAlpha).toBeCloseTo(0.77, 6);
    expect(errRec.ctx.fillStyle).toBe('#123456');

    // Static check: drawLanternLightPool must never pass dynamic peakAlpha into withAlpha(...)
    const src = readFileSync(resolve('src/render/tiles.ts'), 'utf8');
    const fnStart = src.indexOf('function drawLanternLightPool(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = src.indexOf('\nfunction ', fnStart + 1);
    const fnBody = src.slice(fnStart, fnEnd > fnStart ? fnEnd : src.length);
    expect(fnBody).not.toMatch(/withAlpha\([^)]*peakAlpha[^)]*\)/);
  });

  it('[9f73 #4 P1] 4F corrodeTide explored & calm doorway corner L-ticks stay strictly outside 0.40*tileSize room seal bounds while preserving sill clearance & zero double-compositing', () => {
    const DOORWAY_WEST = 2;
    const DOORWAY_EAST = 1;
    const DOORWAY_NORTH = 4;
    const DOORWAY_SOUTH = 8;

    const buildDoorway3x3 = (
      mask: number,
      fog: 'explored' | 'visible',
      marker: DungeonRenderCell['marker'] = 'none',
    ): readonly DungeonRenderCell[] => {
      const cells: DungeonRenderCell[] = [];
      const isHoriz = (mask & (DOORWAY_EAST | DOORWAY_WEST)) !== 0;
      const isVert = (mask & (DOORWAY_NORTH | DOORWAY_SOUTH)) !== 0;
      for (let y = 0; y < 3; y += 1) {
        for (let x = 0; x < 3; x += 1) {
          if (x === 1 && y === 1) {
            cells.push({ x, y, walkable: true, fog, marker, hasLantern: false, isCorridor: mask !== 0 });
          } else if (mask === 0) {
            cells.push({ x, y, walkable: true, fog, marker: 'none', hasLantern: false, isCorridor: false });
          } else if (isHoriz) {
            if (y === 0 || y === 2) {
              cells.push({ x, y, walkable: false, fog, marker: 'none', hasLantern: false });
            } else if (x === 0) {
              cells.push({
                x,
                y,
                walkable: true,
                fog,
                marker: 'none',
                hasLantern: false,
                isCorridor: (mask & DOORWAY_WEST) === 0,
              });
            } else {
              cells.push({
                x,
                y,
                walkable: true,
                fog,
                marker: 'none',
                hasLantern: false,
                isCorridor: (mask & DOORWAY_EAST) === 0,
              });
            }
          } else if (isVert) {
            if (x === 0 || x === 2) {
              cells.push({ x, y, walkable: false, fog, marker: 'none', hasLantern: false });
            } else if (y === 0) {
              cells.push({
                x,
                y,
                walkable: true,
                fog,
                marker: 'none',
                hasLantern: false,
                isCorridor: (mask & DOORWAY_NORTH) === 0,
              });
            } else {
              cells.push({
                x,
                y,
                walkable: true,
                fog,
                marker: 'none',
                hasLantern: false,
                isCorridor: (mask & DOORWAY_SOUTH) === 0,
              });
            }
          }
        }
      }
      return cells;
    };

    const minPaintedSegmentDistFromCenter = (
      seg: readonly [number, number, number, number],
      hw: number,
      cx: number,
      cy: number,
    ): { readonly exact: number; readonly conservative: number } => {
      const [x0, y0, x1, y1] = seg;
      const minX = Math.min(x0, x1) - hw;
      const maxX = Math.max(x0, x1) + hw;
      const minY = Math.min(y0, y1) - hw;
      const maxY = Math.max(y0, y1) + hw;
      const px = Math.max(minX, Math.min(cx, maxX));
      const py = Math.max(minY, Math.min(cy, maxY));
      const exact = Math.hypot(cx - px, cy - py);
      const isHorizSeg = Math.abs(y0 - y1) <= 1e-6;
      const conservative = isHorizSeg
        ? Math.min(Math.hypot(cx - minX, cy - y0), Math.hypot(cx - maxX, cy - y0)) - hw
        : Math.min(Math.hypot(cx - x0, cy - minY), Math.hypot(cx - x0, cy - maxY)) - hw;
      return { exact, conservative };
    };

    const centerFloodMask = [false, false, false, false, true, false, false, false, false];
    const physicalMasks = [
      DOORWAY_EAST,
      DOORWAY_WEST,
      DOORWAY_EAST | DOORWAY_WEST,
      DOORWAY_NORTH,
      DOORWAY_SOUTH,
      DOORWAY_NORTH | DOORWAY_SOUTH,
    ] as const;
    const sampleTileSizes = [12, 16, 20, 24, 32, 48, 64] as const;

    // 1. Standalone drawCorrodeTideOverlay across all 6 doorway masks x 7 tileSizes x ['explored', 'calm']
    for (const tileSize of sampleTileSizes) {
      const sillBand = tileSize * 0.13;
      const minClearR = tileSize * 0.4;
      const tx = tileSize;
      const ty = tileSize;
      const cx = tx + tileSize * 0.5;
      const cy = ty + tileSize * 0.5;

      for (const mode of ['explored', 'calm'] as const) {
        const fog = mode === 'explored' ? 'explored' : 'visible';
        // Baseline edgeMask === 0 control must remain bit-exact outer L-ticks (inset=0.08, tick=0.14)
        const baseRec = createOpRecorder();
        const baseCells = buildDoorway3x3(0, fog);
        drawCorrodeTideOverlay(
          baseRec.ctx,
          { phase: 'calm', floodedMask: centerFloodMask },
          3,
          3,
          baseCells,
          0,
          0,
          tileSize,
          FLOOR_THEMES[4],
          0.25,
          baseCells,
          null,
        );
        expect(baseRec.getSaveDepth()).toBe(0);
        const baseStroke = baseRec.ops.find((o) => o.op === 'stroke');
        expect(baseStroke).toBeDefined();
        expect(baseStroke?.xs?.[1]).toBeCloseTo(tx + tileSize * 0.08, 6);
        expect(baseStroke?.xs?.[2]).toBeCloseTo(tx + tileSize * 0.22, 6);

        for (const mask of physicalMasks) {
          const cells = buildDoorway3x3(mask, fog, mode === 'explored' ? 'sanctuary' : 'relic');
          const rec = createOpRecorder();
          drawCorrodeTideOverlay(
            rec.ctx,
            { phase: 'calm', floodedMask: centerFloodMask },
            3,
            3,
            cells,
            0,
            0,
            tileSize,
            FLOOR_THEMES[4],
            0.25,
            cells,
            null,
          );
          expect(rec.getSaveDepth()).toBe(0);
          const strokeOp = rec.ops.find((o) => o.op === 'stroke');
          expect(strokeOp, `standalone ${mode} ts=${tileSize} mask=${mask} must stroke L-ticks`).toBeDefined();
          const segs = strokeOp?.segments ?? [];
          expect(segs.length, `standalone ${mode} ts=${tileSize} mask=${mask} must emit 8 L-tick segments`).toBe(8);
          const hw = (strokeOp?.lineWidth ?? 0) * 0.5;

          for (const seg of segs) {
            const { exact, conservative } = minPaintedSegmentDistFromCenter(seg, hw, cx, cy);
            expect(
              exact,
              `standalone ${mode} ts=${tileSize} mask=${mask} painted stroke exact dist (${(exact / tileSize).toFixed(4)}*ts) must stay strictly > 0.40*ts`,
            ).toBeGreaterThan(minClearR);
            expect(
              conservative,
              `standalone ${mode} ts=${tileSize} mask=${mask} painted stroke conservative dist (${(conservative / tileSize).toFixed(4)}*ts) must stay strictly > 0.40*ts`,
            ).toBeGreaterThan(minClearR);

            if (tileSize >= 16) {
              const minX = Math.min(seg[0], seg[2]) - hw;
              const maxX = Math.max(seg[0], seg[2]) + hw;
              const minY = Math.min(seg[1], seg[3]) - hw;
              const maxY = Math.max(seg[1], seg[3]) + hw;
              if ((mask & DOORWAY_WEST) !== 0) {
                expect(minX, `ts=${tileSize} mask=${mask} clears West sill`).toBeGreaterThan(tx + sillBand);
              }
              if ((mask & DOORWAY_EAST) !== 0) {
                expect(maxX, `ts=${tileSize} mask=${mask} clears East sill`).toBeLessThan(tx + tileSize - sillBand);
              }
              if ((mask & DOORWAY_NORTH) !== 0) {
                expect(minY, `ts=${tileSize} mask=${mask} clears North sill`).toBeGreaterThan(ty + sillBand);
              }
              if ((mask & DOORWAY_SOUTH) !== 0) {
                expect(maxY, `ts=${tileSize} mask=${mask} clears South sill`).toBeLessThan(ty + tileSize - sillBand);
              }
            }
          }
        }
      }
    }

    // 2. drawDungeonViewport on flooded doorway-threshold tiles bearing static room seals ('sanctuary'/'relic'):
    //    verifies 0 tide strokes intrude inside 0.40*tileSize, doorway sills stay cleared, AND seals draw ONCE!
    const p4 = FLOOR_THEMES[4].palette;
    for (const [vpW, vpH, expectedTs] of [
      [200, 180, 48],
      [300, 260, 64],
    ] as const) {
      for (const mode of ['explored', 'calm'] as const) {
        const fog = mode === 'explored' ? 'explored' : 'visible';
        const marker = mode === 'explored' ? 'sanctuary' : 'relic';
        for (const mask of physicalMasks) {
          const cells = buildDoorway3x3(mask, fog, marker);
          const view: DungeonRenderView = {
            width: 3,
            height: 3,
            floor: 4,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells,
            corrodeTide: { phase: 'calm', floodedMask: centerFloodMask },
          };
          const rec = createOpRecorder();
          drawDungeonViewport(rec.ctx, view, vpW, vpH, 0.25, { skipPlayerToken: true });
          expect(rec.getSaveDepth()).toBe(0);

          const originX = Math.round(vpW * 0.5 - 1.5 * expectedTs);
          const originY = Math.round(vpH * 0.5 - 1.5 * expectedTs);
          const tx = originX + expectedTs;
          const ty = originY + expectedTs;
          const cx = tx + expectedTs * 0.5;
          const cy = ty + expectedTs * 0.5;
          const sillBand = expectedTs * 0.13;

          const tideStroke = rec.ops.find(
            (o) =>
              o.op === 'stroke' &&
              o.lineCap === 'square' &&
              (o.segments?.length ?? 0) === 8 &&
              (mode === 'explored'
                ? o.style === withAlpha(p4.accentBright, 0.5)
                : o.style === p4.accentBright && Math.abs(o.alpha - 0.58) < 1e-4),
          );
          expect(tideStroke, `viewport ${expectedTs}px ${mode} mask=${mask} must emit tide L-ticks`).toBeDefined();
          const hw = (tideStroke?.lineWidth ?? 0) * 0.5;
          for (const seg of tideStroke?.segments ?? []) {
            const { exact, conservative } = minPaintedSegmentDistFromCenter(seg, hw, cx, cy);
            expect(exact, `viewport ${expectedTs}px ${mode} mask=${mask} exact clearance > 0.40*ts`).toBeGreaterThan(
              expectedTs * 0.4,
            );
            expect(
              conservative,
              `viewport ${expectedTs}px ${mode} mask=${mask} conservative clearance > 0.40*ts`,
            ).toBeGreaterThan(expectedTs * 0.4);
            if ((mask & DOORWAY_WEST) !== 0) {
              expect(Math.min(seg[0], seg[2]) - hw).toBeGreaterThan(tx + sillBand);
            }
            if ((mask & DOORWAY_EAST) !== 0) {
              expect(Math.max(seg[0], seg[2]) + hw).toBeLessThan(tx + expectedTs - sillBand);
            }
            if ((mask & DOORWAY_NORTH) !== 0) {
              expect(Math.min(seg[1], seg[3]) - hw).toBeGreaterThan(ty + sillBand);
            }
            if ((mask & DOORWAY_SOUTH) !== 0) {
              expect(Math.max(seg[1], seg[3]) + hw).toBeLessThan(ty + expectedTs - sillBand);
            }
          }

          // Static room seal on doorway tile must draw ONCE (never double-composited!)
          if (mode === 'explored') {
            const expSealStrokes = rec.ops.filter(
              (o) => o.op === 'stroke' && o.style === withAlpha(PALETTE.jadeBright, 0.48) && o.alpha < 0.9,
            );
            expect(expSealStrokes, `viewport ${expectedTs}px explored mask=${mask} sanctuary seal draws ONCE`).toHaveLength(1);
          } else {
            const visSealStrokes = rec.ops.filter((o) => o.op === 'stroke' && o.style === PALETTE.jadeBright);
            expect(visSealStrokes, `viewport ${expectedTs}px calm mask=${mask} relic seal draws ONCE`).toHaveLength(1);
          }
        }
      }
    }

    // 3. Exhaustive sweep across ALL 15 non-zero edgeMask in [1..15] x ALL integer tileSize in [12..64] x ['explored', 'calm']:
    //    verifies every square-capped corner L-tick segment clears > 0.40*tileSize (both exact & conservative),
    //    clears every active doorway sill on tileSize >= 16, emits non-zero arms, and keeps edgeMask === 0 bit-identical!
    for (let tileSize = 12; tileSize <= 64; tileSize += 1) {
      const scale = tileSize / 48;
      const inset = tileSize * 0.08;
      const tick = tileSize * 0.14;
      const sillBase = tileSize * 0.14;
      const sillBand = tileSize * 0.13;
      const tx = 100;
      const ty = 200;
      const cx = tx + tileSize * 0.5;
      const cy = ty + tileSize * 0.5;
      for (const [mode, lw] of [
        ['explored', Math.max(1.0, 1.28 * scale)],
        ['calm', Math.max(1.1, 1.35 * scale)],
      ] as const) {
        const hw = lw * 0.5;
        const sillInset = sillBase + hw;
        for (let edgeMask = 1; edgeMask <= 15; edgeMask += 1) {
          const rec = createOpRecorder();
          rec.ctx.lineWidth = lw;
          rec.ctx.lineCap = 'square';
          rec.ctx.beginPath();
          traceCorrodeTideCornerTicks(rec.ctx, tx, ty, tileSize, inset, tick, sillInset, hw, edgeMask);
          rec.ctx.stroke();
          const strokeOp = rec.ops[0];
          expect(strokeOp, `${mode} ts=${tileSize} mask=${edgeMask} emits stroke`).toBeDefined();
          const segs = strokeOp?.segments ?? [];
          expect(segs, `${mode} ts=${tileSize} mask=${edgeMask} emits 8 segments`).toHaveLength(8);
          for (const seg of segs) {
            const len = Math.hypot(seg[2] - seg[0], seg[3] - seg[1]);
            expect(len, `${mode} ts=${tileSize} mask=${edgeMask} non-zero arm length`).toBeGreaterThan(0);
            const { exact, conservative } = minPaintedSegmentDistFromCenter(seg, hw, cx, cy);
            expect(
              exact,
              `${mode} ts=${tileSize} mask=${edgeMask} exact clearance (${(exact / tileSize).toFixed(4)}*ts) > 0.40*ts`,
            ).toBeGreaterThan(tileSize * 0.4);
            expect(
              conservative,
              `${mode} ts=${tileSize} mask=${edgeMask} conservative clearance (${(conservative / tileSize).toFixed(4)}*ts) > 0.40*ts`,
            ).toBeGreaterThan(tileSize * 0.4);
            if (tileSize >= 16) {
              const minX = Math.min(seg[0], seg[2]) - hw;
              const maxX = Math.max(seg[0], seg[2]) + hw;
              const minY = Math.min(seg[1], seg[3]) - hw;
              const maxY = Math.max(seg[1], seg[3]) + hw;
              if ((edgeMask & DOORWAY_WEST) !== 0) {
                expect(minX, `${mode} ts=${tileSize} mask=${edgeMask} clears West sill`).toBeGreaterThan(tx + sillBand);
              }
              if ((edgeMask & DOORWAY_EAST) !== 0) {
                expect(maxX, `${mode} ts=${tileSize} mask=${edgeMask} clears East sill`).toBeLessThan(
                  tx + tileSize - sillBand,
                );
              }
              if ((edgeMask & DOORWAY_NORTH) !== 0) {
                expect(minY, `${mode} ts=${tileSize} mask=${edgeMask} clears North sill`).toBeGreaterThan(ty + sillBand);
              }
              if ((edgeMask & DOORWAY_SOUTH) !== 0) {
                expect(maxY, `${mode} ts=${tileSize} mask=${edgeMask} clears South sill`).toBeLessThan(
                  ty + tileSize - sillBand,
                );
              }
            }
          }
        }
      }
    }
    // 4. [aafaf523 P2] Defensive [R47-4c] hardening of exported traceCorrodeTideCornerTicks:
    //    must no-op (0 segments) on non-finite / non-positive / negative metrics, mask edgeMask to 4 bits,
    //    and skip corners pushed strictly inside clearRadius (0 zero-length square-cap dots).
    const malformedCases: readonly (readonly [number, number, number, number, number, number, number, number])[] = [
      [Number.NaN, 0, 48, 3.84, 6.72, 7.6, 0.9, 1],
      [0, Number.POSITIVE_INFINITY, 48, 3.84, 6.72, 7.6, 0.9, 1],
      [0, 0, Number.POSITIVE_INFINITY, 3.84, 6.72, 7.6, 0.9, 0],
      [0, 0, Number.POSITIVE_INFINITY, 3.84, 6.72, 7.6, 0.9, 1],
      [0, 0, 48, 3.84, Number.NaN, 7.6, 0.9, 0],
      [0, 0, 48, 3.84, Number.POSITIVE_INFINITY, 7.6, 0.9, 1],
      [0, 0, 0, -5, 6.72, 7.6, 0.9, 0],
      [0, 0, -10, -8, 6.72, 7.6, 0.9, 1],
      [0, 0, 48, 3.84, -10, 7.6, 0.9, 0],
      [0, 0, 48, 3.84, -10, 7.6, 0.9, 1],
      [0, 0, 48, 3.84, 0, 7.6, 0.9, 1],
      [0, 0, 48, -1, 6.72, 7.6, 0.9, 0],
      [0, 0, 48, 3.84, 6.72, -1, 0.9, 1],
      [0, 0, 48, 3.84, 6.72, 7.6, Number.NaN, 1],
      [0, 0, 48, 3.84, 6.72, 7.6, -0.5, 1],
      [0, 0, 48, 3.84, 6.72, 7.6, 0.9, Number.NaN],
    ];
    for (const [tx, ty, ts, ins, tk, sIns, hLw, mask] of malformedCases) {
      const mRec = createOpRecorder();
      mRec.ctx.beginPath();
      traceCorrodeTideCornerTicks(mRec.ctx, tx, ty, ts, ins, tk, sIns, hLw, mask);
      mRec.ctx.stroke();
      expect(
        (mRec.ops[0]?.segments ?? []).length,
        `malformed traceCorrodeTideCornerTicks(${tx},${ty},${ts},${ins},${tk},${sIns},${hLw},${mask}) must emit 0 segments`,
      ).toBe(0);
    }

    // 4-bit edgeMask masking: edgeMask=16 has (16 & 0x0f) === 0 and must match edgeMask=0 bit-identically.
    const mask0Rec = createOpRecorder();
    mask0Rec.ctx.beginPath();
    traceCorrodeTideCornerTicks(mask0Rec.ctx, 0, 0, 48, 3.84, 6.72, 7.6, 0.9, 0);
    mask0Rec.ctx.stroke();
    const mask16Rec = createOpRecorder();
    mask16Rec.ctx.beginPath();
    traceCorrodeTideCornerTicks(mask16Rec.ctx, 0, 0, 48, 3.84, 6.72, 7.6, 0.9, 16);
    mask16Rec.ctx.stroke();
    expect(mask16Rec.ops[0]?.segments ?? []).toEqual(mask0Rec.ops[0]?.segments ?? []);

    // Zero-arm corner skip: corner pushed inside clearRadius (sillInset=20 on ts=48, mask=15) emits 0 strokes.
    const insideRec = createOpRecorder();
    insideRec.ctx.beginPath();
    traceCorrodeTideCornerTicks(insideRec.ctx, 0, 0, 48, 3.84, 6.72, 20, 1, 15);
    insideRec.ctx.stroke();
    expect((insideRec.ops[0]?.segments ?? []).length, 'corners inside clearRadius must emit 0 zero-length dots').toBe(0);
  });

  it('[9f73 #5 P1] Floor 1 minimap floorLantern preserves monotonic luminance polarity L(floorVisible) < L(floorLantern) < L(wallVisible) and >= 1.15:1 separation + >= 4.0:1 marker legibility across Normal & Machado P/D/T', () => {
    const f1 = getFloorMinimapPalette(1);
    expect(getFloorMinimapPalette(undefined)).toBe(f1);

    // FLOOR_THEMES[1].palette stays 100% locked to PALETTE.* tokens (zero hex drift!)
    const p1 = FLOOR_THEMES[1].palette;
    expect(p1.floorWash).toBe(PALETTE.bgPanel);
    expect(p1.wallCap).toBe(PALETTE.inkWash);
    expect(p1.lanternCorePrimary).toBe(PALETTE.amberPrimary);

    const parsedLantern = parseStyleColor(f1.floorLantern, 1);
    const floorVisRgb = hexToRgb(f1.floorVisible);
    const wallVisRgb = hexToRgb(f1.wallVisible);
    const compLantern = blendRgb(parsedLantern.rgb, floorVisRgb, parsedLantern.alpha);

    const normalFloorL = rgbLum(floorVisRgb);
    const normalLanternL = rgbLum(compLantern);
    const normalWallL = rgbLum(wallVisRgb);
    expect(normalFloorL, '1F Normal L(floorVisible) < L(floorLantern)').toBeLessThan(normalLanternL);
    expect(normalLanternL, '1F Normal L(floorLantern) < L(wallVisible)').toBeLessThan(normalWallL);
    expect(cr(normalWallL, normalLanternL), '1F Normal CR(wallVisible, floorLantern) >= 1.15').toBeGreaterThanOrEqual(1.15);
    expect(cr(normalLanternL, normalFloorL), '1F Normal CR(floorLantern, floorVisible) >= 1.15').toBeGreaterThanOrEqual(1.15);
    expect(f1.floorLantern).toBe(withAlpha(PALETTE.amberPrimary, 0.09));

    const minimapMarkers: readonly (readonly [string, string])[] = [
      ['entrance(textPrimary)', PALETTE.textPrimary],
      ['encounter/elite(foeOchre)', PALETTE.foeOchre],
      ['relic/secret(jadeBright)', PALETTE.jadeBright],
      ['sanctuary(allyTeal)', PALETTE.allyTeal],
      ['exit/vault(amberBright)', PALETTE.amberBright],
      ['boss/trap(dangerCoral)', PALETTE.dangerCoral],
      ['altar(weaknessViolet)', PALETTE.weaknessViolet],
    ];

    for (const [label, hex] of minimapMarkers) {
      const mkRgb = hexToRgb(hex);
      expect(cr(rgbLum(mkRgb), normalLanternL), `1F Normal CR(${label}, floorLantern) >= 4.0`).toBeGreaterThanOrEqual(4.0);
    }

    for (const [mode, mat] of CVD_MODES) {
      const simFloorL = simLum(floorVisRgb, mat);
      const simLanternL = simLum(compLantern, mat);
      const simWallL = simLum(wallVisRgb, mat);
      expect(simFloorL, `1F ${mode} L(floorVisible) < L(floorLantern)`).toBeLessThan(simLanternL);
      expect(simLanternL, `1F ${mode} L(floorLantern) < L(wallVisible)`).toBeLessThan(simWallL);
      expect(cr(simWallL, simLanternL), `1F ${mode} CR(wallVisible, floorLantern) >= 1.15`).toBeGreaterThanOrEqual(1.15);
      expect(cr(simLanternL, simFloorL), `1F ${mode} CR(floorLantern, floorVisible) >= 1.15`).toBeGreaterThanOrEqual(1.15);
      for (const [label, hex] of minimapMarkers) {
        const mkRgb = hexToRgb(hex);
        expect(cr(simLum(mkRgb, mat), simLanternL), `1F ${mode} CR(${label}, floorLantern) >= 4.0`).toBeGreaterThanOrEqual(4.0);
      }
    }
  });

  it('[d892 #1 P1] 4F corrodeTide warning-phase doorway corner L-brackets stay strictly outside 0.40*tileSize room seal bounds while preserving sill clearance & edgeMask === 0 bit-identity', () => {
    const DOORWAY_EAST = 1;
    const DOORWAY_WEST = 2;
    const DOORWAY_NORTH = 4;
    const DOORWAY_SOUTH = 8;

    const buildDoorway3x3 = (
      mask: number,
      marker: DungeonRenderCell['marker'] = 'none',
    ): readonly DungeonRenderCell[] => {
      const cells: DungeonRenderCell[] = [];
      const isHoriz = (mask & (DOORWAY_EAST | DOORWAY_WEST)) !== 0;
      const isVert = (mask & (DOORWAY_NORTH | DOORWAY_SOUTH)) !== 0;
      for (let y = 0; y < 3; y += 1) {
        for (let x = 0; x < 3; x += 1) {
          if (x === 1 && y === 1) {
            cells.push({ x, y, walkable: true, fog: 'visible', marker, hasLantern: false, isCorridor: mask !== 0 });
          } else if (mask === 0) {
            cells.push({ x, y, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false });
          } else if (isHoriz) {
            if (y === 0 || y === 2) {
              cells.push({ x, y, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
            } else if (x === 0) {
              cells.push({
                x,
                y,
                walkable: true,
                fog: 'visible',
                marker: 'none',
                hasLantern: false,
                isCorridor: (mask & DOORWAY_WEST) === 0,
              });
            } else {
              cells.push({
                x,
                y,
                walkable: true,
                fog: 'visible',
                marker: 'none',
                hasLantern: false,
                isCorridor: (mask & DOORWAY_EAST) === 0,
              });
            }
          } else if (isVert) {
            if (x === 0 || x === 2) {
              cells.push({ x, y, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
            } else if (y === 0) {
              cells.push({
                x,
                y,
                walkable: true,
                fog: 'visible',
                marker: 'none',
                hasLantern: false,
                isCorridor: (mask & DOORWAY_NORTH) === 0,
              });
            } else {
              cells.push({
                x,
                y,
                walkable: true,
                fog: 'visible',
                marker: 'none',
                hasLantern: false,
                isCorridor: (mask & DOORWAY_SOUTH) === 0,
              });
            }
          }
        }
      }
      return cells;
    };

    const minPaintedRectDistFromCenter = (
      seg: readonly [number, number, number, number],
      hw: number,
      cx: number,
      cy: number,
    ): number => {
      const [x0, y0, x1, y1] = seg;
      const minX = Math.min(x0, x1) - hw;
      const maxX = Math.max(x0, x1) + hw;
      const minY = Math.min(y0, y1) - hw;
      const maxY = Math.max(y0, y1) + hw;
      const px = Math.max(minX, Math.min(cx, maxX));
      const py = Math.max(minY, Math.min(cy, maxY));
      return Math.hypot(cx - px, cy - py);
    };

    const expectedUnclampedMask0Segments = (
      tx: number,
      ty: number,
      tileSize: number,
    ): readonly (readonly [number, number, number, number])[] => {
      const inset = tileSize * 0.08;
      const len = tileSize * 0.2;
      const bx0 = tx + inset;
      const by0 = ty + inset;
      const bx1 = tx + tileSize - inset;
      const by1 = ty + tileSize - inset;
      return [
        [bx0, by0 + len, bx0, by0],
        [bx0, by0, bx0 + len, by0],
        [bx1 - len, by0, bx1, by0],
        [bx1, by0, bx1, by0 + len],
        [bx0, by1 - len, bx0, by1],
        [bx0, by1, bx0 + len, by1],
        [bx1 - len, by1, bx1, by1],
        [bx1, by1, bx1, by1 - len],
      ];
    };

    const centerFloodMask = [false, false, false, false, true, false, false, false, false];
    const physicalMasks = [
      DOORWAY_EAST,
      DOORWAY_WEST,
      DOORWAY_EAST | DOORWAY_WEST,
      DOORWAY_NORTH,
      DOORWAY_SOUTH,
      DOORWAY_NORTH | DOORWAY_SOUTH,
    ] as const;
    const sampleTileSizes = [12, 16, 20, 24, 32, 40, 48, 56, 64] as const;
    const p4 = FLOOR_THEMES[4].palette;

    // 1. Standalone drawCorrodeTideOverlay (phase === 'warning') across all 6 real doorway masks x 9 tileSizes
    //    + edgeMask === 0 bit-identity control.
    for (const tileSize of sampleTileSizes) {
      const sillBand = tileSize * 0.13;
      const minClearR = tileSize * 0.4;
      const tx = tileSize;
      const ty = tileSize;
      const cx = tx + tileSize * 0.5;
      const cy = ty + tileSize * 0.5;

      // edgeMask === 0 bit-identity control: exact unclamped bracketInset=0.08*ts, bracketLen=0.20*ts for ts >= 16;
      // below 16px ([6b89 #7 P2]), corner arms clamp to clear >= 0.41*ts inside tile bounds.
      const baseRec = createOpRecorder();
      const baseCells = buildDoorway3x3(0);
      drawCorrodeTideOverlay(
        baseRec.ctx,
        { phase: 'warning', floodedMask: centerFloodMask },
        3,
        3,
        baseCells,
        0,
        0,
        tileSize,
        FLOOR_THEMES[4],
        0.25,
        baseCells,
        null,
      );
      expect(baseRec.getSaveDepth()).toBe(0);
      const baseStroke = baseRec.ops.find((o) => o.op === 'stroke' && o.style === p4.accentBright);
      expect(baseStroke, `standalone warning ts=${tileSize} mask=0 must emit bracket stroke`).toBeDefined();
      expect(baseStroke?.lineCap).toBe('square');
      if (tileSize >= 16) {
        expect(baseStroke?.segments).toEqual(expectedUnclampedMask0Segments(tx, ty, tileSize));
      } else {
        const baseSegs = baseStroke?.segments ?? [];
        const baseHw = (baseStroke?.lineWidth ?? 0) * 0.5;
        expect(baseSegs, `standalone warning ts=${tileSize} mask=0 emits 8 clamped segments`).toHaveLength(8);
        for (const seg of baseSegs) {
          expect(Math.hypot(seg[2] - seg[0], seg[3] - seg[1])).toBeGreaterThan(0);
          expect(minPaintedRectDistFromCenter(seg, baseHw, cx, cy)).toBeGreaterThanOrEqual(tileSize * 0.41 - 1e-6);
        }
      }

      for (const mask of physicalMasks) {
        const cells = buildDoorway3x3(mask, 'relic');
        const rec = createOpRecorder();
        drawCorrodeTideOverlay(
          rec.ctx,
          { phase: 'warning', floodedMask: centerFloodMask },
          3,
          3,
          cells,
          0,
          0,
          tileSize,
          FLOOR_THEMES[4],
          0.25,
          cells,
          null,
        );
        expect(rec.getSaveDepth()).toBe(0);
        const strokeOp = rec.ops.find((o) => o.op === 'stroke' && o.style === p4.accentBright);
        expect(strokeOp, `standalone warning ts=${tileSize} mask=${mask} must emit bracket stroke`).toBeDefined();
        expect(strokeOp?.lineCap).toBe('square');
        const segs = strokeOp?.segments ?? [];
        expect(segs.length, `standalone warning ts=${tileSize} mask=${mask} must emit 8 L-bracket segments`).toBe(8);
        const hw = (strokeOp?.lineWidth ?? 0) * 0.5;

        for (const seg of segs) {
          const len = Math.hypot(seg[2] - seg[0], seg[3] - seg[1]);
          expect(len, `standalone warning ts=${tileSize} mask=${mask} non-zero arm length`).toBeGreaterThan(0);
          const exact = minPaintedRectDistFromCenter(seg, hw, cx, cy);
          expect(
            exact,
            `standalone warning ts=${tileSize} mask=${mask} painted bracket dist (${(exact / tileSize).toFixed(4)}*ts) must stay strictly > 0.40*ts`,
          ).toBeGreaterThan(minClearR);
          if (tileSize >= 16) {
            expect(
              exact,
              `standalone warning ts=${tileSize} mask=${mask} painted bracket dist must clear >= 0.41*ts`,
            ).toBeGreaterThanOrEqual(tileSize * 0.41 - 1e-6);
            const minX = Math.min(seg[0], seg[2]) - hw;
            const maxX = Math.max(seg[0], seg[2]) + hw;
            const minY = Math.min(seg[1], seg[3]) - hw;
            const maxY = Math.max(seg[1], seg[3]) + hw;
            if ((mask & DOORWAY_WEST) !== 0) {
              expect(minX, `warning ts=${tileSize} mask=${mask} clears West sill`).toBeGreaterThan(tx + sillBand);
            }
            if ((mask & DOORWAY_EAST) !== 0) {
              expect(maxX, `warning ts=${tileSize} mask=${mask} clears East sill`).toBeLessThan(tx + tileSize - sillBand);
            }
            if ((mask & DOORWAY_NORTH) !== 0) {
              expect(minY, `warning ts=${tileSize} mask=${mask} clears North sill`).toBeGreaterThan(ty + sillBand);
            }
            if ((mask & DOORWAY_SOUTH) !== 0) {
              expect(maxY, `warning ts=${tileSize} mask=${mask} clears South sill`).toBeLessThan(ty + tileSize - sillBand);
            }
          }
        }
      }
    }

    // 2. drawDungeonViewport (phase === 'warning') on flooded doorway-threshold tiles bearing static room seals:
    //    verifies 0 warning bracket strokes intrude inside 0.40*tileSize, doorway sills stay cleared,
    //    edgeMask === 0 stays bit-identical, and room seals still re-stamp above warning wash.
    for (const [vpW, vpH, expectedTs] of [
      [200, 180, 48],
      [300, 260, 64],
    ] as const) {
      const originX = Math.round(vpW * 0.5 - 1.5 * expectedTs);
      const originY = Math.round(vpH * 0.5 - 1.5 * expectedTs);
      const tx = originX + expectedTs;
      const ty = originY + expectedTs;
      const cx = tx + expectedTs * 0.5;
      const cy = ty + expectedTs * 0.5;
      const sillBand = expectedTs * 0.13;

      // Viewport edgeMask === 0 bit-identity control
      const vpBaseRec = createOpRecorder();
      drawDungeonViewport(
        vpBaseRec.ctx,
        {
          width: 3,
          height: 3,
          floor: 4,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells: buildDoorway3x3(0, 'relic'),
          corrodeTide: { phase: 'warning', floodedMask: centerFloodMask },
        },
        vpW,
        vpH,
        0.25,
        { skipPlayerToken: true },
      );
      expect(vpBaseRec.getSaveDepth()).toBe(0);
      const vpBaseBracket = vpBaseRec.ops.find(
        (o) => o.op === 'stroke' && o.lineCap === 'square' && o.style === p4.accentBright && (o.segments?.length ?? 0) === 8,
      );
      expect(vpBaseBracket, `viewport ${expectedTs}px warning mask=0 must emit bracket stroke`).toBeDefined();
      expect(vpBaseBracket?.segments).toEqual(expectedUnclampedMask0Segments(tx, ty, expectedTs));

      for (const mask of physicalMasks) {
        const cells = buildDoorway3x3(mask, 'relic');
        const view: DungeonRenderView = {
          width: 3,
          height: 3,
          floor: 4,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells,
          corrodeTide: { phase: 'warning', floodedMask: centerFloodMask },
        };
        const rec = createOpRecorder();
        drawDungeonViewport(rec.ctx, view, vpW, vpH, 0.25, { skipPlayerToken: true });
        expect(rec.getSaveDepth()).toBe(0);

        const bracketStroke = rec.ops.find(
          (o) =>
            o.op === 'stroke' &&
            o.lineCap === 'square' &&
            o.style === p4.accentBright &&
            o.alpha >= 0.59 &&
            o.alpha <= 0.81 &&
            (o.segments?.length ?? 0) === 8,
        );
        expect(bracketStroke, `viewport ${expectedTs}px warning mask=${mask} must emit 8 L-bracket segments`).toBeDefined();
        const hw = (bracketStroke?.lineWidth ?? 0) * 0.5;

        for (const seg of bracketStroke?.segments ?? []) {
          const exact = minPaintedRectDistFromCenter(seg, hw, cx, cy);
          expect(
            exact,
            `viewport ${expectedTs}px warning mask=${mask} painted bracket dist (${(exact / expectedTs).toFixed(4)}*ts) must stay strictly > 0.40*ts`,
          ).toBeGreaterThan(expectedTs * 0.4);
          expect(exact).toBeGreaterThanOrEqual(expectedTs * 0.41 - 1e-6);
          if ((mask & DOORWAY_WEST) !== 0) {
            expect(Math.min(seg[0], seg[2]) - hw).toBeGreaterThan(tx + sillBand);
          }
          if ((mask & DOORWAY_EAST) !== 0) {
            expect(Math.max(seg[0], seg[2]) + hw).toBeLessThan(tx + expectedTs - sillBand);
          }
          if ((mask & DOORWAY_NORTH) !== 0) {
            expect(Math.min(seg[1], seg[3]) - hw).toBeGreaterThan(ty + sillBand);
          }
          if ((mask & DOORWAY_SOUTH) !== 0) {
            expect(Math.max(seg[1], seg[3]) + hw).toBeLessThan(ty + expectedTs - sillBand);
          }
        }

        // Static relic seal still re-stamps strictly above warning wash + brackets.
        const bracketIdx = rec.ops.indexOf(bracketStroke!);
        expect(
          rec.ops.slice(bracketIdx + 1).some((o) => o.op === 'stroke' && o.style === PALETTE.jadeBright),
          `viewport ${expectedTs}px warning mask=${mask} relic seal re-stamps above warning overlay`,
        ).toBe(true);
      }
    }

    // 3. Exhaustive traceCorrodeTideCornerTicks sweep with warning-phase metrics across ALL 15 non-zero masks [1..15]
    //    x ALL integer tileSizes [12..64] + edgeMask === 0 bit-identity control.
    const physicalSet = new Set<number>(physicalMasks);
    for (let tileSize = 12; tileSize <= 64; tileSize += 1) {
      const scale = tileSize / 48;
      const bracketInset = tileSize * 0.08;
      const bracketLen = tileSize * 0.2;
      const warnLw = Math.max(1.3, 1.6 * scale);
      const hw = warnLw * 0.5;
      const bracketSillInset = tileSize * 0.14 + hw;
      const sillBand = tileSize * 0.13;
      const tx = 100;
      const ty = 200;
      const cx = tx + tileSize * 0.5;
      const cy = ty + tileSize * 0.5;

      // edgeMask === 0 bit-identity control (unclamped for ts >= 16; clamped >= 0.41*ts below 16px per [6b89 #7 P2])
      const zeroRec = createOpRecorder();
      zeroRec.ctx.lineWidth = warnLw;
      zeroRec.ctx.lineCap = 'square';
      zeroRec.ctx.beginPath();
      traceCorrodeTideCornerTicks(zeroRec.ctx, tx, ty, tileSize, bracketInset, bracketLen, bracketSillInset, hw, 0);
      zeroRec.ctx.stroke();
      if (tileSize >= 16) {
        expect(zeroRec.ops[0]?.segments).toEqual(expectedUnclampedMask0Segments(tx, ty, tileSize));
      } else {
        const zeroSegs = zeroRec.ops[0]?.segments ?? [];
        expect(zeroSegs, `warning trace ts=${tileSize} mask=0 emits 8 clamped segments`).toHaveLength(8);
        for (const seg of zeroSegs) {
          expect(Math.hypot(seg[2] - seg[0], seg[3] - seg[1])).toBeGreaterThan(0);
          expect(minPaintedRectDistFromCenter(seg, hw, cx, cy)).toBeGreaterThanOrEqual(tileSize * 0.41 - 1e-6);
        }
      }

      for (let edgeMask = 1; edgeMask <= 15; edgeMask += 1) {
        const rec = createOpRecorder();
        rec.ctx.lineWidth = warnLw;
        rec.ctx.lineCap = 'square';
        rec.ctx.beginPath();
        traceCorrodeTideCornerTicks(
          rec.ctx,
          tx,
          ty,
          tileSize,
          bracketInset,
          bracketLen,
          bracketSillInset,
          hw,
          edgeMask,
        );
        rec.ctx.stroke();
        const strokeOp = rec.ops[0];
        expect(strokeOp, `warning trace ts=${tileSize} mask=${edgeMask} emits stroke`).toBeDefined();
        const segs = strokeOp?.segments ?? [];
        if (tileSize < 16 || physicalSet.has(edgeMask) || tileSize >= 19) {
          expect(segs, `warning trace ts=${tileSize} mask=${edgeMask} emits 8 segments`).toHaveLength(8);
        }
        for (const seg of segs) {
          const len = Math.hypot(seg[2] - seg[0], seg[3] - seg[1]);
          expect(len, `warning trace ts=${tileSize} mask=${edgeMask} non-zero arm length`).toBeGreaterThan(0);
          const exact = minPaintedRectDistFromCenter(seg, hw, cx, cy);
          expect(
            exact,
            `warning trace ts=${tileSize} mask=${edgeMask} exact clearance (${(exact / tileSize).toFixed(4)}*ts) > 0.40*ts`,
          ).toBeGreaterThan(tileSize * 0.4);
          if (tileSize >= 16) {
            expect(exact).toBeGreaterThanOrEqual(tileSize * 0.41 - 1e-6);
            const minX = Math.min(seg[0], seg[2]) - hw;
            const maxX = Math.max(seg[0], seg[2]) + hw;
            const minY = Math.min(seg[1], seg[3]) - hw;
            const maxY = Math.max(seg[1], seg[3]) + hw;
            if ((edgeMask & DOORWAY_WEST) !== 0) {
              expect(minX, `warning trace ts=${tileSize} mask=${edgeMask} clears West sill`).toBeGreaterThan(tx + sillBand);
            }
            if ((edgeMask & DOORWAY_EAST) !== 0) {
              expect(maxX, `warning trace ts=${tileSize} mask=${edgeMask} clears East sill`).toBeLessThan(
                tx + tileSize - sillBand,
              );
            }
            if ((edgeMask & DOORWAY_NORTH) !== 0) {
              expect(minY, `warning trace ts=${tileSize} mask=${edgeMask} clears North sill`).toBeGreaterThan(ty + sillBand);
            }
            if ((edgeMask & DOORWAY_SOUTH) !== 0) {
              expect(maxY, `warning trace ts=${tileSize} mask=${edgeMask} clears South sill`).toBeLessThan(
                ty + tileSize - sillBand,
              );
            }
          }
        }
      }
    }
  });

  it('[2ebd #2 P1] 4F corrodeTide surge-phase Layer 2 solid rim stays strictly outside 0.40*tileSize room seal bounds on flooded doorway-threshold tiles & 16px tiles while preserving sill clearance & edgeMask === 0 (ts >= 20) bit-identity', () => {
    const DOORWAY_EAST = 1;
    const DOORWAY_WEST = 2;
    const DOORWAY_NORTH = 4;
    const DOORWAY_SOUTH = 8;

    const buildDoorway3x3 = (
      mask: number,
      marker: DungeonRenderCell['marker'] = 'none',
    ): readonly DungeonRenderCell[] => {
      const cells: DungeonRenderCell[] = [];
      const isHoriz = (mask & (DOORWAY_EAST | DOORWAY_WEST)) !== 0;
      const isVert = (mask & (DOORWAY_NORTH | DOORWAY_SOUTH)) !== 0;
      for (let y = 0; y < 3; y += 1) {
        for (let x = 0; x < 3; x += 1) {
          if (x === 1 && y === 1) {
            cells.push({ x, y, walkable: true, fog: 'visible', marker, hasLantern: false, isCorridor: mask !== 0 });
          } else if (mask === 0) {
            cells.push({ x, y, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false });
          } else if (isHoriz) {
            if (y === 0 || y === 2) {
              cells.push({ x, y, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
            } else if (x === 0) {
              cells.push({
                x,
                y,
                walkable: true,
                fog: 'visible',
                marker: 'none',
                hasLantern: false,
                isCorridor: (mask & DOORWAY_WEST) === 0,
              });
            } else {
              cells.push({
                x,
                y,
                walkable: true,
                fog: 'visible',
                marker: 'none',
                hasLantern: false,
                isCorridor: (mask & DOORWAY_EAST) === 0,
              });
            }
          } else if (isVert) {
            if (x === 0 || x === 2) {
              cells.push({ x, y, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
            } else if (y === 0) {
              cells.push({
                x,
                y,
                walkable: true,
                fog: 'visible',
                marker: 'none',
                hasLantern: false,
                isCorridor: (mask & DOORWAY_NORTH) === 0,
              });
            } else {
              cells.push({
                x,
                y,
                walkable: true,
                fog: 'visible',
                marker: 'none',
                hasLantern: false,
                isCorridor: (mask & DOORWAY_SOUTH) === 0,
              });
            }
          }
        }
      }
      return cells;
    };

    const collectStrokedSegments = (op: RecordedOp): readonly (readonly [number, number, number, number])[] => {
      const out: Array<readonly [number, number, number, number]> = [...(op.segments ?? [])];
      for (const [rx, ry, rw, rh] of op.rects ?? []) {
        out.push(
          [rx, ry, rx + rw, ry],
          [rx + rw, ry, rx + rw, ry + rh],
          [rx, ry + rh, rx + rw, ry + rh],
          [rx, ry, rx, ry + rh],
        );
      }
      return out;
    };

    const minPaintedRectDistFromCenter = (
      seg: readonly [number, number, number, number],
      hw: number,
      cx: number,
      cy: number,
    ): number => {
      const [x0, y0, x1, y1] = seg;
      const minX = Math.min(x0, x1) - hw;
      const maxX = Math.max(x0, x1) + hw;
      const minY = Math.min(y0, y1) - hw;
      const maxY = Math.max(y0, y1) + hw;
      const px = Math.max(minX, Math.min(cx, maxX));
      const py = Math.max(minY, Math.min(cy, maxY));
      return Math.hypot(cx - px, cy - py);
    };

    const centerFloodMask = [false, false, false, false, true, false, false, false, false];
    const physicalMasks = [
      DOORWAY_EAST,
      DOORWAY_WEST,
      DOORWAY_EAST | DOORWAY_WEST,
      DOORWAY_NORTH,
      DOORWAY_SOUTH,
      DOORWAY_NORTH | DOORWAY_SOUTH,
    ] as const;
    const sampleTileSizes = [12, 16, 20, 24, 32, 40, 48, 56, 64] as const;
    const p4 = FLOOR_THEMES[4].palette;
    const surgeRimStyle = withAlpha(p4.accentBright, 0.82);

    // 1. Standalone drawCorrodeTideOverlay (phase === 'surge') across edgeMask === 0 & all 6 doorway masks x 9 tileSizes
    for (const tileSize of sampleTileSizes) {
      const sillBand = tileSize * 0.13;
      const minClearR = tileSize * 0.4;
      const tx = tileSize;
      const ty = tileSize;
      const cx = tx + tileSize * 0.5;
      const cy = ty + tileSize * 0.5;

      // edgeMask === 0 control: closed solid rect; bit-identical for tileSize >= 20, clamped > 0.40*ts for tileSize < 20
      const baseRec = createOpRecorder();
      const baseCells = buildDoorway3x3(0);
      drawCorrodeTideOverlay(
        baseRec.ctx,
        { phase: 'surge', floodedMask: centerFloodMask },
        3,
        3,
        baseCells,
        0,
        0,
        tileSize,
        FLOOR_THEMES[4],
        0.25,
        baseCells,
        null,
      );
      expect(baseRec.getSaveDepth()).toBe(0);
      const baseRim = baseRec.ops.find((o) => o.op === 'stroke' && o.style === surgeRimStyle);
      expect(baseRim, `standalone surge ts=${tileSize} mask=0 must emit rim stroke`).toBeDefined();
      if (baseRim !== undefined) {
        const baseHw = baseRim.lineWidth * 0.5;
        if (tileSize >= 16) {
          expect(baseRim.rects ?? [], `standalone surge ts=${tileSize} mask=0 must emit 1 closed rect`).toHaveLength(1);
        }
        if (tileSize >= 20) {
          const expectedInset = tileSize * 0.06;
          const expectedSize = tileSize - expectedInset * 2;
          expect(baseRim.rects?.[0]).toEqual([tx + expectedInset, ty + expectedInset, expectedSize, expectedSize]);
        }
        const baseSegs = collectStrokedSegments(baseRim);
        expect(baseSegs.length, `standalone surge ts=${tileSize} mask=0 emits segments`).toBeGreaterThanOrEqual(4);
        for (const seg of baseSegs) {
          expect(Math.min(seg[0], seg[2]) - baseHw, `surge ts=${tileSize} mask=0 outer left inside tile`).toBeGreaterThanOrEqual(tx - 1e-6);
          expect(Math.max(seg[0], seg[2]) + baseHw, `surge ts=${tileSize} mask=0 outer right inside tile`).toBeLessThanOrEqual(tx + tileSize + 1e-6);
          expect(Math.min(seg[1], seg[3]) - baseHw, `surge ts=${tileSize} mask=0 outer top inside tile`).toBeGreaterThanOrEqual(ty - 1e-6);
          expect(Math.max(seg[1], seg[3]) + baseHw, `surge ts=${tileSize} mask=0 outer bottom inside tile`).toBeLessThanOrEqual(ty + tileSize + 1e-6);
          const exact = minPaintedRectDistFromCenter(seg, baseHw, cx, cy);
          expect(
            exact,
            `standalone surge ts=${tileSize} mask=0 painted rim dist (${(exact / tileSize).toFixed(4)}*ts) must stay strictly > 0.40*ts`,
          ).toBeGreaterThan(minClearR);
        }
      }

      // All 6 real doorway masks (marked with room seal so center clearance applies; unmarked doorways keep unbroken rims per [WORLD-AUD-11.2])
      for (const mask of physicalMasks) {
        const cells = buildDoorway3x3(mask, 'relic');
        const rec = createOpRecorder();
        drawCorrodeTideOverlay(
          rec.ctx,
          { phase: 'surge', floodedMask: centerFloodMask },
          3,
          3,
          cells,
          0,
          0,
          tileSize,
          FLOOR_THEMES[4],
          0.25,
          cells,
          null,
        );
        expect(rec.getSaveDepth()).toBe(0);
        const rimOp = rec.ops.find((o) => o.op === 'stroke' && o.style === surgeRimStyle);
        expect(rimOp, `standalone surge ts=${tileSize} mask=${mask} must emit rim stroke`).toBeDefined();
        if (rimOp === undefined) continue;
        expect(rimOp.lineCap).toBe('square');
        const segs = collectStrokedSegments(rimOp);
        expect(segs.length, `standalone surge ts=${tileSize} mask=${mask} must emit rim segments`).toBeGreaterThanOrEqual(4);
        const hw = rimOp.lineWidth * 0.5;

        for (const seg of segs) {
          const len = Math.hypot(seg[2] - seg[0], seg[3] - seg[1]);
          expect(len, `standalone surge ts=${tileSize} mask=${mask} positive segment length`).toBeGreaterThan(0);
          const exact = minPaintedRectDistFromCenter(seg, hw, cx, cy);
          expect(
            exact,
            `standalone surge ts=${tileSize} mask=${mask} painted rim dist (${(exact / tileSize).toFixed(4)}*ts) must stay strictly > 0.40*ts`,
          ).toBeGreaterThan(minClearR);
          const minX = Math.min(seg[0], seg[2]) - hw;
          const maxX = Math.max(seg[0], seg[2]) + hw;
          const minY = Math.min(seg[1], seg[3]) - hw;
          const maxY = Math.max(seg[1], seg[3]) + hw;
          expect(minX, `surge ts=${tileSize} mask=${mask} left within tile`).toBeGreaterThanOrEqual(tx - 1e-6);
          expect(maxX, `surge ts=${tileSize} mask=${mask} right within tile`).toBeLessThanOrEqual(tx + tileSize + 1e-6);
          expect(minY, `surge ts=${tileSize} mask=${mask} top within tile`).toBeGreaterThanOrEqual(ty - 1e-6);
          expect(maxY, `surge ts=${tileSize} mask=${mask} bottom within tile`).toBeLessThanOrEqual(ty + tileSize + 1e-6);
          if (tileSize >= 16) {
            expect(
              exact,
              `standalone surge ts=${tileSize} mask=${mask} painted rim dist must clear >= 0.41*ts`,
            ).toBeGreaterThanOrEqual(tileSize * 0.41 - 1e-6);
            if ((mask & DOORWAY_WEST) !== 0) {
              expect(minX, `surge ts=${tileSize} mask=${mask} clears West sill`).toBeGreaterThan(tx + sillBand);
            }
            if ((mask & DOORWAY_EAST) !== 0) {
              expect(maxX, `surge ts=${tileSize} mask=${mask} clears East sill`).toBeLessThan(tx + tileSize - sillBand);
            }
            if ((mask & DOORWAY_NORTH) !== 0) {
              expect(minY, `surge ts=${tileSize} mask=${mask} clears North sill`).toBeGreaterThan(ty + sillBand);
            }
            if ((mask & DOORWAY_SOUTH) !== 0) {
              expect(maxY, `surge ts=${tileSize} mask=${mask} clears South sill`).toBeLessThan(ty + tileSize - sillBand);
            }
          }
        }

        // At standard viewport sizes (ts >= 32), non-doorway edges remain full unbroken solid spans
        // (5 segments on single doorway, 6 on dual opposite doorway) — clearly escalated vs 'warning' brackets!
        if (tileSize >= 32) {
          const isDual = mask === (DOORWAY_EAST | DOORWAY_WEST) || mask === (DOORWAY_NORTH | DOORWAY_SOUTH);
          expect(segs, `surge ts=${tileSize} mask=${mask} keeps unbroken non-doorway solid edges`).toHaveLength(
            isDual ? 6 : 5,
          );
        }

        // Unmarked ('none') doorway tiles disable phantom room-seal cutout and emit 4 unbroken solid sides
        // across all ts >= 16 while still strictly clearing the 0.13*ts doorway sill band ([WORLD-AUD-11.2]).
        if (tileSize >= 16) {
          const unmarkedCells = buildDoorway3x3(mask, 'none');
          const unmarkedRec = createOpRecorder();
          drawCorrodeTideOverlay(
            unmarkedRec.ctx,
            { phase: 'surge', floodedMask: centerFloodMask },
            3,
            3,
            unmarkedCells,
            0,
            0,
            tileSize,
            FLOOR_THEMES[4],
            0.25,
            unmarkedCells,
            null,
          );
          const unmarkedRim = unmarkedRec.ops.find((o) => o.op === 'stroke' && o.style === surgeRimStyle);
          expect(unmarkedRim, `unmarked surge ts=${tileSize} mask=${mask} emits rim stroke`).toBeDefined();
          if (unmarkedRim !== undefined) {
            const unmarkedSegs = collectStrokedSegments(unmarkedRim);
            expect(unmarkedSegs, `unmarked surge ts=${tileSize} mask=${mask} emits 4 unbroken solid edges`).toHaveLength(4);
            const uHw = unmarkedRim.lineWidth * 0.5;
            for (const seg of unmarkedSegs) {
              if ((mask & DOORWAY_WEST) !== 0) {
                expect(Math.min(seg[0], seg[2]) - uHw).toBeGreaterThan(tx + sillBand);
              }
              if ((mask & DOORWAY_EAST) !== 0) {
                expect(Math.max(seg[0], seg[2]) + uHw).toBeLessThan(tx + tileSize - sillBand);
              }
              if ((mask & DOORWAY_NORTH) !== 0) {
                expect(Math.min(seg[1], seg[3]) - uHw).toBeGreaterThan(ty + sillBand);
              }
              if ((mask & DOORWAY_SOUTH) !== 0) {
                expect(Math.max(seg[1], seg[3]) + uHw).toBeLessThan(ty + tileSize - sillBand);
              }
            }
          }
        }
      }
    }

    // 2. drawDungeonViewport (phase === 'surge') on flooded doorway-threshold tiles bearing static room seals ('relic'):
    //    verifies 0 surge rim strokes intrude inside 0.40*tileSize, doorway sills stay cleared,
    //    edgeMask === 0 keeps bit-identical closed rect, and static relic seals re-stamp above surge overlay.
    for (const [vpW, vpH, expectedTs] of [
      [200, 180, 48],
      [300, 260, 64],
    ] as const) {
      const originX = Math.round(vpW * 0.5 - 1.5 * expectedTs);
      const originY = Math.round(vpH * 0.5 - 1.5 * expectedTs);
      const tx = originX + expectedTs;
      const ty = originY + expectedTs;
      const cx = tx + expectedTs * 0.5;
      const cy = ty + expectedTs * 0.5;
      const sillBand = expectedTs * 0.13;

      const vpBaseRec = createOpRecorder();
      drawDungeonViewport(
        vpBaseRec.ctx,
        {
          width: 3,
          height: 3,
          floor: 4,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells: buildDoorway3x3(0, 'relic'),
          corrodeTide: { phase: 'surge', floodedMask: centerFloodMask },
        },
        vpW,
        vpH,
        0.25,
        { skipPlayerToken: true },
      );
      expect(vpBaseRec.getSaveDepth()).toBe(0);
      const vpBaseRim = vpBaseRec.ops.find((o) => o.op === 'stroke' && o.style === surgeRimStyle);
      expect(vpBaseRim, `viewport ${expectedTs}px surge mask=0 emits rim`).toBeDefined();
      expect(vpBaseRim?.rects).toEqual([[tx + expectedTs * 0.06, ty + expectedTs * 0.06, expectedTs * 0.88, expectedTs * 0.88]]);

      for (const mask of physicalMasks) {
        const cells = buildDoorway3x3(mask, 'relic');
        const view: DungeonRenderView = {
          width: 3,
          height: 3,
          floor: 4,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells,
          corrodeTide: { phase: 'surge', floodedMask: centerFloodMask },
        };
        const rec = createOpRecorder();
        drawDungeonViewport(rec.ctx, view, vpW, vpH, 0.25, { skipPlayerToken: true });
        expect(rec.getSaveDepth()).toBe(0);

        const rimStroke = rec.ops.find((o) => o.op === 'stroke' && o.style === surgeRimStyle);
        expect(rimStroke, `viewport ${expectedTs}px surge mask=${mask} emits rim`).toBeDefined();
        if (rimStroke === undefined) continue;
        const hw = rimStroke.lineWidth * 0.5;
        for (const seg of collectStrokedSegments(rimStroke)) {
          const exact = minPaintedRectDistFromCenter(seg, hw, cx, cy);
          expect(
            exact,
            `viewport ${expectedTs}px surge mask=${mask} painted rim dist (${(exact / expectedTs).toFixed(4)}*ts) > 0.40*ts`,
          ).toBeGreaterThan(expectedTs * 0.4);
          expect(exact).toBeGreaterThanOrEqual(expectedTs * 0.41 - 1e-6);
          if ((mask & DOORWAY_WEST) !== 0) {
            expect(Math.min(seg[0], seg[2]) - hw).toBeGreaterThan(tx + sillBand);
          }
          if ((mask & DOORWAY_EAST) !== 0) {
            expect(Math.max(seg[0], seg[2]) + hw).toBeLessThan(tx + expectedTs - sillBand);
          }
          if ((mask & DOORWAY_NORTH) !== 0) {
            expect(Math.min(seg[1], seg[3]) - hw).toBeGreaterThan(ty + sillBand);
          }
          if ((mask & DOORWAY_SOUTH) !== 0) {
            expect(Math.max(seg[1], seg[3]) + hw).toBeLessThan(ty + expectedTs - sillBand);
          }
        }

        const rimIdx = rec.ops.indexOf(rimStroke);
        expect(
          rec.ops.slice(rimIdx + 1).some((o) => o.op === 'stroke' && o.style === PALETTE.jadeBright),
          `viewport ${expectedTs}px surge mask=${mask} relic seal re-stamps above surge rim`,
        ).toBe(true);
      }
    }

    // 3. Exhaustive traceCorrodeTideSurgeRim sweep across edgeMask === 0 & ALL 15 non-zero masks [1..15]
    //    x ALL integer tileSizes [12..64].
    const physicalSet = new Set<number>(physicalMasks);
    for (let tileSize = 12; tileSize <= 64; tileSize += 1) {
      const scale = tileSize / 48;
      const rimInset = tileSize * 0.06;
      const surgeRimLw = Math.max(1.5, 1.85 * scale);
      const hw = surgeRimLw * 0.5;
      const rimSillInset = tileSize * 0.14 + hw;
      const sillBand = tileSize * 0.13;
      const tx = 100;
      const ty = 200;
      const cx = tx + tileSize * 0.5;
      const cy = ty + tileSize * 0.5;

      // edgeMask === 0 control
      const zeroRec = createOpRecorder();
      zeroRec.ctx.lineWidth = surgeRimLw;
      zeroRec.ctx.lineCap = 'square';
      zeroRec.ctx.beginPath();
      traceCorrodeTideSurgeRim(zeroRec.ctx, tx, ty, tileSize, rimInset, rimSillInset, hw, 0);
      zeroRec.ctx.stroke();
      const zeroOp = zeroRec.ops[0];
      expect(zeroOp, `surge trace ts=${tileSize} mask=0 emits stroke`).toBeDefined();
      if (zeroOp !== undefined) {
        if (tileSize >= 16) {
          expect(zeroOp.rects ?? []).toHaveLength(1);
        }
        if (tileSize >= 20) {
          const expectedSize = tileSize - rimInset * 2;
          expect(zeroOp.rects?.[0]).toEqual([tx + rimInset, ty + rimInset, expectedSize, expectedSize]);
        }
        const zeroSegs = collectStrokedSegments(zeroOp);
        expect(zeroSegs.length, `surge trace ts=${tileSize} mask=0 emits segments`).toBeGreaterThanOrEqual(4);
        for (const seg of zeroSegs) {
          expect(Math.min(seg[0], seg[2]) - hw, `surge trace ts=${tileSize} mask=0 left within tile`).toBeGreaterThanOrEqual(tx - 1e-6);
          expect(Math.max(seg[0], seg[2]) + hw, `surge trace ts=${tileSize} mask=0 right within tile`).toBeLessThanOrEqual(tx + tileSize + 1e-6);
          expect(Math.min(seg[1], seg[3]) - hw, `surge trace ts=${tileSize} mask=0 top within tile`).toBeGreaterThanOrEqual(ty - 1e-6);
          expect(Math.max(seg[1], seg[3]) + hw, `surge trace ts=${tileSize} mask=0 bottom within tile`).toBeLessThanOrEqual(ty + tileSize + 1e-6);
          const exact = minPaintedRectDistFromCenter(seg, hw, cx, cy);
          expect(
            exact,
            `surge trace ts=${tileSize} mask=0 exact clearance (${(exact / tileSize).toFixed(4)}*ts) > 0.40*ts`,
          ).toBeGreaterThan(tileSize * 0.4);
        }
      }

      for (let edgeMask = 1; edgeMask <= 15; edgeMask += 1) {
        const rec = createOpRecorder();
        rec.ctx.lineWidth = surgeRimLw;
        rec.ctx.lineCap = 'square';
        rec.ctx.beginPath();
        traceCorrodeTideSurgeRim(rec.ctx, tx, ty, tileSize, rimInset, rimSillInset, hw, edgeMask);
        rec.ctx.stroke();
        const strokeOp = rec.ops[0];
        expect(strokeOp, `surge trace ts=${tileSize} mask=${edgeMask} emits stroke`).toBeDefined();
        if (strokeOp === undefined) continue;
        const segs = collectStrokedSegments(strokeOp);
        if (tileSize < 16 || physicalSet.has(edgeMask) || tileSize >= 22) {
          expect(segs.length, `surge trace ts=${tileSize} mask=${edgeMask} emits rim segments`).toBeGreaterThanOrEqual(4);
        }
        for (const seg of segs) {
          const len = Math.hypot(seg[2] - seg[0], seg[3] - seg[1]);
          expect(len, `surge trace ts=${tileSize} mask=${edgeMask} positive segment length`).toBeGreaterThan(0);
          const exact = minPaintedRectDistFromCenter(seg, hw, cx, cy);
          expect(
            exact,
            `surge trace ts=${tileSize} mask=${edgeMask} exact clearance (${(exact / tileSize).toFixed(4)}*ts) > 0.40*ts`,
          ).toBeGreaterThan(tileSize * 0.4);
          const minX = Math.min(seg[0], seg[2]) - hw;
          const maxX = Math.max(seg[0], seg[2]) + hw;
          const minY = Math.min(seg[1], seg[3]) - hw;
          const maxY = Math.max(seg[1], seg[3]) + hw;
          expect(minX, `surge trace ts=${tileSize} mask=${edgeMask} left within tile`).toBeGreaterThanOrEqual(tx - 1e-6);
          expect(maxX, `surge trace ts=${tileSize} mask=${edgeMask} right within tile`).toBeLessThanOrEqual(tx + tileSize + 1e-6);
          expect(minY, `surge trace ts=${tileSize} mask=${edgeMask} top within tile`).toBeGreaterThanOrEqual(ty - 1e-6);
          expect(maxY, `surge trace ts=${tileSize} mask=${edgeMask} bottom within tile`).toBeLessThanOrEqual(ty + tileSize + 1e-6);
          if (tileSize >= 16) {
            expect(exact).toBeGreaterThanOrEqual(tileSize * 0.41 - 1e-6);
            if ((edgeMask & DOORWAY_WEST) !== 0) {
              expect(minX, `surge trace ts=${tileSize} mask=${edgeMask} clears West sill`).toBeGreaterThan(tx + sillBand);
            }
            if ((edgeMask & DOORWAY_EAST) !== 0) {
              expect(maxX, `surge trace ts=${tileSize} mask=${edgeMask} clears East sill`).toBeLessThan(
                tx + tileSize - sillBand,
              );
            }
            if ((edgeMask & DOORWAY_NORTH) !== 0) {
              expect(minY, `surge trace ts=${tileSize} mask=${edgeMask} clears North sill`).toBeGreaterThan(ty + sillBand);
            }
            if ((edgeMask & DOORWAY_SOUTH) !== 0) {
              expect(maxY, `surge trace ts=${tileSize} mask=${edgeMask} clears South sill`).toBeLessThan(
                ty + tileSize - sillBand,
              );
            }
          }
        }
      }
    }

    // 3b. [R1 079683a1 P2] Tiny tiles (tileSize = 6..15, incl. TINY_SKIP_SIZES = 8) & adversarial
    //     large-halfLw direct calls must NEVER bleed outside [tx, tx + tileSize] nor intrude <= 0.40*ts.
    const adversarialSmallCases: readonly (readonly [number, number, number, number, number])[] = [
      [8, 8 * 0.06, 8 * 0.14 + 0.75, 0.75, 0],
      [7, 7 * 0.06, 7 * 0.14 + 0.75, 0.75, 0],
      [6, 6 * 0.06, 6 * 0.14 + 0.75, 0.75, 0],
      [13, 13 * 0.06, 13 * 0.14 + 0.75, 0.75, 0],
      [15, 15 * 0.06, 15 * 0.14 + 0.75, 0.75, 0],
      [18, 1.08, 4.52, 2.0, 0],
      [18, 0.5, 4.52, 2.0, DOORWAY_EAST],
      [24, 1.44, 5.36, 2.0, 0],
      [24, 1.44, 5.36, 100.0, 0],
    ];
    for (const [ts, rInset, rSill, advHw, mask] of adversarialSmallCases) {
      const advRec = createOpRecorder();
      advRec.ctx.lineWidth = advHw * 2;
      advRec.ctx.lineCap = 'square';
      advRec.ctx.beginPath();
      traceCorrodeTideSurgeRim(advRec.ctx, 100, 200, ts, rInset, rSill, advHw, mask);
      advRec.ctx.stroke();
      const advOp = advRec.ops[0];
      expect(advOp, `adv ts=${ts} hw=${advHw} mask=${mask} emits stroke op`).toBeDefined();
      if (advOp === undefined) continue;
      const advSegs = collectStrokedSegments(advOp);
      for (const seg of advSegs) {
        expect(Math.min(seg[0], seg[2]) - advHw, `adv ts=${ts} hw=${advHw} mask=${mask} left`).toBeGreaterThanOrEqual(100 - 1e-6);
        expect(Math.max(seg[0], seg[2]) + advHw, `adv ts=${ts} hw=${advHw} mask=${mask} right`).toBeLessThanOrEqual(100 + ts + 1e-6);
        expect(Math.min(seg[1], seg[3]) - advHw, `adv ts=${ts} hw=${advHw} mask=${mask} top`).toBeGreaterThanOrEqual(200 - 1e-6);
        expect(Math.max(seg[1], seg[3]) + advHw, `adv ts=${ts} hw=${advHw} mask=${mask} bottom`).toBeLessThanOrEqual(200 + ts + 1e-6);
        const exact = minPaintedRectDistFromCenter(seg, advHw, 100 + ts * 0.5, 200 + ts * 0.5);
        expect(exact, `adv ts=${ts} hw=${advHw} mask=${mask} clearance > 0.40*ts`).toBeGreaterThan(ts * 0.4);
      }
    }

    // 4. [R47-4c] Defensive hardening of exported traceCorrodeTideSurgeRim:
    //    must no-op (0 segments & 0 rects) on non-finite / non-positive / negative / inverted metrics,
    //    mask edgeMask to 4 bits, and skip corners pushed strictly inside clearRadius.
    const malformedCases: readonly (readonly [number, number, number, number, number, number, number])[] = [
      [Number.NaN, 0, 48, 2.88, 7.645, 0.925, 1],
      [0, Number.POSITIVE_INFINITY, 48, 2.88, 7.645, 0.925, 1],
      [0, 0, Number.POSITIVE_INFINITY, 2.88, 7.645, 0.925, 0],
      [0, 0, Number.POSITIVE_INFINITY, 2.88, 7.645, 0.925, 1],
      [0, 0, 0, 2.88, 7.645, 0.925, 0],
      [0, 0, -16, 2.88, 7.645, 0.925, 1],
      [0, 0, 48, -1, 7.645, 0.925, 0],
      [0, 0, 48, 2.88, -1, 0.925, 1],
      [0, 0, 48, 2.88, 7.645, Number.NaN, 1],
      [0, 0, 48, 2.88, 7.645, -0.5, 1],
      [0, 0, 48, 2.88, 7.645, 0.925, Number.NaN],
      [0, 0, 16, 8, 2.99, 0.75, 0],
      [0, 0, 16, 10, 2.99, 0.75, 0],
      [0, 0, 48, 24, 7.645, 0.925, 0],
    ];
    for (const [tx, ty, ts, rIns, sIns, hLw, mask] of malformedCases) {
      const mRec = createOpRecorder();
      mRec.ctx.beginPath();
      traceCorrodeTideSurgeRim(mRec.ctx, tx, ty, ts, rIns, sIns, hLw, mask);
      mRec.ctx.stroke();
      const mOp = mRec.ops[0];
      expect(mOp, `malformed traceCorrodeTideSurgeRim(${tx},${ty},${ts},${rIns},${sIns},${hLw},${mask}) records stroke op`).toBeDefined();
      expect(
        mOp === undefined ? 0 : collectStrokedSegments(mOp).length,
        `malformed traceCorrodeTideSurgeRim(${tx},${ty},${ts},${rIns},${sIns},${hLw},${mask}) must emit 0 geometry`,
      ).toBe(0);
    }

    // 4-bit edgeMask masking: edgeMask=16 matches edgeMask=0, edgeMask=17 matches edgeMask=1 bit-identically.
    const mask0Rec = createOpRecorder();
    mask0Rec.ctx.beginPath();
    traceCorrodeTideSurgeRim(mask0Rec.ctx, 0, 0, 48, 2.88, 7.645, 0.925, 0);
    mask0Rec.ctx.stroke();
    const mask16Rec = createOpRecorder();
    mask16Rec.ctx.beginPath();
    traceCorrodeTideSurgeRim(mask16Rec.ctx, 0, 0, 48, 2.88, 7.645, 0.925, 16);
    mask16Rec.ctx.stroke();
    expect(mask16Rec.ops[0]?.rects ?? []).toEqual(mask0Rec.ops[0]?.rects ?? []);
    expect(mask16Rec.ops[0]?.segments ?? []).toEqual(mask0Rec.ops[0]?.segments ?? []);

    const mask1Rec = createOpRecorder();
    mask1Rec.ctx.beginPath();
    traceCorrodeTideSurgeRim(mask1Rec.ctx, 0, 0, 48, 2.88, 7.645, 0.925, 1);
    mask1Rec.ctx.stroke();
    const mask17Rec = createOpRecorder();
    mask17Rec.ctx.beginPath();
    traceCorrodeTideSurgeRim(mask17Rec.ctx, 0, 0, 48, 2.88, 7.645, 0.925, 17);
    mask17Rec.ctx.stroke();
    expect(mask17Rec.ops[0]?.rects ?? []).toEqual(mask1Rec.ops[0]?.rects ?? []);
    expect(mask17Rec.ops[0]?.segments ?? []).toEqual(mask1Rec.ops[0]?.segments ?? []);

    // Rim pushed strictly inside clearRadius emits 0 segments & 0 rects.
    const insideRec = createOpRecorder();
    insideRec.ctx.beginPath();
    traceCorrodeTideSurgeRim(insideRec.ctx, 0, 0, 48, 2.88, 20, 1, 15);
    insideRec.ctx.stroke();
    const insideOp = insideRec.ops[0];
    expect(insideOp, 'inside clearRadius records stroke op').toBeDefined();
    expect(insideOp === undefined ? 0 : collectStrokedSegments(insideOp).length, 'rim inside clearRadius emits 0 segments').toBe(0);
  });

  it('[6b89 #7 P2] traceCorrodeTideCornerTicks never bleeds OOB or intrudes room seals across ts=1..64 x edgeMask=0..15 + adversarial halfLw, preserving ts>=16 mask=0 bit-identity and <16px parity', () => {
    const minRectDist = (
      seg: readonly [number, number, number, number],
      hw: number,
      cx: number,
      cy: number,
    ): number => {
      const [x0, y0, x1, y1] = seg;
      const minX = Math.min(x0, x1) - hw;
      const maxX = Math.max(x0, x1) + hw;
      const minY = Math.min(y0, y1) - hw;
      const maxY = Math.max(y0, y1) + hw;
      const px = Math.max(minX, Math.min(cx, maxX));
      const py = Math.max(minY, Math.min(cy, maxY));
      return Math.hypot(cx - px, cy - py);
    };

    const modes: readonly (readonly [string, number, number, (ts: number) => number])[] = [
      ['explored', 0.08, 0.14, (ts) => Math.max(1.0, (1.28 * ts) / 48)],
      ['calm', 0.08, 0.14, (ts) => Math.max(1.1, (1.35 * ts) / 48)],
      ['warning', 0.08, 0.2, (ts) => Math.max(1.3, (1.6 * ts) / 48)],
    ];

    const tx = 100;
    const ty = 200;

    // 1. Exhaustive sweep across ts = 1..64 (including 6..15 tiny tiles) x edgeMask = 0..15 x 3 modes.
    for (const [mode, insetFactor, tickFactor, lwFn] of modes) {
      for (let ts = 1; ts <= 64; ts += 1) {
        const inset = ts * insetFactor;
        const tick = ts * tickFactor;
        const lw = lwFn(ts);
        const hw = lw * 0.5;
        const sillInset = ts * 0.14 + hw;
        const cx = tx + ts * 0.5;
        const cy = ty + ts * 0.5;
        const clearR = ts * 0.41;

        let mask0Segs: readonly (readonly [number, number, number, number])[] = [];
        for (let mask = 0; mask <= 15; mask += 1) {
          const rec = createOpRecorder();
          rec.ctx.lineWidth = lw;
          rec.ctx.lineCap = 'square';
          rec.ctx.beginPath();
          traceCorrodeTideCornerTicks(rec.ctx, tx, ty, ts, inset, tick, sillInset, hw, mask);
          rec.ctx.stroke();
          expect(rec.getSaveDepth()).toBe(0);
          const strokeOp = rec.ops[0];
          expect(strokeOp, `${mode} ts=${ts} mask=${mask} records stroke`).toBeDefined();
          const segs = strokeOp?.segments ?? [];
          if (mask === 0) {
            mask0Segs = segs;
            if (ts >= 16) {
              const x0 = tx + inset;
              const y0 = ty + inset;
              const x1 = tx + ts - inset;
              const y1 = ty + ts - inset;
              expect(segs, `${mode} ts=${ts} mask=0 stays 0-ULP bit-identical`).toEqual([
                [x0, y0 + tick, x0, y0],
                [x0, y0, x0 + tick, y0],
                [x1 - tick, y0, x1, y0],
                [x1, y0, x1, y0 + tick],
                [x0, y1 - tick, x0, y1],
                [x0, y1, x0 + tick, y1],
                [x1 - tick, y1, x1, y1],
                [x1, y1, x1, y1 - tick],
              ]);
            }
          } else if (ts < 16) {
            expect(segs, `${mode} ts=${ts} mask=${mask} matches mask=0 below 16px`).toEqual(mask0Segs);
          }

          for (const seg of segs) {
            const minX = Math.min(seg[0], seg[2]) - hw;
            const maxX = Math.max(seg[0], seg[2]) + hw;
            const minY = Math.min(seg[1], seg[3]) - hw;
            const maxY = Math.max(seg[1], seg[3]) + hw;
            expect(minX, `${mode} ts=${ts} mask=${mask} left within tile`).toBeGreaterThanOrEqual(tx - 1e-6);
            expect(maxX, `${mode} ts=${ts} mask=${mask} right within tile`).toBeLessThanOrEqual(tx + ts + 1e-6);
            expect(minY, `${mode} ts=${ts} mask=${mask} top within tile`).toBeGreaterThanOrEqual(ty - 1e-6);
            expect(maxY, `${mode} ts=${ts} mask=${mask} bottom within tile`).toBeLessThanOrEqual(ty + ts + 1e-6);
            const exact = minRectDist(seg, hw, cx, cy);
            expect(exact, `${mode} ts=${ts} mask=${mask} dist > 0.40*ts`).toBeGreaterThan(ts * 0.4);
            expect(exact, `${mode} ts=${ts} mask=${mask} dist >= 0.41*ts`).toBeGreaterThanOrEqual(clearR - 1e-6);
          }
        }
      }
    }

    // 2. Adversarial direct calls: inset < halfLw, sillInset < halfLw, huge halfLw, huge tick.
    const advCases: readonly (readonly [number, number, number, number, number, number])[] = [
      [8, 0.64, 1.6, 1.77, 0.65, 0],
      [6, 0.48, 0.84, 1.34, 0.5, 0],
      [16, 0.2, 3.2, 3.0, 2.0, 0],
      [16, 0.2, 3.2, 0.5, 2.0, 1],
      [16, 1.28, 3.2, 0.4, 1.5, 15],
      [24, 0.5, 4.8, 0.5, 2.5, 5],
      [24, 1.92, 4.8, 4.0, 100.0, 0],
      [24, 1.92, 4.8, 4.0, 100.0, 3],
      [48, 1.0, 100.0, 8.0, 0.5, 0],
      [48, 3.84, 100.0, 8.0, 0.0, 0],
      [48, 10.0, 9.6, 12.0, 1.0, 0],
      [32, 0.0, 6.4, 0.0, 1.8, 10],
    ];
    for (const [ts, ins, tk, sIns, advHw, mask] of advCases) {
      const rec = createOpRecorder();
      rec.ctx.lineWidth = advHw * 2;
      rec.ctx.lineCap = 'square';
      rec.ctx.beginPath();
      traceCorrodeTideCornerTicks(rec.ctx, tx, ty, ts, ins, tk, sIns, advHw, mask);
      rec.ctx.stroke();
      const segs = rec.ops[0]?.segments ?? [];
      for (const seg of segs) {
        expect(Math.min(seg[0], seg[2]) - advHw, `adv ts=${ts} hw=${advHw} m=${mask} left`).toBeGreaterThanOrEqual(
          tx - 1e-6,
        );
        expect(Math.max(seg[0], seg[2]) + advHw, `adv ts=${ts} hw=${advHw} m=${mask} right`).toBeLessThanOrEqual(
          tx + ts + 1e-6,
        );
        expect(Math.min(seg[1], seg[3]) - advHw, `adv ts=${ts} hw=${advHw} m=${mask} top`).toBeGreaterThanOrEqual(
          ty - 1e-6,
        );
        expect(Math.max(seg[1], seg[3]) + advHw, `adv ts=${ts} hw=${advHw} m=${mask} bottom`).toBeLessThanOrEqual(
          ty + ts + 1e-6,
        );
        const exact = minRectDist(seg, advHw, tx + ts * 0.5, ty + ts * 0.5);
        expect(exact, `adv ts=${ts} hw=${advHw} m=${mask} dist > 0.40*ts`).toBeGreaterThan(ts * 0.4);
        expect(exact, `adv ts=${ts} hw=${advHw} m=${mask} dist >= 0.41*ts`).toBeGreaterThanOrEqual(ts * 0.41 - 1e-6);
      }
    }
  });

  it('[6b89 #7 P2] 4F corrodeTide surge Layer 3 animated ripples clear 0.41*tileSize (> 0.40*tileSize) on marked room-seal cells while keeping unmarked cells 0-ULP bit-identical with saveDepth===0 & 0 WITH_ALPHA_CACHE churn', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const minHorizCapsuleDist = (
      seg: readonly [number, number, number, number],
      hw: number,
      cx: number,
      cy: number,
    ): number => {
      const [x0, y0, x1, y1] = seg;
      const clampedX = Math.max(Math.min(x0, x1), Math.min(cx, Math.max(x0, x1)));
      const clampedY = Math.max(Math.min(y0, y1), Math.min(cy, Math.max(y0, y1)));
      return Math.hypot(cx - clampedX, cy - clampedY) - hw;
    };
    const minRectDist = (
      seg: readonly [number, number, number, number],
      hw: number,
      cx: number,
      cy: number,
    ): number => {
      const [x0, y0, x1, y1] = seg;
      const minX = Math.min(x0, x1) - hw;
      const maxX = Math.max(x0, x1) + hw;
      const minY = Math.min(y0, y1) - hw;
      const maxY = Math.max(y0, y1) + hw;
      const px = Math.max(minX, Math.min(cx, maxX));
      const py = Math.max(minY, Math.min(cy, maxY));
      return Math.hypot(cx - px, cy - py);
    };
    const expectedUnmarkedMask0Ripples = (
      cellX: number,
      cellY: number,
      originX: number,
      originY: number,
      tileSize: number,
      safeT: number,
    ): readonly (readonly [number, number, number, number])[] => {
      const basePad = tileSize * 0.14;
      const scale = tileSize / 48;
      const rimHalfLw = Math.max(1.5, 1.85 * scale) * 0.5;
      const rimInner = Math.max(tileSize * 0.06, rimHalfLw) + rimHalfLw;
      const rippleHalfLw = Math.max(1.0, 1.25 * scale) * 0.5;
      const pad = tileSize < 16 ? Math.max(basePad, rimInner + rippleHalfLw) : basePad;
      const span = tileSize - pad * 2;
      const tx = originX + cellX * tileSize;
      const ty = originY + cellY * tileSize;
      const innerLeft = tx + pad;
      const innerRight = tx + tileSize - pad;
      const tilePhase = cellX * 0.9 + cellY * 1.3;
      const out: Array<readonly [number, number, number, number]> = [];
      for (let r = 0; r < 3; r += 1) {
        const rowFrac = r === 0 ? 0.28 : r === 1 ? 0.52 : 0.74;
        const ry = ty + tileSize * rowFrac;
        const barLen = span * (r === 1 ? 0.44 : 0.34);
        const rawNorm = (safeT * 0.32 + tilePhase * 0.17 + r * 0.37) % 1;
        const shifted = rawNorm < 0 ? rawNorm + 1 : rawNorm;
        const norm = shifted >= 1 ? 0 : shifted;
        const x0 = innerLeft + norm * span;
        const x1 = x0 + barLen;
        if (x1 <= innerRight) {
          out.push([x0, ry, x1, ry]);
        } else {
          if (innerRight - x0 > 0.5) {
            out.push([x0, ry, innerRight, ry]);
          }
          const wrapEnd = Math.min(innerRight, innerLeft + (x1 - innerRight));
          if (wrapEnd - innerLeft > 0.5) {
            out.push([innerLeft, ry, wrapEnd, ry]);
          }
        }
      }
      return out;
    };

    const build3x3 = (
      marker: DungeonRenderCell['marker'],
      doorway: 'none' | 'east' | 'north' = 'none',
    ): readonly DungeonRenderCell[] => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 3; y += 1) {
        for (let x = 0; x < 3; x += 1) {
          if (x === 1 && y === 1) {
            cells.push({
              x,
              y,
              walkable: true,
              fog: 'visible',
              marker,
              hasLantern: false,
              isCorridor: doorway !== 'none',
            });
          } else if (doorway === 'east') {
            if (y === 0 || y === 2) {
              cells.push({ x, y, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
            } else {
              cells.push({
                x,
                y,
                walkable: true,
                fog: 'visible',
                marker: 'none',
                hasLantern: false,
                isCorridor: x === 0,
              });
            }
          } else if (doorway === 'north') {
            if (x === 0 || x === 2) {
              cells.push({ x, y, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
            } else {
              cells.push({
                x,
                y,
                walkable: true,
                fog: 'visible',
                marker: 'none',
                hasLantern: false,
                isCorridor: y === 2,
              });
            }
          } else {
            cells.push({ x, y, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false });
          }
        }
      }
      return cells;
    };

    const floodCenter = [false, false, false, false, true, false, false, false, false];
    const sealMarkers: readonly DungeonRenderCell['marker'][] = ['relic', 'sanctuary', 'vault', 'altar'];
    const sampleTimes = [0, 0.25, 0.61, 1.37, 2.83] as const;
    const sampleSizes = [12, 16, 24, 32, 48, 64] as const;

    // 1. Standalone drawCorrodeTideOverlay across [12, 16, 24, 32, 48, 64]px x sampleTimes x sealMarkers + doorway combos
    for (const ts of sampleSizes) {
      const tx = ts;
      const ty = ts;
      const cx = tx + ts * 0.5;
      const cy = ty + ts * 0.5;

      for (const sampleT of sampleTimes) {
        // Unmarked ('none' and runtime undefined) stays 100% 0-ULP bit-identical!
        const noneCells = build3x3('none');
        const noneRec = createOpRecorder();
        drawCorrodeTideOverlay(
          noneRec.ctx,
          { phase: 'surge', floodedMask: floodCenter },
          3,
          3,
          noneCells,
          0,
          0,
          ts,
          FLOOR_THEMES[4],
          sampleT,
          noneCells,
          null,
        );
        expect(noneRec.getSaveDepth()).toBe(0);
        const noneRipple = noneRec.ops.find(
          (o) => o.op === 'stroke' && o.style === p4.accentBright && o.lineCap === 'round',
        );
        expect(noneRipple, `unmarked ts=${ts} t=${sampleT} emits ripple stroke`).toBeDefined();
        const expectedSegs = expectedUnmarkedMask0Ripples(1, 1, 0, 0, ts, sampleT);
        expect(noneRipple?.segments, `unmarked ts=${ts} t=${sampleT} stays 0-ULP bit-identical`).toEqual(expectedSegs);
        expect((noneRipple?.segments ?? []).length).toBeGreaterThanOrEqual(3);

        const undefCells = build3x3(undefined as unknown as DungeonRenderCell['marker']);
        const undefRec = createOpRecorder();
        drawCorrodeTideOverlay(
          undefRec.ctx,
          { phase: 'surge', floodedMask: floodCenter },
          3,
          3,
          undefCells,
          0,
          0,
          ts,
          FLOOR_THEMES[4],
          sampleT,
          undefCells,
          null,
        );
        expect(undefRec.getSaveDepth()).toBe(0);
        const undefRipple = undefRec.ops.find(
          (o) => o.op === 'stroke' && o.style === p4.accentBright && o.lineCap === 'round',
        );
        expect(undefRipple?.segments, `undefined marker ts=${ts} t=${sampleT} matches 'none'`).toEqual(expectedSegs);

        // Marked room-seal cells: ZERO painted ripple pixels may enter <= 0.40*ts (must stay >= 0.41*ts)
        for (const marker of sealMarkers) {
          for (const doorway of ['none', 'east', 'north'] as const) {
            const cells = build3x3(marker, doorway);
            const rec = createOpRecorder();
            drawCorrodeTideOverlay(
              rec.ctx,
              { phase: 'surge', floodedMask: floodCenter },
              3,
              3,
              cells,
              0,
              0,
              ts,
              FLOOR_THEMES[4],
              sampleT,
              cells,
              null,
            );
            expect(rec.getSaveDepth()).toBe(0);
            const rippleOp = rec.ops.find(
              (o) => o.op === 'stroke' && o.style === p4.accentBright && o.lineCap === 'round',
            );
            const hw = (rippleOp?.lineWidth ?? 0) * 0.5;
            for (const seg of rippleOp?.segments ?? []) {
              expect(Math.hypot(seg[2] - seg[0], seg[3] - seg[1])).toBeGreaterThan(0);
              const capsuleDist = minHorizCapsuleDist(seg, hw, cx, cy);
              const rectDist = minRectDist(seg, hw, cx, cy);
              expect(
                capsuleDist,
                `standalone surge ripple ts=${ts} t=${sampleT} marker=${marker} door=${doorway} capsule dist > 0.40*ts`,
              ).toBeGreaterThan(ts * 0.4);
              expect(
                rectDist,
                `standalone surge ripple ts=${ts} t=${sampleT} marker=${marker} door=${doorway} rect dist >= 0.41*ts`,
              ).toBeGreaterThanOrEqual(ts * 0.41 - 1e-6);
              expect(Math.min(seg[0], seg[2]) - hw).toBeGreaterThanOrEqual(tx - 1e-6);
              expect(Math.max(seg[0], seg[2]) + hw).toBeLessThanOrEqual(tx + ts + 1e-6);
              expect(Math.min(seg[1], seg[3]) - hw).toBeGreaterThanOrEqual(ty - 1e-6);
              expect(Math.max(seg[1], seg[3]) + hw).toBeLessThanOrEqual(ty + ts + 1e-6);
            }
          }
        }
      }
    }

    // 2. Full drawDungeonViewport verification across 48px & 64px viewports + zero WITH_ALPHA_CACHE churn!
    const refRgbaSets = new Map<number, ReadonlySet<string>>();
    for (const [vpW, vpH, expectedTs] of [
      [200, 180, 48],
      [300, 260, 64],
    ] as const) {
      const originX = Math.round(vpW * 0.5 - 1.5 * expectedTs);
      const originY = Math.round(vpH * 0.5 - 1.5 * expectedTs);
      const cx = originX + expectedTs * 1.5;
      const cy = originY + expectedTs * 1.5;

      for (const marker of sealMarkers) {
        const view: DungeonRenderView = {
          width: 3,
          height: 3,
          floor: 4,
          playerX: Number.NaN,
          playerY: Number.NaN,
          cells: build3x3(marker),
          corrodeTide: { phase: 'surge', floodedMask: floodCenter },
        };
        const rec = createOpRecorder();
        drawDungeonViewport(rec.ctx, view, vpW, vpH, 0.25, { skipPlayerToken: true });
        expect(rec.getSaveDepth()).toBe(0);
        const rippleOp = rec.ops.find(
          (o) =>
            o.op === 'stroke' &&
            o.style === p4.accentBright &&
            o.lineCap === 'round' &&
            o.alpha >= 0.39 &&
            o.alpha <= 0.57,
        );
        const hw = (rippleOp?.lineWidth ?? 0) * 0.5;
        for (const seg of rippleOp?.segments ?? []) {
          expect(
            minHorizCapsuleDist(seg, hw, cx, cy),
            `viewport ${expectedTs}px surge ripple marker=${marker} clears > 0.40*ts`,
          ).toBeGreaterThan(expectedTs * 0.4);
          expect(
            minRectDist(seg, hw, cx, cy),
            `viewport ${expectedTs}px surge ripple marker=${marker} clears >= 0.41*ts`,
          ).toBeGreaterThanOrEqual(expectedTs * 0.41 - 1e-6);
        }
      }

      // Steady-state zero WITH_ALPHA_CACHE churn across distinct animated timeSec values on marked tile
      const relicView: DungeonRenderView = {
        width: 3,
        height: 3,
        floor: 4,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: build3x3('relic'),
        corrodeTide: { phase: 'surge', floodedMask: floodCenter },
      };
      // Warm up Tier-1/Tier-2 caches once, then verify 0 new rgba strings and 0 Map.prototype.set calls on Tier-2.
      const warmRec = createOpRecorder();
      drawDungeonViewport(warmRec.ctx, relicView, vpW, vpH, 0.1, { skipPlayerToken: true });
      const parseIntSpy = vi.spyOn(Number, 'parseInt');
      try {
        for (const sampleT of sampleTimes) {
          const rec = createOpRecorder();
          drawDungeonViewport(rec.ctx, relicView, vpW, vpH, sampleT, { skipPlayerToken: true });
          expect(rec.getSaveDepth()).toBe(0);
          const rgbaSet = new Set(
            rec.ops
              .map((o) => o.style)
              .filter((s): s is string => typeof s === 'string' && s.startsWith('rgba(')),
          );
          const existing = refRgbaSets.get(expectedTs);
          if (existing === undefined) {
            refRgbaSets.set(expectedTs, rgbaSet);
          } else {
            expect(rgbaSet, `viewport ${expectedTs}px t=${sampleT}: 0 WITH_ALPHA_CACHE churn`).toEqual(existing);
          }
        }
        expect(parseIntSpy, `viewport ${expectedTs}px steady frames trigger 0 hex re-parses`).not.toHaveBeenCalled();
      } finally {
        parseIntSpy.mockRestore();
      }
    }
  });

  it('[Quality-Audit R-P1-1] traceCorrodeTideSurgeRim & traceCorrodeTideCornerTicks tolerate null/undefined ctx and minimal ctx missing rect()', () => {
    expect(() =>
      traceCorrodeTideSurgeRim(
        null as unknown as CanvasRenderingContext2D,
        0,
        0,
        48,
        2.88,
        7.645,
        0.925,
        0,
      ),
    ).not.toThrow();
    expect(() =>
      traceCorrodeTideCornerTicks(
        undefined as unknown as CanvasRenderingContext2D,
        0,
        0,
        48,
        3.84,
        6.72,
        7.36,
        0.64,
        0,
      ),
    ).not.toThrow();

    const segs: Array<readonly [number, number, number, number]> = [];
    let penX = 0;
    let penY = 0;
    const minimalCtx = {
      moveTo(x: number, y: number) {
        penX = x;
        penY = y;
      },
      lineTo(x: number, y: number) {
        segs.push([penX, penY, x, y]);
        penX = x;
        penY = y;
      },
      closePath() {},
    } as unknown as CanvasRenderingContext2D;

    expect(() =>
      traceCorrodeTideSurgeRim(minimalCtx, 0, 0, 48, 2.88, 7.645, 0.925, 0),
    ).not.toThrow();
    expect(segs.length).toBeGreaterThanOrEqual(4);

    // Minimal ctx lacking both rect and moveTo/lineTo must return silently without throwing
    expect(() =>
      traceCorrodeTideSurgeRim({} as unknown as CanvasRenderingContext2D, 0, 0, 48, 2.88, 7.645, 0.925, 1),
    ).not.toThrow();
    expect(() =>
      traceCorrodeTideCornerTicks({} as unknown as CanvasRenderingContext2D, 0, 0, 48, 3.84, 6.72, 7.36, 0.64, 1),
    ).not.toThrow();
  });
});
