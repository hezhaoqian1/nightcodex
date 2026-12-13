import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type RoomMarker } from '../src/render/coords';
import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  type CorridorAxis,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, withAlpha } from '../src/render/palette';
import {
  disposeTileCaches,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

// =============================================================================
// Headless Canvas2D Recording & Hostile globalAlpha Harness (strict, zero `!`)
// =============================================================================

type HostileGlobalAlphaMode =
  | 'readonly-getter'
  | 'throwing-getter-and-setter'
  | 'throwing-setter-only';

interface RecordedOp {
  readonly op: string;
  readonly geometry: string;
  readonly style?: string;
  readonly lineWidth?: number;
  readonly lineCap?: CanvasLineCap;
  readonly lineJoin?: CanvasLineJoin;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly styles: string[];
  readonly counts: {
    stroke: number;
    fill: number;
    fillRect: number;
    strokeRect: number;
    clearRect: number;
    drawImage: number;
    globalAlphaReads: number;
    globalAlphaWrites: number;
  };
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

interface RecordingCtxOptions {
  readonly hostileMode?: HostileGlobalAlphaMode;
  readonly includeDrawImage?: boolean;
}

function createRecordingCtx(options: RecordingCtxOptions = {}): RecordingCtxHandle {
  const ops: RecordedOp[] = [];
  const styles: string[] = [];
  const counts = {
    stroke: 0,
    fill: 0,
    fillRect: 0,
    strokeRect: 0,
    clearRect: 0,
    drawImage: 0,
    globalAlphaReads: 0,
    globalAlphaWrites: 0,
  };
  let saveDepth = 0;

  interface StackFrame {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    globalCompositeOperation: string;
    tx: number;
    ty: number;
  }
  const stack: StackFrame[] = [];
  let fillStyle: unknown = '';
  let strokeStyle: unknown = '';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;

  const formatStyle = (s: unknown): string => {
    if (typeof s === 'string') return s;
    if (s !== null && typeof s === 'object' && '__gradKey' in s) {
      return String((s as { __gradKey: string }).__gradKey);
    }
    return 'obj';
  };

  const recordPaint = (op: string, geom: string, paint: unknown): void => {
    const s = formatStyle(paint);
    styles.push(s);
    ops.push({
      op,
      geometry: geom,
      style: s,
      ...(op === 'stroke' || op === 'strokeRect' ? { lineWidth, lineCap, lineJoin } : {}),
    });
  };

  const ctxObj: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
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
    miterLimit: 10,
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        globalCompositeOperation,
        tx,
        ty,
      });
      ops.push({ op: 'save', geometry: 'save' });
    },
    restore(): void {
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        globalCompositeOperation = prev.globalCompositeOperation;
        tx = prev.tx;
        ty = prev.ty;
      }
      ops.push({ op: 'restore', geometry: 'restore' });
    },
    translate(x: number, y: number): void {
      tx += x;
      ty += y;
      ops.push({ op: 'translate', geometry: `translate(${x.toFixed(4)},${y.toFixed(4)})` });
    },
    scale(sx: number, sy: number): void {
      ops.push({ op: 'scale', geometry: `scale(${sx.toFixed(4)},${sy.toFixed(4)})` });
    },
    rotate(a: number): void {
      ops.push({ op: 'rotate', geometry: `rotate(${a.toFixed(4)})` });
    },
    beginPath(): void {
      ops.push({ op: 'beginPath', geometry: 'beginPath' });
    },
    closePath(): void {
      ops.push({ op: 'closePath', geometry: 'closePath' });
    },
    moveTo(x: number, y: number): void {
      ops.push({ op: 'moveTo', geometry: `moveTo(${(x + tx).toFixed(4)},${(y + ty).toFixed(4)})` });
    },
    lineTo(x: number, y: number): void {
      ops.push({ op: 'lineTo', geometry: `lineTo(${(x + tx).toFixed(4)},${(y + ty).toFixed(4)})` });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      ops.push({
        op: 'qCurve',
        geometry: `qCurve(${(cpx + tx).toFixed(4)},${(cpy + ty).toFixed(4)},${(x + tx).toFixed(4)},${(y + ty).toFixed(4)})`,
      });
    },
    bezierCurveTo(): void {
      ops.push({ op: 'bezier', geometry: 'bezier' });
    },
    arc(x: number, y: number, r: number, s: number, e: number): void {
      ops.push({
        op: 'arc',
        geometry: `arc(${(x + tx).toFixed(4)},${(y + ty).toFixed(4)},${r.toFixed(4)},${s.toFixed(3)},${e.toFixed(3)})`,
      });
    },
    rect(x: number, y: number, w: number, h: number): void {
      ops.push({
        op: 'rect',
        geometry: `rect(${(x + tx).toFixed(4)},${(y + ty).toFixed(4)},${w.toFixed(4)},${h.toFixed(4)})`,
      });
    },
    clip(): void {
      ops.push({ op: 'clip', geometry: 'clip' });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      counts.clearRect += 1;
      ops.push({ op: 'clearRect', geometry: `clearRect(${x.toFixed(4)},${y.toFixed(4)},${w.toFixed(4)},${h.toFixed(4)})` });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      counts.fillRect += 1;
      recordPaint(
        'fillRect',
        `fillRect(${(x + tx).toFixed(4)},${(y + ty).toFixed(4)},${w.toFixed(4)},${h.toFixed(4)})`,
        fillStyle,
      );
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      counts.strokeRect += 1;
      recordPaint(
        'strokeRect',
        `strokeRect(${(x + tx).toFixed(4)},${(y + ty).toFixed(4)},${w.toFixed(4)},${h.toFixed(4)})`,
        strokeStyle,
      );
    },
    fill(): void {
      counts.fill += 1;
      recordPaint('fill', 'fill', fillStyle);
    },
    stroke(): void {
      counts.stroke += 1;
      recordPaint('stroke', 'stroke', strokeStyle);
    },
    setLineDash(segments: readonly number[]): void {
      ops.push({ op: 'setLineDash', geometry: `setLineDash(${segments.length})` });
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      const stops: string[] = [];
      const grad = {
        __gradKey: `L(${Math.round(x0)},${Math.round(y0)},${Math.round(x1)},${Math.round(y1)})`,
        addColorStop(offset: number, color: string) {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `L(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
    createRadialGradient(_x0: number, _y0: number, _r0: number, _x1: number, _y1: number, _r1: number) {
      const stops: string[] = [];
      const grad = {
        __gradKey: 'R()',
        addColorStop(offset: number, color: string) {
          stops.push(`${offset}:${color}`);
          grad.__gradKey = `R(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
  };

  if (options.includeDrawImage !== false) {
    ctxObj.drawImage = (_img: unknown, dx: number, dy: number, dw?: number, dh?: number): void => {
      counts.drawImage += 1;
      const geometry =
        dw !== undefined && dh !== undefined
          ? `drawImage(${dx.toFixed(1)},${dy.toFixed(1)},${dw.toFixed(1)},${dh.toFixed(1)})`
          : `drawImage(${dx.toFixed(1)},${dy.toFixed(1)})`;
      ops.push({ op: 'drawImage', geometry });
    };
  }

  const hostileMode = options.hostileMode;
  if (hostileMode === 'readonly-getter') {
    Object.defineProperty(ctxObj, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => {
        counts.globalAlphaReads += 1;
        return 1;
      },
    });
  } else if (hostileMode === 'throwing-getter-and-setter') {
    Object.defineProperty(ctxObj, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => {
        counts.globalAlphaReads += 1;
        throw new Error('simulated globalAlpha get failure');
      },
      set: () => {
        counts.globalAlphaWrites += 1;
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else if (hostileMode === 'throwing-setter-only') {
    Object.defineProperty(ctxObj, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => {
        counts.globalAlphaReads += 1;
        return 1;
      },
      set: () => {
        counts.globalAlphaWrites += 1;
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else {
    Object.defineProperty(ctxObj, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => {
        counts.globalAlphaReads += 1;
        return globalAlpha;
      },
      set: (value: number) => {
        counts.globalAlphaWrites += 1;
        globalAlpha = value;
      },
    });
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    ops,
    styles,
    counts,
    getSaveDepth: () => saveDepth,
    reset: () => {
      ops.length = 0;
      styles.length = 0;
      counts.stroke = 0;
      counts.fill = 0;
      counts.fillRect = 0;
      counts.strokeRect = 0;
      counts.clearRect = 0;
      counts.drawImage = 0;
      counts.globalAlphaReads = 0;
      counts.globalAlphaWrites = 0;
    },
  };
}

interface FakeCanvasElement {
  width: number;
  height: number;
  readonly ctxHandle: RecordingCtxHandle;
  getContext(kind: string): CanvasRenderingContext2D | null;
}

interface InstalledSpyDom {
  readonly findStaticDungeonCanvas: (vpW?: number, vpH?: number) => FakeCanvasElement | undefined;
  readonly restore: () => void;
}

function installSpyDom(): InstalledSpyDom {
  const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const createdCanvases: FakeCanvasElement[] = [];

  const fakeDocument = {
    createElement(tag: string) {
      if (tag.toLowerCase() === 'canvas') {
        const ctxHandle = createRecordingCtx();
        const canvas: FakeCanvasElement = {
          width: 0,
          height: 0,
          ctxHandle,
          getContext(kind: string) {
            return kind === '2d' ? ctxHandle.ctx : null;
          },
        };
        createdCanvases.push(canvas);
        return canvas;
      }
      return {};
    },
  };

  Object.defineProperty(globalThis, 'document', {
    value: fakeDocument,
    configurable: true,
    writable: true,
  });

  return {
    findStaticDungeonCanvas: (vpW = VIEWPORT.width, vpH = VIEWPORT.height) =>
      createdCanvases.find((c) => c.width > vpW && c.height > vpH),
    restore: () => {
      if (prevDocDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      }
    },
  };
}

// =============================================================================
// Geometry Extraction, Exact Bounds & Painted Clearance Helpers
// =============================================================================

interface PaintedSeg {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly style: string;
}

function extractPaintedSegments(ops: readonly RecordedOp[]): PaintedSeg[] {
  const segs: PaintedSeg[] = [];
  let curPath: Array<
    | { readonly t: 'M' | 'L'; readonly x: number; readonly y: number }
    | { readonly t: 'Z' }
    | { readonly t: 'R'; readonly x: number; readonly y: number; readonly w: number; readonly h: number }
  > = [];
  for (const op of ops) {
    if (op.op === 'beginPath') {
      curPath = [];
    } else if (op.op === 'closePath') {
      curPath.push({ t: 'Z' });
    } else if (op.op === 'moveTo' || op.op === 'lineTo') {
      const m = /^(?:moveTo|lineTo)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
      if (m !== null) {
        curPath.push({ t: op.op === 'moveTo' ? 'M' : 'L', x: Number(m[1]), y: Number(m[2]) });
      }
    } else if (op.op === 'rect') {
      const m = /^rect\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
      if (m !== null) {
        curPath.push({ t: 'R', x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]) });
      }
    } else if (op.op === 'stroke') {
      const lw = op.lineWidth ?? 1;
      const cap: CanvasLineCap = op.lineCap ?? 'butt';
      const style = op.style ?? '';
      let mx = 0;
      let my = 0;
      let px = 0;
      let py = 0;
      let hasSub = false;
      for (const cmd of curPath) {
        if (cmd.t === 'M') {
          mx = cmd.x;
          my = cmd.y;
          px = cmd.x;
          py = cmd.y;
          hasSub = true;
        } else if (cmd.t === 'L') {
          if (hasSub) {
            segs.push({ x0: px, y0: py, x1: cmd.x, y1: cmd.y, lineWidth: lw, lineCap: cap, style });
          }
          px = cmd.x;
          py = cmd.y;
        } else if (cmd.t === 'Z') {
          if (hasSub && (Math.abs(px - mx) > 1e-6 || Math.abs(py - my) > 1e-6)) {
            segs.push({ x0: px, y0: py, x1: mx, y1: my, lineWidth: lw, lineCap: cap, style });
          }
          px = mx;
          py = my;
        } else if (cmd.t === 'R') {
          const rx = cmd.x;
          const ry = cmd.y;
          const rw = cmd.w;
          const rh = cmd.h;
          segs.push(
            { x0: rx, y0: ry, x1: rx + rw, y1: ry, lineWidth: lw, lineCap: cap, style },
            { x0: rx + rw, y0: ry, x1: rx + rw, y1: ry + rh, lineWidth: lw, lineCap: cap, style },
            { x0: rx + rw, y0: ry + rh, x1: rx, y1: ry + rh, lineWidth: lw, lineCap: cap, style },
            { x0: rx, y0: ry + rh, x1: rx, y1: ry, lineWidth: lw, lineCap: cap, style },
          );
        }
      }
    }
  }
  return segs;
}

function pointToSegDist(px: number, py: number, s: PaintedSeg): number {
  const dx = s.x1 - s.x0;
  const dy = s.y1 - s.y0;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) return Math.hypot(px - s.x0, py - s.y0);
  const t = Math.max(0, Math.min(1, ((px - s.x0) * dx + (py - s.y0) * dy) / l2));
  return Math.hypot(px - (s.x0 + t * dx), py - (s.y0 + t * dy));
}

function segmentDistance(a: PaintedSeg, b: PaintedSeg): number {
  const cross = (ux: number, uy: number, vx: number, vy: number): number => ux * vy - uy * vx;
  const d1 = cross(b.x1 - b.x0, b.y1 - b.y0, a.x0 - b.x0, a.y0 - b.y0);
  const d2 = cross(b.x1 - b.x0, b.y1 - b.y0, a.x1 - b.x0, a.y1 - b.y0);
  const d3 = cross(a.x1 - a.x0, a.y1 - a.y0, b.x0 - a.x0, b.y0 - a.y0);
  const d4 = cross(a.x1 - a.x0, a.y1 - a.y0, b.x1 - a.x0, b.y1 - a.y0);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return 0;
  }
  return Math.min(
    pointToSegDist(a.x0, a.y0, b),
    pointToSegDist(a.x1, a.y1, b),
    pointToSegDist(b.x0, b.y0, a),
    pointToSegDist(b.x1, b.y1, a),
  );
}

function minPaintedGap(groupA: readonly PaintedSeg[], groupB: readonly PaintedSeg[]): number {
  let minGap = Number.POSITIVE_INFINITY;
  for (const a of groupA) {
    for (const b of groupB) {
      const gap = segmentDistance(a, b) - (a.lineWidth + b.lineWidth) * 0.5;
      if (gap < minGap) minGap = gap;
    }
  }
  return minGap;
}

function assertStrictPaintedBounds(
  ops: readonly RecordedOp[],
  ox: number,
  oy: number,
  sz: number,
  label: string,
): void {
  const eps = 1e-3;
  const scaleStack: Array<readonly [number, number]> = [];
  let sx = 1;
  let sy = 1;

  for (const op of ops) {
    expect(
      /NaN|Infinity/i.test(op.geometry),
      `${label} op ${op.op} emitted non-finite geometry: ${op.geometry}`,
    ).toBe(false);
    expect(op.op === 'setLineDash', `${label} must never call setLineDash`).toBe(false);

    if (op.op === 'save') {
      scaleStack.push([sx, sy]);
    } else if (op.op === 'restore') {
      const prev = scaleStack.pop();
      sx = prev !== undefined ? prev[0] : 1;
      sy = prev !== undefined ? prev[1] : 1;
    } else if (op.op === 'scale') {
      const m = /^scale\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
      expect(m, `${label} unparseable scale: ${op.geometry}`).not.toBeNull();
      if (m !== null) {
        sx *= Number(m[1]);
        sy *= Number(m[2]);
      }
    } else if (op.op === 'moveTo' || op.op === 'lineTo') {
      const m = /^(?:moveTo|lineTo)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
      expect(m, `${label} unparseable ${op.op}: ${op.geometry}`).not.toBeNull();
      if (m !== null) {
        const px = Number(m[1]);
        const py = Number(m[2]);
        expect(px, `${label} ${op.op} x=${px} >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
        expect(px, `${label} ${op.op} x=${px} <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
        expect(py, `${label} ${op.op} y=${py} >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
        expect(py, `${label} ${op.op} y=${py} <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
      }
    } else if (op.op === 'rect' || op.op === 'fillRect' || op.op === 'strokeRect') {
      const m = /^(?:rect|fillRect|strokeRect)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(
        op.geometry,
      );
      expect(m, `${label} unparseable ${op.op}: ${op.geometry}`).not.toBeNull();
      if (m !== null) {
        const rx = Number(m[1]);
        const ry = Number(m[2]);
        const rw = Number(m[3]);
        const rh = Number(m[4]);
        expect(rw, `${label} ${op.op} w >= 0`).toBeGreaterThanOrEqual(0);
        expect(rh, `${label} ${op.op} h >= 0`).toBeGreaterThanOrEqual(0);
        expect(rx, `${label} ${op.op} x >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
        expect(rx + rw, `${label} ${op.op} x+w <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
        expect(ry, `${label} ${op.op} y >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
        expect(ry + rh, `${label} ${op.op} y+h <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
      }
    } else if (op.op === 'arc') {
      const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),/.exec(op.geometry);
      expect(m, `${label} unparseable arc: ${op.geometry}`).not.toBeNull();
      if (m !== null) {
        const acx = Number(m[1]);
        const acy = Number(m[2]);
        const ar = Number(m[3]);
        const arx = Math.abs(ar * sx);
        const ary = Math.abs(ar * sy);
        expect(ar, `${label} arc r >= 0`).toBeGreaterThanOrEqual(0);
        expect(acx - arx, `${label} arc xMin >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
        expect(acx + arx, `${label} arc xMax <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
        expect(acy - ary, `${label} arc yMin >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
        expect(acy + ary, `${label} arc yMax <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
      }
    }
  }

  // Enforce painted stroke extents (centerline +- lineWidth * 0.5 & caps) stay strictly in [ox,ox+sz]x[oy,oy+sz]
  // for all tile sizes >= 4px (at 1px the shared tile mortar lineWidth=1 matches the 1px tile itself).
  if (sz >= 4) {
    for (const s of extractPaintedSegments(ops)) {
      const dx = s.x1 - s.x0;
      const dy = s.y1 - s.y0;
      const len = Math.hypot(dx, dy);
      if (len <= 1e-6) continue;
      const hw = s.lineWidth * 0.5;
      const nx = (-dy / len) * hw;
      const ny = (dx / len) * hw;
      const capX = s.lineCap === 'round' || s.lineCap === 'square' ? (dx / len) * hw : 0;
      const capY = s.lineCap === 'round' || s.lineCap === 'square' ? (dy / len) * hw : 0;
      for (const [px, py] of [
        [s.x0 + nx - capX, s.y0 + ny - capY],
        [s.x0 - nx - capX, s.y0 - ny - capY],
        [s.x1 + nx + capX, s.y1 + ny + capY],
        [s.x1 - nx + capX, s.y1 - ny + capY],
      ] as const) {
        expect(px, `${label} painted seg (${s.style}) x=${px.toFixed(4)} >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
        expect(px, `${label} painted seg (${s.style}) x=${px.toFixed(4)} <= ${ox + sz}`).toBeLessThanOrEqual(
          ox + sz + eps,
        );
        expect(py, `${label} painted seg (${s.style}) y=${py.toFixed(4)} >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
        expect(py, `${label} painted seg (${s.style}) y=${py.toFixed(4)} <= ${oy + sz}`).toBeLessThanOrEqual(
          oy + sz + eps,
        );
      }
    }
  }
}

function extractUniqueRgbaTokens(styles: readonly string[]): string[] {
  const set = new Set<string>();
  const re = /rgba\([^)]+\)/g;
  for (const s of styles) {
    const matches = s.match(re);
    if (matches !== null) {
      for (const m of matches) {
        set.add(m);
      }
    }
  }
  return Array.from(set).sort();
}

// =============================================================================
// Luminance & Machado 2009 Severity 1.0 Linear-RGB CVD Simulation Helpers
// =============================================================================

type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const MACHADO_PROTAN: Matrix3x3 = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];

const MACHADO_DEUTAN: Matrix3x3 = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];

const MACHADO_TRITAN: Matrix3x3 = [
  [1.255528, -0.076749, -0.178779],
  [-0.078411, 0.930809, 0.147602],
  [0.004733, 0.691367, 0.3039],
];

function channelToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function rgbLuminance(r: number, g: number, b: number): number {
  return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b);
}

function simulatedLuminanceRgb(r: number, g: number, b: number, m: Matrix3x3): number {
  const lr = channelToLinear(r);
  const lg = channelToLinear(g);
  const lb = channelToLinear(b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function blendOverRgb(
  fgHex: string,
  bg: { readonly r: number; readonly g: number; readonly b: number },
  alpha: number,
): { readonly r: number; readonly g: number; readonly b: number } {
  const fg = hexToRgb(fgHex);
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function lumContrastRatio(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// =============================================================================
// [WORLD-VIS-3F-ROOM] 3F 镇碑古庭 Sparse Recessed Bronze Seal-Court Room Anchors
// =============================================================================

let activeDom: InstalledSpyDom | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

describe('[WORLD-VIS-3F-ROOM] 3F 镇碑古庭 (seal_court) sparse recessed bronze seal-plinth & carved seal-tablet room anchors', () => {
  const p3 = FLOOR_THEMES[3].palette;
  const anchorWellBedStyle = p3.wallShadowInk;
  const anchorRimInkStyle = p3.crackInk;
  const anchorBevelStyle = withAlpha(p3.wallTrimSubtle, 0.28);
  const anchorBronzeMidStyle = withAlpha(p3.accentMid, 0.22);
  const anchorBronzeDarkStyle = withAlpha(p3.accentDark, 0.4);
  const anchorCoreFaceStyle = withAlpha(p3.floorWash, 0.18);
  const outerBracketStyle = withAlpha(p3.wallTrimStrong, 0.26);
  const outerMortarStyle = withAlpha(p3.crackInk, 0.62);

  function classifyAnchorVariant(ops: readonly RecordedOp[]): 'none' | 'A' | 'B' {
    const segs = extractPaintedSegments(ops);
    const hasWellBed = segs.some((s) => s.style === anchorWellBedStyle);
    if (!hasWellBed) {
      return 'none';
    }
    // Variant B traces an 8-vertex chamfered basalt tablet with 4 diagonal 45-degree corner edges in solid crackInk;
    // Variant A traces an orthogonal square recessed basalt well in solid crackInk.
    const rimSegs = segs.filter((s) => s.style === anchorRimInkStyle);
    const hasDiagonalChamfer = rimSegs.some(
      (s) => Math.abs(s.x1 - s.x0) > 0.25 && Math.abs(s.y1 - s.y0) > 0.25,
    );
    return hasDiagonalChamfer ? 'B' : 'A';
  }

  it('1. renders sparse parity-gated dual-variant anchors (20%-36% density, zero cardinal adjacency, >=3 each variant, zero plain-tile RNG drift, 100% corridor isolation)', () => {
    const size = 48;
    const gridW = 8;
    const gridH = 8;
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const forbiddenAmberPrefix = `rgba(${amberRgb.r}, ${amberRgb.g}, ${amberRgb.b},`;

    const hasAnchorGrid: boolean[][] = Array.from({ length: gridH }, () => Array<boolean>(gridW).fill(false));
    const variantASigs = new Set<string>();
    const variantBSigs = new Set<string>();
    let anchorCount = 0;
    let plainCount = 0;
    let variantACount = 0;
    let variantBCount = 0;

    for (let gy = 0; gy < gridH; gy += 1) {
      const row = hasAnchorGrid[gy];
      for (let gx = 0; gx < gridW; gx += 1) {
        const rec = createRecordingCtx();
        const recRepeat = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, 'none');
        drawThemedFloorSurface(recRepeat.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, 'none');

        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('miter');
        expect(rec.ops, `3F room (${gx},${gy}) must be 100% deterministic`).toEqual(recRepeat.ops);
        assertStrictPaintedBounds(rec.ops, 0, 0, size, `3F room @48px (${gx},${gy})`);

        // Strictly forbid saturated amberPrimary / accentBright on 3F room floor anchors or tiles.
        expect(
          rec.styles.some((s) => s === p3.accentBright || s === PALETTE.amberPrimary || s.startsWith(forbiddenAmberPrefix)),
          `3F room (${gx},${gy}) must never emit bright amberPrimary/accentBright`,
        ).toBe(false);

        const variant = classifyAnchorVariant(rec.ops);
        const isAnchor = variant !== 'none';
        if (row !== undefined) {
          row[gx] = isAnchor;
        }

        if (isAnchor) {
          anchorCount += 1;
          expect(((gx + gy) & 1) === 0, `3F anchor (${gx},${gy}) must be even-parity gated`).toBe(true);
          expect(rec.styles.includes(anchorWellBedStyle)).toBe(true);
          expect(rec.styles.includes(anchorRimInkStyle)).toBe(true);
          expect(rec.styles.includes(anchorBevelStyle)).toBe(true);
          expect(rec.styles.includes(anchorBronzeMidStyle)).toBe(true);
          expect(rec.styles.includes(anchorBronzeDarkStyle)).toBe(true);

          // Restrained warm bronze focal budget (brackets + clasps/rivets/flutes) <= 8% of tile area.
          const allSegs = extractPaintedSegments(rec.ops);
          let warmArea = 0;
          for (const s of allSegs) {
            if (s.style === outerBracketStyle || s.style === anchorBronzeMidStyle) {
              warmArea += Math.hypot(s.x1 - s.x0, s.y1 - s.y0) * s.lineWidth;
            }
          }
          expect(warmArea / (size * size), `3F anchor (${gx},${gy}) warm bronze area <= 8%`).toBeLessThanOrEqual(0.08);

          const geomSig = rec.ops.map((o) => o.geometry).join('|');
          if (variant === 'A') {
            variantACount += 1;
            variantASigs.add(geomSig);
            // Variant A: orthogonal square recessed well + 4 notched corner clasps + double-frame seal core + 4 bronze rivets.
            const bronzeMidSegs = allSegs.filter((s) => s.style === anchorBronzeMidStyle);
            // 16 clasp segments (4 corners x 4 stepped segs) + 4 inner core square edges + 4 bronze rivets = 24 segments.
            expect(bronzeMidSegs.length, `3F Variant A (${gx},${gy}) bronze clasp+core+rivet segments`).toBe(24);
            const bronzeDarkSegs = allSegs.filter((s) => s.style === anchorBronzeDarkStyle);
            expect(bronzeDarkSegs.length, `3F Variant A (${gx},${gy}) outer seal-core frame segments`).toBe(4);
            expect(rec.styles.includes(anchorCoreFaceStyle)).toBe(true);
          } else {
            variantBCount += 1;
            variantBSigs.add(geomSig);
            // Variant B: 8-vertex chamfered basalt tablet + 2 flanking vertical bronze flutes + twin-column carved seal grid.
            const rimSegs = allSegs.filter((s) => s.style === anchorRimInkStyle);
            expect(rimSegs.length, `3F Variant B (${gx},${gy}) 8-vertex chamfered tablet rim`).toBe(8);
            const bronzeMidSegs = allSegs.filter((s) => s.style === anchorBronzeMidStyle);
            expect(bronzeMidSegs.length, `3F Variant B (${gx},${gy}) twin flanking vertical bronze flutes`).toBe(2);
            const bronzeDarkSegs = allSegs.filter((s) => s.style === anchorBronzeDarkStyle);
            // Twin-column seal register: 4 outer rect edges + 1 vertical center pillar + 1 horizontal header bar = 6 segments.
            expect(bronzeDarkSegs.length, `3F Variant B (${gx},${gy}) twin-column carved register grid`).toBe(6);
          }
        } else {
          plainCount += 1;
          expect(rec.styles.includes(anchorWellBedStyle)).toBe(false);
          expect(rec.styles.includes(anchorRimInkStyle)).toBe(false);
          expect(rec.styles.includes(anchorBronzeMidStyle)).toBe(false);
          expect(rec.styles.includes(anchorBronzeDarkStyle)).toBe(false);
        }
      }
    }

    const density = anchorCount / (gridW * gridH);
    expect(density, `3F 8x8 anchor density ${(density * 100).toFixed(1)}% must be >= 20%`).toBeGreaterThanOrEqual(0.2);
    expect(density, `3F 8x8 anchor density ${(density * 100).toFixed(1)}% must be <= 36%`).toBeLessThanOrEqual(0.36);
    expect(plainCount).toBe(gridW * gridH - anchorCount);
    expect(variantACount, '3F 8x8 grid must emit >= 3 Variant A recessed bronze seal-plinths').toBeGreaterThanOrEqual(3);
    expect(variantBCount, '3F 8x8 grid must emit >= 3 Variant B carved ceremonial seal-tablets').toBeGreaterThanOrEqual(3);
    expect(variantASigs.size).toBeGreaterThanOrEqual(1);
    expect(variantBSigs.size).toBeGreaterThanOrEqual(1);
    for (const sigA of variantASigs) {
      expect(variantBSigs.has(sigA), 'Variant A and Variant B must never share pure geometry signature').toBe(false);
    }

    // Zero cardinal (orthogonal) adjacency across positive 8x8 [0..7]x[0..7].
    for (let gy = 0; gy < gridH; gy += 1) {
      const curRow = hasAnchorGrid[gy];
      const nextRow = hasAnchorGrid[gy + 1];
      if (curRow === undefined) continue;
      for (let gx = 0; gx < gridW; gx += 1) {
        if (curRow[gx] !== true) continue;
        if (gx + 1 < gridW) {
          expect(curRow[gx + 1], `3F anchors must not touch horizontally at (${gx},${gy})`).toBe(false);
        }
        if (nextRow !== undefined) {
          expect(nextRow[gx], `3F anchors must not touch vertically at (${gx},${gy})`).toBe(false);
        }
      }
    }

    // Negative 8x8 window [-8..-1]x[-8..-1]: deterministic, bounded, sparse (20%-36%), >=3 each variant, zero cardinal adjacency.
    let negAnchors = 0;
    let negVarA = 0;
    let negVarB = 0;
    const negGrid: boolean[][] = [];
    for (let ny = 0; ny < gridH; ny += 1) {
      const gy = ny - gridH;
      const negRow: boolean[] = [];
      for (let nx = 0; nx < gridW; nx += 1) {
        const gx = nx - gridW;
        const recNegA = createRecordingCtx();
        const recNegB = createRecordingCtx();
        drawThemedFloorSurface(recNegA.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, 'none');
        drawThemedFloorSurface(recNegB.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, 'none');
        expect(recNegA.ops).toEqual(recNegB.ops);
        assertStrictPaintedBounds(recNegA.ops, 0, 0, size, `3F negative room (${gx},${gy})`);
        const v = classifyAnchorVariant(recNegA.ops);
        const isAnc = v !== 'none';
        negRow.push(isAnc);
        if (isAnc) {
          expect(((gx + gy) & 1) === 0, `3F negative anchor (${gx},${gy}) must be even-parity gated`).toBe(true);
          negAnchors += 1;
          if (v === 'A') negVarA += 1;
          else negVarB += 1;
        }
      }
      negGrid.push(negRow);
    }
    const negDensity = negAnchors / (gridW * gridH);
    expect(negDensity, `3F negative 8x8 density ${(negDensity * 100).toFixed(1)}% in [20%, 36%]`).toBeGreaterThanOrEqual(0.2);
    expect(negDensity, `3F negative 8x8 density ${(negDensity * 100).toFixed(1)}% in [20%, 36%]`).toBeLessThanOrEqual(0.36);
    expect(negVarA).toBeGreaterThanOrEqual(3);
    expect(negVarB).toBeGreaterThanOrEqual(3);
    for (let ny = 0; ny < gridH; ny += 1) {
      const curRow = negGrid[ny];
      const nextRow = negGrid[ny + 1];
      if (curRow === undefined) continue;
      for (let nx = 0; nx < gridW; nx += 1) {
        if (curRow[nx] !== true) continue;
        if (nx + 1 < gridW) expect(curRow[nx + 1]).toBe(false);
        if (nextRow !== undefined) expect(nextRow[nx]).toBe(false);
      }
    }

    // Zero plain-tile nextTileRng() drift: every plain tile matches exact pre-change FNV-1a('floor:f3:gx:gy') Mulberry32 stream.
    const floor3Prefix = ((): number => {
      let h = 0x811c9dc5;
      const s = 'floor:f3:';
      for (let i = 0; i < s.length; i += 1) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
      }
      return h >>> 0;
    })();
    const hashF3 = (gx: number, gy: number): number => {
      let h = floor3Prefix;
      const key = `${gx}:${gy}`;
      for (let i = 0; i < key.length; i += 1) {
        h ^= key.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
      }
      return h >>> 0;
    };
    const expectedPlainRolls = (gx: number, gy: number) => {
      let st = hashF3(gx, gy);
      const next = (): number => {
        st = (st + 0x6d2b79f5) >>> 0;
        let t = Math.imul(st ^ (st >>> 15), 1 | st);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const checker = (gx + gy) & 1;
      if (checker !== 0) next(); // pickWashAlpha()
      const cartoucheRoll = next();
      next(); // cartoucheVariant
      const centerMotifRoll = next();
      next(); // centerGlyphVariant
      const crackRoll = next();
      next(); // crackEdge
      next(); // crackPosRatio
      next(); // crackDir
      const patinaRoll = next();
      return { cartoucheRoll, centerMotifRoll, crackRoll, patinaRoll };
    };
    let checkedPlainTiles = 0;
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, 'none');
        if (classifyAnchorVariant(rec.ops) !== 'none') continue;
        checkedPlainTiles += 1;
        const rolls = expectedPlainRolls(gx, gy);
        expect(rec.styles.includes(withAlpha(p3.wallTrimSubtle, 0.32))).toBe(rolls.cartoucheRoll < 0.42);
        expect(rec.styles.includes(withAlpha(p3.crackInk, 0.56))).toBe(rolls.centerMotifRoll < 0.26);
        expect(rec.styles.includes(withAlpha(p3.accentMid, 0.32))).toBe(
          rolls.centerMotifRoll >= 0.26 && rolls.centerMotifRoll < 0.54,
        );
        expect(rec.styles.includes(withAlpha(p3.wallTrimSubtle, 0.22))).toBe(rolls.crackRoll < 0.2);
        expect(rec.styles.includes(withAlpha(p3.accentDark, 0.42))).toBe(rolls.patinaRoll < 0.26);
      }
    }
    expect(checkedPlainTiles).toBeGreaterThanOrEqual(40);

    // 100% corridor isolation: horizontal & vertical 3F corridors emit zero room-anchor well/rim styles.
    for (const axis of ['horizontal', 'vertical'] as const) {
      for (let i = 0; i < 8; i += 1) {
        const gx = axis === 'horizontal' ? i * 2 : 2;
        const gy = axis === 'horizontal' ? 2 : i * 2;
        const corrRec = createRecordingCtx();
        const roomRec = createRecordingCtx();
        drawThemedFloorSurface(corrRec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, axis);
        drawThemedFloorSurface(roomRec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, 'none');
        expect(corrRec.getSaveDepth()).toBe(0);
        expect(corrRec.styles.includes(anchorWellBedStyle), `3F ${axis} corridor must never emit room anchor well bed`).toBe(false);
        expect(corrRec.styles.includes(anchorRimInkStyle), `3F ${axis} corridor must never emit room anchor solid crackInk rim`).toBe(false);
        expect(corrRec.ops.map((o) => o.geometry).join('|')).not.toBe(roomRec.ops.map((o) => o.geometry).join('|'));
      }
    }

    // All 5 floors remain mutually distinct in both pure geometry and color sets across a 6x6 room patch.
    const floorGeomSigs = new Set<string>();
    const floorColorSigs = new Set<string>();
    for (const floor of [1, 2, 3, 4, 5] as const) {
      const rec = createRecordingCtx();
      for (let gy = 0; gy < 6; gy += 1) {
        for (let gx = 0; gx < 6; gx += 1) {
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[floor], gx, gy, gx * size, gy * size, size, 'none');
        }
      }
      floorGeomSigs.add(rec.ops.map((o) => o.geometry).join('|'));
      floorColorSigs.add(Array.from(new Set(rec.styles)).sort().join(','));
    }
    expect(floorGeomSigs.size).toBe(5);
    expect(floorColorSigs.size).toBe(5);
  });

  it('2. enforces exact painted bounds across [1,4,6,8,10,12,15,16,24,40,48,64] & origins (0,0)/(48,96)/(-96,-144), <12px/<16px LOD gating, positive internal clearances & polluted lineCap/lineJoin parity', () => {
    let sampleA: readonly [number, number] | null = null;
    let sampleB: readonly [number, number] | null = null;
    let samplePlain: readonly [number, number] | null = null;

    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, 48, 'none');
        const v = classifyAnchorVariant(rec.ops);
        if (v === 'A' && sampleA === null) sampleA = [gx, gy];
        else if (v === 'B' && sampleB === null) sampleB = [gx, gy];
        else if (v === 'none' && samplePlain === null) samplePlain = [gx, gy];
      }
    }
    expect(sampleA, 'Must locate 3F Variant A anchor tile in 8x8 grid').not.toBeNull();
    expect(sampleB, 'Must locate 3F Variant B anchor tile in 8x8 grid').not.toBeNull();
    expect(samplePlain, 'Must locate 3F plain room tile in 8x8 grid').not.toBeNull();

    const samples: Array<readonly [string, number, number, 'A' | 'B' | 'plain']> = [];
    if (sampleA !== null) samples.push(['sealPlinthA', sampleA[0], sampleA[1], 'A']);
    if (sampleB !== null) samples.push(['sealTabletB', sampleB[0], sampleB[1], 'B']);
    if (samplePlain !== null) samples.push(['plain', samplePlain[0], samplePlain[1], 'plain']);

    const sizes = [1, 4, 6, 8, 10, 12, 15, 16, 20, 24, 40, 48, 64] as const;
    const origins: readonly (readonly [number, number])[] = [
      [0, 0],
      [48, 96],
      [-96, -144],
    ];

    for (const sz of sizes) {
      for (const [ox, oy] of origins) {
        for (const [tag, gx, gy, kind] of samples) {
          const recDirtyA = createRecordingCtx();
          const recDirtyB = createRecordingCtx();
          const recClean = createRecordingCtx();
          recDirtyA.ctx.lineCap = 'round';
          recDirtyA.ctx.lineJoin = 'bevel';
          recDirtyA.ctx.lineWidth = 9.5;
          recDirtyA.ctx.strokeStyle = '#FF00FF';
          recDirtyA.ctx.fillStyle = '#00FF00';
          recDirtyB.ctx.lineCap = 'square';
          recDirtyB.ctx.lineJoin = 'round';
          recDirtyB.ctx.lineWidth = 17.25;
          recDirtyB.ctx.strokeStyle = '#00FFFF';
          recDirtyB.ctx.fillStyle = '#FFFF00';

          drawThemedFloorSurface(recDirtyA.ctx, FLOOR_THEMES[3], gx, gy, ox, oy, sz, 'none');
          drawThemedFloorSurface(recDirtyB.ctx, FLOOR_THEMES[3], gx, gy, ox, oy, sz, 'none');
          drawThemedFloorSurface(recClean.ctx, FLOOR_THEMES[3], gx, gy, ox, oy, sz, 'none');

          expect(recDirtyA.getSaveDepth()).toBe(0);
          expect(recDirtyB.getSaveDepth()).toBe(0);
          expect(recClean.getSaveDepth()).toBe(0);
          expect(recDirtyA.ctx.lineCap, `3F ${tag} @${sz}px must normalize lineCap='butt'`).toBe('butt');
          expect(recDirtyA.ctx.lineJoin, `3F ${tag} @${sz}px must normalize lineJoin='miter'`).toBe('miter');
          expect(recDirtyB.ctx.lineCap).toBe('butt');
          expect(recDirtyB.ctx.lineJoin).toBe('miter');
          expect(recDirtyA.ctx.lineWidth, `3F ${tag} @${sz}px must not leak huge well lineWidth`).toBeCloseTo(
            recClean.ctx.lineWidth,
            6,
          );
          expect(recDirtyA.ctx.strokeStyle).toBe(recClean.ctx.strokeStyle);
          expect(recDirtyA.ctx.fillStyle).toBe(recClean.ctx.fillStyle);
          expect(recDirtyA.ops, `3F ${tag} @${sz}px polluted round/bevel/pen parity`).toEqual(recClean.ops);
          expect(recDirtyB.ops, `3F ${tag} @${sz}px polluted square/round/pen parity`).toEqual(recClean.ops);
          assertStrictPaintedBounds(recClean.ops, ox, oy, sz, `3F ${tag} @${sz}px origin=(${ox},${oy})`);

          if (kind !== 'plain') {
            if (sz < 12) {
              // Strict < 12px LOD gate: skip anchor completely.
              expect(recClean.styles.includes(anchorWellBedStyle), `3F ${tag} @${sz}px must skip anchor <12px`).toBe(false);
              expect(recClean.styles.includes(anchorRimInkStyle)).toBe(false);
              expect(recClean.styles.includes(anchorBronzeMidStyle)).toBe(false);
              expect(recClean.styles.includes(anchorBronzeDarkStyle)).toBe(false);
            } else if (sz < 16) {
              // Strict 12..15px LOD gate: recessed well/tablet + rim + bevel + outer bronze clasps/flutes active,
              // fine >= 16px core face stroke, core/grid frame & rivets gated OFF.
              const segs12 = extractPaintedSegments(recClean.ops);
              expect(recClean.styles.includes(anchorWellBedStyle), `3F ${tag} @${sz}px must draw anchor well/seat`).toBe(true);
              expect(recClean.styles.includes(anchorRimInkStyle)).toBe(true);
              expect(recClean.styles.includes(anchorBevelStyle)).toBe(true);
              expect(recClean.styles.includes(anchorBronzeMidStyle)).toBe(true);
              expect(recClean.styles.includes(anchorBronzeDarkStyle), `3F ${tag} @${sz}px must gate >=16px seal core/grid OFF`).toBe(false);
              expect(
                segs12.some((s) => s.style === anchorCoreFaceStyle),
                `3F ${tag} @${sz}px must gate >=16px central seal face stroke OFF`,
              ).toBe(false);
              if (kind === 'A') {
                expect(
                  segs12.filter((s) => s.style === anchorBronzeMidStyle).length,
                  `3F ${tag} @${sz}px must emit only 16 corner clasp segments (0 inner core/rivets)`,
                ).toBe(16);
              }
            } else {
              // Full >= 16px architectural sculpture.
              const segs16 = extractPaintedSegments(recClean.ops);
              expect(recClean.styles.includes(anchorWellBedStyle)).toBe(true);
              expect(recClean.styles.includes(anchorRimInkStyle)).toBe(true);
              expect(recClean.styles.includes(anchorBevelStyle)).toBe(true);
              expect(recClean.styles.includes(anchorBronzeMidStyle)).toBe(true);
              expect(recClean.styles.includes(anchorBronzeDarkStyle)).toBe(true);
              if (kind === 'A') {
                expect(segs16.some((s) => s.style === anchorCoreFaceStyle)).toBe(true);
                expect(segs16.filter((s) => s.style === anchorBronzeMidStyle).length).toBe(24);
              }
            }

            // Strictly positive internal painted clearances at origin=(0,0) across ALL active anchor sizes >= 12px.
            if (ox === 0 && oy === 0 && sz >= 12) {
              const allSegs = extractPaintedSegments(recClean.ops);
              // Outer concentric seal-square groove (last 4 segs of outerMortarStyle) + 4 outer corner brackets.
              const outerMortarSegs = allSegs.filter((s) => s.style === outerMortarStyle);
              const outerBracketSegs = allSegs.filter((s) => s.style === outerBracketStyle);
              const outerFrameSegs = [...outerMortarSegs.slice(2), ...outerBracketSegs];
              const rimSegs = allSegs.filter((s) => s.style === anchorRimInkStyle);
              const bevelSegs = allSegs.filter((s) => s.style === anchorBevelStyle);
              const bronzeMidSegs = allSegs.filter((s) => s.style === anchorBronzeMidStyle);
              const bronzeDarkSegs = allSegs.filter((s) => s.style === anchorBronzeDarkStyle);

              if (kind === 'A') {
                expect(
                  rimSegs.length,
                  `3F A @${sz}px must gate >=24px central cross-bar ON/OFF (4 well rim + ${sz >= 24 ? 2 : 0} center cross)`,
                ).toBe(sz >= 24 ? 6 : 4);
                const wellRim = rimSegs.slice(0, 4);
                const clasps = bronzeMidSegs.slice(0, 16);
                expect(wellRim.length).toBe(4);
                expect(clasps.length).toBe(16);
                expect(bevelSegs.length).toBe(2);

                expect(minPaintedGap(outerFrameSegs, wellRim), `3F A @${sz}px outer->wellRim > 0`).toBeGreaterThan(0);
                expect(minPaintedGap(wellRim, clasps), `3F A @${sz}px wellRim->clasps > 0`).toBeGreaterThan(0);
                expect(minPaintedGap(wellRim, bevelSegs), `3F A @${sz}px wellRim->bevel > 0`).toBeGreaterThan(0);
                expect(minPaintedGap(clasps, bevelSegs), `3F A @${sz}px clasps->bevel > 0`).toBeGreaterThan(0);

                if (sz >= 16) {
                  const coreOuter = bronzeDarkSegs;
                  const coreInner = bronzeMidSegs.slice(16, 20);
                  const rivets = bronzeMidSegs.slice(20, 24);
                  expect(coreOuter.length).toBe(4);
                  expect(coreInner.length).toBe(4);
                  expect(rivets.length).toBe(4);

                  expect(minPaintedGap(clasps, coreOuter), `3F A @${sz}px clasps->coreOuter > 0`).toBeGreaterThan(0);
                  expect(minPaintedGap(bevelSegs, coreOuter), `3F A @${sz}px bevel->coreOuter > 0`).toBeGreaterThan(0);
                  expect(minPaintedGap(coreOuter, coreInner), `3F A @${sz}px coreOuter->coreInner > 0`).toBeGreaterThan(0);
                  expect(minPaintedGap(rivets, clasps), `3F A @${sz}px rivets->clasps > 0`).toBeGreaterThan(0);
                  expect(minPaintedGap(rivets, coreOuter), `3F A @${sz}px rivets->coreOuter > 0`).toBeGreaterThan(0);

                  if (sz >= 24) {
                    const centerBar = rimSegs.slice(4);
                    expect(centerBar.length).toBe(2);
                    expect(minPaintedGap(coreInner, centerBar), `3F A @${sz}px coreInner->centerBar > 0`).toBeGreaterThan(0);
                  }
                }
              } else {
                expect(
                  bevelSegs.length,
                  `3F B @${sz}px must gate >=24px twin column inscription ticks ON/OFF (3 bevel + ${sz >= 24 ? 2 : 0} ticks)`,
                ).toBe(sz >= 24 ? 5 : 3);
                const tabRim = rimSegs;
                const flutes = bronzeMidSegs;
                const tabBevel = bevelSegs.slice(0, 3);
                expect(tabRim.length).toBe(8);
                expect(flutes.length).toBe(2);
                expect(tabBevel.length).toBe(3);

                expect(minPaintedGap(outerFrameSegs, tabRim), `3F B @${sz}px outer->tabRim > 0`).toBeGreaterThan(0);
                expect(minPaintedGap(tabRim, tabBevel), `3F B @${sz}px tabRim->bevel > 0`).toBeGreaterThan(0);
                expect(minPaintedGap(tabRim, flutes), `3F B @${sz}px tabRim->flutes > 0`).toBeGreaterThan(0);
                expect(minPaintedGap(tabBevel, flutes), `3F B @${sz}px bevel->flutes > 0`).toBeGreaterThan(0);

                if (sz >= 16) {
                  const gridSegs = bronzeDarkSegs;
                  expect(gridSegs.length).toBe(6);
                  expect(minPaintedGap(flutes, gridSegs), `3F B @${sz}px flutes->grid > 0`).toBeGreaterThan(0);
                  expect(minPaintedGap(tabBevel, gridSegs), `3F B @${sz}px bevel->grid > 0`).toBeGreaterThan(0);
                  expect(minPaintedGap(tabRim, gridSegs), `3F B @${sz}px tabRim->grid > 0`).toBeGreaterThan(0);

                  if (sz >= 24) {
                    const colStrokes = bevelSegs.slice(3);
                    expect(colStrokes.length).toBe(2);
                    expect(minPaintedGap(gridSegs, colStrokes), `3F B @${sz}px grid->colStrokes > 0`).toBeGreaterThan(0);
                  }
                }
              }
            }
          }
        }
      }
    }
  });

  it('3. enforces L<=0.022 & deltaL<=0.022 < L(wallCap), Normal + Machado P/D/T CVD >=4.5:1 across all 9 core foregrounds & 11 markers, 0 globalAlpha accesses across 3 hostile modes, 0 cache churn & 0 steady redraws', () => {
    const baseRgb = hexToRgb(p3.floorBase);
    const baseLum = rgbLuminance(baseRgb.r, baseRgb.g, baseRgb.b);
    const wallCapRgb = hexToRgb(p3.wallCap);
    const wallCapLum = rgbLuminance(wallCapRgb.r, wallCapRgb.g, wallCapRgb.b);

    const shadowRgb = hexToRgb(p3.wallShadowInk);
    const crackRgb = hexToRgb(p3.crackInk);
    const coreFaceRgb = blendOverRgb(p3.floorWash, shadowRgb, 0.18);

    const surfaces = [
      ['3F anchor recessed well bed (wallShadowInk)', shadowRgb],
      ['3F anchor incised rim/bar (crackInk)', crackRgb],
      ['3F anchor Variant A central seal face (floorWash@0.18 over wallShadowInk)', coreFaceRgb],
      ['3F anchor aged-bronze frame over well (accentDark@0.40 over wallShadowInk)', blendOverRgb(p3.accentDark, shadowRgb, 0.4)],
      [
        '3F anchor aged-bronze frame over seal face (accentDark@0.40 over floorWash@0.18/wallShadowInk)',
        blendOverRgb(p3.accentDark, coreFaceRgb, 0.4),
      ],
      ['3F anchor lower-right bevel (wallTrimSubtle@0.28 over wallShadowInk)', blendOverRgb(p3.wallTrimSubtle, shadowRgb, 0.28)],
      ['3F anchor bronze clasps/rivets/flutes (accentMid@0.22 over wallShadowInk)', blendOverRgb(p3.accentMid, shadowRgb, 0.22)],
      [
        '3F anchor inner bronze seal frame (accentMid@0.22 over floorWash@0.18/wallShadowInk)',
        blendOverRgb(p3.accentMid, coreFaceRgb, 0.22),
      ],
    ] as const;

    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;

    // 9 core dungeon foregrounds (玩家、遭遇、遗物坛、憩息灯台、宝库、祭坛、精锐、机关、石阶) + all 11 room markers + HUD text tokens.
    const coreForegrounds: readonly (readonly [string, string])[] = [
      ['player:allyTeal', PALETTE.allyTeal],
      ['player:textPrimary', PALETTE.textPrimary],
      ['encounter:foeOchre', PALETTE.foeOchre],
      ['relic:jadeBright', PALETTE.jadeBright],
      ['sanctuary:allyTeal', PALETTE.allyTeal],
      ['vault:amberBright', PALETTE.amberBright],
      ['altar:weaknessViolet', PALETTE.weaknessViolet],
      ['elite:foeOchre', PALETTE.foeOchre],
      ['trap:dangerCoral', PALETTE.dangerCoral],
      ['stairs:amberBright', PALETTE.amberBright],
    ];
    const allElevenMarkers: Readonly<Record<Exclude<RoomMarker, 'none'>, string>> = {
      entrance: PALETTE.textPrimary,
      encounter: PALETTE.foeOchre,
      relic: PALETTE.jadeBright,
      sanctuary: PALETTE.allyTeal,
      exit: PALETTE.amberBright,
      boss: PALETTE.dangerCoral,
      vault: PALETTE.amberBright,
      trap: PALETTE.dangerCoral,
      altar: PALETTE.weaknessViolet,
      elite: PALETTE.foeOchre,
      secret: PALETTE.jadeBright,
    };
    const allTokens: readonly (readonly [string, string])[] = [
      ...coreForegrounds,
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ...Object.entries(allElevenMarkers).map(([k, v]) => [`marker:${k}`, v] as const),
    ];

    for (const [label, bgRgb] of surfaces) {
      const lum = rgbLuminance(bgRgb.r, bgRgb.g, bgRgb.b);
      const deltaL = Math.abs(lum - baseLum);
      expect(lum, `${label} L=${lum.toFixed(5)} must stay <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(deltaL, `${label} deltaL=${deltaL.toFixed(5)} must stay <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(deltaL, `${label} deltaL=${deltaL.toFixed(5)} must stay < L(wallCap)=${wallCapLum.toFixed(5)}`).toBeLessThan(
        wallCapLum,
      );

      for (const [fgName, fgHex] of allTokens) {
        const fgRgb = hexToRgb(fgHex);
        const normalCr = lumContrastRatio(rgbLuminance(fgRgb.r, fgRgb.g, fgRgb.b), lum);
        expect(normalCr, `${label} vs ${fgName} [Normal] = ${normalCr.toFixed(3)}:1`).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of cvdModes) {
          const cvdCr = lumContrastRatio(
            simulatedLuminanceRgb(fgRgb.r, fgRgb.g, fgRgb.b, matrix),
            simulatedLuminanceRgb(bgRgb.r, bgRgb.g, bgRgb.b, matrix),
          );
          expect(cvdCr, `${label} vs ${fgName} [${modeName}] = ${cvdCr.toFixed(3)}:1`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // 0 ctx.globalAlpha reads & 0 writes across all 3 hostile globalAlpha modes on 3F room anchor & plain tiles.
    const hostileModes: readonly HostileGlobalAlphaMode[] = [
      'readonly-getter',
      'throwing-getter-and-setter',
      'throwing-setter-only',
    ];
    for (const mode of hostileModes) {
      for (let gy = 0; gy < 6; gy += 1) {
        for (let gx = 0; gx < 6; gx += 1) {
          const rec = createRecordingCtx({ hostileMode: mode });
          expect(
            () => drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, 48, 'none'),
            `3F room (${gx},${gy}) hostile globalAlpha mode=${mode}`,
          ).not.toThrow();
          expect(rec.counts.globalAlphaReads, `3F room (${gx},${gy}) ${mode} reads`).toBe(0);
          expect(rec.counts.globalAlphaWrites, `3F room (${gx},${gy}) ${mode} writes`).toBe(0);
          expect(rec.getSaveDepth()).toBe(0);
        }
      }
    }

    // Zero WITH_ALPHA_CACHE churn across two distant 100-tile 3F room + corridor windows (<= 27 total tokens).
    const axes: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];
    const win1 = new Set<string>();
    const win2 = new Set<string>();
    for (let gy = 0; gy < 10; gy += 1) {
      for (let gx = 0; gx < 10; gx += 1) {
        for (const axis of axes) {
          const r1 = createRecordingCtx();
          drawThemedFloorSurface(r1.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, 48, axis);
          for (const t of extractUniqueRgbaTokens(r1.styles)) win1.add(t);

          const r2 = createRecordingCtx();
          drawThemedFloorSurface(r2.ctx, FLOOR_THEMES[3], 180 + gx, 140 + gy, 0, 0, 48, axis);
          for (const t of extractUniqueRgbaTokens(r2.styles)) win2.add(t);
        }
      }
    }
    expect(win1.size, `3F room+corridor finite constant rgba set (got ${win1.size})`).toBeLessThanOrEqual(27);
    expect(Array.from(win2).sort()).toEqual(Array.from(win1).sort());

    // Static cache steady-state check: 0 static redraws across animation frames on a 3F room viewport
    // (no corridors, so accentMid@0.22 & accentDark@0.40 prove live 3F room anchor rendering into static cache).
    disposeTileCaches();
    activeDom = installSpyDom();
    const width = 10;
    const height = 8;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const inRoom = x >= 1 && x <= 8 && y >= 1 && y <= 6;
        cells.push({
          x,
          y,
          walkable: inRoom,
          fog: 'visible',
          marker: x === 2 && y === 3 ? 'relic' : x === 5 && y === 5 ? 'altar' : 'none',
          hasLantern: x === 4 && y === 1,
        });
      }
    }
    const view3F: DungeonRenderView = {
      floor: 3,
      width,
      height,
      playerX: 3,
      playerY: 3,
      cells,
    };
    const main = createRecordingCtx();
    drawDungeonViewport(main.ctx, view3F, VIEWPORT.width, VIEWPORT.height, 0);
    const sc = activeDom.findStaticDungeonCanvas();
    expect(sc).toBeDefined();
    if (sc !== undefined) {
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);
      expect(
        sc.ctxHandle.styles.includes(anchorBronzeMidStyle),
        '3F room-only viewport static cache must render 3F room anchor bronze clasps/flutes',
      ).toBe(true);
      expect(
        sc.ctxHandle.styles.includes(anchorBronzeDarkStyle),
        '3F room-only viewport static cache must render 3F room anchor bronze core/grid',
      ).toBe(true);
      for (const t of [0.25, 0.9, 1.75, 3.1] as const) {
        sc.ctxHandle.reset();
        main.reset();
        drawDungeonViewport(
          main.ctx,
          { ...view3F, cells: view3F.cells.map((c) => ({ ...c })) },
          VIEWPORT.width,
          VIEWPORT.height,
          t,
        );
        expect(main.getSaveDepth()).toBe(0);
        expect(sc.ctxHandle.counts.stroke, `3F steady frame t=${t}: 0 static strokes`).toBe(0);
        expect(sc.ctxHandle.counts.fill, `3F steady frame t=${t}: 0 static fills`).toBe(0);
        expect(sc.ctxHandle.counts.fillRect, `3F steady frame t=${t}: 0 static fillRects`).toBe(0);
        expect(sc.ctxHandle.counts.clearRect, `3F steady frame t=${t}: 0 static clearRects`).toBe(0);
      }
    }

    // Static source hygiene: module seed constant, zero heap allocs, zero raw globalAlpha, zero `!` / `any`.
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    expect(themesSrc).toContain("const SEED_PREFIX_SEAL_COURT_PLINTH = hashVisualSeed('floor:f3:plinth:');");
    for (const fnSig of [
      'function traceSealCourtChamferRect(',
      'function drawSealCourtPlinthAnchor(',
      'function drawSealCourtFloor(',
    ] as const) {
      const start = themesSrc.indexOf(fnSig);
      expect(start, `src/render/floorThemes.ts must define ${fnSig}`).toBeGreaterThan(-1);
      const end = themesSrc.indexOf('\n}\n', start + 1);
      expect(end).toBeGreaterThan(start);
      const body = themesSrc.slice(start, end + 2);
      expect(body, `${fnSig} must not use template literals`).not.toContain('`');
      expect(body, `${fnSig} must not allocate arrow closures`).not.toContain('=>');
      expect(body, `${fnSig} must not allocate objects with new`).not.toContain('new ');
      expect(body, `${fnSig} must not allocate arrays`).not.toContain('Array(');
      expect(body, `${fnSig} must not call setLineDash`).not.toContain('setLineDash');
      expect(body, `${fnSig} must not access globalAlpha`).not.toContain('globalAlpha');
      expect(body, `${fnSig} must not use accentBright`).not.toContain('accentBright');
      expect(body, `${fnSig} must not use amberPrimary`).not.toContain('amberPrimary');
      expect(body, `${fnSig} must not use ! non-null assertions`).not.toMatch(/[\w)\]]!\s*[.[,;)]/);
    }
  });
});
