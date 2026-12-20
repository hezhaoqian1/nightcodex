import { afterEach, describe, expect, it } from 'vitest';

import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES } from '../src/render/floorThemes';
import { withAlpha } from '../src/render/palette';
import {
  CORRODE_TIDE_ABYSS_FILL,
  disposeTileCaches,
  drawDungeonViewport,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';

type CorrodeTidePhase = CorrodeTideRenderState['phase'];

const FLOODED_STATIC_MARKERS: readonly Exclude<RoomMarker, 'none' | 'exit' | 'boss'>[] = [
  'encounter',
  'entrance',
  'relic',
  'sanctuary',
  'vault',
  'trap',
  'altar',
  'elite',
  'secret',
];

const ALL_TIDE_PHASES: readonly CorrodeTidePhase[] = ['calm', 'warning', 'surge'];

interface ClipRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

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

interface RecordedOp {
  readonly index: number;
  readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect' | 'drawImage';
  readonly style: string;
  readonly alpha: number;
  readonly clip: ClipRect | null;
  readonly arcs: readonly RecordedArc[];
  readonly drawImageTarget: unknown;
  readonly drawImageDx: number;
  readonly drawImageDy: number;
}

interface Recorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedOp[];
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function createRecorder(vpW: number = VIEWPORT.width, vpH: number = VIEWPORT.height): Recorder {
  const ops: RecordedOp[] = [];
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let alpha = 1;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let activeClip: ClipRect | null = null;
  let saveDepth = 0;
  let pendingRects: RecordedRect[] = [];
  let pendingArcs: RecordedArc[] = [];

  interface Frame {
    readonly fillStyle: string;
    readonly strokeStyle: string;
    readonly alpha: number;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly tx: number;
    readonly ty: number;
    readonly sx: number;
    readonly sy: number;
    readonly activeClip: ClipRect | null;
  }
  const stack: Frame[] = [];

  const fmt = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (v !== null && typeof v === 'object' && '__grad' in v) {
      return String((v as { readonly __grad: string }).__grad);
    }
    return 'obj';
  };

  const stub: Record<string, unknown> = {
    canvas: { width: vpW, height: vpH },
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = fmt(v);
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = fmt(v);
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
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
      saveDepth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        alpha,
        lineWidth,
        lineCap,
        lineJoin,
        tx,
        ty,
        sx,
        sy,
        activeClip,
      });
    },
    restore(): void {
      saveDepth -= 1;
      const f = stack.pop();
      if (f !== undefined) {
        fillStyle = f.fillStyle;
        strokeStyle = f.strokeStyle;
        alpha = f.alpha;
        lineWidth = f.lineWidth;
        lineCap = f.lineCap;
        lineJoin = f.lineJoin;
        tx = f.tx;
        ty = f.ty;
        sx = f.sx;
        sy = f.sy;
        activeClip = f.activeClip;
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
    rotate(): void {},
    setLineDash(): void {},
    beginPath(): void {
      pendingRects = [];
      pendingArcs = [];
    },
    closePath(): void {},
    moveTo(): void {},
    lineTo(): void {},
    quadraticCurveTo(): void {},
    bezierCurveTo(): void {},
    rect(x: number, y: number, w: number, h: number): void {
      pendingRects.push({
        x: tx + x * sx,
        y: ty + y * sy,
        w: w * sx,
        h: h * sy,
      });
    },
    arc(cx: number, cy: number, r: number): void {
      pendingArcs.push({
        cx: tx + cx * sx,
        cy: ty + cy * sy,
        r: r * Math.abs(sx),
      });
    },
    ellipse(): void {},
    clip(): void {
      if (pendingRects.length === 1) {
        const only = pendingRects[0];
        if (only !== undefined) {
          activeClip = only;
        }
      } else if (pendingRects.length > 1) {
        activeClip = null;
      }
    },
    clearRect(): void {},
    fill(): void {
      ops.push({
        index: ops.length,
        op: 'fill',
        style: fillStyle,
        alpha,
        clip: activeClip,
        arcs: [...pendingArcs],
        drawImageTarget: null,
        drawImageDx: 0,
        drawImageDy: 0,
      });
    },
    stroke(): void {
      ops.push({
        index: ops.length,
        op: 'stroke',
        style: strokeStyle,
        alpha,
        clip: activeClip,
        arcs: [...pendingArcs],
        drawImageTarget: null,
        drawImageDx: 0,
        drawImageDy: 0,
      });
    },
    fillRect(): void {
      ops.push({
        index: ops.length,
        op: 'fillRect',
        style: fillStyle,
        alpha,
        clip: activeClip,
        arcs: [],
        drawImageTarget: null,
        drawImageDx: 0,
        drawImageDy: 0,
      });
    },
    strokeRect(): void {
      ops.push({
        index: ops.length,
        op: 'strokeRect',
        style: strokeStyle,
        alpha,
        clip: activeClip,
        arcs: [],
        drawImageTarget: null,
        drawImageDx: 0,
        drawImageDy: 0,
      });
    },
    drawImage(img: unknown, dx = 0, dy = 0): void {
      ops.push({
        index: ops.length,
        op: 'drawImage',
        style: 'image',
        alpha,
        clip: activeClip,
        arcs: [],
        drawImageTarget: img,
        drawImageDx: dx,
        drawImageDy: dy,
      });
    },
    createLinearGradient(): CanvasGradient {
      return {
        __grad: 'L',
        addColorStop(): void {},
      } as unknown as CanvasGradient;
    },
    createRadialGradient(): CanvasGradient {
      return {
        __grad: 'R',
        addColorStop(): void {},
      } as unknown as CanvasGradient;
    },
  };

  Object.defineProperty(stub, 'globalAlpha', {
    configurable: true,
    enumerable: true,
    get: () => alpha,
    set: (v: number) => {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1) {
        alpha = v;
      }
    },
  });

  return {
    ctx: stub as unknown as CanvasRenderingContext2D,
    ops,
    getSaveDepth: () => saveDepth,
    reset: () => {
      ops.length = 0;
    },
  };
}

interface CapturedCanvas {
  readonly element: unknown;
  readonly width: number;
  readonly height: number;
  readonly rec: Recorder;
}

interface SpyDom {
  readonly canvases: readonly CapturedCanvas[];
  readonly findStaticCanvas: (vpW: number, vpH: number) => CapturedCanvas | undefined;
  readonly restore: () => void;
}

function installSpyDom(): SpyDom {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: CapturedCanvas[] = [];

  const mockDoc = {
    createElement(tag: string): unknown {
      if (tag.toLowerCase() !== 'canvas') {
        return {};
      }
      const rec = createRecorder();
      let width = 0;
      let height = 0;
      const element = {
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
      canvases.push({
        element,
        get width() {
          return width;
        },
        get height() {
          return height;
        },
        rec,
      });
      return element;
    },
  };

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: mockDoc,
  });

  return {
    canvases,
    findStaticCanvas: (vpW: number, vpH: number) =>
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

function computeTileSize(width: number, height: number, gridW: number, gridH: number): number {
  const raw = Math.floor(Math.min((width * 0.72) / gridW, (height * 0.76) / gridH));
  return Math.max(48, Math.min(64, raw));
}

function computeViewportOrigin(
  vpW: number,
  vpH: number,
  cameraX: number,
  cameraY: number,
  tileSize: number,
): readonly [number, number] {
  const isResting =
    Math.abs(cameraX - Math.round(cameraX)) < 1e-4 &&
    Math.abs(cameraY - Math.round(cameraY)) < 1e-4;
  const rawX = vpW * 0.5 - (cameraX + 0.5) * tileSize;
  const rawY = vpH * 0.5 - (cameraY + 0.5) * tileSize;
  return [isResting ? Math.round(rawX) : rawX, isResting ? Math.round(rawY) : rawY] as const;
}

function findFloorSealWells(ops: readonly RecordedOp[], tileSize: number): readonly RecordedOp[] {
  const wellStyle = withAlpha(FLOOR_THEMES[4].palette.abyssBg, 0.34);
  const ringR = tileSize * 0.34;
  return ops.filter(
    (o) =>
      o.op === 'fill' &&
      o.style === wellStyle &&
      o.arcs.some((a) => Math.abs(a.r - ringR) <= 0.5),
  );
}

function findWallSealBezels(ops: readonly RecordedOp[]): readonly RecordedOp[] {
  const bezelStyle = withAlpha(FLOOR_THEMES[4].palette.abyssBg, 0.56);
  return ops.filter((o) => o.op === 'fill' && o.style === bezelStyle);
}

function findLastTideOverlayOpIndex(ops: readonly RecordedOp[]): number {
  const p4 = FLOOR_THEMES[4].palette;
  const tideStyles = new Set<string>([
    p4.accentBright,
    CORRODE_TIDE_ABYSS_FILL,
    withAlpha(p4.accentBright, 0.5),
    withAlpha(p4.accentBright, 0.82),
    withAlpha(CORRODE_TIDE_ABYSS_FILL, 0.58),
  ]);
  let last = -1;
  for (const op of ops) {
    if ((op.op === 'fill' || op.op === 'stroke') && tideStyles.has(op.style)) {
      last = op.index;
    }
  }
  return last;
}

function countWellsAtTile(
  wells: readonly RecordedOp[],
  originX: number,
  originY: number,
  gx: number,
  gy: number,
  tileSize: number,
): number {
  const expectedCx = originX + (gx + 0.5) * tileSize;
  const expectedCy = originY + (gy + 0.5) * tileSize;
  let count = 0;
  for (const op of wells) {
    if (
      op.arcs.some(
        (a) => Math.abs(a.cx - expectedCx) <= 0.75 && Math.abs(a.cy - expectedCy) <= 0.75,
      )
    ) {
      count += 1;
    }
  }
  return count;
}

function buildLarge4FDungeon(opts: {
  readonly phase: CorrodeTidePhase;
  readonly toggleCornerFog?: FogState;
  readonly floodDryVault?: boolean;
  readonly dryFloodedAltar?: boolean;
}): {
  readonly view: DungeonRenderView;
  readonly floodedStaticCoords: readonly (readonly [number, number, RoomMarker])[];
  readonly exitCoord: readonly [number, number];
  readonly bossCoord: readonly [number, number];
  readonly dryVaultCoord: readonly [number, number];
  readonly exploredFloodedCoord: readonly [number, number];
  readonly dynamicWallSealCoord: readonly [number, number];
  readonly staticWallSealCoord: readonly [number, number];
  readonly farEastFloodedCoords: readonly (readonly [number, number, RoomMarker])[];
} {
  const width = 38;
  const height = 24;
  const cells: DungeonRenderCell[] = [];
  const floodedMask = new Array<boolean>(width * height).fill(false);

  // Cluster all 9 flooded static markers in a central 3x3 block around (11..13, 10..12)
  // so every single one stays inside the 640x480 viewport across +/-2.5-tile scrolls.
  const floodedStaticCoords: Array<readonly [number, number, RoomMarker]> = [];
  FLOODED_STATIC_MARKERS.forEach((marker, idx) => {
    const gx = 11 + (idx % 3);
    const gy = 10 + Math.floor(idx / 3);
    floodedStaticCoords.push([gx, gy, marker] as const);
  });
  const floodedStaticMap = new Map<string, RoomMarker>();
  for (const [gx, gy, marker] of floodedStaticCoords) {
    floodedStaticMap.set(`${gx},${gy}`, marker);
  }

  const exitCoord = [14, 10] as const;
  const bossCoord = [14, 11] as const;
  const dryVaultCoord = [10, 12] as const;
  const exploredFloodedCoord = [10, 11] as const;
  const dynamicWallSealCoord = [14, 12] as const; // non-walkable visible secret wall with lantern
  const staticWallSealCoord = [10, 10] as const; // non-walkable visible lanternless secret wall

  // Far-east flooded static markers well outside the 640x480 + 2-tile-pad buffer across camX in [11.75, 14.25]
  const farEastFloodedCoords: readonly (readonly [number, number, RoomMarker])[] = [
    [27, 10, 'vault'],
    [27, 11, 'relic'],
    [27, 12, 'sanctuary'],
  ];
  const farEastMap = new Map<string, RoomMarker>();
  for (const [gx, gy, marker] of farEastFloodedCoords) {
    farEastMap.set(`${gx},${gy}`, marker);
  }

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      const isDynamicWall = x === dynamicWallSealCoord[0] && y === dynamicWallSealCoord[1];
      const isStaticWall = x === staticWallSealCoord[0] && y === staticWallSealCoord[1];
      let walkable = !isBorder && !isDynamicWall && !isStaticWall;
      let fog: FogState = 'visible';
      let marker: RoomMarker = 'none';
      let hasLantern = false;

      if (x === 9 && y === 9 && opts.toggleCornerFog !== undefined) {
        fog = opts.toggleCornerFog;
      }

      const key = `${x},${y}`;
      const centralMarker = floodedStaticMap.get(key);
      const farMarker = farEastMap.get(key);

      if (centralMarker !== undefined) {
        marker = centralMarker;
        const isAltarDried = centralMarker === 'altar' && opts.dryFloodedAltar === true;
        floodedMask[y * width + x] = !isAltarDried;
      } else if (farMarker !== undefined) {
        marker = farMarker;
        floodedMask[y * width + x] = true;
      } else if (x === exitCoord[0] && y === exitCoord[1]) {
        marker = 'exit';
        floodedMask[y * width + x] = true;
      } else if (x === bossCoord[0] && y === bossCoord[1]) {
        marker = 'boss';
        floodedMask[y * width + x] = true;
      } else if (x === dryVaultCoord[0] && y === dryVaultCoord[1]) {
        marker = 'vault';
        floodedMask[y * width + x] = opts.floodDryVault === true;
      } else if (x === exploredFloodedCoord[0] && y === exploredFloodedCoord[1]) {
        marker = 'relic';
        fog = 'explored';
        floodedMask[y * width + x] = true;
      } else if (isDynamicWall) {
        walkable = false;
        marker = 'secret';
        hasLantern = true;
      } else if (isStaticWall) {
        walkable = false;
        marker = 'secret';
        hasLantern = false;
      }

      cells.push({
        x,
        y,
        walkable,
        fog,
        marker,
        hasLantern,
        isCorridor: false,
      });
    }
  }

  return {
    view: {
      width,
      height,
      floor: 4,
      playerX: 12,
      playerY: 11,
      cells,
      corrodeTide: {
        phase: opts.phase,
        floodedMask,
      },
    },
    floodedStaticCoords,
    exitCoord,
    bossCoord,
    dryVaultCoord,
    exploredFloodedCoord,
    dynamicWallSealCoord,
    staticWallSealCoord,
    farEastFloodedCoords,
  };
}

let activeDom: SpyDom | null = null;

afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
  disposeTileCaches();
});

describe('[WORLD-AUD-11.1] 4F flooded visible floor seals parity across sameContentRef scroll-shift fast path & incremental patches', () => {
  it('1. preserves exact single-draw Pass 2a rendering of all 9 flooded static markers + exit/boss + dynamic wall seals across calm/warning/surge on cold frame, within-pad glide, multi-direction sameContentRef&&hasShift fast path, and stationary reuse', () => {
    const vpW = 640;
    const vpH = 480;
    const tileSize = computeTileSize(vpW, vpH, 38, 24);
    expect(tileSize).toBe(TILE_METRICS.size);

    for (const phase of ALL_TIDE_PHASES) {
      disposeTileCaches();
      activeDom = installSpyDom();
      const fixture = buildLarge4FDungeon({ phase, toggleCornerFog: 'hidden' });
      const vpRec = createRecorder(vpW, vpH);

      const assertDynamicSingleDrawAndZOrder = (
        label: string,
        camX: number,
        camY: number,
      ): void => {
        expect(vpRec.getSaveDepth(), `${label}: saveDepth === 0`).toBe(0);
        const [originX, originY] = computeViewportOrigin(vpW, vpH, camX, camY, tileSize);
        const wells = findFloorSealWells(vpRec.ops, tileSize);
        const lastTideIdx = findLastTideOverlayOpIndex(vpRec.ops);
        expect(lastTideIdx, `${label}: 4F tide overlay must emit ops`).toBeGreaterThan(-1);

        // Every one of the 9 flooded visible static floor seals draws EXACTLY ONCE (never 0, never 2!)
        for (const [gx, gy, marker] of fixture.floodedStaticCoords) {
          expect(
            countWellsAtTile(wells, originX, originY, gx, gy, tileSize),
            `${label}: flooded static '${marker}' at (${gx},${gy}) must draw strictly ONCE`,
          ).toBe(1);
        }
        // Flooded visible exit & boss draw EXACTLY ONCE in Pass 2b
        expect(
          countWellsAtTile(wells, originX, originY, fixture.exitCoord[0], fixture.exitCoord[1], tileSize),
          `${label}: flooded visible 'exit' must draw strictly ONCE`,
        ).toBe(1);
        expect(
          countWellsAtTile(wells, originX, originY, fixture.bossCoord[0], fixture.bossCoord[1], tileSize),
          `${label}: flooded visible 'boss' must draw strictly ONCE`,
        ).toBe(1);
        // Dry visible static vault & explored flooded relic stay in StaticDungeonCache (0 dynamic draws!)
        expect(
          countWellsAtTile(
            wells,
            originX,
            originY,
            fixture.dryVaultCoord[0],
            fixture.dryVaultCoord[1],
            tileSize,
          ),
          `${label}: dry visible 'vault' must NOT double-draw dynamically`,
        ).toBe(0);
        expect(
          countWellsAtTile(
            wells,
            originX,
            originY,
            fixture.exploredFloodedCoord[0],
            fixture.exploredFloodedCoord[1],
            tileSize,
          ),
          `${label}: explored flooded 'relic' must NOT double-draw dynamically`,
        ).toBe(0);
        // Exact total dynamic floor seal wells = 9 flooded static + 2 exit/boss = 11
        expect(wells, `${label}: exact 11 dynamic floor wells`).toHaveLength(11);
        // Every dynamic floor seal paints strictly AFTER the 4F tide overlay
        expect(
          Math.min(...wells.map((w) => w.index)),
          `${label}: all dynamic floor seals must paint strictly AFTER 4F tide overlay`,
        ).toBeGreaterThan(lastTideIdx);

        // Dynamic wall seal (lanterned visible secret wall) paints ONCE in Pass 2b; static wall seal stays in StaticDungeonCache
        const wallBezels = findWallSealBezels(vpRec.ops);
        expect(wallBezels, `${label}: exactly 1 dynamic wall seal bezel in Pass 2b`).toHaveLength(1);
      };

      // Frame 1: Cold cache build at (12, 11)
      drawDungeonViewport(vpRec.ctx, fixture.view, vpW, vpH, 0.25, {
        skipPlayerToken: true,
        cameraX: 12,
        cameraY: 11,
      });
      const staticCanvas = activeDom.findStaticCanvas(vpW, vpH);
      expect(staticCanvas, `phase=${phase}: StaticDungeonCache canvas must exist`).toBeDefined();
      if (staticCanvas === undefined) return;

      // Offscreen static canvas bakes ONLY dry vault + explored flooded relic (= 2 wells) and 1 static wall bezel
      expect(
        findFloorSealWells(staticCanvas.rec.ops, tileSize),
        `phase=${phase} F1 static cache must bake only dry vault + explored relic (2 wells)`,
      ).toHaveLength(2);
      expect(
        findWallSealBezels(staticCanvas.rec.ops),
        `phase=${phase} F1 static cache must bake only lanternless static wall seal (1 bezel)`,
      ).toHaveLength(1);
      assertDynamicSingleDrawAndZOrder(`phase=${phase} F1 cold`, 12, 11);

      // Frame 2a: Small smooth glide (+0.25 tile, inside pad = 2 tiles) -> cache HIT (0 static ops)
      vpRec.reset();
      staticCanvas.rec.reset();
      drawDungeonViewport(vpRec.ctx, fixture.view, vpW, vpH, 0.3, {
        skipPlayerToken: true,
        cameraX: 12.25,
        cameraY: 11,
      });
      expect(staticCanvas.rec.ops, `phase=${phase} F2a within-pad glide: 0 static ops`).toHaveLength(0);
      assertDynamicSingleDrawAndZOrder(`phase=${phase} F2a within-pad glide`, 12.25, 11);

      // Frames 2b..2f: Multi-direction >pad shifts on the EXACT SAME dungeon ref triggering sameContentRef && hasShift fast path!
      const scrollSteps: readonly (readonly [string, number, number])[] = [
        ['+X shift', 14.25, 11],
        ['-X shift', 11.75, 11],
        ['+Y shift', 11.75, 13.25],
        ['-Y shift', 11.75, 10.75],
        ['diagonal shift', 14.0, 13.0],
      ];
      for (const [stepLabel, camX, camY] of scrollSteps) {
        vpRec.reset();
        staticCanvas.rec.reset();
        drawDungeonViewport(vpRec.ctx, fixture.view, vpW, vpH, 0.35, {
          skipPlayerToken: true,
          cameraX: camX,
          cameraY: camY,
        });
        const selfBlits = staticCanvas.rec.ops.filter(
          (o) => o.op === 'drawImage' && o.drawImageTarget === staticCanvas.element,
        );
        expect(
          selfBlits,
          `phase=${phase} ${stepLabel}: MUST take sameContentRef&&hasShift self-blit fast path (not full rebuild)`,
        ).toHaveLength(1);
        assertDynamicSingleDrawAndZOrder(`phase=${phase} ${stepLabel}`, camX, camY);
      }

      // Frame 3: Stationary cache reuse frame after scroll-shift (0 static ops)
      vpRec.reset();
      staticCanvas.rec.reset();
      drawDungeonViewport(vpRec.ctx, fixture.view, vpW, vpH, 0.45, {
        skipPlayerToken: true,
        cameraX: 14.0,
        cameraY: 13.0,
      });
      expect(staticCanvas.rec.ops, `phase=${phase} F3 post-scroll idle: 0 static ops`).toHaveLength(0);
      assertDynamicSingleDrawAndZOrder(`phase=${phase} F3 post-scroll idle`, 14.0, 13.0);

      activeDom.restore();
      activeDom = null;
    }
  });

  it('2. renders flooded static seals newly scrolled in from outside the initial offscreen buffer (and after scroll-out/scroll-back) strictly ONCE with zero static seal baking', () => {
    const vpW = 640;
    const vpH = 480;
    const tileSize = computeTileSize(vpW, vpH, 38, 24);

    activeDom = installSpyDom();
    const fixture = buildLarge4FDungeon({ phase: 'surge' });
    const vpRec = createRecorder(vpW, vpH);

    // Cold frame at camera (12, 11): far-east flooded tiles at x=27 are outside [originX - pad, originX + vpW + pad]
    drawDungeonViewport(vpRec.ctx, fixture.view, vpW, vpH, 0.2, {
      skipPlayerToken: true,
      cameraX: 12,
      cameraY: 11,
    });
    const staticCanvas = activeDom.findStaticCanvas(vpW, vpH);
    expect(staticCanvas).toBeDefined();
    if (staticCanvas === undefined) return;

    const [orig1X, orig1Y] = computeViewportOrigin(vpW, vpH, 12, 11, tileSize);
    const f1Wells = findFloorSealWells(vpRec.ops, tileSize);
    for (const [gx, gy] of fixture.farEastFloodedCoords) {
      expect(countWellsAtTile(f1Wells, orig1X, orig1Y, gx, gy, tileSize)).toBe(0);
    }

    // Scroll right across multiple sameContentRef && hasShift steps until x=27 is centered on screen
    for (const camX of [14.5, 17.0, 19.5, 22.0, 24.5, 27.0] as const) {
      vpRec.reset();
      staticCanvas.rec.reset();
      drawDungeonViewport(vpRec.ctx, fixture.view, vpW, vpH, 0.3, {
        skipPlayerToken: true,
        cameraX: camX,
        cameraY: 11,
      });
      const selfBlits = staticCanvas.rec.ops.filter(
        (o) => o.op === 'drawImage' && o.drawImageTarget === staticCanvas.element,
      );
      expect(selfBlits, `scroll-in step camX=${camX}: must self-blit fast path`).toHaveLength(1);
      // Newly exposed flooded tiles at x=27 MUST NOT bake static floor seals into staticCanvas
      expect(
        findFloorSealWells(staticCanvas.rec.ops, tileSize),
        `scroll-in step camX=${camX}: 0 static floor seals baked for newly exposed flooded tiles`,
      ).toHaveLength(0);
    }

    const [orig2X, orig2Y] = computeViewportOrigin(vpW, vpH, 27.0, 11, tileSize);
    const farWells = findFloorSealWells(vpRec.ops, tileSize);
    const lastTideIdx = findLastTideOverlayOpIndex(vpRec.ops);
    expect(lastTideIdx).toBeGreaterThan(-1);
    for (const [gx, gy, marker] of fixture.farEastFloodedCoords) {
      expect(
        countWellsAtTile(farWells, orig2X, orig2Y, gx, gy, tileSize),
        `newly scrolled-in flooded '${marker}' at (${gx},${gy}) must draw strictly ONCE`,
      ).toBe(1);
    }
    expect(farWells).toHaveLength(3);
    expect(Math.min(...farWells.map((w) => w.index))).toBeGreaterThan(lastTideIdx);

    // Scroll back left to (12, 11) via sameContentRef && hasShift -> central 11 flooded seals return cleanly ONCE each
    for (const camX of [24.5, 22.0, 19.5, 17.0, 14.5, 12.0] as const) {
      vpRec.reset();
      staticCanvas.rec.reset();
      drawDungeonViewport(vpRec.ctx, fixture.view, vpW, vpH, 0.4, {
        skipPlayerToken: true,
        cameraX: camX,
        cameraY: 11,
      });
      const selfBlits = staticCanvas.rec.ops.filter(
        (o) => o.op === 'drawImage' && o.drawImageTarget === staticCanvas.element,
      );
      expect(selfBlits, `scroll-back step camX=${camX}: must self-blit fast path`).toHaveLength(1);
    }

    const [orig3X, orig3Y] = computeViewportOrigin(vpW, vpH, 12.0, 11, tileSize);
    const returnedWells = findFloorSealWells(vpRec.ops, tileSize);
    for (const [gx, gy, marker] of fixture.floodedStaticCoords) {
      expect(
        countWellsAtTile(returnedWells, orig3X, orig3Y, gx, gy, tileSize),
        `scroll-back flooded '${marker}' at (${gx},${gy}) must draw strictly ONCE`,
      ).toBe(1);
    }
    expect(returnedWells).toHaveLength(11);
  });

  it('3. matches uncached full render 100% across regular incremental patches (fog change, phase flip, dry<->flooded mask flips)', () => {
    const vpW = 640;
    const vpH = 480;
    const tileSize = computeTileSize(vpW, vpH, 38, 24);

    // 3a. Reference uncached full render (no document global) at camera (14.25, 11)
    const refFixture = buildLarge4FDungeon({ phase: 'surge', toggleCornerFog: 'visible' });
    const uncachedRec = createRecorder(vpW, vpH);
    drawDungeonViewport(uncachedRec.ctx, refFixture.view, vpW, vpH, 0.5, {
      skipPlayerToken: true,
      cameraX: 14.25,
      cameraY: 11,
    });
    expect(uncachedRec.getSaveDepth()).toBe(0);
    const [refOrigX, refOrigY] = computeViewportOrigin(vpW, vpH, 14.25, 11, tileSize);
    const uncachedWells = findFloorSealWells(uncachedRec.ops, tileSize);
    // Uncached draws ALL 13 visible/explored floor seals directly on vp ctx:
    // 2 static (dry vault + explored flooded relic) + 9 flooded static + 2 exit/boss = 13
    expect(uncachedWells).toHaveLength(13);
    for (const [gx, gy, marker] of refFixture.floodedStaticCoords) {
      expect(
        countWellsAtTile(uncachedWells, refOrigX, refOrigY, gx, gy, tileSize),
        `uncached flooded '${marker}' at (${gx},${gy})`,
      ).toBe(1);
    }

    // 3b. Cached path: cold -> scroll-shift -> regular fog incremental patch -> phase flips -> dry<->flooded mask flip
    disposeTileCaches();
    activeDom = installSpyDom();
    const vpRec = createRecorder(vpW, vpH);

    const view1 = buildLarge4FDungeon({ phase: 'calm', toggleCornerFog: 'hidden' });
    drawDungeonViewport(vpRec.ctx, view1.view, vpW, vpH, 0.1, {
      skipPlayerToken: true,
      cameraX: 12,
      cameraY: 11,
    });
    const staticCanvas = activeDom.findStaticCanvas(vpW, vpH);
    expect(staticCanvas).toBeDefined();
    if (staticCanvas === undefined) return;

    // Regular incremental patch (new ref with corner (9,9) fog hidden -> visible + >pad shift to 14.25, 11)
    vpRec.reset();
    staticCanvas.rec.reset();
    drawDungeonViewport(vpRec.ctx, refFixture.view, vpW, vpH, 0.5, {
      skipPlayerToken: true,
      cameraX: 14.25,
      cameraY: 11,
    });
    expect(vpRec.getSaveDepth()).toBe(0);
    const patchedWells = findFloorSealWells(vpRec.ops, tileSize);
    const patchedLastTide = findLastTideOverlayOpIndex(vpRec.ops);
    expect(patchedWells, 'regular incremental patch: exact 11 dynamic floor wells').toHaveLength(11);
    expect(Math.min(...patchedWells.map((w) => w.index))).toBeGreaterThan(patchedLastTide);
    for (const [gx, gy, marker] of refFixture.floodedStaticCoords) {
      expect(
        countWellsAtTile(patchedWells, refOrigX, refOrigY, gx, gy, tileSize),
        `regular incremental patch flooded '${marker}' matches uncached 1x draw`,
      ).toBe(1);
    }

    // Immutable phase flip surge -> warning -> calm with new DungeonRenderView ref: 0 static redraws & exact 11 dynamic wells
    for (const nextPhase of ['warning', 'calm', 'surge'] as const) {
      const phaseFixture = buildLarge4FDungeon({ phase: nextPhase, toggleCornerFog: 'visible' });
      vpRec.reset();
      staticCanvas.rec.reset();
      drawDungeonViewport(vpRec.ctx, phaseFixture.view, vpW, vpH, 0.6, {
        skipPlayerToken: true,
        cameraX: 14.25,
        cameraY: 11,
      });
      expect(staticCanvas.rec.ops, `phase flip -> ${nextPhase}: 0 static redraws`).toHaveLength(0);
      const phaseWells = findFloorSealWells(vpRec.ops, tileSize);
      expect(phaseWells, `phase flip -> ${nextPhase}: exact 11 dynamic floor wells`).toHaveLength(11);
      expect(Math.min(...phaseWells.map((w) => w.index))).toBeGreaterThan(
        findLastTideOverlayOpIndex(vpRec.ops),
      );
    }

    // Flooded mask flip: dry vault (10,12) becomes flooded (moves static -> dynamic Pass 2a)
    // AND flooded altar (11,12) becomes dry (moves dynamic Pass 2a -> static Pass 2a)!
    const maskFlipped = buildLarge4FDungeon({
      phase: 'surge',
      toggleCornerFog: 'visible',
      floodDryVault: true,
      dryFloodedAltar: true,
    });
    vpRec.reset();
    staticCanvas.rec.reset();
    drawDungeonViewport(vpRec.ctx, maskFlipped.view, vpW, vpH, 0.7, {
      skipPlayerToken: true,
      cameraX: 14.25,
      cameraY: 11,
    });
    expect(vpRec.getSaveDepth()).toBe(0);

    // Static incremental dirty patch bakes ONLY the newly dried altar (1 well), NOT the newly flooded vault!
    const staticPatchedWells = findFloorSealWells(staticCanvas.rec.ops, tileSize);
    expect(
      staticPatchedWells,
      'mask flip incremental patch bakes newly dried altar once and omits newly flooded vault',
    ).toHaveLength(1);

    // Viewport dynamic pass draws newly flooded vault (10,12) ONCE and omits newly dried altar (11,12) (still 11 dynamic wells total!)
    const maskFlipVpWells = findFloorSealWells(vpRec.ops, tileSize);
    expect(maskFlipVpWells, 'mask flip dynamic wells stay exactly 11').toHaveLength(11);
    expect(
      countWellsAtTile(
        maskFlipVpWells,
        refOrigX,
        refOrigY,
        maskFlipped.dryVaultCoord[0],
        maskFlipped.dryVaultCoord[1],
        tileSize,
      ),
      'newly flooded vault at (10,12) now draws strictly ONCE in Pass 2a',
    ).toBe(1);
    const altarCoord = maskFlipped.floodedStaticCoords.find((entry) => entry[2] === 'altar');
    expect(altarCoord).toBeDefined();
    if (altarCoord !== undefined) {
      expect(
        countWellsAtTile(maskFlipVpWells, refOrigX, refOrigY, altarCoord[0], altarCoord[1], tileSize),
        'newly dried altar must NOT draw dynamically after moving back to StaticDungeonCache',
      ).toBe(0);
    }
  });
});
