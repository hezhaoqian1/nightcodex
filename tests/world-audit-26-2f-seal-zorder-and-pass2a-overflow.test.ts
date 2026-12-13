import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { withAlpha } from '../src/render/palette';
import {
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  disposeTileCaches,
  drawDungeonViewport,
  drawFloorRoomSeal,
  drawLanternSconce,
  drawStaticDungeonPass,
  drawWallRoomSeal,
  type DungeonRenderCell,
  type DungeonRenderView,
  type TileRenderInput,
} from '../src/render/tiles';

interface RecordedArc {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
}

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface PathBounds {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface RecordedOp {
  readonly index: number;
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'drawImage';
  readonly style: string;
  readonly alpha: number;
  readonly arcs: readonly RecordedArc[];
  readonly rect: RecordedRect | null;
  readonly bounds: PathBounds | null;
}

interface NonFiniteCall {
  readonly method: string;
  readonly args: readonly number[];
}

interface AuditRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly nonFiniteCalls: NonFiniteCall[];
  readonly getSaveDepth: () => number;
  readonly getSaveCount: () => number;
  readonly getRestoreCount: () => number;
  readonly getTotalCallCount: () => number;
  readonly reset: () => void;
}

function createAuditRecorder(opts: { readonly failDrawImage?: boolean } = {}): AuditRecorder {
  const ops: RecordedOp[] = [];
  const nonFiniteCalls: NonFiniteCall[] = [];
  let globalAlpha = 1;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let lineDash: number[] = [];
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let saveDepth = 0;
  let saveCount = 0;
  let restoreCount = 0;
  let totalCallCount = 0;

  let pendingArcs: RecordedArc[] = [];
  let pendingRects: RecordedRect[] = [];
  let pendingBounds: PathBounds | null = null;

  const checkFinite = (method: string, args: readonly number[]): void => {
    totalCallCount += 1;
    for (let i = 0; i < args.length; i += 1) {
      const v = args[i];
      if (v === undefined || !Number.isFinite(v)) {
        nonFiniteCalls.push({ method, args: [...args] });
        return;
      }
    }
  };

  const expandBounds = (px: number, py: number): void => {
    if (!Number.isFinite(px) || !Number.isFinite(py)) return;
    if (pendingBounds === null) {
      pendingBounds = { minX: px, maxX: px, minY: py, maxY: py };
    } else {
      pendingBounds = {
        minX: Math.min(pendingBounds.minX, px),
        maxX: Math.max(pendingBounds.maxX, px),
        minY: Math.min(pendingBounds.minY, py),
        maxY: Math.max(pendingBounds.maxY, py),
      };
    }
  };

  interface StackFrame {
    readonly globalAlpha: number;
    readonly fillStyle: string;
    readonly strokeStyle: string;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly lineDash: number[];
    readonly tx: number;
    readonly ty: number;
    readonly sx: number;
    readonly sy: number;
  }
  const stack: StackFrame[] = [];

  const fmtStyle = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (v !== null && typeof v === 'object' && '__gradKey' in v) {
      return String((v as { readonly __gradKey: string }).__gradKey);
    }
    return 'obj';
  };

  const raw: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha=', [v]);
      globalAlpha = v;
    },
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = fmtStyle(v);
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = fmtStyle(v);
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth=', [v]);
      lineWidth = v;
    },
    get lineCap(): CanvasLineCap {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin(): CanvasLineJoin {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    miterLimit: 10,
    globalCompositeOperation: 'source-over',
    save(): void {
      totalCallCount += 1;
      saveDepth += 1;
      saveCount += 1;
      stack.push({
        globalAlpha,
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
        tx,
        ty,
        sx,
        sy,
      });
    },
    restore(): void {
      totalCallCount += 1;
      saveDepth -= 1;
      restoreCount += 1;
      const snap = stack.pop();
      if (snap !== undefined) {
        globalAlpha = snap.globalAlpha;
        fillStyle = snap.fillStyle;
        strokeStyle = snap.strokeStyle;
        lineWidth = snap.lineWidth;
        lineCap = snap.lineCap;
        lineJoin = snap.lineJoin;
        lineDash = snap.lineDash;
        tx = snap.tx;
        ty = snap.ty;
        sx = snap.sx;
        sy = snap.sy;
      }
    },
    translate(dx: number, dy: number): void {
      checkFinite('translate', [dx, dy]);
      tx += dx * sx;
      ty += dy * sy;
    },
    scale(nsx: number, nsy: number): void {
      checkFinite('scale', [nsx, nsy]);
      sx *= nsx;
      sy *= nsy;
    },
    rotate(angle: number): void {
      checkFinite('rotate', [angle]);
    },
    setLineDash(segments: number[]): void {
      totalCallCount += 1;
      lineDash = Array.isArray(segments) ? [...segments] : [];
    },
    beginPath(): void {
      totalCallCount += 1;
      pendingArcs = [];
      pendingRects = [];
      pendingBounds = null;
    },
    closePath(): void {
      totalCallCount += 1;
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      expandBounds(tx + x * sx, ty + y * sy);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      expandBounds(tx + x * sx, ty + y * sy);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      expandBounds(tx + cpx * sx, ty + cpy * sy);
      expandBounds(tx + x * sx, ty + y * sy);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      expandBounds(tx + cp1x * sx, ty + cp1y * sy);
      expandBounds(tx + cp2x * sx, ty + cp2y * sy);
      expandBounds(tx + x * sx, ty + y * sy);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', [x, y, w, h]);
      const rx = tx + x * sx;
      const ry = ty + y * sy;
      const rw = w * sx;
      const rh = h * sy;
      pendingRects.push({ x: rx, y: ry, w: rw, h: rh });
      expandBounds(rx, ry);
      expandBounds(rx + rw, ry + rh);
    },
    arc(cx: number, cy: number, r: number, startAngle: number, endAngle: number): void {
      checkFinite('arc', [cx, cy, r, startAngle, endAngle]);
      const acx = tx + cx * sx;
      const acy = ty + cy * sy;
      const ar = r * Math.abs(sx);
      pendingArcs.push({ cx: acx, cy: acy, r: ar });
      expandBounds(acx - ar, acy - ar);
      expandBounds(acx + ar, acy + ar);
    },
    ellipse(
      cx: number,
      cy: number,
      rx: number,
      ry: number,
      rot: number,
      startAngle: number,
      endAngle: number,
    ): void {
      checkFinite('ellipse', [cx, cy, rx, ry, rot, startAngle, endAngle]);
    },
    clip(): void {
      totalCallCount += 1;
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', [x, y, w, h]);
    },
    fill(): void {
      totalCallCount += 1;
      ops.push({
        index: ops.length,
        op: 'fill',
        style: fillStyle,
        alpha: globalAlpha,
        arcs: [...pendingArcs],
        rect: pendingRects[0] ?? null,
        bounds: pendingBounds,
      });
    },
    stroke(): void {
      totalCallCount += 1;
      ops.push({
        index: ops.length,
        op: 'stroke',
        style: strokeStyle,
        alpha: globalAlpha,
        arcs: [...pendingArcs],
        rect: pendingRects[0] ?? null,
        bounds: pendingBounds,
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      const rx = tx + x * sx;
      const ry = ty + y * sy;
      const rw = w * sx;
      const rh = h * sy;
      ops.push({
        index: ops.length,
        op: 'fillRect',
        style: fillStyle,
        alpha: globalAlpha,
        arcs: [],
        rect: { x: rx, y: ry, w: rw, h: rh },
        bounds: {
          minX: Math.min(rx, rx + rw),
          maxX: Math.max(rx, rx + rw),
          minY: Math.min(ry, ry + rh),
          maxY: Math.max(ry, ry + rh),
        },
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', [x, y, w, h]);
      const rx = tx + x * sx;
      const ry = ty + y * sy;
      const rw = w * sx;
      const rh = h * sy;
      ops.push({
        index: ops.length,
        op: 'strokeRect',
        style: strokeStyle,
        alpha: globalAlpha,
        arcs: [],
        rect: { x: rx, y: ry, w: rw, h: rh },
        bounds: {
          minX: Math.min(rx, rx + rw),
          maxX: Math.max(rx, rx + rw),
          minY: Math.min(ry, ry + rh),
          maxY: Math.max(ry, ry + rh),
        },
      });
    },
    drawImage(_img: unknown, ...nums: number[]): void {
      checkFinite('drawImage', nums);
      if (opts.failDrawImage === true) {
        throw new Error('simulated drawImage failure');
      }
      ops.push({
        index: ops.length,
        op: 'drawImage',
        style: 'image',
        alpha: globalAlpha,
        arcs: [],
        rect: null,
        bounds: null,
      });
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      const grad = {
        __gradKey: `L(${x0.toFixed(1)},${y0.toFixed(1)},${x1.toFixed(1)},${y1.toFixed(1)})`,
        addColorStop(): void {
          // no-op
        },
      };
      return grad as unknown as CanvasGradient;
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): CanvasGradient {
      checkFinite('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      const grad = {
        __gradKey: `R(${x0.toFixed(1)},${y0.toFixed(1)},${r0.toFixed(1)},${x1.toFixed(1)},${y1.toFixed(1)},${r1.toFixed(1)})`,
        addColorStop(): void {
          // no-op
        },
      };
      return grad as unknown as CanvasGradient;
    },
  };

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    ops,
    nonFiniteCalls,
    getSaveDepth: () => saveDepth,
    getSaveCount: () => saveCount,
    getRestoreCount: () => restoreCount,
    getTotalCallCount: () => totalCallCount,
    reset: () => {
      ops.length = 0;
      nonFiniteCalls.length = 0;
      totalCallCount = 0;
    },
  };
}

interface CapturedOffscreenCanvas {
  readonly width: number;
  readonly height: number;
  readonly rec: AuditRecorder;
}

interface SpyDomHandle {
  readonly canvases: readonly CapturedOffscreenCanvas[];
  readonly findStaticCanvas: (vpW?: number, vpH?: number) => CapturedOffscreenCanvas | undefined;
  readonly restore: () => void;
}

function installSpyDom(): SpyDomHandle {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: CapturedOffscreenCanvas[] = [];

  const mockDoc = {
    createElement(tag: string): unknown {
      if (tag.toLowerCase() !== 'canvas') {
        return {};
      }
      const rec = createAuditRecorder();
      let width = 0;
      let height = 0;
      const entry: CapturedOffscreenCanvas = {
        get width() {
          return width;
        },
        get height() {
          return height;
        },
        rec,
      };
      canvases.push(entry);
      return {
        get width() {
          return width;
        },
        set width(v: number) {
          width = v;
        },
        get height() {
          return height;
        },
        set height(v: number) {
          height = v;
        },
        getContext(kind: string): CanvasRenderingContext2D | null {
          return kind === '2d' ? rec.ctx : null;
        },
      };
    },
  };

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: mockDoc,
  });

  return {
    canvases,
    findStaticCanvas: (vpW = VIEWPORT.width, vpH = VIEWPORT.height) =>
      canvases.find((c) => c.width > vpW && c.height > vpH),
    restore(): void {
      if (prevDescriptor !== undefined) {
        Object.defineProperty(globalThis, 'document', prevDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).document;
      }
    },
  };
}

function resolveViewportTileSize(width: number, height: number, gridW: number, gridH: number): number {
  const raw = Math.floor(Math.min((width * 0.72) / gridW, (height * 0.76) / gridH));
  return Math.max(48, Math.min(64, raw));
}

function isBoundsInTile(
  bounds: PathBounds | null,
  tileLeft: number,
  tileTop: number,
  tileSize: number,
): boolean {
  return (
    bounds !== null &&
    bounds.minX >= tileLeft - 0.5 &&
    bounds.maxX <= tileLeft + tileSize + 0.5 &&
    bounds.minY >= tileTop - 0.5 &&
    bounds.maxY <= tileTop + tileSize + 0.5
  );
}

const F2_PEDESTAL_MARKERS: ReadonlySet<RoomMarker> = new Set<RoomMarker>([
  'vault',
  'altar',
  'sanctuary',
  'relic',
  'elite',
  'secret',
  'exit',
]);

let activeDom: SpyDomHandle | null = null;

afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
  disposeTileCaches();
});

describe('[WORLD-AUD-26.3][P1] 2F Stele Cloister visible static floor seals deferred past Pass 2a-mist (#0066E0/#34CCF6) into Pass 2b', () => {
  it('1. renders all visible 2F static floor seals strictly 1x AFTER last #0066E0/#34CCF6 mist op at both ts=48 and ts=64 (cached & freshBlitOk=false direct fallback) while keeping explored seal baked in StaticDungeonCache', () => {
    const p2 = FLOOR_THEMES[2].palette;
    const wellStyle2 = withAlpha(p2.abyssBg, 0.34);
    const grooveStyle2 = withAlpha(p2.abyssBg, 0.72);

    const visibleMarkersSpec: readonly { readonly x: number; readonly y: number; readonly marker: RoomMarker }[] = [
      { x: 2, y: 2, marker: 'vault' },
      { x: 3, y: 2, marker: 'altar' },
      { x: 4, y: 2, marker: 'sanctuary' },
      { x: 5, y: 2, marker: 'relic' },
      { x: 6, y: 2, marker: 'entrance' },
      { x: 2, y: 4, marker: 'elite' },
      { x: 3, y: 4, marker: 'secret' },
      { x: 5, y: 4, marker: 'trap' },
      { x: 6, y: 4, marker: 'encounter' },
    ];
    const exploredMarkerCoord = { x: 4, y: 4, marker: 'exit' as RoomMarker };

    const scenarios: readonly {
      readonly label: string;
      readonly gridW: number;
      readonly gridH: number;
      readonly expectedTileSize: number;
      readonly failDrawImage: boolean;
    }[] = [
      { label: 'ts=64 cached', gridW: 9, gridH: 7, expectedTileSize: 64, failDrawImage: false },
      { label: 'ts=48 cached', gridW: 20, gridH: 12, expectedTileSize: 48, failDrawImage: false },
      { label: 'ts=64 freshBlitOk=false direct fallback', gridW: 9, gridH: 7, expectedTileSize: 64, failDrawImage: true },
    ];

    for (const sc of scenarios) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
        activeDom = null;
      }
      const ts = resolveViewportTileSize(VIEWPORT.width, VIEWPORT.height, sc.gridW, sc.gridH);
      expect(ts, `${sc.label}: tileSize`).toBe(sc.expectedTileSize);

      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < sc.gridH; y += 1) {
        for (let x = 0; x < sc.gridW; x += 1) {
          const isBorderWall = x === 0 || y === 0 || x === sc.gridW - 1 || y === sc.gridH - 1;
          let marker: RoomMarker = 'none';
          let fog: FogState = 'visible';
          for (const spec of visibleMarkersSpec) {
            if (x === spec.x && y === spec.y) {
              marker = spec.marker;
              fog = 'visible';
            }
          }
          if (x === exploredMarkerCoord.x && y === exploredMarkerCoord.y) {
            marker = exploredMarkerCoord.marker;
            fog = 'explored';
          }
          cells.push({
            x,
            y,
            walkable: !isBorderWall,
            fog,
            marker,
            hasLantern: x === 1 && y === 1,
            isCorridor: false,
          });
        }
      }

      const camX = 4;
      const camY = 3;
      const view: DungeonRenderView = {
        width: sc.gridW,
        height: sc.gridH,
        floor: 2,
        playerX: camX,
        playerY: camY,
        cells,
      };

      activeDom = installSpyDom();
      const vpRec = createAuditRecorder({ failDrawImage: sc.failDrawImage });
      drawDungeonViewport(vpRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.6, {
        skipPlayerToken: true,
        cameraX: camX,
        cameraY: camY,
      });

      expect(vpRec.getSaveDepth(), `${sc.label}: saveDepth`).toBe(0);
      expect(vpRec.nonFiniteCalls, `${sc.label}: 0 non-finite calls`).toHaveLength(0);

      // 1. StaticDungeonCache MUST bake ONLY the 1 explored seal (0 baked visible seals).
      //    On `freshBlitOk=false`, releaseCanvasBacking zeroes offscreen dims; verify explored seal
      //    paints directly on vpRec at 0.78 alpha strictly BEFORE mist while visible seals stay deferred!
      const mistRibbonFills = vpRec.ops.filter(
        (o) => o.op === 'fill' && o.style === STELE_MIST_RIBBON_PIGMENT,
      );
      const mistFilamentStrokes = vpRec.ops.filter(
        (o) => o.op === 'stroke' && o.style === STELE_MIST_FILAMENT_PIGMENT,
      );
      expect(mistRibbonFills.length, `${sc.label}: #0066E0 mist ribbon fills emitted`).toBeGreaterThan(0);
      expect(mistFilamentStrokes.length, `${sc.label}: #34CCF6 mist filament strokes emitted`).toBeGreaterThan(0);
      const firstMistIdx = Math.min(
        ...mistRibbonFills.map((o) => o.index),
        ...mistFilamentStrokes.map((o) => o.index),
      );
      const lastMistIdx = Math.max(
        ...mistRibbonFills.map((o) => o.index),
        ...mistFilamentStrokes.map((o) => o.index),
      );

      if (!sc.failDrawImage) {
        const staticCanvas = activeDom.findStaticCanvas(VIEWPORT.width, VIEWPORT.height);
        expect(staticCanvas, `${sc.label}: staticCanvas created`).toBeDefined();
        if (staticCanvas !== undefined) {
          const bakedWells = staticCanvas.rec.ops.filter(
            (o) => o.op === 'fill' && o.style === wellStyle2 && o.arcs.length > 0,
          );
          expect(
            bakedWells,
            `${sc.label}: StaticDungeonCache must bake ONLY explored exit (1 well; 0 baked visible seals)`,
          ).toHaveLength(1);
          expect(bakedWells[0]?.alpha ?? 0).toBeCloseTo(0.78, 5);
        }
      } else {
        const preMistWells = vpRec.ops.filter(
          (o) => o.index < firstMistIdx && o.op === 'fill' && o.style === wellStyle2 && o.arcs.length > 0,
        );
        expect(
          preMistWells,
          `${sc.label}: direct fallback must bake ONLY explored exit before mist (1 well; 0 visible seals)`,
        ).toHaveLength(1);
        expect(preMistWells[0]?.alpha ?? 0).toBeCloseTo(0.78, 5);
      }

      // 3. Every visible static floor seal paints strictly 1x AFTER lastMistIdx
      const originX = Math.round(VIEWPORT.width * 0.5 - (camX + 0.5) * ts);
      const originY = Math.round(VIEWPORT.height * 0.5 - (camY + 0.5) * ts);
      const ringR = ts * 0.34;

      for (const spec of visibleMarkersSpec) {
        const tileLeft = originX + spec.x * ts;
        const tileTop = originY + spec.y * ts;
        const cx = tileLeft + ts * 0.5;
        const cy = tileTop + ts * 0.5;

        const wells = vpRec.ops.filter(
          (o) =>
            o.op === 'fill' &&
            o.style === wellStyle2 &&
            o.arcs.some(
              (a) =>
                Math.abs(a.cx - cx) < 0.6 &&
                Math.abs(a.cy - cy) < 0.6 &&
                Math.abs(a.r - ringR) < 0.6,
            ),
        );
        const grooves = vpRec.ops.filter(
          (o) =>
            o.op === 'stroke' &&
            o.style === grooveStyle2 &&
            o.arcs.some(
              (a) =>
                Math.abs(a.cx - cx) < 0.6 &&
                Math.abs(a.cy - cy) < 0.6 &&
                Math.abs(a.r - ringR) < 0.6,
            ),
        );
        expect(wells, `${sc.label}/${spec.marker}: medallion well drawn strictly 1x`).toHaveLength(1);
        expect(grooves, `${sc.label}/${spec.marker}: outer groove drawn strictly 1x`).toHaveLength(1);
        expect(
          wells[0]?.index ?? -1,
          `${sc.label}/${spec.marker}: medallion well must paint strictly AFTER last 2F mist op (${lastMistIdx})`,
        ).toBeGreaterThan(lastMistIdx);
        expect(
          grooves[0]?.index ?? -1,
          `${sc.label}/${spec.marker}: outer groove must paint strictly AFTER last 2F mist op (${lastMistIdx})`,
        ).toBeGreaterThan(lastMistIdx);

        const pedestalLugs = vpRec.ops.filter(
          (o) =>
            o.op === 'fill' &&
            o.style === p2.wallShadowInk &&
            Math.abs(o.alpha - 0.72) < 1e-4 &&
            isBoundsInTile(o.bounds, tileLeft, tileTop, ts),
        );
        const pedestalRims = vpRec.ops.filter(
          (o) =>
            o.op === 'stroke' &&
            o.style === p2.wallTrimStrong &&
            Math.abs(o.alpha - 0.58) < 1e-4 &&
            isBoundsInTile(o.bounds, tileLeft, tileTop, ts),
        );
        const pedestalMoss = vpRec.ops.filter(
          (o) =>
            o.op === 'stroke' &&
            o.style === p2.accentMid &&
            Math.abs(o.alpha - 0.48) < 1e-4 &&
            isBoundsInTile(o.bounds, tileLeft, tileTop, ts),
        );

        if (F2_PEDESTAL_MARKERS.has(spec.marker)) {
          expect(pedestalLugs, `${sc.label}/${spec.marker}: 2F pedestal lug drawn strictly 1x`).toHaveLength(1);
          expect(pedestalRims, `${sc.label}/${spec.marker}: 2F pedestal rim drawn strictly 1x`).toHaveLength(1);
          expect(pedestalMoss, `${sc.label}/${spec.marker}: 2F pedestal moss drawn strictly 1x`).toHaveLength(1);
          expect(
            pedestalLugs[0]?.index ?? -1,
            `${sc.label}/${spec.marker}: 2F pedestal lug strictly AFTER last mist op`,
          ).toBeGreaterThan(lastMistIdx);
          expect(
            pedestalRims[0]?.index ?? -1,
            `${sc.label}/${spec.marker}: 2F pedestal rim strictly AFTER last mist op`,
          ).toBeGreaterThan(lastMistIdx);
          expect(
            pedestalLugs[0]?.index ?? -1,
            `${sc.label}/${spec.marker}: 2F pedestal lug frames beneath its medallion well`,
          ).toBeLessThan(wells[0]?.index ?? -1);
        } else {
          expect(pedestalRims, `${sc.label}/${spec.marker}: non-pedestal marker emits 0 pedestal rims`).toHaveLength(0);
        }
      }
    }
  });

  it('2. maintains 0 steady-state static rebakes and exact 1x post-mist rendering across dirty patch, pure scroll-shift, visible<->explored transitions, and !validGrid fallback on 2F', () => {
    const gridW = 9;
    const gridH = 7;
    const ts = resolveViewportTileSize(VIEWPORT.width, VIEWPORT.height, gridW, gridH);
    const p2 = FLOOR_THEMES[2].palette;
    const wellStyle2 = withAlpha(p2.abyssBg, 0.34);
    const grooveStyle2 = withAlpha(p2.abyssBg, 0.72);
    const ringR = ts * 0.34;

    const build2FCells = (eastFog: FogState, vaultFog: FogState): DungeonRenderCell[] => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < gridH; y += 1) {
        for (let x = 0; x < gridW; x += 1) {
          const isBorderWall = x === 0 || y === 0 || x === gridW - 1 || y === gridH - 1;
          let marker: RoomMarker = 'none';
          let fog: FogState = 'visible';
          if (x === 2 && y === 2) {
            marker = 'vault';
            fog = vaultFog;
          } else if (x === 3 && y === 2) {
            marker = 'none';
            fog = eastFog;
          } else if (x === 4 && y === 2) {
            marker = 'exit';
            fog = 'explored';
          }
          cells.push({
            x,
            y,
            walkable: !isBorderWall,
            fog,
            marker,
            hasLantern: x === 1 && y === 3,
            isCorridor: false,
          });
        }
      }
      return cells;
    };

    const expectDynamicVaultOnceAfterMist = (
      rec: AuditRecorder,
      camX: number,
      camY: number,
      label: string,
    ): void => {
      const originX = Math.round(VIEWPORT.width * 0.5 - (camX + 0.5) * ts);
      const originY = Math.round(VIEWPORT.height * 0.5 - (camY + 0.5) * ts);
      const tileLeft = originX + 2 * ts;
      const tileTop = originY + 2 * ts;
      const cx = tileLeft + ts * 0.5;
      const cy = tileTop + ts * 0.5;

      const mistOps = rec.ops.filter(
        (o) =>
          (o.op === 'fill' && o.style === STELE_MIST_RIBBON_PIGMENT) ||
          (o.op === 'stroke' && o.style === STELE_MIST_FILAMENT_PIGMENT),
      );
      expect(mistOps.length, `${label}: 2F mist ops emitted`).toBeGreaterThan(0);
      const lastMistIdx = Math.max(...mistOps.map((o) => o.index));

      const vaultWells = rec.ops.filter(
        (o) =>
          o.op === 'fill' &&
          o.style === wellStyle2 &&
          o.arcs.some(
            (a) =>
              Math.abs(a.cx - cx) < 0.6 &&
              Math.abs(a.cy - cy) < 0.6 &&
              Math.abs(a.r - ringR) < 0.6,
          ),
      );
      const vaultGrooves = rec.ops.filter(
        (o) =>
          o.op === 'stroke' &&
          o.style === grooveStyle2 &&
          o.arcs.some(
            (a) =>
              Math.abs(a.cx - cx) < 0.6 &&
              Math.abs(a.cy - cy) < 0.6 &&
              Math.abs(a.r - ringR) < 0.6,
          ),
      );
      const vaultRims = rec.ops.filter(
        (o) =>
          o.op === 'stroke' &&
          o.style === p2.wallTrimStrong &&
          Math.abs(o.alpha - 0.58) < 1e-4 &&
          isBoundsInTile(o.bounds, tileLeft, tileTop, ts),
      );
      expect(vaultWells, `${label}: vault well drawn 1x`).toHaveLength(1);
      expect(vaultGrooves, `${label}: vault groove drawn 1x`).toHaveLength(1);
      expect(vaultRims, `${label}: vault pedestal rim drawn 1x`).toHaveLength(1);
      expect(vaultRims[0]?.index ?? -1, `${label}: vault pedestal strictly after mist`).toBeGreaterThan(lastMistIdx);
      expect(vaultWells[0]?.index ?? -1, `${label}: vault well strictly after mist`).toBeGreaterThan(lastMistIdx);
      expect(vaultGrooves[0]?.index ?? -1, `${label}: vault groove strictly after mist`).toBeGreaterThan(lastMistIdx);
    };

    const view1: DungeonRenderView = {
      width: gridW,
      height: gridH,
      floor: 2,
      playerX: 1,
      playerY: 2,
      cells: build2FCells('hidden', 'visible'),
    };

    activeDom = installSpyDom();
    const vpRec = createAuditRecorder();

    // Frame 1: Cold build bakes ONLY explored 'exit' (1 well)
    drawDungeonViewport(vpRec.ctx, view1, VIEWPORT.width, VIEWPORT.height, 0.4, {
      skipPlayerToken: true,
    });
    expect(vpRec.getSaveDepth()).toBe(0);
    const staticCanvas = activeDom.findStaticCanvas(VIEWPORT.width, VIEWPORT.height);
    expect(staticCanvas).toBeDefined();
    if (staticCanvas === undefined) return;
    expect(
      staticCanvas.rec.ops.filter((o) => o.op === 'fill' && o.style === wellStyle2 && o.arcs.length > 0),
      'Frame 1 cold build: only explored exit baked (1 well)',
    ).toHaveLength(1);
    expectDynamicVaultOnceAfterMist(vpRec, 1, 2, 'Frame 1 cold build');

    // Frames 2..5: Steady state -> 0 static rebake ops!
    staticCanvas.rec.reset();
    for (let f = 2; f <= 5; f += 1) {
      vpRec.reset();
      drawDungeonViewport(vpRec.ctx, view1, VIEWPORT.width, VIEWPORT.height, f * 0.35, {
        skipPlayerToken: true,
      });
      expect(vpRec.getSaveDepth()).toBe(0);
      expectDynamicVaultOnceAfterMist(vpRec, 1, 2, `Steady Frame ${f}`);
    }
    expect(staticCanvas.rec.ops.length, 'steady-state 2F frames must incur 0 static rebake ops').toBe(0);

    // Frame 6: Incremental dirty patch (neighbor (3,2) hidden -> visible) repaints ONLY explored exit
    staticCanvas.rec.reset();
    vpRec.reset();
    const view2: DungeonRenderView = { ...view1, cells: build2FCells('visible', 'visible') };
    drawDungeonViewport(vpRec.ctx, view2, VIEWPORT.width, VIEWPORT.height, 1.8, {
      skipPlayerToken: true,
    });
    expect(vpRec.getSaveDepth()).toBe(0);
    expect(
      staticCanvas.rec.ops.filter((o) => o.op === 'fill' && o.style === wellStyle2 && o.arcs.length > 0),
      'Frame 6 dirty patch: only explored exit repainted (1 well)',
    ).toHaveLength(1);
    expectDynamicVaultOnceAfterMist(vpRec, 1, 2, 'Frame 6 dirty patch');

    // Frame 7: Pure scroll-shift fast path (same ref, camera shifted beyond pad = 2*ts)
    staticCanvas.rec.reset();
    vpRec.reset();
    drawDungeonViewport(vpRec.ctx, view2, VIEWPORT.width, VIEWPORT.height, 2.1, {
      skipPlayerToken: true,
      cameraX: 5,
      cameraY: 2,
    });
    expect(vpRec.getSaveDepth()).toBe(0);
    expect(
      staticCanvas.rec.ops.filter((o) => o.op === 'fill' && o.style === wellStyle2 && o.arcs.length > 0),
      'Frame 7 scroll-shift: 0 visible vault seals baked',
    ).toHaveLength(0);
    expectDynamicVaultOnceAfterMist(vpRec, 5, 2, 'Frame 7 scroll-shift');

    // Frame 8: visible -> explored on (2,2) vault: bakes at 0.78 alpha, 0 dynamic vault wells
    staticCanvas.rec.reset();
    vpRec.reset();
    const view3Explored: DungeonRenderView = { ...view2, cells: build2FCells('visible', 'explored') };
    drawDungeonViewport(vpRec.ctx, view3Explored, VIEWPORT.width, VIEWPORT.height, 2.4, {
      skipPlayerToken: true,
      cameraX: 5,
      cameraY: 2,
    });
    expect(vpRec.getSaveDepth()).toBe(0);
    const bakedExploredVault = staticCanvas.rec.ops.filter(
      (o) => o.op === 'fill' && o.style === wellStyle2 && o.arcs.length > 0,
    );
    expect(bakedExploredVault, 'Frame 8 visible->explored bakes vault once').toHaveLength(1);
    expect(bakedExploredVault[0]?.alpha ?? 0).toBeCloseTo(0.78, 5);
    const originX5 = Math.round(VIEWPORT.width * 0.5 - (5 + 0.5) * ts);
    const originY2 = Math.round(VIEWPORT.height * 0.5 - (2 + 0.5) * ts);
    const vaultCx5 = originX5 + 2.5 * ts;
    const vaultCy2 = originY2 + 2.5 * ts;
    expect(
      vpRec.ops.filter(
        (o) =>
          o.op === 'fill' &&
          o.style === wellStyle2 &&
          o.arcs.some((a) => Math.abs(a.cx - vaultCx5) < 0.6 && Math.abs(a.cy - vaultCy2) < 0.6),
      ),
      'Frame 8 explored vault emits 0 dynamic Pass 2b wells',
    ).toHaveLength(0);

    // Frame 9: explored -> visible on (2,2) vault: clears from StaticDungeonCache, restores 1x Pass 2b after mist
    staticCanvas.rec.reset();
    vpRec.reset();
    const view4Visible: DungeonRenderView = { ...view2, cells: build2FCells('visible', 'visible') };
    drawDungeonViewport(vpRec.ctx, view4Visible, VIEWPORT.width, VIEWPORT.height, 2.7, {
      skipPlayerToken: true,
      cameraX: 5,
      cameraY: 2,
    });
    expect(vpRec.getSaveDepth()).toBe(0);
    expect(
      staticCanvas.rec.ops.filter((o) => o.op === 'fill' && o.style === wellStyle2 && o.arcs.length > 0),
      'Frame 9 explored->visible omits vault from StaticDungeonCache (0 baked wells)',
    ).toHaveLength(0);
    expectDynamicVaultOnceAfterMist(vpRec, 5, 2, 'Frame 9 explored->visible');

    // Irregular !validGrid fallback (out-of-bounds cell triggers cellLookup path on 2F)
    disposeTileCaches();
    vpRec.reset();
    const irregularCells: DungeonRenderCell[] = [
      ...build2FCells('visible', 'visible'),
      { x: -1, y: 0, walkable: false, fog: 'hidden', marker: 'none', hasLantern: false },
    ];
    drawDungeonViewport(
      vpRec.ctx,
      { ...view2, cells: irregularCells },
      VIEWPORT.width,
      VIEWPORT.height,
      0.8,
      { skipPlayerToken: true, cameraX: 3, cameraY: 2 },
    );
    expect(vpRec.getSaveDepth()).toBe(0);
    expectDynamicVaultOnceAfterMist(vpRec, 3, 2, '!validGrid 2F fallback');
  });

  it('3. synthetic floor: 2 + corrodeTide never double-composites flooded visible static floor seals across calm/warning/surge phases', () => {
    const gridW = 9;
    const gridH = 7;
    const ts = resolveViewportTileSize(VIEWPORT.width, VIEWPORT.height, gridW, gridH);
    const p2 = FLOOR_THEMES[2].palette;
    const wellStyle2 = withAlpha(p2.abyssBg, 0.34);
    const grooveStyle2 = withAlpha(p2.abyssBg, 0.72);
    const ringR = ts * 0.34;

    const cells: DungeonRenderCell[] = [];
    const floodedMask = new Array<boolean>(gridW * gridH).fill(false);
    for (let y = 0; y < gridH; y += 1) {
      for (let x = 0; x < gridW; x += 1) {
        const isBorderWall = x === 0 || y === 0 || x === gridW - 1 || y === gridH - 1;
        let marker: RoomMarker = 'none';
        let fog: FogState = 'visible';
        if (x === 2 && y === 2) marker = 'vault';
        else if (x === 3 && y === 2) marker = 'altar';
        else if (x === 5 && y === 2) {
          marker = 'relic';
          fog = 'explored';
        }
        cells.push({
          x,
          y,
          walkable: !isBorderWall,
          fog,
          marker,
          hasLantern: false,
          isCorridor: false,
        });
      }
    }
    floodedMask[2 * gridW + 2] = true; // flooded visible 'vault'
    floodedMask[2 * gridW + 3] = true; // flooded visible 'altar'
    floodedMask[2 * gridW + 5] = true; // flooded explored 'relic'

    activeDom = installSpyDom();
    const vpRec = createAuditRecorder();

    for (const phase of ['calm', 'warning', 'surge'] as const) {
      vpRec.reset();
      const view: DungeonRenderView = {
        width: gridW,
        height: gridH,
        floor: 2,
        playerX: 4,
        playerY: 3,
        cells,
        corrodeTide: { phase, floodedMask },
      };
      drawDungeonViewport(vpRec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.7, {
        skipPlayerToken: true,
      });
      expect(vpRec.getSaveDepth(), `phase=${phase}: saveDepth`).toBe(0);

      const mistOps = vpRec.ops.filter(
        (o) =>
          (o.op === 'fill' && o.style === STELE_MIST_RIBBON_PIGMENT) ||
          (o.op === 'stroke' && o.style === STELE_MIST_FILAMENT_PIGMENT),
      );
      expect(mistOps.length, `phase=${phase}: mist emitted`).toBeGreaterThan(0);
      const lastMistIdx = Math.max(...mistOps.map((o) => o.index));

      const originX = Math.round(VIEWPORT.width * 0.5 - (4 + 0.5) * ts);
      const originY = Math.round(VIEWPORT.height * 0.5 - (3 + 0.5) * ts);
      for (const [gx, gy, name] of [
        [2, 2, 'vault'],
        [3, 2, 'altar'],
      ] as const) {
        const cx = originX + (gx + 0.5) * ts;
        const cy = originY + (gy + 0.5) * ts;
        const wells = vpRec.ops.filter(
          (o) =>
            o.op === 'fill' &&
            o.style === wellStyle2 &&
            o.arcs.some(
              (a) =>
                Math.abs(a.cx - cx) < 0.6 &&
                Math.abs(a.cy - cy) < 0.6 &&
                Math.abs(a.r - ringR) < 0.6,
            ),
        );
        const grooves = vpRec.ops.filter(
          (o) =>
            o.op === 'stroke' &&
            o.style === grooveStyle2 &&
            o.arcs.some(
              (a) =>
                Math.abs(a.cx - cx) < 0.6 &&
                Math.abs(a.cy - cy) < 0.6 &&
                Math.abs(a.r - ringR) < 0.6,
            ),
        );
        expect(wells, `phase=${phase}/${name}: flooded 2F visible seal well drawn strictly 1x (0 double-compositing)`).toHaveLength(1);
        expect(grooves, `phase=${phase}/${name}: flooded 2F visible seal groove drawn strictly 1x`).toHaveLength(1);
        expect(wells[0]?.index ?? -1, `phase=${phase}/${name}: well strictly after mist`).toBeGreaterThan(lastMistIdx);
      }

      // Explored flooded 'relic' at (5,2) must have 0 dynamic Pass 2b draws
      const expCx = originX + 5.5 * ts;
      const expCy = originY + 2.5 * ts;
      expect(
        vpRec.ops.filter(
          (o) =>
            o.op === 'fill' &&
            o.style === wellStyle2 &&
            o.arcs.some((a) => Math.abs(a.cx - expCx) < 0.6 && Math.abs(a.cy - expCy) < 0.6),
        ),
        `phase=${phase}: explored flooded relic draws 0x dynamically`,
      ).toHaveLength(0);
    }

    const staticCanvas = activeDom.findStaticCanvas(VIEWPORT.width, VIEWPORT.height);
    expect(staticCanvas).toBeDefined();
    if (staticCanvas !== undefined) {
      expect(
        staticCanvas.rec.ops.filter((o) => o.op === 'fill' && o.style === wellStyle2 && o.arcs.length > 0),
        'StaticDungeonCache bakes ONLY explored flooded relic across all 3 tide phases (1 well total)',
      ).toHaveLength(1);
    }
  });
});

describe('[WORLD-AUD-26.4][P2] Finite tile-rect overflow guard on drawStaticDungeonPass Pass 2a & direct seal/sconce drawers', () => {
  it('4. guards drawStaticDungeonPass Pass 2a against extreme finite tileSize (5e307, 8e307) and overflowing tile coords with 0 NaN/Infinity calls and saveDepth===0', () => {
    const floorVaultCell: DungeonRenderCell = {
      x: 2,
      y: 2,
      walkable: true,
      fog: 'visible',
      marker: 'vault',
      hasLantern: true,
    };
    const floorExploredAltarCell: DungeonRenderCell = {
      x: 1,
      y: 2,
      walkable: true,
      fog: 'explored',
      marker: 'altar',
      hasLantern: true,
    };
    const wallSecretCell: DungeonRenderCell = {
      x: 2,
      y: 1,
      walkable: false,
      fog: 'visible',
      marker: 'secret',
      hasLantern: false,
    };
    const wallExploredSecretCell: DungeonRenderCell = {
      x: 1,
      y: 1,
      walkable: false,
      fog: 'explored',
      marker: 'secret',
      hasLantern: true,
    };
    const extremeCells: readonly DungeonRenderCell[] = [
      floorVaultCell,
      floorExploredAltarCell,
      wallSecretCell,
      wallExploredSecretCell,
    ];

    const originAndSizeCases: readonly {
      readonly label: string;
      readonly originX: number;
      readonly originY: number;
      readonly tileSize: number;
      readonly cells: readonly DungeonRenderCell[];
      readonly floor: FloorNumber;
    }[] = [
      { label: 'vault floor seal tileSize=5e307 at (3,3) (cx+tickOuter -> Infinity)', originX: 0, originY: 0, tileSize: 5e307, cells: [{ ...floorVaultCell, x: 3, y: 3 }], floor: 2 },
      { label: 'vault floor seal tileSize=5e307 at (2,2)', originX: 0, originY: 0, tileSize: 5e307, cells: [floorVaultCell], floor: 2 },
      { label: 'vault+altar tileSize=5e307 at origin (0,0) cell (0,0)', originX: 0, originY: 0, tileSize: 5e307, cells: [{ ...floorVaultCell, x: 0, y: 0 }, { ...floorExploredAltarCell, x: 0, y: 1 }], floor: 4 },
      { label: 'secret wall seal tileSize=8e307 at (2,1) (cx -> Infinity)', originX: 0, originY: 0, tileSize: 8e307, cells: [wallSecretCell, wallExploredSecretCell], floor: 3 },
      { label: 'secret wall seal tileSize=8e307 at (0,0)', originX: 0, originY: 0, tileSize: 8e307, cells: [{ ...wallSecretCell, x: 0, y: 0 }], floor: 3 },
      { label: 'mixed seals tileSize=1e308', originX: 0, originY: 0, tileSize: 1e308, cells: extremeCells, floor: 5 },
      { label: 'normal tileSize=48 with originX=1e308', originX: 1e308, originY: 0, tileSize: 48, cells: extremeCells, floor: 2 },
      { label: 'normal tileSize=48 with originY=-1e308', originX: 0, originY: -1e308, tileSize: 48, cells: extremeCells, floor: 3 },
      { label: 'normal tileSize=48 with cell.x=2e306', originX: 0, originY: 0, tileSize: 48, cells: [{ ...floorVaultCell, x: 2e306, y: 0 }, { ...wallSecretCell, x: 2e306, y: 1 }], floor: 1 },
    ];

    for (const c of originAndSizeCases) {
      const rec = createAuditRecorder();
      expect(() =>
        drawStaticDungeonPass(
          rec.ctx,
          c.cells,
          null,
          0,
          0,
          null,
          c.originX,
          c.originY,
          c.tileSize,
          c.floor,
        ),
      ).not.toThrow();
      expect(rec.getSaveDepth(), `${c.label}: saveDepth === 0`).toBe(0);
      expect(rec.getSaveCount(), `${c.label}: balanced save/restore`).toBe(rec.getRestoreCount());
      expect(
        rec.nonFiniteCalls,
        `${c.label}: 0 NaN/Infinity args in any canvas call (got ${JSON.stringify(rec.nonFiniteCalls.slice(0, 3))})`,
      ).toHaveLength(0);
      expect(rec.ops, `${c.label}: extreme overflowing tile rect must emit 0 draw ops`).toHaveLength(0);
    }
  });

  it('5. guards direct drawFloorRoomSeal, drawWallRoomSeal, and drawLanternSconce against extreme finite (x, y, size) and invalid inputs with 0 NaN/Infinity calls, 0 ops, and saveDepth===0 while preserving valid rendering', () => {
    const floorTile: TileRenderInput = {
      floor: 2,
      gridX: 2,
      gridY: 2,
      walkable: true,
      fog: 'visible',
      marker: 'vault',
      hasLantern: true,
    };
    const floorBossTile: TileRenderInput = {
      floor: 3,
      gridX: 2,
      gridY: 2,
      walkable: true,
      fog: 'visible',
      marker: 'boss',
      hasLantern: true,
    };
    const wallSecretTile: TileRenderInput = {
      floor: 3,
      gridX: 2,
      gridY: 1,
      walkable: false,
      fog: 'visible',
      marker: 'secret',
      hasLantern: true,
    };
    const wallExitTile: TileRenderInput = {
      floor: 4,
      gridX: 2,
      gridY: 1,
      walkable: false,
      fog: 'visible',
      marker: 'exit',
      hasLantern: true,
    };

    const extremeRects: readonly { readonly label: string; readonly x: number; readonly y: number; readonly size: number }[] = [
      { label: 'size=5e307 at (1.5e308, 1.5e308)', x: 1.5e308, y: 1.5e308, size: 5e307 },
      { label: 'size=5e307 at (0, 0)', x: 0, y: 0, size: 5e307 },
      { label: 'size=8e307 at (1.5e308, 0)', x: 1.5e308, y: 0, size: 8e307 },
      { label: 'size=8e307 at (0, 0)', x: 0, y: 0, size: 8e307 },
      { label: 'size=1e308 at (0, 0)', x: 0, y: 0, size: 1e308 },
      { label: 'x=1e308, y=0, size=48', x: 1e308, y: 0, size: 48 },
      { label: 'x=-1e308, y=0, size=48', x: -1e308, y: 0, size: 48 },
      { label: 'x=0, y=1e308, size=48', x: 0, y: 1e308, size: 48 },
      { label: 'x=0, y=-1e308, size=48', x: 0, y: -1e308, size: 48 },
      { label: 'x=Number.MAX_VALUE-10, size=48 (x+size overflow)', x: Number.MAX_VALUE - 10, y: 0, size: 48 },
      { label: 'size=0', x: 16, y: 16, size: 0 },
      { label: 'size=-48', x: 16, y: 16, size: -48 },
      { label: 'size=NaN', x: 16, y: 16, size: Number.NaN },
      { label: 'x=Infinity', x: Number.POSITIVE_INFINITY, y: 16, size: 48 },
    ];

    for (const r of extremeRects) {
      for (const [fnName, invoke] of [
        ['drawFloorRoomSeal(vault)', (ctx: CanvasRenderingContext2D) => drawFloorRoomSeal(ctx, floorTile, r.x, r.y, r.size, 0.5)],
        ['drawFloorRoomSeal(boss)', (ctx: CanvasRenderingContext2D) => drawFloorRoomSeal(ctx, floorBossTile, r.x, r.y, r.size, 0.5)],
        ['drawWallRoomSeal(secret)', (ctx: CanvasRenderingContext2D) => drawWallRoomSeal(ctx, wallSecretTile, r.x, r.y, r.size, 0.5)],
        ['drawWallRoomSeal(exit)', (ctx: CanvasRenderingContext2D) => drawWallRoomSeal(ctx, wallExitTile, r.x, r.y, r.size, 0.5)],
        ['drawLanternSconce(floor)', (ctx: CanvasRenderingContext2D) => drawLanternSconce(ctx, floorTile, r.x, r.y, r.size, 0.5)],
        ['drawLanternSconce(wall)', (ctx: CanvasRenderingContext2D) => drawLanternSconce(ctx, wallSecretTile, r.x, r.y, r.size, 0.5)],
      ] as const) {
        const rec = createAuditRecorder();
        expect(() => invoke(rec.ctx), `${fnName} @ ${r.label} must not throw`).not.toThrow();
        expect(rec.getSaveDepth(), `${fnName} @ ${r.label}: saveDepth === 0`).toBe(0);
        expect(rec.getSaveCount(), `${fnName} @ ${r.label}: save/restore balanced`).toBe(rec.getRestoreCount());
        expect(
          rec.nonFiniteCalls,
          `${fnName} @ ${r.label}: 0 NaN/Infinity args (got ${JSON.stringify(rec.nonFiniteCalls.slice(0, 3))})`,
        ).toHaveLength(0);
        expect(rec.getTotalCallCount(), `${fnName} @ ${r.label}: strict 0-op no-op`).toBe(0);
      }
    }

    // Valid inputs still render cleanly with 0 non-finite calls and balanced save/restore
    const validRecFloor = createAuditRecorder();
    drawFloorRoomSeal(validRecFloor.ctx, floorTile, 16, 24, 48, 0.5);
    expect(validRecFloor.getSaveDepth()).toBe(0);
    expect(validRecFloor.nonFiniteCalls).toHaveLength(0);
    expect(validRecFloor.ops.length).toBeGreaterThan(0);

    const validRecWall = createAuditRecorder();
    drawWallRoomSeal(validRecWall.ctx, wallSecretTile, 16, 24, 48, 0.5);
    expect(validRecWall.getSaveDepth()).toBe(0);
    expect(validRecWall.nonFiniteCalls).toHaveLength(0);
    expect(validRecWall.ops.length).toBeGreaterThan(0);

    const validRecSconce = createAuditRecorder();
    drawLanternSconce(validRecSconce.ctx, floorTile, 16, 24, 48, 0.5);
    expect(validRecSconce.getSaveDepth()).toBe(0);
    expect(validRecSconce.nonFiniteCalls).toHaveLength(0);
    expect(validRecSconce.ops.length).toBeGreaterThan(0);
  });
});
