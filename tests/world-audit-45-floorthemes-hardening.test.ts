import { describe, expect, it, vi } from 'vitest';

import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  type FloorNumber,
} from '../src/render/floorThemes';
import { withAlpha } from '../src/render/palette';

interface RecordedSeg {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
  readonly style: string;
}

interface RecordedArc {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly start: number;
  readonly end: number;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly style: string;
  readonly mode: 'fill' | 'stroke';
}

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly style: string;
}

interface PrecisionRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly segs: RecordedSeg[];
  readonly arcs: RecordedArc[];
  readonly rects: RecordedRect[];
  readonly styles: string[];
  readonly getSaveDepth: () => number;
}

function createPrecisionRecorder(opts?: { readonly omitArc?: boolean }): PrecisionRecorder {
  const segs: RecordedSeg[] = [];
  const arcs: RecordedArc[] = [];
  const rects: RecordedRect[] = [];
  const styles: string[] = [];
  let saveDepth = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;

  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    tx: number;
    ty: number;
    sx: number;
    sy: number;
  }> = [];

  let pendingSegs: Array<readonly [number, number, number, number]> = [];
  let pendingArcs: Array<{ cx: number; cy: number; r: number; start: number; end: number }> = [];
  let subStart: readonly [number, number] | null = null;
  let curPt: readonly [number, number] | null = null;

  const toX = (lx: number): number => tx + lx * sx;
  const toY = (ly: number): number => ty + ly * sy;

  const raw: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = typeof v === 'string' ? v : 'gradient';
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = typeof v === 'string' ? v : 'gradient';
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
      stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, tx, ty, sx, sy });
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
        tx = top.tx;
        ty = top.ty;
        sx = top.sx;
        sy = top.sy;
      }
    },
    translate(dx: number, dy: number): void {
      tx += dx * sx;
      ty += dy * sy;
    },
    scale(nsx: number, nsy: number): void {
      sx *= nsx;
      sy *= nsy;
    },
    beginPath(): void {
      pendingSegs = [];
      pendingArcs = [];
      subStart = null;
      curPt = null;
    },
    moveTo(x: number, y: number): void {
      const wx = toX(x);
      const wy = toY(y);
      subStart = [wx, wy];
      curPt = [wx, wy];
    },
    lineTo(x: number, y: number): void {
      const wx = toX(x);
      const wy = toY(y);
      if (curPt !== null) {
        pendingSegs.push([curPt[0], curPt[1], wx, wy]);
      } else {
        subStart = [wx, wy];
      }
      curPt = [wx, wy];
    },
    rect(x: number, y: number, w: number, h: number): void {
      const wx = toX(x);
      const wy = toY(y);
      const ww = w * sx;
      const wh = h * sy;
      pendingSegs.push(
        [wx, wy, wx + ww, wy],
        [wx + ww, wy, wx + ww, wy + wh],
        [wx + ww, wy + wh, wx, wy + wh],
        [wx, wy + wh, wx, wy],
      );
      subStart = [wx, wy];
      curPt = [wx, wy];
    },
    closePath(): void {
      if (
        curPt !== null &&
        subStart !== null &&
        Math.hypot(curPt[0] - subStart[0], curPt[1] - subStart[1]) > 1e-6
      ) {
        pendingSegs.push([curPt[0], curPt[1], subStart[0], subStart[1]]);
      }
      curPt = subStart;
    },
    fill(): void {
      styles.push(fillStyle);
      for (const a of pendingArcs) {
        arcs.push({ ...a, lineWidth: 0, lineCap, style: fillStyle, mode: 'fill' });
      }
    },
    stroke(): void {
      styles.push(strokeStyle);
      for (const [x0, y0, x1, y1] of pendingSegs) {
        segs.push({ x0, y0, x1, y1, lineWidth, lineCap, lineJoin, style: strokeStyle });
      }
      for (const a of pendingArcs) {
        arcs.push({ ...a, lineWidth, lineCap, style: strokeStyle, mode: 'stroke' });
      }
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      styles.push(fillStyle);
      rects.push({ x: toX(x), y: toY(y), w: w * sx, h: h * sy, style: fillStyle });
    },
    strokeRect(): void {},
    setLineDash(): void {},
  };

  if (opts?.omitArc !== true) {
    raw.arc = (cx: number, cy: number, r: number, start: number, end: number): void => {
      const wcx = toX(cx);
      const wcy = toY(cy);
      const wr = Math.abs(r * Math.max(Math.abs(sx), Math.abs(sy)));
      pendingArcs.push({ cx: wcx, cy: wcy, r: wr, start, end });
      curPt = [wcx + wr * Math.cos(end), wcy + wr * Math.sin(end)];
      if (subStart === null) {
        subStart = [wcx + wr * Math.cos(start), wcy + wr * Math.sin(start)];
      }
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    segs,
    arcs,
    rects,
    styles,
    getSaveDepth: () => saveDepth,
  };
}

function extractMortarBandCoords(
  segs: readonly RecordedSeg[],
  mortarStyle: string,
  size: number,
  qx: number,
  qy: number,
): {
  readonly horizBandY: number;
  readonly sideBandInnerX: number;
} {
  const mortarSegs = segs.filter((s) => s.style === mortarStyle);
  const horiz = mortarSegs.find(
    (s) =>
      Math.abs(s.y0 - s.y1) < 1e-6 &&
      Math.abs(Math.min(s.x0, s.x1)) < 1e-6 &&
      Math.abs(Math.max(s.x0, s.x1) - size) < 1e-6 &&
      (qy === 0 ? s.y0 > size * 0.1 : s.y0 > size * 0.5),
  );
  if (horiz === undefined) {
    throw new Error(`Missing horizontal band mortar segment for qx=${qx}, qy=${qy}, size=${size}`);
  }

  const side = mortarSegs.find((s) => {
    if (Math.abs(s.x0 - s.x1) >= 1e-6) return false;
    const minY = Math.min(s.y0, s.y1);
    const maxY = Math.max(s.y0, s.y1);
    if (qx === 0) {
      if (s.x0 <= size * 0.1 || s.x0 >= size * 0.4) return false;
    } else {
      if (s.x0 <= size * 0.6 || s.x0 >= size * 0.9) return false;
    }
    return qy === 0
      ? Math.abs(maxY - size) < 1e-6 && minY > size * 0.1
      : Math.abs(minY) < 1e-6 && maxY > size * 0.5;
  });
  if (side === undefined) {
    throw new Error(`Missing vertical side band mortar segment for qx=${qx}, qy=${qy}, size=${size}`);
  }

  return {
    horizBandY: horiz.y0,
    sideBandInnerX: side.x0,
  };
}

function measurePaintedStrokeBounds(rec: PrecisionRecorder): {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
} {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const s of rec.segs) {
    const halfW = s.lineWidth * 0.5;
    const dx = s.x1 - s.x0;
    const dy = s.y1 - s.y0;
    const len = Math.hypot(dx, dy);
    let padX = halfW;
    let padY = halfW;
    if (len > 1e-9) {
      const ux = Math.abs(dx) / len;
      const uy = Math.abs(dy) / len;
      if (s.lineCap === 'butt') {
        padX = halfW * uy;
        padY = halfW * ux;
      } else if (s.lineCap === 'square') {
        padX = halfW * (ux + uy);
        padY = halfW * (ux + uy);
      }
    }
    minX = Math.min(minX, Math.min(s.x0, s.x1) - padX);
    maxX = Math.max(maxX, Math.max(s.x0, s.x1) + padX);
    minY = Math.min(minY, Math.min(s.y0, s.y1) - padY);
    maxY = Math.max(maxY, Math.max(s.y0, s.y1) + padY);
  }

  for (const a of rec.arcs) {
    const halfW = a.mode === 'stroke' ? a.lineWidth * 0.5 : 0;
    const isUpperSemi = Math.abs(a.start - Math.PI) < 0.05 && Math.abs(a.end) < 0.05;
    minX = Math.min(minX, a.cx - a.r - halfW);
    maxX = Math.max(maxX, a.cx + a.r + halfW);
    minY = Math.min(minY, a.cy - a.r - halfW);
    maxY = Math.max(maxY, (isUpperSemi ? a.cy : a.cy + a.r) + halfW);
  }

  return { minX, maxX, minY, maxY };
}

describe('[WORLD-AUD-45.5][P2] 2F 2x2 Sanctuary Tablet Seam Alignment, qy===1 Floating Stub Removal, & drawThemedWallCapRelief v0 Scale OOB Cap', () => {
  it('1. aligns 2F 2x2 Moonlit Sanctuary Tablet topBandY, botBandY, and sideBandW with 0.000px internal midline seam discontinuity across 121 superblocks (bx,by in -5..5) at 48px & 64px and zero .xx5 centipixel drift across 48..64px', () => {
    const theme2 = FLOOR_THEMES[2];
    const mortarStyle = withAlpha(theme2.palette.crackInk, 0.76);
    const innerLipStyle = withAlpha(theme2.palette.wallTrimStrong, 0.16);

    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDelSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const size of [48, 64] as const) {
        let maxTopJump = 0;
        let maxBotJump = 0;
        let maxSideJump = 0;
        let maxSideSymmetryDiff = 0;
        let maxLipJump = 0;
        let maxWashJump = 0;
        const seenTopFracs = new Set<string>();
        const seenBotFracs = new Set<string>();
        const seenSideFracs = new Set<string>();

        for (let by = -5; by <= 5; by += 1) {
          for (let bx = -5; bx <= 5; bx += 1) {
            const nw = createPrecisionRecorder();
            const ne = createPrecisionRecorder();
            const sw = createPrecisionRecorder();
            const se = createPrecisionRecorder();

            drawThemedFloorSurface(nw.ctx, theme2, bx * 2, by * 2, 0, 0, size, 'none');
            drawThemedFloorSurface(ne.ctx, theme2, bx * 2 + 1, by * 2, 0, 0, size, 'none');
            drawThemedFloorSurface(sw.ctx, theme2, bx * 2, by * 2 + 1, 0, 0, size, 'none');
            drawThemedFloorSurface(se.ctx, theme2, bx * 2 + 1, by * 2 + 1, 0, 0, size, 'none');

            expect(nw.getSaveDepth()).toBe(0);
            expect(ne.getSaveDepth()).toBe(0);
            expect(sw.getSaveDepth()).toBe(0);
            expect(se.getSaveDepth()).toBe(0);

            const nwB = extractMortarBandCoords(nw.segs, mortarStyle, size, 0, 0);
            const neB = extractMortarBandCoords(ne.segs, mortarStyle, size, 1, 0);
            const swB = extractMortarBandCoords(sw.segs, mortarStyle, size, 0, 1);
            const seB = extractMortarBandCoords(se.segs, mortarStyle, size, 1, 1);

            const topJump = Math.abs(nwB.horizBandY - neB.horizBandY);
            const botJump = Math.abs(swB.horizBandY - seB.horizBandY);
            const leftSideJump = Math.abs(nwB.sideBandInnerX - swB.sideBandInnerX);
            const rightSideJump = Math.abs(neB.sideBandInnerX - seB.sideBandInnerX);
            const sideSymDiff = Math.abs(nwB.sideBandInnerX - (size - neB.sideBandInnerX));

            maxTopJump = Math.max(maxTopJump, topJump);
            maxBotJump = Math.max(maxBotJump, botJump);
            maxSideJump = Math.max(maxSideJump, leftSideJump, rightSideJump);
            maxSideSymmetryDiff = Math.max(maxSideSymmetryDiff, sideSymDiff);

            // Border wash fillRects (indices 1,2 = top/bot bands; index 3 = side band) also align seamlessly
            const nwTopRect = nw.rects[1];
            const neTopRect = ne.rects[1];
            const swBotRect = sw.rects[1];
            const seBotRect = se.rects[1];
            const nwSideRect = nw.rects[3];
            const swSideRect = sw.rects[3];
            const neSideRect = ne.rects[3];
            const seSideRect = se.rects[3];
            if (
              nwTopRect !== undefined &&
              neTopRect !== undefined &&
              swBotRect !== undefined &&
              seBotRect !== undefined &&
              nwSideRect !== undefined &&
              swSideRect !== undefined &&
              neSideRect !== undefined &&
              seSideRect !== undefined
            ) {
              maxWashJump = Math.max(
                maxWashJump,
                Math.abs(nwTopRect.h - neTopRect.h),
                Math.abs(swBotRect.y - seBotRect.y),
                Math.abs(nwSideRect.w - swSideRect.w),
                Math.abs(neSideRect.x - seSideRect.x),
              );
            }

            // Inner chamfer lips (wallTrimStrong@0.16) align seamlessly across both horizontal & vertical midlines
            const nwHorizLip = nw.segs.find((s) => s.style === innerLipStyle && Math.abs(s.y0 - s.y1) < 1e-6);
            const neHorizLip = ne.segs.find((s) => s.style === innerLipStyle && Math.abs(s.y0 - s.y1) < 1e-6);
            const swHorizLip = sw.segs.find((s) => s.style === innerLipStyle && Math.abs(s.y0 - s.y1) < 1e-6);
            const seHorizLip = se.segs.find((s) => s.style === innerLipStyle && Math.abs(s.y0 - s.y1) < 1e-6);
            const nwVertLip = nw.segs.find(
              (s) => s.style === innerLipStyle && Math.abs(s.x0 - s.x1) < 1e-6 && Math.max(s.y0, s.y1) > size * 0.5,
            );
            const swVertLip = sw.segs.find(
              (s) => s.style === innerLipStyle && Math.abs(s.x0 - s.x1) < 1e-6 && Math.min(s.y0, s.y1) < size * 0.5,
            );
            const neVertLip = ne.segs.find(
              (s) => s.style === innerLipStyle && Math.abs(s.x0 - s.x1) < 1e-6 && Math.max(s.y0, s.y1) > size * 0.5,
            );
            const seVertLip = se.segs.find(
              (s) => s.style === innerLipStyle && Math.abs(s.x0 - s.x1) < 1e-6 && Math.min(s.y0, s.y1) < size * 0.5,
            );
            if (
              nwHorizLip !== undefined &&
              neHorizLip !== undefined &&
              swHorizLip !== undefined &&
              seHorizLip !== undefined &&
              nwVertLip !== undefined &&
              swVertLip !== undefined &&
              neVertLip !== undefined &&
              seVertLip !== undefined
            ) {
              maxLipJump = Math.max(
                maxLipJump,
                Math.abs(nwHorizLip.y0 - neHorizLip.y0),
                Math.abs(swHorizLip.y0 - seHorizLip.y0),
                Math.abs(nwVertLip.x0 - swVertLip.x0),
                Math.abs(neVertLip.x0 - seVertLip.x0),
              );
            }

            const topFrac = nwB.horizBandY / size;
            const botFrac = swB.horizBandY / size;
            const sideFrac = nwB.sideBandInnerX / size;
            expect(topFrac, `topBandFrac in [0.20, 0.24] for block (${bx},${by})`).toBeGreaterThanOrEqual(0.2 - 1e-6);
            expect(topFrac, `topBandFrac in [0.20, 0.24] for block (${bx},${by})`).toBeLessThanOrEqual(0.24 + 1e-6);
            expect(botFrac, `botBandFrac in [0.76, 0.80] for block (${bx},${by})`).toBeGreaterThanOrEqual(0.76 - 1e-6);
            expect(botFrac, `botBandFrac in [0.76, 0.80] for block (${bx},${by})`).toBeLessThanOrEqual(0.8 + 1e-6);
            expect(sideFrac, `sideBandFrac in [0.20, 0.23] for block (${bx},${by})`).toBeGreaterThanOrEqual(0.2 - 1e-6);
            expect(sideFrac, `sideBandFrac in [0.20, 0.23] for block (${bx},${by})`).toBeLessThanOrEqual(0.23 + 1e-6);

            seenTopFracs.add(topFrac.toFixed(4));
            seenBotFracs.add(botFrac.toFixed(4));
            seenSideFracs.add(sideFrac.toFixed(4));
          }
        }

        expect(maxTopJump, `@${size}px maxTopJump across 121 2x2 blocks must be 0`).toBe(0);
        expect(maxBotJump, `@${size}px maxBotJump across 121 2x2 blocks must be 0`).toBe(0);
        expect(maxSideJump, `@${size}px maxSideJump across 121 2x2 blocks must be 0`).toBe(0);
        expect(maxSideSymmetryDiff, `@${size}px left/right sideBand symmetry`).toBeLessThan(1e-12);
        expect(maxWashJump, `@${size}px border wash fillRect jump across 121 2x2 blocks must be 0`).toBe(0);
        expect(maxLipJump, `@${size}px inner chamfer lip jump across 121 2x2 blocks must be 0`).toBe(0);

        // Genuine architectural variety across 121 superblocks (never collapsed to a single static constant)
        expect(seenTopFracs.size, `@${size}px topBandFrac distinct values >= 6`).toBeGreaterThanOrEqual(6);
        expect(seenBotFracs.size, `@${size}px botBandFrac distinct values >= 6`).toBeGreaterThanOrEqual(6);
        expect(seenSideFracs.size, `@${size}px sideBandFrac distinct values >= 6`).toBeGreaterThanOrEqual(6);
      }

      // Fractional grid coordinates normalize via Math.floor to the exact same superblock band positions
      const intRec = createPrecisionRecorder();
      const fracRec = createPrecisionRecorder();
      drawThemedFloorSurface(intRec.ctx, theme2, -3, -2, 0, 0, 48, 'none');
      drawThemedFloorSurface(fracRec.ctx, theme2, -2.3, -1.2, 0, 0, 48, 'none');
      const intB = extractMortarBandCoords(intRec.segs, mortarStyle, 48, 1, 0);
      const fracB = extractMortarBandCoords(fracRec.segs, mortarStyle, 48, 1, 0);
      expect(fracB.horizBandY).toBe(intB.horizBandY);
      expect(fracB.sideBandInnerX).toBe(intB.sideBandInnerX);

      // Zero .xx5 centipixel ties & zero scroll-shift drift across 48..64px for superblock band coordinates
      const isHalfCentipixel = (val: number): boolean => Math.abs((((Math.abs(val) * 100) % 1) + 1) % 1 - 0.5) < 1e-4;
      for (let sz = 48; sz <= 64; sz += 1) {
        for (let by = -2; by < 2; by += 1) {
          for (let bx = -2; bx < 2; bx += 1) {
            for (const [qx, qy] of [
              [0, 0],
              [1, 0],
              [0, 1],
              [1, 1],
            ] as const) {
              const rec = createPrecisionRecorder();
              const shifted = createPrecisionRecorder();
              drawThemedFloorSurface(rec.ctx, theme2, bx * 2 + qx, by * 2 + qy, 0, 0, sz, 'none');
              drawThemedFloorSurface(shifted.ctx, theme2, bx * 2 + qx, by * 2 + qy, 137, 513, sz, 'none');
              const b = extractMortarBandCoords(rec.segs, mortarStyle, sz, qx, qy);
              expect(isHalfCentipixel(b.horizBandY), `sz=${sz} (${bx},${by}) q=(${qx},${qy}) horizBandY=${b.horizBandY}`).toBe(false);
              expect(isHalfCentipixel(b.sideBandInnerX), `sz=${sz} (${bx},${by}) q=(${qx},${qy}) sideBandInnerX=${b.sideBandInnerX}`).toBe(false);
              expect(Math.round((b.horizBandY + 513) * 100)).toBe(Math.round(b.horizBandY * 100) + 51300);
              expect(Math.round((b.sideBandInnerX + 137) * 100)).toBe(Math.round(b.sideBandInnerX * 100) + 13700);
            }
          }
        }
      }

      expect(mapSetSpy, '0 Tier-2 Map.set churn across 2F superblock draws').toHaveBeenCalledTimes(0);
      expect(mapDelSpy, '0 Tier-2 Map.delete churn across 2F superblock draws').toHaveBeenCalledTimes(0);
    } finally {
      mapSetSpy.mockRestore();
      mapDelSpy.mockRestore();
    }
  });

  it('2. removes the disconnected floating vertical midline stub on 2F qy === 1 tiles so every mortar segment touching the shared horizontal midline aligns with its qy === 0 tile directly above', () => {
    const theme2 = FLOOR_THEMES[2];
    const mortarStyle = withAlpha(theme2.palette.crackInk, 0.76);

    for (const size of [16, 48, 64] as const) {
      let checkedPairs = 0;

      for (let by = -3; by < 3; by += 1) {
        for (let gx = -6; gx < 6; gx += 1) {
          const topGy = by * 2;
          const botGy = by * 2 + 1;
          const qx = ((gx % 2) + 2) % 2;

          const topRec = createPrecisionRecorder();
          const botRec = createPrecisionRecorder();
          drawThemedFloorSurface(topRec.ctx, theme2, gx, topGy, 0, 0, size, 'none');
          drawThemedFloorSurface(botRec.ctx, theme2, gx, botGy, 0, 0, size, 'none');

          expect(topRec.getSaveDepth()).toBe(0);
          expect(botRec.getSaveDepth()).toBe(0);

          const topVertTouchBot = topRec.segs.filter(
            (s) =>
              s.style === mortarStyle &&
              Math.abs(s.x0 - s.x1) < 1e-6 &&
              Math.abs(Math.max(s.y0, s.y1) - size) < 1e-6,
          );
          const botVertTouchTop = botRec.segs.filter(
            (s) =>
              s.style === mortarStyle &&
              Math.abs(s.x0 - s.x1) < 1e-6 &&
              Math.min(s.y0, s.y1) <= 1e-6,
          );

          // No short floating stub (e.g. 0..0.07*size) hanging into the open sanctuary court on qy === 1
          const floatingStubs = botVertTouchTop.filter((s) => Math.max(s.y0, s.y1) < size * 0.5);
          expect(
            floatingStubs,
            `@${size}px (${gx},${botGy}) must emit 0 disconnected floating midline stubs`,
          ).toHaveLength(0);

          // Exact 1-to-1 X-coordinate parity across the shared horizontal midline y_top=size <-> y_bot=0
          const expectedCount = qx === 0 ? 2 : 1; // outer west mortar (qx=0) + inner sideBand mortar
          expect(botVertTouchTop, `@${size}px (${gx},${botGy}) midline-touching vertical mortar count`).toHaveLength(expectedCount);
          expect(topVertTouchBot, `@${size}px (${gx},${topGy}) midline-touching vertical mortar count`).toHaveLength(expectedCount);

          const topXs = topVertTouchBot.map((s) => s.x0).sort((a, b) => a - b);
          const botXs = botVertTouchTop.map((s) => s.x0).sort((a, b) => a - b);
          for (let i = 0; i < expectedCount; i += 1) {
            const tx = topXs[i];
            const bxCoord = botXs[i];
            expect(tx).toBeDefined();
            expect(bxCoord).toBeDefined();
            if (tx !== undefined && bxCoord !== undefined) {
              expect(
                Math.abs(tx - bxCoord),
                `@${size}px (${gx},${topGy}<->${botGy}) midline vertical seam mismatch`,
              ).toBeLessThan(1e-9);
            }
          }

          checkedPairs += 1;
        }
      }

      expect(checkedPairs).toBe(72);
    }
  });

  it('3. clamps drawThemedWallCapRelief v0 (all 5 floors) & 3F/4F v1 grooveW and offset under extreme scales so painted bounds stay strictly inside [x,x+size]x[y,y+capH] while preserving normal 12..64px geometry verbatim and zero Tier-2 cache churn', () => {
    const allFloors: readonly FloorNumber[] = [1, 2, 3, 4, 5];

    // 3a. Exact audit repro + extreme scale stress matrix across ALL 5 floors x variants {0,1} x origins x arc/arc-free
    const extremeCases: readonly {
      readonly label: string;
      readonly size: number;
      readonly capH: number;
      readonly scale: number;
    }[] = [
      { label: 'audit-repro(16x16,s=4)', size: 16, capH: 16, scale: 4 },
      { label: 'huge-scale(16x16,s=100)', size: 16, capH: 16, scale: 100 },
      { label: '48x32,s=10', size: 48, capH: 32, scale: 10 },
      { label: 'near-min(9x8,s=2)', size: 9, capH: 8, scale: 2 },
      { label: 'wide(40x8,s=6)', size: 40, capH: 8, scale: 6 },
      { label: 'tall(9x40,s=6)', size: 9, capH: 40, scale: 6 },
      { label: 'micro(12x12,s=50)', size: 12, capH: 12, scale: 50 },
    ];
    const origins: readonly (readonly [number, number])[] = [
      [0, 0],
      [-48, -32],
      [137, 513],
    ];

    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDelSpy = vi.spyOn(Map.prototype, 'delete');
    try {
      for (const floor of allFloors) {
        const theme = FLOOR_THEMES[floor];
        for (const variant of [0, 1] as const) {
          for (const tc of extremeCases) {
            for (const [ox, oy] of origins) {
              for (const omitArc of [false, true] as const) {
                const rec = createPrecisionRecorder({ omitArc });
                rec.ctx.lineCap = 'round';
                rec.ctx.lineJoin = 'bevel';

                drawThemedWallCapRelief(rec.ctx, theme, ox, oy, tc.size, tc.capH, tc.scale, variant);

                expect(rec.getSaveDepth()).toBe(0);
                expect(rec.ctx.lineCap).toBe('round');
                expect(rec.ctx.lineJoin).toBe('bevel');

                const bounds = measurePaintedStrokeBounds(rec);
                const tag = `${floor}F(${theme.motif}) v${variant} ${tc.label} @(${ox},${oy}) arc=${!omitArc}`;
                expect(bounds.minX, `${tag} minX=${bounds.minX.toFixed(4)} >= ${ox}`).toBeGreaterThanOrEqual(ox - 1e-6);
                expect(bounds.maxX, `${tag} maxX=${bounds.maxX.toFixed(4)} <= ${ox + tc.size}`).toBeLessThanOrEqual(ox + tc.size + 1e-6);
                expect(bounds.minY, `${tag} minY=${bounds.minY.toFixed(4)} >= ${oy}`).toBeGreaterThanOrEqual(oy - 1e-6);
                expect(bounds.maxY, `${tag} maxY=${bounds.maxY.toFixed(4)} <= ${oy + tc.capH}`).toBeLessThanOrEqual(oy + tc.capH + 1e-6);
              }
            }
          }
        }
      }

      // 3b. Standard 12..64px scale = size/48 preserves grooveW and offset 100% verbatim across all 5 floors v0
      for (const floor of allFloors) {
        const theme = FLOOR_THEMES[floor];
        const shadowStyle = withAlpha(theme.palette.wallShadowInk, 0.72);
        const highlightStyle = withAlpha(theme.palette.wallTrimStrong, 0.3);
        for (const size of [12, 16, 24, 32, 48, 64] as const) {
          const capH = size * 0.68;
          const scale = size / 48;
          const expectedGrooveW = Math.max(0.9, 1.05 * scale);
          const expectedOffset = 0.8 * scale;

          const rec = createPrecisionRecorder();
          drawThemedWallCapRelief(rec.ctx, theme, 0, 0, size, capH, scale, 0);

          const shadowSegs = rec.segs.filter((s) => s.style === shadowStyle);
          const highlightSegs = rec.segs.filter((s) => s.style === highlightStyle);
          const shadowArcs = rec.arcs.filter((a) => a.style === shadowStyle);
          const highlightArcs = rec.arcs.filter((a) => a.style === highlightStyle);

          const sampleShadowLW = shadowSegs[0]?.lineWidth ?? shadowArcs[0]?.lineWidth;
          const sampleHighlightLW = highlightSegs[0]?.lineWidth ?? highlightArcs[0]?.lineWidth;
          expect(sampleShadowLW, `${floor}F v0 @${size}px grooveW preserved`).toBeCloseTo(expectedGrooveW, 9);
          expect(sampleHighlightLW, `${floor}F v0 @${size}px highlight grooveW preserved`).toBeCloseTo(expectedGrooveW, 9);

          if (shadowSegs[0] !== undefined && highlightSegs[0] !== undefined) {
            expect(highlightSegs[0].x0 - shadowSegs[0].x0, `${floor}F v0 @${size}px offsetX preserved`).toBeCloseTo(expectedOffset, 9);
            expect(highlightSegs[0].y0 - shadowSegs[0].y0, `${floor}F v0 @${size}px offsetY preserved`).toBeCloseTo(expectedOffset, 9);
          }
        }
      }

      expect(mapSetSpy, '0 Tier-2 Map.set churn across all wall-cap reliefs').toHaveBeenCalledTimes(0);
      expect(mapDelSpy, '0 Tier-2 Map.delete churn across all wall-cap reliefs').toHaveBeenCalledTimes(0);
    } finally {
      mapSetSpy.mockRestore();
      mapDelSpy.mockRestore();
    }
  });
});
