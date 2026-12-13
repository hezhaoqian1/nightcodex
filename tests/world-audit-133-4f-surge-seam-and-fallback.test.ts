import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import { withAlpha } from '../src/render/palette';
import {
  disposeTileCaches,
  drawCorrodeTideOverlay,
  traceCorrodeTideCornerFallbackWedges,
  traceCorrodeTideSurgeRim,
  type DungeonRenderCell,
} from '../src/render/tiles';

const DOORWAY_EAST = 1;
const DOORWAY_WEST = 2;
const DOORWAY_NORTH = 4;
const DOORWAY_SOUTH = 8;

const SEAM_TILE_SIZES = [16, 17, 18, 19, 20, 48] as const;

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
  getSaveDepth(): number;
}

function createRecordingCtx(options?: { readonly omitLineOps?: boolean }): RecordingHandle {
  const omitLineOps = options?.omitLineOps === true;
  const paints: RecordedPaint[] = [];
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
  let currentX = 0;
  let currentY = 0;
  let subStartX = 0;
  let subStartY = 0;
  let rects: RectTuple[] = [];
  let segments: Segment[] = [];

  const stub: Record<string, unknown> = {
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(value: string) {
      fillStyle = String(value);
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(value: string) {
      strokeStyle = String(value);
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
    rect(x: number, y: number, w: number, h: number): void {
      rects.push([x, y, w, h]);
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
    setLineDash(): void {},
  };

  if (!omitLineOps) {
    stub['moveTo'] = (x: number, y: number): void => {
      currentX = x;
      currentY = y;
      subStartX = x;
      subStartY = y;
    };
    stub['lineTo'] = (x: number, y: number): void => {
      segments.push([currentX, currentY, x, y]);
      currentX = x;
      currentY = y;
    };
  }

  return {
    ctx: stub as unknown as CanvasRenderingContext2D,
    paints,
    getSaveDepth: () => stateStack.length,
  };
}

function collectStrokedSegments(paint: RecordedPaint): Segment[] {
  const out: Segment[] = [...paint.segments];
  for (const [rx, ry, rw, rh] of paint.rects) {
    out.push(
      [rx, ry, rx + rw, ry],
      [rx + rw, ry, rx + rw, ry + rh],
      [rx, ry + rh, rx + rw, ry + rh],
      [rx, ry, rx, ry + rh],
    );
  }
  return out;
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

function bossOuterCrestRadius(tileSize: number): number {
  const scale = tileSize / 48;
  const bossOuterR = Math.min(tileSize * 0.46, tileSize * 0.34 * 1.2);
  const bossArcHalfLw = Math.max(1, 1.2 * scale) * 0.5;
  return bossOuterR + bossArcHalfLw;
}

interface EndpointNode {
  readonly x: number;
  readonly y: number;
  readonly segIdx: number;
  readonly isHoriz: boolean;
  readonly inwardDx: number;
  readonly inwardDy: number;
}

function analyzeShorelineClosure(
  segments: readonly Segment[],
  halfLw: number,
): {
  readonly danglingCount: number;
  readonly duplicateCount: number;
  readonly maxNearestGap: number;
} {
  const eps = 1e-4;
  const canonicalKeys = new Set<string>();
  let duplicateCount = 0;

  const nodes: EndpointNode[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg === undefined) continue;
    const [x0, y0, x1, y1] = seg;
    const isHoriz = Math.abs(y0 - y1) <= eps;
    const ax = isHoriz ? Math.min(x0, x1) : x0;
    const ay = isHoriz ? y0 : Math.min(y0, y1);
    const bx = isHoriz ? Math.max(x0, x1) : x1;
    const by = isHoriz ? y1 : Math.max(y0, y1);
    const key = `${ax.toFixed(4)},${ay.toFixed(4)}->${bx.toFixed(4)},${by.toFixed(4)}`;
    if (canonicalKeys.has(key)) {
      duplicateCount += 1;
    } else {
      canonicalKeys.add(key);
    }
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (len <= eps) continue;
    nodes.push(
      { x: ax, y: ay, segIdx: i, isHoriz, inwardDx: dx / len, inwardDy: dy / len },
      { x: bx, y: by, segIdx: i, isHoriz, inwardDx: -dx / len, inwardDy: -dy / len },
    );
  }

  const twoHw = 2 * halfLw;
  let danglingCount = 0;
  let maxNearestGap = 0;

  for (let i = 0; i < nodes.length; i += 1) {
    const a = nodes[i];
    if (a === undefined) continue;
    let matched = false;
    let nearestGap = Number.POSITIVE_INFINITY;
    for (let j = 0; j < nodes.length; j += 1) {
      if (i === j) continue;
      const b = nodes[j];
      if (b === undefined || b.segIdx === a.segIdx) continue;
      const dx = Math.abs(a.x - b.x);
      const dy = Math.abs(a.y - b.y);
      const exactDist = Math.hypot(dx, dy);
      const seamDist = Math.min(
        exactDist,
        Math.hypot(Math.abs(dx - twoHw), dy),
        Math.hypot(dx, Math.abs(dy - twoHw)),
      );
      if (seamDist < nearestGap) {
        nearestGap = seamDist;
      }
      if (exactDist <= eps) {
        matched = true;
        break;
      }
      if (a.isHoriz && b.isHoriz && dy <= eps && Math.abs(dx - twoHw) <= eps) {
        const abx = b.x - a.x;
        if (Math.sign(abx) === -Math.sign(a.inwardDx) && Math.sign(abx) === Math.sign(b.inwardDx)) {
          matched = true;
          break;
        }
      }
      if (!a.isHoriz && !b.isHoriz && dx <= eps && Math.abs(dy - twoHw) <= eps) {
        const aby = b.y - a.y;
        if (Math.sign(aby) === -Math.sign(a.inwardDy) && Math.sign(aby) === Math.sign(b.inwardDy)) {
          matched = true;
          break;
        }
      }
    }
    if (nearestGap > maxNearestGap) {
      maxNearestGap = nearestGap;
    }
    if (!matched) {
      danglingCount += 1;
    }
  }

  return { danglingCount, duplicateCount, maxNearestGap };
}

afterEach(() => {
  disposeTileCaches();
});

describe('[WORLD-AUD-13.3] 4F surge small-tile seam alignment (16..19px) & multi-doorway marked fallback wedges', () => {
  const theme4 = FLOOR_THEMES[4];
  const p4 = theme4.palette;
  const surgeRimStyle = withAlpha(p4.accentBright, 0.82);

  it('Scenario A: aligns 4F straight corridor C1(edgeMask=0) <-> doorway C2(edgeMask=EAST/SOUTH) outer shorelines with 0.000px seam step across tileSize 16..48', () => {
    // Horizontal corridor C1(1,2) -> doorway mouth C2(2,2)[EAST sill] -> flooded 2x3 room (3..4, 1..3)
    const hWidth = 6;
    const hHeight = 5;
    const hCells: DungeonRenderCell[] = [];
    const hMask = new Array<boolean>(hWidth * hHeight).fill(false);
    for (let y = 0; y < hHeight; y += 1) {
      for (let x = 0; x < hWidth; x += 1) {
        const isCorr = y === 2 && (x === 1 || x === 2);
        const isRoom = y >= 1 && y <= 3 && (x === 3 || x === 4);
        const walkable = isCorr || isRoom;
        hCells.push({
          x,
          y,
          walkable,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
          isCorridor: isCorr,
        });
        if (walkable) {
          hMask[y * hWidth + x] = true;
        }
      }
    }

    // Vertical corridor C1(2,1) -> doorway mouth C2(2,2)[SOUTH sill] -> flooded 3x2 room (1..3, 3..4)
    const vWidth = 5;
    const vHeight = 6;
    const vCells: DungeonRenderCell[] = [];
    const vMask = new Array<boolean>(vWidth * vHeight).fill(false);
    for (let y = 0; y < vHeight; y += 1) {
      for (let x = 0; x < vWidth; x += 1) {
        const isCorr = x === 2 && (y === 1 || y === 2);
        const isRoom = x >= 1 && x <= 3 && (y === 3 || y === 4);
        const walkable = isCorr || isRoom;
        vCells.push({
          x,
          y,
          walkable,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
          isCorridor: isCorr,
        });
        if (walkable) {
          vMask[y * vWidth + x] = true;
        }
      }
    }

    for (const tileSize of SEAM_TILE_SIZES) {
      const scale = tileSize / 48;
      const surgeLw = Math.max(1.5, 1.85 * scale);
      const hw = surgeLw * 0.5;
      const rimInset = tileSize * 0.06;
      const sillBand = tileSize * 0.13;

      for (const [originX, originY] of [
        [0, 0],
        [-96, -144],
      ] as const) {
        // 1. Horizontal C1(1,2) -> C2(2,2)[EAST]
        const hRec = createRecordingCtx();
        drawCorrodeTideOverlay(
          hRec.ctx,
          { phase: 'surge', floodedMask: hMask },
          hWidth,
          hHeight,
          hCells,
          originX,
          originY,
          tileSize,
          theme4,
          0.3,
          hCells,
          null,
        );
        expect(hRec.getSaveDepth()).toBe(0);
        const hRim = hRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
        expect(hRim, `H corridor->doorway ts=${tileSize} emits surge rim`).toBeDefined();
        if (hRim === undefined) return;
        const hSegs = collectStrokedSegments(hRim);
        const hClosure = analyzeShorelineClosure(hSegs, hw);
        expect(hClosure.duplicateCount, `H ts=${tileSize} 0 duplicate segments`).toBe(0);
        expect(
          hClosure.danglingCount,
          `H ts=${tileSize} origin=(${originX},${originY}) must have 0 dangling endpoints (maxGap=${hClosure.maxNearestGap.toFixed(5)})`,
        ).toBe(0);
        expect(
          hClosure.maxNearestGap,
          `H ts=${tileSize} origin=(${originX},${originY}) seam gap must be < 1e-4`,
        ).toBeLessThan(1e-4);

        // Verify exact N/S shared shoreline alignment across C1(1,2) and C2(2,2) at y = originY + 2*ts + rimInset & 3*ts - rimInset
        const seamX = originX + 2 * tileSize;
        const expectedNorthY = originY + 2 * tileSize + rimInset;
        const expectedSouthY = originY + 3 * tileSize - rimInset;
        const c1North = hSegs.find(
          (s) =>
            Math.abs(s[1] - s[3]) < 1e-4 &&
            Math.abs(s[1] - expectedNorthY) < 1e-4 &&
            Math.abs(Math.max(s[0], s[2]) + hw - seamX) < 1e-4,
        );
        const c2North = hSegs.find(
          (s) =>
            Math.abs(s[1] - s[3]) < 1e-4 &&
            Math.abs(s[1] - expectedNorthY) < 1e-4 &&
            Math.abs(Math.min(s[0], s[2]) - hw - seamX) < 1e-4,
        );
        const c1South = hSegs.find(
          (s) =>
            Math.abs(s[1] - s[3]) < 1e-4 &&
            Math.abs(s[1] - expectedSouthY) < 1e-4 &&
            Math.abs(Math.max(s[0], s[2]) + hw - seamX) < 1e-4,
        );
        const c2South = hSegs.find(
          (s) =>
            Math.abs(s[1] - s[3]) < 1e-4 &&
            Math.abs(s[1] - expectedSouthY) < 1e-4 &&
            Math.abs(Math.min(s[0], s[2]) - hw - seamX) < 1e-4,
        );
        expect(c1North, `H ts=${tileSize} C1 north rim aligned at rimInset`).toBeDefined();
        expect(c2North, `H ts=${tileSize} C2 north rim aligned at rimInset`).toBeDefined();
        expect(c1South, `H ts=${tileSize} C1 south rim aligned at rimInset`).toBeDefined();
        expect(c2South, `H ts=${tileSize} C2 south rim aligned at rimInset`).toBeDefined();
        if (c1North && c2North && c1South && c2South) {
          expect(Math.abs(c1North[1] - c2North[1])).toBeLessThan(1e-4);
          expect(Math.abs(c1South[1] - c2South[1])).toBeLessThan(1e-4);
        }

        // Doorway East sill on C2(2,2) stays strictly clear
        const eastSillX0 = originX + 3 * tileSize - sillBand;
        const eastSillX1 = originX + 3 * tileSize;
        const eastSillY0 = originY + 2 * tileSize + tileSize * 0.08;
        const eastSillY1 = originY + 2 * tileSize + tileSize * 0.92;
        for (const seg of hSegs) {
          expect(paintedSegmentOverlapBox(seg, hw, eastSillX0, eastSillY0, eastSillX1, eastSillY1)).toBe(false);
        }

        // 2. Vertical C1(2,1) -> C2(2,2)[SOUTH]
        const vRec = createRecordingCtx();
        drawCorrodeTideOverlay(
          vRec.ctx,
          { phase: 'surge', floodedMask: vMask },
          vWidth,
          vHeight,
          vCells,
          originX,
          originY,
          tileSize,
          theme4,
          0.3,
          vCells,
          null,
        );
        expect(vRec.getSaveDepth()).toBe(0);
        const vRim = vRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
        expect(vRim, `V corridor->doorway ts=${tileSize} emits surge rim`).toBeDefined();
        if (vRim === undefined) return;
        const vSegs = collectStrokedSegments(vRim);
        const vClosure = analyzeShorelineClosure(vSegs, hw);
        expect(vClosure.duplicateCount, `V ts=${tileSize} 0 duplicate segments`).toBe(0);
        expect(
          vClosure.danglingCount,
          `V ts=${tileSize} origin=(${originX},${originY}) must have 0 dangling endpoints (maxGap=${vClosure.maxNearestGap.toFixed(5)})`,
        ).toBe(0);
        expect(
          vClosure.maxNearestGap,
          `V ts=${tileSize} origin=(${originX},${originY}) seam gap must be < 1e-4`,
        ).toBeLessThan(1e-4);
      }
    }
  });

  it('Scenario B: aligns 4F room wall-adjacent ordinary tile R1(marker=none) with adjacent marked tile R2 (boss + non-boss room markers) with 0.000px shoreline step across tileSize 16..48 while preserving crest/seal avoidance', () => {
    // 4x4 grid with 2x2 flooded room at (1..2, 1..2): R1=(1,1) none, R2=(2,1) marker, R3=(1,2) none, R4=(2,2) none
    const width = 4;
    const height = 4;
    const markersToVerify = [
      'boss',
      'relic',
      'sanctuary',
      'vault',
      'exit',
      'altar',
      'elite',
      'secret',
    ] as const;

    for (const marker of markersToVerify) {
      const cells: DungeonRenderCell[] = [];
      const mask = new Array<boolean>(width * height).fill(false);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const inRoom = x >= 1 && x <= 2 && y >= 1 && y <= 2;
          cells.push({
            x,
            y,
            walkable: inRoom,
            fog: 'visible',
            marker: x === 2 && y === 1 ? marker : 'none',
            hasLantern: false,
            isCorridor: false,
          });
          if (inRoom) {
            mask[y * width + x] = true;
          }
        }
      }

      for (const tileSize of SEAM_TILE_SIZES) {
        const scale = tileSize / 48;
        const surgeLw = Math.max(1.5, 1.85 * scale);
        const hw = surgeLw * 0.5;
        const rimInset = tileSize * 0.06;
        const minClear = marker === 'boss' ? bossOuterCrestRadius(tileSize) : tileSize * 0.4;

        for (const [originX, originY] of [
          [0, 0],
          [-96, -144],
        ] as const) {
          const rec = createRecordingCtx();
          drawCorrodeTideOverlay(
            rec.ctx,
            { phase: 'surge', floodedMask: mask },
            width,
            height,
            cells,
            originX,
            originY,
            tileSize,
            theme4,
            0.35,
            cells,
            null,
          );
          expect(rec.getSaveDepth()).toBe(0);
          const rim = rec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
          expect(rim, `Room R1+R2(${marker}) ts=${tileSize} emits surge rim`).toBeDefined();
          if (rim === undefined) return;
          const segs = collectStrokedSegments(rim);

          const seamX = originX + 2 * tileSize;
          const seamY = originY + 2 * tileSize;
          const r1NorthSeg = segs.find(
            (s) =>
              Math.abs(s[1] - s[3]) < 1e-4 &&
              s[1] < originY + 1.5 * tileSize &&
              Math.abs(Math.max(s[0], s[2]) + hw - seamX) < 1e-4,
          );
          const r2NorthLeftSeg = segs.find(
            (s) =>
              Math.abs(s[1] - s[3]) < 1e-4 &&
              s[1] < originY + 1.5 * tileSize &&
              Math.abs(Math.min(s[0], s[2]) - hw - seamX) < 1e-4,
          );
          expect(r1NorthSeg, `R1 north outer rim (${marker}) at ts=${tileSize}`).toBeDefined();
          expect(r2NorthLeftSeg, `R2(${marker}) north-left outer rim at ts=${tileSize}`).toBeDefined();
          if (r1NorthSeg && r2NorthLeftSeg) {
            expect(
              Math.abs(r1NorthSeg[1] - r2NorthLeftSeg[1]),
              `R1<->R2(${marker}) North shoreline step at ts=${tileSize} must be 0.000px`,
            ).toBeLessThan(1e-4);
            expect(Math.abs(r1NorthSeg[1] - (originY + tileSize + rimInset))).toBeLessThan(1e-4);
          }

          // Also check East seam between R2(2,1)[marker] and R4(2,2)[none]
          const r2EastBotSeg = segs.find(
            (s) =>
              Math.abs(s[0] - s[2]) < 1e-4 &&
              s[0] > originX + 2.5 * tileSize &&
              Math.abs(Math.max(s[1], s[3]) + hw - seamY) < 1e-4,
          );
          const r4EastSeg = segs.find(
            (s) =>
              Math.abs(s[0] - s[2]) < 1e-4 &&
              s[0] > originX + 2.5 * tileSize &&
              Math.abs(Math.min(s[1], s[3]) - hw - seamY) < 1e-4,
          );
          expect(r2EastBotSeg, `R2(${marker}) east-bottom outer rim at ts=${tileSize}`).toBeDefined();
          expect(r4EastSeg, `R4(none) east outer rim (${marker}) at ts=${tileSize}`).toBeDefined();
          if (r2EastBotSeg && r4EastSeg) {
            expect(
              Math.abs(r2EastBotSeg[0] - r4EastSeg[0]),
              `R2(${marker})<->R4(none) East shoreline step at ts=${tileSize} must be 0.000px`,
            ).toBeLessThan(1e-4);
            expect(Math.abs(r4EastSeg[0] - (originX + 3 * tileSize - rimInset))).toBeLessThan(1e-4);
          }

          // R2(2,1) marked tile MUST still clear Boss outer crest / 0.40*ts room seal across all emitted shoreline segments
          const markerTx = originX + 2 * tileSize;
          const markerTy = originY + tileSize;
          const markerCx = markerTx + tileSize * 0.5;
          const markerCy = markerTy + tileSize * 0.5;
          const r2Segs = segs.filter((seg) => {
            const midX = (seg[0] + seg[2]) * 0.5;
            const midY = (seg[1] + seg[3]) * 0.5;
            return (
              midX >= markerTx - 1e-4 &&
              midX <= markerTx + tileSize + 1e-4 &&
              midY >= markerTy - 1e-4 &&
              midY <= markerTy + tileSize + 1e-4
            );
          });
          expect(r2Segs.length, `R2(${marker}) at ts=${tileSize} emits outer shoreline segments`).toBeGreaterThanOrEqual(2);
          for (const seg of r2Segs) {
            expect(
              minPaintedRectDistFromCenter(seg, hw, markerCx, markerCy),
              `R2(${marker}) ts=${tileSize} seg=[${seg.join(',')}] must clear ${marker} bounds (${minClear.toFixed(3)})`,
            ).toBeGreaterThan(minClear);
          }
        }
      }
    }
  });

  it('Scenario C: relaxes surge corner fallback wedge gate from edgeMask === 15 to edgeMask !== 0 so marked multi-doorway tiles (e.g. edgeMask=7, connectedMask=8 @ ts=20 under wider clearance or !hasLineOps) emit 4 fallback wedges when traced === false', () => {
    const tileSize = 20;
    const scale = tileSize / 48;
    const surgeLw = Math.max(1.5, 1.85 * scale);
    const hw = surgeLw * 0.5;
    const rimInset = tileSize * 0.06;
    const rimSillInset = tileSize * 0.14 + hw;
    const sillBand = tileSize * 0.13;
    const tx = 40;
    const ty = 80;
    const cx = tx + tileSize * 0.5;
    const cy = ty + tileSize * 0.5;
    const bossMinClear = bossOuterCrestRadius(tileSize);

    // 1. Marked 3-doorway + 1-connected tile (edgeMask=7 [E|W|N], connectedMask=8 [S] @ ts=20):
    //    effectiveConnected = 8 & ~7 = 8 !== 0x0f and edgeMask = 7 !== 0.
    //    - On standard line-capable ctx with 'relic' clearance (0.41*ts), North sill clips to 0, South is suppressed
    //      by connectedMask=8, and West/East emit bottom stubs strictly outside 0.40*ts and all 3 doorway sills.
    const line3Door = createRecordingCtx();
    line3Door.ctx.beginPath();
    const tracedLine3Door = traceCorrodeTideSurgeRim(
      line3Door.ctx,
      tx,
      ty,
      tileSize,
      rimInset,
      rimSillInset,
      hw,
      DOORWAY_EAST | DOORWAY_WEST | DOORWAY_NORTH,
      undefined,
      DOORWAY_SOUTH,
      0,
    );
    line3Door.ctx.stroke();
    expect(tracedLine3Door).toBe(true);
    const segs3Door = line3Door.paints[0]?.segments ?? [];
    expect(segs3Door.length).toBeGreaterThan(0);
    for (const seg of segs3Door) {
      expect(minPaintedRectDistFromCenter(seg, hw, cx, cy)).toBeGreaterThan(tileSize * 0.4);
      // Must clear West, East, and North doorway sill bands
      expect(paintedSegmentOverlapBox(seg, hw, tx, ty + tileSize * 0.08, tx + sillBand, ty + tileSize * 0.92)).toBe(
        false,
      );
      expect(
        paintedSegmentOverlapBox(
          seg,
          hw,
          tx + tileSize - sillBand,
          ty + tileSize * 0.08,
          tx + tileSize,
          ty + tileSize * 0.92,
        ),
      ).toBe(false);
      expect(paintedSegmentOverlapBox(seg, hw, tx + tileSize * 0.08, ty, tx + tileSize * 0.92, ty + sillBand)).toBe(
        false,
      );
    }

    //    - Whenever a marked multi-doorway tile clips all remaining sides to traced === false (e.g. wider clearance
    //      radius on edgeMask=7 + connectedMask=8, !hasLineOps, or 4-way edgeMask=15 at ts=20), corner fallback wedges
    //      trace 4 crisp filled anchors strictly inside [0, 0.075*ts]^2 outside all doorway sills & boss crest.
    const clipped3Door = createRecordingCtx();
    clipped3Door.ctx.beginPath();
    expect(
      traceCorrodeTideSurgeRim(
        clipped3Door.ctx,
        tx,
        ty,
        tileSize,
        rimInset,
        rimSillInset,
        hw,
        DOORWAY_EAST | DOORWAY_WEST | DOORWAY_NORTH,
        tileSize * 0.52,
        DOORWAY_SOUTH,
        0,
      ),
    ).toBe(false);
    clipped3Door.ctx.stroke();
    expect(clipped3Door.paints[0]?.segments ?? []).toHaveLength(0);

    const rectOnly3Door = createRecordingCtx({ omitLineOps: true });
    rectOnly3Door.ctx.beginPath();
    expect(
      traceCorrodeTideSurgeRim(
        rectOnly3Door.ctx,
        tx,
        ty,
        tileSize,
        rimInset,
        rimSillInset,
        hw,
        DOORWAY_EAST | DOORWAY_WEST | DOORWAY_NORTH,
        undefined,
        DOORWAY_SOUTH,
        0,
      ),
    ).toBe(false);

    const clipped4Way = createRecordingCtx();
    clipped4Way.ctx.beginPath();
    expect(
      traceCorrodeTideSurgeRim(
        clipped4Way.ctx,
        tx,
        ty,
        tileSize,
        rimInset,
        rimSillInset,
        hw,
        DOORWAY_EAST | DOORWAY_WEST | DOORWAY_NORTH | DOORWAY_SOUTH,
        undefined,
        0,
        0,
      ),
    ).toBe(false);

    const fbRec = createRecordingCtx();
    fbRec.ctx.beginPath();
    expect(traceCorrodeTideCornerFallbackWedges(fbRec.ctx, tx, ty, tileSize)).toBe(true);
    fbRec.ctx.fill();
    const expectedW = tileSize * 0.075;
    const fbRects = fbRec.paints[0]?.rects ?? [];
    expect(fbRects).toEqual([
      [tx, ty, expectedW, expectedW],
      [tx + tileSize - expectedW, ty, expectedW, expectedW],
      [tx, ty + tileSize - expectedW, expectedW, expectedW],
      [tx + tileSize - expectedW, ty + tileSize - expectedW, expectedW, expectedW],
    ]);
    for (const [rx, ry, rw, rh] of fbRects) {
      const clampedX = Math.max(rx, Math.min(cx, rx + rw));
      const clampedY = Math.max(ry, Math.min(cy, ry + rh));
      expect(Math.hypot(cx - clampedX, cy - clampedY)).toBeGreaterThan(bossMinClear);
    }

    // 2. Verify drawCorrodeTideOverlayInternal 'surge' fallback gate relaxes edgeMask === 15 -> edgeMask !== 0
    //    while preserving !traced, (effectiveConnected !== 0x0f || concaveMask !== 0), and hasKnownRoomMarkerStyle(effectiveMarker)
    const tilesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8');
    const surgeGateStart = tilesSrc.indexOf('const effectiveConnected =');
    expect(surgeGateStart).toBeGreaterThan(-1);
    const surgeGateEnd = tilesSrc.indexOf('SCRATCH_CORRODE_FALLBACK_INDICES.push(i)', surgeGateStart);
    expect(surgeGateEnd).toBeGreaterThan(surgeGateStart);
    const surgeGateSnippet = tilesSrc.slice(surgeGateStart, surgeGateEnd);
    expect(surgeGateSnippet).toContain('!traced &&');
    expect(surgeGateSnippet).toContain('(effectiveConnected !== 0x0f || concaveMask !== 0) &&');
    expect(surgeGateSnippet).toContain('edgeMask !== 0 &&');
    expect(surgeGateSnippet).toContain('hasKnownRoomMarkerStyle(effectiveMarker)');
    expect(surgeGateSnippet).not.toContain('edgeMask === 15');

    // 3. Live drawCorrodeTideOverlay non-regression on real marked doorway tile (marker='relic'/'boss', edgeMask=EAST):
    //    when traced === true, emits rim stroke clearing sill & seal with 0 spurious duplicate fallback wedge fills.
    for (const marker of ['relic', 'boss'] as const) {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < 3; y += 1) {
        for (let x = 0; x < 5; x += 1) {
          const walkable = y === 1 && x >= 1 && x <= 3;
          cells.push({
            x,
            y,
            walkable,
            fog: 'visible',
            marker: x === 2 && y === 1 ? marker : 'none',
            hasLantern: false,
            isCorridor: y === 1 && (x === 1 || x === 2),
          });
        }
      }
      const floodedMask = new Array<boolean>(15).fill(false);
      floodedMask[1 * 5 + 1] = true;
      floodedMask[1 * 5 + 2] = true;
      floodedMask[1 * 5 + 3] = true;

      for (const ts of [16, 20, 48] as const) {
        const rec = createRecordingCtx();
        drawCorrodeTideOverlay(
          rec.ctx,
          { phase: 'surge', floodedMask },
          5,
          3,
          cells,
          0,
          0,
          ts,
          theme4,
          0.25,
          cells,
          null,
        );
        expect(rec.getSaveDepth()).toBe(0);
        const rimStroke = rec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
        expect(rimStroke, `marked doorway (${marker}) ts=${ts} emits rim stroke`).toBeDefined();
        expect(
          rec.paints.find((p) => p.op === 'fill' && p.style === surgeRimStyle),
          `marked doorway (${marker}) ts=${ts} with traced===true emits 0 spurious fallback fills`,
        ).toBeUndefined();
      }
    }
  });

  it('Scenario D: preserves isolated unmarked non-doorway tile (edgeMask=0, connectedMask=0 @ ts=16) smallEff > 0.40*ts compatibility contract', () => {
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < 3; y += 1) {
      for (let x = 0; x < 3; x += 1) {
        cells.push({
          x,
          y,
          walkable: true,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
          isCorridor: false,
        });
      }
    }
    const centerFloodMask = [false, false, false, false, true, false, false, false, false];

    for (const tileSize of SEAM_TILE_SIZES) {
      const tx = tileSize;
      const ty = tileSize;
      const cx = tx + tileSize * 0.5;
      const cy = ty + tileSize * 0.5;

      const rec = createRecordingCtx();
      drawCorrodeTideOverlay(
        rec.ctx,
        { phase: 'surge', floodedMask: centerFloodMask },
        3,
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
      expect(rec.getSaveDepth()).toBe(0);
      const rim = rec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
      expect(rim, `isolated unmarked tile ts=${tileSize} emits rim stroke`).toBeDefined();
      if (rim === undefined) return;
      expect(rim.rects, `isolated unmarked tile ts=${tileSize} emits 1 closed rect`).toHaveLength(1);
      expect(rim.segments).toHaveLength(0);

      const hw = rim.lineWidth * 0.5;
      const expectedInset =
        tileSize < 20
          ? Math.min(tileSize * 0.06, tileSize * 0.5 - tileSize * 0.4025 - hw)
          : tileSize * 0.06;
      const expectedSize = tileSize - expectedInset * 2;
      const rect = rim.rects[0];
      expect(rect).toBeDefined();
      if (rect !== undefined) {
        expect(rect[0]).toBeCloseTo(tx + expectedInset, 6);
        expect(rect[1]).toBeCloseTo(ty + expectedInset, 6);
        expect(rect[2]).toBeCloseTo(expectedSize, 6);
        expect(rect[3]).toBeCloseTo(expectedSize, 6);
      }

      const segs = collectStrokedSegments(rim);
      for (const seg of segs) {
        expect(
          minPaintedRectDistFromCenter(seg, hw, cx, cy),
          `isolated unmarked tile ts=${tileSize} must stay strictly > 0.40*ts`,
        ).toBeGreaterThan(tileSize * 0.4);
      }
    }
  });
});
