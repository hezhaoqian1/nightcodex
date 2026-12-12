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
  readonly vertexCount: number;
  readonly vertices: readonly (readonly [number, number])[];
  readonly fillStyle: unknown;
  readonly strokeStyle: unknown;
  readonly globalAlpha: number;
  readonly lineWidth: number;
  readonly lineCap: string;
  readonly lineJoin: string;
  readonly miterLimit: number;
  readonly bounds: Bounds2D;
  readonly strokeBounds: Bounds2D;
}

interface RecordedRectOp {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly fillStyle: unknown;
  readonly globalAlpha: number;
}

interface WipeRecorderOptions {
  readonly omitArc?: boolean;
  readonly throwOnArcCall?: boolean;
  readonly initialAlpha?: number;
  readonly recordGeom?: boolean;
}

interface WipeGeometryRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly geomOps: string[];
  readonly pathOps: RecordedPathOp[];
  readonly rectOps: RecordedRectOp[];
  readonly fillStyles: unknown[];
  readonly strokeStyles: unknown[];
  readonly nonFinite: string[];
  readonly domainErrors: string[];
  readonly shadowBlurs: number[];
  readonly getArcCalls: () => number;
  readonly getFillCount: () => number;
  readonly getStrokeCount: () => number;
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
  readonly getLinearGradientCalls: () => number;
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

function createWipeRecorder(opts: WipeRecorderOptions = {}): WipeGeometryRecorder {
  const recordGeom = opts.recordGeom !== false;
  const geomOps: string[] = [];
  const pathOps: RecordedPathOp[] = [];
  const rectOps: RecordedRectOp[] = [];
  const fillStyles: unknown[] = [];
  const strokeStyles: unknown[] = [];
  const nonFinite: string[] = [];
  const domainErrors: string[] = [];
  const shadowBlurs: number[] = [];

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

  let pathCmds: string[] = [];
  let pathVertices: Array<readonly [number, number]> = [];
  let pathSubpaths: RecordedSubpath[] = [];
  let activeSubpath: RecordedSubpath | null = null;
  let pathMinX = Number.POSITIVE_INFINITY;
  let pathMaxX = Number.NEGATIVE_INFINITY;
  let pathMinY = Number.POSITIVE_INFINITY;
  let pathMaxY = Number.NEGATIVE_INFINITY;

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

  const recordPoint = (x: number, y: number, pushVertex: boolean): readonly [number, number] => {
    const pt = toWorld(x, y);
    const [wx, wy] = pt;
    if (wx < pathMinX) pathMinX = wx;
    if (wx > pathMaxX) pathMaxX = wx;
    if (wy < pathMinY) pathMinY = wy;
    if (wy > pathMaxY) pathMaxY = wy;
    if (pushVertex) {
      pathVertices.push(pt);
    }
    return pt;
  };

  const computeExactStrokeBounds = (
    subpaths: readonly RecordedSubpath[],
    effLineWidth: number,
    cap: string,
    join: string,
    ml: number,
  ): Bounds2D => {
    const half = effLineWidth * 0.5;
    let sMinX = Number.POSITIVE_INFINITY;
    let sMaxX = Number.NEGATIVE_INFINITY;
    let sMinY = Number.POSITIVE_INFINITY;
    let sMaxY = Number.NEGATIVE_INFINITY;
    const expand = (x: number, y: number): void => {
      if (x < sMinX) sMinX = x;
      if (x > sMaxX) sMaxX = x;
      if (y < sMinY) sMinY = y;
      if (y > sMaxY) sMaxY = y;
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
              expand(px - half, py - half);
              expand(px + half, py + half);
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
          expand(px - half, py - half);
          expand(px + half, py + half);
        }
      }
    }

    if (!Number.isFinite(sMinX)) {
      return {
        minX: pathMinX - half,
        maxX: pathMaxX + half,
        minY: pathMinY - half,
        maxY: pathMaxY + half,
      };
    }
    return { minX: sMinX, maxX: sMaxX, minY: sMinY, maxY: sMaxY };
  };

  const defaultGrad = {
    addColorStop(offset: number, _color: string): void {
      checkFinite('addColorStop', [offset]);
      if (offset < 0 || offset > 1) {
        domainErrors.push(`addColorStop:${offset}`);
      }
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
        globalAlpha = top.globalAlpha;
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
      pathVertices = [];
      pathSubpaths = [];
      activeSubpath = null;
      pathMinX = Number.POSITIVE_INFINITY;
      pathMaxX = Number.NEGATIVE_INFINITY;
      pathMinY = Number.POSITIVE_INFINITY;
      pathMaxY = Number.NEGATIVE_INFINITY;
    },
    closePath() {
      if (activeSubpath !== null) {
        activeSubpath.closed = true;
      }
      if (recordGeom) {
        pathCmds.push('Z');
      }
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      const pt = recordPoint(x, y, true);
      const [wx, wy] = pt;
      activeSubpath = { pts: [pt], closed: false };
      pathSubpaths.push(activeSubpath);
      if (recordGeom) {
        pathCmds.push(`M(${q(wx)},${q(wy)})`);
      }
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      const pt = recordPoint(x, y, true);
      const [wx, wy] = pt;
      if (activeSubpath === null) {
        activeSubpath = { pts: [pt], closed: false };
        pathSubpaths.push(activeSubpath);
      } else {
        activeSubpath.pts.push(pt);
      }
      if (recordGeom) {
        pathCmds.push(`L(${q(wx)},${q(wy)})`);
      }
    },
    fill() {
      fillCount += 1;
      fillStyles.push(fillStyle);
      const geom = recordGeom ? `FILL:${pathCmds.join('|')}` : '';
      if (recordGeom) {
        geomOps.push(geom);
        const bounds: Bounds2D = {
          minX: pathMinX,
          maxX: pathMaxX,
          minY: pathMinY,
          maxY: pathMaxY,
        };
        pathOps.push({
          op: 'fill',
          geom,
          vertexCount: pathVertices.length,
          vertices: pathVertices.slice(),
          fillStyle,
          strokeStyle,
          globalAlpha,
          lineWidth,
          lineCap,
          lineJoin,
          miterLimit,
          bounds,
          strokeBounds: bounds,
        });
      }
    },
    stroke() {
      strokeCount += 1;
      strokeStyles.push(strokeStyle);
      const geom = recordGeom ? `STROKE:${pathCmds.join('|')}` : '';
      if (recordGeom) {
        geomOps.push(geom);
        const effLineWidth = lineWidth * Math.max(Math.abs(sx), Math.abs(sy));
        pathOps.push({
          op: 'stroke',
          geom,
          vertexCount: pathVertices.length,
          vertices: pathVertices.slice(),
          fillStyle,
          strokeStyle,
          globalAlpha,
          lineWidth,
          lineCap,
          lineJoin,
          miterLimit,
          bounds: {
            minX: pathMinX,
            maxX: pathMaxX,
            minY: pathMinY,
            maxY: pathMaxY,
          },
          strokeBounds: computeExactStrokeBounds(
            pathSubpaths,
            effLineWidth,
            lineCap,
            lineJoin,
            miterLimit,
          ),
        });
      }
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      fillStyles.push(fillStyle);
      if (recordGeom) {
        geomOps.push(`RECT(${q(x)},${q(y)},${q(w)},${q(h)})`);
        rectOps.push({ x, y, w, h, fillStyle, globalAlpha });
      }
    },
    fillText(_text: string, x: number, y: number, maxWidth?: number) {
      checkFinite('fillText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
    },
    strokeText(_text: string, x: number, y: number, maxWidth?: number) {
      checkFinite('strokeText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
    },
    measureText(text: string) {
      return { width: text.length * 14 };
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
        throw new Error('hostile arc call boom');
      }
      let delta = endAngle - startAngle;
      if (ccw === true) {
        if (delta >= 0) delta -= Math.PI * 2;
      } else if (delta <= 0) {
        delta += Math.PI * 2;
      }
      const samples = 24;
      if (activeSubpath === null) {
        activeSubpath = { pts: [], closed: false };
        pathSubpaths.push(activeSubpath);
      }
      for (let i = 0; i <= samples; i += 1) {
        const a = startAngle + (delta * i) / samples;
        const pt = recordPoint(x + Math.cos(a) * radius, y + Math.sin(a) * radius, false);
        activeSubpath.pts.push(pt);
      }
      if (Math.abs(delta) >= Math.PI * 2 - 1e-4) {
        activeSubpath.closed = true;
      }
      if (recordGeom) {
        const [wx, wy] = toWorld(x, y);
        pathCmds.push(
          `A(${q(wx)},${q(wy)},${q(radius * Math.abs(sx))},${q(startAngle)},${q(endAngle)},${ccw === true ? 1 : 0})`,
        );
      }
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    geomOps,
    pathOps,
    rectOps,
    fillStyles,
    strokeStyles,
    nonFinite,
    domainErrors,
    shadowBlurs,
    getArcCalls: () => arcCalls,
    getFillCount: () => fillCount,
    getStrokeCount: () => strokeCount,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    getLinearGradientCalls: () => linearGradientCalls,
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
    enemyName: '渊蚀灵',
    seed: 20261221,
    ...overrides,
  };
}

function advanceToWipePeak(dir: BattleEntranceDirector, isBoss: boolean, reducedMotion = false): void {
  // Normal: wipeMidMs = 380ms -> 0.38s; Boss: wipeMidMs = 610ms -> 0.61s; Reduced: 230ms -> 0.23s
  dir.update(reducedMotion ? 0.23 : isBoss ? 0.61 : 0.38);
  const snap = dir.getSnapshot();
  expect(snap.phase).toBe('wipe');
  expect(snap.wipeProgress).toBeCloseTo(0.5, 4);
}

function polygonEdgeLengths(verts: readonly (readonly [number, number])[]): number[] {
  const lens: number[] = [];
  for (let i = 0; i < verts.length; i += 1) {
    const a = verts[i]!;
    const b = verts[(i + 1) % verts.length]!;
    lens.push(Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  return lens;
}

describe('Stage 7 R21A — 1F–5F Calligraphic Wipe Curtain Floor Motifs, Atmospheric Mote Shapes & Boss Peak Seal', () => {
  it('renders 10/10 pairwise geometrically distinct 1F–5F wipe-peak silhouettes (colors stripped) for BOTH Normal and Boss on desktop 1280x720 and mobile 360x640', () => {
    const floors: readonly BattleEntranceFloor[] = [1, 2, 3, 4, 5];

    for (const isBoss of [false, true]) {
      for (const [vpW, vpH] of [
        [VIEWPORT.width, VIEWPORT.height],
        [360, 640],
      ] as const) {
        const fullSigByFloor = new Map<BattleEntranceFloor, string>();
        const crestSigByFloor = new Map<BattleEntranceFloor, string>();
        const arcCallsByFloor = new Map<BattleEntranceFloor, number>();

        for (const floor of floors) {
          const dir = new BattleEntranceDirector();
          dir.start(makeStartOptions({ isBoss, floor, seed: 20261221 }));
          advanceToWipePeak(dir, isBoss);

          const rec = createWipeRecorder();
          dir.drawOverlay(rec.ctx, vpW, vpH);

          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getMinSaveDepth()).toBe(0);
          expect(rec.nonFinite).toEqual([]);
          expect(rec.domainErrors).toEqual([]);
          expect(rec.shadowBlurs).toEqual([]);

          const strokes = rec.pathOps.filter((op) => op.op === 'stroke');
          // Baseline 2 horizontal seam strokes + >= 2 floor peak seam crest strokes (+ >= 2 Boss sovereign seal strokes)
          expect(
            strokes.length,
            `isBoss=${String(isBoss)} ${vpW}x${vpH} F${floor} must emit peak seam crest strokes`,
          ).toBeGreaterThanOrEqual(isBoss ? 6 : 4);

          fullSigByFloor.set(floor, rec.geomOps.join('\n'));
          crestSigByFloor.set(
            floor,
            strokes
              .slice(2)
              .map((s) => s.geom)
              .join('\n'),
          );
          arcCallsByFloor.set(floor, rec.getArcCalls());
        }

        let distinctFullPairs = 0;
        let distinctCrestPairs = 0;
        for (let i = 0; i < floors.length; i += 1) {
          for (let j = i + 1; j < floors.length; j += 1) {
            const fA = floors[i]!;
            const fB = floors[j]!;
            expect(
              fullSigByFloor.get(fA),
              `isBoss=${String(isBoss)} ${vpW}x${vpH}: full wipe peak F${fA} vs F${fB} must differ in pure geometry`,
            ).not.toBe(fullSigByFloor.get(fB));
            distinctFullPairs += 1;

            expect(
              crestSigByFloor.get(fA),
              `isBoss=${String(isBoss)} ${vpW}x${vpH}: peak seam crest F${fA} vs F${fB} must differ in pure geometry`,
            ).not.toBe(crestSigByFloor.get(fB));
            distinctCrestPairs += 1;
          }
        }
        expect(distinctFullPairs).toBe(10);
        expect(distinctCrestPairs).toBe(10);

        // Canonical FLOOR_THEMES alignment: 1F..4F use architectural straight/faceted strokes (0 arcs),
        // while 5F 幽鸣钟廊 renders concentric harmonic bell-gallery crescent wave arcs via traceArcSafe!
        for (const nonArcFloor of [1, 2, 3, 4] as const) {
          expect(
            arcCallsByFloor.get(nonArcFloor),
            `isBoss=${String(isBoss)} ${vpW}x${vpH} F${nonArcFloor} must emit 0 arc calls`,
          ).toBe(0);
        }
        expect(
          arcCallsByFloor.get(5),
          `isBoss=${String(isBoss)} ${vpW}x${vpH} F5 must render bell-gallery crescent arcs via arc()`,
        ).toBeGreaterThanOrEqual(4);
      }
    }
  });

  it('renders 5/5 distinct atmospheric mote geometries and non-identical vertex topologies across 1F–5F (both mid-sweep and wipe peak)', () => {
    const floors: readonly BattleEntranceFloor[] = [1, 2, 3, 4, 5];

    for (const [phaseLabel, advanceSec] of [
      ['mid-sweep (seamProximity=0)', 0.28],
      ['wipe-peak (wp=0.5)', 0.38],
    ] as const) {
      const moteGeomSigByFloor = new Map<BattleEntranceFloor, string>();
      const vertexCountByFloor = new Map<BattleEntranceFloor, number>();
      const sampleMotesByFloor = new Map<BattleEntranceFloor, RecordedPathOp>();

      for (const floor of floors) {
        const dir = new BattleEntranceDirector();
        dir.start(makeStartOptions({ isBoss: false, floor, seed: 20261221 }));
        dir.update(advanceSec);
        expect(dir.getSnapshot().phase).toBe('wipe');

        const rec = createWipeRecorder();
        dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.nonFinite).toEqual([]);
        expect(rec.domainErrors).toEqual([]);

        // Motes are the attenuated path fills drawn after the opaque ink brush bands
        const moteFills = rec.pathOps.filter((op) => op.op === 'fill' && op.globalAlpha < 0.999);
        expect(moteFills.length, `${phaseLabel} F${floor} mote count`).toBeGreaterThanOrEqual(15);

        const uniqueVertCounts = new Set(moteFills.map((m) => m.vertexCount));
        expect(
          uniqueVertCounts.size,
          `${phaseLabel} F${floor} all motes share consistent floor vertex count`,
        ).toBe(1);
        vertexCountByFloor.set(floor, moteFills[0]!.vertexCount);
        sampleMotesByFloor.set(floor, moteFills[0]!);
        moteGeomSigByFloor.set(floor, moteFills.map((m) => m.geom).join('\n'));
      }

      // Verify 10/10 pairwise distinct pure mote geometry across 1F..5F
      for (let i = 0; i < floors.length; i += 1) {
        for (let j = i + 1; j < floors.length; j += 1) {
          const fA = floors[i]!;
          const fB = floors[j]!;
          expect(
            moteGeomSigByFloor.get(fA),
            `${phaseLabel}: mote geometry F${fA} vs F${fB} must differ`,
          ).not.toBe(moteGeomSigByFloor.get(fB));
        }
      }

      // Verify exact distinct floor mote vertex topologies:
      // 1F: 4-vertex symmetric lantern diamond
      // 2F: 5-vertex asymmetric chipped stele shard
      // 3F: 8-vertex chamfered bronze seal square
      // 4F: 4-vertex asymmetric sleek caustic droplet kite (non-diamond edge ratios)
      // 5F: 6-vertex harmonic crescent chime sliver
      expect(vertexCountByFloor.get(1), `${phaseLabel} 1F diamond vertex count`).toBe(4);
      expect(vertexCountByFloor.get(2), `${phaseLabel} 2F chipped stele shard vertex count`).toBe(5);
      expect(vertexCountByFloor.get(3), `${phaseLabel} 3F chamfered seal tile vertex count`).toBe(8);
      expect(vertexCountByFloor.get(4), `${phaseLabel} 4F caustic droplet vertex count`).toBe(4);
      expect(vertexCountByFloor.get(5), `${phaseLabel} 5F crescent chime sliver vertex count`).toBe(6);

      // Confirm 1F is symmetric diamond (all 4 edge lengths equal) while 4F is sleek asymmetric droplet kite (long nose vs short tail)
      const f1Edges = polygonEdgeLengths(sampleMotesByFloor.get(1)!.vertices);
      const f4Edges = polygonEdgeLengths(sampleMotesByFloor.get(4)!.vertices);
      const f1Ratio = Math.max(...f1Edges) / Math.min(...f1Edges);
      const f4Ratio = Math.max(...f4Edges) / Math.min(...f4Edges);
      expect(f1Ratio, `${phaseLabel} 1F diamond has symmetric equal edges`).toBeCloseTo(1, 2);
      expect(f4Ratio, `${phaseLabel} 4F caustic droplet has asymmetric kite taper`).toBeGreaterThan(1.35);
    }
  });

  it('distinguishes Boss vs Normal purely by geometry at wipe peak (wp ≈ 0.5) via restrained low-alpha double-rim sovereign seal (alpha <= 0.34, zero pure white)', () => {
    const floors: readonly BattleEntranceFloor[] = [1, 2, 3, 4, 5];

    for (const [vpW, vpH] of [
      [VIEWPORT.width, VIEWPORT.height],
      [360, 640],
      [100, 100],
    ] as const) {
      for (const floor of floors) {
        const normDir = new BattleEntranceDirector();
        normDir.start(makeStartOptions({ isBoss: false, floor, seed: 20261221 }));
        advanceToWipePeak(normDir, false);
        const normRec = createWipeRecorder();
        normDir.drawOverlay(normRec.ctx, vpW, vpH);

        const bossDir = new BattleEntranceDirector();
        bossDir.start(makeStartOptions({ isBoss: true, floor, seed: 20261221 }));
        advanceToWipePeak(bossDir, true);
        const bossRec = createWipeRecorder();
        bossDir.drawOverlay(bossRec.ctx, vpW, vpH);

        const normStrokes = normRec.pathOps.filter((op) => op.op === 'stroke');
        const bossStrokes = bossRec.pathOps.filter((op) => op.op === 'stroke');

        expect(
          bossStrokes.length,
          `${vpW}x${vpH} F${floor}: Boss adds restrained double-rim sovereign peak seal strokes beyond Normal`,
        ).toBeGreaterThanOrEqual(normStrokes.length + 2);
        expect(
          bossStrokes.map((s) => s.geom).join('\n'),
          `${vpW}x${vpH} F${floor}: Boss vs Normal peak seam pure geometry must differ`,
        ).not.toBe(normStrokes.map((s) => s.geom).join('\n'));

        // Photosensitivity redline: every peak seam / Boss sovereign seal stroke stays strictly <= 0.34 alpha and never pure white
        for (const s of [...normStrokes, ...bossStrokes]) {
          expect(s.globalAlpha, `${vpW}x${vpH} F${floor}: restrained seam alpha <= 0.34`).toBeLessThanOrEqual(0.34);
          expect(s.globalAlpha).toBeGreaterThan(0);
          expect(isPureBlackOrWhite(s.strokeStyle)).toBe(false);
        }
      }
    }
  });

  it('keeps ALL peak seam crest and Boss peak seal coordinates strictly within [0, w] x [0, h], safePad, and [w*0.12, w*0.88] across 1280x720, 1024x640, 800x600, 360x640, and 100x100 (and keeps reducedMotion strictly calm)', () => {
    const viewports: ReadonlyArray<readonly [number, number]> = [
      [1280, 720],
      [1024, 640],
      [800, 600],
      [360, 640],
      [100, 100],
    ];
    const floors: readonly BattleEntranceFloor[] = [1, 2, 3, 4, 5];

    for (const [w, h] of viewports) {
      for (const isBoss of [false, true]) {
        for (const floor of floors) {
          // 1. Full ink-wash wipe peak (wp = 0.5)
          const dir = new BattleEntranceDirector();
          dir.start(makeStartOptions({ isBoss, reducedMotion: false, floor, seed: 20261221 }));
          advanceToWipePeak(dir, isBoss, false);

          const rec = createWipeRecorder();
          dir.drawOverlay(rec.ctx, w, h);

          expect(rec.getSaveDepth()).toBe(0);
          expect(rec.getMinSaveDepth()).toBe(0);
          expect(rec.nonFinite).toEqual([]);
          expect(rec.domainErrors).toEqual([]);
          expect(rec.shadowBlurs).toEqual([]);

          // Guaranteed 100% opaque backdrop at wp=0.5 (seamLeakPx === 0)
          expect(
            rec.rectOps.some(
              (r) => r.x <= 0 && r.y <= 0 && r.w >= w && r.h >= h && r.globalAlpha === 1 && r.fillStyle === PALETTE.bgAbyss,
            ),
            `${w}x${h} B=${isBoss} F${floor}: opaque seam backdrop`,
          ).toBe(true);

          // Peak seam crest & Boss sovereign seal strokes (index >= 2 after the 2 baseline horizontal seam lines)
          const crestStrokes = rec.pathOps.filter((op) => op.op === 'stroke').slice(2);
          expect(crestStrokes.length, `${w}x${h} B=${isBoss} F${floor}: crest stroke count`).toBeGreaterThanOrEqual(
            isBoss ? 4 : 2,
          );
          for (const cs of crestStrokes) {
            const sb = cs.strokeBounds;
            expect(sb.minX, `${w}x${h} B=${isBoss} F${floor} crest minX >= 0`).toBeGreaterThanOrEqual(0);
            expect(sb.maxX, `${w}x${h} B=${isBoss} F${floor} crest maxX <= w`).toBeLessThanOrEqual(w);
            expect(sb.minY, `${w}x${h} B=${isBoss} F${floor} crest minY >= 0`).toBeGreaterThanOrEqual(0);
            expect(sb.maxY, `${w}x${h} B=${isBoss} F${floor} crest maxY <= h`).toBeLessThanOrEqual(h);
            expect(sb.minX, `${w}x${h} B=${isBoss} F${floor} crest minX >= safePad`).toBeGreaterThanOrEqual(
              VIEWPORT.safePadding,
            );
            expect(sb.maxX, `${w}x${h} B=${isBoss} F${floor} crest maxX <= w-safePad`).toBeLessThanOrEqual(
              w - VIEWPORT.safePadding,
            );
            expect(sb.minY, `${w}x${h} B=${isBoss} F${floor} crest minY >= safePad`).toBeGreaterThanOrEqual(
              VIEWPORT.safePadding,
            );
            expect(sb.maxY, `${w}x${h} B=${isBoss} F${floor} crest maxY <= h-safePad`).toBeLessThanOrEqual(
              h - VIEWPORT.safePadding,
            );
            expect(sb.minX, `${w}x${h} B=${isBoss} F${floor} crest minX >= w*0.12`).toBeGreaterThanOrEqual(
              w * 0.12,
            );
            expect(sb.maxX, `${w}x${h} B=${isBoss} F${floor} crest maxX <= w*0.88`).toBeLessThanOrEqual(
              w * 0.88,
            );
          }

          // 2. Reduced-motion wipe peak stays strictly calm single PALETTE.bgAbyss fillRect inside [0, w] x [0, h]
          const redDir = new BattleEntranceDirector();
          redDir.start(makeStartOptions({ isBoss, reducedMotion: true, floor, seed: 20261221 }));
          advanceToWipePeak(redDir, isBoss, true);
          const redRec = createWipeRecorder();
          redDir.drawOverlay(redRec.ctx, w, h);

          expect(redRec.getSaveDepth()).toBe(0);
          expect(redRec.nonFinite).toEqual([]);
          expect(redRec.domainErrors).toEqual([]);
          expect(redRec.getFillCount()).toBe(0);
          expect(redRec.getStrokeCount()).toBe(0);
          expect(redRec.rectOps).toHaveLength(1);
          expect(redRec.rectOps[0]).toEqual({
            x: 0,
            y: 0,
            w,
            h,
            fillStyle: PALETTE.bgAbyss,
            globalAlpha: 1,
          });
        }
      }
    }

    // 3. Extreme tiny viewports: minimum guaranteed-draw viewport (60x60 when safePadding <= 18)
    //    must emit non-vacuous crest strokes strictly inside safePad; 32x32 skips crest cleanly with 0 errors
    const minCrestDim = Math.max(60, 2 * (VIEWPORT.safePadding + 12));
    for (const floor of floors) {
      for (const isBoss of [false, true]) {
        const tiny60Dir = new BattleEntranceDirector();
        tiny60Dir.start(makeStartOptions({ isBoss, floor, seed: 20261221 }));
        advanceToWipePeak(tiny60Dir, isBoss);
        const rec60 = createWipeRecorder();
        tiny60Dir.drawOverlay(rec60.ctx, minCrestDim, minCrestDim);
        expect(rec60.getSaveDepth()).toBe(0);
        expect(rec60.nonFinite).toEqual([]);
        expect(rec60.domainErrors).toEqual([]);
        const crest60 = rec60.pathOps.filter((op) => op.op === 'stroke').slice(2);
        expect(
          crest60.length,
          `${minCrestDim}x${minCrestDim} B=${isBoss} F${floor} must draw non-vacuous crest strokes`,
        ).toBeGreaterThanOrEqual(isBoss ? 4 : 2);
        for (const cs of crest60) {
          expect(cs.strokeBounds.minX).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
          expect(cs.strokeBounds.maxX).toBeLessThanOrEqual(minCrestDim - VIEWPORT.safePadding);
          expect(cs.strokeBounds.minY).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
          expect(cs.strokeBounds.maxY).toBeLessThanOrEqual(minCrestDim - VIEWPORT.safePadding);
        }

        const tiny32Dir = new BattleEntranceDirector();
        tiny32Dir.start(makeStartOptions({ isBoss, floor, seed: 20261221 }));
        advanceToWipePeak(tiny32Dir, isBoss);
        const rec32 = createWipeRecorder();
        tiny32Dir.drawOverlay(rec32.ctx, 32, 32);
        expect(rec32.getSaveDepth()).toBe(0);
        expect(rec32.nonFinite).toEqual([]);
        expect(rec32.domainErrors).toEqual([]);
        expect(rec32.pathOps.filter((op) => op.op === 'stroke')).toHaveLength(2);
      }
    }

    // 4. Verify recorder strokeBounds accounts for miterLimit & square lineCap (non-naive bounds check)
    const probeRec = createWipeRecorder();
    probeRec.ctx.lineWidth = 4;
    probeRec.ctx.lineJoin = 'miter';
    probeRec.ctx.miterLimit = 2.5;
    probeRec.ctx.lineCap = 'square';
    probeRec.ctx.beginPath();
    probeRec.ctx.moveTo(0, 10);
    probeRec.ctx.lineTo(10, 0);
    probeRec.ctx.lineTo(20, 10);
    probeRec.ctx.stroke();
    const miterOp = probeRec.pathOps[0]!;
    // 90-degree apex at (10, 0) projects miter tip to y = -2 * sqrt(2) ~= -2.828 (strictly past naive -2.0)
    expect(miterOp.strokeBounds.minY).toBeCloseTo(-2 * Math.SQRT2, 4);
    // Square caps at 45-degree endpoints (0, 10) and (20, 10) project maxY to 10 + 2 * sqrt(2) (strictly past naive 12.0)
    expect(miterOp.strokeBounds.maxY).toBeCloseTo(10 + 2 * Math.SQRT2, 4);
  });

  it('executes non-vacuous polyline L(...) fallback on 5F wipe peak seam under BOTH omitArc and throwOnArcCall (distinct from floor: undefined and 1F..4F)', () => {
    const countLineToVerts = (geoms: readonly string[]): number =>
      geoms.reduce((acc, g) => acc + (g.match(/L\(/g)?.length ?? 0), 0);

    for (const arcOpts of [{ omitArc: true }, { throwOnArcCall: true }] as const) {
      const modeLabel = 'omitArc' in arcOpts ? 'omitArc' : 'throwOnArcCall';
      for (const isBoss of [false, true]) {
        const f5Dir = new BattleEntranceDirector();
        f5Dir.start(makeStartOptions({ isBoss, floor: 5, seed: 20261221 }));
        advanceToWipePeak(f5Dir, isBoss);

        const f5Rec = createWipeRecorder(arcOpts);
        expect(() => f5Dir.drawOverlay(f5Rec.ctx, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
        expect(f5Rec.getSaveDepth()).toBe(0);
        expect(f5Rec.getMinSaveDepth()).toBe(0);
        expect(f5Rec.nonFinite).toEqual([]);
        expect(f5Rec.domainErrors).toEqual([]);

        const f5StrokeGeoms = f5Rec.pathOps.filter((op) => op.op === 'stroke').map((s) => s.geom);
        const f5LineToCount = countLineToVerts(f5StrokeGeoms);

        // Compare against floor: undefined baseline under identical arcOpts
        const baseDir = new BattleEntranceDirector();
        baseDir.start(makeStartOptions({ isBoss, floor: undefined, seed: 20261221 }));
        advanceToWipePeak(baseDir, isBoss);
        const baseRec = createWipeRecorder(arcOpts);
        baseDir.drawOverlay(baseRec.ctx, VIEWPORT.width, VIEWPORT.height);
        const baseStrokeGeoms = baseRec.pathOps.filter((op) => op.op === 'stroke').map((s) => s.geom);

        expect(
          f5LineToCount - countLineToVerts(baseStrokeGeoms),
          `${modeLabel} isBoss=${String(isBoss)}: 5F wipe peak polyline fallback must emit >= 36 real L(...) segments`,
        ).toBeGreaterThanOrEqual(36);
        expect(f5StrokeGeoms.join('\n')).not.toBe(baseStrokeGeoms.join('\n'));

        // Verify 5F fallback wipe peak seam stays strictly distinct from 1F..4F
        for (const otherFloor of [1, 2, 3, 4] as const) {
          const otherDir = new BattleEntranceDirector();
          otherDir.start(makeStartOptions({ isBoss, floor: otherFloor, seed: 20261221 }));
          advanceToWipePeak(otherDir, isBoss);
          const otherRec = createWipeRecorder(arcOpts);
          otherDir.drawOverlay(otherRec.ctx, VIEWPORT.width, VIEWPORT.height);
          const otherStrokeGeoms = otherRec.pathOps.filter((op) => op.op === 'stroke').map((s) => s.geom);
          expect(
            f5StrokeGeoms.join('\n'),
            `${modeLabel} isBoss=${String(isBoss)}: 5F fallback crest must differ from F${otherFloor}`,
          ).not.toBe(otherStrokeGeoms.join('\n'));
        }
      }
    }
  });

  it('degrades cleanly with 0 throws and saveDepth === 0 under hostile throwing ctx getters/setters (globalAlpha, lineCap, lineJoin, miterLimit, setLineDash, arc) across wipe mid-sweep and wipe peak', () => {
    type HostileProp = 'globalAlpha' | 'lineCap' | 'lineJoin' | 'miterLimit' | 'setLineDash' | 'arc';
    const writeTrappedProps = new Set<HostileProp>(['globalAlpha', 'lineCap', 'lineJoin', 'miterLimit']);
    const readTrappedProps = new Set<HostileProp>(['globalAlpha', 'setLineDash', 'arc']);
    const cases: ReadonlyArray<{ readonly label: string; readonly props: readonly HostileProp[] }> = [
      { label: 'globalAlpha', props: ['globalAlpha'] },
      { label: 'lineCap', props: ['lineCap'] },
      { label: 'lineJoin', props: ['lineJoin'] },
      { label: 'miterLimit', props: ['miterLimit'] },
      { label: 'setLineDash', props: ['setLineDash'] },
      { label: 'arc', props: ['arc'] },
      {
        label: 'all 6 hostile properties combined',
        props: ['globalAlpha', 'lineCap', 'lineJoin', 'miterLimit', 'setLineDash', 'arc'],
      },
    ];

    for (const c of cases) {
      for (const mode of ['throwGet', 'throwSet', 'throwBoth'] as const) {
        const rec = createWipeRecorder({ recordGeom: false });
        const getHits: Partial<Record<HostileProp, number>> = {};
        const setHits: Partial<Record<HostileProp, number>> = {};

        for (const prop of c.props) {
          let backing: unknown = (rec.ctx as unknown as Record<string, unknown>)[prop];
          getHits[prop] = 0;
          setHits[prop] = 0;
          delete (rec.ctx as unknown as Record<string, unknown>)[prop];
          Object.defineProperty(rec.ctx, prop, {
            get() {
              getHits[prop] = (getHits[prop] ?? 0) + 1;
              if (mode === 'throwGet' || mode === 'throwBoth') {
                throw new Error(`hostile ${prop} getter (${mode})`);
              }
              return backing;
            },
            set(v: unknown) {
              setHits[prop] = (setHits[prop] ?? 0) + 1;
              if (mode === 'throwSet' || mode === 'throwBoth') {
                throw new Error(`hostile ${prop} setter (${mode})`);
              }
              backing = v;
            },
            configurable: true,
          });
        }

        const dir = new BattleEntranceDirector();
        for (const isBoss of [false, true]) {
          for (const floor of [undefined, 1, 2, 3, 4, 5] as const) {
            dir.start(makeStartOptions({ isBoss, floor, seed: 20261221 }));
            // Mid-sweep
            dir.update(isBoss ? 0.45 : 0.28);
            expect(
              () => dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height),
              `${c.label} (${mode}): wipe mid-sweep B=${isBoss} F=${floor}`,
            ).not.toThrow();

            // Peak seam
            dir.update(isBoss ? 0.16 : 0.1);
            expect(
              () => dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height),
              `${c.label} (${mode}): wipe peak B=${isBoss} F=${floor}`,
            ).not.toThrow();
          }
        }

        expect(rec.getSaveDepth(), `${c.label} (${mode}): saveDepth`).toBe(0);
        expect(rec.getMinSaveDepth(), `${c.label} (${mode}): minSaveDepth`).toBe(0);
        expect(rec.nonFinite, `${c.label} (${mode}): nonFinite`).toEqual([]);
        expect(rec.domainErrors, `${c.label} (${mode}): domainErrors`).toEqual([]);
        expect(rec.getFillCount(), `${c.label} (${mode}): fills`).toBeGreaterThan(20);
        expect(rec.getStrokeCount(), `${c.label} (${mode}): strokes`).toBeGreaterThan(20);

        for (const prop of c.props) {
          if (writeTrappedProps.has(prop) && (mode === 'throwSet' || mode === 'throwBoth')) {
            expect(setHits[prop] ?? 0, `${c.label} (${mode}): ${prop} setter trap fired`).toBeGreaterThan(0);
          }
          if (readTrappedProps.has(prop) && (mode === 'throwGet' || mode === 'throwBoth')) {
            expect(getHits[prop] ?? 0, `${c.label} (${mode}): ${prop} getter trap fired`).toBeGreaterThan(0);
          }
        }
      }
    }
  });

  it('enforces all hard redlines and guarantees zero Map.prototype.set, zero runtime withAlpha(), and zero rgba churn across animated wipe frames', async () => {
    const rawSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/render/battleEntrance.ts'),
      'utf8',
    );
    expect(rawSrc).not.toMatch(/shadowBlur/i);
    const codeOnly = rawSrc
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
    expect(codeOnly).not.toContain('Math.random');
    expect(codeOnly).not.toMatch(/#(?:000000|ffffff|000|fff)\b/i);
    expect(codeOnly).not.toMatch(/setLineDash\s*\(\s*\[/);

    const runtimeStart = codeOnly.indexOf('function getCachedBannerBgGradient(');
    expect(runtimeStart).toBeGreaterThan(0);
    expect(codeOnly.slice(runtimeStart)).not.toMatch(/\bwithAlpha\s*\(/);

    vi.resetModules();
    const freshMod = await import('../src/render/battleEntrance');
    const FreshDirector = freshMod.BattleEntranceDirector;
    const rec = createWipeRecorder({ recordGeom: false });
    const warmDir = new FreshDirector();
    warmDir.prewarm(rec.ctx, VIEWPORT.width, VIEWPORT.height);

    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');
    const seenRgbaPass1 = new Set<string>();
    const seenRgbaPass2 = new Set<string>();

    try {
      const dir = new FreshDirector();
      let wipeFrames = 0;
      for (let pass = 0; pass < 2; pass += 1) {
        const targetSet = pass === 0 ? seenRgbaPass1 : seenRgbaPass2;
        for (const isBoss of [false, true]) {
          for (const floor of [undefined, 1, 2, 3, 4, 5] as const) {
            dir.start(
              makeStartOptions({
                isBoss,
                floor,
                seed: 21000 + pass * 1000 + (floor ?? 0) + (isBoss ? 100 : 0),
              }),
            );
            // Step into wipe phase and animate across entire wipe (including peak seam)
            dir.update(isBoss ? 0.34 : 0.2);
            for (let f = 0; f < 30 && dir.getSnapshot().phase === 'wipe'; f += 1) {
              const fBefore = rec.fillStyles.length;
              const sBefore = rec.strokeStyles.length;
              dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
              for (let k = fBefore; k < rec.fillStyles.length; k += 1) {
                const s = rec.fillStyles[k];
                if (typeof s === 'string' && s.startsWith('rgba(')) targetSet.add(s);
              }
              for (let k = sBefore; k < rec.strokeStyles.length; k += 1) {
                const s = rec.strokeStyles[k];
                if (typeof s === 'string' && s.startsWith('rgba(')) targetSet.add(s);
              }
              wipeFrames += 1;
              dir.update(0.018 + pass * 0.003);
            }
          }
        }
      }

      expect(wipeFrames).toBeGreaterThanOrEqual(300);
      expect(mapSetSpy).not.toHaveBeenCalled();
      expect(mapDeleteSpy).not.toHaveBeenCalled();
      expect(toFixedSpy).not.toHaveBeenCalled();
      for (const s of seenRgbaPass2) {
        expect(seenRgbaPass1.has(s), `Dynamic rgba churn detected: ${s}`).toBe(true);
      }
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.getMinSaveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.domainErrors).toEqual([]);
    } finally {
      mapSetSpy.mockRestore();
      mapDeleteSpy.mockRestore();
      toFixedSpy.mockRestore();
    }
  });

  it('preserves exact backward-compatible 2-line peak seam and classic diamond motes when floor is undefined (Normal and Boss)', () => {
    for (const isBoss of [false, true]) {
      const dir = new BattleEntranceDirector();
      dir.start(makeStartOptions({ isBoss, floor: undefined, seed: 20261221 }));
      advanceToWipePeak(dir, isBoss);

      const rec = createWipeRecorder();
      dir.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);

      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.domainErrors).toEqual([]);
      expect(rec.getArcCalls()).toBe(0);

      // Exact baseline 2 horizontal seam lines (no floor peak crest, no Boss peak seal)
      const strokes = rec.pathOps.filter((op) => op.op === 'stroke');
      expect(strokes, `isBoss=${String(isBoss)} floor=undefined keeps exact 2 baseline seam strokes`).toHaveLength(2);
      expect(strokes[0]!.vertexCount).toBe(2);
      expect(strokes[1]!.vertexCount).toBe(2);

      // Every swirling mote retains classic 4-vertex symmetric diamond geometry
      const moteFills = rec.pathOps.filter((op) => op.op === 'fill' && op.globalAlpha < 0.999);
      expect(moteFills.length).toBeGreaterThanOrEqual(15);
      for (const mf of moteFills) {
        expect(mf.vertexCount).toBe(4);
        const edges = polygonEdgeLengths(mf.vertices);
        const ratio = Math.max(...edges) / Math.min(...edges);
        expect(ratio).toBeCloseTo(1, 2);
      }
    }
  });
});
