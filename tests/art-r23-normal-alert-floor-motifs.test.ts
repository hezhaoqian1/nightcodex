import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  BattleEntranceDirector,
  type BattleEntranceFloor,
  type BattleEntranceStartOptions,
} from '../src/render/battleEntrance';
import { VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';

interface Bounds2D {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface RecordedSubpath {
  readonly pts: Array<readonly [number, number]>;
  closed: boolean;
}

interface RecordedPathOp {
  readonly op: 'fill' | 'stroke';
  readonly geom: string;
  readonly rawCmds: readonly string[];
  readonly subpaths: readonly RecordedSubpath[];
  readonly localSubpaths: readonly RecordedSubpath[];
  readonly fillStyle: unknown;
  readonly strokeStyle: unknown;
  readonly globalAlpha: number;
  readonly lineWidth: number;
  readonly lineCap: string;
  readonly lineJoin: string;
  readonly miterLimit: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly worldBounds: Bounds2D;
  readonly strokeBounds: Bounds2D;
  readonly localStrokeBounds: Bounds2D;
  readonly maxLocalStrokeRadius: number;
  readonly minLocalStrokeDistToOrigin: number;
}

interface AlertRecorderOptions {
  readonly omitArc?: boolean;
  readonly throwOnArcCall?: boolean;
  readonly initialAlpha?: number;
  readonly restoreAlpha?: boolean;
  readonly recordGeom?: boolean;
}

interface AlertGeometryRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly geomOps: string[];
  readonly pathOps: RecordedPathOp[];
  readonly fillStyles: unknown[];
  readonly strokeStyles: unknown[];
  readonly textPoints: Array<readonly [number, number]>;
  readonly nonFinite: string[];
  readonly domainErrors: string[];
  readonly shadowBlurs: number[];
  readonly getArcCalls: () => number;
  readonly getFillCount: () => number;
  readonly getStrokeCount: () => number;
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
  readonly getOverallStrokeBounds: () => Bounds2D;
}

function q(n: number): string {
  return (Math.round(n * 10) / 10).toFixed(1);
}

function isPureBlackOrWhite(style: unknown): boolean {
  if (typeof style !== 'string') return false;
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  return (
    s === '#000' ||
    s === '#000000' ||
    s === '#fff' ||
    s === '#ffffff' ||
    s.startsWith('rgba(0,0,0,') ||
    s.startsWith('rgba(255,255,255,')
  );
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function pointToSegmentDist(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) {
    return Math.hypot(px - ax, py - ay);
  }
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function computeExactStrokeMetrics(
  subpaths: readonly RecordedSubpath[],
  effLineWidth: number,
  cap: string,
  join: string,
  ml: number,
  isFillOnly: boolean,
): {
  readonly bounds: Bounds2D;
  readonly maxRadius: number;
  readonly minDistToOrigin: number;
} {
  const half = isFillOnly ? 0 : effLineWidth * 0.5;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxRadius = 0;
  let minCenterDist = Number.POSITIVE_INFINITY;

  const expand = (x: number, y: number): void => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    const rad = Math.hypot(x, y);
    if (rad > maxRadius) maxRadius = rad;
  };

  for (const sp of subpaths) {
    const pts: Array<readonly [number, number]> = [];
    for (const pt of sp.pts) {
      const prev = pts[pts.length - 1];
      if (prev === undefined || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) >= 1e-6) {
        pts.push(pt);
      }
    }
    if (sp.closed && pts.length > 1) {
      const first = pts[0]!;
      const last = pts[pts.length - 1]!;
      if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-6) {
        pts.pop();
      }
    }
    const n = pts.length;
    if (n === 0) continue;

    // Closest centerline distance to origin across all segments & vertices
    if (n === 1) {
      const d = Math.hypot(pts[0]![0], pts[0]![1]);
      if (d < minCenterDist) minCenterDist = d;
    } else {
      const segCount = sp.closed ? n : n - 1;
      for (let i = 0; i < segCount; i += 1) {
        const a = pts[i]!;
        const b = pts[(i + 1) % n]!;
        const d = pointToSegmentDist(0, 0, a[0], a[1], b[0], b[1]);
        if (d < minCenterDist) minCenterDist = d;
      }
    }

    if (isFillOnly) {
      for (const [px, py] of pts) {
        expand(px, py);
      }
      continue;
    }

    if (n === 1) {
      const [px, py] = pts[0]!;
      expand(px - half, py - half);
      expand(px + half, py + half);
      const r = Math.hypot(px, py) + half;
      if (r > maxRadius) maxRadius = r;
      continue;
    }

    for (let i = 0; i < n; i += 1) {
      const [px, py] = pts[i]!;
      if (!sp.closed && (i === 0 || i === n - 1)) {
        const nb = i === 0 ? pts[1]! : pts[n - 2]!;
        const dx = px - nb[0];
        const dy = py - nb[1];
        const len = Math.hypot(dx, dy);
        if (len > 1e-6) {
          const ux = dx / len;
          const uy = dy / len;
          const nx = -uy;
          const ny = ux;
          if (cap === 'square') {
            expand(px + (ux + nx) * half, py + (uy + ny) * half);
            expand(px + (ux - nx) * half, py + (uy - ny) * half);
          } else if (cap === 'butt') {
            expand(px + nx * half, py + ny * half);
            expand(px - nx * half, py - ny * half);
          } else {
            // Round cap: exact disk of radius `half` centered at (px, py)
            expand(px - half, py);
            expand(px + half, py);
            expand(px, py - half);
            expand(px, py + half);
            const r = Math.hypot(px, py) + half;
            if (r > maxRadius) maxRadius = r;
          }
        } else {
          expand(px - half, py - half);
          expand(px + half, py + half);
        }
      } else {
        const prev = pts[(i - 1 + n) % n]!;
        const next = pts[(i + 1) % n]!;
        const v1x = px - prev[0];
        const v1y = py - prev[1];
        const v2x = next[0] - px;
        const v2y = next[1] - py;
        const l1 = Math.hypot(v1x, v1y);
        const l2 = Math.hypot(v2x, v2y);
        if (l1 > 1e-6 && l2 > 1e-6) {
          const u1x = v1x / l1;
          const u1y = v1y / l1;
          const u2x = v2x / l2;
          const u2y = v2y / l2;
          const dot = Math.max(-1, Math.min(1, -u1x * u2x + -u1y * u2y));
          const sinHalf = Math.sqrt(Math.max(0, (1 - dot) * 0.5));
          if (join === 'miter' && sinHalf > 1e-4 && 1 / sinHalf <= ml) {
            const miterLen = half / sinHalf;
            const bx = u1x - u2x;
            const by = u1y - u2y;
            const bl = Math.hypot(bx, by);
            if (bl > 1e-6) {
              expand(px + (bx / bl) * miterLen, py + (by / bl) * miterLen);
            }
          }
        }
        // Conservative disk around join vertex
        expand(px - half, py);
        expand(px + half, py);
        expand(px, py - half);
        expand(px, py + half);
        const r = Math.hypot(px, py) + half;
        if (r > maxRadius) maxRadius = r;
      }
    }
  }

  return {
    bounds: { minX, maxX, minY, maxY },
    maxRadius,
    minDistToOrigin: Math.max(0, minCenterDist - half),
  };
}

function createAlertRecorder(opts: AlertRecorderOptions = {}): AlertGeometryRecorder {
  const recordGeom = opts.recordGeom !== false;
  const geomOps: string[] = [];
  const pathOps: RecordedPathOp[] = [];
  const fillStyles: unknown[] = [];
  const strokeStyles: unknown[] = [];
  const textPoints: Array<readonly [number, number]> = [];
  const nonFinite: string[] = [];
  const domainErrors: string[] = [];
  const shadowBlurs: number[] = [];
  const restoreAlpha = opts.restoreAlpha ?? true;

  let saveDepth = 0;
  let minSaveDepth = 0;
  let arcCalls = 0;
  let fillCount = 0;
  let strokeCount = 0;

  let fillStyle: unknown = PALETTE.inkDeep;
  let strokeStyle: unknown = PALETTE.inkDeep;
  let globalAlpha = opts.initialAlpha ?? 1;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let miterLimit = 10;
  let font = '700 14px sans-serif';
  let shadowBlur = 0;

  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let rot = 0;

  let pathCmds: string[] = [];
  let pathSubpaths: RecordedSubpath[] = [];
  let activeSubpath: RecordedSubpath | null = null;
  let localSubpaths: RecordedSubpath[] = [];
  let activeLocalSubpath: RecordedSubpath | null = null;
  let pathMinX = Number.POSITIVE_INFINITY;
  let pathMaxX = Number.NEGATIVE_INFINITY;
  let pathMinY = Number.POSITIVE_INFINITY;
  let pathMaxY = Number.NEGATIVE_INFINITY;

  let overallMinX = Number.POSITIVE_INFINITY;
  let overallMaxX = Number.NEGATIVE_INFINITY;
  let overallMinY = Number.POSITIVE_INFINITY;
  let overallMaxY = Number.NEGATIVE_INFINITY;

  const stack: Array<{
    fillStyle: unknown;
    strokeStyle: unknown;
    globalAlpha: number;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    miterLimit: number;
    font: string;
    tx: number;
    ty: number;
    sx: number;
    sy: number;
    rot: number;
  }> = [];

  const checkFinite = (label: string, nums: readonly number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        nonFinite.push(`${label}:${String(n)}`);
      }
    }
  };

  const toWorld = (x: number, y: number): readonly [number, number] => {
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    return [(x * cos - y * sin) * sx + tx, (x * sin + y * cos) * sy + ty];
  };

  const recordPoint = (x: number, y: number): readonly [number, number] => {
    const pt = toWorld(x, y);
    const [wx, wy] = pt;
    if (wx < pathMinX) pathMinX = wx;
    if (wx > pathMaxX) pathMaxX = wx;
    if (wy < pathMinY) pathMinY = wy;
    if (wy > pathMaxY) pathMaxY = wy;
    return pt;
  };

  const mergeOverall = (b: Bounds2D): void => {
    if (!Number.isFinite(b.minX)) return;
    if (b.minX < overallMinX) overallMinX = b.minX;
    if (b.maxX > overallMaxX) overallMaxX = b.maxX;
    if (b.minY < overallMinY) overallMinY = b.minY;
    if (b.maxY > overallMaxY) overallMaxY = b.maxY;
  };

  const defaultGrad = {
    addColorStop(offset: number, _color: string): void {
      checkFinite('addColorStop', [offset]);
      if (offset < 0 || offset > 1) domainErrors.push(`addColorStop:${offset}`);
    },
  };

  const raw: Record<string, unknown> = {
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
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) domainErrors.push(`globalAlpha:${v}`);
      globalAlpha = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) domainErrors.push(`lineWidth:${v}`);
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
    get miterLimit() {
      return miterLimit;
    },
    set miterLimit(v: number) {
      checkFinite('miterLimit', [v]);
      if (v <= 0) domainErrors.push(`miterLimit:${v}`);
      miterLimit = v;
    },
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      shadowBlurs.push(v);
    },
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      saveDepth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        font,
        tx,
        ty,
        sx,
        sy,
        rot,
      });
    },
    restore() {
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
      const top = stack.pop();
      if (top) {
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        if (restoreAlpha) globalAlpha = top.globalAlpha;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        miterLimit = top.miterLimit;
        font = top.font;
        tx = top.tx;
        ty = top.ty;
        sx = top.sx;
        sy = top.sy;
        rot = top.rot;
      }
    },
    translate(x: number, y: number) {
      checkFinite('translate', [x, y]);
      const cos = Math.cos(rot);
      const sin = Math.sin(rot);
      tx += (x * cos - y * sin) * sx;
      ty += (x * sin + y * cos) * sy;
    },
    scale(x: number, y: number) {
      checkFinite('scale', [x, y]);
      sx *= x;
      sy *= y;
    },
    rotate(a: number) {
      checkFinite('rotate', [a]);
      rot += a;
    },
    setLineDash(segs: readonly number[]) {
      checkFinite('setLineDash', segs);
    },
    beginPath() {
      pathCmds = [];
      pathSubpaths = [];
      activeSubpath = null;
      localSubpaths = [];
      activeLocalSubpath = null;
      pathMinX = Number.POSITIVE_INFINITY;
      pathMaxX = Number.NEGATIVE_INFINITY;
      pathMinY = Number.POSITIVE_INFINITY;
      pathMaxY = Number.NEGATIVE_INFINITY;
    },
    closePath() {
      pathCmds.push('Z');
      if (activeSubpath !== null) activeSubpath.closed = true;
      if (activeLocalSubpath !== null) activeLocalSubpath.closed = true;
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      const pt = recordPoint(x, y);
      activeSubpath = { pts: [pt], closed: false };
      pathSubpaths.push(activeSubpath);
      activeLocalSubpath = { pts: [[x, y]], closed: false };
      localSubpaths.push(activeLocalSubpath);
      if (recordGeom) {
        pathCmds.push(`M(${q(pt[0])},${q(pt[1])})`);
      }
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      const pt = recordPoint(x, y);
      if (activeSubpath === null) {
        activeSubpath = { pts: [pt], closed: false };
        pathSubpaths.push(activeSubpath);
      } else {
        activeSubpath.pts.push(pt);
      }
      if (activeLocalSubpath === null) {
        activeLocalSubpath = { pts: [[x, y]], closed: false };
        localSubpaths.push(activeLocalSubpath);
      } else {
        activeLocalSubpath.pts.push([x, y]);
      }
      if (recordGeom) {
        pathCmds.push(`L(${q(pt[0])},${q(pt[1])})`);
      }
    },
    fill() {
      fillCount += 1;
      fillStyles.push(fillStyle);
      const geom = `FILL:${pathCmds.join('|')}`;
      geomOps.push(geom);
      const worldMetrics = computeExactStrokeMetrics(pathSubpaths, 0, lineCap, lineJoin, miterLimit, true);
      const localMetrics = computeExactStrokeMetrics(localSubpaths, 0, lineCap, lineJoin, miterLimit, true);
      mergeOverall(worldMetrics.bounds);
      pathOps.push({
        op: 'fill',
        geom,
        rawCmds: [...pathCmds],
        subpaths: pathSubpaths.map((sp) => ({ pts: [...sp.pts], closed: sp.closed })),
        localSubpaths: localSubpaths.map((sp) => ({ pts: [...sp.pts], closed: sp.closed })),
        fillStyle,
        strokeStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        scaleX: sx,
        scaleY: sy,
        worldBounds: { minX: pathMinX, maxX: pathMaxX, minY: pathMinY, maxY: pathMaxY },
        strokeBounds: worldMetrics.bounds,
        localStrokeBounds: localMetrics.bounds,
        maxLocalStrokeRadius: localMetrics.maxRadius,
        minLocalStrokeDistToOrigin: localMetrics.minDistToOrigin,
      });
    },
    stroke() {
      strokeCount += 1;
      strokeStyles.push(strokeStyle);
      const geom = `STROKE:${pathCmds.join('|')}`;
      geomOps.push(geom);
      const effScale = Math.max(Math.abs(sx), Math.abs(sy));
      const worldMetrics = computeExactStrokeMetrics(
        pathSubpaths,
        lineWidth * effScale,
        lineCap,
        lineJoin,
        miterLimit,
        false,
      );
      const localMetrics = computeExactStrokeMetrics(
        localSubpaths,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        false,
      );
      mergeOverall(worldMetrics.bounds);
      pathOps.push({
        op: 'stroke',
        geom,
        rawCmds: [...pathCmds],
        subpaths: pathSubpaths.map((sp) => ({ pts: [...sp.pts], closed: sp.closed })),
        localSubpaths: localSubpaths.map((sp) => ({ pts: [...sp.pts], closed: sp.closed })),
        fillStyle,
        strokeStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        scaleX: sx,
        scaleY: sy,
        worldBounds: { minX: pathMinX, maxX: pathMaxX, minY: pathMinY, maxY: pathMaxY },
        strokeBounds: worldMetrics.bounds,
        localStrokeBounds: localMetrics.bounds,
        maxLocalStrokeRadius: localMetrics.maxRadius,
        minLocalStrokeDistToOrigin: localMetrics.minDistToOrigin,
      });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      fillStyles.push(fillStyle);
      if (recordGeom) {
        geomOps.push(`RECT(${q(x)},${q(y)},${q(w)},${q(h)})`);
      }
    },
    fillText(_text: string, x: number, y: number, maxWidth?: number) {
      checkFinite('fillText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      textPoints.push(toWorld(x, y));
    },
    strokeText(_text: string, x: number, y: number, maxWidth?: number) {
      checkFinite('strokeText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      textPoints.push(toWorld(x, y));
    },
    measureText(text: string) {
      return { width: text.length * 14 };
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      return defaultGrad;
    },
  };

  if (!opts.omitArc) {
    raw.arc = (
      x: number,
      y: number,
      radius: number,
      startAngle: number,
      endAngle: number,
      ccw?: boolean,
    ) => {
      arcCalls += 1;
      checkFinite('arc', [x, y, radius, startAngle, endAngle]);
      if (radius < 0) domainErrors.push(`arc:${radius}`);
      if (opts.throwOnArcCall) {
        throw new Error('hostile arc call boom');
      }
      let delta = endAngle - startAngle;
      if (ccw === true) {
        if (delta >= 0) delta -= Math.PI * 2;
      } else if (delta <= 0) {
        delta += Math.PI * 2;
      }
      const samples = 24;
      for (let i = 0; i <= samples; i += 1) {
        const a = startAngle + (delta * i) / samples;
        const lx = x + Math.cos(a) * radius;
        const ly = y + Math.sin(a) * radius;
        const pt = recordPoint(lx, ly);
        if (activeSubpath === null) {
          activeSubpath = { pts: [pt], closed: false };
          pathSubpaths.push(activeSubpath);
        } else {
          activeSubpath.pts.push(pt);
        }
        if (activeLocalSubpath === null) {
          activeLocalSubpath = { pts: [[lx, ly]], closed: false };
          localSubpaths.push(activeLocalSubpath);
        } else {
          activeLocalSubpath.pts.push([lx, ly]);
        }
      }
      if (recordGeom) {
        const [wx, wy] = toWorld(x, y);
        pathCmds.push(
          `ARC(${q(wx)},${q(wy)},${q(radius * Math.abs(sx))},${q(startAngle)},${q(endAngle)},${ccw === true ? 1 : 0})`,
        );
      }
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    geomOps,
    pathOps,
    fillStyles,
    strokeStyles,
    textPoints,
    nonFinite,
    domainErrors,
    shadowBlurs,
    getArcCalls: () => arcCalls,
    getFillCount: () => fillCount,
    getStrokeCount: () => strokeCount,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getOverallStrokeBounds: () => ({
      minX: overallMinX,
      maxX: overallMaxX,
      minY: overallMinY,
      maxY: overallMaxY,
    }),
  };
}

function makeStartOptions(
  overrides: Partial<BattleEntranceStartOptions> = {},
): BattleEntranceStartOptions {
  return {
    isBoss: false,
    reducedMotion: false,
    enemyWorldPos: { x: 10, y: 6 },
    playerWorldPos: { x: 5, y: 5 },
    enemyName: '苔蚀幼傀',
    seed: 20261223,
    ...overrides,
  };
}

function renderNormalAlert(
  floor: BattleEntranceFloor | undefined,
  opts: {
    readonly width?: number;
    readonly height?: number;
    readonly tileSize?: number;
    readonly enemyX?: number;
    readonly enemyY?: number;
    readonly reducedMotion?: boolean;
    readonly isBoss?: boolean;
    readonly elapsedSec?: number;
    readonly recorderOpts?: AlertRecorderOptions;
  } = {},
): AlertGeometryRecorder {
  const width = opts.width ?? VIEWPORT.width;
  const height = opts.height ?? VIEWPORT.height;
  const tileSize = opts.tileSize ?? 48;
  const enemyX = opts.enemyX ?? width * 0.5;
  const enemyY = opts.enemyY ?? height * 0.5;
  const reducedMotion = opts.reducedMotion ?? false;
  const isBoss = opts.isBoss ?? false;
  const elapsedSec = opts.elapsedSec ?? (reducedMotion ? 0.06 : isBoss ? 0.14 : 0.08);

  const dir = new BattleEntranceDirector();
  dir.start(makeStartOptions({ isBoss, reducedMotion, floor }));
  dir.update(elapsedSec);
  expect(dir.getSnapshot().phase).toBe('alert');

  const rec = createAlertRecorder(opts.recorderOpts);
  dir.drawExploreAlert(rec.ctx, enemyX, enemyY, tileSize, width, height);
  return rec;
}

/**
 * Returns ONLY the path ops added by `drawNormalAlertFloorAccent` relative to the
 * `floor === undefined` baseline (matched by exact color-stripped geometry).
 */
function extractNormalFloorAccentOps(
  floor: BattleEntranceFloor,
  opts: Parameters<typeof renderNormalAlert>[1] = {},
): readonly RecordedPathOp[] {
  const baselineRec = renderNormalAlert(undefined, opts);
  const floorRec = renderNormalAlert(floor, opts);
  const baselineCounts = new Map<string, number>();
  for (const op of baselineRec.pathOps) {
    baselineCounts.set(op.geom, (baselineCounts.get(op.geom) ?? 0) + 1);
  }
  const added: RecordedPathOp[] = [];
  for (const op of floorRec.pathOps) {
    const remaining = baselineCounts.get(op.geom) ?? 0;
    if (remaining > 0) {
      baselineCounts.set(op.geom, remaining - 1);
    } else {
      added.push(op);
    }
  }
  return added;
}

describe('Stage 7 R23A — Normal Encounter Explore Alert 1F–5F Architectural Floor Motifs', () => {
  const FLOORS: readonly BattleEntranceFloor[] = [1, 2, 3, 4, 5];

  it('produces 10/10 pairwise distinct color-stripped monochrome/CVD geometry across 1F–5F normal alerts on desktop (1280x720) & mobile (360x640) for both reducedMotion=false and true', () => {
    const viewports: ReadonlyArray<readonly [number, number]> = [
      [1280, 720],
      [360, 640],
    ];

    for (const [width, height] of viewports) {
      for (const reducedMotion of [false, true]) {
        const baselineSig = renderNormalAlert(undefined, { width, height, reducedMotion }).geomOps.join('\n');
        const sigByFloor = new Map<BattleEntranceFloor, string>();

        for (const floor of FLOORS) {
          const rec = renderNormalAlert(floor, { width, height, reducedMotion });
          const sig = rec.geomOps.join('\n');
          expect(
            sig,
            `F${floor} (${width}x${height}, reduced=${reducedMotion}) must emit floor geometry distinct from floor=undefined`,
          ).not.toBe(baselineSig);
          sigByFloor.set(floor, sig);
        }

        // All 10 unordered pairs among 1F..5F must be strictly distinct without relying on color
        for (let i = 0; i < FLOORS.length; i += 1) {
          for (let j = i + 1; j < FLOORS.length; j += 1) {
            const fA = FLOORS[i]!;
            const fB = FLOORS[j]!;
            expect(
              sigByFloor.get(fA),
              `Monochrome geometry collision between F${fA} and F${fB} at ${width}x${height} reduced=${reducedMotion}`,
            ).not.toBe(sigByFloor.get(fB));
          }
        }
        expect(new Set(sigByFloor.values()).size).toBe(5);
      }
    }
  });

  it('verifies canonical 1F–5F architectural topology (1F lantern finial + bilateral eave hooks, 2F asymmetric chipped stele shoulders, 3F 4-cardinal hui-wen square clamps, 4F sluice-grate bar + 3 weir teeth, 5F bilateral crescent bell arcs + omitArc/throwOnArcCall polyline fallback)', () => {
    const baseR = 48 * 0.36; // 17.28

    // 1F 残灯外庭: bottom hanging micro-lantern diamond jewel + bilateral eave hooks
    const f1Ops = extractNormalFloorAccentOps(1);
    expect(f1Ops.length, '1F must emit floor accent ops').toBeGreaterThanOrEqual(2);
    const f1BottomLanternFill = f1Ops.find(
      (op) =>
        op.op === 'fill' &&
        op.localSubpaths.some(
          (sp) => sp.closed && sp.pts.length === 4 && sp.pts.every(([, y]) => y >= baseR * 0.9),
        ),
    );
    expect(f1BottomLanternFill, '1F must render a bottom hanging micro-lantern diamond fill').toBeDefined();
    const f1BilateralStroke = f1Ops.find(
      (op) =>
        op.op === 'stroke' &&
        op.localSubpaths.some((sp) => sp.pts.some(([x]) => x <= -baseR * 0.85)) &&
        op.localSubpaths.some((sp) => sp.pts.some(([x]) => x >= baseR * 0.85)),
    );
    expect(f1BilateralStroke, '1F must render bilateral courtyard eave hook strokes').toBeDefined();

    // 2F 残碑回廊: asymmetric chipped stepped stele brackets flanking upper & lower diagonal shoulders
    const f2Ops = extractNormalFloorAccentOps(2);
    expect(f2Ops.length, '2F must emit floor accent ops').toBeGreaterThanOrEqual(1);
    const f2AllPts = f2Ops.flatMap((op) => op.localSubpaths.flatMap((sp) => sp.pts));
    expect(f2AllPts.some(([x, y]) => x < -baseR * 0.2 && y < -baseR * 0.4), '2F upper-left shoulder').toBe(true);
    expect(f2AllPts.some(([x, y]) => x > baseR * 0.2 && y < -baseR * 0.4), '2F upper-right shoulder').toBe(true);
    expect(f2AllPts.some(([x, y]) => x < -baseR * 0.2 && y > baseR * 0.4), '2F lower-left shoulder').toBe(true);
    expect(f2AllPts.some(([x, y]) => x > baseR * 0.2 && y > baseR * 0.4), '2F lower-right shoulder').toBe(true);
    // Genuine broken-stele asymmetry (left-mirrored points do NOT identically match right points)
    const f2LeftSet = new Set(
      f2AllPts.filter(([x]) => x < 0).map(([x, y]) => `${q(-x)},${q(y)}`),
    );
    const f2RightSet = new Set(
      f2AllPts.filter(([x]) => x > 0).map(([x, y]) => `${q(x)},${q(y)}`),
    );
    const f2SymmetricOverlap = [...f2LeftSet].filter((k) => f2RightSet.has(k)).length;
    expect(
      f2SymmetricOverlap,
      '2F broken-stele brackets must be genuinely asymmetric',
    ).toBeLessThan(Math.max(f2LeftSet.size, f2RightSet.size));

    // 3F 镇碑古庭: 4-cardinal rectilinear hui-wen square corner clamps
    const f3Ops = extractNormalFloorAccentOps(3);
    expect(f3Ops.length, '3F must emit floor accent ops').toBeGreaterThanOrEqual(1);
    const f3PrimaryClamp = f3Ops.find((op) => op.op === 'stroke' && op.lineCap === 'square');
    expect(f3PrimaryClamp, '3F must draw rectilinear hui-wen clamps with square lineCap').toBeDefined();
    const f3Pts = f3PrimaryClamp!.localSubpaths.flatMap((sp) => sp.pts);
    expect(f3Pts.some(([x, y]) => Math.abs(x) < baseR * 0.3 && y < -baseR * 0.9), '3F top cardinal clamp').toBe(true);
    expect(f3Pts.some(([x, y]) => Math.abs(x) < baseR * 0.3 && y > baseR * 0.9), '3F bottom cardinal clamp').toBe(true);
    expect(f3Pts.some(([x, y]) => x < -baseR * 0.9 && Math.abs(y) < baseR * 0.3), '3F left cardinal clamp').toBe(true);
    expect(f3Pts.some(([x, y]) => x > baseR * 0.9 && Math.abs(y) < baseR * 0.3), '3F right cardinal clamp').toBe(true);
    // Every segment of the hui-wen clamp is strictly orthogonal (horizontal or vertical)
    for (const sp of f3PrimaryClamp!.localSubpaths) {
      for (let i = 1; i < sp.pts.length; i += 1) {
        const dx = Math.abs(sp.pts[i]![0] - sp.pts[i - 1]![0]);
        const dy = Math.abs(sp.pts[i]![1] - sp.pts[i - 1]![1]);
        expect(Math.min(dx, dy), '3F hui-wen segments must be rectilinear orthogonal').toBeLessThan(1e-3);
      }
    }

    // 4F 蚀渊暗渠: bottom sluice-grate crossbar + 3 vertical weir teeth + bilateral side grates
    const f4Ops = extractNormalFloorAccentOps(4);
    expect(f4Ops.length, '4F must emit floor accent ops').toBeGreaterThanOrEqual(2);
    const f4BottomSubpaths = f4Ops.flatMap((op) => op.localSubpaths);
    const f4BottomHorizontalBar = f4BottomSubpaths.some(
      (sp) =>
        sp.pts.length === 2 &&
        Math.abs(sp.pts[0]![1] - sp.pts[1]![1]) < 1e-3 &&
        sp.pts[0]![1] > baseR * 0.95 &&
        Math.abs(sp.pts[1]![0] - sp.pts[0]![0]) >= baseR * 0.4,
    );
    expect(f4BottomHorizontalBar, '4F must draw bottom horizontal sluice-grate bar').toBe(true);
    const f4BottomVerticalTeeth = f4BottomSubpaths.filter(
      (sp) =>
        sp.pts.length === 2 &&
        Math.abs(sp.pts[0]![0] - sp.pts[1]![0]) < 1e-3 &&
        Math.min(sp.pts[0]![1], sp.pts[1]![1]) >= baseR * 0.85 &&
        Math.abs(sp.pts[1]![1] - sp.pts[0]![1]) >= baseR * 0.14,
    );
    expect(f4BottomVerticalTeeth.length, '4F must draw 3 vertical weir teeth at bottom').toBe(3);
    const f4LeftGrate = f4BottomSubpaths.some((sp) => sp.pts.every(([x]) => x < -baseR * 0.85));
    const f4RightGrate = f4BottomSubpaths.some((sp) => sp.pts.every(([x]) => x > baseR * 0.85));
    expect(f4LeftGrate && f4RightGrate, '4F must draw bilateral side sluice grates').toBe(true);

    // 5F 幽鸣钟廊: native traceArcSafe bilateral twin crescent-moon bell arcs + omitArc/throwOnArcCall L(...) fallback
    const f5NativeRec = renderNormalAlert(5);
    expect(f5NativeRec.getArcCalls(), '5F native mode must invoke traceArcSafe -> ctx.arc (>= 4 bilateral twin arcs)').toBeGreaterThanOrEqual(4);
    const f5NativeOps = extractNormalFloorAccentOps(5);
    expect(f5NativeOps.some((op) => op.rawCmds.some((c) => c.startsWith('ARC(')))).toBe(true);

    const otherSigs = new Set<string>([
      renderNormalAlert(undefined).geomOps.join('\n'),
      ...([1, 2, 3, 4] as const).map((f) => renderNormalAlert(f).geomOps.join('\n')),
    ]);

    for (const [label, recorderOpts] of [
      ['omitArc', { omitArc: true }],
      ['throwOnArcCall', { throwOnArcCall: true }],
    ] as const) {
      const f5FallbackRec = renderNormalAlert(5, { recorderOpts });
      expect(f5FallbackRec.getSaveDepth(), `5F ${label} saveDepth`).toBe(0);
      expect(f5FallbackRec.getMinSaveDepth(), `5F ${label} minSaveDepth`).toBe(0);
      expect(f5FallbackRec.nonFinite, `5F ${label} nonFinite`).toEqual([]);
      expect(f5FallbackRec.domainErrors, `5F ${label} domainErrors`).toEqual([]);
      if (recorderOpts.omitArc) {
        expect(f5FallbackRec.getArcCalls()).toBe(0);
      } else {
        expect(f5FallbackRec.getArcCalls()).toBeGreaterThanOrEqual(4);
      }

      const f5FallbackAdded = extractNormalFloorAccentOps(5, { recorderOpts });
      expect(f5FallbackAdded.length, `5F ${label} must still render fallback accent ops`).toBeGreaterThanOrEqual(2);
      const lCmdCount = f5FallbackAdded.reduce(
        (acc, op) => acc + op.rawCmds.filter((c) => c.startsWith('L(')).length,
        0,
      );
      expect(lCmdCount, `5F ${label} must emit non-empty L(...) polyline fallback segments`).toBeGreaterThanOrEqual(24);
      expect(
        otherSigs.has(f5FallbackRec.geomOps.join('\n')),
        `5F ${label} polyline fallback must remain distinct from 1F–4F and floor=undefined`,
      ).toBe(false);
    }
  });

  it('enforces strict viewport/effPad bounds (with exact miterLimit & lineCap expansion), restrained local radius <= 1.24 * baseR, and central "!" clearance >= 0.80 * baseR', () => {
    // 1. Local radius restraint & central "!" clearance across full baseR range [15, 28]
    for (const tileSize of [32, 42, 48, 64, 96]) {
      const baseR = clamp(tileSize * 0.36, 15, 28);
      for (const floor of FLOORS) {
        for (const recorderOpts of [{}, { omitArc: true }] as const) {
          const addedOps = extractNormalFloorAccentOps(floor, {
            tileSize,
            reducedMotion: true,
            recorderOpts,
          });
          expect(addedOps.length, `F${floor} tile=${tileSize} must emit accent ops`).toBeGreaterThan(0);

          for (const op of addedOps) {
            expect(
              op.maxLocalStrokeRadius,
              `F${floor} tile=${tileSize} (baseR=${baseR}) stroke-expanded radius ${op.maxLocalStrokeRadius.toFixed(2)} must stay <= ${(baseR * 1.24).toFixed(2)} (1.24 * baseR)`,
            ).toBeLessThanOrEqual(baseR * 1.24 + 1e-6);
            expect(
              Math.max(Math.abs(op.localStrokeBounds.minX), Math.abs(op.localStrokeBounds.maxX)),
              `F${floor} tile=${tileSize} |x| must stay <= 1.24 * baseR`,
            ).toBeLessThanOrEqual(baseR * 1.24 + 1e-6);
            expect(
              Math.max(Math.abs(op.localStrokeBounds.minY), Math.abs(op.localStrokeBounds.maxY)),
              `F${floor} tile=${tileSize} |y| must stay <= 1.24 * baseR`,
            ).toBeLessThanOrEqual(baseR * 1.24 + 1e-6);
            expect(
              op.minLocalStrokeDistToOrigin,
              `F${floor} tile=${tileSize} (baseR=${baseR}) inner clearance ${op.minLocalStrokeDistToOrigin.toFixed(2)} must stay >= ${(baseR * 0.8).toFixed(2)} (0.80 * baseR) to never crowd "!"`,
            ).toBeGreaterThanOrEqual(baseR * 0.8 - 1e-6);
          }
        }
      }
    }

    // 2. Exact world-space stroke bounds inside [0, w] x [0, h] and [effPadX, w - effPadX] x [effPadY, h - effPadY]
    const viewports: ReadonlyArray<readonly [number, number]> = [
      [1280, 720],
      [360, 640],
      [100, 100],
      [800, 140],
    ];

    for (const [w, h] of viewports) {
      const effPadX = Math.min(VIEWPORT.safePadding, w * 0.16);
      const effPadY = Math.min(VIEWPORT.safePadding, h * 0.16);

      for (const reducedMotion of [false, true]) {
        for (const floor of FLOORS) {
          for (const [ex, ey] of [
            [w * 0.5, h * 0.5],
            [2, 2],
            [w - 2, h - 2],
          ] as const) {
            const rec = renderNormalAlert(floor, {
              width: w,
              height: h,
              enemyX: ex,
              enemyY: ey,
              reducedMotion,
            });
            expect(rec.getSaveDepth()).toBe(0);
            expect(rec.getMinSaveDepth()).toBe(0);
            expect(rec.nonFinite).toEqual([]);
            expect(rec.domainErrors).toEqual([]);
            expect(rec.shadowBlurs).toEqual([]);

            const sb = rec.getOverallStrokeBounds();
            expect(sb.minX, `${w}x${h} F${floor} R=${reducedMotion} (${ex},${ey}) minX >= 0`).toBeGreaterThanOrEqual(0);
            expect(sb.maxX, `${w}x${h} F${floor} R=${reducedMotion} (${ex},${ey}) maxX <= w`).toBeLessThanOrEqual(w);
            expect(sb.minY, `${w}x${h} F${floor} R=${reducedMotion} (${ex},${ey}) minY >= 0`).toBeGreaterThanOrEqual(0);
            expect(sb.maxY, `${w}x${h} F${floor} R=${reducedMotion} (${ex},${ey}) maxY <= h`).toBeLessThanOrEqual(h);

            expect(sb.minX, `${w}x${h} F${floor} R=${reducedMotion} (${ex},${ey}) minX >= effPadX`).toBeGreaterThanOrEqual(effPadX - 0.5);
            expect(sb.maxX, `${w}x${h} F${floor} R=${reducedMotion} (${ex},${ey}) maxX <= w-effPadX`).toBeLessThanOrEqual(w - effPadX + 0.5);
            expect(sb.minY, `${w}x${h} F${floor} R=${reducedMotion} (${ex},${ey}) minY >= effPadY`).toBeGreaterThanOrEqual(effPadY - 0.5);
            expect(sb.maxY, `${w}x${h} F${floor} R=${reducedMotion} (${ex},${ey}) maxY <= h-effPadY`).toBeLessThanOrEqual(h - effPadY + 0.5);
          }
        }
      }
    }

    // 3. Boss sovereign visual hierarchy preserved: Boss alert always has strictly more strokes & larger outer crest than Normal
    for (const floor of FLOORS) {
      const normRec = renderNormalAlert(floor, { isBoss: false, reducedMotion: true });
      const bossRec = renderNormalAlert(floor, { isBoss: true, reducedMotion: true });
      expect(bossRec.getStrokeCount(), `F${floor} Boss stroke count > Normal`).toBeGreaterThan(normRec.getStrokeCount());
      const normMaxR = Math.max(...normRec.pathOps.map((o) => o.maxLocalStrokeRadius));
      const bossMaxR = Math.max(...bossRec.pathOps.map((o) => o.maxLocalStrokeRadius));
      expect(bossMaxR, `F${floor} Boss alert envelope > Normal alert envelope`).toBeGreaterThan(normMaxR);
    }
  });

  it('preserves 100% backward compatibility for floor=undefined and isBoss=true (zero extra ops, zero regressions)', () => {
    // floor === undefined normal alert: exact legacy 2 fills (shadow + diamond body) and 5 strokes (pulse + body + inner + 2 ticks)
    const legacyNormal = renderNormalAlert(undefined, { isBoss: false, reducedMotion: false });
    expect(legacyNormal.getFillCount()).toBe(2);
    expect(legacyNormal.getStrokeCount()).toBe(5);
    expect(legacyNormal.getArcCalls()).toBe(0);

    const legacyReduced = renderNormalAlert(undefined, { isBoss: false, reducedMotion: true });
    expect(legacyReduced.getFillCount()).toBe(2);
    expect(legacyReduced.getStrokeCount()).toBe(4);
    expect(legacyReduced.getArcCalls()).toBe(0);

    // Boss alert (floor=undefined & 1F..5F): exact boss counts (2 fills always, 10 strokes for 1F..5F, 9 for undefined)
    const bossUndefined = renderNormalAlert(undefined, { isBoss: true, reducedMotion: false });
    expect(bossUndefined.getFillCount()).toBe(2);
    expect(bossUndefined.getStrokeCount()).toBe(9);

    for (const floor of FLOORS) {
      const bossFloor = renderNormalAlert(floor, { isBoss: true, reducedMotion: false });
      expect(bossFloor.getFillCount(), `F${floor} Boss must keep exact 2 fills (no normal 1F lantern bead leak)`).toBe(2);
      expect(bossFloor.getStrokeCount(), `F${floor} Boss must keep exact 10 strokes`).toBe(10);
    }
  });

  it('degrades cleanly with zero throw and saveDepth === 0 on hostile Canvas2D contexts (throwing lineCap/lineJoin/miterLimit/globalAlpha/setLineDash/arc) across all 1F–5F normal alerts', () => {
    const hostileCases: ReadonlyArray<{
      readonly label: string;
      readonly mutate: (raw: Record<string, unknown>) => void;
    }> = [
      {
        label: 'throwing lineCap setter',
        mutate: (raw) => {
          Object.defineProperty(raw, 'lineCap', {
            get: () => 'butt',
            set: () => {
              throw new Error('lineCap boom');
            },
            configurable: true,
          });
        },
      },
      {
        label: 'throwing lineJoin setter',
        mutate: (raw) => {
          Object.defineProperty(raw, 'lineJoin', {
            get: () => 'miter',
            set: () => {
              throw new Error('lineJoin boom');
            },
            configurable: true,
          });
        },
      },
      {
        label: 'throwing miterLimit setter',
        mutate: (raw) => {
          Object.defineProperty(raw, 'miterLimit', {
            get: () => 10,
            set: () => {
              throw new Error('miterLimit boom');
            },
            configurable: true,
          });
        },
      },
      {
        label: 'throwing globalAlpha getter & setter',
        mutate: (raw) => {
          Object.defineProperty(raw, 'globalAlpha', {
            get: () => {
              throw new Error('globalAlpha get boom');
            },
            set: () => {
              throw new Error('globalAlpha set boom');
            },
            configurable: true,
          });
        },
      },
      {
        label: 'throwing setLineDash getter',
        mutate: (raw) => {
          Object.defineProperty(raw, 'setLineDash', {
            get: () => {
              throw new Error('setLineDash boom');
            },
            configurable: true,
          });
        },
      },
      {
        label: 'throwing arc getter',
        mutate: (raw) => {
          Object.defineProperty(raw, 'arc', {
            get: () => {
              throw new Error('arc getter boom');
            },
            configurable: true,
          });
        },
      },
      {
        label: 'throwing arc call',
        mutate: (raw) => {
          raw.arc = () => {
            throw new Error('arc call boom');
          };
        },
      },
    ];

    for (const { label, mutate } of hostileCases) {
      for (const floor of FLOORS) {
        for (const reducedMotion of [false, true]) {
          const rec = createAlertRecorder();
          mutate(rec.ctx as unknown as Record<string, unknown>);
          const dir = new BattleEntranceDirector();
          dir.start(makeStartOptions({ isBoss: false, reducedMotion, floor }));
          dir.update(reducedMotion ? 0.06 : 0.08);
          expect(
            () => dir.drawExploreAlert(rec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height),
            `${label} F${floor} reduced=${reducedMotion}`,
          ).not.toThrow();
          expect(rec.getSaveDepth(), `${label} F${floor} saveDepth`).toBe(0);
          expect(rec.getMinSaveDepth(), `${label} F${floor} minSaveDepth`).toBe(0);
          expect(rec.getStrokeCount(), `${label} F${floor} still paints strokes`).toBeGreaterThanOrEqual(4);
        }
      }
    }
  });

  it('satisfies zero Map.prototype.set churn, zero runtime withAlpha(), zero pure black/white, and preserves baseAlpha across all 1F–5F normal alerts', async () => {
    // 1. Static source redlines
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/render/battleEntrance.ts'),
      'utf8',
    );
    const code = stripComments(src);
    expect(code).not.toMatch(/shadowBlur/i);
    expect(code).not.toContain('Math.random');
    expect(code).not.toMatch(/#000000|#ffffff/i);
    expect(code).not.toMatch(/setLineDash\s*\(\s*\[/);

    const runtimeBoundary = code.indexOf('function getCachedBannerBgGradient(');
    expect(runtimeBoundary).toBeGreaterThan(0);
    expect(code.slice(runtimeBoundary)).not.toMatch(/\bwithAlpha\s*\(/);

    // 2. Runtime zero-churn proof across fresh module graph
    vi.resetModules();
    const freshMod = await import('../src/render/battleEntrance');
    const FreshDirector = freshMod.BattleEntranceDirector;

    const warmRec = createAlertRecorder();
    const warmDir = new FreshDirector();
    warmDir.prewarm(warmRec.ctx, VIEWPORT.width, VIEWPORT.height);

    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');

    try {
      const rec = createAlertRecorder({ initialAlpha: 0.5, restoreAlpha: false, recordGeom: false });
      const dir = new FreshDirector();
      for (const floor of FLOORS) {
        for (const reducedMotion of [false, true]) {
          dir.start(makeStartOptions({ isBoss: false, reducedMotion, floor }));
          for (let f = 0; f < 10 && dir.getSnapshot().phase === 'alert'; f += 1) {
            dir.update(0.016);
            if (dir.getSnapshot().phase === 'alert') {
              const strokeStart = rec.pathOps.length;
              dir.drawExploreAlert(rec.ctx, 640, 360, 48, VIEWPORT.width, VIEWPORT.height);
              const frameStrokes = rec.pathOps.slice(strokeStart).filter((o) => o.op === 'stroke');
              const postPulseStrokes = reducedMotion ? frameStrokes : frameStrokes.slice(1);
              for (const s of postPulseStrokes) {
                expect(s.globalAlpha).toBeCloseTo(0.5, 5);
              }
            }
          }
        }
      }

      expect(mapSetSpy).not.toHaveBeenCalled();
      expect(mapDeleteSpy).not.toHaveBeenCalled();
      expect(toFixedSpy).not.toHaveBeenCalled();
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getMinSaveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.domainErrors).toEqual([]);
      expect(rec.shadowBlurs).toEqual([]);
      expect(rec.ctx.globalAlpha).toBeCloseTo(0.5, 6);

      for (const style of [...rec.fillStyles, ...rec.strokeStyles]) {
        expect(isPureBlackOrWhite(style)).toBe(false);
      }
    } finally {
      mapSetSpy.mockRestore();
      mapDeleteSpy.mockRestore();
      toFixedSpy.mockRestore();
    }
  });

  it('[D4-4] enforces lineJoin="miter" and miterLimit=2.5 on drawExploreAlert (Step 1 pulse & Step 2 Boss rings) and drawInkWashWipe jagged brush bands despite dirty caller ctx state, eliminating acute brush-tip spikes', () => {
    const dirtyStates: ReadonlyArray<{ readonly lineJoin: CanvasLineJoin; readonly miterLimit: number }> = [
      { lineJoin: 'round', miterLimit: 10 },
      { lineJoin: 'bevel', miterLimit: 14 },
    ];

    for (const dirty of dirtyStates) {
      // 1. drawExploreAlert (Normal & Boss): Step 1 pulse + Step 2 Boss double seal rings + all subsequent path strokes
      for (const isBoss of [false, true]) {
        for (const floor of [undefined, 1, 3, 5] as const) {
          const dir = new BattleEntranceDirector();
          dir.start(makeStartOptions({ isBoss, reducedMotion: false, floor }));
          dir.update(isBoss ? 0.14 : 0.08);
          expect(dir.getSnapshot().phase).toBe('alert');

          const rec = createAlertRecorder();
          rec.ctx.lineJoin = dirty.lineJoin;
          rec.ctx.miterLimit = dirty.miterLimit;

          dir.drawExploreAlert(rec.ctx, VIEWPORT.width * 0.5, VIEWPORT.height * 0.5, 48, VIEWPORT.width, VIEWPORT.height);

          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getMinSaveDepth()).toBe(0);
          expect(rec.nonFinite).toEqual([]);
          expect(rec.domainErrors).toEqual([]);
          // Caller's original dirty state must be restored on exit
          expect(rec.ctx.lineJoin).toBe(dirty.lineJoin);
          expect(rec.ctx.miterLimit).toBe(dirty.miterLimit);

          const strokes = rec.pathOps.filter((o) => o.op === 'stroke');
          expect(strokes.length, `alert isBoss=${isBoss} F${String(floor)} must emit strokes`).toBeGreaterThanOrEqual(
            isBoss ? 9 : 5,
          );
          for (let idx = 0; idx < strokes.length; idx += 1) {
            const s = strokes[idx]!;
            expect(
              s.lineJoin,
              `alert isBoss=${isBoss} F${String(floor)} dirty=(${dirty.lineJoin},${dirty.miterLimit}) stroke[${idx}] lineJoin`,
            ).toBe('miter');
            expect(
              s.miterLimit,
              `alert isBoss=${isBoss} F${String(floor)} dirty=(${dirty.lineJoin},${dirty.miterLimit}) stroke[${idx}] miterLimit`,
            ).toBe(2.5);
          }
        }
      }

      // 2. drawInkWashWipe (Normal & Boss, wipe-in & wipe-out): 7 jagged brush bands must stroke with lineJoin='miter', miterLimit=2.5
      for (const isBoss of [false, true]) {
        const wipeSamplesSec = isBoss ? [0.46, 0.76] : [0.28, 0.48];
        for (const elapsedSec of wipeSamplesSec) {
          for (const floor of [undefined, 1, 4] as const) {
            const dir = new BattleEntranceDirector();
            dir.start(makeStartOptions({ isBoss, reducedMotion: false, floor }));
            dir.update(elapsedSec);
            expect(dir.getSnapshot().phase).toBe('wipe');

            const rec = createAlertRecorder();
            rec.ctx.lineJoin = dirty.lineJoin;
            rec.ctx.miterLimit = dirty.miterLimit;

            dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);

            expect(rec.getSaveDepth()).toBe(0);
            expect(rec.getMinSaveDepth()).toBe(0);
            expect(rec.nonFinite).toEqual([]);
            expect(rec.domainErrors).toEqual([]);
            expect(rec.ctx.lineJoin).toBe(dirty.lineJoin);
            expect(rec.ctx.miterLimit).toBe(dirty.miterLimit);

            const strokes = rec.pathOps.filter((o) => o.op === 'stroke');
            // 7 jagged brush bands emit 2 strokes each (4.5px wet-ink seam + 2.0/2.4px rim glint) when glinting
            const jaggedBandStrokes = strokes.filter(
              (s) => s.subpaths.length === 1 && s.subpaths[0]!.pts.length === 6,
            );
            expect(
              jaggedBandStrokes.length,
              `wipe isBoss=${isBoss} t=${elapsedSec} F${String(floor)} must emit jagged brush-band strokes`,
            ).toBeGreaterThanOrEqual(8);

            for (let idx = 0; idx < strokes.length; idx += 1) {
              const s = strokes[idx]!;
              expect(
                s.lineJoin,
                `wipe isBoss=${isBoss} t=${elapsedSec} F${String(floor)} dirty=(${dirty.lineJoin},${dirty.miterLimit}) stroke[${idx}] lineJoin`,
              ).toBe('miter');
              expect(
                s.miterLimit,
                `wipe isBoss=${isBoss} t=${elapsedSec} F${String(floor)} dirty=(${dirty.lineJoin},${dirty.miterLimit}) stroke[${idx}] miterLimit`,
              ).toBe(2.5);
            }

            // Confirm no acute 20px miter spikes on the jagged brush tips
            for (const bandStroke of jaggedBandStrokes) {
              const maxAllowedOvershoot = bandStroke.lineWidth * 0.5 * 2.5 + 1e-6;
              expect(
                bandStroke.strokeBounds.maxX - bandStroke.worldBounds.maxX,
                `wipe jagged band maxX overshoot must be capped by miterLimit=2.5 (no ~20px spike)`,
              ).toBeLessThanOrEqual(maxAllowedOvershoot);
              expect(
                bandStroke.worldBounds.minX - bandStroke.strokeBounds.minX,
                `wipe jagged band minX overshoot must be capped by miterLimit=2.5 (no ~20px spike)`,
              ).toBeLessThanOrEqual(maxAllowedOvershoot);
            }
          }
        }
      }

      // 3. drawArriveBanner (Normal & Boss): flanking diamond studs & tablet rims also isolate dirty lineJoin/miterLimit
      for (const isBoss of [false, true]) {
        for (const floor of [undefined, 1, 5] as const) {
          const dir = new BattleEntranceDirector();
          dir.start(makeStartOptions({ isBoss, reducedMotion: false, floor, enemyName: '苔蚀幼傀' }));
          dir.update(isBoss ? 1.1 : 0.72);
          expect(dir.getSnapshot().phase).toBe('arrive');

          const rec = createAlertRecorder();
          rec.ctx.lineJoin = dirty.lineJoin;
          rec.ctx.miterLimit = dirty.miterLimit;

          dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);

          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getMinSaveDepth()).toBe(0);
          expect(rec.nonFinite).toEqual([]);
          expect(rec.domainErrors).toEqual([]);
          expect(rec.ctx.lineJoin).toBe(dirty.lineJoin);
          expect(rec.ctx.miterLimit).toBe(dirty.miterLimit);

          const strokes = rec.pathOps.filter((o) => o.op === 'stroke');
          expect(strokes.length).toBeGreaterThanOrEqual(6);
          for (let idx = 0; idx < strokes.length; idx += 1) {
            const s = strokes[idx]!;
            // Note: drawOutlinedText uses strokeText (not path stroke), so all path strokes in arrive banner use miter / 2.5
            // except strokes issued after drawOutlinedText (divider / crown) if drawOutlinedText mutated lineJoin/miterLimit.
            // Specifically verify all pre-text flanking diamond studs & tablet rim strokes strictly enforce miter / 2.5.
            if (idx < 6) {
              expect(
                s.lineJoin,
                `arrive isBoss=${isBoss} F${String(floor)} dirty=(${dirty.lineJoin},${dirty.miterLimit}) stroke[${idx}] lineJoin`,
              ).toBe('miter');
              expect(
                s.miterLimit,
                `arrive isBoss=${isBoss} F${String(floor)} dirty=(${dirty.lineJoin},${dirty.miterLimit}) stroke[${idx}] miterLimit`,
              ).toBe(2.5);
            }
          }
        }
      }
    }
  });

  it('[D4-4] keeps all emitted coordinates and strokeBounds strictly within [0, w] x [0, h] on tiny viewports (6x6, 1x1, and extreme narrow viewports) for drawExploreAlert and arrive drawOverlay', () => {
    const assertStrictlyInViewport = (
      rec: AlertGeometryRecorder,
      w: number,
      h: number,
      label: string,
      expectDrawn: boolean,
    ): void => {
      expect(rec.getSaveDepth(), `${label} saveDepth`).toBe(0);
      expect(rec.getMinSaveDepth(), `${label} minSaveDepth`).toBe(0);
      expect(rec.nonFinite, `${label} nonFinite`).toEqual([]);
      expect(rec.domainErrors, `${label} domainErrors`).toEqual([]);

      if (!expectDrawn) {
        expect(rec.pathOps.length, `${label} must safely early-exit with 0 pathOps`).toBe(0);
        expect(rec.textPoints.length, `${label} must safely early-exit with 0 text calls`).toBe(0);
        return;
      }

      expect(rec.pathOps.length, `${label} should render within viewport`).toBeGreaterThan(0);

      for (const op of rec.pathOps) {
        for (const sp of op.subpaths) {
          for (const [x, y] of sp.pts) {
            expect(Number.isFinite(x) && Number.isFinite(y), `${label} vertex finite`).toBe(true);
            expect(x, `${label} vertex x >= 0`).toBeGreaterThanOrEqual(0);
            expect(x, `${label} vertex x <= ${w}`).toBeLessThanOrEqual(w);
            expect(y, `${label} vertex y >= 0`).toBeGreaterThanOrEqual(0);
            expect(y, `${label} vertex y <= ${h}`).toBeLessThanOrEqual(h);
          }
        }
        expect(op.strokeBounds.minX, `${label} op strokeBounds.minX >= 0`).toBeGreaterThanOrEqual(0);
        expect(op.strokeBounds.maxX, `${label} op strokeBounds.maxX <= ${w}`).toBeLessThanOrEqual(w);
        expect(op.strokeBounds.minY, `${label} op strokeBounds.minY >= 0`).toBeGreaterThanOrEqual(0);
        expect(op.strokeBounds.maxY, `${label} op strokeBounds.maxY <= ${h}`).toBeLessThanOrEqual(h);
      }

      const overall = rec.getOverallStrokeBounds();
      expect(overall.minX, `${label} overall minX >= 0`).toBeGreaterThanOrEqual(0);
      expect(overall.maxX, `${label} overall maxX <= ${w}`).toBeLessThanOrEqual(w);
      expect(overall.minY, `${label} overall minY >= 0`).toBeGreaterThanOrEqual(0);
      expect(overall.maxY, `${label} overall maxY <= ${h}`).toBeLessThanOrEqual(h);

      for (const [tx, ty] of rec.textPoints) {
        expect(Number.isFinite(tx) && Number.isFinite(ty), `${label} text point finite`).toBe(true);
        expect(tx, `${label} text x >= 0`).toBeGreaterThanOrEqual(0);
        expect(tx, `${label} text x <= ${w}`).toBeLessThanOrEqual(w);
        expect(ty, `${label} text y >= 0`).toBeGreaterThanOrEqual(0);
        expect(ty, `${label} text y <= ${h}`).toBeLessThanOrEqual(h);
      }
    };

    const viewportCases: ReadonlyArray<{ readonly w: number; readonly h: number; readonly expectDrawn: boolean }> = [
      { w: 6, h: 6, expectDrawn: true },
      { w: 1, h: 1, expectDrawn: false },
      { w: 2, h: 2, expectDrawn: false },
      { w: 3, h: 3, expectDrawn: true },
      { w: 6, h: 60, expectDrawn: true },
      { w: 60, h: 6, expectDrawn: true },
      { w: 1, h: 60, expectDrawn: false },
      { w: 60, h: 1, expectDrawn: false },
    ];

    for (const { w, h, expectDrawn } of viewportCases) {
      // 1. drawExploreAlert across Normal/Boss, reducedMotion, floors, and edge/out-of-viewport enemy coords
      for (const isBoss of [false, true]) {
        for (const reducedMotion of [false, true]) {
          for (const floor of [undefined, 1, 5] as const) {
            for (const [ex, ey] of [
              [w * 0.5, h * 0.5],
              [0, 0],
              [w, h],
              [-40, 200],
            ] as const) {
              const rec = renderNormalAlert(floor, {
                width: w,
                height: h,
                enemyX: ex,
                enemyY: ey,
                isBoss,
                reducedMotion,
              });
              assertStrictlyInViewport(
                rec,
                w,
                h,
                `alert ${w}x${h} boss=${isBoss} red=${reducedMotion} F${String(floor)} (${ex},${ey})`,
                expectDrawn,
              );
            }
          }
        }
      }

      // 2. drawOverlay ('arrive' -> drawArriveBanner) across Normal/Boss, with & without subtitle, peak scale & settled scale
      for (const isBoss of [false, true]) {
        for (const reducedMotion of [false, true]) {
          for (const enemyName of ['苔蚀幼傀', ''] as const) {
            for (const floor of [undefined, 1, 5] as const) {
              const arriveTimes = reducedMotion
                ? [0.45]
                : isBoss
                  ? [0.9, 1.1] // 0.90s = early peak scale > 1, 1.10s = settled scale = 1
                  : [0.58, 0.72];
              for (const elapsedSec of arriveTimes) {
                const dir = new BattleEntranceDirector();
                dir.start(makeStartOptions({ isBoss, reducedMotion, floor, enemyName }));
                dir.update(elapsedSec);
                expect(dir.getSnapshot().phase).toBe('arrive');
                expect(dir.getSnapshot().bannerAlpha).toBeGreaterThan(0.01);

                const rec = createAlertRecorder();
                dir.drawOverlay(rec.ctx, w, h);
                assertStrictlyInViewport(
                  rec,
                  w,
                  h,
                  `arrive ${w}x${h} boss=${isBoss} red=${reducedMotion} sub=${enemyName.length > 0} F${String(floor)} t=${elapsedSec}`,
                  expectDrawn,
                );
              }
            }
          }
        }
      }
    }
  });
});
