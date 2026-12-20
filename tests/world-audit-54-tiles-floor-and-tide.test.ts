import { afterEach, describe, expect, it, vi } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  type CorridorAxis,
  type FloorNumber,
} from '../src/render/floorThemes';
import { PALETTE, withAlpha } from '../src/render/palette';
import {
  CORRODE_TIDE_ABYSS_FILL,
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  drawStaticDungeonPass,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];
const ALL_CORRIDOR_AXES: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];
const ALL_TIDE_PHASES: readonly CorrodeTideRenderState['phase'][] = ['warning', 'surge', 'calm'];

type OptionalMethodName =
  | 'translate'
  | 'scale'
  | 'strokeRect'
  | 'rect'
  | 'clip'
  | 'quadraticCurveTo'
  | 'setLineDash'
  | 'createLinearGradient'
  | 'createRadialGradient'
  | 'drawImage'
  | 'clearRect';

const ALL_OPTIONAL_METHODS: readonly OptionalMethodName[] = [
  'translate',
  'scale',
  'strokeRect',
  'rect',
  'clip',
  'quadraticCurveTo',
  'setLineDash',
  'createLinearGradient',
  'createRadialGradient',
  'drawImage',
  'clearRect',
];

interface ClipRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface PaintOp {
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'drawImage';
  readonly style: string;
  readonly alpha: number;
  readonly clip: ClipRect | null;
  readonly hasArc: boolean;
}

interface SpyCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: PaintOp[];
  readonly clips: ClipRect[];
  readonly ops: string[];
  readonly nonFiniteCalls: string[];
  readonly counts: {
    fill: number;
    stroke: number;
    fillRect: number;
    strokeRect: number;
    clearRect: number;
    drawImage: number;
  };
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
  readonly reset: () => void;
}

interface MockOffscreenCanvas {
  width: number;
  height: number;
  readonly handle: SpyCtxHandle;
  getContext: (kind: string) => CanvasRenderingContext2D | null;
}

interface InstalledSpyDom {
  readonly canvases: readonly MockOffscreenCanvas[];
  readonly findStaticCanvas: () => MockOffscreenCanvas | undefined;
  readonly restore: () => void;
}

function createSpyCtx(omitMethods: readonly OptionalMethodName[] = []): SpyCtxHandle {
  const omitted = new Set<string>(omitMethods);
  const paints: PaintOp[] = [];
  const clips: ClipRect[] = [];
  const ops: string[] = [];
  const nonFiniteCalls: string[] = [];
  const counts = {
    fill: 0,
    stroke: 0,
    fillRect: 0,
    strokeRect: 0,
    clearRect: 0,
    drawImage: 0,
  };

  let saveDepth = 0;
  let minSaveDepth = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let activeClip: ClipRect | null = null;
  let pendingRect: ClipRect | null = null;
  let pathHasArc = false;

  interface Frame {
    readonly fillStyle: string;
    readonly strokeStyle: string;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly miterLimit: number;
    readonly globalAlpha: number;
    readonly globalCompositeOperation: string;
    readonly activeClip: ClipRect | null;
  }
  const stack: Frame[] = [];

  const fmtStyle = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (v !== null && typeof v === 'object' && '__grad' in v) {
      return String((v as { readonly __grad: string }).__grad);
    }
    return 'obj';
  };

  const checkFinite = (label: string, values: readonly number[]): void => {
    for (let i = 0; i < values.length; i += 1) {
      const val = values[i];
      if (val === undefined || !Number.isFinite(val)) {
        nonFiniteCalls.push(`${label}(${values.map((n) => String(n)).join(',')})`);
        return;
      }
    }
  };

  const raw: Record<string, unknown> = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = fmtStyle(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = fmtStyle(v);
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
    get miterLimit() {
      return miterLimit;
    },
    set miterLimit(v: number) {
      miterLimit = v;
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
        miterLimit,
        globalAlpha,
        globalCompositeOperation,
        activeClip,
      });
      ops.push('save');
    },
    restore(): void {
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) {
        minSaveDepth = saveDepth;
      }
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        miterLimit = prev.miterLimit;
        globalAlpha = prev.globalAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
        activeClip = prev.activeClip;
      }
      ops.push('restore');
    },
    beginPath(): void {
      pendingRect = null;
      pathHasArc = false;
      ops.push('beginPath');
    },
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', [x, y]);
      ops.push(`M(${x.toFixed(2)},${y.toFixed(2)})`);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', [x, y]);
      ops.push(`L(${x.toFixed(2)},${y.toFixed(2)})`);
    },
    closePath(): void {
      ops.push('Z');
    },
    arc(cx: number, cy: number, r: number, start: number, end: number): void {
      checkFinite('arc', [cx, cy, r, start, end]);
      pathHasArc = true;
      ops.push(`A(${cx.toFixed(2)},${cy.toFixed(2)},${r.toFixed(2)})`);
    },
    fill(): void {
      counts.fill += 1;
      paints.push({
        op: 'fill',
        style: fillStyle,
        alpha: globalAlpha,
        clip: activeClip,
        hasArc: pathHasArc,
      });
      ops.push(`fill(${fillStyle}@${globalAlpha.toFixed(3)})`);
    },
    stroke(): void {
      counts.stroke += 1;
      paints.push({
        op: 'stroke',
        style: strokeStyle,
        alpha: globalAlpha,
        clip: activeClip,
        hasArc: pathHasArc,
      });
      ops.push(`stroke(${strokeStyle}@${globalAlpha.toFixed(3)})`);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', [x, y, w, h]);
      counts.fillRect += 1;
      paints.push({
        op: 'fillRect',
        style: fillStyle,
        alpha: globalAlpha,
        clip: activeClip,
        hasArc: false,
      });
      ops.push(`FR(${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)},${fillStyle})`);
    },
  };

  if (!omitted.has('translate')) {
    raw['translate'] = (dx: number, dy: number): void => {
      checkFinite('translate', [dx, dy]);
      ops.push(`T(${dx.toFixed(2)},${dy.toFixed(2)})`);
    };
  }
  if (!omitted.has('scale')) {
    raw['scale'] = (sx: number, sy: number): void => {
      checkFinite('scale', [sx, sy]);
      ops.push(`S(${sx.toFixed(2)},${sy.toFixed(2)})`);
    };
  }
  if (!omitted.has('strokeRect')) {
    raw['strokeRect'] = (x: number, y: number, w: number, h: number): void => {
      checkFinite('strokeRect', [x, y, w, h]);
      counts.strokeRect += 1;
      paints.push({
        op: 'strokeRect',
        style: strokeStyle,
        alpha: globalAlpha,
        clip: activeClip,
        hasArc: false,
      });
      ops.push(`SR(${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)},${strokeStyle})`);
    };
  }
  if (!omitted.has('rect')) {
    raw['rect'] = (x: number, y: number, w: number, h: number): void => {
      checkFinite('rect', [x, y, w, h]);
      pendingRect = { x, y, w, h };
      ops.push(`R(${x.toFixed(2)},${y.toFixed(2)},${w.toFixed(2)},${h.toFixed(2)})`);
    };
  }
  if (!omitted.has('clip')) {
    raw['clip'] = (): void => {
      if (pendingRect !== null) {
        activeClip = pendingRect;
        clips.push(pendingRect);
      }
      ops.push('clip');
    };
  }
  if (!omitted.has('quadraticCurveTo')) {
    raw['quadraticCurveTo'] = (cpx: number, cpy: number, x: number, y: number): void => {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      ops.push(`Q(${cpx.toFixed(2)},${cpy.toFixed(2)},${x.toFixed(2)},${y.toFixed(2)})`);
    };
  }
  if (!omitted.has('setLineDash')) {
    raw['setLineDash'] = (): void => {
      ops.push('setLineDash');
    };
  }
  if (!omitted.has('createLinearGradient')) {
    raw['createLinearGradient'] = (x0: number, y0: number, x1: number, y1: number) => {
      checkFinite('createLinearGradient', [x0, y0, x1, y1]);
      const stops: string[] = [];
      const grad = {
        __grad: 'L()',
        addColorStop(offset: number, color: string) {
          stops.push(`${offset}:${color}`);
          grad.__grad = `L(${stops.join(',')})`;
        },
      };
      return grad;
    };
  }
  if (!omitted.has('createRadialGradient')) {
    raw['createRadialGradient'] = (
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ) => {
      checkFinite('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      const stops: string[] = [];
      const grad = {
        __grad: 'R()',
        addColorStop(offset: number, color: string) {
          stops.push(`${offset}:${color}`);
          grad.__grad = `R(${stops.join(',')})`;
        },
      };
      return grad;
    };
  }
  if (!omitted.has('drawImage')) {
    raw['drawImage'] = (_img: unknown, dx: number, dy: number, dw?: number, dh?: number): void => {
      checkFinite('drawImage', dw !== undefined && dh !== undefined ? [dx, dy, dw, dh] : [dx, dy]);
      counts.drawImage += 1;
      paints.push({
        op: 'drawImage',
        style: 'img',
        alpha: globalAlpha,
        clip: activeClip,
        hasArc: false,
      });
      ops.push(`drawImage(${dx.toFixed(1)},${dy.toFixed(1)})`);
    };
  }
  if (!omitted.has('clearRect')) {
    raw['clearRect'] = (x: number, y: number, w: number, h: number): void => {
      checkFinite('clearRect', [x, y, w, h]);
      counts.clearRect += 1;
      ops.push(`CR(${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`);
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    paints,
    clips,
    ops,
    nonFiniteCalls,
    counts,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    reset: () => {
      paints.length = 0;
      clips.length = 0;
      ops.length = 0;
      nonFiniteCalls.length = 0;
      counts.fill = 0;
      counts.stroke = 0;
      counts.fillRect = 0;
      counts.strokeRect = 0;
      counts.clearRect = 0;
      counts.drawImage = 0;
    },
  };
}

function installSpyDom(): InstalledSpyDom {
  const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: MockOffscreenCanvas[] = [];
  const fakeDoc = {
    createElement(tag: string) {
      if (tag.toLowerCase() === 'canvas') {
        const handle = createSpyCtx();
        const canvas: MockOffscreenCanvas = {
          width: 0,
          height: 0,
          handle,
          getContext(kind: string) {
            return kind === '2d' ? handle.ctx : null;
          },
        };
        canvases.push(canvas);
        return canvas;
      }
      return {};
    },
  };
  Object.defineProperty(globalThis, 'document', {
    value: fakeDoc,
    configurable: true,
    writable: true,
  });
  return {
    canvases,
    findStaticCanvas: () => canvases.find((c) => c.width > VIEWPORT.width || c.width > 400),
    restore: () => {
      if (prevDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDesc);
      }
    },
  };
}

let activeDom: InstalledSpyDom | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

describe('[WORLD-AUD-5.4][P2] tiles.ts floor-texture gate removal, 4F tide seal single-compositing & Pass 2a/2b clipping', () => {
  it('renders full themed floor & corridor geometry across Floors 1-5 on a 10-method hasPathArcCanvasCtx stub omitting translate, scale, and strokeRect', () => {
    for (const floor of ALL_FLOORS) {
      const theme = FLOOR_THEMES[floor];
      const axisSignatures = new Set<string>();

      for (const corridorAxis of ALL_CORRIDOR_AXES) {
        const bareTile = createSpyCtx(ALL_OPTIONAL_METHODS);
        const directFloor = createSpyCtx(ALL_OPTIONAL_METHODS);

        drawDungeonTile(
          bareTile.ctx,
          {
            floor,
            gridX: 3,
            gridY: 4,
            walkable: true,
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
            corridorAxis,
          },
          0,
          0,
          48,
          0.5,
        );
        drawThemedFloorSurface(directFloor.ctx, theme, 3, 4, 0, 0, 48, corridorAxis);

        expect(bareTile.getSaveDepth(), `${floor}F/${corridorAxis} saveDepth === 0`).toBe(0);
        expect(bareTile.getMinSaveDepth(), `${floor}F/${corridorAxis} minSaveDepth === 0`).toBe(0);
        expect(bareTile.nonFiniteCalls).toEqual([]);
        // Must NOT drop to a flat single fillRect(floorBase)!
        expect(
          bareTile.paints.length,
          `${floor}F/${corridorAxis} bare 10-method ctx must emit themed floor geometry (> 1 paint op), not a flat floorBase fillRect`,
        ).toBeGreaterThan(1);
        expect(
          bareTile.paints,
          `${floor}F/${corridorAxis} drawDungeonTile must match direct drawThemedFloorSurface on bare 10-method ctx`,
        ).toEqual(directFloor.paints);

        axisSignatures.add(bareTile.ops.join('|'));
      }

      expect(
        axisSignatures.size,
        `${floor}F room/horizontal/vertical corridors must remain visually distinct on bare 10-method ctx`,
      ).toBe(3);

      // Omitting any single one of translate, scale, or strokeRect must also keep themed floor geometry
      for (const singleOmit of ['translate', 'scale', 'strokeRect'] as const) {
        const partial = createSpyCtx([singleOmit]);
        drawDungeonTile(
          partial.ctx,
          {
            floor,
            gridX: 2,
            gridY: 3,
            walkable: true,
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
            corridorAxis: 'horizontal',
          },
          48,
          96,
          48,
          0.25,
        );
        expect(partial.getSaveDepth()).toBe(0);
        expect(
          partial.paints.length,
          `${floor}F omitting "${singleOmit}" must still render full themed floor geometry (> 1 paint op)`,
        ).toBeGreaterThan(1);
      }
    }
  });

  it('draws 4F flooded static floor seals & pedestals EXACTLY ONCE across calm/warning/surge with StaticDungeonCache hit and Pass 2a/2b tile-rect clipping', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const width = 7;
    const height = 5;
    const vpW = 460;
    const vpH = 310;
    // Math.floor(Math.min((460*0.72)/7, (310*0.76)/5)) = 47 -> clamped to exact 48px
    const tileSize = 48;
    const originX = Math.round(vpW * 0.5 - (3 + 0.5) * tileSize);
    const originY = Math.round(vpH * 0.5 - (2 + 0.5) * tileSize);

    const staticPedestalMarkers: readonly Exclude<RoomMarker, 'none'>[] = [
      'vault',
      'altar',
      'relic',
      'elite',
    ];

    const build4FView = (opts: {
      readonly floodedMarker: RoomMarker;
      readonly floodedFog?: FogState;
      readonly phase?: CorrodeTideRenderState['phase'];
      readonly floodMarkedTile?: boolean;
      readonly withTide?: boolean;
      readonly irregularGrid?: boolean;
      readonly withAnimatedExit?: boolean;
      readonly withAnimatedBoss?: boolean;
      readonly dryMarker?: RoomMarker;
    }): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const isWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
          let marker: RoomMarker = 'none';
          let fog: FogState = 'visible';
          if (x === 2 && y === 2) {
            marker = opts.floodedMarker;
            fog = opts.floodedFog ?? 'visible';
          } else if (x === 4 && y === 2 && opts.withAnimatedExit === true) {
            marker = 'exit';
          } else if (x === 5 && y === 2 && opts.withAnimatedBoss === true) {
            marker = 'boss';
          } else if (x === 3 && y === 1 && opts.dryMarker !== undefined) {
            marker = opts.dryMarker;
          }
          cells.push({
            x,
            y,
            walkable: !isWall,
            fog,
            marker,
            hasLantern: false,
            isCorridor: false,
          });
        }
      }
      if (opts.irregularGrid === true) {
        cells.push({
          x: -1,
          y: -1,
          walkable: false,
          fog: 'hidden',
          marker: 'none',
          hasLantern: false,
        });
      }
      const mask = new Array<boolean>(width * height).fill(false);
      if (opts.floodMarkedTile !== false) {
        mask[2 * width + 2] = true;
      }
      const tide: CorrodeTideRenderState | undefined =
        opts.withTide === false
          ? undefined
          : {
              phase: opts.phase ?? 'calm',
              floodedMask: mask,
            };
      return {
        floor: 4,
        width,
        height,
        playerX: 3,
        playerY: 2,
        cells,
        ...(tide !== undefined ? { corrodeTide: tide } : {}),
      };
    };

    const sealWellFillStyle = withAlpha(p4.abyssBg, 0.34);
    const sealGrooveStrokeStyle = withAlpha(p4.abyssBg, 0.72);
    const pedestalStrokeStyle = p4.wallTrimStrong;
    const isSealWellFill = (op: PaintOp): boolean =>
      op.op === 'fill' && op.hasArc && op.style === sealWellFillStyle;
    const isSealGrooveStroke = (op: PaintOp): boolean =>
      op.op === 'stroke' && op.hasArc && op.style === sealGrooveStrokeStyle;
    const isPedestalStroke = (op: PaintOp): boolean =>
      op.op === 'stroke' && op.style === pedestalStrokeStyle;

    // 1. Direct path (no DOM): ALL 4 static special markers across ALL 3 tide phases draw EXACTLY ONCE
    //    (not 2x in warning/surge, not 0x in calm), strictly AFTER tide overlay, with exact per-tile clip!
    const floodedTileTx = originX + 2 * tileSize;
    const floodedTileTy = originY + 2 * tileSize;
    const exitTileTx = originX + 4 * tileSize;
    const exitTileTy = originY + 2 * tileSize;
    const bossTileTx = originX + 5 * tileSize;
    const bossTileTy = originY + 2 * tileSize;

    for (const marker of staticPedestalMarkers) {
      for (const phase of ALL_TIDE_PHASES) {
        disposeTileCaches();
        const rec = createSpyCtx();
        const view = build4FView({
          floodedMarker: marker,
          phase,
          withAnimatedExit: true,
          withAnimatedBoss: true,
        });
        drawDungeonViewport(rec.ctx, view, vpW, vpH, 0.5, { skipPlayerToken: true });
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getMinSaveDepth()).toBe(0);
        expect(rec.nonFiniteCalls).toEqual([]);

        // 3 marked tiles total: 1 flooded static marker + 1 exit + 1 boss
        const wellFills = rec.paints.filter(isSealWellFill);
        const grooveStrokes = rec.paints.filter(isSealGrooveStroke);
        // Pedestal applies to flooded static marker + exit (boss skips pedestal) => exactly 2 pedestals!
        const pedestalStrokes = rec.paints.filter(isPedestalStroke);

        expect(
          wellFills.length,
          `4F direct ${marker}/${phase}: 3 seal wells total (flooded static ONCE + exit + boss)`,
        ).toBe(3);
        expect(
          grooveStrokes.length,
          `4F direct ${marker}/${phase}: 3 seal grooves total (flooded static ONCE + exit + boss)`,
        ).toBe(3);
        expect(
          pedestalStrokes.length,
          `4F direct ${marker}/${phase}: 2 pedestals total (flooded ${marker} ONCE + exit ONCE; never 2x!)`,
        ).toBe(2);

        // Verify per-tile clip(tx, ty, 48, 48) on BOTH Pass 2a (flooded static seal) AND Pass 2b (exit & boss)!
        const floodedWell = wellFills.filter(
          (p) =>
            p.clip !== null &&
            p.clip.x === floodedTileTx &&
            p.clip.y === floodedTileTy &&
            p.clip.w === tileSize &&
            p.clip.h === tileSize,
        );
        const exitWell = wellFills.filter(
          (p) =>
            p.clip !== null &&
            p.clip.x === exitTileTx &&
            p.clip.y === exitTileTy &&
            p.clip.w === tileSize &&
            p.clip.h === tileSize,
        );
        const bossWell = wellFills.filter(
          (p) =>
            p.clip !== null &&
            p.clip.x === bossTileTx &&
            p.clip.y === bossTileTy &&
            p.clip.w === tileSize &&
            p.clip.h === tileSize,
        );
        expect(
          floodedWell.length,
          `4F Pass 2a ${marker}/${phase} seal must be clipped to (${floodedTileTx},${floodedTileTy},48,48) and drawn ONCE`,
        ).toBe(1);
        expect(
          exitWell.length,
          `4F Pass 2b exit/${phase} seal must be clipped to (${exitTileTx},${exitTileTy},48,48)`,
        ).toBe(1);
        expect(
          bossWell.length,
          `4F Pass 2b boss/${phase} seal must be clipped to (${bossTileTx},${bossTileTy},48,48)`,
        ).toBe(1);

        // Verify Pass 2a flooded static seal paints strictly AFTER tide overlay paints!
        const lastTideIdx = rec.paints.reduce(
          (acc, op, idx) =>
            op.style === p4.accentBright ||
            op.style === CORRODE_TIDE_ABYSS_FILL ||
            op.style === withAlpha(p4.accentBright, 0.82) ||
            op.style === withAlpha(CORRODE_TIDE_ABYSS_FILL, 0.58)
              ? idx
              : acc,
          -1,
        );
        expect(lastTideIdx, `4F ${marker}/${phase} must emit tide overlay ops`).toBeGreaterThan(-1);
        const floodedWellOp = floodedWell[0];
        expect(floodedWellOp).toBeDefined();
        if (floodedWellOp !== undefined) {
          expect(
            rec.paints.indexOf(floodedWellOp),
            `4F ${marker}/${phase} Pass 2a seal must draw strictly AFTER tide overlay`,
          ).toBeGreaterThan(lastTideIdx);
        }
      }
    }

    // 2. Cached StaticDungeonCache path:
    //    - Pass 1 defers flooded visible static seal (0 seals on offscreen staticCanvas for flooded tile;
    //      dry visible marker IS baked ONCE on staticCanvas!)
    //    - calm -> warning -> surge transitions get 100% StaticDungeonCache HIT (0 static rebakes!)
    //    - Main canvas draws flooded static seal ONCE in calm, warning, AND surge with tile-rect clip!
    for (const marker of staticPedestalMarkers) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installSpyDom();
      const main = createSpyCtx();

      // Cold frame: calm phase (with dry static marker 'sanctuary' at (3,1) + flooded marker at (2,2) + animated 'exit' at (4,2))
      drawDungeonViewport(
        main.ctx,
        build4FView({
          floodedMarker: marker,
          dryMarker: 'sanctuary',
          phase: 'calm',
          withAnimatedExit: true,
        }),
        vpW,
        vpH,
        0.2,
        { skipPlayerToken: true },
      );
      expect(main.getSaveDepth()).toBe(0);
      const staticCanvas = activeDom.findStaticCanvas();
      expect(staticCanvas, 'offscreen StaticDungeonCache must be allocated').toBeDefined();
      if (staticCanvas === undefined) continue;

      // Offscreen staticCanvas must contain ONLY the dry 'sanctuary' seal (1 well, 1 pedestal), NOT the flooded visible marker!
      const staticWells = staticCanvas.handle.paints.filter(isSealWellFill);
      const staticPedestals = staticCanvas.handle.paints.filter(isPedestalStroke);
      expect(
        staticWells.length,
        `4F cached ${marker}: staticCanvas must bake ONLY dry seal (1), deferring flooded visible seal`,
      ).toBe(1);
      expect(
        staticPedestals.length,
        `4F cached ${marker}: staticCanvas must bake ONLY dry pedestal (1), deferring flooded visible pedestal`,
      ).toBe(1);

      // Main canvas on cold calm frame draws flooded static seal ONCE + animated exit ONCE (= 2 wells, 2 pedestals)
      expect(main.paints.filter(isSealWellFill).length).toBe(2);
      expect(main.paints.filter(isPedestalStroke).length).toBe(2);

      // Transition calm -> warning -> surge with fresh DungeonRenderView + cloned floodedMask -> ZERO static redraws!
      for (const nextPhase of ['warning', 'surge', 'calm'] as const) {
        staticCanvas.handle.reset();
        main.reset();
        drawDungeonViewport(
          main.ctx,
          build4FView({
            floodedMarker: marker,
            dryMarker: 'sanctuary',
            phase: nextPhase,
            withAnimatedExit: true,
          }),
          vpW,
          vpH,
          0.6,
          { skipPlayerToken: true },
        );
        expect(main.getSaveDepth()).toBe(0);
        expect(
          staticCanvas.handle.counts.stroke,
          `4F ${marker} transition -> ${nextPhase}: 0 static strokes (cache hit)`,
        ).toBe(0);
        expect(
          staticCanvas.handle.counts.fill,
          `4F ${marker} transition -> ${nextPhase}: 0 static fills (cache hit)`,
        ).toBe(0);
        expect(
          staticCanvas.handle.counts.fillRect,
          `4F ${marker} transition -> ${nextPhase}: 0 static fillRects (cache hit)`,
        ).toBe(0);
        expect(
          staticCanvas.handle.counts.clearRect,
          `4F ${marker} transition -> ${nextPhase}: 0 static clearRects (cache hit)`,
        ).toBe(0);

        const mainWells = main.paints.filter(isSealWellFill);
        const mainPedestals = main.paints.filter(isPedestalStroke);
        expect(
          mainWells.length,
          `4F cached ${marker}/${nextPhase}: main canvas draws flooded seal ONCE + exit ONCE`,
        ).toBe(2);
        expect(
          mainPedestals.length,
          `4F cached ${marker}/${nextPhase}: main canvas draws flooded pedestal ONCE + exit ONCE`,
        ).toBe(2);
        expect(
          mainWells.some(
            (p) =>
              p.clip !== null &&
              p.clip.x === floodedTileTx &&
              p.clip.y === floodedTileTy &&
              p.clip.w === tileSize &&
              p.clip.h === tileSize,
          ),
          `4F cached ${marker}/${nextPhase}: Pass 2a seal clipped to flooded tile rect`,
        ).toBe(true);
        expect(
          mainWells.some(
            (p) =>
              p.clip !== null &&
              p.clip.x === exitTileTx &&
              p.clip.y === exitTileTy &&
              p.clip.w === tileSize &&
              p.clip.h === tileSize,
          ),
          `4F cached ${marker}/${nextPhase}: Pass 2b exit seal clipped to exit tile rect`,
        ).toBe(true);
      }

      // 3. Incremental fog transitions on flooded marked tile: explored -> visible -> explored
      staticCanvas.handle.reset();
      main.reset();
      drawDungeonViewport(
        main.ctx,
        build4FView({
          floodedMarker: marker,
          floodedFog: 'explored',
          dryMarker: 'sanctuary',
          phase: 'surge',
          withAnimatedExit: true,
        }),
        vpW,
        vpH,
        0.7,
        { skipPlayerToken: true },
      );
      // Incremental patch bakes the explored 0.78-alpha seal onto staticCanvas; main canvas draws ONLY 'exit' (1)!
      expect(
        staticCanvas.handle.paints.filter(isSealWellFill).length,
        `4F ${marker} visible->explored incremental patch bakes explored seal ONCE on staticCanvas`,
      ).toBe(1);
      expect(
        main.paints.filter(isSealWellFill).length,
        `4F ${marker} visible->explored main canvas draws ONLY animated exit (0 flooded static seals)`,
      ).toBe(1);

      staticCanvas.handle.reset();
      main.reset();
      drawDungeonViewport(
        main.ctx,
        build4FView({
          floodedMarker: marker,
          floodedFog: 'visible',
          dryMarker: 'sanctuary',
          phase: 'surge',
          withAnimatedExit: true,
        }),
        vpW,
        vpH,
        0.8,
        { skipPlayerToken: true },
      );
      // Incremental patch clears explored seal and defers visible seal (0 wells baked into staticCanvas!),
      // while main canvas draws flooded visible seal ONCE + exit ONCE (= 2)!
      expect(
        staticCanvas.handle.paints.filter(isSealWellFill).length,
        `4F ${marker} explored->visible incremental patch defers flooded visible seal (0 static wells)`,
      ).toBe(0);
      expect(
        main.paints.filter(isSealWellFill).length,
        `4F ${marker} explored->visible main canvas draws flooded seal ONCE + exit ONCE`,
      ).toBe(2);

      // 4. Mask toggle (corrodeTide active -> undefined -> active) on identical cells never drops or double-draws!
      staticCanvas.handle.reset();
      main.reset();
      drawDungeonViewport(
        main.ctx,
        build4FView({
          floodedMarker: marker,
          dryMarker: 'sanctuary',
          withTide: false,
          withAnimatedExit: true,
        }),
        vpW,
        vpH,
        0.9,
        { skipPlayerToken: true },
      );
      expect(
        staticCanvas.handle.paints.filter(isSealWellFill).length,
        `4F ${marker} tide removed: incremental patch bakes newly non-flooded seal ONCE on staticCanvas`,
      ).toBe(1);
      expect(
        main.paints.filter(isSealWellFill).length,
        `4F ${marker} tide removed: main canvas draws ONLY exit`,
      ).toBe(1);
    }

    // 5. Irregular grid (!validGrid), invalid tide phase, and direct drawStaticDungeonPass with corrodeTideMask
    disposeTileCaches();
    if (activeDom !== null) {
      activeDom.restore();
      activeDom = null;
    }
    for (const phase of ALL_TIDE_PHASES) {
      const irregRec = createSpyCtx();
      drawDungeonViewport(
        irregRec.ctx,
        build4FView({ floodedMarker: 'vault', phase, irregularGrid: true }),
        vpW,
        vpH,
        0.4,
        { skipPlayerToken: true },
      );
      expect(irregRec.getSaveDepth()).toBe(0);
      expect(
        irregRec.paints.filter(isSealWellFill).length,
        `4F irregularGrid vault/${phase}: flooded static seal draws ONCE`,
      ).toBe(1);
      expect(
        irregRec.paints.filter(isPedestalStroke).length,
        `4F irregularGrid vault/${phase}: flooded pedestal draws ONCE`,
      ).toBe(1);
    }

    // Invalid corrodeTide.phase must neither defer nor lose the floor seal
    const badPhaseView = build4FView({ floodedMarker: 'altar', phase: 'surge' });
    const badPhaseRec = createSpyCtx();
    drawDungeonViewport(
      badPhaseRec.ctx,
      {
        ...badPhaseView,
        corrodeTide: {
          phase: 'bogus' as unknown as CorrodeTideRenderState['phase'],
          floodedMask: badPhaseView.corrodeTide?.floodedMask ?? [],
        },
      },
      vpW,
      vpH,
      0.4,
      { skipPlayerToken: true },
    );
    expect(badPhaseRec.getSaveDepth()).toBe(0);
    expect(
      badPhaseRec.paints.filter(isSealWellFill).length,
      'invalid corrodeTide.phase must still draw static floor seal ONCE',
    ).toBe(1);

    // Direct drawStaticDungeonPass with optional corrodeTideMask defers visible flooded seals while baking dry/explored seals
    const passView = build4FView({ floodedMarker: 'relic', dryMarker: 'vault', phase: 'calm' });
    const passWithMask = createSpyCtx();
    const passWithoutMask = createSpyCtx();
    drawStaticDungeonPass(
      passWithMask.ctx,
      passView.cells,
      passView.cells,
      width,
      height,
      null,
      originX,
      originY,
      tileSize,
      4,
      passView.corrodeTide?.floodedMask ?? null,
    );
    drawStaticDungeonPass(
      passWithoutMask.ctx,
      passView.cells,
      passView.cells,
      width,
      height,
      null,
      originX,
      originY,
      tileSize,
      4,
    );
    expect(passWithMask.paints.filter(isSealWellFill).length).toBe(1);
    expect(passWithoutMask.paints.filter(isSealWellFill).length).toBe(2);
  });

  it('guards non-finite originX/originY and cell coordinates in Pass 2a/2b with saveDepth === 0, zero floor === 1 regression, and zero WITH_ALPHA_CACHE churn', () => {
    // 1. Non-finite camera/player overflow producing non-finite originX/originY AND adversarial non-finite cell coords
    const badCells: DungeonRenderCell[] = [
      { x: 0, y: 0, walkable: true, fog: 'visible', marker: 'vault', hasLantern: true },
      { x: Number.NaN, y: 0, walkable: true, fog: 'visible', marker: 'exit', hasLantern: true },
      { x: 1, y: Number.POSITIVE_INFINITY, walkable: true, fog: 'visible', marker: 'boss', hasLantern: true },
      { x: Number.NEGATIVE_INFINITY, y: 1, walkable: false, fog: 'visible', marker: 'secret', hasLantern: true },
      { x: 1e307, y: 0, walkable: true, fog: 'visible', marker: 'boss', hasLantern: true },
    ];
    const mask = [true, true, true, true];

    // Direct + cached DOM paths with non-finite camera overflow & non-finite cell coordinates
    for (const withDom of [false, true] as const) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
        activeDom = null;
      }
      if (withDom) {
        activeDom = installSpyDom();
      }

      for (const camOpts of [
        { cameraX: 1e307, cameraY: 0 },
        { cameraX: 0, cameraY: -1e307 },
        { cameraX: 1e307, cameraY: 1e307 },
        { cameraX: 0, cameraY: 0 },
      ] as const) {
        const rec = createSpyCtx();
        const view: DungeonRenderView = {
          floor: 4,
          width: 2,
          height: 2,
          playerX: 0,
          playerY: 0,
          cells: badCells,
          corrodeTide: { phase: 'surge', floodedMask: mask },
        };
        expect(() =>
          drawDungeonViewport(rec.ctx, view, 320, 240, 0.5, {
            skipPlayerToken: true,
            cameraX: camOpts.cameraX,
            cameraY: camOpts.cameraY,
          }),
        ).not.toThrow();
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.getMinSaveDepth()).toBe(0);
        expect(
          rec.nonFiniteCalls,
          `withDom=${String(withDom)} cam=(${camOpts.cameraX},${camOpts.cameraY}) must pass 0 non-finite coords to Canvas2D`,
        ).toEqual([]);
      }
    }

    // 2. Zero floor === 1 regression: floor === undefined === floor === 1 0-ULP across tiles & viewport
    disposeTileCaches();
    if (activeDom !== null) {
      activeDom.restore();
      activeDom = null;
    }
    const f1Cells: DungeonRenderCell[] = [
      { x: 0, y: 0, walkable: false, fog: 'visible', marker: 'secret', hasLantern: true },
      { x: 1, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 0, y: 1, walkable: true, fog: 'visible', marker: 'vault', hasLantern: false, isCorridor: true },
      { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'exit', hasLantern: false, isCorridor: false },
      { x: 2, y: 1, walkable: true, fog: 'explored', marker: 'relic', hasLantern: false, isCorridor: false },
      { x: 0, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 1, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
    ];
    const f1Explicit = createSpyCtx();
    const f1Default = createSpyCtx();
    drawDungeonViewport(
      f1Explicit.ctx,
      { floor: 1, width: 3, height: 3, playerX: 1, playerY: 1, cells: f1Cells },
      320,
      240,
      0.5,
      { skipPlayerToken: true },
    );
    drawDungeonViewport(
      f1Default.ctx,
      { width: 3, height: 3, playerX: 1, playerY: 1, cells: f1Cells },
      320,
      240,
      0.5,
      { skipPlayerToken: true },
    );
    expect(f1Explicit.getSaveDepth()).toBe(0);
    expect(f1Default.ops).toEqual(f1Explicit.ops);

    // 3. Zero WITH_ALPHA_CACHE Map.set churn on steady-state 4F tide transitions & bare-ctx floor renders
    const f4Cells: DungeonRenderCell[] = [
      { x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 1, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 0, y: 1, walkable: true, fog: 'visible', marker: 'vault', hasLantern: false, isCorridor: false },
      { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'exit', hasLantern: false, isCorridor: false },
      { x: 2, y: 1, walkable: true, fog: 'visible', marker: 'altar', hasLantern: false, isCorridor: false },
      { x: 0, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 1, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
    ];
    const f4Mask = [false, false, false, true, true, true, false, false, false];
    activeDom = installSpyDom();
    const warmCtx = createSpyCtx();
    // Warm up Tier-2 cache (if any) + StaticDungeonCache across all 3 phases once
    for (const phase of ALL_TIDE_PHASES) {
      drawDungeonViewport(
        warmCtx.ctx,
        {
          floor: 4,
          width: 3,
          height: 3,
          playerX: 1,
          playerY: 1,
          cells: f4Cells,
          corrodeTide: { phase, floodedMask: f4Mask },
        },
        320,
        240,
        0.2,
        { skipPlayerToken: true },
      );
    }
    const bareWarm = createSpyCtx(ALL_OPTIONAL_METHODS);
    for (const floor of ALL_FLOORS) {
      drawDungeonTile(
        bareWarm.ctx,
        { floor, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      );
    }

    const setSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (const sampleT of [0.13, 0.37, 0.71, 1.19] as const) {
        for (const phase of ALL_TIDE_PHASES) {
          warmCtx.reset();
          drawDungeonViewport(
            warmCtx.ctx,
            {
              floor: 4,
              width: 3,
              height: 3,
              playerX: 1,
              playerY: 1,
              cells: f4Cells,
              corrodeTide: { phase, floodedMask: f4Mask },
            },
            320,
            240,
            sampleT,
            { skipPlayerToken: true },
          );
          expect(warmCtx.getSaveDepth()).toBe(0);
        }
      }
      for (const floor of ALL_FLOORS) {
        bareWarm.reset();
        drawDungeonTile(
          bareWarm.ctx,
          { floor, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          48,
          0.5,
        );
      }
      expect(setSpy, 'steady 4F tide transitions & bare-ctx floor tiles must cause 0 Map.set writes').not.toHaveBeenCalled();
    } finally {
      setSpy.mockRestore();
    }
  });
});
