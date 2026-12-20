import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import { PALETTE, withAlpha } from '../src/render/palette';
import {
  CORRODE_TIDE_ABYSS_FILL,
  disposeTileCaches,
  drawCorrodeTideOverlay,
  drawDungeonViewport,
  traceCorrodeTideCornerFallbackWedges,
  traceCorrodeTideSurgeRim,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

const DOORWAY_EAST = 1;
const DOORWAY_WEST = 2;
const DOORWAY_NORTH = 4;
const DOORWAY_SOUTH = 8;

const CONCAVE_NW = 1;
const CONCAVE_NE = 2;
const CONCAVE_SW = 4;
const CONCAVE_SE = 8;

type Segment = readonly [number, number, number, number];
type RectTuple = readonly [number, number, number, number];

interface RecordedPaint {
  readonly op: 'fill' | 'stroke';
  readonly style: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly rects: readonly RectTuple[];
  readonly segments: readonly Segment[];
}

interface RecordingHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly styles: string[];
  getSaveDepth(): number;
}

function createRecordingCtx(): RecordingHandle {
  const paints: RecordedPaint[] = [];
  const styles: string[] = [];
  const stateStack: Array<{
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    lineCap: CanvasLineCap;
  }> = [];

  let fillStyle = '#0B0F1A';
  let strokeStyle = '#0B0F1A';
  let globalAlpha = 1;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let currentX = 0;
  let currentY = 0;
  let subStartX = 0;
  let subStartY = 0;
  let rects: RectTuple[] = [];
  let segments: Segment[] = [];

  const stub = {
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(value: string) {
      fillStyle = String(value);
      styles.push(fillStyle);
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(value: string) {
      strokeStyle = String(value);
      styles.push(strokeStyle);
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(value: number) {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1) {
        globalAlpha = value;
      }
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(value: number) {
      lineWidth = value;
    },
    get lineCap(): CanvasLineCap {
      return lineCap;
    },
    set lineCap(value: CanvasLineCap) {
      lineCap = value;
    },
    get lineJoin(): CanvasLineJoin {
      return lineJoin;
    },
    set lineJoin(value: CanvasLineJoin) {
      lineJoin = value;
    },
    get globalCompositeOperation(): GlobalCompositeOperation {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(value: GlobalCompositeOperation) {
      globalCompositeOperation = value;
    },
    save(): void {
      stateStack.push({ fillStyle, strokeStyle, globalAlpha, lineWidth, lineCap });
    },
    restore(): void {
      const prev = stateStack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        globalAlpha = prev.globalAlpha;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
      }
    },
    beginPath(): void {
      rects = [];
      segments = [];
      currentX = 0;
      currentY = 0;
      subStartX = 0;
      subStartY = 0;
    },
    closePath(): void {
      if (currentX !== subStartX || currentY !== subStartY) {
        segments.push([currentX, currentY, subStartX, subStartY]);
        currentX = subStartX;
        currentY = subStartY;
      }
    },
    moveTo(x: number, y: number): void {
      currentX = x;
      currentY = y;
      subStartX = x;
      subStartY = y;
    },
    lineTo(x: number, y: number): void {
      segments.push([currentX, currentY, x, y]);
      currentX = x;
      currentY = y;
    },
    rect(x: number, y: number, w: number, h: number): void {
      rects.push([x, y, w, h]);
    },
    arc(): void {},
    ellipse(): void {},
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      segments.push([currentX, currentY, x, y]);
      currentX = x;
      currentY = y;
      void cpx;
      void cpy;
    },
    fill(): void {
      paints.push({
        op: 'fill',
        style: fillStyle,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        rects: [...rects],
        segments: [...segments],
      });
    },
    stroke(): void {
      paints.push({
        op: 'stroke',
        style: strokeStyle,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        rects: [...rects],
        segments: [...segments],
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      paints.push({
        op: 'fill',
        style: fillStyle,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        rects: [[x, y, w, h]],
        segments: [],
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      paints.push({
        op: 'stroke',
        style: strokeStyle,
        alpha: globalAlpha,
        lineWidth,
        lineCap,
        rects: [[x, y, w, h]],
        segments: [],
      });
    },
    clearRect(): void {},
    clip(): void {},
    translate(): void {},
    scale(): void {},
    rotate(): void {},
    setLineDash(): void {},
    drawImage(): void {},
    createLinearGradient(): CanvasGradient {
      return { addColorStop(): void {} } as unknown as CanvasGradient;
    },
    createRadialGradient(): CanvasGradient {
      return { addColorStop(): void {} } as unknown as CanvasGradient;
    },
  };

  return {
    ctx: stub as unknown as CanvasRenderingContext2D,
    paints,
    styles,
    getSaveDepth: () => stateStack.length,
  };
}

function buildOpenGrid(
  width: number,
  height: number,
  override?: (x: number, y: number) => Partial<DungeonRenderCell>,
): DungeonRenderCell[] {
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const base: DungeonRenderCell = {
        x,
        y,
        walkable: !isBorder,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
        isCorridor: false,
      };
      cells.push(override !== undefined ? { ...base, ...override(x, y) } : base);
    }
  }
  return cells;
}

function hexToRgb(hex: string): readonly [number, number, number] {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ] as const;
}

function blendRgb(
  fg: readonly [number, number, number],
  bg: readonly [number, number, number],
  alpha: number,
): readonly [number, number, number] {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ] as const;
}

function linearizeChannel(channel: number): number {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function rgbLuminance(rgb: readonly [number, number, number]): number {
  return (
    0.2126 * linearizeChannel(rgb[0]) +
    0.7152 * linearizeChannel(rgb[1]) +
    0.0722 * linearizeChannel(rgb[2])
  );
}

function contrastRatio(l1: number, l2: number): number {
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function parseRgbaAlpha(style: string): number | null {
  const match = /^rgba\(\d+,\s*\d+,\s*\d+,\s*([0-9.]+)\)$/.exec(style);
  return match !== null && match[1] !== undefined ? Number(match[1]) : null;
}

function minPaintedRectDistFromCenter(seg: Segment, halfLw: number, cx: number, cy: number): number {
  const minX = Math.min(seg[0], seg[2]) - halfLw;
  const maxX = Math.max(seg[0], seg[2]) + halfLw;
  const minY = Math.min(seg[1], seg[3]) - halfLw;
  const maxY = Math.max(seg[1], seg[3]) + halfLw;
  const clampedX = Math.max(minX, Math.min(cx, maxX));
  const clampedY = Math.max(minY, Math.min(cy, maxY));
  return Math.hypot(cx - clampedX, cy - clampedY);
}

function paintedSegmentOverlapBox(
  seg: Segment,
  halfLw: number,
  boxX0: number,
  boxY0: number,
  boxX1: number,
  boxY1: number,
): boolean {
  const segMinX = Math.min(seg[0], seg[2]) - halfLw;
  const segMaxX = Math.max(seg[0], seg[2]) + halfLw;
  const segMinY = Math.min(seg[1], seg[3]) - halfLw;
  const segMaxY = Math.max(seg[1], seg[3]) + halfLw;
  const overlapX = Math.min(segMaxX, boxX1) - Math.max(segMinX, boxX0);
  const overlapY = Math.min(segMaxY, boxY1) - Math.max(segMinY, boxY0);
  return overlapX > 1e-6 && overlapY > 1e-6;
}

function normalizeSegments(segments: readonly Segment[]): string[] {
  return segments
    .map((s) => {
      const [x0, y0, x1, y1] = s;
      const forward = x0 < x1 - 1e-6 || (Math.abs(x0 - x1) <= 1e-6 && y0 <= y1);
      const ax = forward ? x0 : x1;
      const ay = forward ? y0 : y1;
      const bx = forward ? x1 : x0;
      const by = forward ? y1 : y0;
      return `${ax.toFixed(4)},${ay.toFixed(4)}->${bx.toFixed(4)},${by.toFixed(4)}`;
    })
    .sort();
}

afterEach(() => {
  disposeTileCaches();
});

describe('[WORLD-VIS-4F] 4F corrode_tide surge contiguous outer shoreline & corrosive liquid depth', () => {
  const theme4 = FLOOR_THEMES[4];
  const p4 = theme4.palette;
  const surgeRimStyle = withAlpha(p4.accentBright, 0.82);
  const surgeWashStyle = withAlpha(CORRODE_TIDE_ABYSS_FILL, 0.58);

  it('stitches a 2x1 horizontal pair and 1x2 vertical pair into 6 seamless outer shoreline segments with 0 rects and 0 interior dividers', () => {
    const tileSize = 48;
    const inset = tileSize * 0.06;

    // 1. 2x1 horizontal pair: (1,1) and (2,1)
    const hCells = buildOpenGrid(5, 4);
    const hMask = new Array<boolean>(5 * 4).fill(false);
    hMask[1 * 5 + 1] = true;
    hMask[1 * 5 + 2] = true;

    const hRec = createRecordingCtx();
    drawCorrodeTideOverlay(
      hRec.ctx,
      { phase: 'surge', floodedMask: hMask },
      5,
      4,
      hCells,
      0,
      0,
      tileSize,
      theme4,
      0.25,
      hCells,
      null,
    );
    expect(hRec.getSaveDepth()).toBe(0);
    const hRim = hRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    expect(hRim).toBeDefined();
    if (hRim === undefined) return;
    expect(hRim.rects).toHaveLength(0);
    expect(hRim.segments).toHaveLength(6);

    const sharedX = 2 * tileSize; // x = 96
    const yNorth = tileSize + inset;
    const ySouth = 2 * tileSize - inset;
    const xLeft = tileSize + inset;
    const xRight = 3 * tileSize - inset;

    // Zero vertical interior segments on or near the shared x = 96 boundary
    const interiorVerts = hRim.segments.filter(
      (s) => Math.abs(s[0] - s[2]) < 1e-6 && s[0] > xLeft + 1 && s[0] < xRight - 1,
    );
    expect(interiorVerts).toHaveLength(0);

    // North & South edges stitch flush across sharedX = 96 with square caps (0px gap AND 0px boundary bleed)
    const hHw = hRim.lineWidth * 0.5;
    const northSegs = hRim.segments.filter(
      (s) => Math.abs(s[1] - yNorth) < 1e-4 && Math.abs(s[3] - yNorth) < 1e-4,
    );
    const southSegs = hRim.segments.filter(
      (s) => Math.abs(s[1] - ySouth) < 1e-4 && Math.abs(s[3] - ySouth) < 1e-4,
    );
    expect(northSegs).toHaveLength(2);
    expect(southSegs).toHaveLength(2);
    expect(
      northSegs.some(
        (s) => Math.abs(s[0] - xLeft) < 1e-4 && Math.abs(s[2] + hHw - sharedX) < 1e-4,
      ),
    ).toBe(true);
    expect(
      northSegs.some(
        (s) => Math.abs(s[0] - hHw - sharedX) < 1e-4 && Math.abs(s[2] - xRight) < 1e-4,
      ),
    ).toBe(true);
    expect(
      southSegs.some(
        (s) => Math.abs(s[0] - xLeft) < 1e-4 && Math.abs(s[2] + hHw - sharedX) < 1e-4,
      ),
    ).toBe(true);
    expect(
      southSegs.some(
        (s) => Math.abs(s[0] - hHw - sharedX) < 1e-4 && Math.abs(s[2] - xRight) < 1e-4,
      ),
    ).toBe(true);

    // 2. 1x2 vertical pair: (1,1) and (1,2)
    const vCells = buildOpenGrid(4, 5);
    const vMask = new Array<boolean>(4 * 5).fill(false);
    vMask[1 * 4 + 1] = true;
    vMask[2 * 4 + 1] = true;

    const vRec = createRecordingCtx();
    drawCorrodeTideOverlay(
      vRec.ctx,
      { phase: 'surge', floodedMask: vMask },
      4,
      5,
      vCells,
      0,
      0,
      tileSize,
      theme4,
      0.25,
      vCells,
      null,
    );
    expect(vRec.getSaveDepth()).toBe(0);
    const vRim = vRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    expect(vRim).toBeDefined();
    if (vRim === undefined) return;
    expect(vRim.rects).toHaveLength(0);
    expect(vRim.segments).toHaveLength(6);

    const sharedY = 2 * tileSize; // y = 96
    const yTop = tileSize + inset;
    const yBottom = 3 * tileSize - inset;
    const xWest = tileSize + inset;
    const xEast = 2 * tileSize - inset;

    // Zero horizontal interior segments near the shared y = 96 boundary
    const interiorHoriz = vRim.segments.filter(
      (s) => Math.abs(s[1] - s[3]) < 1e-6 && s[1] > yTop + 1 && s[1] < yBottom - 1,
    );
    expect(interiorHoriz).toHaveLength(0);

    // West & East edges stitch flush across sharedY = 96 with square caps (0px gap AND 0px boundary bleed)
    const vHw = vRim.lineWidth * 0.5;
    const westSegs = vRim.segments.filter(
      (s) => Math.abs(s[0] - xWest) < 1e-4 && Math.abs(s[2] - xWest) < 1e-4,
    );
    const eastSegs = vRim.segments.filter(
      (s) => Math.abs(s[0] - xEast) < 1e-4 && Math.abs(s[2] - xEast) < 1e-4,
    );
    expect(westSegs).toHaveLength(2);
    expect(eastSegs).toHaveLength(2);
    expect(
      westSegs.some(
        (s) => Math.abs(s[1] - yTop) < 1e-4 && Math.abs(s[3] + vHw - sharedY) < 1e-4,
      ),
    ).toBe(true);
    expect(
      westSegs.some(
        (s) => Math.abs(s[1] - vHw - sharedY) < 1e-4 && Math.abs(s[3] - yBottom) < 1e-4,
      ),
    ).toBe(true);
    expect(
      eastSegs.some(
        (s) => Math.abs(s[1] - yTop) < 1e-4 && Math.abs(s[3] + vHw - sharedY) < 1e-4,
      ),
    ).toBe(true);
    expect(
      eastSegs.some(
        (s) => Math.abs(s[1] - vHw - sharedY) < 1e-4 && Math.abs(s[3] - yBottom) < 1e-4,
      ),
    ).toBe(true);
  });

  it('closes concave inner-corner shoreline elbows with 0px gap on L-bends, T-junctions, and +-intersections at tileSize 48 and 64 while guarding hidden diagonals and doorway sills', () => {
    for (const tileSize of [48, 64] as const) {
      const inset = tileSize * 0.06;

      // 1. L-bend: (1,1), (2,1), (2,2) with dry (1,2) -> SW concave inner corner on (2,1)
      const lCells = buildOpenGrid(5, 5);
      const lMask = new Array<boolean>(25).fill(false);
      lMask[1 * 5 + 1] = true;
      lMask[1 * 5 + 2] = true;
      lMask[2 * 5 + 2] = true;

      const lRec = createRecordingCtx();
      drawCorrodeTideOverlay(
        lRec.ctx,
        { phase: 'surge', floodedMask: lMask },
        5,
        5,
        lCells,
        0,
        0,
        tileSize,
        theme4,
        0.25,
        lCells,
        null,
      );
      expect(lRec.getSaveDepth()).toBe(0);
      const lRim = lRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
      expect(lRim).toBeDefined();
      if (lRim === undefined) return;
      expect(lRim.rects).toHaveLength(0);
      // 3 outer on (1,1) + 2 outer + 2 SW elbow legs on (2,1) + 3 outer on (2,2) = 10 segments
      expect(lRim.segments).toHaveLength(10);

      const hw = lRim.lineWidth * 0.5;
      const cornerX = 2 * tileSize + inset;
      const cornerY = 2 * tileSize - inset;
      // SW horizontal leg connects x = 2*tileSize (painted left edge) to cornerX at y = cornerY
      const swHoriz = lRim.segments.find(
        (s) =>
          Math.abs(s[1] - cornerY) < 1e-4 &&
          Math.abs(s[3] - cornerY) < 1e-4 &&
          Math.abs(Math.min(s[0], s[2]) - hw - 2 * tileSize) < 1e-4 &&
          Math.abs(Math.max(s[0], s[2]) - cornerX) < 1e-4,
      );
      // SW vertical leg connects cornerY to y = 2*tileSize (painted bottom edge) at x = cornerX
      const swVert = lRim.segments.find(
        (s) =>
          Math.abs(s[0] - cornerX) < 1e-4 &&
          Math.abs(s[2] - cornerX) < 1e-4 &&
          Math.abs(Math.min(s[1], s[3]) - cornerY) < 1e-4 &&
          Math.abs(Math.max(s[1], s[3]) + hw - 2 * tileSize) < 1e-4,
      );
      expect(swHoriz, `L-bend tileSize=${tileSize} must emit SW horizontal concave elbow leg`).toBeDefined();
      expect(swVert, `L-bend tileSize=${tileSize} must emit SW vertical concave elbow leg`).toBeDefined();
      // Zero paint intrusion into dry diagonal corner tile (1,2)
      for (const seg of lRim.segments) {
        expect(
          paintedSegmentOverlapBox(seg, hw, tileSize, 2 * tileSize, 2 * tileSize, 3 * tileSize),
        ).toBe(false);
      }

      // 2. T-junction: (1,1), (2,1), (3,1), (2,2) -> SW & SE concave inner corners on (2,1)
      const tCells = buildOpenGrid(5, 5);
      const tMask = new Array<boolean>(25).fill(false);
      tMask[1 * 5 + 1] = true;
      tMask[1 * 5 + 2] = true;
      tMask[1 * 5 + 3] = true;
      tMask[2 * 5 + 2] = true;

      const tRec = createRecordingCtx();
      drawCorrodeTideOverlay(
        tRec.ctx,
        { phase: 'surge', floodedMask: tMask },
        5,
        5,
        tCells,
        0,
        0,
        tileSize,
        theme4,
        0.25,
        tCells,
        null,
      );
      expect(tRec.getSaveDepth()).toBe(0);
      const tRim = tRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
      expect(tRim).toBeDefined();
      if (tRim === undefined) return;
      expect(tRim.rects).toHaveLength(0);
      // 3 tips * 3 outer + center (1 outer N + 2 SW elbow + 2 SE elbow) = 14 segments
      expect(tRim.segments).toHaveLength(14);
      const seCornerX = 3 * tileSize - inset;
      const seCornerY = 2 * tileSize - inset;
      expect(
        tRim.segments.some(
          (s) =>
            Math.abs(s[1] - seCornerY) < 1e-4 &&
            Math.abs(s[3] - seCornerY) < 1e-4 &&
            Math.abs(Math.min(s[0], s[2]) - seCornerX) < 1e-4 &&
            Math.abs(Math.max(s[0], s[2]) + hw - 3 * tileSize) < 1e-4,
        ),
        `T-junction tileSize=${tileSize} must emit SE horizontal concave elbow leg`,
      ).toBe(true);
      expect(
        tRim.segments.some(
          (s) =>
            Math.abs(s[0] - seCornerX) < 1e-4 &&
            Math.abs(s[2] - seCornerX) < 1e-4 &&
            Math.abs(Math.min(s[1], s[3]) - seCornerY) < 1e-4 &&
            Math.abs(Math.max(s[1], s[3]) + hw - 2 * tileSize) < 1e-4,
        ),
        `T-junction tileSize=${tileSize} must emit SE vertical concave elbow leg`,
      ).toBe(true);

      // 3. +-intersection: (2,1), (1,2), (2,2), (3,2), (2,3) -> center (2,2) has connectedMask=0x0f & 4 concave corners
      const pCells = buildOpenGrid(5, 5);
      const pMask = new Array<boolean>(25).fill(false);
      pMask[1 * 5 + 2] = true;
      pMask[2 * 5 + 1] = true;
      pMask[2 * 5 + 2] = true;
      pMask[2 * 5 + 3] = true;
      pMask[3 * 5 + 2] = true;

      const pRec = createRecordingCtx();
      drawCorrodeTideOverlay(
        pRec.ctx,
        { phase: 'surge', floodedMask: pMask },
        5,
        5,
        pCells,
        0,
        0,
        tileSize,
        theme4,
        0.25,
        pCells,
        null,
      );
      expect(pRec.getSaveDepth()).toBe(0);
      const pRim = pRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
      expect(pRim).toBeDefined();
      if (pRim === undefined) return;
      expect(pRim.rects).toHaveLength(0);
      // 4 arm tips * 3 outer + center (2,2) 4 concave elbows * 2 legs = 20 segments
      expect(pRim.segments).toHaveLength(20);

      const cx0 = 2 * tileSize;
      const cx1 = 3 * tileSize;
      const cy0 = 2 * tileSize;
      const cy1 = 3 * tileSize;
      // Verify all 4 concave inner corners (NW, NE, SW, SE) inside center tile (2,2) stitch with 0px gap
      const expectedElbows: readonly (readonly [string, number, number, number, number])[] = [
        ['NW-H', cx0 + hw, cy0 + inset, cx0 + inset, cy0 + inset],
        ['NW-V', cx0 + inset, cy0 + hw, cx0 + inset, cy0 + inset],
        ['NE-H', cx1 - inset, cy0 + inset, cx1 - hw, cy0 + inset],
        ['NE-V', cx1 - inset, cy0 + hw, cx1 - inset, cy0 + inset],
        ['SW-H', cx0 + hw, cy1 - inset, cx0 + inset, cy1 - inset],
        ['SW-V', cx0 + inset, cy1 - inset, cx0 + inset, cy1 - hw],
        ['SE-H', cx1 - inset, cy1 - inset, cx1 - hw, cy1 - inset],
        ['SE-V', cx1 - inset, cy1 - inset, cx1 - inset, cy1 - hw],
      ];
      for (const [label, ex0, ey0, ex1, ey1] of expectedElbows) {
        const found = pRim.segments.some(
          (s) =>
            Math.abs(s[0] - ex0) < 1e-4 &&
            Math.abs(s[1] - ey0) < 1e-4 &&
            Math.abs(s[2] - ex1) < 1e-4 &&
            Math.abs(s[3] - ey1) < 1e-4,
        );
        expect(found, `+-intersection tileSize=${tileSize} missing concave elbow leg ${label}`).toBe(true);
      }

      // 4. Hidden diagonal fog safety on 3x3 pool with (1,1) hidden: flooded vs dry vs wall bit-identical
      const runDiagHidden = (walkable: boolean, flooded: boolean): readonly RecordedPaint[] => {
        const cells = buildOpenGrid(5, 5, (x, y) =>
          x === 1 && y === 1 ? { fog: 'hidden', walkable } : {},
        );
        const m = new Array<boolean>(25).fill(false);
        for (let y = 1; y <= 3; y += 1) {
          for (let x = 1; x <= 3; x += 1) {
            m[y * 5 + x] = true;
          }
        }
        m[1 * 5 + 1] = flooded;
        const r = createRecordingCtx();
        drawCorrodeTideOverlay(
          r.ctx,
          { phase: 'surge', floodedMask: m },
          5,
          5,
          cells,
          0,
          0,
          tileSize,
          theme4,
          0.25,
          cells,
          null,
        );
        return r.paints;
      };
      const dhFlooded = runDiagHidden(true, true);
      const dhDry = runDiagHidden(true, false);
      const dhWall = runDiagHidden(false, false);
      expect(dhFlooded).toEqual(dhDry);
      expect(dhFlooded).toEqual(dhWall);
    }

    // 5. Direct helper check: connectedMask=0x0f with concaveMask=0x0f emits 8 elbows; active doorway sill suppresses crossing elbow
    const crossDirect = createRecordingCtx();
    crossDirect.ctx.beginPath();
    const crossEmitted = traceCorrodeTideSurgeRim(
      crossDirect.ctx,
      96,
      96,
      48,
      2.88,
      7.645,
      0.925,
      0,
      undefined,
      0x0f,
      CONCAVE_NW | CONCAVE_NE | CONCAVE_SW | CONCAVE_SE,
    );
    crossDirect.ctx.stroke();
    expect(crossEmitted).toBe(true);
    expect(crossDirect.paints[0]?.segments ?? []).toHaveLength(8);

    // Active doorway sill on West suppresses SW elbow that would cross the West sill band AND closes West sill-facing rim
    const sillGuard = createRecordingCtx();
    sillGuard.ctx.beginPath();
    const sillBand = 48 * 0.13;
    const sillGuardEmitted = traceCorrodeTideSurgeRim(
      sillGuard.ctx,
      96,
      96,
      48,
      2.88,
      7.645,
      0.925,
      DOORWAY_WEST,
      undefined,
      DOORWAY_WEST | DOORWAY_SOUTH,
      CONCAVE_SW,
    );
    sillGuard.ctx.stroke();
    const sillGuardSegs = sillGuard.paints[0]?.segments ?? [];
    expect(sillGuardEmitted).toBe(true);
    // 1 North + 1 East + 2 West sill-closing segments (split around center seal) = 4 segments; 0 SW elbow segments
    expect(sillGuardSegs).toHaveLength(4);
    for (const seg of sillGuardSegs) {
      expect(
        paintedSegmentOverlapBox(seg, 0.925, 96, 96 + 48 * 0.08, 96 + sillBand, 96 + 48 * 0.92),
      ).toBe(false);
    }
  });

  it('prevents IEEE-754 1-ULP edge splits on connected tiles at tileSize 16..20 across shifted origins', () => {
    const origins: readonly (readonly [number, number])[] = [
      [80, 100],
      [100, 100],
      [137, 211],
      [-96, -144],
    ];
    for (const tileSize of [16, 17, 18, 19, 20] as const) {
      for (const [originX, originY] of origins) {
        // Horizontal 2x1 pair: (1,1) and (2,1) -> strictly 6 unbroken shoreline segments (0 mid-span splits)
        const hCells = buildOpenGrid(5, 4);
        const hMask = new Array<boolean>(20).fill(false);
        hMask[1 * 5 + 1] = true;
        hMask[1 * 5 + 2] = true;

        const hRec = createRecordingCtx();
        drawCorrodeTideOverlay(
          hRec.ctx,
          { phase: 'surge', floodedMask: hMask },
          5,
          4,
          hCells,
          originX,
          originY,
          tileSize,
          theme4,
          0.25,
          hCells,
          null,
        );
        const hRim = hRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
        expect(hRim, `H pair ts=${tileSize} origin=(${originX},${originY})`).toBeDefined();
        expect(
          hRim?.segments,
          `H pair ts=${tileSize} origin=(${originX},${originY}) must have 6 unbroken edges with 0 1-ULP splits`,
        ).toHaveLength(6);

        // Vertical 1x2 pair: (1,1) and (1,2) -> strictly 6 unbroken shoreline segments (0 mid-span splits)
        const vCells = buildOpenGrid(4, 5);
        const vMask = new Array<boolean>(20).fill(false);
        vMask[1 * 4 + 1] = true;
        vMask[2 * 4 + 1] = true;

        const vRec = createRecordingCtx();
        drawCorrodeTideOverlay(
          vRec.ctx,
          { phase: 'surge', floodedMask: vMask },
          4,
          5,
          vCells,
          originX,
          originY,
          tileSize,
          theme4,
          0.25,
          vCells,
          null,
        );
        const vRim = vRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
        expect(vRim, `V pair ts=${tileSize} origin=(${originX},${originY})`).toBeDefined();
        expect(
          vRim?.segments,
          `V pair ts=${tileSize} origin=(${originX},${originY}) must have 6 unbroken edges with 0 1-ULP splits`,
        ).toHaveLength(6);
      }
    }
  });

  it('emits 0 shoreline edges for the completely interior center of a 3x3 flooded pool and ONLY the 12-segment outer perimeter', () => {
    const tileSize = 48;
    const inset = tileSize * 0.06;
    const cells = buildOpenGrid(5, 5);
    const mask = new Array<boolean>(25).fill(false);
    for (let y = 1; y <= 3; y += 1) {
      for (let x = 1; x <= 3; x += 1) {
        mask[y * 5 + x] = true;
      }
    }

    // Direct helper check: fully surrounded tile (connectedFloodMask === 0x0f) emits 0 segments and returns false
    const centerDirect = createRecordingCtx();
    centerDirect.ctx.beginPath();
    const centerEmitted = traceCorrodeTideSurgeRim(
      centerDirect.ctx,
      2 * tileSize,
      2 * tileSize,
      tileSize,
      inset,
      tileSize * 0.14 + 0.925,
      0.925,
      0,
      undefined,
      0x0f,
    );
    centerDirect.ctx.stroke();
    expect(centerEmitted).toBe(false);
    expect(centerDirect.paints[0]?.rects ?? []).toHaveLength(0);
    expect(centerDirect.paints[0]?.segments ?? []).toHaveLength(0);

    // Full 3x3 overlay pass
    const rec = createRecordingCtx();
    drawCorrodeTideOverlay(
      rec.ctx,
      { phase: 'surge', floodedMask: mask },
      5,
      5,
      cells,
      0,
      0,
      tileSize,
      theme4,
      0.25,
      cells,
      null,
    );
    expect(rec.getSaveDepth()).toBe(0);
    const rim = rec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    expect(rim).toBeDefined();
    if (rim === undefined) return;
    expect(rim.rects).toHaveLength(0);
    expect(rim.segments).toHaveLength(12);

    const outerLeft = tileSize + inset;
    const outerRight = 4 * tileSize - inset;
    const outerTop = tileSize + inset;
    const outerBottom = 4 * tileSize - inset;
    const centerX0 = 2 * tileSize;
    const centerX1 = 3 * tileSize;
    const centerY0 = 2 * tileSize;
    const centerY1 = 3 * tileSize;

    for (const seg of rim.segments) {
      const onOuterN = Math.abs(seg[1] - outerTop) < 1e-4 && Math.abs(seg[3] - outerTop) < 1e-4;
      const onOuterS = Math.abs(seg[1] - outerBottom) < 1e-4 && Math.abs(seg[3] - outerBottom) < 1e-4;
      const onOuterW = Math.abs(seg[0] - outerLeft) < 1e-4 && Math.abs(seg[2] - outerLeft) < 1e-4;
      const onOuterE = Math.abs(seg[0] - outerRight) < 1e-4 && Math.abs(seg[2] - outerRight) < 1e-4;
      expect(onOuterN || onOuterS || onOuterW || onOuterE).toBe(true);

      // Strictly 0 segments inside the interior center cell (2,2)
      const midX = (seg[0] + seg[2]) * 0.5;
      const midY = (seg[1] + seg[3]) * 0.5;
      const insideCenter =
        midX > centerX0 + 1e-4 &&
        midX < centerX1 - 1e-4 &&
        midY > centerY0 + 1e-4 &&
        midY < centerY1 - 1e-4;
      expect(insideCenter).toBe(false);
    }
  });

  it('preserves full 4-sided rect perimeters for isolated non-adjacent flooded tiles separated by wall or dry floor', () => {
    const tileSize = 48;
    const cells = buildOpenGrid(7, 5, (x, y) => (x === 4 && y === 2 ? { walkable: false } : {}));
    const mask = new Array<boolean>(7 * 5).fill(false);
    mask[2 * 7 + 1] = true; // separated from (3,2) by dry floor (2,2)
    mask[2 * 7 + 3] = true; // separated from (5,2) by wall (4,2)
    mask[2 * 7 + 5] = true;

    const rec = createRecordingCtx();
    drawCorrodeTideOverlay(
      rec.ctx,
      { phase: 'surge', floodedMask: mask },
      7,
      5,
      cells,
      0,
      0,
      tileSize,
      theme4,
      0.25,
      cells,
      null,
    );
    expect(rec.getSaveDepth()).toBe(0);
    const rim = rec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    expect(rim).toBeDefined();
    expect(rim?.rects).toHaveLength(3);
    expect(rim?.segments).toHaveLength(0);
  });

  it('closes the visible shoreline at explored or hidden flooded neighbors with zero fog-of-war leakage', () => {
    const tileSize = 48;

    // 1. Adjacent 'explored' flooded tile (2,1) must NOT suppress visible (1,1)'s East shoreline!
    const expCells = buildOpenGrid(4, 3, (x, y) => (x === 2 && y === 1 ? { fog: 'explored' } : {}));
    const mask = new Array<boolean>(12).fill(false);
    mask[1 * 4 + 1] = true;
    mask[1 * 4 + 2] = true;

    const expRec = createRecordingCtx();
    drawCorrodeTideOverlay(
      expRec.ctx,
      { phase: 'surge', floodedMask: mask },
      4,
      3,
      expCells,
      0,
      0,
      tileSize,
      theme4,
      0.25,
      expCells,
      null,
    );
    expect(expRec.getSaveDepth()).toBe(0);
    const expRim = expRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    expect(expRim).toBeDefined();
    expect(expRim?.rects).toHaveLength(1);
    expect(expRim?.segments).toHaveLength(0);

    // 2. Adjacent 'hidden' tile (2,1): flooded floor vs dry floor vs wall must emit bit-identical surge ops!
    const runHiddenCase = (walkable: boolean, flooded: boolean): readonly RecordedPaint[] => {
      const cells = buildOpenGrid(4, 3, (x, y) =>
        x === 2 && y === 1 ? { fog: 'hidden', walkable } : {},
      );
      const m = new Array<boolean>(12).fill(false);
      m[1 * 4 + 1] = true;
      m[1 * 4 + 2] = flooded;
      const r = createRecordingCtx();
      drawCorrodeTideOverlay(
        r.ctx,
        { phase: 'surge', floodedMask: m },
        4,
        3,
        cells,
        0,
        0,
        tileSize,
        theme4,
        0.25,
        cells,
        null,
      );
      expect(r.getSaveDepth()).toBe(0);
      return r.paints;
    };

    const hiddenFlooded = runHiddenCase(true, true);
    const hiddenDry = runHiddenCase(true, false);
    const hiddenWall = runHiddenCase(false, false);
    expect(hiddenFlooded).toEqual(hiddenDry);
    expect(hiddenFlooded).toEqual(hiddenWall);
  });

  it('matches 10-arg standalone drawCorrodeTideOverlay (null lookups) identically to drawDungeonViewport shoreline output', () => {
    const width = 5;
    const height = 5;
    const cells = buildOpenGrid(width, height);
    const mask = new Array<boolean>(width * height).fill(false);
    // 2x2 contiguous pool at (1..2, 1..2) + isolated tile at (3,3)
    mask[1 * width + 1] = true;
    mask[1 * width + 2] = true;
    mask[2 * width + 1] = true;
    mask[2 * width + 2] = true;
    mask[3 * width + 3] = true;

    const vpWidth = 400;
    const vpHeight = 320;
    const tileSize = 48;
    const originX = Math.round(vpWidth * 0.5 - width * 0.5 * tileSize);
    const originY = Math.round(vpHeight * 0.5 - height * 0.5 * tileSize);

    const view: DungeonRenderView = {
      floor: 4,
      width,
      height,
      playerX: Number.NaN,
      playerY: Number.NaN,
      cells,
      corrodeTide: { phase: 'surge', floodedMask: mask },
    };

    const vpRec = createRecordingCtx();
    drawDungeonViewport(vpRec.ctx, view, vpWidth, vpHeight, 0.25, { skipPlayerToken: true });
    expect(vpRec.getSaveDepth()).toBe(0);
    const vpRim = vpRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    expect(vpRim).toBeDefined();

    // 10-arg standalone call with gridCells=null, cellLookup=null, allCells=null
    const standaloneRec = createRecordingCtx();
    drawCorrodeTideOverlay(
      standaloneRec.ctx,
      { phase: 'surge', floodedMask: mask },
      width,
      height,
      cells,
      originX,
      originY,
      tileSize,
      theme4,
      0.25,
    );
    expect(standaloneRec.getSaveDepth()).toBe(0);
    const standaloneRim = standaloneRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    expect(standaloneRim).toBeDefined();

    // 2x2 pool contributes 8 outer segments (0 rects) + isolated (3,3) contributes 1 rect
    expect(vpRim?.rects).toHaveLength(1);
    expect(vpRim?.segments).toHaveLength(8);
    expect(standaloneRim?.rects).toEqual(vpRim?.rects);
    expect(standaloneRim?.segments).toEqual(vpRim?.segments);

    // Also verify cellLookup and allCells variants match 100%
    const cellLookup = new Map<string, DungeonRenderCell>();
    for (const c of cells) {
      cellLookup.set(`${c.x},${c.y}`, c);
    }
    const lookupRec = createRecordingCtx();
    drawCorrodeTideOverlay(
      lookupRec.ctx,
      { phase: 'surge', floodedMask: mask },
      width,
      height,
      cells,
      originX,
      originY,
      tileSize,
      theme4,
      0.25,
      null,
      cellLookup,
      null,
    );
    const lookupRim = lookupRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    expect(lookupRim?.rects).toEqual(vpRim?.rects);
    expect(lookupRim?.segments).toEqual(vpRim?.segments);
  });

  it('preserves doorway sill and room seal clearance across all emitted shoreline segments (tileSize 16..64) and guards minimal/malformed inputs', () => {
    // 1. Horizontal doorway corridor (2,1) -> room (3,1) with flooded (1,1), (2,1), (3,1), and boss seal on (2,1)
    // Grid 5x3:
    // #####
    // #cc.#  <- (1,1) corridor, (2,1) corridor doorway mouth w/ east sill & boss marker, (3,1) room
    // #####
    const doorwayCells: DungeonRenderCell[] = [];
    for (let y = 0; y < 3; y += 1) {
      for (let x = 0; x < 5; x += 1) {
        const walkable = y === 1 && x >= 1 && x <= 3;
        doorwayCells.push({
          x,
          y,
          walkable,
          fog: 'visible',
          marker: x === 2 && y === 1 ? 'boss' : 'none',
          hasLantern: false,
          isCorridor: y === 1 && (x === 1 || x === 2),
        });
      }
    }
    const doorwayMask = new Array<boolean>(15).fill(false);
    doorwayMask[1 * 5 + 1] = true;
    doorwayMask[1 * 5 + 2] = true;
    doorwayMask[1 * 5 + 3] = true;

    // Vertical doorway corridor (1,2) -> room (1,3) with flooded (1,1), (1,2), (1,3)
    const vDoorwayCells: DungeonRenderCell[] = [];
    for (let y = 0; y < 5; y += 1) {
      for (let x = 0; x < 3; x += 1) {
        const walkable = x === 1 && y >= 1 && y <= 3;
        vDoorwayCells.push({
          x,
          y,
          walkable,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
          isCorridor: x === 1 && (y === 1 || y === 2),
        });
      }
    }
    const vDoorwayMask = new Array<boolean>(15).fill(false);
    vDoorwayMask[1 * 3 + 1] = true;
    vDoorwayMask[2 * 3 + 1] = true;
    vDoorwayMask[3 * 3 + 1] = true;

    for (const tileSize of [16, 20, 24, 32, 48, 64] as const) {
      const sillBand = tileSize * 0.13;

      const dwRec = createRecordingCtx();
      drawCorrodeTideOverlay(
        dwRec.ctx,
        { phase: 'surge', floodedMask: doorwayMask },
        5,
        3,
        doorwayCells,
        0,
        0,
        tileSize,
        theme4,
        0.25,
        doorwayCells,
        null,
      );
      expect(dwRec.getSaveDepth()).toBe(0);
      const dwRim = dwRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
      expect(dwRim, `H doorway rim at tileSize=${tileSize}`).toBeDefined();
      if (dwRim === undefined) return;
      // Room tile (3,1) is disconnected across (2,1)'s East doorway sill -> emits 1 closed rect
      expect(dwRim.rects).toHaveLength(1);

      const hw = dwRim.lineWidth * 0.5;
      const bossTx = 2 * tileSize;
      const bossTy = 1 * tileSize;
      const bossCx = bossTx + tileSize * 0.5;
      const bossCy = bossTy + tileSize * 0.5;
      const bossOuterR = Math.min(tileSize * 0.46, tileSize * 0.34 * 1.2);
      const bossArcHalfLw = Math.max(1, 1.2 * (tileSize / 48)) * 0.5;
      const bossSealMinRadius = bossOuterR + bossArcHalfLw;

      // ALL emitted shoreline segments (including adjacent room tile (3,1)!) must NOT overlap (2,1)'s East sill band
      const eastSillX0 = bossTx + tileSize - sillBand;
      const eastSillX1 = bossTx + tileSize;
      const eastSillY0 = bossTy + tileSize * 0.08;
      const eastSillY1 = bossTy + tileSize * 0.92;
      for (const seg of dwRim.segments) {
        expect(
          paintedSegmentOverlapBox(seg, hw, eastSillX0, eastSillY0, eastSillX1, eastSillY1),
          `tileSize=${tileSize} seg=[${seg.join(',')}] must NOT bleed into (2,1) East doorway sill`,
        ).toBe(false);
      }

      // Segments belonging to doorway boss tile (2,1) must ALSO strictly clear boss crest radius & East sill,
      // and include BOTH North/South horizontal rims AND East vertical closing rim segments
      const bossTileSegs = dwRim.segments.filter((seg) => {
        const midX = (seg[0] + seg[2]) * 0.5;
        return midX >= bossTx - 1e-4 && midX <= bossTx + tileSize + 1e-4;
      });
      const bossHorizSegs = bossTileSegs.filter((seg) => Math.abs(seg[1] - seg[3]) < 1e-6);
      const bossVertSegs = bossTileSegs.filter((seg) => Math.abs(seg[0] - seg[2]) < 1e-6);
      expect(bossHorizSegs.length).toBeGreaterThanOrEqual(4); // North & South split around boss crest
      expect(bossVertSegs.length).toBeGreaterThanOrEqual(2); // East sill closing rim split around boss crest
      for (const seg of bossTileSegs) {
        expect(Math.max(seg[0], seg[2]) + hw).toBeLessThan(eastSillX0);
        expect(minPaintedRectDistFromCenter(seg, hw, bossCx, bossCy)).toBeGreaterThan(bossSealMinRadius);
      }

      // Vertical doorway: ALL emitted shoreline segments (including room tile (1,3)!) must NOT overlap (1,2)'s South sill band
      const vDwRec = createRecordingCtx();
      drawCorrodeTideOverlay(
        vDwRec.ctx,
        { phase: 'surge', floodedMask: vDoorwayMask },
        3,
        5,
        vDoorwayCells,
        0,
        0,
        tileSize,
        theme4,
        0.25,
        vDoorwayCells,
        null,
      );
      expect(vDwRec.getSaveDepth()).toBe(0);
      const vDwRim = vDwRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
      expect(vDwRim, `V doorway rim at tileSize=${tileSize}`).toBeDefined();
      if (vDwRim === undefined) return;
      const vHw = vDwRim.lineWidth * 0.5;
      const vSillX0 = tileSize + tileSize * 0.08;
      const vSillX1 = tileSize + tileSize * 0.92;
      const vSillY0 = 3 * tileSize - sillBand;
      const vSillY1 = 3 * tileSize;
      for (const seg of vDwRim.segments) {
        expect(
          paintedSegmentOverlapBox(seg, vHw, vSillX0, vSillY0, vSillX1, vSillY1),
          `tileSize=${tileSize} seg=[${seg.join(',')}] must NOT bleed into (1,2) South doorway sill`,
        ).toBe(false);
      }

      // Corridor (1,1)->doorway (2,1) entering 2x2 room (3..4,1..2): (2,1)'s East sill breaks West connectivity
      // on (3,1), so (3,1) cleanly closes its West rim flush with (3,2) with zero SW concave elbow crossing the sill
      const roomExpCells: DungeonRenderCell[] = [];
      for (let y = 0; y < 4; y += 1) {
        for (let x = 0; x < 6; x += 1) {
          const isCorr = y === 1 && (x === 1 || x === 2);
          const isRoom = (y === 1 || y === 2) && (x === 3 || x === 4);
          roomExpCells.push({
            x,
            y,
            walkable: isCorr || isRoom,
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
            isCorridor: isCorr,
          });
        }
      }
      const roomExpMask = new Array<boolean>(24).fill(false);
      roomExpMask[1 * 6 + 1] = true;
      roomExpMask[1 * 6 + 2] = true;
      roomExpMask[1 * 6 + 3] = true;
      roomExpMask[1 * 6 + 4] = true;
      roomExpMask[2 * 6 + 3] = true;
      roomExpMask[2 * 6 + 4] = true;

      const expRec = createRecordingCtx();
      drawCorrodeTideOverlay(
        expRec.ctx,
        { phase: 'surge', floodedMask: roomExpMask },
        6,
        4,
        roomExpCells,
        0,
        0,
        tileSize,
        theme4,
        0.25,
        roomExpCells,
        null,
      );
      const expRim = expRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
      expect(expRim, `Doorway->2x2 room rim at tileSize=${tileSize}`).toBeDefined();
      if (expRim === undefined) return;
      const expHw = expRim.lineWidth * 0.5;
      // Connected unmarked room tile (3,1) aligns at rimInset = 0.06*tileSize across ts=16..64 ([WORLD-AUD-13.3])
      const roomWestX = 3 * tileSize + tileSize * 0.06;
      const room31WestClosed = expRim.segments.some(
        (s) =>
          Math.abs(s[0] - roomWestX) < 1e-3 &&
          Math.abs(s[2] - roomWestX) < 1e-3 &&
          Math.min(s[1], s[3]) < tileSize + tileSize * 0.25 &&
          Math.max(s[1], s[3]) > 2 * tileSize - tileSize * 0.25,
      );
      expect(
        room31WestClosed,
        `Doorway->2x2 room tileSize=${tileSize} must close (3,1) West rim instead of emitting a sill-crossing SW elbow`,
      ).toBe(true);
      for (const seg of expRim.segments) {
        expect(
          paintedSegmentOverlapBox(seg, expHw, eastSillX0, eastSillY0, eastSillX1, eastSillY1),
          `Doorway->2x2 room tileSize=${tileSize} seg=[${seg.join(',')}] must NOT bleed into (2,1) East doorway sill`,
        ).toBe(false);
      }
    }

    // 2. Defensive helper checks: minimal ctx missing line ops, non-finite connectedFloodMask, 4-bit masking
    const rectOnlyCtx = {
      rect(): void {},
    } as unknown as CanvasRenderingContext2D;
    expect(
      traceCorrodeTideSurgeRim(rectOnlyCtx, 0, 0, 48, 2.88, 7.645, 0.925, 0, undefined, DOORWAY_EAST),
    ).toBe(false);

    const nanRec = createRecordingCtx();
    nanRec.ctx.beginPath();
    expect(
      traceCorrodeTideSurgeRim(nanRec.ctx, 0, 0, 48, 2.88, 7.645, 0.925, 0, undefined, Number.NaN),
    ).toBe(false);
    expect(
      traceCorrodeTideSurgeRim(
        nanRec.ctx,
        0,
        0,
        48,
        2.88,
        7.645,
        0.925,
        0,
        undefined,
        Number.POSITIVE_INFINITY,
      ),
    ).toBe(false);
    nanRec.ctx.stroke();
    expect(nanRec.paints[0]?.segments ?? []).toHaveLength(0);
    expect(nanRec.paints[0]?.rects ?? []).toHaveLength(0);

    // 4-bit masking: 17 === 1 (DOORWAY_EAST) and concaveCornerMask 4-bit masking + non-finite guard
    const c1 = createRecordingCtx();
    c1.ctx.beginPath();
    traceCorrodeTideSurgeRim(c1.ctx, 0, 0, 48, 2.88, 7.645, 0.925, 0, undefined, DOORWAY_EAST);
    c1.ctx.stroke();
    const c17 = createRecordingCtx();
    c17.ctx.beginPath();
    traceCorrodeTideSurgeRim(c17.ctx, 0, 0, 48, 2.88, 7.645, 0.925, 0, undefined, 16 | DOORWAY_EAST);
    c17.ctx.stroke();
    expect(c17.paints[0]?.segments).toEqual(c1.paints[0]?.segments);

    const concaveBad = createRecordingCtx();
    concaveBad.ctx.beginPath();
    expect(
      traceCorrodeTideSurgeRim(
        concaveBad.ctx,
        0,
        0,
        48,
        2.88,
        7.645,
        0.925,
        0,
        undefined,
        DOORWAY_WEST | DOORWAY_SOUTH,
        Number.NaN,
      ),
    ).toBe(false);
    expect(
      traceCorrodeTideSurgeRim(
        concaveBad.ctx,
        0,
        0,
        48,
        2.88,
        7.645,
        0.925,
        0,
        undefined,
        DOORWAY_WEST | DOORWAY_SOUTH,
        Number.POSITIVE_INFINITY,
      ),
    ).toBe(false);
    concaveBad.ctx.stroke();
    expect(concaveBad.paints[0]?.segments ?? []).toHaveLength(0);

    const ccBase = createRecordingCtx();
    ccBase.ctx.beginPath();
    traceCorrodeTideSurgeRim(
      ccBase.ctx,
      0,
      0,
      48,
      2.88,
      7.645,
      0.925,
      0,
      undefined,
      DOORWAY_WEST | DOORWAY_SOUTH,
      CONCAVE_SW,
    );
    ccBase.ctx.stroke();
    const ccHighBit = createRecordingCtx();
    ccHighBit.ctx.beginPath();
    traceCorrodeTideSurgeRim(
      ccHighBit.ctx,
      0,
      0,
      48,
      2.88,
      7.645,
      0.925,
      0,
      undefined,
      DOORWAY_WEST | DOORWAY_SOUTH,
      16 | CONCAVE_SW,
    );
    ccHighBit.ctx.stroke();
    expect(ccHighBit.paints[0]?.segments).toEqual(ccBase.paints[0]?.segments);
  });

  it('handles standalone drawCorrodeTideOverlay duplicate [visible,hidden] coords, out-of-order non-grid inputs, 13-arg allCells fallback, and mid-draw exception unwind on non-restoring stubs', () => {
    const tileSize = 48;

    // 1. Duplicate [visible, hidden] coordinates -> last-wins hides (2,1) completely, closing (1,1) as isolated rect
    const dupMask = new Array<boolean>(12).fill(false);
    dupMask[1 * 4 + 1] = true;
    dupMask[1 * 4 + 2] = true;
    const dupCells: DungeonRenderCell[] = [
      { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
      { x: 2, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
      { x: 2, y: 1, walkable: true, fog: 'hidden', marker: 'none', hasLantern: false, isCorridor: false },
    ];
    const dupRec = createRecordingCtx();
    drawCorrodeTideOverlay(
      dupRec.ctx,
      { phase: 'surge', floodedMask: dupMask },
      4,
      3,
      dupCells,
      0,
      0,
      tileSize,
      theme4,
      0.25,
    );
    expect(dupRec.getSaveDepth()).toBe(0);
    const dupRim = dupRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    expect(dupRim).toBeDefined();
    expect(dupRim?.rects).toHaveLength(1);
    expect(dupRim?.segments).toHaveLength(0);

    // 2. Out-of-order sparse non-grid inputs (L-bend in reverse order) match full row-major grid shoreline
    const fullLGrid = buildOpenGrid(5, 5);
    const lMask = new Array<boolean>(25).fill(false);
    lMask[1 * 5 + 1] = true;
    lMask[1 * 5 + 2] = true;
    lMask[2 * 5 + 2] = true;

    const gridRec = createRecordingCtx();
    drawCorrodeTideOverlay(
      gridRec.ctx,
      { phase: 'surge', floodedMask: lMask },
      5,
      5,
      fullLGrid,
      0,
      0,
      tileSize,
      theme4,
      0.25,
      fullLGrid,
      null,
    );
    const gridRim = gridRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    expect(gridRim).toBeDefined();

    const sparseOutOfOrder: DungeonRenderCell[] = [
      { x: 2, y: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
      { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
      { x: 2, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: false },
    ];
    const sparseRec = createRecordingCtx();
    drawCorrodeTideOverlay(
      sparseRec.ctx,
      { phase: 'surge', floodedMask: lMask },
      5,
      5,
      sparseOutOfOrder,
      0,
      0,
      tileSize,
      theme4,
      0.25,
    );
    const sparseRim = sparseRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    expect(sparseRim).toBeDefined();
    expect(sparseRim?.rects).toHaveLength(0);
    expect(normalizeSegments(sparseRim?.segments ?? [])).toEqual(
      normalizeSegments(gridRim?.segments ?? []),
    );

    // 3. 13-arg allCells fallback (gridCells=null, cellLookup=null) matches gridCells identically including doorway sills
    const dwGrid: DungeonRenderCell[] = [];
    for (let y = 0; y < 3; y += 1) {
      for (let x = 0; x < 5; x += 1) {
        const walkable = y === 1 && x >= 1 && x <= 3;
        dwGrid.push({
          x,
          y,
          walkable,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
          isCorridor: y === 1 && (x === 1 || x === 2),
        });
      }
    }
    const dwMask = new Array<boolean>(15).fill(false);
    dwMask[1 * 5 + 1] = true;
    dwMask[1 * 5 + 2] = true;
    dwMask[1 * 5 + 3] = true;
    const onlyFlooded = dwGrid.filter((c) => c.walkable);
    const shuffledAll = [...dwGrid].reverse();

    const refDw = createRecordingCtx();
    drawCorrodeTideOverlay(
      refDw.ctx,
      { phase: 'surge', floodedMask: dwMask },
      5,
      3,
      onlyFlooded,
      0,
      0,
      tileSize,
      theme4,
      0.25,
      dwGrid,
      null,
      null,
    );
    const allCellsDw = createRecordingCtx();
    drawCorrodeTideOverlay(
      allCellsDw.ctx,
      { phase: 'surge', floodedMask: dwMask },
      5,
      3,
      onlyFlooded,
      0,
      0,
      tileSize,
      theme4,
      0.25,
      null,
      null,
      shuffledAll,
    );
    const refDwRim = refDw.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    const allCellsDwRim = allCellsDw.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    expect(allCellsDwRim?.rects).toEqual(refDwRim?.rects);
    expect(normalizeSegments(allCellsDwRim?.segments ?? [])).toEqual(
      normalizeSegments(refDwRim?.segments ?? []),
    );

    // 4. Mid-draw exception unwind on non-restoring stubs: globalAlpha restored + 0 stale SCRATCH_FLOODED_CONNECTED_MASKS leakage
    const pairCells = buildOpenGrid(4, 3);
    const pairMask = new Array<boolean>(12).fill(false);
    pairMask[1 * 4 + 1] = true;
    pairMask[1 * 4 + 2] = true;

    for (const [phase, throwOnOp, throwAtCall] of [
      ['calm', 'stroke', 1],
      ['warning', 'fill', 1],
      ['warning', 'stroke', 1],
      ['surge', 'fill', 2], // Layer 1b subsurface sheen (globalAlpha modified!)
      ['surge', 'stroke', 1], // Layer 2 contiguous shoreline
      ['surge', 'stroke', 2], // Layer 3 ripples (globalAlpha modified!)
    ] as const) {
      let saveDepth = 0;
      let fillCalls = 0;
      let strokeCalls = 0;
      let currentAlpha = 0.75;
      // Intentionally non-restoring save/restore stub to prove explicit writeSafeGlobalAlpha(ctx, baseAlpha) unwind
      const throwingCtx = {
        fillStyle: '#0B0F1A',
        strokeStyle: '#0B0F1A',
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        get globalAlpha(): number {
          return currentAlpha;
        },
        set globalAlpha(v: number) {
          currentAlpha = v;
        },
        save(): void {
          saveDepth += 1;
        },
        restore(): void {
          saveDepth -= 1;
        },
        beginPath(): void {},
        moveTo(): void {},
        lineTo(): void {},
        rect(): void {},
        fillRect(): void {},
        fill(): void {
          fillCalls += 1;
          if (throwOnOp === 'fill' && fillCalls === throwAtCall) {
            throw new Error(`injected mid-draw fill failure (${phase}#${throwAtCall})`);
          }
        },
        stroke(): void {
          strokeCalls += 1;
          if (throwOnOp === 'stroke' && strokeCalls === throwAtCall) {
            throw new Error(`injected mid-draw stroke failure (${phase}#${throwAtCall})`);
          }
        },
        setLineDash(): void {},
      } as unknown as CanvasRenderingContext2D;

      expect(() =>
        drawCorrodeTideOverlay(
          throwingCtx,
          { phase, floodedMask: pairMask },
          4,
          3,
          pairCells,
          0,
          0,
          tileSize,
          theme4,
          0.37,
          pairCells,
          null,
        ),
      ).toThrow(/injected mid-draw/);
      expect(saveDepth, `saveDepth must unwind to 0 after ${phase}/${throwOnOp}#${throwAtCall}`).toBe(0);
      expect(
        currentAlpha,
        `globalAlpha must unwind to 0.75 on non-restoring stub after ${phase}/${throwOnOp}#${throwAtCall}`,
      ).toBeCloseTo(0.75, 6);

      // Immediately draw an isolated 1x1 surge tile to prove zero stale SCRATCH_FLOODED_CONNECTED_MASKS leakage
      const singleMask = new Array<boolean>(12).fill(false);
      singleMask[1 * 4 + 1] = true;
      const followRec = createRecordingCtx();
      drawCorrodeTideOverlay(
        followRec.ctx,
        { phase: 'surge', floodedMask: singleMask },
        4,
        3,
        pairCells,
        0,
        0,
        tileSize,
        theme4,
        0.25,
        pairCells,
        null,
      );
      const followRim = followRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
      expect(followRim?.rects).toHaveLength(1);
      expect(followRim?.segments).toHaveLength(0);
    }
  });

  it('survives hostile globalAlpha getter and setter stubs across calm, warning, and surge with saveDepth === 0', () => {
    const tileSize = 48;
    const cells = buildOpenGrid(4, 3);
    const mask = new Array<boolean>(12).fill(false);
    mask[1 * 4 + 1] = true;
    mask[1 * 4 + 2] = true;

    for (const phase of ['calm', 'warning', 'surge'] as const) {
      let saveDepth = 0;
      let drawOps = 0;
      const hostileCtx = {
        fillStyle: '#0B0F1A',
        strokeStyle: '#0B0F1A',
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        get globalAlpha(): number {
          throw new Error('hostile globalAlpha getter');
        },
        set globalAlpha(_v: number) {
          throw new Error('hostile globalAlpha setter');
        },
        save(): void {
          saveDepth += 1;
        },
        restore(): void {
          saveDepth -= 1;
        },
        beginPath(): void {},
        moveTo(): void {},
        lineTo(): void {},
        rect(): void {},
        fillRect(): void {
          drawOps += 1;
        },
        fill(): void {
          drawOps += 1;
        },
        stroke(): void {
          drawOps += 1;
        },
        setLineDash(): void {},
      } as unknown as CanvasRenderingContext2D;

      const tide: CorrodeTideRenderState = { phase, floodedMask: mask };
      expect(() =>
        drawCorrodeTideOverlay(
          hostileCtx,
          tide,
          4,
          3,
          cells,
          0,
          0,
          tileSize,
          theme4,
          0.37,
          cells,
          null,
        ),
      ).not.toThrow();
      expect(saveDepth, `hostile globalAlpha must unwind saveDepth to 0 in phase=${phase}`).toBe(0);
      expect(drawOps, `hostile globalAlpha must still paint in phase=${phase}`).toBeGreaterThan(0);
    }
  });

  it('adds a pulsing corrosive liquid subsurface sheen in surge with zero rgba churn while preserving WCAG AA >= 4.5:1 contrast over 4F floorWash', () => {
    const tileSize = 48;
    const cells = buildOpenGrid(4, 3);
    const mask = new Array<boolean>(12).fill(false);
    mask[1 * 4 + 1] = true;
    mask[1 * 4 + 2] = true;

    // Sample trough & peak of Layer 1b liquidPulse = 0.5 + 0.5 * sin(t * 2.4)
    const sampleTimes = [0, 0.35, Math.PI / (2 * 2.4), (3 * Math.PI) / (2 * 2.4)] as const;
    let refRgbaSet: string[] | null = null;
    const observedSheenAlphas: number[] = [];
    let observedLayer1Alpha = 0;

    for (const t of sampleTimes) {
      const rec = createRecordingCtx();
      drawCorrodeTideOverlay(
        rec.ctx,
        { phase: 'surge', floodedMask: mask },
        4,
        3,
        cells,
        0,
        0,
        tileSize,
        theme4,
        t,
        cells,
        null,
      );
      expect(rec.getSaveDepth()).toBe(0);

      // Zero WITH_ALPHA_CACHE continuous-float churn across timestamps
      const rgbaSet = [...new Set(rec.styles.filter((s) => s.startsWith('rgba(')))].sort();
      if (refRgbaSet === null) {
        refRgbaSet = rgbaSet;
      } else {
        expect(rgbaSet).toEqual(refRgbaSet);
      }

      const layer1Fill = rec.paints.find((p) => p.op === 'fill' && p.style === surgeWashStyle);
      expect(layer1Fill).toBeDefined();
      if (layer1Fill !== undefined) {
        observedLayer1Alpha = parseRgbaAlpha(layer1Fill.style) ?? 0;
      }

      const layer1bFill = rec.paints.find((p) => p.op === 'fill' && p.style === CORRODE_TIDE_ABYSS_FILL);
      expect(layer1bFill, `surge at t=${t} must emit Layer 1b corrosive subsurface fill`).toBeDefined();
      if (layer1bFill !== undefined) {
        expect(layer1bFill.alpha).toBeGreaterThan(0);
        observedSheenAlphas.push(layer1bFill.alpha);
      }
    }

    // Subsurface glow must visibly pulse between trough and peak
    const minSheen = Math.min(...observedSheenAlphas);
    const maxSheen = Math.max(...observedSheenAlphas);
    expect(maxSheen).toBeGreaterThan(minSheen + 0.005);
    expect(observedLayer1Alpha).toBeCloseTo(0.58, 4);

    // Compute ACTUAL peak composite luminance over 4F floorWash and floorBase and verify WCAG AA >= 4.5:1
    const abyssFillRgb = hexToRgb(CORRODE_TIDE_ABYSS_FILL);
    const requiredForegroundTokens: readonly (readonly [string, string])[] = [
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
    ];

    for (const [surfaceName, surfaceHex] of [
      ['floorWash', p4.floorWash],
      ['floorBase', p4.floorBase],
    ] as const) {
      const baseRgb = hexToRgb(surfaceHex);
      const afterL1 = blendRgb(abyssFillRgb, baseRgb, observedLayer1Alpha);
      const afterPeakL1b = blendRgb(abyssFillRgb, afterL1, maxSheen);
      const peakBgLum = rgbLuminance(afterPeakL1b);

      for (const [tokenName, tokenHex] of requiredForegroundTokens) {
        const fgLum = rgbLuminance(hexToRgb(tokenHex));
        const cr = contrastRatio(fgLum, peakBgLum);
        expect(
          cr,
          `Peak surge composite over 4F ${surfaceName} vs PALETTE.${tokenName} CR=${cr.toFixed(2)}:1 must clear WCAG AA >= 4.5:1`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('[R6-Finding-1 P1] closes doorway sill-facing rims on both sides with zero 8.6px open gap (Repro A) and handles 4-way sill-marked closing rims + fallback wedges (Repro B)', () => {
    const tileSize = 48;
    const inset = tileSize * 0.06;
    const scale = tileSize / 48;
    const surgeLw = Math.max(1.5, 1.85 * scale);
    const hw = surgeLw * 0.5;
    const sillInset = tileSize * 0.14 + hw;
    const sillBand = tileSize * 0.13;

    // --- R6 Repro A1: Horizontal 1-tile doorway mouth (2,2) bordering flooded room (3,2) with isCorridor: undefined ---
    // Grid 6x5:
    // ######
    // ###..#  <- room (3,1), (4,1)
    // #....#  <- corridor (1,2), doorway mouth (2,2) [East sill], room (3,2), (4,2)
    // ###..#  <- room (3,3), (4,3)
    // ######
    const buildLegacyDoorwayGrid = (): DungeonRenderCell[] => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 5; y += 1) {
        for (let x = 0; x < 6; x += 1) {
          const isCorr = y === 2 && (x === 1 || x === 2);
          const isRoom = y >= 1 && y <= 3 && (x === 3 || x === 4);
          cells.push({
            x,
            y,
            walkable: isCorr || isRoom,
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
            isCorridor: undefined,
          });
        }
      }
      return cells;
    };

    const legacyCells = buildLegacyDoorwayGrid();
    // Flood ONLY doorway mouth (2,2) and room tile (3,2): both MUST cleanly close their sill-facing rims!
    const pairDoorMask = new Array<boolean>(30).fill(false);
    pairDoorMask[2 * 6 + 2] = true;
    pairDoorMask[2 * 6 + 3] = true;

    const pairRec = createRecordingCtx();
    drawCorrodeTideOverlay(
      pairRec.ctx,
      { phase: 'surge', floodedMask: pairDoorMask },
      6,
      5,
      legacyCells,
      0,
      0,
      tileSize,
      theme4,
      0.25,
      legacyCells,
      null,
    );
    expect(pairRec.getSaveDepth()).toBe(0);
    const pairRim = pairRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    expect(pairRim).toBeDefined();
    if (pairRim === undefined) return;

    // Room tile (3,2) is disconnected West by (2,2)'s East doorway sill -> closed 4-sided rect at (3*48+inset, 2*48+inset)
    expect(pairRim.rects).toHaveLength(1);
    const roomRect = pairRim.rects[0];
    expect(roomRect).toBeDefined();
    if (roomRect !== undefined) {
      expect(roomRect[0]).toBeCloseTo(3 * tileSize + inset, 4);
      expect(roomRect[1]).toBeCloseTo(2 * tileSize + inset, 4);
      expect(roomRect[2]).toBeCloseTo(tileSize - inset * 2, 4);
      expect(roomRect[3]).toBeCloseTo(tileSize - inset * 2, 4);
    }

    // Doorway mouth (2,2) has active East sill -> closes its East sill-facing rim at x = 3*tileSize - sillInset
    // (split around center seal -> 2 vertical closing segments) PLUS unbroken N/S/W sides -> 5 segments, 0 open gap
    const mouthTx = 2 * tileSize;
    const mouthTy = 2 * tileSize;
    const mouthEastX = mouthTx + tileSize - sillInset;
    const mouthEastClosing = pairRim.segments.filter(
      (s) => Math.abs(s[0] - mouthEastX) < 1e-4 && Math.abs(s[2] - mouthEastX) < 1e-4,
    );
    expect(
      mouthEastClosing.length,
      'doorway mouth (2,2) must emit East closing rim segments clearing center seal & sill',
    ).toBeGreaterThanOrEqual(1);
    expect(pairRim.segments.length).toBeGreaterThanOrEqual(4);

    // Zero segments overlap (2,2)'s East doorway sill band [3*ts - sillBand, 3*ts]
    const sillX0 = mouthTx + tileSize - sillBand;
    const sillX1 = mouthTx + tileSize;
    const sillY0 = mouthTy + tileSize * 0.08;
    const sillY1 = mouthTy + tileSize * 0.92;
    for (const seg of pairRim.segments) {
      expect(paintedSegmentOverlapBox(seg, hw, sillX0, sillY0, sillX1, sillY1)).toBe(false);
    }

    // --- R6 Repro A2: Connected corridor (1,2)->mouth (2,2) entering flooded 2x3 room (3..4, 1..3), isCorridor: undefined ---
    const fullFloodMask = new Array<boolean>(30).fill(false);
    fullFloodMask[2 * 6 + 1] = true;
    fullFloodMask[2 * 6 + 2] = true;
    for (let y = 1; y <= 3; y += 1) {
      fullFloodMask[y * 6 + 3] = true;
      fullFloodMask[y * 6 + 4] = true;
    }
    const fullRec = createRecordingCtx();
    drawCorrodeTideOverlay(
      fullRec.ctx,
      { phase: 'surge', floodedMask: fullFloodMask },
      6,
      5,
      legacyCells,
      0,
      0,
      tileSize,
      theme4,
      0.25,
      legacyCells,
      null,
    );
    expect(fullRec.getSaveDepth()).toBe(0);
    const fullRim = fullRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    expect(fullRim).toBeDefined();
    if (fullRim === undefined) return;
    expect(fullRim.rects).toHaveLength(0);

    // (2,2) must close its East rim at x = mouthEastX; (3,2) must close its West rim at x = 3*tileSize + inset
    // spanning flush from boundN to boundS across the 3-tile tall room West wall with ZERO concave elbows crossing the sill!
    const roomWestX = 3 * tileSize + inset;
    const roomWestSegOn32 = fullRim.segments.find(
      (s) =>
        Math.abs(s[0] - roomWestX) < 1e-4 &&
        Math.abs(s[2] - roomWestX) < 1e-4 &&
        Math.abs(Math.min(s[1], s[3]) - (2 * tileSize + hw)) < 1e-4 &&
        Math.abs(Math.max(s[1], s[3]) - (3 * tileSize - hw)) < 1e-4,
    );
    expect(
      roomWestSegOn32,
      'room tile (3,2) bordering legacy doorway mouth (2,2) must close its West vertical shoreline flush',
    ).toBeDefined();
    const mouthEastSegsFull = fullRim.segments.filter(
      (s) => Math.abs(s[0] - mouthEastX) < 1e-4 && Math.abs(s[2] - mouthEastX) < 1e-4,
    );
    expect(
      mouthEastSegsFull.length,
      'corridor doorway mouth (2,2) must close its East rim against room (3,2)',
    ).toBeGreaterThanOrEqual(1);
    for (const seg of fullRim.segments) {
      expect(paintedSegmentOverlapBox(seg, hw, sillX0, sillY0, sillX1, sillY1)).toBe(false);
    }

    // --- R6 Repro A3: Vertical 1-tile doorway mouth (2,2) bordering flooded room (2,3) with isCorridor: undefined ---
    const vLegacyCells: DungeonRenderCell[] = [];
    for (let y = 0; y < 6; y += 1) {
      for (let x = 0; x < 5; x += 1) {
        const isCorr = x === 2 && (y === 1 || y === 2);
        const isRoom = x >= 1 && x <= 3 && (y === 3 || y === 4);
        vLegacyCells.push({
          x,
          y,
          walkable: isCorr || isRoom,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
          isCorridor: undefined,
        });
      }
    }
    const vPairMask = new Array<boolean>(30).fill(false);
    vPairMask[2 * 5 + 2] = true;
    vPairMask[3 * 5 + 2] = true;
    const vPairRec = createRecordingCtx();
    drawCorrodeTideOverlay(
      vPairRec.ctx,
      { phase: 'surge', floodedMask: vPairMask },
      5,
      6,
      vLegacyCells,
      0,
      0,
      tileSize,
      theme4,
      0.25,
      vLegacyCells,
      null,
    );
    expect(vPairRec.getSaveDepth()).toBe(0);
    const vPairRim = vPairRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
    expect(vPairRim).toBeDefined();
    if (vPairRim === undefined) return;
    // Room tile (2,3) disconnects North across (2,2)'s South doorway sill -> 1 closed rect
    expect(vPairRim.rects).toHaveLength(1);
    // Doorway mouth (2,2) closes its South sill-facing horizontal rim at y = 3*tileSize - sillInset
    const mouthSouthY = 3 * tileSize - sillInset;
    const mouthSouthClosing = vPairRim.segments.filter(
      (s) => Math.abs(s[1] - mouthSouthY) < 1e-4 && Math.abs(s[3] - mouthSouthY) < 1e-4,
    );
    expect(mouthSouthClosing.length).toBeGreaterThanOrEqual(1);
    const vSillX0 = 2 * tileSize + tileSize * 0.08;
    const vSillX1 = 2 * tileSize + tileSize * 0.92;
    const vSillY0 = 3 * tileSize - sillBand;
    const vSillY1 = 3 * tileSize;
    for (const seg of vPairRim.segments) {
      expect(paintedSegmentOverlapBox(seg, hw, vSillX0, vSillY0, vSillX1, vSillY1)).toBe(false);
    }

    // --- R6 Repro B: 4-way active sill with connectedMask = 0x0f, concaveMask = 0 ---
    // 1. At tileSize = 48, traceCorrodeTideSurgeRim(..., 0x0f, undefined, 0x0f, 0) MUST return true & emit closing rims
    //    matching connectedFloodMask = 0, edgeMask = 0x0f!
    const directFourWay = createRecordingCtx();
    directFourWay.ctx.beginPath();
    const fourWayTraced = traceCorrodeTideSurgeRim(
      directFourWay.ctx,
      96,
      96,
      tileSize,
      inset,
      sillInset,
      hw,
      0x0f,
      undefined,
      0x0f,
      0,
    );
    directFourWay.ctx.stroke();

    const refFourWay = createRecordingCtx();
    refFourWay.ctx.beginPath();
    const refTraced = traceCorrodeTideSurgeRim(
      refFourWay.ctx,
      96,
      96,
      tileSize,
      inset,
      sillInset,
      hw,
      0x0f,
      undefined,
      0,
      0,
    );
    refFourWay.ctx.stroke();

    expect(fourWayTraced).toBe(true);
    expect(refTraced).toBe(true);
    expect(directFourWay.paints[0]?.segments ?? []).toHaveLength(8);
    expect(directFourWay.paints[0]?.segments).toEqual(refFourWay.paints[0]?.segments);

    // At tileSize = 14 (< DOORWAY_THRESHOLD_MIN_TILE_SIZE), sills are inactive (activeMask === 0),
    // so 4-way connected tile with concaveMask = 0 still behaves as an interior tile (returns false, 0 segments)
    const tinyFourWay = createRecordingCtx();
    tinyFourWay.ctx.beginPath();
    expect(
      traceCorrodeTideSurgeRim(
        tinyFourWay.ctx,
        28,
        28,
        14,
        14 * 0.06,
        14 * 0.14 + 0.75,
        0.75,
        0x0f,
        undefined,
        0x0f,
        0,
      ),
    ).toBe(false);
    tinyFourWay.ctx.stroke();
    expect(tinyFourWay.paints[0]?.segments ?? []).toHaveLength(0);

    // 2. When a 4-way sill-marked tile clips all 4 sides around its center seal (e.g. ts = 18..21 non-boss, ts = 16..27 boss),
    //    traceCorrodeTideSurgeRim(..., 0x0f, clearOv, 0x0f, 0) returns false -> 4 corner fallback wedges emit cleanly!
    for (const ts of [16, 18, 21, 27] as const) {
      const sScale = ts / 48;
      const sLw = Math.max(1.5, 1.85 * sScale);
      const sHw = sLw * 0.5;
      const sSillInset = ts * 0.14 + sHw;
      const bossOuterR = Math.min(ts * 0.46, ts * 0.34 * 1.2);
      const bossArcHalf = Math.max(1, 1.2 * sScale) * 0.5;
      const bossClear = Math.max(ts * 0.41, bossOuterR + bossArcHalf + ts * 0.005);

      const clippedRec = createRecordingCtx();
      clippedRec.ctx.beginPath();
      const traced = traceCorrodeTideSurgeRim(
        clippedRec.ctx,
        40,
        80,
        ts,
        ts * 0.06,
        sSillInset,
        sHw,
        0x0f,
        bossClear,
        0x0f,
        0,
      );
      clippedRec.ctx.stroke();
      expect(traced, `4-way sill boss tile ts=${ts} with connectedMask=0x0f clips to 0 segments`).toBe(false);
      expect(clippedRec.paints[0]?.segments ?? []).toHaveLength(0);

      // Corner fallback wedges trace all 4 vacant corner pockets
      const fbRec = createRecordingCtx();
      fbRec.ctx.beginPath();
      expect(traceCorrodeTideCornerFallbackWedges(fbRec.ctx, 40, 80, ts)).toBe(true);
      fbRec.ctx.fill();
      expect(fbRec.paints[0]?.rects ?? []).toHaveLength(4);
    }

    // 3. Verify drawCorrodeTideOverlayInternal gates surge fallback wedges on effectiveConnected = connectedMask & ~edgeMask
    //    so a 4-way sill-marked tile (edgeMask === 15) with connectedMask === 0x0f emits fallback wedges instead of suppressing them
    const tilesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8');
    const fnStart = tilesSrc.indexOf('function drawCorrodeTideOverlayInternal');
    const fnEnd = tilesSrc.indexOf('\nfunction ', fnStart + 1);
    const fnBody = tilesSrc.slice(fnStart, fnEnd > fnStart ? fnEnd : tilesSrc.length);
    expect(fnBody).toContain('connectedMask & ~edgeMask');
    expect(fnBody).toContain('effectiveConnected !== 0x0f || concaveMask !== 0');
  });
});
