import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { TILE_METRICS, VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import {
  disposeTileCaches,
  drawCourtyardLanternMotesOverlay,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';
import { createRun } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

// =============================================================================
// Headless Canvas2D Recording Harness (Clip-Aware, Hostile Alpha & Spy DOM)
// =============================================================================

type HostileGlobalAlphaMode =
  | 'readonly-getter'
  | 'throwing-getter-and-setter'
  | 'throwing-setter-only';

interface RecordedArcGeom {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly startAngle: number;
  readonly endAngle: number;
}

interface RecordedRectGeom {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedFillOp {
  readonly style: string;
  readonly alpha: number;
  readonly arcs: readonly RecordedArcGeom[];
  readonly clipRects: readonly RecordedRectGeom[];
}

interface RecordedClipOp {
  readonly rects: readonly RecordedRectGeom[];
}

interface StubCtxOptions {
  readonly initialAlpha?: number;
  readonly nonSnapshottingSaveRestore?: boolean;
  readonly hostileMode?: HostileGlobalAlphaMode;
  readonly throwOnMutatedFill?: boolean;
  readonly includeDrawImage?: boolean;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: RecordedFillOp[];
  readonly clips: RecordedClipOp[];
  readonly styles: string[];
  readonly counts: {
    save: number;
    restore: number;
    clip: number;
    fill: number;
    stroke: number;
    fillRect: number;
    clearRect: number;
    drawImage: number;
  };
  readonly getSaveDepth: () => number;
  readonly getAlphaAtThrow: () => number | null;
  readonly getSetterThrowsAfterDrawError: () => number;
  readonly reset: () => void;
}

interface MockOffscreenCanvas {
  width: number;
  height: number;
  readonly handle: RecordingCtxHandle;
  getContext: (kind: string) => CanvasRenderingContext2D | null;
}

interface InstalledSpyDom {
  readonly canvases: readonly MockOffscreenCanvas[];
  readonly findStaticCanvas: () => MockOffscreenCanvas | undefined;
  readonly findVignetteCanvas: (vpW?: number, vpH?: number) => MockOffscreenCanvas | undefined;
  readonly restore: () => void;
}

interface CtxSnapshot {
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  globalAlpha: number;
  globalCompositeOperation: GlobalCompositeOperation;
  tx: number;
  ty: number;
  sx: number;
  sy: number;
  clipRects: readonly RecordedRectGeom[];
}

function createRecordingCtx(options: StubCtxOptions = {}): RecordingCtxHandle {
  const initialAlpha = options.initialAlpha ?? 1;
  const nonSnapshotting = options.nonSnapshottingSaveRestore ?? false;
  const hostileMode = options.hostileMode;
  const throwOnMutatedFill = options.throwOnMutatedFill ?? false;
  const includeDrawImage = options.includeDrawImage ?? true;

  const fills: RecordedFillOp[] = [];
  const clips: RecordedClipOp[] = [];
  const styles: string[] = [];
  const counts = {
    save: 0,
    restore: 0,
    clip: 0,
    fill: 0,
    stroke: 0,
    fillRect: 0,
    clearRect: 0,
    drawImage: 0,
  };

  let saveDepth = 0;
  let globalAlpha = initialAlpha;
  let attemptedAlpha = initialAlpha;
  let alphaAtThrow: number | null = null;
  let drawErrorThrown = false;
  let setterThrowsAfterDrawError = 0;
  let fillStyle: unknown = '#0B0F1A';
  let strokeStyle: unknown = '#0B0F1A';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;
  let pendingArcs: RecordedArcGeom[] = [];
  let pendingRects: RecordedRectGeom[] = [];
  let activeClipRects: readonly RecordedRectGeom[] = [];
  const stack: CtxSnapshot[] = [];

  const toStyleLabel = (v: unknown): string => {
    if (typeof v === 'string') return v;
    if (v !== null && typeof v === 'object' && '__gradKey' in v) {
      return String((v as { __gradKey: unknown }).__gradKey);
    }
    return String(v);
  };

  const raw: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get fillStyle(): unknown {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle(): unknown {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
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
    get globalCompositeOperation(): GlobalCompositeOperation {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: GlobalCompositeOperation) {
      globalCompositeOperation = v;
    },
    save(): void {
      saveDepth += 1;
      counts.save += 1;
      if (!nonSnapshotting) {
        stack.push({
          fillStyle,
          strokeStyle,
          lineWidth,
          lineCap,
          lineJoin,
          globalAlpha,
          globalCompositeOperation,
          tx,
          ty,
          sx,
          sy,
          clipRects: activeClipRects,
        });
      }
    },
    restore(): void {
      saveDepth -= 1;
      counts.restore += 1;
      if (!nonSnapshotting) {
        const snap = stack.pop();
        if (snap !== undefined) {
          fillStyle = snap.fillStyle;
          strokeStyle = snap.strokeStyle;
          lineWidth = snap.lineWidth;
          lineCap = snap.lineCap;
          lineJoin = snap.lineJoin;
          globalAlpha = snap.globalAlpha;
          attemptedAlpha = snap.globalAlpha;
          globalCompositeOperation = snap.globalCompositeOperation;
          tx = snap.tx;
          ty = snap.ty;
          sx = snap.sx;
          sy = snap.sy;
          activeClipRects = snap.clipRects;
        }
      }
    },
    beginPath(): void {
      pendingArcs = [];
      pendingRects = [];
    },
    closePath(): void {},
    moveTo(): void {},
    lineTo(): void {},
    quadraticCurveTo(): void {},
    bezierCurveTo(): void {},
    arc(x: number, y: number, r: number, startAngle: number, endAngle: number): void {
      pendingArcs.push({
        x: tx + x * sx,
        y: ty + y * sy,
        r: Math.abs(r * sx),
        startAngle,
        endAngle,
      });
    },
    rect(x: number, y: number, w: number, h: number): void {
      pendingRects.push({
        x: tx + x * sx,
        y: ty + y * sy,
        w: w * sx,
        h: h * sy,
      });
    },
    clip(): void {
      counts.clip += 1;
      const snapshot = pendingRects.slice();
      activeClipRects = snapshot;
      clips.push({ rects: snapshot });
    },
    translate(dx: number, dy: number): void {
      tx += dx * sx;
      ty += dy * sy;
    },
    scale(kx: number, ky: number): void {
      sx *= kx;
      sy *= ky;
    },
    rotate(): void {},
    setLineDash(): void {},
    clearRect(): void {
      counts.clearRect += 1;
    },
    fill(): void {
      if (throwOnMutatedFill) {
        const activeAlpha = hostileMode !== undefined ? attemptedAlpha : globalAlpha;
        if (Math.abs(activeAlpha - initialAlpha) > 1e-4) {
          alphaAtThrow = activeAlpha;
          drawErrorThrown = true;
          throw new Error('simulated sconce mote fill failure');
        }
      }
      counts.fill += 1;
      const label = toStyleLabel(fillStyle);
      styles.push(label);
      fills.push({
        style: label,
        alpha: globalAlpha,
        arcs: pendingArcs.slice(),
        clipRects: activeClipRects,
      });
    },
    stroke(): void {
      counts.stroke += 1;
      styles.push(toStyleLabel(strokeStyle));
    },
    fillRect(): void {
      counts.fillRect += 1;
      styles.push(toStyleLabel(fillStyle));
    },
    strokeRect(): void {},
    createRadialGradient(): CanvasGradient {
      const stops: string[] = [];
      const grad = {
        __gradKey: 'R()',
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          styles.push(color);
          grad.__gradKey = `R(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
    createLinearGradient(): CanvasGradient {
      const stops: string[] = [];
      const grad = {
        __gradKey: 'L()',
        addColorStop(offset: number, color: string): void {
          stops.push(`${offset}:${color}`);
          styles.push(color);
          grad.__gradKey = `L(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
  };

  if (hostileMode === 'readonly-getter') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => initialAlpha,
    });
  } else if (hostileMode === 'throwing-getter-and-setter') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => {
        throw new Error('simulated globalAlpha get failure');
      },
      set: (v: number) => {
        attemptedAlpha = v;
        if (drawErrorThrown) {
          setterThrowsAfterDrawError += 1;
        }
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else if (hostileMode === 'throwing-setter-only') {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => initialAlpha,
      set: (v: number) => {
        attemptedAlpha = v;
        if (drawErrorThrown) {
          setterThrowsAfterDrawError += 1;
        }
        throw new Error('simulated globalAlpha set failure');
      },
    });
  } else {
    Object.defineProperty(raw, 'globalAlpha', {
      configurable: true,
      enumerable: true,
      get: () => globalAlpha,
      set: (v: number) => {
        globalAlpha = v;
        attemptedAlpha = v;
      },
    });
  }

  if (includeDrawImage) {
    raw.drawImage = (): void => {
      counts.drawImage += 1;
    };
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    fills,
    clips,
    styles,
    counts,
    getSaveDepth: () => saveDepth,
    getAlphaAtThrow: () => alphaAtThrow,
    getSetterThrowsAfterDrawError: () => setterThrowsAfterDrawError,
    reset: () => {
      fills.length = 0;
      clips.length = 0;
      styles.length = 0;
      counts.save = 0;
      counts.restore = 0;
      counts.clip = 0;
      counts.fill = 0;
      counts.stroke = 0;
      counts.fillRect = 0;
      counts.clearRect = 0;
      counts.drawImage = 0;
    },
  };
}

function installSpyDom(): InstalledSpyDom {
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: MockOffscreenCanvas[] = [];
  const mockDocument = {
    createElement: (tag: string): MockOffscreenCanvas => {
      if (tag !== 'canvas') {
        throw new Error(`Unexpected element tag: ${tag}`);
      }
      const handle = createRecordingCtx({ includeDrawImage: true });
      const canvas: MockOffscreenCanvas = {
        width: 0,
        height: 0,
        handle,
        getContext: (kind: string) => (kind === '2d' ? handle.ctx : null),
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: mockDocument,
  });

  return {
    canvases,
    findStaticCanvas: () =>
      canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height),
    findVignetteCanvas: (vpW = VIEWPORT.width, vpH = VIEWPORT.height) =>
      canvases.find((c) => c.width === vpW && c.height === vpH),
    restore: () => {
      if (prevDescriptor !== undefined) {
        Object.defineProperty(globalThis, 'document', prevDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).document;
      }
    },
  };
}

function extractUniqueRgba(styles: readonly string[]): string[] {
  const unique = new Set<string>();
  const re = /rgba\([^)]+\)/g;
  for (let i = 0; i < styles.length; i += 1) {
    const token = styles[i];
    if (token === undefined) continue;
    const matches = token.match(re);
    if (matches !== null) {
      for (let j = 0; j < matches.length; j += 1) {
        const m = matches[j];
        if (m !== undefined) {
          unique.add(m);
        }
      }
    }
  }
  return Array.from(unique).sort();
}

function makeCell(
  x: number,
  y: number,
  opts: {
    readonly walkable?: boolean;
    readonly fog?: FogState;
    readonly marker?: RoomMarker;
    readonly hasLantern?: boolean;
  } = {},
): DungeonRenderCell {
  return {
    x,
    y,
    walkable: opts.walkable ?? true,
    fog: opts.fog ?? 'visible',
    marker: opts.marker ?? 'none',
    hasLantern: opts.hasLantern ?? false,
  };
}

function computeViewportOrigin(
  width: number,
  height: number,
  dungeonW: number,
  dungeonH: number,
  focusX: number,
  focusY: number,
): { readonly tileSize: number; readonly originX: number; readonly originY: number } {
  const rawTileSize = Math.floor(Math.min((width * 0.72) / dungeonW, (height * 0.76) / dungeonH));
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const isResting =
    Math.abs(focusX - Math.round(focusX)) < 1e-4 && Math.abs(focusY - Math.round(focusY)) < 1e-4;
  const rawOriginX = width * 0.5 - (focusX + 0.5) * tileSize;
  const rawOriginY = height * 0.5 - (focusY + 0.5) * tileSize;
  return {
    tileSize,
    originX: isResting ? Math.round(rawOriginX) : rawOriginX,
    originY: isResting ? Math.round(rawOriginY) : rawOriginY,
  };
}

/**
 * Extracts Pass 2c courtyard mote fills (strictly distinguished from Pass 2b wall-sconce
 * housing flame cores, which fill at caller alpha = 1 inside a 1-rect wall-tile clip).
 */
function filterCourtyardMoteFills(
  fills: readonly RecordedFillOp[],
  floor: FloorNumber,
): readonly RecordedFillOp[] {
  const p = FLOOR_THEMES[floor].palette;
  return fills.filter(
    (f) =>
      (f.style === p.lanternCorePrimary || f.style === p.lanternCoreBright) &&
      f.arcs.length === 1 &&
      f.alpha > 0 &&
      f.alpha < 0.5,
  );
}

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

let activeDom: InstalledSpyDom | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

describe('[WORLD-AUD-10.1][P1] 1F live north-wall sconce courtyard lantern-motes projection', () => {
  it('1. verifies live 1F projection has 100% walkable=false wall sconces and drawDungeonViewport renders live wall-sconce motes clipped strictly to visible walkable tiles', () => {
    const seeds = [101, 202, 303] as const;
    const theme1 = FLOOR_THEMES[1];
    activeDom = installSpyDom();

    for (const seed of seeds) {
      const run = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        floorThemeMode: true,
      });
      const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
      expect(vm.dungeon.floor).toBe(1);

      const lanternCells = vm.dungeon.cells.filter((c) => c.hasLantern);
      expect(lanternCells.length, `seed=${seed}: live 1F must contain wall sconces`).toBeGreaterThan(0);
      // Root-cause parity proof: live projection NEVER produces walkable && hasLantern tiles.
      for (const cell of lanternCells) {
        expect(
          cell.walkable,
          `seed=${seed}: live hasLantern at (${cell.x},${cell.y}) must be walkable===false`,
        ).toBe(false);
      }

      const cellMap = new Map<string, DungeonRenderCell>();
      for (const c of vm.dungeon.cells) {
        cellMap.set(`${c.x},${c.y}`, c);
      }

      const visibleSconcesWithSouthFloor = lanternCells.filter((c) => {
        if (c.fog !== 'visible') return false;
        const south = cellMap.get(`${c.x},${c.y + 1}`);
        return south !== undefined && south.walkable && south.fog === 'visible';
      });
      expect(
        visibleSconcesWithSouthFloor.length,
        `seed=${seed}: spawn room must expose visible north-wall sconces above visible walkable floor`,
      ).toBeGreaterThan(0);

      // Strip all walkable landmarks & omit player so Loop 1 & Loop 2 emit 0 emitters:
      // every visible north-wall sconce MUST still receive focal motes strictly inside its south
      // floor tile (prioritized ahead of Loop 4 sparse courtyard plinth anchors), and every
      // rendered mote (sconce + sparse courtyard) MUST stay strictly inside its visible walkable tile.
      const sconceOnlyView: DungeonRenderView = {
        floor: vm.dungeon.floor,
        width: vm.dungeon.width,
        height: vm.dungeon.height,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells: vm.dungeon.cells.map((c) => (c.walkable ? { ...c, marker: 'none' } : c)),
      };

      disposeTileCaches();
      const vpRec = createRecordingCtx();
      drawDungeonViewport(vpRec.ctx, sconceOnlyView, VIEWPORT.width, VIEWPORT.height, 0.72, {
        skipPlayerToken: true,
        cameraX: vm.dungeon.playerX,
        cameraY: vm.dungeon.playerY,
      });
      expect(vpRec.getSaveDepth()).toBe(0);

      const moteFills = filterCourtyardMoteFills(vpRec.fills, 1);
      const haloFills = moteFills.filter((f) => f.style === theme1.palette.lanternCorePrimary);
      const coreFills = moteFills.filter((f) => f.style === theme1.palette.lanternCoreBright);
      expect(
        haloFills.length,
        `seed=${seed}: live 1F drawDungeonViewport must emit warm amber sconce mote halos even without landmarks/player`,
      ).toBeGreaterThanOrEqual(visibleSconcesWithSouthFloor.length * 2);
      expect(coreFills.length).toBe(haloFills.length);

      const { tileSize, originX, originY } = computeViewportOrigin(
        VIEWPORT.width,
        VIEWPORT.height,
        vm.dungeon.width,
        vm.dungeon.height,
        vm.dungeon.playerX,
        vm.dungeon.playerY,
      );
      const maxDrift = tileSize * 0.44;
      const expectedMoteR = Math.max(0.85, (1.45 * tileSize) / TILE_METRICS.size);
      const expectedHaloR = expectedMoteR * 2.2;

      const visibleWalkableKeys = new Set<string>();
      for (const c of vm.dungeon.cells) {
        if (c.walkable && c.fog === 'visible') {
          visibleWalkableKeys.add(`${c.x},${c.y}`);
        }
      }
      const expectedAnchors = visibleSconcesWithSouthFloor.map((s) => ({
        tx: originX + s.x * tileSize,
        ty: originY + (s.y + 1) * tileSize,
        cx: originX + (s.x + 0.5) * tileSize,
        cy: originY + (s.y + 1.5) * tileSize,
      }));

      const sconceHaloHits = new Array<number>(expectedAnchors.length).fill(0);
      const sconceCoreHits = new Array<number>(expectedAnchors.length).fill(0);

      for (const f of moteFills) {
        // Strict clip parity: every tile covered by merged horizontal clip rects MUST be a visible walkable tile (zero walls/explored/hidden).
        expect(f.clipRects.length).toBeGreaterThan(0);
        for (const rect of f.clipRects) {
          const cols = Math.round(rect.w / tileSize);
          expect(cols).toBeGreaterThanOrEqual(1);
          expect(rect.w).toBeCloseTo(cols * tileSize, 4);
          expect(rect.h).toBeCloseTo(tileSize, 4);
          const rawGx0 = (rect.x - originX) / tileSize;
          const rawGy = (rect.y - originY) / tileSize;
          const gx0 = Math.round(rawGx0);
          const gy = Math.round(rawGy);
          expect(rawGx0).toBeCloseTo(gx0, 4);
          expect(rawGy).toBeCloseTo(gy, 4);
          for (let dx = 0; dx < cols; dx += 1) {
            expect(
              visibleWalkableKeys.has(`${gx0 + dx},${gy}`),
              `seed=${seed}: clip rect tile (${gx0 + dx},${gy}) leaked into wall or fog`,
            ).toBe(true);
          }
        }

        const arc = f.arcs[0];
        expect(arc).toBeDefined();
        if (arc !== undefined) {
          const isHalo = f.style === theme1.palette.lanternCorePrimary;
          const expectedR = isHalo ? expectedHaloR : expectedMoteR;
          expect(arc.r).toBeCloseTo(expectedR, 5);
          const sconceIdx = expectedAnchors.findIndex(
            (anc) =>
              Math.abs(arc.x - anc.cx) <= maxDrift + 1e-4 &&
              Math.abs(arc.y - anc.cy) <= maxDrift + 1e-4 &&
              arc.x - arc.r >= anc.tx - 1e-4 &&
              arc.x + arc.r <= anc.tx + tileSize + 1e-4 &&
              arc.y - arc.r >= anc.ty - 1e-4 &&
              arc.y + arc.r <= anc.ty + tileSize + 1e-4,
          );
          if (sconceIdx >= 0) {
            if (isHalo) sconceHaloHits[sconceIdx] = (sconceHaloHits[sconceIdx] ?? 0) + 1;
            else sconceCoreHits[sconceIdx] = (sconceCoreHits[sconceIdx] ?? 0) + 1;
          } else {
            // Non-sconce motes come strictly from Loop 4 sparse even-parity courtyard plinth anchors
            // and must stay strictly inside their own visible walkable tile at restrained ambient alpha.
            const gx = Math.floor((arc.x - originX) / tileSize);
            const gy = Math.floor((arc.y - originY) / tileSize);
            const tx = originX + gx * tileSize;
            const ty = originY + gy * tileSize;
            expect(
              visibleWalkableKeys.has(`${gx},${gy}`),
              `seed=${seed}: sparse courtyard mote at (${gx},${gy}) leaked into wall or fog`,
            ).toBe(true);
            expect(
              (gx + gy) & 1,
              `seed=${seed}: sparse courtyard mote tile (${gx},${gy}) must be even-parity plinth anchor`,
            ).toBe(0);
            expect(arc.x - arc.r).toBeGreaterThanOrEqual(tx - 1e-4);
            expect(arc.x + arc.r).toBeLessThanOrEqual(tx + tileSize + 1e-4);
            expect(arc.y - arc.r).toBeGreaterThanOrEqual(ty - 1e-4);
            expect(arc.y + arc.r).toBeLessThanOrEqual(ty + tileSize + 1e-4);
            expect(f.alpha).toBeLessThanOrEqual((isHalo ? 0.048 : 0.048 * 3.2) + 1e-4);
          }
        }
      }

      // Every live visible north-wall sconce must still emit >= 2 focal halos & >= 2 focal cores
      // strictly inside its projected south floor tile without wall bleed or Loop 4 starvation.
      for (let si = 0; si < expectedAnchors.length; si += 1) {
        expect(
          sconceHaloHits[si] ?? 0,
          `seed=${seed}: visible north-wall sconce #${si} must emit >= 2 focal halos inside its south floor tile`,
        ).toBeGreaterThanOrEqual(2);
        expect(
          sconceCoreHits[si] ?? 0,
          `seed=${seed}: visible north-wall sconce #${si} must emit >= 2 focal cores inside its south floor tile`,
        ).toBeGreaterThanOrEqual(2);
      }
    }

    // Unmodified live 1F vm.dungeon (with real player & entrance): verify sconces away from spawn also emit motes!
    const liveRun = createRun(101, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      floorThemeMode: true,
    });
    const liveVm = projectRunStateToViewModel(liveRun, { content: CONTENT_PACK });
    disposeTileCaches();
    const liveRec = createRecordingCtx();
    drawDungeonViewport(liveRec.ctx, liveVm.dungeon, VIEWPORT.width, VIEWPORT.height, 0.72, {
      skipPlayerToken: true,
    });
    const liveCores = filterCourtyardMoteFills(liveRec.fills, 1).filter(
      (f) => f.style === theme1.palette.lanternCoreBright,
    );
    const { tileSize, originX, originY } = computeViewportOrigin(
      VIEWPORT.width,
      VIEWPORT.height,
      liveVm.dungeon.width,
      liveVm.dungeon.height,
      liveVm.dungeon.playerX,
      liveVm.dungeon.playerY,
    );
    const maxDrift = tileSize * 0.44;
    const visibleSconces = liveVm.dungeon.cells.filter((c) => c.hasLantern && c.fog === 'visible');
    const nonPlayerSconces = visibleSconces.filter(
      (s) => s.x !== liveVm.dungeon.playerX || s.y + 1 !== liveVm.dungeon.playerY,
    );
    expect(nonPlayerSconces.length).toBeGreaterThan(0);
    for (const s of nonPlayerSconces) {
      const tx = originX + s.x * tileSize;
      const ty = originY + (s.y + 1) * tileSize;
      const ancX = originX + (s.x + 0.5) * tileSize;
      const ancY = originY + (s.y + 1.5) * tileSize;
      const hitCount = liveCores.filter((f) => {
        const a = f.arcs[0];
        return (
          a !== undefined &&
          Math.abs(a.x - ancX) <= maxDrift + 1e-4 &&
          Math.abs(a.y - ancY) <= maxDrift + 1e-4 &&
          a.x - a.r >= tx - 1e-4 &&
          a.x + a.r <= tx + tileSize + 1e-4 &&
          a.y - a.r >= ty - 1e-4 &&
          a.y + a.r <= ty + tileSize + 1e-4
        );
      }).length;
      expect(
        hitCount,
        `unmodified live 1F: north-wall sconce (${s.x},${s.y}) must emit >=2 motes strictly inside its south floor tile`,
      ).toBeGreaterThanOrEqual(2);
    }
  });

  it('2. projects wall sconces in strict S > E > W > N cardinal priority and deduplicates against underlying landmarks, overlapping player, and rival sconces', () => {
    const theme1 = FLOOR_THEMES[1];
    const tileSize = 48;
    const maxDrift = tileSize * 0.44;

    // 2a. Priority order S > E > W > N and tile-centered courtyard floor anchors (0.5, 0.5)
    const dirCases: readonly {
      readonly label: string;
      readonly sconce: DungeonRenderCell;
      readonly walkable: readonly DungeonRenderCell[];
      readonly expectedCx: number;
      readonly expectedCy: number;
    }[] = [
      {
        label: 'South preferred over E/W/N',
        sconce: makeCell(4, 4, { walkable: false, hasLantern: true }),
        walkable: [
          makeCell(4, 3), // N
          makeCell(3, 4), // W
          makeCell(5, 4), // E
          makeCell(4, 5), // S
        ],
        expectedCx: (4 + 0.5) * tileSize,
        expectedCy: (5 + 0.5) * tileSize,
      },
      {
        label: 'East fallback when South absent (preferred over W/N)',
        sconce: makeCell(4, 4, { walkable: false, hasLantern: true }),
        walkable: [
          makeCell(4, 3), // N
          makeCell(3, 4), // W
          makeCell(5, 4), // E
        ],
        expectedCx: (5 + 0.5) * tileSize,
        expectedCy: (4 + 0.5) * tileSize,
      },
      {
        label: 'West fallback when S/E absent (preferred over N)',
        sconce: makeCell(4, 4, { walkable: false, hasLantern: true }),
        walkable: [
          makeCell(4, 3), // N
          makeCell(3, 4), // W
        ],
        expectedCx: (3 + 0.5) * tileSize,
        expectedCy: (4 + 0.5) * tileSize,
      },
      {
        label: 'North fallback when S/E/W absent',
        sconce: makeCell(4, 4, { walkable: false, hasLantern: true }),
        walkable: [makeCell(4, 3)], // N only
        expectedCx: (4 + 0.5) * tileSize,
        expectedCy: (3 + 0.5) * tileSize,
      },
    ];

    for (const tc of dirCases) {
      const rec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        rec.ctx,
        tc.walkable,
        0,
        0,
        tileSize,
        theme1,
        0.72,
        undefined,
        undefined,
        640,
        480,
        [tc.sconce],
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.fills.length, `${tc.label}: must emit 4..6 fills`).toBeGreaterThanOrEqual(4);
      expect(rec.fills.length, `${tc.label}: single emitter at most 6 fills`).toBeLessThanOrEqual(6);
      for (const f of rec.fills) {
        const a = f.arcs[0];
        expect(a).toBeDefined();
        if (a !== undefined) {
          expect(Math.abs(a.x - tc.expectedCx), `${tc.label}: x within maxDrift`).toBeLessThanOrEqual(
            maxDrift + 1e-4,
          );
          expect(Math.abs(a.y - tc.expectedCy), `${tc.label}: y within maxDrift`).toBeLessThanOrEqual(
            maxDrift + 1e-4,
          );
        }
      }
    }

    // 2b. Dedup when sconce projects onto a tile that already has a Loop 1 landmark (relic / sanctuary / vault / entrance)
    for (const marker of ['relic', 'sanctuary', 'vault', 'entrance'] as const) {
      const walkable: readonly DungeonRenderCell[] = [makeCell(3, 2, { marker })];
      const sconce: readonly DungeonRenderCell[] = [
        makeCell(3, 1, { walkable: false, hasLantern: true }),
      ];

      const landmarkOnlyRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        landmarkOnlyRec.ctx,
        walkable,
        0,
        0,
        tileSize,
        theme1,
        0.72,
        undefined,
        undefined,
        640,
        480,
      );

      const combinedRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        combinedRec.ctx,
        walkable,
        0,
        0,
        tileSize,
        theme1,
        0.72,
        undefined,
        undefined,
        640,
        480,
        sconce,
      );

      expect(
        combinedRec.fills,
        `sconce above ${marker} landmark must deduplicate to exact single emitter (0 double draw)`,
      ).toEqual(landmarkOnlyRec.fills);
    }

    // 2c. Dedup when player stands on the sconce's projected south tile (Loop 2 dedup hits (targetGx, targetGy))
    const floorBelowSconce: readonly DungeonRenderCell[] = [makeCell(3, 2, { marker: 'none' })];
    const northSconce: readonly DungeonRenderCell[] = [
      makeCell(3, 1, { walkable: false, hasLantern: true }),
    ];

    const sconceNoPlayerRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      sconceNoPlayerRec.ctx,
      floorBelowSconce,
      0,
      0,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      640,
      480,
      northSconce,
    );
    expect(sconceNoPlayerRec.fills.length).toBeGreaterThanOrEqual(4);
    expect(sconceNoPlayerRec.fills.length).toBeLessThanOrEqual(6);

    const sconceWithPlayerOnTargetRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      sconceWithPlayerOnTargetRec.ctx,
      floorBelowSconce,
      0,
      0,
      tileSize,
      theme1,
      0.72,
      3,
      2,
      640,
      480,
      northSconce,
    );
    expect(
      sconceWithPlayerOnTargetRec.fills,
      'overlapping player on projected sconce target tile must NOT double emit',
    ).toEqual(sconceNoPlayerRec.fills);

    // 2d. Dedup when two distinct wall sconces project onto the SAME walkable tile (north -> S, west -> E)
    const twoSconcesOneTileRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      twoSconcesOneTileRec.ctx,
      floorBelowSconce,
      0,
      0,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      640,
      480,
      [
        makeCell(3, 1, { walkable: false, hasLantern: true }), // projects S -> (3, 2)
        makeCell(2, 2, { walkable: false, hasLantern: true }), // projects E -> (3, 2)
      ],
    );
    expect(twoSconcesOneTileRec.fills).toEqual(sconceNoPlayerRec.fills);
  });

  it('3. skips isolated wall sconces without adjacent visible walkable floor without wasting any of the 8 emitter cap slots', () => {
    const theme1 = FLOOR_THEMES[1];
    const tileSize = 48;

    // 3a. Isolated wall sconce surrounded only by walls / explored / hidden tiles emits 0 ops and skips ctx.save()
    const nonVisibleNeighbors: readonly DungeonRenderCell[] = [
      makeCell(5, 6, { walkable: true, fog: 'explored' }),
      makeCell(6, 5, { walkable: true, fog: 'hidden' }),
      makeCell(4, 5, { walkable: false, fog: 'visible' }),
      makeCell(5, 4, { walkable: true, fog: 'explored' }),
      makeCell(8, 7, { walkable: true, fog: 'visible' }), // distant odd-parity visible walkable, not adjacent & non-plinth anchor
    ];
    const isolatedOnlyRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      isolatedOnlyRec.ctx,
      nonVisibleNeighbors,
      0,
      0,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      640,
      480,
      [
        makeCell(5, 5, { walkable: false, fog: 'visible', hasLantern: true }),
        makeCell(9, 8, { walkable: false, fog: 'explored', hasLantern: true }), // explored sconce skipped
        makeCell(8, 9, { walkable: false, fog: 'hidden', hasLantern: true }), // hidden sconce skipped
        makeCell(10, 9, { walkable: false, fog: 'visible', hasLantern: false }), // non-lantern wall skipped
      ],
    );
    expect(isolatedOnlyRec.fills).toHaveLength(0);
    expect(isolatedOnlyRec.counts.save).toBe(0);
    expect(isolatedOnlyRec.counts.clip).toBe(0);
    expect(isolatedOnlyRec.getSaveDepth()).toBe(0);

    // 3a-bis. Synthetic walkable hasLantern cell passed in activeLanternCells MUST NOT trigger
    //         a spurious Loop 1b south projection onto an adjacent walkable tile.
    const walkableLanternCell = makeCell(4, 4, { walkable: true, fog: 'visible', hasLantern: true });
    const southWalkableTile = makeCell(4, 5, { walkable: true, fog: 'visible' });
    const noActiveRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      noActiveRec.ctx,
      [walkableLanternCell, southWalkableTile],
      0,
      0,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      640,
      480,
    );
    const withWalkableActiveRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      withWalkableActiveRec.ctx,
      [walkableLanternCell, southWalkableTile],
      0,
      0,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      640,
      480,
      [walkableLanternCell],
    );
    expect(withWalkableActiveRec.fills).toEqual(noActiveRec.fills);
    expect(withWalkableActiveRec.fills.length).toBeGreaterThanOrEqual(4);

    // 3b. 10 isolated wall sconces placed AHEAD of 8 valid on-screen sconces MUST NOT consume cap slots:
    //     all 8 valid sconces still emit!
    const validWalkable: DungeonRenderCell[] = [];
    const sconcesWithIsolatedAhead: DungeonRenderCell[] = [];
    for (let i = 0; i < 10; i += 1) {
      // Isolated sconces in row y = 10 (no walkable tiles at y = 9..11)
      sconcesWithIsolatedAhead.push(makeCell(i * 2 + 1, 10, { walkable: false, hasLantern: true }));
    }
    for (let i = 0; i < 8; i += 1) {
      // 8 valid sconces at (i * 2 + 1, 1) with south walkable tiles at (i * 2 + 1, 2)
      const gx = i * 2 + 1;
      sconcesWithIsolatedAhead.push(makeCell(gx, 1, { walkable: false, hasLantern: true }));
      validWalkable.push(makeCell(gx, 2, { walkable: true, fog: 'visible' }));
    }

    const slotRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      slotRec.ctx,
      validWalkable,
      0,
      0,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      1600,
      900,
      sconcesWithIsolatedAhead,
    );
    expect(slotRec.getSaveDepth()).toBe(0);

    const emittedCols = new Set<number>();
    for (const f of slotRec.fills) {
      const a = f.arcs[0];
      if (a !== undefined) {
        emittedCols.add(Math.floor(a.x / tileSize));
      }
    }
    expect(emittedCols).toEqual(new Set([1, 3, 5, 7, 9, 11, 13, 15]));
  });

  it('4. enforces 8-emitter cap, sconce priority over player, pre-cap off-screen culling, and top-edge off-screen sconce projecting onto on-screen south floor', () => {
    const theme1 = FLOOR_THEMES[1];
    const tileSize = 48;

    // 4a. 10 on-screen valid wall sconces + distinct on-screen player -> strictly capped at 8 emitters;
    //     wall sconces take priority over non-overlapping player.
    const capWalkable: DungeonRenderCell[] = [makeCell(1, 5, { marker: 'none' })]; // player tile
    const tenSconces: DungeonRenderCell[] = [];
    for (let i = 0; i < 10; i += 1) {
      const gx = i * 2 + 1;
      tenSconces.push(makeCell(gx, 1, { walkable: false, hasLantern: true }));
      capWalkable.push(makeCell(gx, 2, { marker: 'none' }));
    }
    const capRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      capRec.ctx,
      capWalkable,
      0,
      0,
      tileSize,
      theme1,
      0.72,
      1,
      5,
      1600,
      600,
      tenSconces,
    );
    expect(capRec.getSaveDepth()).toBe(0);
    const capEmitters = new Set<string>();
    for (const f of capRec.fills) {
      const a = f.arcs[0];
      if (a !== undefined) {
        const col = Math.floor(a.x / tileSize);
        const isPlayerRow = Math.abs(a.y - (5 + 0.5) * tileSize) <= tileSize * 0.45;
        capEmitters.add(isPlayerRow ? `player:${col}` : `sconce:${col}`);
      }
    }
    expect(capEmitters.size).toBe(8);
    expect(capEmitters.has('player:1')).toBe(false);

    // 4b. 10 far off-screen valid wall sconces placed AHEAD of 2 on-screen valid wall sconces:
    //     all 10 off-screen sconces MUST be culled BEFORE consuming cap slots so BOTH on-screen sconces draw!
    const vpW = 320;
    const vpH = 240;
    const cullWalkable: DungeonRenderCell[] = [];
    const cullSconces: DungeonRenderCell[] = [];
    const offscreenCoords: readonly (readonly [number, number])[] = [
      [-6, 1],
      [-7, 1],
      [-8, 1],
      [-9, 1],
      [12, 1],
      [14, 1],
      [16, 1],
      [2, 10],
      [4, 10],
      [6, 10],
    ];
    for (const [sx, sy] of offscreenCoords) {
      cullSconces.push(makeCell(sx, sy, { walkable: false, hasLantern: true }));
      cullWalkable.push(makeCell(sx, sy + 1, { marker: 'none' }));
    }
    // 2 on-screen sconces AFTER the 10 off-screen sconces (including one at y = -1 just above top edge
    // whose South floor tile at y = 0 IS on-screen!)
    cullSconces.push(makeCell(2, -1, { walkable: false, hasLantern: true }));
    cullWalkable.push(makeCell(2, 0, { marker: 'none' }));
    cullSconces.push(makeCell(4, 1, { walkable: false, hasLantern: true }));
    cullWalkable.push(makeCell(4, 2, { marker: 'none' }));

    const cullRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      cullRec.ctx,
      cullWalkable,
      0,
      0,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      vpW,
      vpH,
      cullSconces,
    );
    expect(cullRec.getSaveDepth()).toBe(0);
    const emittedCols = new Set<number>();
    for (const f of cullRec.fills) {
      const a = f.arcs[0];
      if (a !== undefined) {
        emittedCols.add(Math.floor(a.x / tileSize));
      }
    }
    expect(emittedCols).toEqual(new Set([2, 4]));
  });

  it('5. isolates Floors 2..5 (0 courtyard mote draws with activeLanternCells), incurs 0 static/vignette rebakes & 0 WITH_ALPHA_CACHE churn, and hardens extreme finite coords & hostile globalAlpha', () => {
    const theme1 = FLOOR_THEMES[1];
    const tileSize = 48;
    const sampleWalkable: readonly DungeonRenderCell[] = [makeCell(3, 2, { marker: 'none' })];
    const sampleSconces: readonly DungeonRenderCell[] = [
      makeCell(3, 1, { walkable: false, hasLantern: true }),
    ];

    // 5a. Floors 2..5: direct helper emits 0 ops even when activeLanternCells is populated
    for (const floor of [2, 3, 4, 5] as const) {
      const directRec = createRecordingCtx();
      drawCourtyardLanternMotesOverlay(
        directRec.ctx,
        sampleWalkable,
        0,
        0,
        tileSize,
        FLOOR_THEMES[floor],
        0.72,
        undefined,
        undefined,
        640,
        480,
        sampleSconces,
      );
      expect(directRec.fills, `Floor ${floor} direct helper must emit 0 fills`).toHaveLength(0);
      expect(directRec.counts.save, `Floor ${floor} direct helper must skip ctx.save`).toBe(0);
      expect(directRec.counts.clip, `Floor ${floor} direct helper must skip ctx.clip`).toBe(0);
    }

    // Build a room view with ONLY real north-wall sconces (walkable: false, hasLantern: true) & no walkable landmarks
    const buildSconceRoomView = (floor: FloorNumber): DungeonRenderView => {
      const width = 9;
      const height = 7;
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
          const isNorthSconce = y === 0 && (x === 2 || x === 6);
          cells.push({
            x,
            y,
            walkable: !isBorder,
            fog: 'visible',
            marker: 'none',
            hasLantern: isNorthSconce,
          });
        }
      }
      return {
        floor,
        width,
        height,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
      };
    };

    // 5b. Full drawDungeonViewport on Floors 2..5 with real north-wall sconces emits 0 walkable-clipped courtyard motes
    activeDom = installSpyDom();
    for (const floor of [2, 3, 4, 5] as const) {
      disposeTileCaches();
      const vpRec = createRecordingCtx();
      drawDungeonViewport(vpRec.ctx, buildSconceRoomView(floor), VIEWPORT.width, VIEWPORT.height, 0.72, {
        skipPlayerToken: true,
        cameraX: 4,
        cameraY: 3,
      });
      expect(vpRec.getSaveDepth()).toBe(0);
      expect(
        filterCourtyardMoteFills(vpRec.fills, floor),
        `Floor ${floor} drawDungeonViewport with wall sconces must emit 0 courtyard motes`,
      ).toHaveLength(0);
    }

    // 5c. Animated 1F drawDungeonViewport with real wall sconces: 0 static rebakes, 0 vignette rebakes, 0 WITH_ALPHA_CACHE churn
    disposeTileCaches();
    const main = createRecordingCtx();
    const view1F = buildSconceRoomView(1);
    drawDungeonViewport(main.ctx, view1F, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
      cameraX: 4,
      cameraY: 3,
    });
    const staticCanvas = activeDom.findStaticCanvas();
    const vignetteCanvas = activeDom.findVignetteCanvas();
    expect(staticCanvas).toBeDefined();
    expect(vignetteCanvas).toBeDefined();

    const timestamps = [0.2, 0.85, 1.55, 2.4, 3.35] as const;
    let baselineRgba: string[] | null = null;
    const coordSnapshots: string[] = [];

    for (const t of timestamps) {
      staticCanvas?.handle.reset();
      vignetteCanvas?.handle.reset();
      main.reset();

      drawDungeonViewport(main.ctx, view1F, VIEWPORT.width, VIEWPORT.height, t, {
        skipPlayerToken: true,
        cameraX: 4,
        cameraY: 3,
      });

      expect(main.getSaveDepth(), `t=${t}: saveDepth === 0`).toBe(0);
      expect(main.ctx.globalAlpha, `t=${t}: globalAlpha === 1`).toBe(1);
      expect(staticCanvas?.handle.counts.fillRect, `t=${t}: 0 static fillRects`).toBe(0);
      expect(staticCanvas?.handle.counts.fill, `t=${t}: 0 static fills`).toBe(0);
      expect(staticCanvas?.handle.counts.stroke, `t=${t}: 0 static strokes`).toBe(0);
      expect(vignetteCanvas?.handle.counts.fillRect, `t=${t}: 0 vignette fillRects`).toBe(0);

      const coreFills = filterCourtyardMoteFills(main.fills, 1).filter(
        (f) => f.style === theme1.palette.lanternCoreBright,
      );
      expect(coreFills.length, `t=${t}: live 1F wall-sconce mote cores emitted`).toBeGreaterThanOrEqual(4);
      coordSnapshots.push(
        coreFills
          .map((f) => `${(f.arcs[0]?.x ?? 0).toFixed(1)},${(f.arcs[0]?.y ?? 0).toFixed(1)}`)
          .join(';'),
      );

      const rgbaTokens = extractUniqueRgba(main.styles);
      if (baselineRgba === null) {
        baselineRgba = rgbaTokens;
      } else {
        expect(rgbaTokens, `t=${t}: 0 WITH_ALPHA_CACHE churn`).toEqual(baselineRgba);
      }
    }
    expect(new Set(coordSnapshots).size).toBeGreaterThanOrEqual(4);

    // 5d. Extreme finite coordinate overflow guards on Loop 1b (both cx ± reach & cy ± reach + unsafe integer sconce coords)
    const overflowCases: readonly {
      readonly label: string;
      readonly walkable: readonly DungeonRenderCell[];
      readonly sconces: readonly DungeonRenderCell[];
      readonly originX: number;
      readonly originY: number;
      readonly size: number;
    }[] = [
      {
        label: 'cx - reach underflows to -Infinity',
        walkable: [makeCell(0, 1, { marker: 'none' })],
        sconces: [makeCell(0, 0, { walkable: false, hasLantern: true })],
        originX: -Number.MAX_VALUE,
        originY: 0,
        size: 1e307,
      },
      {
        label: 'cy - reach underflows to -Infinity',
        walkable: [makeCell(0, 0, { marker: 'none' })],
        sconces: [makeCell(0, -1, { walkable: false, hasLantern: true })],
        originX: 0,
        originY: -Number.MAX_VALUE,
        size: 1e307,
      },
      {
        label: 'huge unsafe sconce coordinate 1e300',
        walkable: [makeCell(1e300, 1e300, { marker: 'none' })],
        sconces: [makeCell(1e300, 1e300, { walkable: false, hasLantern: true })],
        originX: 0,
        originY: 0,
        size: 48,
      },
      {
        label: 'MAX_SAFE_INTEGER sconce coordinate cannot lose neighbor precision',
        walkable: [makeCell(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, { marker: 'none' })],
        sconces: [
          makeCell(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, {
            walkable: false,
            hasLantern: true,
          }),
        ],
        originX: 0,
        originY: 0,
        size: 48,
      },
    ];
    for (const oc of overflowCases) {
      const rec = createRecordingCtx();
      expect(
        () =>
          drawCourtyardLanternMotesOverlay(
            rec.ctx,
            oc.walkable,
            oc.originX,
            oc.originY,
            oc.size,
            theme1,
            0.72,
            undefined,
            undefined,
            undefined,
            undefined,
            oc.sconces,
          ),
        oc.label,
      ).not.toThrow();
      expect(rec.fills, `${oc.label}: 0 fills`).toHaveLength(0);
      expect(rec.counts.save, `${oc.label}: rejected before ctx.save`).toBe(0);
      expect(rec.getSaveDepth()).toBe(0);

      // Repeat with finite viewport bounds to exercise the O(1) rough sconce pre-cull & Infinity fallback
      const vpRec = createRecordingCtx();
      expect(
        () =>
          drawCourtyardLanternMotesOverlay(
            vpRec.ctx,
            oc.walkable,
            oc.originX,
            oc.originY,
            oc.size,
            theme1,
            0.72,
            undefined,
            undefined,
            640,
            480,
            oc.sconces,
          ),
        `${oc.label} (finite viewport)`,
      ).not.toThrow();
      expect(vpRec.fills, `${oc.label} (finite viewport): 0 fills`).toHaveLength(0);
      expect(vpRec.counts.save, `${oc.label} (finite viewport): rejected before ctx.save`).toBe(0);
      expect(vpRec.getSaveDepth()).toBe(0);
    }

    // 5d-bis. Rough sconce pre-cull must remain a strict conservative superset:
    // (1) extreme finite sconce roughSy overflow (+Infinity) must defer to exact targetCell check
    //     (originX = -5e306 & tileSize = 1.01e307 keep sconce roughSy = +Infinity while centering target
    //     within the exact painted mote envelope cullMargin = maxDrift * 0.87 + haloR across [0,640]x[0,480]);
    const extOverflowTarget = makeCell(0, 17, { walkable: true, fog: 'visible' });
    const extOverflowSconce = makeCell(0, 18, { walkable: false, fog: 'visible', hasLantern: true });
    const extNoVpRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      extNoVpRec.ctx,
      [extOverflowTarget],
      -5e306,
      -Number.MAX_VALUE,
      1.01e307,
      theme1,
      0.72,
      undefined,
      undefined,
      undefined,
      undefined,
      [extOverflowSconce],
    );
    const extWithVpRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      extWithVpRec.ctx,
      [extOverflowTarget],
      -5e306,
      -Number.MAX_VALUE,
      1.01e307,
      theme1,
      0.72,
      undefined,
      undefined,
      640,
      480,
      [extOverflowSconce],
    );
    expect(extNoVpRec.fills.length).toBeGreaterThanOrEqual(4);
    expect(extWithVpRec.fills).toEqual(extNoVpRec.fills);

    // (2) fractional sconce/target coords with Math.round distance up to < 2.0 tiles must not be falsely culled
    //     when the projected target intersects the viewport, while a completely off-screen target (ry+tileSize <= 0)
    //     is cleanly culled by viewport clip-rect bounds;
    const fracVisibleTarget = makeCell(2, -0.51, { walkable: true, fog: 'visible' });
    const fracVisibleSconce = makeCell(2, -2.5, { walkable: false, fog: 'visible', hasLantern: true });
    const fracRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      fracRec.ctx,
      [fracVisibleTarget],
      0,
      0,
      48,
      theme1,
      0.72,
      undefined,
      undefined,
      320,
      240,
      [fracVisibleSconce],
    );
    expect(fracRec.fills.length).toBeGreaterThanOrEqual(4);
    expect(fracRec.getSaveDepth()).toBe(0);

    const fracOffscreenTarget = makeCell(2, -1.51, { walkable: true, fog: 'visible' });
    const fracOffscreenSconce = makeCell(2, -3.5, { walkable: false, fog: 'visible', hasLantern: true });
    const fracNoVpRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      fracNoVpRec.ctx,
      [fracOffscreenTarget],
      0,
      0,
      48,
      theme1,
      0.72,
      undefined,
      undefined,
      undefined,
      undefined,
      [fracOffscreenSconce],
    );
    expect(fracNoVpRec.fills.length).toBeGreaterThanOrEqual(4);
    expect(fracNoVpRec.getSaveDepth()).toBe(0);

    const fracOffscreenVpRec = createRecordingCtx();
    drawCourtyardLanternMotesOverlay(
      fracOffscreenVpRec.ctx,
      [fracOffscreenTarget],
      0,
      0,
      48,
      theme1,
      0.72,
      undefined,
      undefined,
      320,
      240,
      [fracOffscreenSconce],
    );
    expect(fracOffscreenVpRec.fills).toHaveLength(0);
    expect(fracOffscreenVpRec.counts.clip).toBe(0);
    expect(fracOffscreenVpRec.counts.save).toBe(0);
    expect(fracOffscreenVpRec.getSaveDepth()).toBe(0);

    // 5e. Hostile globalAlpha modes & non-snapshotting restore + mid-draw fill throw unwind with activeLanternCells
    const nonSnapRec = createRecordingCtx({
      initialAlpha: 0.76,
      nonSnapshottingSaveRestore: true,
    });
    drawCourtyardLanternMotesOverlay(
      nonSnapRec.ctx,
      sampleWalkable,
      0,
      0,
      tileSize,
      theme1,
      0.72,
      undefined,
      undefined,
      640,
      480,
      sampleSconces,
    );
    expect(nonSnapRec.ctx.globalAlpha).toBeCloseTo(0.76, 6);
    expect(nonSnapRec.getSaveDepth()).toBe(0);
    expect(nonSnapRec.fills.length).toBeGreaterThanOrEqual(4);

    const hostileModes: readonly HostileGlobalAlphaMode[] = [
      'readonly-getter',
      'throwing-getter-and-setter',
      'throwing-setter-only',
    ];
    for (const mode of hostileModes) {
      const hRec = createRecordingCtx({
        initialAlpha: 0.8,
        nonSnapshottingSaveRestore: true,
        hostileMode: mode,
      });
      expect(
        () =>
          drawCourtyardLanternMotesOverlay(
            hRec.ctx,
            sampleWalkable,
            0,
            0,
            tileSize,
            theme1,
            0.72,
            undefined,
            undefined,
            640,
            480,
            sampleSconces,
          ),
        `${mode}: direct sconce overlay`,
      ).not.toThrow();
      expect(hRec.counts.save).toBe(hRec.counts.restore);
      expect(hRec.getSaveDepth()).toBe(0);
      expect(hRec.fills.length).toBeGreaterThanOrEqual(4);
    }

    const throwRec = createRecordingCtx({
      initialAlpha: 0.8,
      nonSnapshottingSaveRestore: true,
      hostileMode: 'throwing-setter-only',
      throwOnMutatedFill: true,
    });
    expect(() =>
      drawCourtyardLanternMotesOverlay(
        throwRec.ctx,
        sampleWalkable,
        0,
        0,
        tileSize,
        theme1,
        0.72,
        undefined,
        undefined,
        640,
        480,
        sampleSconces,
      ),
    ).toThrow('simulated sconce mote fill failure');
    expect(throwRec.getAlphaAtThrow()).not.toBeNull();
    expect(throwRec.getSetterThrowsAfterDrawError()).toBeGreaterThan(0);
    expect(throwRec.counts.save).toBe(throwRec.counts.restore);
    expect(throwRec.getSaveDepth()).toBe(0);
  });
});
