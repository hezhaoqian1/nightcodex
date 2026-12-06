import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  drawCorrodeTideOverlay,
  drawDungeonTile,
  drawDungeonViewport,
  drawPlayerToken,
  disposeTileCaches,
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
  readonly xs?: readonly number[];
  readonly ys?: readonly number[];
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
    },
    closePath() {},
    clip() {},
    moveTo(x: number, y: number) {
      pendingXs.push(x);
      pendingYs.push(y);
    },
    lineTo(x: number, y: number) {
      pendingXs.push(x);
      pendingYs.push(y);
    },
    rect(x: number, y: number, w: number, h: number) {
      pendingXs.push(x, x + w);
      pendingYs.push(y, y + h);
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
      ops.push({ op: 'stroke', style: String(strokeStyle), alpha: globalAlpha, lineWidth, xs: [...pendingXs], ys: [...pendingYs] });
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
    const surgeWashIdx = surgeRec.ops.findIndex((o) => o.op === 'fill' && o.style === withAlpha(FLOOR_THEMES[4].palette.accentMid, 0.2));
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
      floorLantern: withAlpha(PALETTE.amberPrimary, 0.24),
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
});
