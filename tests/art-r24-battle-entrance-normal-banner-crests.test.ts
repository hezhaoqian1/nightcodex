import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  BattleEntranceDirector,
  getBattleEntranceFloorTheme,
  type BattleEntranceFloor,
  type BattleEntranceStartOptions,
} from '../src/render/battleEntrance';
import { VIEWPORT } from '../src/render/coords';
import { PALETTE, withAlpha } from '../src/render/palette';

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

interface RecordedBannerPathOp {
  readonly op: 'fill' | 'stroke';
  readonly geom: string;
  readonly localGeom: string;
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
  readonly worldStrokeBounds: Bounds2D;
  readonly localBounds: Bounds2D;
  readonly localStrokeBounds: Bounds2D;
  readonly localSubpaths: readonly RecordedSubpath[];
}

interface BannerRecorderOptions {
  readonly omitArc?: boolean;
  readonly throwOnArcCall?: boolean;
  readonly initialAlpha?: number;
  readonly restoreAlpha?: boolean;
  readonly recordGeom?: boolean;
  readonly measureTextImpl?: (text: string, font: string) => { readonly width: number };
}

interface BannerGeometryRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly geomOps: string[];
  readonly pathOps: RecordedBannerPathOp[];
  readonly fillStyles: unknown[];
  readonly strokeStyles: unknown[];
  readonly texts: Array<{ readonly op: 'fillText' | 'strokeText'; readonly text: string; readonly x: number; readonly y: number }>;
  readonly nonFinite: string[];
  readonly domainErrors: string[];
  readonly shadowBlurs: number[];
  readonly getArcCalls: () => number;
  readonly getFillCount: () => number;
  readonly getStrokeCount: () => number;
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
  readonly getLinearGradientCalls: () => number;
  readonly getOverallStrokeBounds: () => Bounds2D;
}

function q(n: number): string {
  return (Math.round(n * 10) / 10).toFixed(1);
}

function parseFontPx(font: string): number | null {
  const match = /(?:^|\s)(-?\d+(?:\.\d+)?)px(?:\s|\/|$)/i.exec(font);
  if (!match || match[1] === undefined) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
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

function computeExactStrokeBounds(
  subpaths: readonly RecordedSubpath[],
  effLineWidth: number,
  cap: string,
  join: string,
  ml: number,
  isFillOnly: boolean,
): Bounds2D {
  const half = isFillOnly ? 0 : effLineWidth * 0.5;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const expand = (x: number, y: number): void => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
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
            expand(px - half, py);
            expand(px + half, py);
            expand(px, py - half);
            expand(px, py + half);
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
        expand(px - half, py);
        expand(px + half, py);
        expand(px, py - half);
        expand(px, py + half);
      }
    }
  }

  return { minX, maxX, minY, maxY };
}

function createBannerRecorder(opts: BannerRecorderOptions = {}): BannerGeometryRecorder {
  const recordGeom = opts.recordGeom !== false;
  const geomOps: string[] = [];
  const pathOps: RecordedBannerPathOp[] = [];
  const fillStyles: unknown[] = [];
  const strokeStyles: unknown[] = [];
  const texts: Array<{ readonly op: 'fillText' | 'strokeText'; readonly text: string; readonly x: number; readonly y: number }> = [];
  const nonFinite: string[] = [];
  const domainErrors: string[] = [];
  const shadowBlurs: number[] = [];
  const restoreAlpha = opts.restoreAlpha ?? true;

  let saveDepth = 0;
  let minSaveDepth = 0;
  let arcCalls = 0;
  let fillCount = 0;
  let strokeCount = 0;
  let linearGradientCalls = 0;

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

  let worldCmds: string[] = [];
  let localCmds: string[] = [];
  let worldSubpaths: RecordedSubpath[] = [];
  let activeWorldSubpath: RecordedSubpath | null = null;
  let localSubpaths: RecordedSubpath[] = [];
  let activeLocalSubpath: RecordedSubpath | null = null;
  let wMinX = Number.POSITIVE_INFINITY;
  let wMaxX = Number.NEGATIVE_INFINITY;
  let wMinY = Number.POSITIVE_INFINITY;
  let wMaxY = Number.NEGATIVE_INFINITY;
  let lMinX = Number.POSITIVE_INFINITY;
  let lMaxX = Number.NEGATIVE_INFINITY;
  let lMinY = Number.POSITIVE_INFINITY;
  let lMaxY = Number.NEGATIVE_INFINITY;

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
    if (x < lMinX) lMinX = x;
    if (x > lMaxX) lMaxX = x;
    if (y < lMinY) lMinY = y;
    if (y > lMaxY) lMaxY = y;
    const pt = toWorld(x, y);
    const [wx, wy] = pt;
    if (wx < wMinX) wMinX = wx;
    if (wx > wMaxX) wMaxX = wx;
    if (wy < wMinY) wMinY = wy;
    if (wy > wMaxY) wMaxY = wy;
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
      worldCmds = [];
      localCmds = [];
      worldSubpaths = [];
      activeWorldSubpath = null;
      localSubpaths = [];
      activeLocalSubpath = null;
      wMinX = Number.POSITIVE_INFINITY;
      wMaxX = Number.NEGATIVE_INFINITY;
      wMinY = Number.POSITIVE_INFINITY;
      wMaxY = Number.NEGATIVE_INFINITY;
      lMinX = Number.POSITIVE_INFINITY;
      lMaxX = Number.NEGATIVE_INFINITY;
      lMinY = Number.POSITIVE_INFINITY;
      lMaxY = Number.NEGATIVE_INFINITY;
    },
    closePath() {
      if (recordGeom) {
        worldCmds.push('Z');
        localCmds.push('Z');
      }
      if (activeWorldSubpath !== null) activeWorldSubpath.closed = true;
      if (activeLocalSubpath !== null) activeLocalSubpath.closed = true;
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      const pt = recordPoint(x, y);
      activeWorldSubpath = { pts: [pt], closed: false };
      worldSubpaths.push(activeWorldSubpath);
      activeLocalSubpath = { pts: [[x, y]], closed: false };
      localSubpaths.push(activeLocalSubpath);
      if (recordGeom) {
        worldCmds.push(`M(${q(pt[0])},${q(pt[1])})`);
        localCmds.push(`M(${q(x)},${q(y)})`);
      }
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      const pt = recordPoint(x, y);
      if (activeWorldSubpath === null) {
        activeWorldSubpath = { pts: [pt], closed: false };
        worldSubpaths.push(activeWorldSubpath);
      } else {
        activeWorldSubpath.pts.push(pt);
      }
      if (activeLocalSubpath === null) {
        activeLocalSubpath = { pts: [[x, y]], closed: false };
        localSubpaths.push(activeLocalSubpath);
      } else {
        activeLocalSubpath.pts.push([x, y]);
      }
      if (recordGeom) {
        worldCmds.push(`L(${q(pt[0])},${q(pt[1])})`);
        localCmds.push(`L(${q(x)},${q(y)})`);
      }
    },
    fill() {
      fillCount += 1;
      fillStyles.push(fillStyle);
      const geom = `FILL:${worldCmds.join('|')}`;
      const localGeom = `FILL:${localCmds.join('|')}`;
      if (recordGeom) geomOps.push(geom);
      const worldStrokeBounds = computeExactStrokeBounds(worldSubpaths, 0, lineCap, lineJoin, miterLimit, true);
      const localStrokeBounds = computeExactStrokeBounds(localSubpaths, 0, lineCap, lineJoin, miterLimit, true);
      mergeOverall(worldStrokeBounds);
      if (recordGeom) {
        pathOps.push({
          op: 'fill',
          geom,
          localGeom,
          fillStyle,
          strokeStyle,
          globalAlpha,
          lineWidth,
          lineCap,
          lineJoin,
          miterLimit,
          scaleX: sx,
          scaleY: sy,
          worldBounds: { minX: wMinX, maxX: wMaxX, minY: wMinY, maxY: wMaxY },
          worldStrokeBounds,
          localBounds: { minX: lMinX, maxX: lMaxX, minY: lMinY, maxY: lMaxY },
          localStrokeBounds,
          localSubpaths: localSubpaths.map((sp) => ({ pts: [...sp.pts], closed: sp.closed })),
        });
      }
    },
    stroke() {
      strokeCount += 1;
      strokeStyles.push(strokeStyle);
      const geom = `STROKE:${worldCmds.join('|')}`;
      const localGeom = `STROKE:${localCmds.join('|')}`;
      if (recordGeom) geomOps.push(geom);
      const effScale = Math.max(Math.abs(sx), Math.abs(sy));
      const worldStrokeBounds = computeExactStrokeBounds(
        worldSubpaths,
        lineWidth * effScale,
        lineCap,
        lineJoin,
        miterLimit,
        false,
      );
      const localStrokeBounds = computeExactStrokeBounds(
        localSubpaths,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        false,
      );
      mergeOverall(worldStrokeBounds);
      if (recordGeom) {
        pathOps.push({
          op: 'stroke',
          geom,
          localGeom,
          fillStyle,
          strokeStyle,
          globalAlpha,
          lineWidth,
          lineCap,
          lineJoin,
          miterLimit,
          scaleX: sx,
          scaleY: sy,
          worldBounds: { minX: wMinX, maxX: wMaxX, minY: wMinY, maxY: wMaxY },
          worldStrokeBounds,
          localBounds: { minX: lMinX, maxX: lMaxX, minY: lMinY, maxY: lMaxY },
          localStrokeBounds,
          localSubpaths: localSubpaths.map((sp) => ({ pts: [...sp.pts], closed: sp.closed })),
        });
      }
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      fillStyles.push(fillStyle);
      if (recordGeom) geomOps.push(`RECT(${q(x)},${q(y)},${q(w)},${q(h)})`);
    },
    fillText(text: string, x: number, y: number, maxWidth?: number) {
      checkFinite('fillText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      if (recordGeom) texts.push({ op: 'fillText', text, x, y });
    },
    strokeText(text: string, x: number, y: number, maxWidth?: number) {
      checkFinite('strokeText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      if (recordGeom) texts.push({ op: 'strokeText', text, x, y });
    },
    measureText(text: string) {
      if (opts.measureTextImpl) return opts.measureTextImpl(text, font);
      const px = parseFontPx(font) ?? VIEWPORT.minFontPx;
      return { width: text.length * px * 0.65 };
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      linearGradientCalls += 1;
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
        throw new Error('hostile arc boom');
      }
      let delta = endAngle - startAngle;
      if (ccw === true) {
        if (delta >= 0) delta -= Math.PI * 2;
      } else if (delta <= 0) {
        delta += Math.PI * 2;
      }
      const samples = 16;
      for (let i = 0; i <= samples; i += 1) {
        const a = startAngle + (delta * i) / samples;
        const lx = x + Math.cos(a) * radius;
        const ly = y + Math.sin(a) * radius;
        const wpt = recordPoint(lx, ly);
        if (i === 0 && activeWorldSubpath === null) {
          activeWorldSubpath = { pts: [wpt], closed: false };
          worldSubpaths.push(activeWorldSubpath);
          activeLocalSubpath = { pts: [[lx, ly]], closed: false };
          localSubpaths.push(activeLocalSubpath);
        } else {
          if (activeWorldSubpath === null) {
            activeWorldSubpath = { pts: [wpt], closed: false };
            worldSubpaths.push(activeWorldSubpath);
          } else {
            activeWorldSubpath.pts.push(wpt);
          }
          if (activeLocalSubpath === null) {
            activeLocalSubpath = { pts: [[lx, ly]], closed: false };
            localSubpaths.push(activeLocalSubpath);
          } else {
            activeLocalSubpath.pts.push([lx, ly]);
          }
        }
      }
      if (recordGeom) {
        const [wx, wy] = toWorld(x, y);
        worldCmds.push(
          `A(${q(wx)},${q(wy)},${q(radius * Math.abs(sx))},${q(startAngle)},${q(endAngle)},${ccw === true ? 1 : 0})`,
        );
        localCmds.push(
          `A(${q(x)},${q(y)},${q(radius)},${q(startAngle)},${q(endAngle)},${ccw === true ? 1 : 0})`,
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
    texts,
    nonFinite,
    domainErrors,
    shadowBlurs,
    getArcCalls: () => arcCalls,
    getFillCount: () => fillCount,
    getStrokeCount: () => strokeCount,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getLinearGradientCalls: () => linearGradientCalls,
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
    enemyName: '苔蚀灵',
    roundLabel: '第 1 回合',
    seed: 20261224,
    ...overrides,
  };
}

function renderArriveBanner(
  opts: Partial<BattleEntranceStartOptions>,
  vpW: number,
  vpH: number,
  advanceSec?: number,
  recOpts?: BannerRecorderOptions,
): BannerGeometryRecorder {
  const isBoss = opts.isBoss === true;
  const reduced = opts.reducedMotion === true;
  const dir = new BattleEntranceDirector();
  dir.start(makeStartOptions(opts));
  dir.update(advanceSec ?? (reduced ? 0.45 : isBoss ? 1.1 : 0.72));
  expect(dir.getSnapshot().phase).toBe('arrive');
  expect(dir.getSnapshot().bannerAlpha).toBeGreaterThan(0.5);
  const rec = createBannerRecorder(recOpts);
  dir.drawOverlay(rec.ctx, vpW, vpH);
  return rec;
}

/**
 * Extracts tablet geometry metrics (halfW, halfH) and ALL path ops emitted after the recessed
 * inner hairline border (i.e. divider / top-rail crest ops) with ZERO interior bounding-box
 * pre-filtering, so overflowing crest geometry can never be silently dropped before bounds checks.
 * When `isBoss` is true, excludes only the exterior Boss sovereign crown seated atop `-halfH`.
 */
function extractInteriorOps(
  rec: BannerGeometryRecorder,
  isBoss = false,
): {
  readonly halfW: number;
  readonly halfH: number;
  readonly innerHairline: RecordedBannerPathOp;
  readonly interiorOps: readonly RecordedBannerPathOp[];
} {
  // Identify outer tablet rim stroke (symmetric horizontally around x=0 with width >= 110 and bottom edge halfH >= 25;
  // note legacy inline Boss crown extends only upward in -Y, so localBounds.maxY is always exact halfH).
  const outerRimIdx = rec.pathOps.findIndex(
    (o) =>
      o.op === 'stroke' &&
      o.localBounds.maxX - o.localBounds.minX >= 110 &&
      o.localBounds.maxY >= 25 &&
      Math.abs(o.localBounds.minX + o.localBounds.maxX) < 1,
  );
  expect(outerRimIdx, 'outer tablet rim stroke must exist').toBeGreaterThanOrEqual(0);
  const outerRim = rec.pathOps[outerRimIdx]!;
  const halfW = (outerRim.localBounds.maxX - outerRim.localBounds.minX) * 0.5;
  const halfH = outerRim.localBounds.maxY;

  const innerHairlineIdx = rec.pathOps.findIndex(
    (o, idx) =>
      idx > outerRimIdx &&
      o.op === 'stroke' &&
      Math.abs(o.localBounds.minX - (-halfW + 4)) < 1 &&
      Math.abs(o.localBounds.maxX - (halfW - 4)) < 1 &&
      Math.abs(o.localBounds.maxY - (halfH - 4)) < 1,
  );
  expect(innerHairlineIdx, 'inner hairline stroke must immediately follow outer rim').toBe(
    outerRimIdx + 1,
  );

  const innerHairline = rec.pathOps[innerHairlineIdx]!;
  const postHairlineOps = rec.pathOps.slice(innerHairlineIdx + 1);
  const interiorOps = isBoss
    ? postHairlineOps.filter((o) => o.localBounds.maxY > -halfH + 0.5)
    : postHairlineOps;
  return { halfW, halfH, innerHairline, interiorOps };
}

describe('Stage 7 R24A — Normal Arrive Banner 1F–5F Interior Divider & Top-Rail Micro-Crests', () => {
  const floors: readonly BattleEntranceFloor[] = [1, 2, 3, 4, 5];

  it('renders 10/10 pairwise monochrome-distinct 1F–5F interior divider/top-rail crests for BOTH hasSubtitle=true and hasSubtitle=false on desktop 1280x720 AND mobile 360x640 (including studless flankLen<=8 mobile!)', () => {
    // 1. Desktop 1280x720 + Mobile 360x640 (settled & studless peak/wide-subtitle where flankLen <= 8)
    const viewportCases: ReadonlyArray<{
      readonly label: string;
      readonly vpW: number;
      readonly vpH: number;
      readonly advanceSec: number;
      readonly expectFlankAbsent: boolean;
      readonly measureTextImpl?: (text: string, font: string) => { readonly width: number };
    }> = [
      { label: 'desktop 1280x720', vpW: VIEWPORT.width, vpH: VIEWPORT.height, advanceSec: 0.72, expectFlankAbsent: false },
      { label: 'mobile 360x640 settled', vpW: 360, vpH: 640, advanceSec: 0.72, expectFlankAbsent: false },
      {
        label: 'mobile 360x640 studless (flankLen<=8)',
        vpW: 360,
        vpH: 640,
        advanceSec: 0.59, // peak arrival scale ~1.12 + wide text -> availFlank <= 8 -> flanks strictly skipped!
        expectFlankAbsent: true,
        measureTextImpl: () => ({ width: 204 }),
      },
      {
        label: 'compact mobile 320x480 studless (flankLen<=8)',
        vpW: 320,
        vpH: 480,
        advanceSec: 0.59,
        expectFlankAbsent: true,
      },
    ];

    for (const hasSubtitle of [true, false]) {
      for (const vc of viewportCases) {
        const interiorSigByFloor = new Map<BattleEntranceFloor, string>();
        const fullSigByFloor = new Map<BattleEntranceFloor, string>();
        let floor4InteriorArcs = 0;
        let floor5TotalArcs = 0;

        for (const floor of floors) {
          const theme = getBattleEntranceFloorTheme(floor);
          const rec = renderArriveBanner(
            {
              isBoss: false,
              floor,
              enemyName: hasSubtitle ? '渊廊哨灵' : '',
              roundLabel: '第 1 回合',
            },
            vc.vpW,
            vc.vpH,
            vc.advanceSec,
            vc.measureTextImpl ? { measureTextImpl: vc.measureTextImpl } : undefined,
          );

          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getMinSaveDepth()).toBe(0);
          expect(rec.nonFinite).toEqual([]);
          expect(rec.domainErrors).toEqual([]);
          expect(rec.shadowBlurs).toEqual([]);

          const { halfW, interiorOps } = extractInteriorOps(rec);
          expect(
            interiorOps.length,
            `${vc.label} hasSubtitle=${String(hasSubtitle)} F${floor}: must draw interior crest ops`,
          ).toBeGreaterThanOrEqual(2);

          if (vc.expectFlankAbsent) {
            // Confirm flanking lines/studs/motifs are genuinely absent (nothing outside tablet bounds ±(halfW + 5))
            const exteriorOps = rec.pathOps.filter(
              (o) => o.localBounds.minX < -halfW - 4 || o.localBounds.maxX > halfW + 4,
            );
            expect(
              exteriorOps,
              `${vc.label} hasSubtitle=${String(hasSubtitle)} F${floor}: flank motifs must be skipped`,
            ).toEqual([]);
          }

          // Strict palette discipline: interior crest ops use ONLY bannerDividerStroke, bannerSecondaryRim, PALETTE.inkDeep
          const allowedInteriorStyles = new Set<unknown>([
            theme.bannerDividerStroke,
            theme.bannerSecondaryRim,
            PALETTE.inkDeep,
          ]);
          for (const op of interiorOps) {
            if (op.op === 'fill') {
              expect(
                allowedInteriorStyles.has(op.fillStyle),
                `${vc.label} F${floor} interior fill uses disallowed style: ${String(op.fillStyle)}`,
              ).toBe(true);
              expect(isPureBlackOrWhite(op.fillStyle)).toBe(false);
            } else {
              expect(
                allowedInteriorStyles.has(op.strokeStyle),
                `${vc.label} F${floor} interior stroke uses disallowed style: ${String(op.strokeStyle)}`,
              ).toBe(true);
              expect(isPureBlackOrWhite(op.strokeStyle)).toBe(false);
            }
          }

          if (floor === 4) {
            floor4InteriorArcs = rec.getArcCalls();
          }
          if (floor === 5) {
            floor5TotalArcs = rec.getArcCalls();
          }

          interiorSigByFloor.set(floor, interiorOps.map((o) => o.localGeom).join('\n'));
          fullSigByFloor.set(floor, rec.geomOps.join('\n'));
        }

        // Verify ALL 10 unordered pairs (i < j) among 1F..5F have distinct interior pure geometry!
        let interiorDistinctPairs = 0;
        let fullDistinctPairs = 0;
        for (let i = 0; i < floors.length; i += 1) {
          for (let j = i + 1; j < floors.length; j += 1) {
            const fA = floors[i]!;
            const fB = floors[j]!;
            expect(
              interiorSigByFloor.get(fA),
              `${vc.label} hasSubtitle=${String(hasSubtitle)}: interior crest F${fA} vs F${fB} must differ in monochrome geometry`,
            ).not.toBe(interiorSigByFloor.get(fB));
            interiorDistinctPairs += 1;

            expect(
              fullSigByFloor.get(fA),
              `${vc.label} hasSubtitle=${String(hasSubtitle)}: full banner F${fA} vs F${fB} must differ in monochrome geometry`,
            ).not.toBe(fullSigByFloor.get(fB));
            fullDistinctPairs += 1;
          }
        }
        expect(interiorDistinctPairs).toBe(10);
        expect(fullDistinctPairs).toBe(10);

        // 4F aqueduct stays strictly arc-free (chevron + diamond), 5F bell_gallery emits arc() even when flanks are skipped!
        expect(floor4InteriorArcs, `${vc.label} hasSubtitle=${String(hasSubtitle)}: 4F must have 0 arc calls`).toBe(0);
        expect(
          floor5TotalArcs,
          `${vc.label} hasSubtitle=${String(hasSubtitle)}: 5F bell crest must use traceArcSafe -> arc()`,
        ).toBeGreaterThan(0);
      }
    }
  });

  it('keeps 10/10 pairwise monochrome distinctness on studless mobile 360x640 even when ctx.arc is omitted or throws (5F polyline fallback)', () => {
    for (const hasSubtitle of [true, false]) {
      for (const recOpts of [{ omitArc: true }, { throwOnArcCall: true }] as const) {
        const label = 'omitArc' in recOpts ? 'omitArc' : 'throwOnArcCall';
        const sigs = new Map<BattleEntranceFloor, string>();
        for (const floor of floors) {
          const rec = renderArriveBanner(
            { isBoss: false, floor, enemyName: hasSubtitle ? '钟廊卫灵' : '' },
            360,
            640,
            0.59,
            { ...recOpts, measureTextImpl: () => ({ width: 204 }) },
          );
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.nonFinite).toEqual([]);
          expect(rec.domainErrors).toEqual([]);
          const { interiorOps } = extractInteriorOps(rec);
          expect(interiorOps.length).toBeGreaterThanOrEqual(2);
          sigs.set(floor, interiorOps.map((o) => o.localGeom).join('\n'));
        }
        expect(
          new Set(sigs.values()).size,
          `${label} hasSubtitle=${String(hasSubtitle)}: all 5 floors distinct under arc fallback`,
        ).toBe(5);
      }
    }
  });

  it('preserves Boss (isBoss=true) and legacy (floor=undefined) arrive banners 100% unchanged and maintains Boss visual dominance', () => {
    // 1. Legacy Normal (floor: undefined): plain flat divider line (subtitled) or zero interior ops (subtitle-less)
    for (const hasSubtitle of [true, false]) {
      const desktopRec = renderArriveBanner(
        { isBoss: false, floor: undefined, enemyName: hasSubtitle ? '苔蚀灵' : '' },
        VIEWPORT.width,
        VIEWPORT.height,
      );
      expect(desktopRec.getSaveDepth()).toBe(0);
      expect(desktopRec.getFillCount()).toBe(4);
      expect(desktopRec.getStrokeCount()).toBe(hasSubtitle ? 7 : 6);
      expect(desktopRec.getArcCalls()).toBe(0);

      const { interiorOps } = extractInteriorOps(desktopRec);
      if (hasSubtitle) {
        expect(interiorOps).toHaveLength(1);
        expect(interiorOps[0]!.op).toBe('stroke');
        expect(interiorOps[0]!.strokeStyle).toBe(withAlpha(PALETTE.jadeMid, 0.55));
        expect(interiorOps[0]!.localSubpaths).toHaveLength(1);
        expect(interiorOps[0]!.localSubpaths[0]!.pts).toHaveLength(2);
      } else {
        expect(interiorOps).toHaveLength(0);
      }

      // Studless mobile legacy normal
      const mobRec = renderArriveBanner(
        { isBoss: false, floor: undefined, enemyName: hasSubtitle ? '苔蚀灵' : '' },
        360,
        640,
        0.59,
        { measureTextImpl: () => ({ width: 204 }) },
      );
      expect(mobRec.getFillCount()).toBe(2);
      expect(mobRec.getStrokeCount()).toBe(hasSubtitle ? 3 : 2);
      expect(extractInteriorOps(mobRec).interiorOps).toHaveLength(hasSubtitle ? 1 : 0);
    }

    // 2. Boss (floor: undefined and floor: 1..5): exact Boss divider/top-rail structure untouched + Boss crown strictly dominates Normal
    for (const floor of [undefined, 1, 2, 3, 4, 5] as const) {
      for (const hasSubtitle of [true, false]) {
        const bossRec = renderArriveBanner(
          {
            isBoss: true,
            floor,
            enemyName: hasSubtitle ? '镇碑兽尊' : '',
            roundLabel: '镇守遭遇 · 第 1 回合',
          },
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(bossRec.getSaveDepth()).toBe(0);
        expect(bossRec.nonFinite).toEqual([]);

        const { interiorOps: bossInterior } = extractInteriorOps(bossRec, true);
        if (floor === undefined) {
          expect(bossRec.getFillCount()).toBe(4);
          expect(bossRec.getStrokeCount()).toBe(hasSubtitle ? 7 : 6);
          expect(bossInterior).toHaveLength(hasSubtitle ? 1 : 0);
        } else {
          const theme = getBattleEntranceFloorTheme(floor);
          // Boss interior has exact sovereign structure:
          // subtitled: 2 strokes (crimson wings + floor ticks) + 2 diamond fills (inkDeep + bannerSecondaryRim) = 4 ops
          // subtitle-less: 1 stroke (floor ticks) + 2 diamond fills (inkDeep + bannerSecondaryRim) = 3 ops
          expect(bossInterior).toHaveLength(hasSubtitle ? 4 : 3);
          const bossFills = bossInterior.filter((o) => o.op === 'fill');
          expect(bossFills).toHaveLength(2);
          expect(bossFills[0]!.fillStyle).toBe(PALETTE.inkDeep);
          expect(bossFills[1]!.fillStyle).toBe(theme.bannerSecondaryRim);
        }

        // Boss hierarchy: Boss sovereign crown extends strictly above Normal tablet upper edge
        const normRec = renderArriveBanner(
          {
            isBoss: false,
            floor,
            enemyName: hasSubtitle ? '镇碑兽尊' : '',
            roundLabel: '第 1 回合',
          },
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(bossRec.getOverallStrokeBounds().minY).toBeLessThan(
          normRec.getOverallStrokeBounds().minY - 8,
        );
      }
    }
  });

  it('enforces strict tablet-interior bounds [-halfW+8, +halfW-8] x [-halfH+5, +halfH-5], vertical text-band clearance, tiny 6x6/1x1 safe skip, and extreme aspect viewport containment', () => {
    const viewports: ReadonlyArray<readonly [number, number]> = [
      [VIEWPORT.width, VIEWPORT.height],
      [360, 640],
      [320, 480],
      [800, 450],
      [100, 100],
    ];
    const expectedInteriorOpCountByFloor: Readonly<Record<BattleEntranceFloor, number>> = {
      1: 4, // split/rail stroke + lantern diamond fill + lantern diamond stroke + eaves cap stroke
      2: 2, // split/rail stroke + twin stele pillars & stepped notched lintel stroke
      3: 4, // split/rail stroke + chamfered bronze seal fill + seal stroke + centered micro-square fill
      4: 3, // split/rail stroke + twin-arch culvert chevron stroke + water-drop diamond fill
      5: 3, // split/rail stroke + downward bronze bell rim arc/flare stroke + clapper diamond fill
    };

    for (const [vpW, vpH] of viewports) {
      for (const hasSubtitle of [true, false]) {
        for (const floor of floors) {
          for (const advanceSec of [0.59, 0.72]) {
            const rec = renderArriveBanner(
              { isBoss: false, floor, enemyName: hasSubtitle ? '蚀苔幼傀' : '' },
              vpW,
              vpH,
              advanceSec,
            );
            expect(rec.getSaveDepth()).toBe(0);
            expect(rec.getMinSaveDepth()).toBe(0);
            expect(rec.nonFinite).toEqual([]);
            expect(rec.domainErrors).toEqual([]);

            // Overall world stroke bounds strictly inside [0, vpW] x [0, vpH]
            const wb = rec.getOverallStrokeBounds();
            expect(wb.minX, `${vpW}x${vpH} F${floor} sub=${hasSubtitle} minX`).toBeGreaterThanOrEqual(0);
            expect(wb.maxX, `${vpW}x${vpH} F${floor} sub=${hasSubtitle} maxX`).toBeLessThanOrEqual(vpW);
            expect(wb.minY, `${vpW}x${vpH} F${floor} sub=${hasSubtitle} minY`).toBeGreaterThanOrEqual(0);
            expect(wb.maxY, `${vpW}x${vpH} F${floor} sub=${hasSubtitle} maxY`).toBeLessThanOrEqual(vpH);

            const { halfW, halfH, innerHairline, interiorOps } = extractInteriorOps(rec);
            expect(
              interiorOps.length,
              `${vpW}x${vpH} F${floor} sub=${hasSubtitle}: exact post-hairline op count`,
            ).toBe(expectedInteriorOpCountByFloor[floor]);

            const worldHairlineMaxY =
              innerHairline.worldBounds.minY +
              innerHairline.lineWidth * 0.5 * Math.abs(innerHairline.scaleY);

            for (const op of interiorOps) {
              const sb = op.localStrokeBounds;
              // Strictly inside inner tablet frame [-halfW + 8, +halfW - 8] x [-halfH + 5, +halfH - 5]
              expect(
                sb.minX,
                `${vpW}x${vpH} F${floor} sub=${hasSubtitle} local minX inside -halfW+8`,
              ).toBeGreaterThanOrEqual(-halfW + 8);
              expect(
                sb.maxX,
                `${vpW}x${vpH} F${floor} sub=${hasSubtitle} local maxX inside +halfW-8`,
              ).toBeLessThanOrEqual(halfW - 8);
              expect(
                sb.minY,
                `${vpW}x${vpH} F${floor} sub=${hasSubtitle} local minY inside -halfH+5`,
              ).toBeGreaterThanOrEqual(-halfH + 5);
              expect(
                sb.maxY,
                `${vpW}x${vpH} F${floor} sub=${hasSubtitle} local maxY inside +halfH-5`,
              ).toBeLessThanOrEqual(halfH - 5);

              if (hasSubtitle) {
                // Subtitle divider crest strictly inside y in [1.5, 10.5] (never touches titleY=-13 or subtitleY=22)
                expect(
                  sb.minY,
                  `${vpW}x${vpH} F${floor} divider minY >= 1.5`,
                ).toBeGreaterThanOrEqual(1.5);
                expect(
                  sb.maxY,
                  `${vpW}x${vpH} F${floor} divider maxY <= 10.5`,
                ).toBeLessThanOrEqual(10.5);
              } else {
                // Subtitle-less top-rail crest strictly below inner hairline (-24.45) with >= 1.0px AA margin
                // and strictly above title band (title at y=1, 24px outline top ~ -13.1)
                expect(
                  sb.minY,
                  `${vpW}x${vpH} F${floor} top-rail minY clears inner hairline (-24.45) by >= 1.0px AA margin`,
                ).toBeGreaterThanOrEqual(-halfH + 5.55);
                expect(
                  sb.maxY,
                  `${vpW}x${vpH} F${floor} top-rail maxY clears title outline (-13.1)`,
                ).toBeLessThan(-14.0);
                if (vpW >= 320) {
                  const worldCrestMinY = op.worldStrokeBounds.minY;
                  expect(
                    Math.floor(worldCrestMinY),
                    `${vpW}x${vpH} t=${advanceSec} F${floor} top-rail world pixel row (${worldCrestMinY.toFixed(2)}) must be strictly below inner hairline row (${worldHairlineMaxY.toFixed(2)})`,
                  ).toBeGreaterThan(Math.floor(worldHairlineMaxY));
                }
              }
            }
          }
        }
      }
    }

    // Tiny viewports 6x6 and 1x1 safely skip micro-crest without throwing, leaking saveDepth, or overflowing [0, w] x [0, h]
    for (const [tinyW, tinyH] of [
      [1, 1],
      [6, 6],
    ] as const) {
      for (const hasSubtitle of [true, false]) {
        for (const floor of floors) {
          const rec = renderArriveBanner(
            { isBoss: false, floor, enemyName: hasSubtitle ? '微灵' : '' },
            tinyW,
            tinyH,
          );
          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getMinSaveDepth()).toBe(0);
          expect(rec.nonFinite).toEqual([]);
          expect(rec.domainErrors).toEqual([]);
          if (tinyW === 1) {
            expect(rec.pathOps).toHaveLength(0);
          } else {
            const wb = rec.getOverallStrokeBounds();
            if (Number.isFinite(wb.minX)) {
              expect(wb.minX).toBeGreaterThanOrEqual(0);
              expect(wb.maxX).toBeLessThanOrEqual(tinyW);
              expect(wb.minY).toBeGreaterThanOrEqual(0);
              expect(wb.maxY).toBeLessThanOrEqual(tinyH);
            }
            // Micro-crest skipped on 6x6 -> 0 arc calls on 5F, plain divider or empty interior
            expect(rec.getArcCalls()).toBe(0);
            const { interiorOps } = extractInteriorOps(rec);
            expect(interiorOps).toHaveLength(hasSubtitle ? 1 : 0);
          }
        }
      }
    }
  });

  it('keeps subtitle-less 1F–5F top-rail crest world pixel rows strictly disjoint from inner hairline across 1280x720, 360x640, and 320x480', () => {
    const targetViewports: ReadonlyArray<readonly [number, number]> = [
      [VIEWPORT.width, VIEWPORT.height],
      [360, 640],
      [320, 480],
    ];
    for (const advanceSec of [0.72, 0.59]) {
      for (const [vpW, vpH] of targetViewports) {
        for (const floor of floors) {
          const rec = renderArriveBanner(
            { isBoss: false, floor, enemyName: '' },
            vpW,
            vpH,
            advanceSec,
          );
          const { innerHairline, interiorOps } = extractInteriorOps(rec);
          const worldHairlineMaxY =
            innerHairline.worldBounds.minY +
            innerHairline.lineWidth * 0.5 * Math.abs(innerHairline.scaleY);
          expect(interiorOps.length).toBeGreaterThanOrEqual(2);
          for (const op of interiorOps) {
            const worldCrestMinY = op.worldStrokeBounds.minY;
            expect(
              Math.floor(worldCrestMinY),
              `${vpW}x${vpH} t=${advanceSec} F${floor} top-rail crest minY (${worldCrestMinY.toFixed(4)}) must occupy a strictly lower world pixel row than inner hairline bottom (${worldHairlineMaxY.toFixed(4)})`,
            ).toBeGreaterThan(Math.floor(worldHairlineMaxY));
          }
        }
      }
    }
  });

  it('produces zero runtime withAlpha/Map.set/toFixed churn, survives hostile throwing ctx mocks with saveDepth === 0, and obeys all static redlines', async () => {
    // 1. Static source redlines
    const rawSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/render/battleEntrance.ts'),
      'utf8',
    );
    expect(rawSrc).not.toMatch(/shadowBlur/i);
    const codeOnly = stripComments(rawSrc);
    expect(codeOnly).not.toContain('Math.random');
    expect(codeOnly).not.toMatch(/#(?:000000|ffffff|000|fff)\b/i);
    expect(codeOnly).not.toMatch(/setLineDash\s*\(\s*\[/);
    const runtimeStart = codeOnly.indexOf('function getCachedBannerBgGradient(');
    expect(runtimeStart).toBeGreaterThan(0);
    expect(codeOnly.slice(runtimeStart)).not.toMatch(/\bwithAlpha\s*\(/);

    // 2. Zero Map.set / Map.delete / toFixed / dynamic rgba churn across 200+ normal arrive frames
    vi.resetModules();
    const freshMod = await import('../src/render/battleEntrance');
    const FreshDirector = freshMod.BattleEntranceDirector;
    const rec = createBannerRecorder({ recordGeom: false });
    const warmDir = new FreshDirector();
    warmDir.prewarm(rec.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(rec.getLinearGradientCalls()).toBe(2);

    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');
    const rgbaPass1 = new Set<string>();
    const rgbaPass2 = new Set<string>();

    try {
      const dir = new FreshDirector();
      let renderedFrames = 0;
      for (let pass = 0; pass < 2; pass += 1) {
        const target = pass === 0 ? rgbaPass1 : rgbaPass2;
        for (const hasSubtitle of [true, false]) {
          for (const floor of floors) {
            for (const [vpW, vpH] of [
              [VIEWPORT.width, VIEWPORT.height],
              [360, 640],
            ] as const) {
              dir.start(
                makeStartOptions({
                  isBoss: false,
                  floor,
                  enemyName: hasSubtitle ? '蚀廊卫' : '',
                  seed: 9000 + pass * 100 + floor,
                }),
              );
              dir.update(0.57);
              for (let f = 0; f < 8 && dir.isActive(); f += 1) {
                dir.update(0.035);
                const f0 = rec.fillStyles.length;
                const s0 = rec.strokeStyles.length;
                dir.drawOverlay(rec.ctx, vpW, vpH);
                for (let k = f0; k < rec.fillStyles.length; k += 1) {
                  const st = rec.fillStyles[k];
                  if (typeof st === 'string' && st.startsWith('rgba(')) target.add(st);
                }
                for (let k = s0; k < rec.strokeStyles.length; k += 1) {
                  const st = rec.strokeStyles[k];
                  if (typeof st === 'string' && st.startsWith('rgba(')) target.add(st);
                }
                if (rec.fillStyles.length + rec.strokeStyles.length > f0 + s0) {
                  renderedFrames += 1;
                }
              }
            }
          }
        }
      }
      expect(renderedFrames).toBeGreaterThanOrEqual(200);
      expect(rec.getLinearGradientCalls()).toBe(2);
      expect(mapSetSpy).not.toHaveBeenCalled();
      expect(mapDeleteSpy).not.toHaveBeenCalled();
      expect(toFixedSpy).not.toHaveBeenCalled();
      for (const s of rgbaPass2) {
        expect(rgbaPass1.has(s), `Dynamic rgba churn detected: ${s}`).toBe(true);
      }
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.domainErrors).toEqual([]);
    } finally {
      mapSetSpy.mockRestore();
      mapDeleteSpy.mockRestore();
      toFixedSpy.mockRestore();
    }

    // 3. Hostile throwing ctx getters/setters across all 5 floors (subtitled + subtitle-less)
    const hostileProps = [
      'globalAlpha',
      'lineCap',
      'lineJoin',
      'miterLimit',
      'font',
      'textAlign',
      'textBaseline',
      'setLineDash',
      'arc',
    ] as const;

    for (const mode of ['throwGet', 'throwSet', 'throwBoth'] as const) {
      const hostileRec = createBannerRecorder();
      for (const prop of hostileProps) {
        let backing: unknown = (hostileRec.ctx as unknown as Record<string, unknown>)[prop];
        delete (hostileRec.ctx as unknown as Record<string, unknown>)[prop];
        Object.defineProperty(hostileRec.ctx, prop, {
          get() {
            if (mode === 'throwGet' || mode === 'throwBoth') {
              throw new Error(`hostile ${prop} get`);
            }
            return backing;
          },
          set(v: unknown) {
            if (mode === 'throwSet' || mode === 'throwBoth') {
              throw new Error(`hostile ${prop} set`);
            }
            backing = v;
          },
          configurable: true,
        });
      }

      for (const hasSubtitle of [true, false]) {
        for (const floor of floors) {
          const dir = new BattleEntranceDirector();
          dir.start(
            makeStartOptions({
              isBoss: false,
              floor,
              enemyName: hasSubtitle ? '回廊灵' : '',
            }),
          );
          dir.update(0.72);
          expect(
            () => dir.drawOverlay(hostileRec.ctx, 360, 640),
            `hostile (${mode}) F${floor} sub=${String(hasSubtitle)}`,
          ).not.toThrow();
        }
      }
      expect(hostileRec.getSaveDepth(), `hostile (${mode}) saveDepth`).toBe(0);
      expect(hostileRec.getMinSaveDepth(), `hostile (${mode}) minSaveDepth`).toBe(0);
      expect(hostileRec.nonFinite, `hostile (${mode}) nonFinite`).toEqual([]);
      expect(hostileRec.domainErrors, `hostile (${mode}) domainErrors`).toEqual([]);
      expect(hostileRec.getStrokeCount(), `hostile (${mode}) strokes`).toBeGreaterThan(20);
    }
  });
});
