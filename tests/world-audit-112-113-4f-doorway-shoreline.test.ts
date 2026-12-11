import { afterEach, describe, expect, it, vi } from 'vitest';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import { withAlpha } from '../src/render/palette';
import {
  disposeTileCaches,
  drawCorrodeTideOverlay,
  traceCorrodeTideCornerTicks,
  traceCorrodeTideSurgeRim,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
} from '../src/render/tiles';

const DOORWAY_EAST = 1;
const DOORWAY_WEST = 2;
const DOORWAY_NORTH = 4;
const DOORWAY_SOUTH = 8;

const MULTI_TILE_SIZES = [16, 20, 24, 32, 48, 52, 64] as const;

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

  return {
    ctx: stub as unknown as CanvasRenderingContext2D,
    paints,
    styles,
    getSaveDepth: () => stateStack.length,
  };
}

function buildDoorway3x3(
  mask: number,
  marker: DungeonRenderCell['marker'] = 'none',
  fog: DungeonRenderCell['fog'] = 'visible',
): readonly DungeonRenderCell[] {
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

/**
 * Checks whether a set of orthogonal square-capped shoreline segments forms a strictly closed
 * topological perimeter (no dangling endpoints, no step gaps, and no duplicate segments).
 * Two segment endpoints stitch cleanly iff they either:
 *   1. share the exact corner vertex (`hypot <= eps`), OR
 *   2. butt flush across a shared tile boundary (offset by exactly `2 * halfLw` perpendicular
 *      to a tile boundary along a horizontal or vertical seam with matching tangential coordinate).
 */
function analyzeShorelineClosure(
  segments: readonly Segment[],
  halfLw: number,
): {
  readonly danglingCount: number;
  readonly duplicateCount: number;
  readonly maxNearestGap: number;
} {
  const eps = 1e-3;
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
    const key = `${ax.toFixed(3)},${ay.toFixed(3)}->${bx.toFixed(3)},${by.toFixed(3)}`;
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
      // Flush square-cap seam across a vertical tile boundary: same y, separated in x by exactly 2*halfLw
      // with opposing outward directions or perpendicular turn across the seam.
      const seamX = dy <= eps && Math.abs(dx - twoHw) <= eps;
      // Flush square-cap seam across a horizontal tile boundary: same x, separated in y by exactly 2*halfLw.
      const seamY = dx <= eps && Math.abs(dy - twoHw) <= eps;
      if (seamX || seamY) {
        matched = true;
        nearestGap = 0;
        break;
      }
    }
    if (!matched) {
      danglingCount += 1;
      if (nearestGap > maxNearestGap) {
        maxNearestGap = nearestGap;
      }
    }
  }

  return { danglingCount, duplicateCount, maxNearestGap };
}

function assertAllWithinTileBounds(
  segments: readonly Segment[],
  halfLw: number,
  tx: number,
  ty: number,
  tileSize: number,
  label: string,
): void {
  for (const seg of segments) {
    expect(Math.min(seg[0], seg[2]) - halfLw, `${label} left OOB`).toBeGreaterThanOrEqual(tx - 1e-6);
    expect(Math.max(seg[0], seg[2]) + halfLw, `${label} right OOB`).toBeLessThanOrEqual(
      tx + tileSize + 1e-6,
    );
    expect(Math.min(seg[1], seg[3]) - halfLw, `${label} top OOB`).toBeGreaterThanOrEqual(ty - 1e-6);
    expect(Math.max(seg[1], seg[3]) + halfLw, `${label} bottom OOB`).toBeLessThanOrEqual(
      ty + tileSize + 1e-6,
    );
  }
}

afterEach(() => {
  disposeTileCaches();
});

describe('[WORLD-AUD-11.2 + 11.3] 4F corrode_tide unmarked doorway continuity & surge step-bridge closure', () => {
  const theme4 = FLOOR_THEMES[4];
  const p4 = theme4.palette;
  const surgeRimStyle = withAlpha(p4.accentBright, 0.82);
  const physicalMasks = [
    DOORWAY_EAST,
    DOORWAY_WEST,
    DOORWAY_EAST | DOORWAY_WEST,
    DOORWAY_NORTH,
    DOORWAY_SOUTH,
    DOORWAY_NORTH | DOORWAY_SOUTH,
  ] as const;

  it('[WORLD-AUD-11.2] emits unbroken solid surge rims and unclamped warning/calm/explored ticks on unmarked doorway tiles across tileSizes 16..64 while preserving marked room-seal & boss clearance and default helper behavior', () => {
    const centerFlood = [false, false, false, false, true, false, false, false, false];

    for (const tileSize of MULTI_TILE_SIZES) {
      const scale = tileSize / 48;
      const sillBand = tileSize * 0.13;
      const surgeLw = Math.max(1.5, 1.85 * scale);
      const surgeHw = surgeLw * 0.5;
      const rimInset = tileSize * 0.06;
      const rimSillInset = tileSize * 0.14 + surgeHw;
      const tx = tileSize;
      const ty = tileSize;
      const cx = tx + tileSize * 0.5;
      const cy = ty + tileSize * 0.5;

      for (const mask of physicalMasks) {
        // 1. Unmarked ('none') doorway tile in surge: MUST be 4 unbroken solid edges (0 phantom 0.41*ts center cutouts!)
        const unmarkedCells = buildDoorway3x3(mask, 'none', 'visible');
        const surgeRec = createRecordingCtx();
        drawCorrodeTideOverlay(
          surgeRec.ctx,
          { phase: 'surge', floodedMask: centerFlood },
          3,
          3,
          unmarkedCells,
          0,
          0,
          tileSize,
          theme4,
          0.25,
          unmarkedCells,
          null,
        );
        expect(surgeRec.getSaveDepth()).toBe(0);
        const surgeRim = surgeRec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
        expect(surgeRim, `unmarked surge ts=${tileSize} mask=${mask} must emit rim`).toBeDefined();
        if (surgeRim === undefined) return;
        const surgeSegs = collectStrokedSegments(surgeRim);
        expect(
          surgeSegs,
          `unmarked surge ts=${tileSize} mask=${mask} must emit exactly 4 unbroken solid sides (not split stubs)`,
        ).toHaveLength(4);
        assertAllWithinTileBounds(surgeSegs, surgeHw, tx, ty, tileSize, `unmarked surge ts=${tileSize} m=${mask}`);

        const expectedX0 = tx + ((mask & DOORWAY_WEST) !== 0 ? rimSillInset : rimInset);
        const expectedX1 = tx + tileSize - ((mask & DOORWAY_EAST) !== 0 ? rimSillInset : rimInset);
        const expectedY0 = ty + ((mask & DOORWAY_NORTH) !== 0 ? rimSillInset : rimInset);
        const expectedY1 = ty + tileSize - ((mask & DOORWAY_SOUTH) !== 0 ? rimSillInset : rimInset);
        const expectedSpanX = expectedX1 - expectedX0;
        const expectedSpanY = expectedY1 - expectedY0;

        // Every doorway sill side must be 1 continuous full-span segment clearing the 0.13*ts sill band
        if ((mask & DOORWAY_EAST) !== 0) {
          const eastSegs = surgeSegs.filter(
            (s) => Math.abs(s[0] - expectedX1) < 1e-4 && Math.abs(s[2] - expectedX1) < 1e-4,
          );
          expect(eastSegs, `unmarked surge ts=${tileSize} mask=${mask} East rim unbroken`).toHaveLength(1);
          expect(Math.abs((eastSegs[0]?.[3] ?? 0) - (eastSegs[0]?.[1] ?? 0))).toBeCloseTo(expectedSpanY, 4);
        }
        if ((mask & DOORWAY_WEST) !== 0) {
          const westSegs = surgeSegs.filter(
            (s) => Math.abs(s[0] - expectedX0) < 1e-4 && Math.abs(s[2] - expectedX0) < 1e-4,
          );
          expect(westSegs, `unmarked surge ts=${tileSize} mask=${mask} West rim unbroken`).toHaveLength(1);
          expect(Math.abs((westSegs[0]?.[3] ?? 0) - (westSegs[0]?.[1] ?? 0))).toBeCloseTo(expectedSpanY, 4);
        }
        if ((mask & DOORWAY_NORTH) !== 0) {
          const northSegs = surgeSegs.filter(
            (s) => Math.abs(s[1] - expectedY0) < 1e-4 && Math.abs(s[3] - expectedY0) < 1e-4,
          );
          expect(northSegs, `unmarked surge ts=${tileSize} mask=${mask} North rim unbroken`).toHaveLength(1);
          expect(Math.abs((northSegs[0]?.[2] ?? 0) - (northSegs[0]?.[0] ?? 0))).toBeCloseTo(expectedSpanX, 4);
        }
        if ((mask & DOORWAY_SOUTH) !== 0) {
          const southSegs = surgeSegs.filter(
            (s) => Math.abs(s[1] - expectedY1) < 1e-4 && Math.abs(s[3] - expectedY1) < 1e-4,
          );
          expect(southSegs, `unmarked surge ts=${tileSize} mask=${mask} South rim unbroken`).toHaveLength(1);
          expect(Math.abs((southSegs[0]?.[2] ?? 0) - (southSegs[0]?.[0] ?? 0))).toBeCloseTo(expectedSpanX, 4);
        }

        // Strict doorway sill band clearance
        for (const seg of surgeSegs) {
          if ((mask & DOORWAY_EAST) !== 0) {
            expect(Math.max(seg[0], seg[2]) + surgeHw).toBeLessThan(tx + tileSize - sillBand);
          }
          if ((mask & DOORWAY_WEST) !== 0) {
            expect(Math.min(seg[0], seg[2]) - surgeHw).toBeGreaterThan(tx + sillBand);
          }
          if ((mask & DOORWAY_NORTH) !== 0) {
            expect(Math.min(seg[1], seg[3]) - surgeHw).toBeGreaterThan(ty + sillBand);
          }
          if ((mask & DOORWAY_SOUTH) !== 0) {
            expect(Math.max(seg[1], seg[3]) + surgeHw).toBeLessThan(ty + tileSize - sillBand);
          }
        }

        // 2. Unmarked ('none') doorway tile in warning / calm / explored: matches clearRadiusOverride = 0 (no phantom circle truncation)
        const warnLw = Math.max(1.3, 1.6 * scale);
        const warnHw = warnLw * 0.5;
        const warnSillInset = tileSize * 0.14 + warnHw;
        const warnRef = createRecordingCtx();
        warnRef.ctx.beginPath();
        traceCorrodeTideCornerTicks(
          warnRef.ctx,
          tx,
          ty,
          tileSize,
          tileSize * 0.08,
          tileSize * 0.2,
          warnSillInset,
          warnHw,
          mask,
          0,
        );
        warnRef.ctx.stroke();

        const warnRec = createRecordingCtx();
        drawCorrodeTideOverlay(
          warnRec.ctx,
          { phase: 'warning', floodedMask: centerFlood },
          3,
          3,
          unmarkedCells,
          0,
          0,
          tileSize,
          theme4,
          0.25,
          unmarkedCells,
          null,
        );
        const warnStroke = warnRec.paints.find((p) => p.op === 'stroke' && p.style === p4.accentBright);
        expect(warnStroke, `unmarked warning ts=${tileSize} mask=${mask} emits brackets`).toBeDefined();
        expect(warnStroke?.segments).toEqual(warnRef.paints[0]?.segments);

        // Specifically verify warning arm lengths along sill-facing edges are NOT truncated by a phantom 0.41*ts circle at ts=32 & 48
        if (tileSize === 32 || tileSize === 48) {
          const clampedRef = createRecordingCtx();
          clampedRef.ctx.beginPath();
          traceCorrodeTideCornerTicks(
            clampedRef.ctx,
            tx,
            ty,
            tileSize,
            tileSize * 0.08,
            tileSize * 0.2,
            warnSillInset,
            warnHw,
            mask,
          );
          clampedRef.ctx.stroke();
          const sumLen = (segs: readonly Segment[]): number =>
            segs.reduce((acc, s) => acc + Math.hypot(s[2] - s[0], s[3] - s[1]), 0);
          expect(sumLen(warnStroke?.segments ?? [])).toBeGreaterThan(
            sumLen(clampedRef.paints[0]?.segments ?? []) + 1e-3,
          );
        }

        // Calm & explored unmarked doorway tiles also match clearRadiusOverride = 0
        const calmLw = Math.max(1.1, 1.35 * scale);
        const calmHw = calmLw * 0.5;
        const calmRef = createRecordingCtx();
        calmRef.ctx.beginPath();
        traceCorrodeTideCornerTicks(
          calmRef.ctx,
          tx,
          ty,
          tileSize,
          tileSize * 0.08,
          tileSize * 0.14,
          tileSize * 0.14 + calmHw,
          calmHw,
          mask,
          0,
        );
        calmRef.ctx.stroke();
        const calmRec = createRecordingCtx();
        drawCorrodeTideOverlay(
          calmRec.ctx,
          { phase: 'calm', floodedMask: centerFlood },
          3,
          3,
          unmarkedCells,
          0,
          0,
          tileSize,
          theme4,
          0.25,
          unmarkedCells,
          null,
        );
        const calmStroke = calmRec.paints.find((p) => p.op === 'stroke' && p.style === p4.accentBright);
        expect(calmStroke?.segments).toEqual(calmRef.paints[0]?.segments);

        const expCells = buildDoorway3x3(mask, 'none', 'explored');
        const expLw = Math.max(1.0, 1.28 * scale);
        const expHw = expLw * 0.5;
        const expRef = createRecordingCtx();
        expRef.ctx.beginPath();
        traceCorrodeTideCornerTicks(
          expRef.ctx,
          tx,
          ty,
          tileSize,
          tileSize * 0.08,
          tileSize * 0.14,
          tileSize * 0.14 + expHw,
          expHw,
          mask,
          0,
        );
        expRef.ctx.stroke();
        const expRec = createRecordingCtx();
        drawCorrodeTideOverlay(
          expRec.ctx,
          { phase: 'calm', floodedMask: centerFlood },
          3,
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
        const expStroke = expRec.paints.find((p) => p.op === 'stroke');
        expect(expStroke?.segments).toEqual(expRef.paints[0]?.segments);

        // 3. Marked doorway tiles ('relic' & 'boss') MUST still preserve full room-seal clearance!
        for (const marker of ['relic', 'boss'] as const) {
          const minR = marker === 'boss' ? bossOuterCrestRadius(tileSize) : tileSize * 0.41 - 1e-6;
          const markedCells = buildDoorway3x3(mask, marker, 'visible');
          for (const phase of ['calm', 'warning', 'surge'] as const) {
            const mRec = createRecordingCtx();
            drawCorrodeTideOverlay(
              mRec.ctx,
              { phase, floodedMask: centerFlood },
              3,
              3,
              markedCells,
              0,
              0,
              tileSize,
              theme4,
              0.25,
              markedCells,
              null,
            );
            const rimOrTick = mRec.paints.find(
              (p) =>
                p.op === 'stroke' &&
                (phase === 'surge' ? p.style === surgeRimStyle : p.style === p4.accentBright),
            );
            expect(rimOrTick, `marked ${marker} ${phase} ts=${tileSize} m=${mask} emits stroke`).toBeDefined();
            if (rimOrTick === undefined) return;
            const hw = rimOrTick.lineWidth * 0.5;
            const mSegs = collectStrokedSegments(rimOrTick);
            expect(mSegs.length).toBeGreaterThan(0);
            for (const seg of mSegs) {
              expect(
                minPaintedRectDistFromCenter(seg, hw, cx, cy),
                `marked ${marker} ${phase} ts=${tileSize} m=${mask} clears center seal`,
              ).toBeGreaterThanOrEqual(minR - 1e-5);
            }
          }
        }
      }
    }

    // 4. Direct helper default behavior (clearRadiusOverride = undefined) stays 100% preserved (0.41*ts)
    const directRec = createRecordingCtx();
    directRec.ctx.beginPath();
    traceCorrodeTideSurgeRim(directRec.ctx, 48, 48, 48, 48 * 0.06, 48 * 0.14 + 0.925, 0.925, DOORWAY_EAST);
    directRec.ctx.stroke();
    expect(directRec.paints[0]?.segments ?? []).toHaveLength(5);
  });

  it('[WORLD-AUD-11.3 guardrail] enforces real drawCorrodeTideOverlay topological closure across dual-doorway bridges and L/T/+ flooded doorway clusters with zero ~4.8px step gaps and zero sill intrusion', () => {
    // Under resolveDoorwayThresholdEdges, DOORWAY_EAST/WEST require known walls on both N & S and
    // DOORWAY_NORTH/SOUTH require known walls on both W & E. Verify across real multi-room grids
    // (dual-doorway E|W & N|S bridges, L-bend rooms, and T/+ intersections entering flooded mouths)
    // that surge outer shorelines close with 0 ~4.8px doorway-step gaps and 0 doorway sill intrusion.
    const buildClusterCase = (
      label: string,
      width: number,
      height: number,
      layout: readonly string[],
    ): {
      readonly label: string;
      readonly width: number;
      readonly height: number;
      readonly cells: DungeonRenderCell[];
      readonly mask: boolean[];
      readonly doorwaySills: readonly { readonly gx: number; readonly gy: number; readonly edge: number }[];
    } => {
      const cells: DungeonRenderCell[] = [];
      const mask = new Array<boolean>(width * height).fill(false);
      const doorwaySills: { gx: number; gy: number; edge: number }[] = [];
      for (let y = 0; y < height; y += 1) {
        const row = layout[y] ?? '';
        for (let x = 0; x < width; x += 1) {
          const ch = row[x] ?? '#';
          const isCorr = ch === 'C' || ch === 'D';
          const walkable = ch === 'R' || isCorr;
          cells.push({
            x,
            y,
            walkable,
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
            isCorridor: isCorr,
          });
          if (walkable) {
            mask[y * width + x] = true;
          }
          if (ch === 'D') {
            if ((layout[y]?.[x + 1] ?? '#') === 'R') doorwaySills.push({ gx: x, gy: y, edge: DOORWAY_EAST });
            if ((layout[y]?.[x - 1] ?? '#') === 'R') doorwaySills.push({ gx: x, gy: y, edge: DOORWAY_WEST });
            if ((layout[y - 1]?.[x] ?? '#') === 'R') doorwaySills.push({ gx: x, gy: y, edge: DOORWAY_NORTH });
            if ((layout[y + 1]?.[x] ?? '#') === 'R') doorwaySills.push({ gx: x, gy: y, edge: DOORWAY_SOUTH });
          }
        }
      }
      return { label, width, height, cells, mask, doorwaySills };
    };

    const clusterCases = [
      // Dual-doorway E|W 1-tile bridge between two 3x3 flooded rooms
      buildClusterCase('dual-EW-bridge-between-rooms', 9, 5, [
        '#########',
        '#RRR#RRR#',
        '#RRRDRRR#',
        '#RRR#RRR#',
        '#########',
      ]),
      // Dual-doorway N|S 1-tile bridge between two 3x3 flooded rooms
      buildClusterCase('dual-NS-bridge-between-rooms', 5, 9, [
        '#####',
        '#RRR#',
        '#RRR#',
        '#RRR#',
        '##D##',
        '#RRR#',
        '#RRR#',
        '#RRR#',
        '#####',
      ]),
      // L-bend flooded room (concave elbow) fed by N and E flooded corridors
      buildClusterCase('L-bend-concave-room-with-N-and-E-doorways', 8, 7, [
        '###C####',
        '###D####',
        '#RRR####',
        '#RRR####',
        '#RRRRRDC',
        '#RRRRR##',
        '########',
      ]),
      // T-junction flooded corridor meeting a flooded room mouth
      buildClusterCase('T-junction-corridor-into-room-mouth', 7, 7, [
        '#######',
        '#CCCCC#',
        '###C###',
        '###D###',
        '#RRRRR#',
        '#RRRRR#',
        '#######',
      ]),
    ];

    for (const cc of clusterCases) {
      expect(cc.doorwaySills.length, `${cc.label} must contain >=1 real doorway sill`).toBeGreaterThanOrEqual(1);
      for (const tileSize of MULTI_TILE_SIZES) {
        const scale = tileSize / 48;
        const surgeLw = Math.max(1.5, 1.85 * scale);
        const hw = surgeLw * 0.5;
        const sillBand = tileSize * 0.13;

        for (const [originX, originY] of [
          [0, 0],
          [-96, -144],
        ] as const) {
          const rec = createRecordingCtx();
          drawCorrodeTideOverlay(
            rec.ctx,
            { phase: 'surge', floodedMask: cc.mask },
            cc.width,
            cc.height,
            cc.cells,
            originX,
            originY,
            tileSize,
            theme4,
            0.35,
            cc.cells,
            null,
          );
          expect(rec.getSaveDepth()).toBe(0);
          const rim = rec.paints.find((p) => p.op === 'stroke' && p.style === surgeRimStyle);
          expect(rim, `${cc.label} ts=${tileSize} emits surge rim`).toBeDefined();
          if (rim === undefined) return;
          const segs = collectStrokedSegments(rim);
          expect(segs.length, `${cc.label} ts=${tileSize} emits rim segments`).toBeGreaterThan(0);

          const closure = analyzeShorelineClosure(segs, hw);
          expect(closure.duplicateCount, `${cc.label} ts=${tileSize} 0 duplicate segments`).toBe(0);
          if (tileSize >= 20) {
            expect(
              closure.danglingCount,
              `${cc.label} ts=${tileSize} origin=(${originX},${originY}) must be strictly closed (maxGap=${closure.maxNearestGap.toFixed(3)})`,
            ).toBe(0);
          } else {
            // At ts=16..19, edgeMask===0 retains intentional <20px smallEff=0.81px compat inset vs
            // edgeMask!==0 baseInset=0.96px (0.15px subpixel offset) — strictly bounded <=0.16px, never ~4.8px!
            expect(
              closure.maxNearestGap,
              `${cc.label} ts=${tileSize} origin=(${originX},${originY}) subpixel offset must stay <= 0.16px (never ~4.8px step gap)`,
            ).toBeLessThanOrEqual(0.16);
          }

          // Zero doorway sill band intrusion across ALL tile sizes (including 16px)
          for (const sill of cc.doorwaySills) {
            const sillTx = originX + sill.gx * tileSize;
            const sillTy = originY + sill.gy * tileSize;
            const sillBox: readonly [number, number, number, number] =
              sill.edge === DOORWAY_EAST
                ? [sillTx + tileSize - sillBand, sillTy + tileSize * 0.08, sillTx + tileSize, sillTy + tileSize * 0.92]
                : sill.edge === DOORWAY_WEST
                  ? [sillTx, sillTy + tileSize * 0.08, sillTx + sillBand, sillTy + tileSize * 0.92]
                  : sill.edge === DOORWAY_NORTH
                    ? [sillTx + tileSize * 0.08, sillTy, sillTx + tileSize * 0.92, sillTy + sillBand]
                    : [sillTx + tileSize * 0.08, sillTy + tileSize - sillBand, sillTx + tileSize * 0.92, sillTy + tileSize];
            for (const seg of segs) {
              expect(
                paintedSegmentOverlapBox(seg, hw, sillBox[0], sillBox[1], sillBox[2], sillBox[3]),
                `${cc.label} ts=${tileSize} seg=[${seg.join(',')}] must NOT intrude doorway sill at (${sill.gx},${sill.gy})`,
              ).toBe(false);
            }
          }
        }
      }
    }
  });

  it('closes real drawCorrodeTideOverlay 4-direction corridor->doorway->room flooded clusters across tileSizes 20..64 (and bounds 16px compat offset <=0.16px) with 0 WITH_ALPHA_CACHE churn and hostile globalAlpha safety', () => {
    // 4 real doorway-mouth corridor->room clusters (East, West, North, South mouths)
    // Grid 7x7: central 3x3 room at (2..4, 2..4) with 4 2-tile flooded corridors entering from N, S, W, E
    const width = 7;
    const height = 7;
    const buildFourWayDungeon = (): { readonly cells: DungeonRenderCell[]; readonly mask: boolean[] } => {
      const cells: DungeonRenderCell[] = [];
      const mask = new Array<boolean>(width * height).fill(false);
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const inRoom = x >= 2 && x <= 4 && y >= 2 && y <= 4;
          const inNorthCorr = x === 3 && (y === 0 || y === 1);
          const inSouthCorr = x === 3 && (y === 5 || y === 6);
          const inWestCorr = y === 3 && (x === 0 || x === 1);
          const inEastCorr = y === 3 && (x === 5 || x === 6);
          const isCorr = inNorthCorr || inSouthCorr || inWestCorr || inEastCorr;
          const walkable = inRoom || isCorr;
          cells.push({
            x,
            y,
            walkable,
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
            isCorridor: isCorr,
          });
          if (walkable) {
            mask[y * width + x] = true;
          }
        }
      }
      return { cells, mask };
    };

    const { cells, mask } = buildFourWayDungeon();

    for (const tileSize of MULTI_TILE_SIZES) {
      const scale = tileSize / 48;
      const surgeLw = Math.max(1.5, 1.85 * scale);
      const hw = surgeLw * 0.5;
      const rimSillInset = tileSize * 0.14 + hw;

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
        expect(rim, `4-way real dungeon ts=${tileSize} origin=(${originX},${originY}) emits rim`).toBeDefined();
        if (rim === undefined) return;
        const segs = collectStrokedSegments(rim);

        // Each of the 4 unmarked doorway mouths ((3,1)[S], (3,5)[N], (1,3)[E], (5,3)[W]) must emit 1 unbroken sill-closing rim
        const mouthChecks: readonly (readonly [string, number, boolean])[] = [
          ['north-mouth(3,1)-S', originY + 2 * tileSize - rimSillInset, true],
          ['south-mouth(3,5)-N', originY + 5 * tileSize + rimSillInset, true],
          ['west-mouth(1,3)-E', originX + 2 * tileSize - rimSillInset, false],
          ['east-mouth(5,3)-W', originX + 5 * tileSize + rimSillInset, false],
        ];
        for (const [label, coord, isHoriz] of mouthChecks) {
          const matching = segs.filter((s) =>
            isHoriz
              ? Math.abs(s[1] - coord) < 1e-3 && Math.abs(s[3] - coord) < 1e-3
              : Math.abs(s[0] - coord) < 1e-3 && Math.abs(s[2] - coord) < 1e-3,
          );
          expect(matching, `${label} ts=${tileSize} must be 1 unbroken solid sill-closing rim`).toHaveLength(1);
        }

        // At tileSize >= 20, all 5 connected flooded components (room + 4 corridor legs) are strictly closed with 0 dangling edges!
        // At tileSize = 16 (<20px), explicitly assert 0 duplicates and bounded <= 0.16px compat inset offset (0.96 - 0.81 = 0.15px).
        const closure = analyzeShorelineClosure(segs, hw);
        expect(closure.duplicateCount, `4-way dungeon ts=${tileSize} 0 duplicates`).toBe(0);
        if (tileSize >= 20) {
          expect(
            closure.danglingCount,
            `4-way dungeon ts=${tileSize} origin=(${originX},${originY}) 0 dangling (maxGap=${closure.maxNearestGap.toFixed(3)})`,
          ).toBe(0);
        } else {
          expect(
            closure.maxNearestGap,
            `4-way dungeon ts=${tileSize} origin=(${originX},${originY}) subpixel offset must stay <= 0.16px`,
          ).toBeLessThanOrEqual(0.16);
        }
      }
    }

    // Zero WITH_ALPHA_CACHE churn across varying timestamps (warm-up then assert 0 string-key Map.set writes & identical rgba set)
    const warmRec = createRecordingCtx();
    drawCorrodeTideOverlay(
      warmRec.ctx,
      { phase: 'surge', floodedMask: mask },
      width,
      height,
      cells,
      0,
      0,
      48,
      theme4,
      0.1,
      cells,
      null,
    );
    const refRgbaSet = [...new Set(warmRec.styles.filter((s) => s.startsWith('rgba(')))].sort();
    const setSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (const sampleT of [0.25, 0.71, 1.43, 2.89, 5.12] as const) {
        const tRec = createRecordingCtx();
        drawCorrodeTideOverlay(
          tRec.ctx,
          { phase: 'surge', floodedMask: mask },
          width,
          height,
          cells,
          0,
          0,
          48,
          theme4,
          sampleT,
          cells,
          null,
        );
        expect(tRec.getSaveDepth()).toBe(0);
        expect([...new Set(tRec.styles.filter((s) => s.startsWith('rgba(')))].sort()).toEqual(refRgbaSet);
      }
      const stringMapWrites = setSpy.mock.calls.filter(([key]) => typeof key === 'string');
      expect(
        stringMapWrites,
        'steady-state drawCorrodeTideOverlay must perform 0 WITH_ALPHA_CACHE / string-key Map.set writes',
      ).toHaveLength(0);
    } finally {
      setSpy.mockRestore();
    }

    // Hostile globalAlpha getter/setter safety across calm, warning, surge
    for (const phase of ['calm', 'warning', 'surge'] as const) {
      let saveDepth = 0;
      let paintOps = 0;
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
        fill(): void {
          paintOps += 1;
        },
        stroke(): void {
          paintOps += 1;
        },
        fillRect(): void {
          paintOps += 1;
        },
        setLineDash(): void {},
      } as unknown as CanvasRenderingContext2D;

      const tide: CorrodeTideRenderState = { phase, floodedMask: mask };
      expect(() =>
        drawCorrodeTideOverlay(hostileCtx, tide, width, height, cells, 0, 0, 48, theme4, 0.37, cells, null),
      ).not.toThrow();
      expect(saveDepth, `hostile globalAlpha saveDepth===0 in ${phase}`).toBe(0);
      expect(paintOps, `hostile globalAlpha still paints in ${phase}`).toBeGreaterThan(0);
    }
  });
});
