import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  getFloorMinimapPalette,
  getFloorTheme,
  resolveBellVertexTier,
  resolveFloorNumber,
  type CorridorAxis,
  type FloorNumber,
} from '../src/render/floorThemes';
import { PALETTE, contrastRatio, hexToRgb, relativeLuminance, withAlpha } from '../src/render/palette';
import {
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  drawPlayerToken,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
  type TileRenderInput,
} from '../src/render/tiles';
import { generateDungeonFloor } from '../src/sim/dungeon/generator';
import { createRngCursor, createRngState } from '../src/sim/rng';

// =============================================================================
// Headless Recording & Spy DOM Canvas Harness
// =============================================================================

interface RecordedOp {
  readonly op: string;
  readonly geometry: string;
  readonly style?: string;
  readonly alpha?: number;
  readonly compositeOp?: string;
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
    clip: number;
    drawImage: number;
  };
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function createRecordingCtx(): RecordingCtxHandle {
  const ops: RecordedOp[] = [];
  const styles: string[] = [];
  const counts = {
    stroke: 0,
    fill: 0,
    fillRect: 0,
    strokeRect: 0,
    clearRect: 0,
    clip: 0,
    drawImage: 0,
  };
  let saveDepth = 0;

  interface StackFrame {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    globalAlpha: number;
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
      alpha: globalAlpha,
      compositeOp: globalCompositeOperation,
      ...(op === 'stroke' || op === 'strokeRect' ? { lineWidth, lineCap, lineJoin } : {}),
    });
  };

  const ctx = {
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
        globalAlpha,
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
        globalAlpha = prev.globalAlpha;
        globalCompositeOperation = prev.globalCompositeOperation;
        tx = prev.tx;
        ty = prev.ty;
      }
      ops.push({ op: 'restore', geometry: 'restore' });
    },
    translate(x: number, y: number): void {
      tx += x;
      ty += y;
      ops.push({ op: 'translate', geometry: `translate(${x.toFixed(1)},${y.toFixed(1)})` });
    },
    scale(sx: number, sy: number): void {
      ops.push({ op: 'scale', geometry: `scale(${sx.toFixed(2)},${sy.toFixed(2)})` });
    },
    rotate(a: number): void {
      ops.push({ op: 'rotate', geometry: `rotate(${a.toFixed(2)})` });
    },
    beginPath(): void {
      ops.push({ op: 'beginPath', geometry: 'beginPath' });
    },
    closePath(): void {
      ops.push({ op: 'closePath', geometry: 'closePath' });
    },
    moveTo(x: number, y: number): void {
      ops.push({ op: 'moveTo', geometry: `moveTo(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)})` });
    },
    lineTo(x: number, y: number): void {
      ops.push({ op: 'lineTo', geometry: `lineTo(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)})` });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      ops.push({
        op: 'qCurve',
        geometry: `qCurve(${(cpx + tx).toFixed(1)},${(cpy + ty).toFixed(1)},${(x + tx).toFixed(1)},${(y + ty).toFixed(1)})`,
      });
    },
    bezierCurveTo(): void {
      ops.push({ op: 'bezier', geometry: 'bezier' });
    },
    arc(x: number, y: number, r: number, s: number, e: number): void {
      ops.push({
        op: 'arc',
        geometry: `arc(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${r.toFixed(1)},${s.toFixed(2)},${e.toFixed(2)})`,
      });
    },
    rect(x: number, y: number, w: number, h: number): void {
      ops.push({
        op: 'rect',
        geometry: `rect(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`,
      });
    },
    clip(): void {
      counts.clip += 1;
      ops.push({ op: 'clip', geometry: 'clip' });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      counts.clearRect += 1;
      ops.push({ op: 'clearRect', geometry: `clearRect(${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})` });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      counts.fillRect += 1;
      recordPaint(
        'fillRect',
        `fillRect(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`,
        fillStyle,
      );
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      counts.strokeRect += 1;
      recordPaint(
        'strokeRect',
        `strokeRect(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`,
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
    drawImage(_img: unknown, dx: number, dy: number, dw?: number, dh?: number): void {
      counts.drawImage += 1;
      const geometry =
        dw !== undefined && dh !== undefined
          ? `drawImage(${dx.toFixed(1)},${dy.toFixed(1)},${dw.toFixed(1)},${dh.toFixed(1)})`
          : `drawImage(${dx.toFixed(1)},${dy.toFixed(1)})`;
      ops.push({ op: 'drawImage', geometry, alpha: globalAlpha, compositeOp: globalCompositeOperation });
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
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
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
      counts.clip = 0;
      counts.drawImage = 0;
    },
  };
}

interface FakeCanvasElement {
  width: number;
  height: number;
  readonly getWidthSetCount: () => number;
  readonly getHeightSetCount: () => number;
  readonly ctxHandle: RecordingCtxHandle;
  getContext(kind: string): CanvasRenderingContext2D | null;
}

interface InstalledSpyDom {
  readonly createdCanvases: FakeCanvasElement[];
  readonly findStaticDungeonCanvas: (vpW?: number, vpH?: number) => FakeCanvasElement | undefined;
  readonly findVignetteCanvas: (vpW?: number, vpH?: number) => FakeCanvasElement | undefined;
  readonly restore: () => void;
}

function installSpyDom(): InstalledSpyDom {
  const prevDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const createdCanvases: FakeCanvasElement[] = [];

  const fakeDocument = {
    createElement(tag: string) {
      if (tag.toLowerCase() === 'canvas') {
        const ctxHandle = createRecordingCtx();
        let widthVal = 0;
        let heightVal = 0;
        let widthSets = 0;
        let heightSets = 0;
        const canvas: FakeCanvasElement = {
          get width() {
            return widthVal;
          },
          set width(v: number) {
            widthVal = v;
            widthSets += 1;
          },
          get height() {
            return heightVal;
          },
          set height(v: number) {
            heightVal = v;
            heightSets += 1;
          },
          getWidthSetCount: () => widthSets,
          getHeightSetCount: () => heightSets,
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
    createdCanvases,
    findStaticDungeonCanvas: (vpW = VIEWPORT.width, vpH = VIEWPORT.height) =>
      createdCanvases.find((c) => c.width > vpW && c.height > vpH),
    findVignetteCanvas: (vpW = VIEWPORT.width, vpH = VIEWPORT.height) =>
      createdCanvases.find((c) => c.width === vpW && c.height === vpH),
    restore: () => {
      if (prevDocDesc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDocDesc);
      }
    },
  };
}

function buildDungeonView(
  floor: number | undefined,
  opts?: { readonly flipHiddenCell?: boolean },
): DungeonRenderView {
  const width = 10;
  const height = 8;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isWall = x === 0 || y === 0 || x === width - 1 || y === height - 1 || (x === 4 && y === 3);
      let fog: FogState = x === 0 ? 'hidden' : y === height - 1 ? 'explored' : 'visible';
      if (opts?.flipHiddenCell === true && x === 1 && y === 1) {
        fog = 'hidden';
      }
      cells.push({
        x,
        y,
        walkable: !isWall,
        fog,
        marker: x === 2 && y === 2 ? 'relic' : x === 7 && y === 5 ? 'exit' : 'none',
        hasLantern: (x === 4 && y === 3) || (x === 2 && y === 1),
      });
    }
  }
  return {
    ...(floor !== undefined ? { floor } : {}),
    width,
    height,
    playerX: 5,
    playerY: 4,
    cells,
  };
}

function decodeCodes(codes: readonly number[]): string {
  return String.fromCharCode(...codes);
}

let activeDom: InstalledSpyDom | null = null;

afterEach(() => {
  disposeTileCaches();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// Machado 2009 Severity 1.0 Linear-RGB CVD Simulation Helpers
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

function simulatedLuminanceRgb(r: number, g: number, b: number, m: Matrix3x3): number {
  const lr = channelToLinear(r);
  const lg = channelToLinear(g);
  const lb = channelToLinear(b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function simulatedLuminance(hex: string, m: Matrix3x3): number {
  const { r, g, b } = hexToRgb(hex);
  return simulatedLuminanceRgb(r, g, b, m);
}

function rgbLuminance(r: number, g: number, b: number): number {
  return 0.2126 * channelToLinear(r) + 0.7152 * channelToLinear(g) + 0.0722 * channelToLinear(b);
}

function blendHex(fgHex: string, bgHex: string, alpha: number): { readonly r: number; readonly g: number; readonly b: number } {
  const fg = hexToRgb(fgHex);
  const bg = hexToRgb(bgHex);
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function addLightHex(bgHex: string, lightHex: string, alpha: number): { readonly r: number; readonly g: number; readonly b: number } {
  const bg = hexToRgb(bgHex);
  const light = hexToRgb(lightHex);
  return {
    r: Math.min(255, bg.r + light.r * alpha),
    g: Math.min(255, bg.g + light.g * alpha),
    b: Math.min(255, bg.b + light.b * alpha),
  };
}

function lumContrastRatio(la: number, lb: number): number {
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function cvdContrastRatio(hexA: string, hexB: string, m: Matrix3x3): number {
  const la = simulatedLuminance(hexA, m);
  const lb = simulatedLuminance(hexB, m);
  return lumContrastRatio(la, lb);
}

function rgbDist(hexA: string, hexB: string): number {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

// =============================================================================
// 1. WCAG 2.1 AA Contrast, 2.5D Elevation & Colorblind Safety Guards Across All 5 Floors
// =============================================================================

describe('Five-floor themes: WCAG 2.1 AA contrast & palette invariants', () => {
  const allFloors: readonly FloorNumber[] = [1, 2, 3, 4, 5];

  const requiredForegrounds = [
    ['textPrimary', PALETTE.textPrimary],
    ['textSecondary', PALETTE.textSecondary],
    ['textMuted', PALETTE.textMuted],
    ['amberPrimary', PALETTE.amberPrimary],
    ['amberBright', PALETTE.amberBright],
    ['allyTeal', PALETTE.allyTeal],
    ['foeOchre', PALETTE.foeOchre],
    ['dangerCoral', PALETTE.dangerCoral],
    ['jadeBright', PALETTE.jadeBright],
  ] as const;

  const wallCapAaForegrounds = [
    ['textPrimary', PALETTE.textPrimary],
    ['textSecondary', PALETTE.textSecondary],
    ['amberPrimary', PALETTE.amberPrimary],
    ['amberBright', PALETTE.amberBright],
    ['allyTeal', PALETTE.allyTeal],
    ['dangerCoral', PALETTE.dangerCoral],
    ['jadeBright', PALETTE.jadeBright],
  ] as const;

  it('meets WCAG 2.1 AA (>= 4.5:1 text / >= 3.0:1 structural) on all dark grounds and unified 2.5D coping standards on wallCap across all 5 floors', () => {
    for (const floor of allFloors) {
      const theme = FLOOR_THEMES[floor];
      const p = theme.palette;

      // Every floor's walkable/void/wallFace dark surfaces must stay strictly dark (L <= 0.022),
      // clear >= 4.5:1 against all 9 foreground tokens, and >= 3.0:1 against borderStrong & wallTrimStrong.
      const darkGrounds = [
        ['abyssBg', p.abyssBg],
        ['floorBase', p.floorBase],
        ['floorWash', p.floorWash],
        ['wallFace', p.wallFace],
      ] as const;

      for (const [surfaceName, bgHex] of darkGrounds) {
        expect(relativeLuminance(bgHex), `${floor}F ${surfaceName} luminance`).toBeLessThanOrEqual(0.022);
        for (const [fgName, fgHex] of requiredForegrounds) {
          const ratio = contrastRatio(fgHex, bgHex);
          expect(
            ratio,
            `${floor}F ${surfaceName} (${bgHex}) vs ${fgName} (${fgHex}) = ${ratio.toFixed(2)}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
        expect(
          contrastRatio(PALETTE.borderStrong, bgHex),
          `${floor}F ${surfaceName} vs borderStrong`,
        ).toBeGreaterThanOrEqual(3.0);
        expect(
          contrastRatio(p.wallTrimStrong, bgHex),
          `${floor}F ${surfaceName} vs wallTrimStrong (${p.wallTrimStrong})`,
        ).toBeGreaterThanOrEqual(3.0);
      }

      // All 5 floors align non-walkable wallCap to Floor 1's 2.5D coping band (strictly L ∈ [0.039, 0.044]),
      // guaranteeing 2.5D elevation parity while clearing >= 4.5:1 for all 7 core text/high-priority tokens.
      const wallCapLum = relativeLuminance(p.wallCap);
      if (floor === 1) {
        expect(p.wallCap).toBe(PALETTE.inkWash);
      } else {
        expect(wallCapLum, `${floor}F wallCap luminance min`).toBeGreaterThanOrEqual(0.039);
        expect(wallCapLum, `${floor}F wallCap luminance max`).toBeLessThanOrEqual(0.044);
      }
      for (const [fgName, fgHex] of wallCapAaForegrounds) {
        const ratio = contrastRatio(fgHex, p.wallCap);
        expect(
          ratio,
          `${floor}F wallCap (${p.wallCap}) vs ${fgName} (${fgHex}) = ${ratio.toFixed(2)}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrastRatio(PALETTE.textMuted, p.wallCap), `${floor}F wallCap vs textMuted`).toBeGreaterThanOrEqual(4.0);
      expect(contrastRatio(PALETTE.foeOchre, p.wallCap), `${floor}F wallCap vs foeOchre`).toBeGreaterThanOrEqual(4.0);

      // Corridor-wall boundary rim must always exceed WCAG 1.4.11 (>= 4.0:1 on wallCap, >= 6.0:1 on floorBase).
      expect(contrastRatio(p.wallRimColor, p.wallCap), `${floor}F wallRim vs wallCap`).toBeGreaterThanOrEqual(4.0);
      expect(contrastRatio(p.wallRimColor, p.floorBase), `${floor}F wallRim vs floorBase`).toBeGreaterThanOrEqual(6.0);
    }
  });

  it('enforces 2.5D wall elevation, explored-fog separation, and Pass-3 lantern anti-inversion across all 5 floors', () => {
    for (const floor of allFloors) {
      const p = FLOOR_THEMES[floor].palette;
      const lFloorWash = relativeLuminance(p.floorWash);
      const lWallFace = relativeLuminance(p.wallFace);

      // Static 2.5D elevation steps
      expect(
        contrastRatio(p.wallCap, p.floorBase),
        `${floor}F CR(wallCap, floorBase)`,
      ).toBeGreaterThanOrEqual(1.5);
      expect(
        contrastRatio(p.wallCap, p.wallFace),
        `${floor}F CR(wallCap, wallFace)`,
      ).toBeGreaterThanOrEqual(1.38);
      expect(lWallFace, `${floor}F L(wallFace) >= L(floorWash)`).toBeGreaterThanOrEqual(lFloorWash);

      // Explored fog (50% abyssBg overlay) must never collapse wallCap into floorBase
      const expCap = blendHex(p.abyssBg, p.wallCap, 0.5);
      const expFloor = blendHex(p.abyssBg, p.floorBase, 0.5);
      const expCr = lumContrastRatio(
        rgbLuminance(expCap.r, expCap.g, expCap.b),
        rgbLuminance(expFloor.r, expFloor.g, expFloor.b),
      );
      expect(expCr, `${floor}F explored CR(wallCap, floorBase)`).toBeGreaterThanOrEqual(floor === 1 ? 1.18 : 1.2);

      // Pass-3 lantern additive lighting (1-tile floor +0.165*amberPrimary, peak breath +0.190*amberPrimary,
      // and 0.68x falloff vs 0.34x wall graze) must NEVER invert 2.5D hierarchy (litWallCap > litFloorWash).
      for (const alpha of [0.19, 0.165, 0.165 * 0.68] as const) {
        const litFloor = addLightHex(p.floorWash, PALETTE.amberPrimary, alpha);
        const litCap = addLightHex(p.wallCap, PALETTE.amberPrimary, alpha * 0.34);
        const lLitFloor = rgbLuminance(litFloor.r, litFloor.g, litFloor.b);
        const lLitCap = rgbLuminance(litCap.r, litCap.g, litCap.b);
        expect(
          lLitCap,
          `${floor}F Pass-3 litWallCap (${lLitCap.toFixed(4)}) must exceed litFloorWash (${lLitFloor.toFixed(4)}) at alpha=${alpha.toFixed(3)}`,
        ).toBeGreaterThan(lLitFloor);
      }
    }
  });

  it('locks Floor 1 tokens 100% to PALETTE, bans pure #000000/#FFFFFF, and aligns all 5 titles with FLOOR_TITLES', () => {
    const f1 = FLOOR_THEMES[1].palette;
    expect(f1.abyssBg).toBe(PALETTE.bgAbyss);
    expect(f1.floorBase).toBe(PALETTE.bgIndigo);
    expect(f1.floorWash).toBe(PALETTE.bgPanel);
    expect(f1.wallFace).toBe(PALETTE.bgPanel);
    expect(f1.wallCap).toBe(PALETTE.inkWash);
    expect(f1.wallShadowInk).toBe(PALETTE.inkDeep);
    expect(f1.wallTrimSubtle).toBe(PALETTE.borderSubtle);
    expect(f1.wallTrimStrong).toBe(PALETTE.borderStrong);
    expect(f1.wallRimColor).toBe(PALETTE.textMuted);
    expect(f1.accentDark).toBe(PALETTE.jadeDark);
    expect(f1.accentMid).toBe(PALETTE.jadeMid);

    expect(FLOOR_THEMES[1].title).toBe('残灯外庭');
    expect(FLOOR_THEMES[2].title).toBe('残碑回廊');
    expect(FLOOR_THEMES[3].title).toBe('镇碑古庭');
    expect(FLOOR_THEMES[4].title).toBe('蚀渊暗渠');
    expect(FLOOR_THEMES[5].title).toBe('幽鸣钟廊');

    for (const floor of allFloors) {
      const vals = Object.values(FLOOR_THEMES[floor].palette);
      for (const hex of vals) {
        expect(hex).toMatch(/^#[0-9A-F]{6}$/);
        expect(hex).not.toBe('#000000');
        expect(hex).not.toBe('#FFFFFF');
      }
    }
  });

  it('meets Machado 2009 Protanopia (P) / Deuteranopia (D) / Tritanopia (T) contrast thresholds across all dark grounds and wallCap boundaries', () => {
    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;

    const highContrastWallCapForegrounds = [
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['jadeBright', PALETTE.jadeBright],
    ] as const;

    for (const floor of allFloors) {
      const p = FLOOR_THEMES[floor].palette;
      const darkGrounds = [
        ['abyssBg', p.abyssBg],
        ['floorBase', p.floorBase],
        ['floorWash', p.floorWash],
        ['wallFace', p.wallFace],
      ] as const;

      for (const [modeName, matrix] of cvdModes) {
        for (const [surfaceName, bgHex] of darkGrounds) {
          for (const [fgName, fgHex] of requiredForegrounds) {
            const ratio = cvdContrastRatio(fgHex, bgHex, matrix);
            expect(
              ratio,
              `${floor}F ${surfaceName} (${bgHex}) vs ${fgName} [${modeName}] = ${ratio.toFixed(2)}`,
            ).toBeGreaterThanOrEqual(4.5);
          }
          expect(
            cvdContrastRatio(PALETTE.borderStrong, bgHex, matrix),
            `${floor}F ${surfaceName} vs borderStrong [${modeName}]`,
          ).toBeGreaterThanOrEqual(3.0);
          expect(
            cvdContrastRatio(p.wallTrimStrong, bgHex, matrix),
            `${floor}F ${surfaceName} vs wallTrimStrong [${modeName}]`,
          ).toBeGreaterThanOrEqual(3.0);
          expect(
            cvdContrastRatio(p.wallRimColor, bgHex, matrix),
            `${floor}F ${surfaceName} vs wallRimColor [${modeName}]`,
          ).toBeGreaterThanOrEqual(4.5);
        }

        // Non-walkable coping caps (1F-5F) clear >= 5.0:1 for primary text/bright anchors, >= 3.0:1 for
        // graphical markers, and >= 4.0:1 for corridor boundary rims across all 3 CVD modes.
        for (const [fgName, fgHex] of highContrastWallCapForegrounds) {
          expect(
            cvdContrastRatio(fgHex, p.wallCap, matrix),
            `${floor}F wallCap (${p.wallCap}) vs ${fgName} [${modeName}]`,
          ).toBeGreaterThanOrEqual(5.0);
        }
        for (const [fgName, fgHex] of [
          ['textMuted', PALETTE.textMuted],
          ['amberPrimary', PALETTE.amberPrimary],
          ['foeOchre', PALETTE.foeOchre],
          ['dangerCoral', PALETTE.dangerCoral],
        ] as const) {
          expect(
            cvdContrastRatio(fgHex, p.wallCap, matrix),
            `${floor}F wallCap (${p.wallCap}) vs ${fgName} [${modeName}]`,
          ).toBeGreaterThanOrEqual(3.0);
        }
        expect(
          cvdContrastRatio(p.wallRimColor, p.wallCap, matrix),
          `${floor}F wallCap (${p.wallCap}) vs wallRimColor [${modeName}]`,
        ).toBeGreaterThanOrEqual(4.0);

        // Explored-fog boundary rim (0.88 on 1F, 0.56 on 2F-5F over 50% abyssBg-darkened wallCap)
        // remains >= 3.0:1 in both normal vision and all 3 CVD modes.
        const rimAlpha = floor === 1 ? 0.88 : 0.56;
        const expCap = blendHex(p.abyssBg, p.wallCap, 0.5);
        const rimRgb = hexToRgb(p.wallRimColor);
        const rimOverExpCap = {
          r: rimRgb.r * rimAlpha + expCap.r * (1 - rimAlpha),
          g: rimRgb.g * rimAlpha + expCap.g * (1 - rimAlpha),
          b: rimRgb.b * rimAlpha + expCap.b * (1 - rimAlpha),
        };
        expect(
          lumContrastRatio(
            rgbLuminance(rimOverExpCap.r, rimOverExpCap.g, rimOverExpCap.b),
            rgbLuminance(expCap.r, expCap.g, expCap.b),
          ),
          `${floor}F explored rim (${rimAlpha}) vs explored wallCap [Normal]`,
        ).toBeGreaterThanOrEqual(3.0);
        expect(
          lumContrastRatio(
            simulatedLuminanceRgb(rimOverExpCap.r, rimOverExpCap.g, rimOverExpCap.b, matrix),
            simulatedLuminanceRgb(expCap.r, expCap.g, expCap.b, matrix),
          ),
          `${floor}F explored rim (${rimAlpha}) vs explored wallCap [${modeName}]`,
        ).toBeGreaterThanOrEqual(3.0);
      }
    }
  });

  it('exports zero-allocation FloorMinimapPalette via getFloorMinimapPalette(1..5) with monotonic contrast hierarchy and Floor 1 PALETTE parity', () => {
    const f1Mini = getFloorMinimapPalette(1);
    expect(Object.isFrozen(f1Mini)).toBe(true);
    expect(getFloorMinimapPalette(undefined)).toBe(f1Mini);
    expect(getFloorMinimapPalette(0)).toBe(f1Mini);
    expect(getFloorMinimapPalette(-5)).toBe(f1Mini);
    expect(getFloorMinimapPalette(Number.NaN)).toBe(f1Mini);
    expect(getFloorMinimapPalette(99)).toBe(getFloorMinimapPalette(5));

    // Floor 1 minimap palette must map 1:1 to locked PALETTE minimap tokens.
    expect(f1Mini).toEqual({
      bg: PALETTE.bgAbyss,
      wallVisible: PALETTE.inkWash,
      wallExplored: PALETTE.inkMid,
      floorVisible: PALETTE.bgPanel,
      floorExplored: PALETTE.bgIndigo,
      wallRim: PALETTE.textMuted,
      wallRimExplored: withAlpha(PALETTE.textMuted, 0.88),
      floorLantern: withAlpha(PALETTE.amberPrimary, 0.24),
    });

    const uniqueSigs = new Set<string>();
    for (const floor of allFloors) {
      const m = getFloorMinimapPalette(floor);
      const p = FLOOR_THEMES[floor].palette;
      expect(getFloorMinimapPalette(floor)).toBe(m);
      expect(Object.isFrozen(m)).toBe(true);

      expect(m.wallRimExplored).toBe(withAlpha(p.wallRimColor, floor === 1 ? 0.88 : 0.72));
      expect(m.floorLantern).toBe(withAlpha(p.lanternCorePrimary, 0.24));

      // Minimap explored perimeter rim must clear WCAG 1.4.11 (>= 3.0:1) in Normal + Machado P/D/T CVD
      // both when composited over wallExplored AND when stroked on floorExplored bordering wallExplored.
      const miniRimAlpha = floor === 1 ? 0.88 : 0.72;
      const miniRimOnWall = blendHex(p.wallRimColor, m.wallExplored, miniRimAlpha);
      const miniRimOnFloor = blendHex(p.wallRimColor, m.floorExplored, miniRimAlpha);
      const miniWallExpRgb = hexToRgb(m.wallExplored);
      expect(
        lumContrastRatio(
          rgbLuminance(miniRimOnWall.r, miniRimOnWall.g, miniRimOnWall.b),
          relativeLuminance(m.wallExplored),
        ),
        `${floor}F minimap wallRimExplored over wallExplored [Normal]`,
      ).toBeGreaterThanOrEqual(3.0);
      expect(
        lumContrastRatio(
          rgbLuminance(miniRimOnFloor.r, miniRimOnFloor.g, miniRimOnFloor.b),
          relativeLuminance(m.wallExplored),
        ),
        `${floor}F minimap wallRimExplored over floorExplored vs wallExplored [Normal]`,
      ).toBeGreaterThanOrEqual(3.0);
      for (const [modeName, matrix] of [
        ['Protanopia', MACHADO_PROTAN],
        ['Deuteranopia', MACHADO_DEUTAN],
        ['Tritanopia', MACHADO_TRITAN],
      ] as const) {
        expect(
          lumContrastRatio(
            simulatedLuminanceRgb(miniRimOnWall.r, miniRimOnWall.g, miniRimOnWall.b, matrix),
            simulatedLuminanceRgb(miniWallExpRgb.r, miniWallExpRgb.g, miniWallExpRgb.b, matrix),
          ),
          `${floor}F minimap wallRimExplored over wallExplored [${modeName}]`,
        ).toBeGreaterThanOrEqual(3.0);
        expect(
          lumContrastRatio(
            simulatedLuminanceRgb(miniRimOnFloor.r, miniRimOnFloor.g, miniRimOnFloor.b, matrix),
            simulatedLuminanceRgb(miniWallExpRgb.r, miniWallExpRgb.g, miniWallExpRgb.b, matrix),
          ),
          `${floor}F minimap wallRimExplored over floorExplored vs wallExplored [${modeName}]`,
        ).toBeGreaterThanOrEqual(3.0);
      }

      expect(relativeLuminance(m.bg), `${floor}F bg < floorExplored`).toBeLessThan(relativeLuminance(m.floorExplored));
      expect(relativeLuminance(m.floorExplored), `${floor}F floorExplored < floorVisible`).toBeLessThan(
        relativeLuminance(m.floorVisible),
      );
      expect(relativeLuminance(m.floorVisible), `${floor}F floorVisible < wallExplored`).toBeLessThan(
        relativeLuminance(m.wallExplored),
      );
      expect(relativeLuminance(m.wallExplored), `${floor}F wallExplored < wallVisible`).toBeLessThan(
        relativeLuminance(m.wallVisible),
      );
      expect(
        contrastRatio(m.wallVisible, m.floorVisible),
        `${floor}F minimap wallVisible vs floorVisible (>= 1.30)`,
      ).toBeGreaterThanOrEqual(1.3);
      expect(
        contrastRatio(m.wallExplored, m.floorVisible),
        `${floor}F minimap wallExplored must separate cleanly from floorVisible (>= 1.12)`,
      ).toBeGreaterThanOrEqual(1.12);
      expect(
        contrastRatio(m.wallExplored, m.floorExplored),
        `${floor}F minimap wallExplored vs floorExplored (>= 1.23)`,
      ).toBeGreaterThanOrEqual(1.23);
      expect(
        contrastRatio(m.wallVisible, m.wallExplored),
        `${floor}F minimap wallVisible vs wallExplored (>= 1.20)`,
      ).toBeGreaterThanOrEqual(1.2);
      expect(contrastRatio(m.wallRim, m.wallVisible), `${floor}F minimap wallRim vs wallVisible`).toBeGreaterThanOrEqual(
        4.0,
      );
      expect(contrastRatio(m.wallRim, m.floorVisible), `${floor}F minimap wallRim vs floorVisible`).toBeGreaterThanOrEqual(
        5.5,
      );

      uniqueSigs.add(JSON.stringify(m));
    }
    expect(uniqueSigs.size).toBe(5);
  });

  it('enforces minimum inter-floor Euclidean RGB chromatic separation across all 10 floor pairs (1..5) and 5-floor nocturnal color-wheel identity', () => {
    const violations: string[] = [];
    for (let i = 0; i < allFloors.length; i += 1) {
      for (let j = i + 1; j < allFloors.length; j += 1) {
        const fi = allFloors[i]!;
        const fj = allFloors[j]!;
        const pi = FLOOR_THEMES[fi].palette;
        const pj = FLOOR_THEMES[fj].palette;

        const capDist = rgbDist(pi.wallCap, pj.wallCap);
        const floorDist = rgbDist(pi.floorBase, pj.floorBase);
        const rimDist = rgbDist(pi.wallRimColor, pj.wallRimColor);
        const faceDist = rgbDist(pi.wallFace, pj.wallFace);

        if (capDist < 22) {
          violations.push(`${fi}F vs ${fj}F wallCap dist=${capDist.toFixed(2)} (< 22)`);
        }
        if (floorDist < 12) {
          violations.push(`${fi}F vs ${fj}F floorBase dist=${floorDist.toFixed(2)} (< 12)`);
        }
        if (rimDist < 20) {
          violations.push(`${fi}F vs ${fj}F wallRimColor dist=${rimDist.toFixed(2)} (< 20)`);
        }
        if (faceDist < 14) {
          violations.push(`${fi}F vs ${fj}F wallFace dist=${faceDist.toFixed(2)} (< 14)`);
        }
      }
    }
    expect(violations, violations.join('\n')).toEqual([]);

    // 5-floor nocturnal color wheel anchors:
    // 2F weathered cold limestone is desaturated cool neutral-mineral (distinct from 1F indigo & 4F emerald)
    const p2 = FLOOR_THEMES[2].palette;
    for (const [name, hex] of [
      ['floorBase', p2.floorBase],
      ['wallFace', p2.wallFace],
      ['wallCap', p2.wallCap],
    ] as const) {
      const c = hexToRgb(hex);
      expect(Math.abs(c.b - c.r), `2F ${name} (${hex}) must remain desaturated cold ash-limestone`).toBeLessThanOrEqual(
        16,
      );
      expect(Math.abs(c.g - c.r), `2F ${name} (${hex}) must not skew green/cyan`).toBeLessThanOrEqual(10);
    }

    // 3F warm charred basalt-umber / antique temple stone has strict warm ordering R > G > B
    const p3 = FLOOR_THEMES[3].palette;
    for (const [name, hex] of [
      ['abyssBg', p3.abyssBg],
      ['floorBase', p3.floorBase],
      ['floorWash', p3.floorWash],
      ['wallFace', p3.wallFace],
      ['wallCap', p3.wallCap],
      ['wallRimColor', p3.wallRimColor],
    ] as const) {
      const c = hexToRgb(hex);
      expect(c.r, `3F ${name} (${hex}) R > G`).toBeGreaterThan(c.g);
      expect(c.g, `3F ${name} (${hex}) G > B`).toBeGreaterThan(c.b);
    }
  });
});

// =============================================================================
// 2. Floor 1 Backward Compatibility
// =============================================================================

describe('Floor 1 backward compatibility (floor: undefined === floor: 1)', () => {
  it('emits 100% identical draw ops and styles for drawDungeonTile across all tile states', () => {
    const fogs: readonly FogState[] = ['hidden', 'explored', 'visible'];
    const markers: readonly RoomMarker[] = ['none', 'entrance', 'relic', 'sanctuary', 'exit', 'boss'];

    for (const fog of fogs) {
      for (const walkable of [true, false]) {
        for (const hasLantern of [false, true]) {
          for (const marker of markers) {
            const tileUndef: TileRenderInput = {
              gridX: 3,
              gridY: 5,
              walkable,
              fog,
              marker,
              hasLantern,
            };
            const tileF1: TileRenderInput = { ...tileUndef, floor: 1 };

            const recUndef = createRecordingCtx();
            const recF1 = createRecordingCtx();
            drawDungeonTile(recUndef.ctx, tileUndef, 0, 0, 48, 0.75);
            drawDungeonTile(recF1.ctx, tileF1, 0, 0, 48, 0.75);

            expect(recUndef.getSaveDepth()).toBe(0);
            expect(recF1.getSaveDepth()).toBe(0);
            expect(recF1.ops).toEqual(recUndef.ops);
          }
        }
      }
    }
  });

  it('emits 100% identical draw ops for drawDungeonViewport with floor: undefined vs floor: 1', () => {
    const viewUndef = buildDungeonView(undefined);
    const viewF1 = buildDungeonView(1);

    const recUndef = createRecordingCtx();
    const recF1 = createRecordingCtx();
    drawDungeonViewport(recUndef.ctx, viewUndef, VIEWPORT.width, VIEWPORT.height, 0.6);
    drawDungeonViewport(recF1.ctx, viewF1, VIEWPORT.width, VIEWPORT.height, 0.6);

    expect(recUndef.getSaveDepth()).toBe(0);
    expect(recF1.getSaveDepth()).toBe(0);
    expect(recF1.ops).toEqual(recUndef.ops);
  });
});

// =============================================================================
// 3. Unmistakable Visual Differentiation (Color AND Grayscale Geometry)
// =============================================================================

describe('Floor 1 vs Floor 2 and all 5-floor procedural differentiation', () => {
  it('differentiates Floor 1 vs Floor 2 in BOTH color styles AND pure geometry ops for floors, walls, and full viewports', () => {
    const renderTilePatch = (floor: FloorNumber, walkable: boolean) => {
      const rec = createRecordingCtx();
      for (let gy = 0; gy < 4; gy += 1) {
        for (let gx = 0; gx < 4; gx += 1) {
          drawDungeonTile(
            rec.ctx,
            {
              floor,
              gridX: gx,
              gridY: gy,
              walkable,
              fog: 'visible',
              marker: 'none',
              hasLantern: false,
            },
            gx * 48,
            gy * 48,
            48,
            0,
          );
        }
      }
      expect(rec.getSaveDepth()).toBe(0);
      return {
        styles: new Set(rec.styles),
        geometrySeq: rec.ops.map((o) => o.geometry).join('|'),
      };
    };

    const f1Floor = renderTilePatch(1, true);
    const f2Floor = renderTilePatch(2, true);
    expect(f1Floor.styles.has(FLOOR_THEMES[1].palette.floorBase)).toBe(true);
    expect(f2Floor.styles.has(FLOOR_THEMES[2].palette.floorBase)).toBe(true);
    expect(f2Floor.styles.has(FLOOR_THEMES[1].palette.floorBase)).toBe(false);
    expect(f2Floor.geometrySeq).not.toBe(f1Floor.geometrySeq);

    const f1Wall = renderTilePatch(1, false);
    const f2Wall = renderTilePatch(2, false);
    expect(f1Wall.styles.has(FLOOR_THEMES[1].palette.wallCap)).toBe(true);
    expect(f2Wall.styles.has(FLOOR_THEMES[2].palette.wallCap)).toBe(true);
    expect(f2Wall.styles.has(FLOOR_THEMES[1].palette.wallCap)).toBe(false);
    expect(f2Wall.geometrySeq).not.toBe(f1Wall.geometrySeq);

    const vp1 = createRecordingCtx();
    const vp2 = createRecordingCtx();
    drawDungeonViewport(vp1.ctx, buildDungeonView(1), VIEWPORT.width, VIEWPORT.height, 0.25);
    drawDungeonViewport(vp2.ctx, buildDungeonView(2), VIEWPORT.width, VIEWPORT.height, 0.25);
    expect(vp1.getSaveDepth()).toBe(0);
    expect(vp2.getSaveDepth()).toBe(0);
    expect(vp2.styles).not.toEqual(vp1.styles);
    expect(vp2.ops.map((o) => o.geometry)).not.toEqual(vp1.ops.map((o) => o.geometry));
  });

  it('produces 5 mutually distinct tile color sets AND 5 mutually distinct pure-geometry signatures across Floors 1-5', () => {
    const floorColorSigs = new Set<string>();
    const floorGeomSigs = new Set<string>();
    const wallColorSigs = new Set<string>();
    const wallGeomSigs = new Set<string>();

    for (const floor of [1, 2, 3, 4, 5] as const) {
      const fRec = createRecordingCtx();
      const wRec = createRecordingCtx();
      for (let gy = 0; gy < 3; gy += 1) {
        for (let gx = 0; gx < 3; gx += 1) {
          drawDungeonTile(
            fRec.ctx,
            { floor, gridX: gx, gridY: gy, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
            gx * 48,
            gy * 48,
            48,
            0,
          );
          drawDungeonTile(
            wRec.ctx,
            { floor, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
            gx * 48,
            gy * 48,
            48,
            0,
          );
        }
      }
      expect(fRec.getSaveDepth()).toBe(0);
      expect(wRec.getSaveDepth()).toBe(0);
      floorColorSigs.add(Array.from(new Set(fRec.styles)).sort().join(','));
      floorGeomSigs.add(fRec.ops.map((o) => o.geometry).join('|'));
      wallColorSigs.add(Array.from(new Set(wRec.styles)).sort().join(','));
      wallGeomSigs.add(wRec.ops.map((o) => o.geometry).join('|'));
    }

    expect(floorColorSigs.size).toBe(5);
    expect(floorGeomSigs.size).toBe(5);
    expect(wallColorSigs.size).toBe(5);
    expect(wallGeomSigs.size).toBe(5);
  });

  it('steps Floors 2-5 explored wall rims down to 0.56 (keeping Floor 1 at 0.88), sculpts 2F-5F lantern housings with wallCap, and sharpens carved reliefs & 2F-4F floor de-noising', () => {
    // 1. Explored vs visible corridor wall rim alpha across Floors 1-5
    for (const floor of [1, 2, 3, 4, 5] as const) {
      const rec = createRecordingCtx();
      drawDungeonViewport(rec.ctx, buildDungeonView(floor), VIEWPORT.width, VIEWPORT.height, 0);
      expect(rec.getSaveDepth()).toBe(0);
      const p = FLOOR_THEMES[floor].palette;
      const expectedVisibleRim = withAlpha(floor === 1 ? PALETTE.textMuted : p.wallRimColor, 0.96);
      const expectedExploredRim = withAlpha(floor === 1 ? PALETTE.textMuted : p.wallRimColor, floor === 1 ? 0.88 : 0.56);
      expect(rec.styles.includes(expectedVisibleRim), `${floor}F visible rim missing`).toBe(true);
      expect(rec.styles.includes(expectedExploredRim), `${floor}F explored rim missing`).toBe(true);
      if (floor >= 2) {
        expect(
          rec.styles.includes(withAlpha(p.wallRimColor, 0.88)),
          `${floor}F must NOT over-expose explored rim at 0.88`,
        ).toBe(false);
      }
    }

    // 2. Lantern sconce housing uses raised wallCap on Floors 2-5 (and preserves bgElevated on Floor 1)
    for (const floor of [1, 2, 3, 4, 5] as const) {
      const p = FLOOR_THEMES[floor].palette;
      const noLantern = createRecordingCtx();
      const withLantern = createRecordingCtx();
      const baseTile: TileRenderInput = {
        floor,
        gridX: 4,
        gridY: 3,
        walkable: false,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
      };
      drawDungeonTile(noLantern.ctx, baseTile, 0, 0, 48, 0);
      drawDungeonTile(withLantern.ctx, { ...baseTile, hasLantern: true }, 0, 0, 48, 0);
      const sconceFillRects = withLantern.ops
        .slice(Math.max(0, noLantern.ops.length - 1))
        .filter((o) => o.op === 'fillRect');
      const expectedHousing = floor === 1 ? PALETTE.bgElevated : p.wallCap;
      expect(
        sconceFillRects.some((o) => o.style === expectedHousing),
        `${floor}F lantern housing must use ${expectedHousing}`,
      ).toBe(true);
      if (floor >= 2) {
        expect(
          sconceFillRects.some((o) => o.style === p.wallFace),
          `${floor}F lantern housing must NOT blend into wallFace`,
        ).toBe(false);
      }
    }

    // 3. Carved wall-cap relief contrast on Floors 2-5 uses wallTrimStrong@0.30 & wallShadowInk@0.72
    for (const floor of [2, 3, 4, 5] as const) {
      const theme = FLOOR_THEMES[floor];
      const rec = createRecordingCtx();
      drawThemedWallCapRelief(rec.ctx, theme, 0, 0, 48, 32, 1, 0);
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.styles.includes(withAlpha(theme.palette.wallTrimStrong, 0.3))).toBe(true);
      expect(rec.styles.includes(withAlpha(theme.palette.wallShadowInk, 0.72))).toBe(true);
    }

    // 4. 2F stele epitaphs emit crisp wallTrimStrong@0.30 & abyssBg@0.76 carving strokes,
    // broken-stele horizontal highlight lips (wallTrimStrong@0.16), and 3-tier moss clusters
    const f2Rec = createRecordingCtx();
    const p2 = FLOOR_THEMES[2].palette;
    for (let gy = 0; gy < 5; gy += 1) {
      for (let gx = 0; gx < 5; gx += 1) {
        drawThemedFloorSurface(f2Rec.ctx, FLOOR_THEMES[2], gx, gy, gx * 48, gy * 48, 48);
      }
    }
    expect(f2Rec.styles.includes(withAlpha(p2.wallTrimStrong, 0.3))).toBe(true);
    expect(f2Rec.styles.includes(withAlpha(p2.abyssBg, 0.76))).toBe(true);
    expect(f2Rec.styles.includes(withAlpha(p2.wallTrimStrong, 0.16))).toBe(true);
    expect(f2Rec.styles.includes(withAlpha(p2.accentDark, 0.5))).toBe(true);
    expect(f2Rec.styles.includes(withAlpha(p2.accentMid, 0.36))).toBe(true);
    expect(f2Rec.styles.includes(withAlpha(p2.accentBright, 0.22))).toBe(true);

    // 5. 3F seal court removes diagonal X clutter, uses warm parchment-pewter rim (R > G > B, separated from 5F violet), and restricts bronze brackets to even parity
    const p3 = FLOOR_THEMES[3].palette;
    const rim3Rgb = hexToRgb(p3.wallRimColor);
    expect(rim3Rgb.r, '3F wallRimColor must be warm parchment-pewter (R > G)').toBeGreaterThan(rim3Rgb.g);
    expect(rim3Rgb.g, '3F wallRimColor must be warm parchment-pewter (G > B)').toBeGreaterThan(rim3Rgb.b);
    const f3Even = createRecordingCtx();
    const f3Odd = createRecordingCtx();
    drawThemedFloorSurface(f3Even.ctx, FLOOR_THEMES[3], 2, 2, 0, 0, 48);
    drawThemedFloorSurface(f3Odd.ctx, FLOOR_THEMES[3], 2, 3, 0, 0, 48);
    expect(f3Even.styles.includes(withAlpha(p3.wallTrimStrong, 0.26))).toBe(true);
    expect(f3Odd.styles.includes(withAlpha(p3.wallTrimStrong, 0.26))).toBe(false);
    // No diagonal X miter segments from tile corners (0,0) -> (inset,inset)
    expect(f3Even.ops.some((o) => o.geometry === 'moveTo(0.0,0.0)')).toBe(false);

    // 6. 4F aqueduct sparsifies recessed 3-bar iron grates to ~34% with zero orthogonal clumping,
    // balances non-grate broad slate horizontal vs vertical slab joints (~50/50), and tucks dampness on seams
    const gridW = 12;
    const gridH = 8;
    const hasGrateGrid: boolean[][] = Array.from({ length: gridH }, () => Array<boolean>(gridW).fill(false));
    let grateCount = 0;
    let horizontalFlagstones = 0;
    let verticalFlagstones = 0;
    let verifiedSeamDampnessH = false;
    let verifiedSeamDampnessV = false;
    let verifiedThreeBarGrate = false;
    const p4 = FLOOR_THEMES[4].palette;
    const mortarStyle = withAlpha(p4.crackInk, 0.62);
    const dampDarkStyle = withAlpha(p4.accentDark, 0.22);
    for (let gy = 0; gy < gridH; gy += 1) {
      for (let gx = 0; gx < gridW; gx += 1) {
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[4], gx, gy, 0, 0, 48);
        expect(rec.getSaveDepth()).toBe(0);
        const isGrate = rec.counts.strokeRect > 0;
        hasGrateGrid[gy]![gx] = isGrate;
        if (isGrate) {
          grateCount += 1;
          if (!verifiedThreeBarGrate) {
            // Confirm recessed grate draws exactly 3 iron bars (3 moveTo/lineTo pairs on bar stroke).
            const barStrokeStyle = withAlpha(p4.wallTrimSubtle, 0.56);
            let pendingMoves = 0;
            let barCountSeen = 0;
            for (const op of rec.ops) {
              if (op.op === 'beginPath') {
                pendingMoves = 0;
              } else if (op.op === 'moveTo') {
                pendingMoves += 1;
              } else if (op.op === 'stroke' && op.style === barStrokeStyle) {
                barCountSeen = pendingMoves;
              }
            }
            expect(barCountSeen).toBe(3);
            verifiedThreeBarGrate = true;
          }
        } else {
          // Extract the interior broad-slate seam coordinate (horizontal splitY or vertical splitX).
          let splitAxis: 'h' | 'v' | null = null;
          let splitCoord = -1;
          let pendingSegs: Array<readonly [number, number, number, number]> = [];
          let curPt: readonly [number, number] | null = null;
          for (const op of rec.ops) {
            if (op.op === 'beginPath') {
              pendingSegs = [];
              curPt = null;
            } else if (op.op === 'moveTo') {
              const m = /^moveTo\((-?\d+\.\d),(-?\d+\.\d)\)$/.exec(op.geometry);
              curPt = m !== null ? [Number(m[1]), Number(m[2])] : null;
            } else if (op.op === 'lineTo' && curPt !== null) {
              const m = /^lineTo\((-?\d+\.\d),(-?\d+\.\d)\)$/.exec(op.geometry);
              if (m !== null) {
                const nx = Number(m[1]);
                const ny = Number(m[2]);
                pendingSegs.push([curPt[0], curPt[1], nx, ny]);
                curPt = [nx, ny];
              }
            } else if (op.op === 'stroke' && op.style === mortarStyle) {
              for (const [x0, y0, x1, y1] of pendingSegs) {
                if (Math.abs(y0 - y1) < 0.05 && y0 > 10 && x0 === 0 && x1 === 48) {
                  splitAxis = 'h';
                  splitCoord = y0;
                } else if (Math.abs(x0 - x1) < 0.05 && x0 > 10 && y0 === 0 && y1 === 48) {
                  splitAxis = 'v';
                  splitCoord = x0;
                }
              }
            }
          }
          expect(splitAxis).not.toBeNull();
          if (splitAxis === 'h') {
            horizontalFlagstones += 1;
          } else if (splitAxis === 'v') {
            verticalFlagstones += 1;
          }

          // When verdigris dampness triggers, its primary ellipse center must anchor directly on splitCoord.
          for (let i = 0; i < rec.ops.length; i += 1) {
            const op = rec.ops[i]!;
            if (op.op === 'fill' && op.style === dampDarkStyle) {
              let lastTranslate: readonly [number, number] | null = null;
              for (let j = i - 1; j >= 0; j -= 1) {
                if (rec.ops[j]!.op === 'translate') {
                  const tm = /^translate\((-?\d+\.\d),(-?\d+\.\d)\)$/.exec(rec.ops[j]!.geometry);
                  if (tm !== null) {
                    lastTranslate = [Number(tm[1]), Number(tm[2])];
                  }
                  break;
                }
              }
              expect(lastTranslate).not.toBeNull();
              if (splitAxis === 'h') {
                expect(Math.abs(lastTranslate![1] - splitCoord)).toBeLessThanOrEqual(0.15);
                verifiedSeamDampnessH = true;
              } else if (splitAxis === 'v') {
                expect(Math.abs(lastTranslate![0] - splitCoord)).toBeLessThanOrEqual(0.15);
                verifiedSeamDampnessV = true;
              }
            }
          }
        }
      }
    }
    expect(verifiedThreeBarGrate).toBe(true);
    expect(verifiedSeamDampnessH).toBe(true);
    expect(verifiedSeamDampnessV).toBe(true);
    const nonGrateCount = horizontalFlagstones + verticalFlagstones;
    const horizontalShare = horizontalFlagstones / nonGrateCount;
    expect(
      horizontalShare,
      `4F non-grate flagstones must balance H/V splits (got ${(horizontalShare * 100).toFixed(1)}% H)`,
    ).toBeGreaterThanOrEqual(0.35);
    expect(
      horizontalShare,
      `4F non-grate flagstones must balance H/V splits (got ${(horizontalShare * 100).toFixed(1)}% H)`,
    ).toBeLessThanOrEqual(0.65);
    const grateRatio = grateCount / (gridW * gridH);
    expect(grateRatio, `4F grate density (${(grateRatio * 100).toFixed(1)}%) should sit near ~34%`).toBeGreaterThanOrEqual(
      0.22,
    );
    expect(grateRatio, `4F grate density (${(grateRatio * 100).toFixed(1)}%) must avoid noisy full-room striping`).toBeLessThanOrEqual(
      0.44,
    );
    for (let gy = 0; gy < gridH; gy += 1) {
      for (let gx = 0; gx < gridW; gx += 1) {
        if (!hasGrateGrid[gy]![gx]) continue;
        if (gx + 1 < gridW) {
          expect(hasGrateGrid[gy]![gx + 1], `4F grates must not clump horizontally at (${gx},${gy})`).toBe(false);
        }
        if (gy + 1 < gridH) {
          expect(hasGrateGrid[gy + 1]![gx], `4F grates must not clump vertically at (${gx},${gy})`).toBe(false);
        }
      }
    }

    // 7. Negative coordinates & ultra-compact sizes (1px..8px) stay deterministic with saveDepth === 0 across Floors 2-5
    for (const floor of [2, 3, 4, 5] as const) {
      for (const size of [1, 4, 8] as const) {
        const recA = createRecordingCtx();
        const recB = createRecordingCtx();
        drawThemedFloorSurface(recA.ctx, FLOOR_THEMES[floor], -3, -5, 0, 0, size);
        drawThemedFloorSurface(recB.ctx, FLOOR_THEMES[floor], -3, -5, 0, 0, size);
        expect(recA.getSaveDepth()).toBe(0);
        expect(recA.ops).toEqual(recB.ops);
      }
    }
  });
});

// =============================================================================
// 4. Static Cache & Gradient Cache Floor-Transition Invalidation
// =============================================================================

describe('Static dungeon cache & gradient cache floor-transition safety', () => {
  it('forces a full offscreen redraw on 1F -> 2F transition with zero Floor 1 color leakage, caches steady 2F frames at 0 draws, and cleanly switches back 2F -> 1F', () => {
    activeDom = installSpyDom();
    const mainSpy = createRecordingCtx();

    // Identical grid dimensions & cells, differing ONLY in floor index (hardest cache-invalidation case!)
    const f1View = buildDungeonView(1);
    const f2View = buildDungeonView(2);
    const f1Palette = FLOOR_THEMES[1].palette;
    const f2Palette = FLOOR_THEMES[2].palette;

    // Frame 0: Cold render of Floor 1
    drawDungeonViewport(mainSpy.ctx, f1View, VIEWPORT.width, VIEWPORT.height, 0.1);
    expect(mainSpy.getSaveDepth()).toBe(0);
    const staticCanvas = activeDom.findStaticDungeonCanvas();
    expect(staticCanvas).toBeDefined();
    expect(staticCanvas!.ctxHandle.getSaveDepth()).toBe(0);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f1Palette.floorBase)).toBe(true);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f1Palette.wallCap)).toBe(true);

    const vignetteCanvas = activeDom.findVignetteCanvas();
    expect(vignetteCanvas).toBeDefined();
    expect(vignetteCanvas!.ctxHandle.styles.some((s) => s.includes('11, 15, 26'))).toBe(true);

    // Frame 1: Transition 1F -> 2F on identical grid
    staticCanvas!.ctxHandle.reset();
    vignetteCanvas!.ctxHandle.reset();
    mainSpy.reset();
    drawDungeonViewport(mainSpy.ctx, f2View, VIEWPORT.width, VIEWPORT.height, 0.25);

    expect(mainSpy.getSaveDepth()).toBe(0);
    expect(staticCanvas!.ctxHandle.getSaveDepth()).toBe(0);
    // Must perform a FULL redraw (NOT incremental dirty-tile clearRect patch)
    expect(staticCanvas!.ctxHandle.counts.clearRect).toBe(0);
    expect(staticCanvas!.ctxHandle.counts.stroke).toBeGreaterThan(150);

    // Must render Floor 2 palette & gradient stops with ZERO Floor 1-only color leakage!
    const f2Styles = staticCanvas!.ctxHandle.styles;
    const f2AbyssRgb = hexToRgb(f2Palette.abyssBg);
    const f2AbyssRgbStr = `${f2AbyssRgb.r}, ${f2AbyssRgb.g}, ${f2AbyssRgb.b}`;
    expect(f2Styles.some((s) => s === f2Palette.abyssBg)).toBe(true);
    expect(f2Styles.some((s) => s === f2Palette.floorBase)).toBe(true);
    expect(f2Styles.some((s) => s === f2Palette.wallCap)).toBe(true);
    expect(f2Styles.some((s) => s.includes(`rgba(${f2AbyssRgbStr}`))).toBe(true);

    // Floor 1 exclusive hexes and Floor 1 abyss/wall gradient RGBs must NOT appear in Floor 2 static buffer
    expect(f2Styles.some((s) => s === f1Palette.abyssBg)).toBe(false);
    expect(f2Styles.some((s) => s === f1Palette.floorBase)).toBe(false);
    expect(f2Styles.some((s) => s === f1Palette.wallFace)).toBe(false);
    expect(f2Styles.some((s) => s === f1Palette.wallCap)).toBe(false);
    expect(f2Styles.some((s) => s.includes('rgba(11, 15, 26'))).toBe(false);

    // Vignette offscreen canvas must also update to Floor 2 abyssBg (cold limestone mist)
    // WITHOUT reallocating its backing store (width/height setters stay at initial 1 call).
    expect(vignetteCanvas!.getWidthSetCount()).toBe(1);
    expect(vignetteCanvas!.getHeightSetCount()).toBe(1);
    expect(vignetteCanvas!.ctxHandle.counts.clearRect).toBe(1);
    expect(vignetteCanvas!.ctxHandle.styles.some((s) => s.includes(f2AbyssRgbStr))).toBe(true);
    expect(vignetteCanvas!.ctxHandle.styles.some((s) => s.includes('11, 15, 26'))).toBe(false);

    // Frame 2: Steady frame on Floor 2 (same ref) -> 0 offscreen draws!
    staticCanvas!.ctxHandle.reset();
    vignetteCanvas!.ctxHandle.reset();
    drawDungeonViewport(mainSpy.ctx, f2View, VIEWPORT.width, VIEWPORT.height, 0.5);
    expect(staticCanvas!.ctxHandle.counts.stroke).toBe(0);
    expect(staticCanvas!.ctxHandle.counts.fill).toBe(0);
    expect(staticCanvas!.ctxHandle.counts.fillRect).toBe(0);
    expect(staticCanvas!.ctxHandle.counts.clearRect).toBe(0);
    expect(vignetteCanvas!.ctxHandle.counts.fillRect).toBe(0);

    // Frame 3: Steady frame on Floor 2 (cloned new ref) -> still 0 offscreen draws!
    const clonedF2: DungeonRenderView = {
      ...f2View,
      cells: f2View.cells.map((c) => ({ ...c })),
    };
    staticCanvas!.ctxHandle.reset();
    drawDungeonViewport(mainSpy.ctx, clonedF2, VIEWPORT.width, VIEWPORT.height, 0.75);
    expect(staticCanvas!.ctxHandle.counts.stroke).toBe(0);
    expect(staticCanvas!.ctxHandle.counts.fillRect).toBe(0);

    // Frame 4: Single-tile fog change ON Floor 2 -> incremental patch uses Floor 2 abyssBg!
    const f2Step = buildDungeonView(2, { flipHiddenCell: true });
    staticCanvas!.ctxHandle.reset();
    drawDungeonViewport(mainSpy.ctx, f2Step, VIEWPORT.width, VIEWPORT.height, 0.9);
    expect(staticCanvas!.ctxHandle.getSaveDepth()).toBe(0);
    expect(staticCanvas!.ctxHandle.counts.clearRect).toBeGreaterThan(0);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f2Palette.abyssBg)).toBe(true);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f1Palette.abyssBg)).toBe(false);

    // Frame 5: Transition BACK 2F -> 1F -> full redraw back to Floor 1 colors, zero Floor 2 leakage
    staticCanvas!.ctxHandle.reset();
    drawDungeonViewport(mainSpy.ctx, f1View, VIEWPORT.width, VIEWPORT.height, 1.1);
    expect(staticCanvas!.ctxHandle.getSaveDepth()).toBe(0);
    expect(staticCanvas!.ctxHandle.counts.clearRect).toBe(0);
    expect(staticCanvas!.ctxHandle.counts.stroke).toBeGreaterThan(150);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f1Palette.floorBase)).toBe(true);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f2Palette.floorBase)).toBe(false);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f2Palette.wallCap)).toBe(false);
  });

  it('invalidates static & gradient caches cleanly across a full 1F -> 2F -> 3F -> 4F -> 5F descent on the same canvas', () => {
    activeDom = installSpyDom();
    const mainSpy = createRecordingCtx();

    for (const floor of [1, 2, 3, 4, 5] as const) {
      const staticCanvas = activeDom.findStaticDungeonCanvas();
      staticCanvas?.ctxHandle.reset();
      drawDungeonViewport(mainSpy.ctx, buildDungeonView(floor), VIEWPORT.width, VIEWPORT.height, floor * 0.2);

      const sc = activeDom.findStaticDungeonCanvas()!;
      expect(sc).toBeDefined();
      expect(mainSpy.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.counts.clearRect).toBe(0);
      expect(sc.ctxHandle.counts.stroke).toBeGreaterThan(100);

      const p = FLOOR_THEMES[floor].palette;
      expect(sc.ctxHandle.styles.some((s) => s === p.floorBase), `${floor}F floorBase missing`).toBe(true);
      expect(sc.ctxHandle.styles.some((s) => s === p.wallCap), `${floor}F wallCap missing`).toBe(true);
      expect(sc.ctxHandle.styles.some((s) => s === p.abyssBg), `${floor}F abyssBg missing`).toBe(true);

      // Ensure no other floor's unique floorBase leaks into this floor's buffer
      for (const other of [1, 2, 3, 4, 5] as const) {
        if (other === floor) continue;
        expect(
          sc.ctxHandle.styles.some((s) => s === FLOOR_THEMES[other].palette.floorBase),
          `${other}F floorBase leaked into ${floor}F`,
        ).toBe(false);
      }
    }
  });

  it('uses Floor 2 abyssBg and Floor 2 styles during tryIncrementalStaticPatch hasShift scroll beyond 2*tileSize pad with zero Floor 1 leakage', () => {
    activeDom = installSpyDom();
    const mainSpy = createRecordingCtx();

    const f1Palette = FLOOR_THEMES[1].palette;
    const f2Palette = FLOOR_THEMES[2].palette;

    const buildLargeFloor2View = (playerX: number, playerY: number): DungeonRenderView => {
      const width = 40;
      const height = 30;
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const isWall =
            x === 0 ||
            y === 0 ||
            x === width - 1 ||
            y === height - 1 ||
            (x % 5 === 0 && y % 4 === 0);
          cells.push({
            x,
            y,
            walkable: !isWall,
            fog: (x + y) % 7 === 0 ? 'explored' : 'visible',
            marker: x === 18 && y === 14 ? 'relic' : 'none',
            hasLantern: isWall && (x + y) % 6 === 0,
          });
        }
      }
      return { floor: 2, width, height, playerX, playerY, cells };
    };

    // Frame 0: Cold build on Floor 2 (40x30 map -> tileSize = 48, pad = 96px, covers all 4 buffer edges).
    drawDungeonViewport(mainSpy.ctx, buildLargeFloor2View(16, 12), VIEWPORT.width, VIEWPORT.height, 0.1);
    const staticCanvas = activeDom.findStaticDungeonCanvas();
    expect(staticCanvas).toBeDefined();
    expect(mainSpy.getSaveDepth()).toBe(0);
    expect(staticCanvas!.ctxHandle.getSaveDepth()).toBe(0);

    // Frame 1: Move player by (+3, +3) tiles -> shiftX = -144px, shiftY = -144px (crosses 2*tileSize = 96px pad!).
    staticCanvas!.ctxHandle.reset();
    mainSpy.reset();
    drawDungeonViewport(mainSpy.ctx, buildLargeFloor2View(19, 15), VIEWPORT.width, VIEWPORT.height, 0.35);

    expect(mainSpy.getSaveDepth()).toBe(0);
    expect(staticCanvas!.ctxHandle.getSaveDepth()).toBe(0);
    // Self-blit (drawImage at exact -144,-144 shift) + single dirty clearRect proves tryIncrementalStaticPatch hasShift path executed.
    expect(staticCanvas!.ctxHandle.counts.drawImage).toBe(1);
    expect(staticCanvas!.ctxHandle.counts.clearRect).toBe(1);
    expect(staticCanvas!.ctxHandle.counts.clip).toBeGreaterThan(1);
    expect(staticCanvas!.ctxHandle.counts.clip).toBeLessThan(300);

    const negShiftOps = staticCanvas!.ctxHandle.ops;
    expect(negShiftOps.some((o) => o.op === 'drawImage' && o.geometry === 'drawImage(-144.0,-144.0)')).toBe(true);
    const bufW = VIEWPORT.width + 48 * 4;
    const bufH = VIEWPORT.height + 48 * 4;
    expect(
      negShiftOps.some(
        (o) =>
          o.op === 'fillRect' &&
          o.geometry === `fillRect(${(bufW - 144).toFixed(1)},0.0,144.0,${bufH.toFixed(1)})` &&
          o.style === f2Palette.abyssBg,
      ),
    ).toBe(true);
    expect(
      negShiftOps.some(
        (o) =>
          o.op === 'fillRect' &&
          o.geometry === `fillRect(0.0,${(bufH - 144).toFixed(1)},${(bufW - 144).toFixed(1)},144.0)` &&
          o.style === f2Palette.abyssBg,
      ),
    ).toBe(true);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f2Palette.abyssBg)).toBe(true);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f2Palette.floorBase)).toBe(true);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f2Palette.wallCap)).toBe(true);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f1Palette.abyssBg)).toBe(false);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f1Palette.floorBase)).toBe(false);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f1Palette.wallFace)).toBe(false);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f1Palette.wallCap)).toBe(false);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s.includes('rgba(11, 15, 26'))).toBe(false);

    // Frame 2: Scroll back (-3, -3) tiles -> positive shiftX = +144px, shiftY = +144px margins.
    staticCanvas!.ctxHandle.reset();
    mainSpy.reset();
    drawDungeonViewport(mainSpy.ctx, buildLargeFloor2View(16, 12), VIEWPORT.width, VIEWPORT.height, 0.6);

    expect(mainSpy.getSaveDepth()).toBe(0);
    expect(staticCanvas!.ctxHandle.getSaveDepth()).toBe(0);
    expect(staticCanvas!.ctxHandle.counts.drawImage).toBe(1);
    expect(staticCanvas!.ctxHandle.counts.clearRect).toBe(1);
    expect(staticCanvas!.ctxHandle.counts.clip).toBeGreaterThan(1);
    expect(staticCanvas!.ctxHandle.counts.clip).toBeLessThan(300);

    const posShiftOps = staticCanvas!.ctxHandle.ops;
    expect(posShiftOps.some((o) => o.op === 'drawImage' && o.geometry === 'drawImage(144.0,144.0)')).toBe(true);
    expect(
      posShiftOps.some(
        (o) =>
          o.op === 'fillRect' &&
          o.geometry === `fillRect(0.0,0.0,144.0,${bufH.toFixed(1)})` &&
          o.style === f2Palette.abyssBg,
      ),
    ).toBe(true);
    expect(
      posShiftOps.some(
        (o) =>
          o.op === 'fillRect' &&
          o.geometry === `fillRect(144.0,0.0,${(bufW - 144).toFixed(1)},144.0)` &&
          o.style === f2Palette.abyssBg,
      ),
    ).toBe(true);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f2Palette.floorBase)).toBe(true);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f2Palette.wallCap)).toBe(true);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f1Palette.abyssBg)).toBe(false);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f1Palette.floorBase)).toBe(false);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f1Palette.wallFace)).toBe(false);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s === f1Palette.wallCap)).toBe(false);
    expect(staticCanvas!.ctxHandle.styles.some((s) => s.includes('rgba(11, 15, 26'))).toBe(false);
  });

  it('renders tighter Floor 2 cold-limestone mist vignette identically on cached offscreen and direct fallback paths while keeping Floor 1 vignette bit-identical', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const p2 = FLOOR_THEMES[2].palette;

    // 1. Direct fallback path (no DOM document): compare Floor 1 vs Floor 2 radial gradients
    const directF1 = createRecordingCtx();
    const directF2 = createRecordingCtx();
    interface RadialCapture {
      readonly x0: number;
      readonly y0: number;
      readonly r0: number;
      readonly r1: number;
    }
    const radialCaptured: { f1: RadialCapture[]; f2: RadialCapture[] } = { f1: [], f2: [] };
    const origF1Rad = directF1.ctx.createRadialGradient.bind(directF1.ctx);
    const origF2Rad = directF2.ctx.createRadialGradient.bind(directF2.ctx);
    (directF1.ctx as unknown as { createRadialGradient: typeof origF1Rad }).createRadialGradient = (
      x0,
      y0,
      r0,
      x1,
      y1,
      r1,
    ) => {
      radialCaptured.f1.push({ x0, y0, r0, r1 });
      return origF1Rad(x0, y0, r0, x1, y1, r1);
    };
    (directF2.ctx as unknown as { createRadialGradient: typeof origF2Rad }).createRadialGradient = (
      x0,
      y0,
      r0,
      x1,
      y1,
      r1,
    ) => {
      radialCaptured.f2.push({ x0, y0, r0, r1 });
      return origF2Rad(x0, y0, r0, x1, y1, r1);
    };

    drawDungeonViewport(directF1.ctx, buildDungeonView(1), VIEWPORT.width, VIEWPORT.height, 0);
    drawDungeonViewport(directF2.ctx, buildDungeonView(2), VIEWPORT.width, VIEWPORT.height, 0);

    const expectedF1Vignette = `R(0:${withAlpha(p1.abyssBg, 0)},0.62:${withAlpha(p1.abyssBg, 0.08)},0.86:${withAlpha(p1.abyssBg, 0.34)},1:${withAlpha(p1.abyssBg, 0.62)})`;
    const expectedF2Vignette = `R(0:${withAlpha(p2.abyssBg, 0)},0.58:${withAlpha(p2.wallFace, 0.14)},0.82:${withAlpha(p2.abyssBg, 0.36)},1:${withAlpha(p2.abyssBg, 0.62)})`;
    const expectedOuterR = Math.hypot(VIEWPORT.width * 0.5, VIEWPORT.height * 0.5) * 1.04;

    expect(directF1.styles.includes(expectedF1Vignette), '1F direct vignette must stay bit-identical').toBe(true);
    expect(directF2.styles.includes(expectedF2Vignette), '2F direct mist vignette stops mismatch').toBe(true);
    // Viewport vignette is the sole radial gradient with innerR > 0 centered on (width/2, height/2)
    const vig1Direct = radialCaptured.f1.find(
      (g) => g.r0 > 0 && g.x0 === VIEWPORT.width * 0.5 && g.y0 === VIEWPORT.height * 0.5,
    );
    const vig2Direct = radialCaptured.f2.find(
      (g) => g.r0 > 0 && g.x0 === VIEWPORT.width * 0.5 && g.y0 === VIEWPORT.height * 0.5,
    );
    expect(vig1Direct).toBeDefined();
    expect(vig2Direct).toBeDefined();
    expect(vig1Direct!.r0).toBeCloseTo(VIEWPORT.height * 0.36, 4);
    expect(vig2Direct!.r0).toBeCloseTo(VIEWPORT.height * 0.3, 4);
    expect(vig1Direct!.r1).toBeCloseTo(expectedOuterR, 4);
    expect(vig2Direct!.r1).toBeCloseTo(expectedOuterR, 4);

    // 2. Cached offscreen path (DOM installed): must emit identical vignette stops & radii for 1F and 2F
    activeDom = installSpyDom();
    const mainSpy = createRecordingCtx();
    drawDungeonViewport(mainSpy.ctx, buildDungeonView(1), VIEWPORT.width, VIEWPORT.height, 0);
    const vigCanvas = activeDom.findVignetteCanvas();
    expect(vigCanvas).toBeDefined();
    expect(vigCanvas!.ctxHandle.styles.includes(expectedF1Vignette), '1F cached vignette stops mismatch').toBe(true);

    const cachedRadii: RadialCapture[] = [];
    const origCachedRad = vigCanvas!.ctxHandle.ctx.createRadialGradient.bind(vigCanvas!.ctxHandle.ctx);
    (vigCanvas!.ctxHandle.ctx as unknown as { createRadialGradient: typeof origCachedRad }).createRadialGradient = (
      x0,
      y0,
      r0,
      x1,
      y1,
      r1,
    ) => {
      cachedRadii.push({ x0, y0, r0, r1 });
      return origCachedRad(x0, y0, r0, x1, y1, r1);
    };

    vigCanvas!.ctxHandle.reset();
    drawDungeonViewport(mainSpy.ctx, buildDungeonView(2), VIEWPORT.width, VIEWPORT.height, 0);
    expect(vigCanvas!.ctxHandle.styles.includes(expectedF2Vignette), '2F cached mist vignette stops mismatch').toBe(true);
    expect(cachedRadii).toHaveLength(1);
    expect(cachedRadii[0]!.r0).toBeCloseTo(VIEWPORT.height * 0.3, 4);
    expect(cachedRadii[0]!.r1).toBeCloseTo(expectedOuterR, 4);
  });

  it('keeps drawThemedRuinWall zero-allocation (no per-tile createVisualRng, template hash, or inline gradient stop arrays) and deterministic', () => {
    const tilesSrc = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8');
    const fnStart = tilesSrc.indexOf('function drawThemedRuinWall(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = tilesSrc.indexOf('\nfunction ', fnStart + 1);
    const fnBody = tilesSrc.slice(fnStart, fnEnd > fnStart ? fnEnd : fnStart + 6000);

    expect(fnBody).not.toContain('createVisualRng(');
    expect(fnBody).not.toContain('hashVisualSeed(`');
    expect(fnBody).not.toMatch(/\[\s*\[0,\s*withAlpha\(/);
    expect(tilesSrc).toContain('THEMED_WALL_FACE_STOPS');
    expect(tilesSrc).toContain('THEMED_WALL_CAP_STOPS');
    expect(tilesSrc).toContain('THEMED_WALL_DROP_STOPS');

    // Functional determinism across Floors 2-5 including negative grid coords & repeated tile draws
    for (const floor of [2, 3, 4, 5] as const) {
      for (const [gx, gy] of [
        [0, 0],
        [7, 11],
        [-3, -5],
      ] as const) {
        const recA = createRecordingCtx();
        const recB = createRecordingCtx();
        const tile: TileRenderInput = {
          floor,
          gridX: gx,
          gridY: gy,
          walkable: false,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
        };
        drawDungeonTile(recA.ctx, tile, 0, 0, 48, 0);
        drawDungeonTile(recB.ctx, tile, 0, 0, 48, 0);
        expect(recA.getSaveDepth()).toBe(0);
        expect(recA.ops).toEqual(recB.ops);
        expect(recA.styles.includes(FLOOR_THEMES[floor].palette.wallCap)).toBe(true);
      }
    }
  });
});

// =============================================================================
// 5. Determinism, Degenerate Floor Inputs & Originality Guard
// =============================================================================

describe('Determinism, degenerate floor normalization, and originality redline', () => {
  it('normalizes degenerate floor inputs cleanly and matches canonical floor ops with saveDepth === 0', () => {
    expect(resolveFloorNumber(undefined)).toBe(1);
    expect(resolveFloorNumber(0)).toBe(1);
    expect(resolveFloorNumber(-1)).toBe(1);
    expect(resolveFloorNumber(-999)).toBe(1);
    expect(resolveFloorNumber(Number.NaN)).toBe(1);
    expect(resolveFloorNumber(Number.POSITIVE_INFINITY)).toBe(1);
    expect(resolveFloorNumber(Number.NEGATIVE_INFINITY)).toBe(1);
    expect(resolveFloorNumber(1.9)).toBe(1);
    expect(resolveFloorNumber(2.8)).toBe(2);
    expect(resolveFloorNumber(5)).toBe(5);
    expect(resolveFloorNumber(6)).toBe(5);
    expect(resolveFloorNumber(99)).toBe(5);

    expect(getFloorTheme(0).id).toBe('courtyard');
    expect(getFloorTheme(2).id).toBe('cloister');
    expect(getFloorTheme(99).id).toBe('bell_gallery');

    const baseF1 = createRecordingCtx();
    drawDungeonTile(
      baseF1.ctx,
      { floor: 1, gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      0,
      0,
      48,
      0.5,
    );
    for (const degFloor of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const rec = createRecordingCtx();
      drawDungeonTile(
        rec.ctx,
        { floor: degFloor, gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0.5,
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ops).toEqual(baseF1.ops);
    }

    const baseF5 = createRecordingCtx();
    drawDungeonTile(
      baseF5.ctx,
      { floor: 5, gridX: 2, gridY: 3, walkable: false, fog: 'visible', marker: 'none', hasLantern: true },
      0,
      0,
      48,
      0.5,
    );
    const overF99 = createRecordingCtx();
    drawDungeonTile(
      overF99.ctx,
      { floor: 99, gridX: 2, gridY: 3, walkable: false, fog: 'visible', marker: 'none', hasLantern: true },
      0,
      0,
      48,
      0.5,
    );
    expect(overF99.getSaveDepth()).toBe(0);
    expect(overF99.ops).toEqual(baseF5.ops);

    // Degenerate viewport size on Floor 2 safely no-ops with balanced save/restore
    const degVp = createRecordingCtx();
    drawDungeonViewport(degVp.ctx, { floor: 2, width: 0, height: 0, playerX: 0, playerY: 0, cells: [] }, 640, 360, 0);
    expect(degVp.getSaveDepth()).toBe(0);
    expect(degVp.styles.some((s) => s === FLOOR_THEMES[2].palette.abyssBg)).toBe(true);
  });

  it('maintains determinism and saveDepth === 0 across all 5 floors, all fog states, and compact-to-large tile sizes', () => {
    const fogs: readonly FogState[] = ['hidden', 'explored', 'visible'];
    const sizes = [8, 16, 48, 64] as const;
    for (const floor of [1, 2, 3, 4, 5] as const) {
      for (const size of sizes) {
        for (const fog of fogs) {
          for (const walkable of [true, false]) {
            const tile: TileRenderInput = {
              floor,
              gridX: 4,
              gridY: 2,
              walkable,
              fog,
              marker: walkable ? 'sanctuary' : 'none',
              hasLantern: !walkable,
            };
            const a = createRecordingCtx();
            const b = createRecordingCtx();
            drawDungeonTile(a.ctx, tile, 12, 24, size, 1.25);
            drawDungeonTile(b.ctx, tile, 12, 24, size, 1.25);
            expect(a.getSaveDepth()).toBe(0);
            expect(b.getSaveDepth()).toBe(0);
            expect(a.ops).toEqual(b.ops);
          }
        }
      }
    }
  });

  it('safely no-ops drawThemedFloorSurface & drawThemedWallCapRelief on non-finite/non-positive parameters and renders 2-course flagstone fallback for Floor 1', () => {
    const badNumbers = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -48] as const;

    for (const bad of badNumbers) {
      const floorRec = createRecordingCtx();
      drawThemedFloorSurface(floorRec.ctx, FLOOR_THEMES[2], 1, 1, 0, 0, bad);
      drawThemedFloorSurface(floorRec.ctx, FLOOR_THEMES[3], 1, 1, bad === 0 || bad < 0 ? Number.NaN : bad, 0, 48);
      drawThemedFloorSurface(floorRec.ctx, FLOOR_THEMES[4], 1, 1, 0, bad === 0 || bad < 0 ? Number.NaN : bad, 48);
      drawThemedFloorSurface(floorRec.ctx, FLOOR_THEMES[5], bad === 0 || bad < 0 ? Number.NaN : bad, 1, 0, 0, 48);
      expect(floorRec.ops.length).toBe(0);
      expect(floorRec.getSaveDepth()).toBe(0);

      const reliefRec = createRecordingCtx();
      drawThemedWallCapRelief(reliefRec.ctx, FLOOR_THEMES[2], 0, 0, bad, 32, 1, 0);
      drawThemedWallCapRelief(reliefRec.ctx, FLOOR_THEMES[3], 0, 0, 48, bad, 1, 0);
      drawThemedWallCapRelief(reliefRec.ctx, FLOOR_THEMES[4], 0, 0, 48, 32, bad, 0);
      drawThemedWallCapRelief(
        reliefRec.ctx,
        FLOOR_THEMES[5],
        bad === 0 || bad < 0 ? Number.NaN : bad,
        0,
        48,
        32,
        1,
        0,
      );
      expect(reliefRec.ops.length).toBe(0);
      expect(reliefRec.getSaveDepth()).toBe(0);
    }

    // Direct drawThemedFloorSurface with Floor 1 ('flagstone') must render 2-course courtyard flagstones,
    // NEVER falling through into Floor 2's 3-course stele_slab geometry.
    const f1Fallback = createRecordingCtx();
    drawThemedFloorSurface(f1Fallback.ctx, FLOOR_THEMES[1], 2, 3, 0, 0, 48);
    const f1AsStele = createRecordingCtx();
    drawThemedFloorSurface(f1AsStele.ctx, { ...FLOOR_THEMES[1], motif: 'stele_slab' }, 2, 3, 0, 0, 48);

    expect(f1Fallback.getSaveDepth()).toBe(0);
    expect(f1Fallback.ops.length).toBeGreaterThan(0);
    expect(f1Fallback.styles.includes(FLOOR_THEMES[1].palette.floorBase)).toBe(true);
    expect(f1Fallback.ops.map((o) => o.geometry).join('|')).not.toBe(
      f1AsStele.ops.map((o) => o.geometry).join('|'),
    );
  });

  it('draws continuous 4-quadrant concentric outer & inner bell_arc rings with identical shared-vertex vein color across adjacent 5F tiles', () => {
    const theme5 = FLOOR_THEMES[5];
    const p5 = theme5.palette;
    const size = 48;
    const rMajorOuterKey = (size * 0.52).toFixed(1);
    const rMajorRimKey = (size * 0.48).toFixed(1);
    const rMajorInnerKey = (size * 0.3).toFixed(1);
    const rMinorOuterKey = (size * 0.4).toFixed(1);
    const rMinorInnerKey = (size * 0.22).toFixed(1);

    interface StrokedArc {
      readonly cx: string;
      readonly cy: string;
      readonly r: string;
      readonly start: string;
      readonly end: string;
      readonly style: string;
    }

    const extractStrokedArcs = (ops: readonly RecordedOp[]): StrokedArc[] => {
      const result: StrokedArc[] = [];
      let pendingArcs: Array<{ cx: string; cy: string; r: string; start: string; end: string }> = [];
      for (const op of ops) {
        if (op.op === 'beginPath') {
          pendingArcs = [];
        } else if (op.op === 'arc') {
          const m = /^arc\((-?\d+\.\d),(-?\d+\.\d),(\d+\.\d),(-?\d+\.\d+),(-?\d+\.\d+)\)$/.exec(op.geometry);
          if (m !== null) {
            pendingArcs.push({ cx: m[1]!, cy: m[2]!, r: m[3]!, start: m[4]!, end: m[5]! });
          }
        } else if (op.op === 'stroke' && op.style !== undefined) {
          for (const a of pendingArcs) {
            result.push({ ...a, style: op.style });
          }
        }
      }
      return result;
    };

    const expectedQuadrants = [
      `${(0).toFixed(2)}..${(Math.PI * 0.5).toFixed(2)}`,
      `${(Math.PI * 0.5).toFixed(2)}..${Math.PI.toFixed(2)}`,
      `${Math.PI.toFixed(2)}..${(Math.PI * 1.5).toFixed(2)}`,
      `${(Math.PI * 1.5).toFixed(2)}..${(Math.PI * 2).toFixed(2)}`,
    ];

    const observedInnerStyles = new Set<string>();
    let majorVertices = 0;
    let minorVertices = 0;
    let quietVertices = 0;

    // Check every even shared vertex (vx, vy) across an 8x8 patch: all 4 incident tiles
    // must agree cleanly on their deterministic 3-tier bell vertex classification ('major',
    // 'minor', or 'quiet') with complete 360-degree rings and identical vein style across all 4 quadrants.
    for (let vy = 1; vy <= 7; vy += 1) {
      for (let vx = 1; vx <= 7; vx += 1) {
        if (((vx + vy) & 1) !== 0) continue;

        const rec = createRecordingCtx();
        const incidentTiles: readonly (readonly [number, number])[] = [
          [vx - 1, vy - 1],
          [vx, vy - 1],
          [vx - 1, vy],
          [vx, vy],
        ];
        for (const [gx, gy] of incidentTiles) {
          drawThemedFloorSurface(rec.ctx, theme5, gx, gy, gx * size, gy * size, size);
        }
        expect(rec.getSaveDepth()).toBe(0);

        const targetCx = (vx * size).toFixed(1);
        const targetCy = (vy * size).toFixed(1);
        const vertexArcs = extractStrokedArcs(rec.ops).filter(
          (a) => a.cx === targetCx && a.cy === targetCy,
        );

        const tier = resolveBellVertexTier(vx, vy);
        if (tier === 'quiet') {
          quietVertices += 1;
          expect(vertexArcs.length, `5F quiet vertex (${vx},${vy}) must omit all vertex arcs`).toBe(0);
        } else if (tier === 'major') {
          majorVertices += 1;
          const outerArcs = vertexArcs.filter((a) => a.r === rMajorOuterKey);
          const rimArcs = vertexArcs.filter((a) => a.r === rMajorRimKey);
          const innerArcs = vertexArcs.filter((a) => a.r === rMajorInnerKey);
          expect(vertexArcs.length, `5F major vertex (${vx},${vy}) must emit exactly 12 arcs (outer+rim+inner x4)`).toBe(12);

          expect(
            outerArcs.map((a) => `${a.start}..${a.end}`).sort(),
            `5F major vertex (${vx},${vy}) outer ring quadrants`,
          ).toEqual([...expectedQuadrants].sort());

          expect(
            rimArcs.map((a) => `${a.start}..${a.end}`).sort(),
            `5F major vertex (${vx},${vy}) inner-rim shadow quadrants`,
          ).toEqual([...expectedQuadrants].sort());

          expect(
            innerArcs.map((a) => `${a.start}..${a.end}`).sort(),
            `5F major vertex (${vx},${vy}) inner ring quadrants`,
          ).toEqual([...expectedQuadrants].sort());

          const innerStyleSet = new Set(innerArcs.map((a) => a.style));
          expect(
            innerStyleSet.size,
            `5F major vertex (${vx},${vy}) all 4 inner quadrants must share 1 consistent vein style`,
          ).toBe(1);

          observedInnerStyles.add(innerArcs[0]!.style);
        } else {
          minorVertices += 1;
          const minorOuterArcs = vertexArcs.filter((a) => a.r === rMinorOuterKey);
          const minorInnerArcs = vertexArcs.filter((a) => a.r === rMinorInnerKey);
          expect(vertexArcs.length, `5F minor vertex (${vx},${vy}) must emit exactly 8 arcs (outer+chime x4)`).toBe(8);

          expect(
            minorOuterArcs.map((a) => `${a.start}..${a.end}`).sort(),
            `5F minor vertex (${vx},${vy}) outer groove quadrants`,
          ).toEqual([...expectedQuadrants].sort());

          expect(
            minorInnerArcs.map((a) => `${a.start}..${a.end}`).sort(),
            `5F minor vertex (${vx},${vy}) inner chime quadrants`,
          ).toEqual([...expectedQuadrants].sort());

          expect(new Set(minorOuterArcs.map((a) => a.style)).size).toBe(1);
          expect(new Set(minorInnerArcs.map((a) => a.style)).size).toBe(1);
        }
      }
    }

    // Confirm all 3 vertex tiers and all 3 acoustic vein variants (amethyst, echo blue, ember brass) exercise cleanly.
    expect(majorVertices, '5F 8x8 patch must exercise major medallions').toBeGreaterThanOrEqual(4);
    expect(minorVertices, '5F 8x8 patch must exercise minor acoustic grooves').toBeGreaterThanOrEqual(4);
    expect(quietVertices, '5F 8x8 patch must exercise quiet negative-space corners').toBeGreaterThanOrEqual(2);
    expect(majorVertices + minorVertices + quietVertices).toBe(25);
    expect(observedInnerStyles.has(withAlpha(p5.wallTrimSubtle, 0.36))).toBe(true);
    expect(observedInnerStyles.has(withAlpha(p5.accentBright, 0.2))).toBe(true);
    expect(observedInnerStyles.has(withAlpha(PALETTE.clanEmber, 0.2))).toBe(true);
  });

  it('upholds originality redline across docs/WORLD.md and src/render/floorThemes.ts', () => {
    const forbidden = [
      decodeCodes([112, 111, 107, 101, 109, 111, 110]),
      decodeCodes([112, 111, 107, 233, 109, 111, 110]),
      decodeCodes([112, 111, 107, 101]),
      decodeCodes([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
      decodeCodes([31934, 28789, 29699]),
      decodeCodes([22823, 24072, 29699]),
    ];
    for (const rel of ['docs/WORLD.md', 'src/render/floorThemes.ts', 'src/render/tiles.ts']) {
      const text = fs.readFileSync(path.resolve(rel), 'utf8').toLowerCase();
      for (const word of forbidden) {
        expect(text.includes(word), `${rel} must not contain forbidden term`).toBe(false);
      }
    }
  });
});

// =============================================================================
// 6. Dynamic Floor-Rule Visuals (4F corrodeTide, 3F patrolLanterns, 5F Vignette)
// =============================================================================

describe('Dynamic floor-rule visuals (4F corrodeTide, 3F patrolLanterns, 5F twilight vignette)', () => {
  function buildCleanRuleView(
    floor: FloorNumber,
    opts?: {
      readonly playerX?: number;
      readonly playerY?: number;
      readonly corrodeTide?: CorrodeTideRenderState;
      readonly patrolLanterns?: readonly PatrolLanternRenderItem[];
    },
  ): DungeonRenderView {
    const width = 10;
    const height = 8;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const isWall =
          x === 0 || y === 0 || x === width - 1 || y === height - 1 || (x === 4 && y === 3);
        let fog: FogState = 'visible';
        if (x === 1 && y === 1) {
          fog = 'hidden';
        } else if (x === 2 && y === 6) {
          fog = 'explored';
        }
        cells.push({
          x,
          y,
          walkable: !isWall,
          fog,
          marker: 'none',
          hasLantern: false,
        });
      }
    }
    return {
      floor,
      width,
      height,
      playerX: opts?.playerX ?? Number.NaN,
      playerY: opts?.playerY ?? Number.NaN,
      cells,
      ...(opts?.corrodeTide !== undefined ? { corrodeTide: opts.corrodeTide } : {}),
      ...(opts?.patrolLanterns !== undefined ? { patrolLanterns: opts.patrolLanterns } : {}),
    };
  }

  function extractUniqueRgbaStrings(styles: readonly string[]): string[] {
    const rgbaSet = new Set<string>();
    const re = /rgba\([^)]+\)/g;
    for (const s of styles) {
      const matches = s.match(re);
      if (matches !== null) {
        for (const m of matches) {
          rgbaSet.add(m);
        }
      }
    }
    return Array.from(rgbaSet).sort();
  }

  it('renders distinct 4F corrodeTide overlays across calm/warning/surge, emits zero tide ops on dry/wall/hidden/explored tiles, clamps surge ripples strictly inside tiles, avoids WITH_ALPHA_CACHE churn, and triggers zero static redraws', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const width = 10;
    const height = 8;
    const total = width * height;
    const tileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / width, (VIEWPORT.height * 0.76) / height))),
    );
    const originX = Math.round(VIEWPORT.width * 0.5 - ((width - 1) * 0.5 + 0.5) * tileSize);
    const originY = Math.round(VIEWPORT.height * 0.5 - ((height - 1) * 0.5 + 0.5) * tileSize);

    const baselineView = buildCleanRuleView(4);
    const baselineRec = createRecordingCtx();
    drawDungeonViewport(baselineRec.ctx, baselineView, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(baselineRec.getSaveDepth()).toBe(0);
    expect(baselineRec.ctx.globalAlpha).toBe(1);

    // 1. ZERO tide ops when floodedMask only sets wall (4,3), hidden walkable (1,1), explored walkable (2,6), or all dry.
    const nonVisibleOrWallMask = new Array<boolean>(total).fill(false);
    nonVisibleOrWallMask[3 * width + 4] = true; // visible wall
    nonVisibleOrWallMask[1 * width + 1] = true; // hidden walkable
    nonVisibleOrWallMask[6 * width + 2] = true; // explored walkable
    const allDryMask = new Array<boolean>(total).fill(false);

    for (const mask of [allDryMask, nonVisibleOrWallMask]) {
      for (const phase of ['calm', 'warning', 'surge'] as const) {
        const rec = createRecordingCtx();
        drawDungeonViewport(
          rec.ctx,
          buildCleanRuleView(4, { corrodeTide: { phase, floodedMask: mask } }),
          VIEWPORT.width,
          VIEWPORT.height,
          0.25,
          { skipPlayerToken: true },
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ops, `phase=${phase} must emit zero tide ops on dry/wall/hidden/explored`).toEqual(baselineRec.ops);
      }
    }

    // 2. Two visible walkable flooded tiles (3,3) and (5,3), PLUS flooded wall/hidden/explored tiles that must be ignored.
    const mixedMask = [...nonVisibleOrWallMask];
    mixedMask[3 * width + 3] = true;
    mixedMask[3 * width + 5] = true;

    const calmRec = createRecordingCtx();
    const warnRec = createRecordingCtx();
    const surgeRec = createRecordingCtx();
    drawDungeonViewport(
      calmRec.ctx,
      buildCleanRuleView(4, { corrodeTide: { phase: 'calm', floodedMask: mixedMask } }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    drawDungeonViewport(
      warnRec.ctx,
      buildCleanRuleView(4, { corrodeTide: { phase: 'warning', floodedMask: mixedMask } }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    drawDungeonViewport(
      surgeRec.ctx,
      buildCleanRuleView(4, { corrodeTide: { phase: 'surge', floodedMask: mixedMask } }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );

    for (const rec of [calmRec, warnRec, surgeRec]) {
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ctx.globalAlpha).toBe(1);
      expect(rec.ops.length).toBeGreaterThan(baselineRec.ops.length);
    }

    const phaseSigs = new Set([
      calmRec.ops.map((o) => `${o.op}:${o.geometry}:${o.style ?? ''}`).join('|'),
      warnRec.ops.map((o) => `${o.op}:${o.geometry}:${o.style ?? ''}`).join('|'),
      surgeRec.ops.map((o) => `${o.op}:${o.geometry}:${o.style ?? ''}`).join('|'),
    ]);
    expect(phaseSigs.size).toBe(3);

    // Calm: single batched stroke using accentMid@0.62 at outer inset (tileSize * 0.08, well clear of dry grates at 0.17/0.20)
    // with exactly 8 corner-tick moveTos (4 corners * 2 visible tiles).
    const calmStrokeStyle = withAlpha(p4.accentMid, 0.62);
    const calmStrokeIdx = calmRec.ops.findIndex((o) => o.op === 'stroke' && o.style === calmStrokeStyle);
    expect(calmStrokeIdx).toBeGreaterThan(-1);
    let calmBeginIdx = calmStrokeIdx;
    while (calmBeginIdx > 0 && calmRec.ops[calmBeginIdx]!.op !== 'beginPath') {
      calmBeginIdx -= 1;
    }
    const calmPathOps = calmRec.ops.slice(calmBeginIdx, calmStrokeIdx);
    const calmMoves = calmPathOps.filter((o) => o.op === 'moveTo');
    expect(calmMoves).toHaveLength(8);
    expect(calmPathOps.some((o) => o.op === 'rect')).toBe(false);
    // Verify outer corner ticks sit strictly at inset 0.08 (outside decorative dry grate bounds [0.17..0.83] x [0.20..0.80]).
    const expectedCalmInset = tileSize * 0.08;
    const tile33X0 = originX + 3 * tileSize;
    const tile33Y0 = originY + 3 * tileSize;
    expect(
      calmPathOps.some(
        (o) =>
          o.op === 'lineTo' &&
          o.geometry === `lineTo(${(tile33X0 + expectedCalmInset).toFixed(1)},${(tile33Y0 + expectedCalmInset).toFixed(1)})`,
      ),
    ).toBe(true);

    // Warning: lighter pulsing wash (accentMid, 0.07..0.12) + pulsing BROKEN corner L-brackets ONLY (accentBright, 0.44..0.64) —
    // MUST NOT draw a full perimeter rect stroke!
    const warnFillOp = warnRec.ops.find((o) => o.op === 'fill' && o.style === p4.accentMid);
    const warnStrokeIdx = warnRec.ops.findIndex((o) => o.op === 'stroke' && o.style === p4.accentBright);
    expect(warnFillOp).toBeDefined();
    expect(warnStrokeIdx).toBeGreaterThan(-1);
    const warnStrokeOp = warnRec.ops[warnStrokeIdx]!;
    expect(warnFillOp!.alpha).toBeGreaterThanOrEqual(0.07 - 1e-6);
    expect(warnFillOp!.alpha).toBeLessThanOrEqual(0.12 + 1e-6);
    expect(warnStrokeOp.alpha).toBeGreaterThanOrEqual(0.44 - 1e-6);
    expect(warnStrokeOp.alpha).toBeLessThanOrEqual(0.64 + 1e-6);
    let warnBeginIdx = warnStrokeIdx;
    while (warnBeginIdx > 0 && warnRec.ops[warnBeginIdx]!.op !== 'beginPath') {
      warnBeginIdx -= 1;
    }
    const warnStrokePath = warnRec.ops.slice(warnBeginIdx, warnStrokeIdx);
    expect(
      warnStrokePath.some((o) => o.op === 'rect'),
      'warning phase must draw broken corner L-brackets ONLY (no solid perimeter rect stroke)',
    ).toBe(false);
    expect(warnStrokePath.filter((o) => o.op === 'moveTo')).toHaveLength(8); // 4 corners * 2 tiles

    // Surge: stronger corrosive sheen (accentMid@0.20) + full solid brighter luminous rect rim (accentBright@0.82)
    // + stronger animated horizontal ripples (accentBright, 0.40..0.56).
    expect(surgeRec.ops.some((o) => o.op === 'fill' && o.style === withAlpha(p4.accentMid, 0.2))).toBe(true);
    const surgeRimIdx = surgeRec.ops.findIndex((o) => o.op === 'stroke' && o.style === withAlpha(p4.accentBright, 0.82));
    expect(surgeRimIdx).toBeGreaterThan(-1);
    const surgeRimOp = surgeRec.ops[surgeRimIdx]!;
    expect(surgeRimOp.lineWidth).toBeGreaterThanOrEqual(Math.max(1.5, 1.85 * (tileSize / 48)) - 1e-6);
    let surgeRimBeginIdx = surgeRimIdx;
    while (surgeRimBeginIdx > 0 && surgeRec.ops[surgeRimBeginIdx]!.op !== 'beginPath') {
      surgeRimBeginIdx -= 1;
    }
    const surgeRimRects = surgeRec.ops.slice(surgeRimBeginIdx, surgeRimIdx).filter((o) => o.op === 'rect');
    expect(surgeRimRects).toHaveLength(2); // Full solid perimeter rect per flooded visible tile
    const surgeRippleOp = surgeRec.ops.find((o) => o.op === 'stroke' && o.style === p4.accentBright);
    expect(surgeRippleOp).toBeDefined();
    expect(surgeRippleOp!.alpha).toBeGreaterThanOrEqual(0.4 - 1e-6);
    expect(surgeRippleOp!.alpha).toBeLessThanOrEqual(0.56 + 1e-6);

    // 3. Surge ripple coordinates must remain strictly inside [tx + pad, tx + tileSize - pad] across all timeSec values.
    const pad = tileSize * 0.14;
    const floodedBoxes = [
      { x0: originX + 3 * tileSize + pad - 0.15, x1: originX + 4 * tileSize - pad + 0.15, y0: originY + 3 * tileSize + pad - 0.15, y1: originY + 4 * tileSize - pad + 0.15 },
      { x0: originX + 5 * tileSize + pad - 0.15, x1: originX + 6 * tileSize - pad + 0.15, y0: originY + 3 * tileSize + pad - 0.15, y1: originY + 4 * tileSize - pad + 0.15 },
    ];
    for (const sampleT of [-3.7, 0, 0.17, 0.43, 1.19, 9.8]) {
      const rRec = createRecordingCtx();
      drawDungeonViewport(
        rRec.ctx,
        buildCleanRuleView(4, { corrodeTide: { phase: 'surge', floodedMask: mixedMask } }),
        VIEWPORT.width,
        VIEWPORT.height,
        sampleT,
        { skipPlayerToken: true },
      );
      const rippleStrokeIdx = rRec.ops.findIndex((o) => o.op === 'stroke' && o.style === p4.accentBright);
      expect(rippleStrokeIdx).toBeGreaterThan(-1);
      let rBegin = rippleStrokeIdx;
      while (rBegin > 0 && rRec.ops[rBegin]!.op !== 'beginPath') {
        rBegin -= 1;
      }
      const segOps = rRec.ops.slice(rBegin, rippleStrokeIdx).filter((o) => o.op === 'moveTo' || o.op === 'lineTo');
      expect(segOps.length).toBeGreaterThanOrEqual(12); // >= 2 tiles * 3 wave rows * 2 endpoints
      for (const seg of segOps) {
        const m = /^(?:moveTo|lineTo)\((-?\d+\.\d),(-?\d+\.\d)\)$/.exec(seg.geometry);
        expect(m, `unexpected ripple geometry ${seg.geometry}`).not.toBeNull();
        const px = Number(m![1]);
        const py = Number(m![2]);
        const insideAny = floodedBoxes.some((b) => px >= b.x0 && px <= b.x1 && py >= b.y0 && py <= b.y1);
        expect(insideAny, `ripple point (${px},${py}) at t=${sampleT} bled outside flooded tiles`).toBe(true);
      }
    }

    // 4. ZERO WITH_ALPHA_CACHE continuous-float churn across multiple animation frames (t = 0, 0.17, 0.43, 1.19).
    const frameTimes = [0, 0.17, 0.43, 1.19] as const;
    for (const phase of ['calm', 'warning', 'surge'] as const) {
      let refRgbaSet: string[] | null = null;
      const observedWarnAlphas = new Set<string>();
      const observedSurgeRippleSeqs = new Set<string>();
      for (const sampleT of frameTimes) {
        const rec = createRecordingCtx();
        drawDungeonViewport(
          rec.ctx,
          buildCleanRuleView(4, { corrodeTide: { phase, floodedMask: mixedMask } }),
          VIEWPORT.width,
          VIEWPORT.height,
          sampleT,
          { skipPlayerToken: true },
        );
        const rgbaSet = extractUniqueRgbaStrings(rec.styles);
        if (refRgbaSet === null) {
          refRgbaSet = rgbaSet;
        } else {
          expect(rgbaSet, `phase=${phase} at t=${sampleT} must NOT churn withAlpha rgba strings`).toEqual(refRgbaSet);
        }
        if (phase === 'warning') {
          const op = rec.ops.find((o) => o.op === 'stroke' && o.style === p4.accentBright);
          observedWarnAlphas.add((op?.alpha ?? 0).toFixed(4));
        } else if (phase === 'surge') {
          const idx = rec.ops.findIndex((o) => o.op === 'stroke' && o.style === p4.accentBright);
          let b = idx;
          while (b > 0 && rec.ops[b]!.op !== 'beginPath') b -= 1;
          observedSurgeRippleSeqs.add(rec.ops.slice(b, idx).map((o) => o.geometry).join(','));
        }
      }
      if (phase === 'warning') {
        expect(observedWarnAlphas.size).toBeGreaterThan(2);
      }
      if (phase === 'surge') {
        expect(observedSurgeRippleSeqs.size).toBeGreaterThan(2);
      }
    }

    // 5. Changing corrodeTide.phase or floodedMask reuses cachedStaticDungeon with ZERO static redraws!
    activeDom = installSpyDom();
    const mainSpy = createRecordingCtx();
    drawDungeonViewport(
      mainSpy.ctx,
      buildCleanRuleView(4, { corrodeTide: { phase: 'calm', floodedMask: mixedMask } }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.1,
      { skipPlayerToken: true },
    );
    const staticCanvas = activeDom.findStaticDungeonCanvas();
    expect(staticCanvas).toBeDefined();

    const maskB = new Array<boolean>(total).fill(false);
    maskB[4 * width + 6] = true;
    maskB[5 * width + 7] = true;

    staticCanvas!.ctxHandle.reset();
    drawDungeonViewport(
      mainSpy.ctx,
      buildCleanRuleView(4, { corrodeTide: { phase: 'warning', floodedMask: mixedMask } }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      { skipPlayerToken: true },
    );
    drawDungeonViewport(
      mainSpy.ctx,
      buildCleanRuleView(4, { corrodeTide: { phase: 'surge', floodedMask: mixedMask } }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.5,
      { skipPlayerToken: true },
    );
    drawDungeonViewport(
      mainSpy.ctx,
      buildCleanRuleView(4, { corrodeTide: { phase: 'surge', floodedMask: maskB } }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.7,
      { skipPlayerToken: true },
    );
    drawDungeonViewport(mainSpy.ctx, buildCleanRuleView(4), VIEWPORT.width, VIEWPORT.height, 0.9, {
      skipPlayerToken: true,
    });

    expect(staticCanvas!.ctxHandle.counts.stroke).toBe(0);
    expect(staticCanvas!.ctxHandle.counts.fill).toBe(0);
    expect(staticCanvas!.ctxHandle.counts.fillRect).toBe(0);
    expect(staticCanvas!.ctxHandle.counts.clearRect).toBe(0);

    // 6. Malformed corrodeTide inputs degrade safely to baseline with saveDepth === 0.
    disposeTileCaches();
    activeDom.restore();
    activeDom = null;

    const malformedCases: CorrodeTideRenderState[] = [
      null as unknown as CorrodeTideRenderState,
      { phase: 'surge', floodedMask: [true, true] },
      { phase: 'surge', floodedMask: { length: Number.NaN } as unknown as readonly boolean[] },
      { phase: 'invalid_phase' as unknown as 'calm', floodedMask: mixedMask },
      { phase: 'warning', floodedMask: null as unknown as readonly boolean[] },
    ];
    for (const badTide of malformedCases) {
      const rec = createRecordingCtx();
      drawDungeonViewport(
        rec.ctx,
        buildCleanRuleView(4, { corrodeTide: badTide }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      );
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ctx.globalAlpha).toBe(1);
      expect(rec.ops).toEqual(baselineRec.ops);
    }

    // 7. Readability, monotonic threat escalation ('calm' < 'warning' < 'surge'), and WCAG 2.1 AA >= 4.5:1 guard
    // measured from ACTUAL rendered peak/trough Canvas2D ops (never hardcoded tautologies!).
    const parseRgbaAlpha = (style: string | undefined): number => {
      const m = /^rgba\(\d+,\s*\d+,\s*\d+,\s*([0-9.]+)\)$/.exec(style ?? '');
      expect(m, `expected rgba(...) style, got ${String(style)}`).not.toBeNull();
      return Number(m![1]);
    };

    const warnTroughRec = createRecordingCtx();
    const warnPeakRec = createRecordingCtx();
    const surgeTroughRec = createRecordingCtx();
    const surgePeakRec = createRecordingCtx();
    drawDungeonViewport(
      warnTroughRec.ctx,
      buildCleanRuleView(4, { corrodeTide: { phase: 'warning', floodedMask: mixedMask } }),
      VIEWPORT.width,
      VIEWPORT.height,
      (3 * Math.PI) / (2 * 5.2),
      { skipPlayerToken: true },
    );
    drawDungeonViewport(
      warnPeakRec.ctx,
      buildCleanRuleView(4, { corrodeTide: { phase: 'warning', floodedMask: mixedMask } }),
      VIEWPORT.width,
      VIEWPORT.height,
      Math.PI / (2 * 5.2),
      { skipPlayerToken: true },
    );
    drawDungeonViewport(
      surgeTroughRec.ctx,
      buildCleanRuleView(4, { corrodeTide: { phase: 'surge', floodedMask: mixedMask } }),
      VIEWPORT.width,
      VIEWPORT.height,
      (3 * Math.PI) / (2 * 3.8),
      { skipPlayerToken: true },
    );
    drawDungeonViewport(
      surgePeakRec.ctx,
      buildCleanRuleView(4, { corrodeTide: { phase: 'surge', floodedMask: mixedMask } }),
      VIEWPORT.width,
      VIEWPORT.height,
      Math.PI / (2 * 3.8),
      { skipPlayerToken: true },
    );

    const calmTickOp = calmRec.ops[calmStrokeIdx]!;
    const warnFillTrough = warnTroughRec.ops.find((o) => o.op === 'fill' && o.style === p4.accentMid)!;
    const warnFillPeak = warnPeakRec.ops.find((o) => o.op === 'fill' && o.style === p4.accentMid)!;
    const warnRimTrough = warnTroughRec.ops.find((o) => o.op === 'stroke' && o.style === p4.accentBright)!;
    const warnRimPeak = warnPeakRec.ops.find((o) => o.op === 'stroke' && o.style === p4.accentBright)!;
    const surgeFillOp = surgeRec.ops.find((o) => o.op === 'fill' && o.style === withAlpha(p4.accentMid, 0.2))!;
    const surgeRippleTrough = surgeTroughRec.ops.find((o) => o.op === 'stroke' && o.style === p4.accentBright)!;
    const surgeRipplePeak = surgePeakRec.ops.find((o) => o.op === 'stroke' && o.style === p4.accentBright)!;

    const calmRenderedAlpha = parseRgbaAlpha(calmTickOp.style);
    const warningTroughFillAlpha = warnFillTrough.alpha!;
    const warningPeakFillAlpha = warnFillPeak.alpha!;
    const warningTroughRimAlpha = warnRimTrough.alpha!;
    const warningPeakRimAlpha = warnRimPeak.alpha!;
    const surgeFillAlpha = parseRgbaAlpha(surgeFillOp.style);
    const surgeSolidRimAlpha = parseRgbaAlpha(surgeRimOp.style);

    expect(calmRenderedAlpha).toBeCloseTo(0.62, 3);
    expect(warningTroughFillAlpha).toBeCloseTo(0.07, 4);
    expect(warningPeakFillAlpha).toBeCloseTo(0.12, 4);
    expect(warningTroughRimAlpha).toBeCloseTo(0.44, 4);
    expect(warningPeakRimAlpha).toBeCloseTo(0.64, 4);
    expect(surgeFillAlpha).toBeCloseTo(0.2, 3);
    expect(surgeSolidRimAlpha).toBeCloseTo(0.82, 3);
    expect(surgeRippleTrough.alpha).toBeCloseTo(0.4, 4);
    expect(surgeRipplePeak.alpha).toBeCloseTo(0.56, 4);

    // Strict monotonic alpha AND stroke-weight escalation from actual rendered ops:
    expect(surgeFillAlpha).toBeGreaterThan(warningPeakFillAlpha);
    expect(surgeSolidRimAlpha).toBeGreaterThan(warningPeakRimAlpha);
    expect(warnRimPeak.lineWidth!).toBeGreaterThan(calmTickOp.lineWidth!);
    expect(surgeRimOp.lineWidth!).toBeGreaterThan(warnRimPeak.lineWidth!);

    const requiredFgs = [
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
    ] as const;

    for (const [groundName, groundHex] of [
      ['floorBase', p4.floorBase],
      ['floorWash', p4.floorWash],
    ] as const) {
      // 'calm' outer ticks (accentMid@0.62) must clear >= 1.85:1 over both 4F floorBase & floorWash.
      const calmComp = blendHex(p4.accentMid, groundHex, calmRenderedAlpha);
      const calmCr = lumContrastRatio(rgbLuminance(calmComp.r, calmComp.g, calmComp.b), relativeLuminance(groundHex));
      expect(calmCr, `4F calm ticks over ${groundName} CR=${calmCr.toFixed(2)}:1`).toBeGreaterThanOrEqual(1.85);

      // Strict monotonic fill escalation: L(surgeFill) > L(warningPeakFill) and L(warningPeakFill) <= 0.0255.
      const warnPeakComp = blendHex(p4.accentMid, groundHex, warningPeakFillAlpha);
      const surgeComp = blendHex(p4.accentMid, groundHex, surgeFillAlpha);
      const warnPeakLum = rgbLuminance(warnPeakComp.r, warnPeakComp.g, warnPeakComp.b);
      const surgeLum = rgbLuminance(surgeComp.r, surgeComp.g, surgeComp.b);
      expect(warnPeakLum, `4F warningPeak over ${groundName} luminance`).toBeLessThanOrEqual(0.0255);
      expect(
        surgeLum,
        `4F monotonic fill escalation on ${groundName}: L(surge)=${surgeLum.toFixed(5)} > L(warningPeak)=${warnPeakLum.toFixed(5)}`,
      ).toBeGreaterThan(warnPeakLum);

      // Strict monotonic rim luminance escalation: L(calmTick) < L(warningTroughRim) < L(warningPeakRim) < L(surgeRim).
      const calmTickLum = rgbLuminance(calmComp.r, calmComp.g, calmComp.b);
      const warnMinRimComp = blendHex(p4.accentBright, groundHex, warningTroughRimAlpha);
      const warnMaxRimComp = blendHex(p4.accentBright, groundHex, warningPeakRimAlpha);
      const surgeRimComp = blendHex(p4.accentBright, groundHex, surgeSolidRimAlpha);
      const warnMinRimLum = rgbLuminance(warnMinRimComp.r, warnMinRimComp.g, warnMinRimComp.b);
      const warnMaxRimLum = rgbLuminance(warnMaxRimComp.r, warnMaxRimComp.g, warnMaxRimComp.b);
      const surgeRimLum = rgbLuminance(surgeRimComp.r, surgeRimComp.g, surgeRimComp.b);
      expect(warnMinRimLum).toBeGreaterThan(calmTickLum);
      expect(warnMaxRimLum).toBeGreaterThan(warnMinRimLum);
      expect(surgeRimLum).toBeGreaterThan(warnMaxRimLum);

      for (const [overlayName, compLum] of [
        ['surge', surgeLum],
        ['warningPeak', warnPeakLum],
      ] as const) {
        for (const [fgName, fgHex] of requiredFgs) {
          const ratio = lumContrastRatio(relativeLuminance(fgHex), compLum);
          expect(
            ratio,
            `4F ${overlayName} over ${groundName} vs ${fgName} (${ratio.toFixed(2)}:1)`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('renders 3F patrolLanterns beacon + Pass-3 light pool only on visible walkable tiles (zero fog leak), triggers zero static redraws on movement, avoids WITH_ALPHA_CACHE churn, and clamps malformed inputs', () => {
    const p3 = FLOOR_THEMES[3].palette;
    // Clean 3F map: zero wall sconces (activeLanternCells empty) and player off-grid (showPlayerLight false).
    const baselineView = buildCleanRuleView(3);
    const baselineRec = createRecordingCtx();
    drawDungeonViewport(baselineRec.ctx, baselineView, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(baselineRec.getSaveDepth()).toBe(0);
    expect(baselineRec.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);

    // 1. Fog-of-war & wall safety: lanterns on hidden (1,1), explored (2,6), wall (4,3), or OOB (99,99) emit ZERO ops!
    const occludedRec = createRecordingCtx();
    drawDungeonViewport(
      occludedRec.ctx,
      buildCleanRuleView(3, {
        patrolLanterns: [
          { x: 1, y: 1, lightRadius: 4 }, // hidden walkable
          { x: 2, y: 6, lightRadius: 4 }, // explored walkable
          { x: 4, y: 3, lightRadius: 4 }, // visible wall
          { x: 99, y: 99, lightRadius: 4 }, // off-grid
          { x: Number.NaN, y: 3 },
          { x: 3, y: Number.POSITIVE_INFINITY },
        ],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(occludedRec.getSaveDepth()).toBe(0);
    expect(occludedRec.ops).toEqual(baselineRec.ops);

    // Malformed patrolLanterns array / null elements also degrade cleanly to baseline.
    for (const badList of [
      null as unknown as readonly PatrolLanternRenderItem[],
      [null, undefined] as unknown as readonly PatrolLanternRenderItem[],
    ]) {
      const badRec = createRecordingCtx();
      drawDungeonViewport(
        badRec.ctx,
        buildCleanRuleView(3, { patrolLanterns: badList }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      );
      expect(badRec.getSaveDepth()).toBe(0);
      expect(badRec.ctx.globalAlpha).toBe(1);
      expect(badRec.ops).toEqual(baselineRec.ops);
    }

    // 1b. Fractional boundary coordinates clip Pass 2c strictly to visibleWalkableCells (no hidden/explored/wall bleed).
    const fracRec = createRecordingCtx();
    const fracView = buildCleanRuleView(3, {
      patrolLanterns: [
        { x: 1.51, y: 1, lightRadius: 3 }, // rounds to visible (2,1), adjacent to hidden (1,1)
        { x: 3.49, y: 3, lightRadius: 3 }, // rounds to visible (3,3), adjacent to wall (4,3)
      ],
    });
    const fracTileSize = Math.max(
      16,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / fracView.width, (VIEWPORT.height * 0.76) / fracView.height))),
    );
    const fracOriginX = Math.floor((VIEWPORT.width - fracView.width * fracTileSize) * 0.5);
    const fracOriginY = Math.floor((VIEWPORT.height - fracView.height * fracTileSize) * 0.5);
    drawDungeonViewport(fracRec.ctx, fracView, VIEWPORT.width, VIEWPORT.height, 0.25, {
      skipPlayerToken: true,
    });
    expect(fracRec.getSaveDepth()).toBe(0);
    expect(fracRec.ctx.globalAlpha).toBe(1);
    const clipIndices: number[] = [];
    for (let idx = 0; idx < fracRec.ops.length; idx += 1) {
      if (fracRec.ops[idx]!.op === 'clip') {
        clipIndices.push(idx);
      }
    }
    // Last 3 clips are Pass 2c (visibleWalkableCells) + Pass 3 walkable clip + Pass 3 wall clip.
    expect(clipIndices.length).toBeGreaterThanOrEqual(4);
    const pass2cClipIdx = clipIndices[clipIndices.length - 3]!;
    const pass3WalkClipIdx = clipIndices[clipIndices.length - 2]!;
    let pass2cPathStart = pass2cClipIdx - 1;
    while (pass2cPathStart > 0 && fracRec.ops[pass2cPathStart]!.op !== 'beginPath') {
      pass2cPathStart -= 1;
    }
    const pass2cClipRects = fracRec.ops
      .slice(pass2cPathStart + 1, pass2cClipIdx)
      .filter((o) => o.op === 'rect')
      .map((o) => o.geometry);
    expect(pass2cClipRects.length).toBe(45); // 8x6 interior = 48 minus wall (4,3), hidden (1,1), explored (2,6)
    expect(pass2cClipRects.some((g) => g.startsWith(`rect(${(fracOriginX + 2 * fracTileSize).toFixed(1)},${(fracOriginY + 1 * fracTileSize).toFixed(1)},`))).toBe(true);
    expect(pass2cClipRects.some((g) => g.startsWith(`rect(${(fracOriginX + 3 * fracTileSize).toFixed(1)},${(fracOriginY + 3 * fracTileSize).toFixed(1)},`))).toBe(true);
    expect(pass2cClipRects.some((g) => g.startsWith(`rect(${(fracOriginX + 1 * fracTileSize).toFixed(1)},${(fracOriginY + 1 * fracTileSize).toFixed(1)},`))).toBe(false);
    expect(pass2cClipRects.some((g) => g.startsWith(`rect(${(fracOriginX + 2 * fracTileSize).toFixed(1)},${(fracOriginY + 6 * fracTileSize).toFixed(1)},`))).toBe(false);
    expect(pass2cClipRects.some((g) => g.startsWith(`rect(${(fracOriginX + 4 * fracTileSize).toFixed(1)},${(fracOriginY + 3 * fracTileSize).toFixed(1)},`))).toBe(false);
    // Both fractional beacons must be painted strictly inside the Pass 2c clip block (before Pass 3).
    const pass2cOps = fracRec.ops.slice(pass2cClipIdx + 1, pass3WalkClipIdx);
    expect(pass2cOps.filter((o) => o.op === 'fill' && o.style === PALETTE.textPrimary)).toHaveLength(2);

    // 1c. Stable phaseIndex: hiding lantern #0 in fog must NOT snap lantern #1's Pass 2c bob/breath OR Pass 3 light-pool phase!
    const bothVisibleRec = createRecordingCtx();
    const firstHiddenRec = createRecordingCtx();
    const singleAsIndex0Rec = createRecordingCtx();
    drawDungeonViewport(
      bothVisibleRec.ctx,
      buildCleanRuleView(3, {
        patrolLanterns: [
          { x: 2, y: 2, lightRadius: 3 },
          { x: 5, y: 3, lightRadius: 3 },
        ],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.73,
      { skipPlayerToken: true },
    );
    drawDungeonViewport(
      firstHiddenRec.ctx,
      buildCleanRuleView(3, {
        patrolLanterns: [
          { x: 1, y: 1, lightRadius: 3 }, // hidden in fog
          { x: 5, y: 3, lightRadius: 3 }, // still source index 1!
        ],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.73,
      { skipPlayerToken: true },
    );
    drawDungeonViewport(
      singleAsIndex0Rec.ctx,
      buildCleanRuleView(3, {
        patrolLanterns: [
          { x: 5, y: 3, lightRadius: 3 }, // negative control: same position at source index 0
        ],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.73,
      { skipPlayerToken: true },
    );

    const extractLanternPhaseSignature = (rec: RecordingCtxHandle) => {
      const sparkArcs: string[] = [];
      const auraAlphas: number[] = [];
      const lighterPoolArcs: string[] = [];
      const lighterPoolStyles: string[] = [];
      for (let idx = 0; idx < rec.ops.length; idx += 1) {
        const op = rec.ops[idx]!;
        if (op.op === 'fill' && op.style === PALETTE.textPrimary && idx > 0 && rec.ops[idx - 1]!.op === 'arc') {
          sparkArcs.push(rec.ops[idx - 1]!.geometry);
        }
        if (
          op.op === 'fill' &&
          op.style === PALETTE.amberPrimary &&
          op.alpha !== undefined &&
          op.alpha < 1
        ) {
          auraAlphas.push(op.alpha);
        }
        if (op.op === 'fill' && op.compositeOp === 'lighter' && idx > 0 && rec.ops[idx - 1]!.op === 'arc') {
          lighterPoolArcs.push(rec.ops[idx - 1]!.geometry);
          lighterPoolStyles.push(op.style ?? '');
        }
      }
      return { sparkArcs, auraAlphas, lighterPoolArcs, lighterPoolStyles };
    };

    const sigBoth = extractLanternPhaseSignature(bothVisibleRec);
    const sigFirstHidden = extractLanternPhaseSignature(firstHiddenRec);
    const sigSingle0 = extractLanternPhaseSignature(singleAsIndex0Rec);

    expect(sigBoth.sparkArcs).toHaveLength(2);
    expect(sigFirstHidden.sparkArcs).toHaveLength(1);
    expect(sigSingle0.sparkArcs).toHaveLength(1);
    expect(sigBoth.auraAlphas).toHaveLength(2);
    expect(sigFirstHidden.auraAlphas).toHaveLength(1);
    expect(sigSingle0.auraAlphas).toHaveLength(1);
    // Direct-mode Pass 3 renders walkable clip first (N lanterns), then wall clip (N lanterns)
    expect(sigBoth.lighterPoolArcs).toHaveLength(4);
    expect(sigFirstHidden.lighterPoolArcs).toHaveLength(2);
    expect(sigSingle0.lighterPoolArcs).toHaveLength(2);

    // Lantern #1 in firstHidden (entry 0) MUST exactly match Lantern #1 in bothVisible (entry 1) in BOTH Pass 2c & Pass 3!
    expect(sigFirstHidden.sparkArcs[0]).toBe(sigBoth.sparkArcs[1]);
    expect(sigFirstHidden.auraAlphas[0]).toBeCloseTo(sigBoth.auraAlphas[1]!, 6);
    expect(sigFirstHidden.lighterPoolArcs[0]).toBe(sigBoth.lighterPoolArcs[1]);
    expect(sigFirstHidden.lighterPoolStyles[0]).toBe(sigBoth.lighterPoolStyles[1]);
    // Negative control: same position at source index 0 produces measurably different bob, breath, and Pass-3 pool!
    expect(sigSingle0.sparkArcs[0]).not.toBe(sigFirstHidden.sparkArcs[0]);
    expect(sigSingle0.auraAlphas[0]).not.toBeCloseTo(sigFirstHidden.auraAlphas[0]!, 4);
    expect(sigSingle0.lighterPoolArcs[0]).not.toBe(sigFirstHidden.lighterPoolArcs[0]);
    expect(sigSingle0.lighterPoolStyles[0]).not.toBe(sigFirstHidden.lighterPoolStyles[0]);

    // 2. Visible walkable patrol lantern emits octagonal bronze beacon + Pass-3 light pools (walkable 1.0x + wall 0.34x)
    // EVEN when activeLanternCells is empty and player is off-grid/hidden!
    const visRec = createRecordingCtx();
    drawDungeonViewport(
      visRec.ctx,
      buildCleanRuleView(3, {
        patrolLanterns: [{ x: 3, y: 3, lightRadius: 3 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(visRec.getSaveDepth()).toBe(0);
    expect(visRec.ctx.globalAlpha).toBe(1);
    expect(visRec.ops.length).toBeGreaterThan(baselineRec.ops.length);
    // Octagonal bronze frame + amber filigree + warm ember core tokens present
    expect(visRec.ops.some((o) => o.op === 'stroke' && o.style === p3.wallTrimStrong)).toBe(true);
    expect(visRec.ops.some((o) => o.op === 'stroke' && o.style === PALETTE.amberPrimary)).toBe(true);
    expect(visRec.ops.some((o) => o.op === 'fill' && o.style === PALETTE.amberBright)).toBe(true);
    expect(visRec.ops.some((o) => o.op === 'fill' && o.style === PALETTE.textPrimary)).toBe(true);
    // Pass 3 additive light pools entered for BOTH walkable and wall clip passes (2 lighter fills in direct mode)
    const lighterPools = visRec.ops.filter((o) => o.compositeOp === 'lighter' && o.op === 'fill');
    expect(lighterPools).toHaveLength(2);

    // Also verify when player stands on a hidden tile (showPlayerLight === false): patrol lantern still lights Pass 3!
    const hiddenPlayerRec = createRecordingCtx();
    drawDungeonViewport(
      hiddenPlayerRec.ctx,
      buildCleanRuleView(3, {
        playerX: 1,
        playerY: 1, // hidden cell
        patrolLanterns: [{ x: 3, y: 3, lightRadius: 3 }],
      }),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      { skipPlayerToken: true },
    );
    expect(hiddenPlayerRec.getSaveDepth()).toBe(0);
    expect(hiddenPlayerRec.ops.filter((o) => o.compositeOp === 'lighter' && o.op === 'fill')).toHaveLength(2);

    // 3. Clamp lightRadius cleanly: negative -> 1, >6 -> 6, NaN/undefined -> 3.
    const rNeg = createRecordingCtx();
    const rOne = createRecordingCtx();
    const rHuge = createRecordingCtx();
    const rSix = createRecordingCtx();
    const rNaN = createRecordingCtx();
    const rDef = createRecordingCtx();
    const rThree = createRecordingCtx();
    drawDungeonViewport(rNeg.ctx, buildCleanRuleView(3, { patrolLanterns: [{ x: 3, y: 3, lightRadius: -5 }] }), VIEWPORT.width, VIEWPORT.height, 0.25, { skipPlayerToken: true });
    drawDungeonViewport(rOne.ctx, buildCleanRuleView(3, { patrolLanterns: [{ x: 3, y: 3, lightRadius: 1 }] }), VIEWPORT.width, VIEWPORT.height, 0.25, { skipPlayerToken: true });
    drawDungeonViewport(rHuge.ctx, buildCleanRuleView(3, { patrolLanterns: [{ x: 3, y: 3, lightRadius: 42 }] }), VIEWPORT.width, VIEWPORT.height, 0.25, { skipPlayerToken: true });
    drawDungeonViewport(rSix.ctx, buildCleanRuleView(3, { patrolLanterns: [{ x: 3, y: 3, lightRadius: 6 }] }), VIEWPORT.width, VIEWPORT.height, 0.25, { skipPlayerToken: true });
    drawDungeonViewport(rNaN.ctx, buildCleanRuleView(3, { patrolLanterns: [{ x: 3, y: 3, lightRadius: Number.NaN }] }), VIEWPORT.width, VIEWPORT.height, 0.25, { skipPlayerToken: true });
    drawDungeonViewport(rDef.ctx, buildCleanRuleView(3, { patrolLanterns: [{ x: 3, y: 3 }] }), VIEWPORT.width, VIEWPORT.height, 0.25, { skipPlayerToken: true });
    drawDungeonViewport(rThree.ctx, buildCleanRuleView(3, { patrolLanterns: [{ x: 3, y: 3, lightRadius: 3 }] }), VIEWPORT.width, VIEWPORT.height, 0.25, { skipPlayerToken: true });
    expect(rNeg.ops).toEqual(rOne.ops);
    expect(rHuge.ops).toEqual(rSix.ops);
    expect(rNaN.ops).toEqual(rThree.ops);
    expect(rDef.ops).toEqual(rThree.ops);
    expect(rOne.ops).not.toEqual(rSix.ops);

    // 4. DOM cached path: moving patrolLanterns reuses cachedStaticDungeon with ZERO static redraws,
    // emits 0.34x restrained wall graze vs 1.0x floor pool, and causes ZERO WITH_ALPHA_CACHE churn across frames!
    activeDom = installSpyDom();
    const mainSpy = createRecordingCtx();
    drawDungeonViewport(
      mainSpy.ctx,
      buildCleanRuleView(3, { patrolLanterns: [{ x: 3, y: 3, lightRadius: 3 }] }),
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true },
    );
    const staticCanvas = activeDom.findStaticDungeonCanvas();
    expect(staticCanvas).toBeDefined();

    // Check Pass-3 light pool intensity ratio (wall graze === 0.34 * floor pool)
    const lighterImages = mainSpy.ops.filter((o) => o.op === 'drawImage' && o.compositeOp === 'lighter');
    expect(lighterImages).toHaveLength(2);
    expect(lighterImages[1]!.alpha! / lighterImages[0]!.alpha!).toBeCloseTo(0.34, 4);

    // Move lantern across multiple positions & check ZERO static redraws
    staticCanvas!.ctxHandle.reset();
    let refRgbaSet: string[] | null = null;
    const moves: readonly (readonly PatrolLanternRenderItem[])[] = [
      [{ x: 3, y: 3, lightRadius: 3 }],
      [{ x: 5, y: 3, lightRadius: 3 }],
      [
        { x: 5, y: 4, lightRadius: 4 },
        { x: 2, y: 3, lightRadius: 2 },
      ],
      [],
    ];
    const times = [0, 0.17, 0.43, 1.19] as const;
    for (let i = 0; i < times.length; i += 1) {
      const frameRec = createRecordingCtx();
      drawDungeonViewport(
        frameRec.ctx,
        buildCleanRuleView(3, { patrolLanterns: moves[i]! }),
        VIEWPORT.width,
        VIEWPORT.height,
        times[i]!,
        { skipPlayerToken: true },
      );
      expect(frameRec.getSaveDepth()).toBe(0);
      if (i < 3) {
        const rgbaSet = extractUniqueRgbaStrings(frameRec.styles);
        if (refRgbaSet === null) {
          refRgbaSet = rgbaSet;
        } else {
          expect(rgbaSet, `patrolLantern frame ${i} must NOT churn withAlpha rgba strings`).toEqual(refRgbaSet);
        }
      }
    }
    expect(staticCanvas!.ctxHandle.counts.stroke).toBe(0);
    expect(staticCanvas!.ctxHandle.counts.fill).toBe(0);
    expect(staticCanvas!.ctxHandle.counts.fillRect).toBe(0);
    expect(staticCanvas!.ctxHandle.counts.clearRect).toBe(0);
  });

  it('renders refined 5F twilight-amethyst edge vignette identically on cached offscreen and direct fallback paths while keeping 1F bit-identical', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const p5 = FLOOR_THEMES[5].palette;
    const expectedOuterR = Math.hypot(VIEWPORT.width * 0.5, VIEWPORT.height * 0.5) * 1.04;
    const expectedF1Vignette = `R(0:${withAlpha(p1.abyssBg, 0)},0.62:${withAlpha(p1.abyssBg, 0.08)},0.86:${withAlpha(p1.abyssBg, 0.34)},1:${withAlpha(p1.abyssBg, 0.62)})`;
    const expectedF5Vignette = `R(0:${withAlpha(p5.abyssBg, 0)},0.64:${withAlpha(p5.wallFace, 0.14)},0.86:${withAlpha(p5.abyssBg, 0.38)},1:${withAlpha(p5.abyssBg, 0.66)})`;

    interface RadialCapture {
      readonly x0: number;
      readonly y0: number;
      readonly r0: number;
      readonly r1: number;
    }

    // 1. Direct fallback path (no DOM)
    const directF1 = createRecordingCtx();
    const directF5 = createRecordingCtx();
    const capturedF1: RadialCapture[] = [];
    const capturedF5: RadialCapture[] = [];
    const orig1 = directF1.ctx.createRadialGradient.bind(directF1.ctx);
    const orig5 = directF5.ctx.createRadialGradient.bind(directF5.ctx);
    (directF1.ctx as unknown as { createRadialGradient: typeof orig1 }).createRadialGradient = (
      x0,
      y0,
      r0,
      x1,
      y1,
      r1,
    ) => {
      capturedF1.push({ x0, y0, r0, r1 });
      return orig1(x0, y0, r0, x1, y1, r1);
    };
    (directF5.ctx as unknown as { createRadialGradient: typeof orig5 }).createRadialGradient = (
      x0,
      y0,
      r0,
      x1,
      y1,
      r1,
    ) => {
      capturedF5.push({ x0, y0, r0, r1 });
      return orig5(x0, y0, r0, x1, y1, r1);
    };

    drawDungeonViewport(directF1.ctx, buildDungeonView(1), VIEWPORT.width, VIEWPORT.height, 0);
    drawDungeonViewport(directF5.ctx, buildDungeonView(5), VIEWPORT.width, VIEWPORT.height, 0);

    expect(directF1.styles.includes(expectedF1Vignette)).toBe(true);
    expect(directF5.styles.includes(expectedF5Vignette)).toBe(true);
    const vig1 = capturedF1.find((g) => g.r0 > 0 && g.x0 === VIEWPORT.width * 0.5 && g.y0 === VIEWPORT.height * 0.5);
    const vig5 = capturedF5.find((g) => g.r0 > 0 && g.x0 === VIEWPORT.width * 0.5 && g.y0 === VIEWPORT.height * 0.5);
    expect(vig1).toBeDefined();
    expect(vig5).toBeDefined();
    expect(vig1!.r0).toBeCloseTo(VIEWPORT.height * 0.36, 4);
    expect(vig5!.r0).toBeCloseTo(VIEWPORT.height * 0.34, 4);
    expect(vig1!.r1).toBeCloseTo(expectedOuterR, 4);
    expect(vig5!.r1).toBeCloseTo(expectedOuterR, 4);

    // 2. Cached offscreen path (DOM installed): identical stops & radii, zero backing reallocation, steady-frame 0 redraws
    activeDom = installSpyDom();
    const mainSpy = createRecordingCtx();
    drawDungeonViewport(mainSpy.ctx, buildDungeonView(1), VIEWPORT.width, VIEWPORT.height, 0);
    const vigCanvas = activeDom.findVignetteCanvas();
    expect(vigCanvas).toBeDefined();
    expect(vigCanvas!.ctxHandle.styles.includes(expectedF1Vignette)).toBe(true);

    const cachedRadii: RadialCapture[] = [];
    const origCached = vigCanvas!.ctxHandle.ctx.createRadialGradient.bind(vigCanvas!.ctxHandle.ctx);
    (vigCanvas!.ctxHandle.ctx as unknown as { createRadialGradient: typeof origCached }).createRadialGradient = (
      x0,
      y0,
      r0,
      x1,
      y1,
      r1,
    ) => {
      cachedRadii.push({ x0, y0, r0, r1 });
      return origCached(x0, y0, r0, x1, y1, r1);
    };

    vigCanvas!.ctxHandle.reset();
    drawDungeonViewport(mainSpy.ctx, buildDungeonView(5), VIEWPORT.width, VIEWPORT.height, 0.2);
    expect(vigCanvas!.getWidthSetCount()).toBe(1);
    expect(vigCanvas!.getHeightSetCount()).toBe(1);
    expect(vigCanvas!.ctxHandle.styles.includes(expectedF5Vignette)).toBe(true);
    expect(cachedRadii).toHaveLength(1);
    expect(cachedRadii[0]!.r0).toBeCloseTo(VIEWPORT.height * 0.34, 4);
    expect(cachedRadii[0]!.r1).toBeCloseTo(expectedOuterR, 4);

    // Steady 5F frame -> 0 vignette redraws
    vigCanvas!.ctxHandle.reset();
    drawDungeonViewport(mainSpy.ctx, buildDungeonView(5), VIEWPORT.width, VIEWPORT.height, 0.5);
    expect(vigCanvas!.ctxHandle.counts.fillRect).toBe(0);
    expect(vigCanvas!.ctxHandle.counts.clearRect).toBe(0);

    // Transition back 5F -> 1F -> restores exact 1F vignette
    vigCanvas!.ctxHandle.reset();
    drawDungeonViewport(mainSpy.ctx, buildDungeonView(1), VIEWPORT.width, VIEWPORT.height, 0.8);
    expect(vigCanvas!.ctxHandle.styles.includes(expectedF1Vignette)).toBe(true);

    // 3. 3F & 4F backward compatibility: retain standard 0.36 / [0, 0.08, 0.34, 0.62] abyssBg curve in both cached & direct paths.
    for (const f of [3, 4] as const) {
      const pf = FLOOR_THEMES[f].palette;
      const expectedStd = `R(0:${withAlpha(pf.abyssBg, 0)},0.62:${withAlpha(pf.abyssBg, 0.08)},0.86:${withAlpha(pf.abyssBg, 0.34)},1:${withAlpha(pf.abyssBg, 0.62)})`;
      cachedRadii.length = 0;
      vigCanvas!.ctxHandle.reset();
      drawDungeonViewport(mainSpy.ctx, buildDungeonView(f), VIEWPORT.width, VIEWPORT.height, 1.0);
      expect(vigCanvas!.ctxHandle.styles.includes(expectedStd), `${f}F cached vignette must keep standard curve`).toBe(true);
      expect(cachedRadii).toHaveLength(1);
      expect(cachedRadii[0]!.r0).toBeCloseTo(VIEWPORT.height * 0.36, 4);
    }

    // Restore DOM before verifying direct (non-DOM) fallback path for 3F & 4F
    disposeTileCaches();
    activeDom.restore();
    activeDom = null;
    for (const f of [3, 4] as const) {
      const pf = FLOOR_THEMES[f].palette;
      const expectedStd = `R(0:${withAlpha(pf.abyssBg, 0)},0.62:${withAlpha(pf.abyssBg, 0.08)},0.86:${withAlpha(pf.abyssBg, 0.34)},1:${withAlpha(pf.abyssBg, 0.62)})`;
      const directF = createRecordingCtx();
      const directRadii: RadialCapture[] = [];
      const origF = directF.ctx.createRadialGradient.bind(directF.ctx);
      (directF.ctx as unknown as { createRadialGradient: typeof origF }).createRadialGradient = (
        x0,
        y0,
        r0,
        x1,
        y1,
        r1,
      ) => {
        directRadii.push({ x0, y0, r0, r1 });
        return origF(x0, y0, r0, x1, y1, r1);
      };
      drawDungeonViewport(directF.ctx, buildDungeonView(f), VIEWPORT.width, VIEWPORT.height, 0);
      expect(directF.styles.includes(expectedStd), `${f}F direct vignette must keep standard curve`).toBe(true);
      const vigF = directRadii.find((g) => g.r0 > 0 && g.x0 === VIEWPORT.width * 0.5 && g.y0 === VIEWPORT.height * 0.5);
      expect(vigF).toBeDefined();
      expect(vigF!.r0).toBeCloseTo(VIEWPORT.height * 0.36, 4);
    }
  });

  it('guards 2F floorBase-vs-abyssBg legibility and 3F wallTrimStrong focal-anchor desaturation', () => {
    // 2F floorBase vs abyssBg must stay clearly separated (>= 16 RGB distance) so explored corridors never melt into void.
    const p2 = FLOOR_THEMES[2].palette;
    const f2Floor = hexToRgb(p2.floorBase);
    const f2Abyss = hexToRgb(p2.abyssBg);
    const f2Sep = Math.hypot(f2Floor.r - f2Abyss.r, f2Floor.g - f2Abyss.g, f2Floor.b - f2Abyss.b);
    expect(f2Sep).toBeGreaterThanOrEqual(16);

    // 3F wallTrimStrong must stay desaturated weathered bronze-stone (HSV Sat <= 0.40) so it never competes with amberPrimary (65% sat).
    const p3Trim = hexToRgb(FLOOR_THEMES[3].palette.wallTrimStrong);
    const maxC = Math.max(p3Trim.r, p3Trim.g, p3Trim.b);
    const minC = Math.min(p3Trim.r, p3Trim.g, p3Trim.b);
    const hsvSat = maxC === 0 ? 0 : (maxC - minC) / maxC;
    expect(hsvSat).toBeLessThanOrEqual(0.4);
  });

  it('guards static-cache isolation & zero dynamic withAlpha float churn in src/render/tiles.ts', () => {
    const tilesSrc = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8');

    // computeDungeonStaticSignature & packCellState must NEVER hash dynamic floor-rule overlays
    const sigStart = tilesSrc.indexOf('function computeDungeonStaticSignature(');
    const sigEnd = tilesSrc.indexOf('\ninterface StaticDungeonCache', sigStart);
    expect(sigStart).toBeGreaterThan(-1);
    expect(sigEnd).toBeGreaterThan(sigStart);
    const sigBody = tilesSrc.slice(sigStart, sigEnd);
    expect(sigBody).not.toContain('corrodeTide');
    expect(sigBody).not.toContain('patrolLanterns');

    const packStart = tilesSrc.indexOf('function packCellState(');
    const packEnd = tilesSrc.indexOf('\ninterface DungeonStaticSignature', packStart);
    expect(packStart).toBeGreaterThan(-1);
    expect(packEnd).toBeGreaterThan(packStart);
    const packBody = tilesSrc.slice(packStart, packEnd);
    expect(packBody).not.toContain('corrodeTide');
    expect(packBody).not.toContain('patrolLanterns');

    // New dynamic pass helpers must NEVER pass continuous animation terms into withAlpha(...)
    const tideStart = tilesSrc.indexOf('function drawCorrodeTideOverlay(');
    const lightStart = tilesSrc.indexOf('function drawLightPoolsForClip(', tideStart);
    expect(tideStart).toBeGreaterThan(-1);
    expect(lightStart).toBeGreaterThan(tideStart);
    const dynamicHelpers = tilesSrc.slice(tideStart, lightStart);
    expect(dynamicHelpers).not.toMatch(/withAlpha\([^)]*(?:pulse|breath|Math\.sin|bob)/);
    expect(tilesSrc).toContain('SCRATCH_VISIBLE_PATROL_LANTERNS');
  });

  it('emits smooth Pass-3 lighter pools from off-screen visible walkable 3F patrol lanterns while blocking off-screen hidden/explored/wall leaks', () => {
    const buildWide3FView = (
      overrideTarget?: { readonly x: number; readonly y: number; readonly patch: Partial<DungeonRenderCell> },
      patrolLanterns?: readonly PatrolLanternRenderItem[],
      extraCells?: readonly DungeonRenderCell[],
    ): DungeonRenderView => {
      const width = 40;
      const height = 20;
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const isWall =
            x === 0 || y === 0 || x === width - 1 || y === height - 1 || (x === 8 && y === 10);
          const base: DungeonRenderCell = {
            x,
            y,
            walkable: !isWall,
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
          };
          if (overrideTarget !== undefined && x === overrideTarget.x && y === overrideTarget.y) {
            cells.push({ ...base, ...overrideTarget.patch });
          } else {
            cells.push(base);
          }
        }
      }
      if (extraCells !== undefined) {
        cells.push(...extraCells);
      }
      return {
        floor: 3,
        width,
        height,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
        ...(patrolLanterns !== undefined ? { patrolLanterns } : {}),
      };
    };

    const vpOpts = { skipPlayerToken: true, cameraX: 20, cameraY: 10 } as const;

    // 1. Direct fallback mode (pad = 0): tileSize = 48, originX = -344 -> gx = 6 sits at tx = -56 (tx + 48 = -8 <= 0, 1 tile off-screen!).
    const baseDirect = createRecordingCtx();
    drawDungeonViewport(baseDirect.ctx, buildWide3FView(), VIEWPORT.width, VIEWPORT.height, 0.25, vpOpts);
    expect(baseDirect.getSaveDepth()).toBe(0);
    expect(baseDirect.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);

    // Visible walkable patrol lantern 1 tile off-screen MUST emit Pass-3 lighter pools onto adjacent on-screen visible tiles
    // WITHOUT wasting Pass-2c off-screen beacon geometry (bronze octagon / ember core).
    const p3 = FLOOR_THEMES[3].palette;
    const offscreenVisDirect = createRecordingCtx();
    drawDungeonViewport(
      offscreenVisDirect.ctx,
      buildWide3FView(undefined, [{ x: 6, y: 10, lightRadius: 3 }]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      vpOpts,
    );
    expect(offscreenVisDirect.getSaveDepth()).toBe(0);
    expect(offscreenVisDirect.ctx.globalAlpha).toBe(1);
    const directLighter = offscreenVisDirect.ops.filter((o) => o.compositeOp === 'lighter' && o.op === 'fill');
    expect(directLighter.length).toBeGreaterThanOrEqual(2); // walkable 1.0x + wall 0.34x
    expect(
      offscreenVisDirect.ops.some((o) => o.op === 'stroke' && o.style === p3.wallTrimStrong && o.compositeOp === 'source-over'),
      'fully off-screen lantern at x=6 (lcx=-32) must skip wasted Pass-2c bronze beacon strokes',
    ).toBe(false);

    // Sub-tile gliding patrol lantern crossing the left viewport edge (x = 6.5 -> lcx = -8, aura reaches x = +9.5 inside on-screen tile gx = 7)
    // MUST render both Pass-2c clipped beacon geometry AND Pass-3 lighter pools!
    const edgeGlideRec = createRecordingCtx();
    drawDungeonViewport(
      edgeGlideRec.ctx,
      buildWide3FView(undefined, [{ x: 6.5, y: 10, lightRadius: 3 }]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      vpOpts,
    );
    expect(edgeGlideRec.getSaveDepth()).toBe(0);
    expect(edgeGlideRec.ops.some((o) => o.op === 'fill' && o.style === PALETTE.amberBright)).toBe(true);
    expect(edgeGlideRec.ops.filter((o) => o.compositeOp === 'lighter' && o.op === 'fill').length).toBeGreaterThanOrEqual(2);

    // Off-screen visible walkable lantern with ONLY visible walls on screen (visibleWalkableCells.length === 0, visibleWallCells.length > 0):
    // Pass 2c skips cleanly while Pass 3 still grazes visible on-screen walls with 0.34x warm light!
    const wallOnlyView: DungeonRenderView = {
      ...buildWide3FView(undefined, [{ x: 6, y: 10, lightRadius: 3 }]),
      cells: buildWide3FView().cells.map((c) => {
        if (c.x === 6 && c.y === 10) return { ...c, walkable: true, fog: 'visible' as const };
        if (c.x === 8 && c.y === 10) return { ...c, walkable: false, fog: 'visible' as const };
        return { ...c, fog: 'hidden' as const };
      }),
    };
    const wallOnlyRec = createRecordingCtx();
    drawDungeonViewport(wallOnlyRec.ctx, wallOnlyView, VIEWPORT.width, VIEWPORT.height, 0.25, vpOpts);
    expect(wallOnlyRec.getSaveDepth()).toBe(0);
    expect(wallOnlyRec.ops.filter((o) => o.compositeOp === 'lighter' && o.op === 'fill')).toHaveLength(1);
    expect(wallOnlyRec.ops.some((o) => o.op === 'fill' && o.style === PALETTE.amberBright)).toBe(false);

    // Off-screen hidden, explored, or wall cells at the exact same coordinate (6,10) MUST emit ZERO extra ops!
    for (const patch of [
      { fog: 'hidden' as const },
      { fog: 'explored' as const },
      { walkable: false },
    ]) {
      const refRec = createRecordingCtx();
      const testRec = createRecordingCtx();
      drawDungeonViewport(
        refRec.ctx,
        buildWide3FView({ x: 6, y: 10, patch }),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        vpOpts,
      );
      drawDungeonViewport(
        testRec.ctx,
        buildWide3FView({ x: 6, y: 10, patch }, [{ x: 6, y: 10, lightRadius: 4 }]),
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        vpOpts,
      );
      expect(testRec.getSaveDepth()).toBe(0);
      expect(testRec.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);
      expect(testRec.ops).toEqual(refRec.ops);
    }

    // Far off-screen visible walkable lantern outside cullMargin (tileSize * (radius * 0.72 + 1)) is culled cleanly.
    const farCulledRec = createRecordingCtx();
    drawDungeonViewport(
      farCulledRec.ctx,
      buildWide3FView(undefined, [{ x: 1, y: 10, lightRadius: 2 }]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      vpOpts,
    );
    expect(farCulledRec.getSaveDepth()).toBe(0);
    expect(farCulledRec.ops).toEqual(baseDirect.ops);

    // Non-grid fallback (!validGrid via extra OOB cell) also finds off-screen visible walkable lantern & blocks hidden/wall leaks.
    const oobCell: DungeonRenderCell = { x: -1, y: -1, walkable: false, fog: 'hidden', marker: 'none', hasLantern: false };
    const nonGridVis = createRecordingCtx();
    drawDungeonViewport(
      nonGridVis.ctx,
      buildWide3FView(undefined, [{ x: 6, y: 10, lightRadius: 3 }], [oobCell]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      vpOpts,
    );
    expect(nonGridVis.getSaveDepth()).toBe(0);
    expect(nonGridVis.ops.filter((o) => o.compositeOp === 'lighter' && o.op === 'fill').length).toBeGreaterThanOrEqual(2);

    const nonGridHidden = createRecordingCtx();
    drawDungeonViewport(
      nonGridHidden.ctx,
      buildWide3FView({ x: 6, y: 10, patch: { fog: 'hidden' } }, [{ x: 6, y: 10, lightRadius: 3 }], [oobCell]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      vpOpts,
    );
    expect(nonGridHidden.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);

    // 2. Cached DOM path: gx = 4 sits outside even the 2*tileSize static buffer pad (tx + 48 = -104 < -96),
    // yet inside cullMargin for lightRadius=4 (186.24px) -> emits Pass-3 lighter drawImage pools with 0 static redraws
    // AND 0 wasted Pass-2c beacon ops!
    activeDom = installSpyDom();
    const cachedMain = createRecordingCtx();
    drawDungeonViewport(cachedMain.ctx, buildWide3FView(), VIEWPORT.width, VIEWPORT.height, 0.1, vpOpts);
    const staticCanvas = activeDom.findStaticDungeonCanvas()!;
    expect(staticCanvas).toBeDefined();

    staticCanvas.ctxHandle.reset();
    cachedMain.reset();
    drawDungeonViewport(
      cachedMain.ctx,
      buildWide3FView(undefined, [{ x: 4, y: 10, lightRadius: 4 }]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.25,
      vpOpts,
    );
    expect(cachedMain.getSaveDepth()).toBe(0);
    expect(cachedMain.ops.filter((o) => o.op === 'drawImage' && o.compositeOp === 'lighter')).toHaveLength(2);
    expect(cachedMain.ops.some((o) => o.op === 'fill' && o.style === PALETTE.amberBright)).toBe(false);
    expect(staticCanvas.ctxHandle.counts.stroke).toBe(0);
    expect(staticCanvas.ctxHandle.counts.fillRect).toBe(0);

    // 3. Incremental static patch path: changing off-screen cell (4,10) hidden -> visible -> explored updates activeGridCells O(1) lookup immediately!
    cachedMain.reset();
    drawDungeonViewport(
      cachedMain.ctx,
      buildWide3FView({ x: 4, y: 10, patch: { fog: 'hidden' } }, [{ x: 4, y: 10, lightRadius: 4 }]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.3,
      vpOpts,
    );
    expect(cachedMain.getSaveDepth()).toBe(0);
    expect(cachedMain.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);

    cachedMain.reset();
    drawDungeonViewport(
      cachedMain.ctx,
      buildWide3FView({ x: 4, y: 10, patch: { fog: 'visible' } }, [{ x: 4, y: 10, lightRadius: 4 }]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.35,
      vpOpts,
    );
    expect(cachedMain.getSaveDepth()).toBe(0);
    expect(cachedMain.ops.filter((o) => o.op === 'drawImage' && o.compositeOp === 'lighter')).toHaveLength(2);

    cachedMain.reset();
    drawDungeonViewport(
      cachedMain.ctx,
      buildWide3FView({ x: 4, y: 10, patch: { fog: 'explored' } }, [{ x: 4, y: 10, lightRadius: 4 }]),
      VIEWPORT.width,
      VIEWPORT.height,
      0.4,
      vpOpts,
    );
    expect(cachedMain.getSaveDepth()).toBe(0);
    expect(cachedMain.ops.some((o) => o.compositeOp === 'lighter')).toBe(false);
  });

  it('layers ALL floor room seals strictly ABOVE 4F corrodeTide overlays (terrain -> corrodeTide -> seals) with zero static redraws or WITH_ALPHA_CACHE churn', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const width = 10;
    const height = 8;
    const total = width * height;
    const floodedMask = new Array<boolean>(total).fill(false);
    floodedMask[3 * width + 3] = true; // flooded relic (static seal)
    floodedMask[3 * width + 5] = true; // flooded encounter (static seal)
    floodedMask[4 * width + 4] = true; // flooded vault (static seal)
    floodedMask[4 * width + 6] = true; // flooded exit (animated seal -> Pass 2b only, no double-draw)
    floodedMask[5 * width + 3] = true; // flooded boss (animated seal -> Pass 2b only, no double-draw)
    floodedMask[5 * width + 4] = true; // flooded altar (static seal)
    floodedMask[5 * width + 5] = true; // flooded entrance (static seal)

    const buildFloodedSealsView = (
      phase: 'calm' | 'warning' | 'surge',
      includeAnimated = true,
    ): DungeonRenderView => {
      const base = buildCleanRuleView(4, { corrodeTide: { phase, floodedMask } });
      return {
        ...base,
        cells: base.cells.map((c) => {
          if (c.x === 3 && c.y === 3) return { ...c, marker: 'relic' };
          if (c.x === 5 && c.y === 3) return { ...c, marker: 'encounter' };
          if (c.x === 4 && c.y === 4) return { ...c, marker: 'vault' };
          if (includeAnimated && c.x === 6 && c.y === 4) return { ...c, marker: 'exit' };
          if (includeAnimated && c.x === 3 && c.y === 5) return { ...c, marker: 'boss' };
          if (c.x === 4 && c.y === 5) return { ...c, marker: 'altar' };
          if (c.x === 5 && c.y === 5) return { ...c, marker: 'entrance' };
          if (c.x === 6 && c.y === 5) return { ...c, marker: 'sanctuary' }; // dry static seal -> NOT redrawn after tide
          return c;
        }),
      };
    };

    const tideStylesByPhase: Readonly<Record<'calm' | 'warning' | 'surge', readonly string[]>> = {
      calm: [withAlpha(p4.accentMid, 0.62)],
      warning: [p4.accentMid, p4.accentBright],
      surge: [withAlpha(p4.accentMid, 0.2), withAlpha(p4.accentBright, 0.82), p4.accentBright],
    };

    // 1. Direct fallback mode: for every phase, flooded static seals (relic, encounter, vault, altar, entrance)
    // AND animated seals (exit, boss) MUST appear strictly AFTER the last corrodeTide overlay op!
    for (const phase of ['calm', 'warning', 'surge'] as const) {
      const rec = createRecordingCtx();
      drawDungeonViewport(rec.ctx, buildFloodedSealsView(phase), VIEWPORT.width, VIEWPORT.height, 0.35, {
        skipPlayerToken: true,
      });
      expect(rec.getSaveDepth()).toBe(0);
      expect(rec.ctx.globalAlpha).toBe(1);

      const phaseTideStyles = tideStylesByPhase[phase];
      let lastTideIdx = -1;
      for (let i = 0; i < rec.ops.length; i += 1) {
        const op = rec.ops[i]!;
        if ((op.op === 'fill' || op.op === 'stroke') && op.style !== undefined && phaseTideStyles.includes(op.style)) {
          lastTideIdx = i;
        }
      }
      expect(lastTideIdx, `phase=${phase}: corrodeTide ops must be present`).toBeGreaterThan(-1);

      const afterTideOps = rec.ops.slice(lastTideIdx + 1);
      expect(
        afterTideOps.some((o) => o.op === 'stroke' && o.style === PALETTE.jadeBright),
        `phase=${phase}: flooded relic seal stroke must paint strictly AFTER corrodeTide`,
      ).toBe(true);
      expect(
        afterTideOps.some((o) => o.op === 'stroke' && o.style === PALETTE.foeOchre),
        `phase=${phase}: flooded encounter seal stroke must paint strictly AFTER corrodeTide`,
      ).toBe(true);
      expect(
        afterTideOps.some((o) => o.op === 'strokeRect' && o.style === PALETTE.amberBright),
        `phase=${phase}: flooded vault seal stroke must paint strictly AFTER corrodeTide`,
      ).toBe(true);
      expect(
        afterTideOps.some((o) => o.op === 'stroke' && o.style === PALETTE.weaknessViolet),
        `phase=${phase}: flooded altar seal stroke must paint strictly AFTER corrodeTide`,
      ).toBe(true);
      expect(
        afterTideOps.some((o) => o.op === 'stroke' && o.style === PALETTE.textPrimary),
        `phase=${phase}: flooded entrance seal stroke must paint strictly AFTER corrodeTide`,
      ).toBe(true);
      // Flooded animated 'exit' and 'boss' seals draw exactly ONCE after tide (in Pass 2b), never double-drawn!
      expect(
        afterTideOps.filter((o) => o.op === 'stroke' && o.style === PALETTE.amberBright),
        `phase=${phase}: flooded animated exit seal must render once in Pass 2b without double-draw`,
      ).toHaveLength(3); // 1 vault clasp stroke + 2 exit strokes (arch + steps)
      expect(
        afterTideOps.filter((o) => o.op === 'stroke' && o.style === PALETTE.dangerCoral),
        `phase=${phase}: flooded animated boss seal must render once in Pass 2b without double-draw`,
      ).toHaveLength(2); // hex frame + horns
      // Dry 'sanctuary' seal (allyTeal) must NOT be redundantly redrawn after corrodeTide.
      expect(
        afterTideOps.some((o) => (o.op === 'stroke' || o.op === 'fill') && o.style === PALETTE.allyTeal),
        `phase=${phase}: dry sanctuary seal must not be redrawn after corrodeTide`,
      ).toBe(false);
    }

    // 1b. Every remaining static marker type (sanctuary, trap, elite, secret) also re-stamps strictly above corrodeTide!
    for (const { marker, expectedStyle } of [
      { marker: 'sanctuary' as const, expectedStyle: PALETTE.allyTeal },
      { marker: 'trap' as const, expectedStyle: PALETTE.dangerCoral },
      { marker: 'elite' as const, expectedStyle: PALETTE.foeOchre },
      { marker: 'secret' as const, expectedStyle: PALETTE.jadeBright },
    ]) {
      const singleMask = new Array<boolean>(total).fill(false);
      singleMask[3 * width + 3] = true;
      const base = buildCleanRuleView(4, { corrodeTide: { phase: 'surge', floodedMask: singleMask } });
      const view: DungeonRenderView = {
        ...base,
        cells: base.cells.map((c) => (c.x === 3 && c.y === 3 ? { ...c, marker } : c)),
      };
      const rec = createRecordingCtx();
      drawDungeonViewport(rec.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.35, { skipPlayerToken: true });
      let lastTideIdx = -1;
      for (let i = 0; i < rec.ops.length; i += 1) {
        const op = rec.ops[i]!;
        if ((op.op === 'fill' || op.op === 'stroke') && op.style !== undefined && tideStylesByPhase.surge.includes(op.style)) {
          lastTideIdx = i;
        }
      }
      expect(lastTideIdx).toBeGreaterThan(-1);
      expect(
        rec.ops.slice(lastTideIdx + 1).some((o) => (o.op === 'stroke' || o.op === 'fill') && o.style === expectedStyle),
        `flooded ${marker} seal must paint strictly AFTER surge corrodeTide`,
      ).toBe(true);
    }

    // 2. Cached DOM mode: static canvas blit -> corrodeTide -> flooded non-animated seals, zero static redraws & zero WITH_ALPHA_CACHE churn!
    activeDom = installSpyDom();
    const mainSpy = createRecordingCtx();
    drawDungeonViewport(mainSpy.ctx, buildFloodedSealsView('calm', false), VIEWPORT.width, VIEWPORT.height, 0.1, {
      skipPlayerToken: true,
    });
    const staticCanvas = activeDom.findStaticDungeonCanvas()!;
    expect(staticCanvas).toBeDefined();

    staticCanvas.ctxHandle.reset();
    let refRgba: string[] | null = null;
    for (const sampleT of [0.1, 0.33, 0.77, 1.41] as const) {
      mainSpy.reset();
      drawDungeonViewport(mainSpy.ctx, buildFloodedSealsView('surge', false), VIEWPORT.width, VIEWPORT.height, sampleT, {
        skipPlayerToken: true,
      });
      expect(mainSpy.getSaveDepth()).toBe(0);
      expect(mainSpy.ctx.globalAlpha).toBe(1);

      const surgeTideStyles = tideStylesByPhase.surge;
      let lastTideIdx = -1;
      for (let i = 0; i < mainSpy.ops.length; i += 1) {
        const op = mainSpy.ops[i]!;
        if ((op.op === 'fill' || op.op === 'stroke') && op.style !== undefined && surgeTideStyles.includes(op.style)) {
          lastTideIdx = i;
        }
      }
      expect(lastTideIdx).toBeGreaterThan(-1);
      const afterTide = mainSpy.ops.slice(lastTideIdx + 1);
      expect(afterTide.some((o) => o.op === 'stroke' && o.style === PALETTE.jadeBright)).toBe(true);
      expect(afterTide.some((o) => o.op === 'stroke' && o.style === PALETTE.foeOchre)).toBe(true);
      expect(afterTide.some((o) => o.op === 'strokeRect' && o.style === PALETTE.amberBright)).toBe(true);

      const rgba = extractUniqueRgbaStrings(mainSpy.styles);
      if (refRgba === null) refRgba = rgba;
      else expect(rgba).toEqual(refRgba);
    }
    expect(staticCanvas.ctxHandle.counts.stroke).toBe(0);
    expect(staticCanvas.ctxHandle.counts.fillRect).toBe(0);
  });

  it('draws explored-fog room seals AFTER the 0.50 abyssBg veil at 0.78 alpha and clears >= 3.5:1 contrast across all 5 floors (Normal + Machado P/D/T CVD)', () => {
    const allExploredMarkers: readonly { readonly marker: Exclude<RoomMarker, 'none'>; readonly primaryColor: string }[] = [
      { marker: 'entrance', primaryColor: PALETTE.textPrimary },
      { marker: 'encounter', primaryColor: PALETTE.foeOchre },
      { marker: 'relic', primaryColor: PALETTE.jadeBright },
      { marker: 'sanctuary', primaryColor: PALETTE.allyTeal },
      { marker: 'exit', primaryColor: PALETTE.amberBright },
      { marker: 'boss', primaryColor: PALETTE.dangerCoral },
      { marker: 'vault', primaryColor: PALETTE.amberBright },
      { marker: 'trap', primaryColor: PALETTE.dangerCoral },
      { marker: 'altar', primaryColor: PALETTE.weaknessViolet },
      { marker: 'elite', primaryColor: PALETTE.foeOchre },
      { marker: 'secret', primaryColor: PALETTE.jadeBright },
    ];

    for (const floor of [1, 2, 3, 4, 5] as const) {
      const p = FLOOR_THEMES[floor].palette;
      const veilStyle = withAlpha(p.abyssBg, 0.5);

      for (const { marker, primaryColor } of allExploredMarkers) {
        const rec = createRecordingCtx();
        drawDungeonTile(
          rec.ctx,
          { floor, gridX: 3, gridY: 3, walkable: true, fog: 'explored', marker, hasLantern: false },
          0,
          0,
          48,
          0.5,
        );
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.globalAlpha).toBe(1);

        const veilIdx = rec.ops.findIndex(
          (o) => o.op === 'fillRect' && o.geometry === 'fillRect(0.0,0.0,48.0,48.0)' && o.style === veilStyle,
        );
        expect(veilIdx, `${floor}F explored ${marker}: 0.50 abyssBg veil fillRect missing`).toBeGreaterThan(-1);

        const markerOpIdx = rec.ops.findIndex(
          (o) => (o.op === 'stroke' || o.op === 'strokeRect' || o.op === 'fill') && o.style === primaryColor,
        );
        expect(markerOpIdx, `${floor}F explored ${marker}: primary emblem op (${primaryColor}) missing`).toBeGreaterThan(-1);
        expect(
          veilIdx,
          `${floor}F explored ${marker}: 0.50 veil (${veilIdx}) must paint strictly BEFORE room marker (${markerOpIdx})`,
        ).toBeLessThan(markerOpIdx);

        // Every emblem stroke/fill after the veil must draw at 0.78 globalAlpha (zero WITH_ALPHA_CACHE churn).
        const markerOps = rec.ops
          .slice(veilIdx + 1)
          .filter((o) => (o.op === 'stroke' || o.op === 'strokeRect' || o.op === 'fill') && o.style === primaryColor);
        expect(markerOps.length).toBeGreaterThan(0);
        for (const op of markerOps) {
          expect(op.alpha, `${floor}F explored ${marker} alpha`).toBeCloseTo(0.78, 5);
        }
      }

      // Explored tile with BOTH lantern sconce AND room marker: sconce draws BEFORE 0.50 veil, seal draws AFTER veil at 0.78!
      const lanternAndSeal = createRecordingCtx();
      drawDungeonTile(
        lanternAndSeal.ctx,
        { floor, gridX: 3, gridY: 3, walkable: true, fog: 'explored', marker: 'sanctuary', hasLantern: true },
        0,
        0,
        48,
        0.5,
      );
      expect(lanternAndSeal.getSaveDepth()).toBe(0);
      const lsVeilIdx = lanternAndSeal.ops.findIndex(
        (o) => o.op === 'fillRect' && o.geometry === 'fillRect(0.0,0.0,48.0,48.0)' && o.style === veilStyle,
      );
      const sconceCoreIdx = lanternAndSeal.ops.findIndex(
        (o) => o.op === 'fill' && o.style === p.lanternCoreMuted,
      );
      const sealStarIdx = lanternAndSeal.ops.findIndex(
        (o) => o.op === 'fill' && o.style === PALETTE.allyTeal,
      );
      expect(sconceCoreIdx).toBeGreaterThan(-1);
      expect(sconceCoreIdx).toBeLessThan(lsVeilIdx);
      expect(lsVeilIdx).toBeLessThan(sealStarIdx);
      expect(lanternAndSeal.ops[sealStarIdx]!.alpha).toBeCloseTo(0.78, 5);

      // Explored tile WITHOUT a marker ends directly with the 0.50 veil fillRect (no extra seal ops).
      const plainExp = createRecordingCtx();
      drawDungeonTile(
        plainExp.ctx,
        { floor, gridX: 3, gridY: 3, walkable: true, fog: 'explored', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0.5,
      );
      expect(plainExp.getSaveDepth()).toBe(0);
      const lastPaint = [...plainExp.ops]
        .reverse()
        .find((o) => o.op === 'fillRect' || o.op === 'stroke' || o.op === 'fill' || o.op === 'strokeRect');
      expect(lastPaint?.op).toBe('fillRect');
      expect(lastPaint?.style).toBe(veilStyle);
    }

    // Floor 1 backward compatibility: floor: undefined === floor: 1 byte-identical on explored tiles with seals!
    const fUndef = createRecordingCtx();
    const fOne = createRecordingCtx();
    drawDungeonTile(fUndef.ctx, { gridX: 3, gridY: 3, walkable: true, fog: 'explored', marker: 'boss', hasLantern: false }, 0, 0, 48, 0.5);
    drawDungeonTile(fOne.ctx, { floor: 1, gridX: 3, gridY: 3, walkable: true, fog: 'explored', marker: 'boss', hasLantern: false }, 0, 0, 48, 0.5);
    expect(fUndef.ops).toEqual(fOne.ops);

    // Mathematical contrast guard: ALL room marker colors composited at 0.78 alpha over 50%-dimmed explored floorWash
    // must clear >= 3.5:1 across ALL 5 floors in Normal vision AND Machado Protanopia / Deuteranopia / Tritanopia!
    const allMarkerColors = [
      ['entrance(textPrimary)', PALETTE.textPrimary],
      ['encounter/elite(foeOchre)', PALETTE.foeOchre],
      ['relic/secret(jadeBright)', PALETTE.jadeBright],
      ['sanctuary(allyTeal)', PALETTE.allyTeal],
      ['exit/vault(amberBright)', PALETTE.amberBright],
      ['boss/trap(dangerCoral)', PALETTE.dangerCoral],
      ['bossCore(amberPrimary)', PALETTE.amberPrimary],
      ['altar(weaknessViolet)', PALETTE.weaknessViolet],
    ] as const;
    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;

    for (const floor of [1, 2, 3, 4, 5] as const) {
      const p = FLOOR_THEMES[floor].palette;
      const expWash = blendHex(p.abyssBg, p.floorWash, 0.5);
      const expWashLum = rgbLuminance(expWash.r, expWash.g, expWash.b);

      for (const [label, fgHex] of allMarkerColors) {
        const fgRgb = hexToRgb(fgHex);
        const comp = {
          r: fgRgb.r * 0.78 + expWash.r * 0.22,
          g: fgRgb.g * 0.78 + expWash.g * 0.22,
          b: fgRgb.b * 0.78 + expWash.b * 0.22,
        };
        const normalCr = lumContrastRatio(rgbLuminance(comp.r, comp.g, comp.b), expWashLum);
        expect(
          normalCr,
          `${floor}F explored 0.78 ${label} over dimmed floorWash [Normal] = ${normalCr.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(3.5);

        for (const [modeName, matrix] of cvdModes) {
          const cvdCr = lumContrastRatio(
            simulatedLuminanceRgb(comp.r, comp.g, comp.b, matrix),
            simulatedLuminanceRgb(expWash.r, expWash.g, expWash.b, matrix),
          );
          expect(
            cvdCr,
            `${floor}F explored 0.78 ${label} over dimmed floorWash [${modeName}] = ${cvdCr.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(3.5);
        }
      }
    }
  });

  it('keeps getVisualPhase and drawCorridorDepthPass zero-allocation (no template hash strings, per-tile closures, withAlpha loop calls, or inline stop arrays) while remaining deterministic', () => {
    const tilesSrc = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8');

    const phaseStart = tilesSrc.indexOf('function getVisualPhase(');
    expect(phaseStart).toBeGreaterThan(-1);
    const phaseEnd = tilesSrc.indexOf('\nfunction ', phaseStart + 1);
    const phaseBody = tilesSrc.slice(phaseStart, phaseEnd > phaseStart ? phaseEnd : phaseStart + 600);
    expect(phaseBody, 'getVisualPhase must NOT allocate template strings').not.toContain('`');
    expect(phaseBody, 'getVisualPhase must use scalar hashGridSeed').toContain('hashGridSeed(');

    const depthStart = tilesSrc.indexOf('function drawCorridorDepthPass(');
    expect(depthStart).toBeGreaterThan(-1);
    const depthEnd = tilesSrc.indexOf('\nlet cachedLanternGlowSprite', depthStart);
    expect(depthEnd).toBeGreaterThan(depthStart);
    const depthBody = tilesSrc.slice(depthStart, depthEnd);
    expect(depthBody, 'drawCorridorDepthPass must NOT allocate per-tile arrow closures').not.toContain('=>');
    expect(depthBody, 'drawCorridorDepthPass must NOT allocate inline gradient stop arrays').not.toMatch(
      /\[\s*\[0,\s*withAlpha\(/,
    );
    expect(depthBody, 'drawCorridorDepthPass must NOT call withAlpha inside its draw loop').not.toContain('withAlpha(');
    expect(depthBody, 'drawCorridorDepthPass must NOT allocate template strings per call').not.toContain('`');
    expect(tilesSrc).toContain('CORRIDOR_DEPTH_STOPS');
    expect(tilesSrc).toContain('CORRIDOR_DEPTH_KEY_CACHES');

    // Functional determinism across all 5 floors with walls, lanterns, and visible/explored/hidden transitions
    for (const floor of [1, 2, 3, 4, 5] as const) {
      const a = createRecordingCtx();
      const b = createRecordingCtx();
      drawDungeonViewport(a.ctx, buildDungeonView(floor), VIEWPORT.width, VIEWPORT.height, 0.85);
      drawDungeonViewport(b.ctx, buildDungeonView(floor), VIEWPORT.width, VIEWPORT.height, 0.85);
      expect(a.getSaveDepth()).toBe(0);
      expect(a.ops).toEqual(b.ops);
    }

    // Determinism of getVisualPhase across negative, zero, and multi-digit coordinates on animated tiles
    for (const [gx, gy] of [[-7, -3], [0, 0], [12, 34]] as const) {
      const a = createRecordingCtx();
      const b = createRecordingCtx();
      drawDungeonTile(a.ctx, { floor: 3, gridX: gx, gridY: gy, walkable: true, fog: 'visible', marker: 'exit', hasLantern: true }, 0, 0, 48, 0.7);
      drawDungeonTile(b.ctx, { floor: 3, gridX: gx, gridY: gy, walkable: true, fog: 'visible', marker: 'exit', hasLantern: true }, 0, 0, 48, 0.7);
      expect(a.getSaveDepth()).toBe(0);
      expect(a.ops).toEqual(b.ops);
    }
  });
});

// =============================================================================
// 7. 1F Courtyard & 2F Broken-Stele Cloister Paving, Corridors, Contrast & Cache Guards
// =============================================================================

describe('1F Courtyard & 2F Broken-Stele Cloister architectural paving, corridors, contrast & cache hygiene', () => {
  /**
   * Builds a deterministic 15x11 room+corridor test floor containing:
   * - Open room A: x in [1..5], y in [1..5] (room interior at (3,3))
   * - Horizontal 1-tile straight corridor: y = 3, x in [6..9] (walls on y=2 & y=4)
   * - Open room B: x in [10..13], y in [1..5]
   * - Vertical 1-tile straight corridor: x = 3, y in [6..8] (walls on x=2 & x=4)
   * - Lower alcove room C: x in [1..5], y in [9..9]
   */
  function buildRoomAndCorridorDungeon(
    floor: FloorNumber,
    opts?: {
      readonly hideCorridorFlanks?: boolean;
      readonly playerX?: number;
      readonly playerY?: number;
    },
  ): DungeonRenderView {
    const width = 15;
    const height = 11;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const inRoomA = x >= 1 && x <= 5 && y >= 1 && y <= 5;
        const inHorizCorridor = y === 3 && x >= 6 && x <= 9;
        const inRoomB = x >= 10 && x <= 13 && y >= 1 && y <= 5;
        const inVertCorridor = x === 3 && y >= 6 && y <= 8;
        const inRoomC = x >= 1 && x <= 5 && y === 9;
        const walkable = inRoomA || inHorizCorridor || inRoomB || inVertCorridor || inRoomC;

        let fog: FogState = 'visible';
        if (opts?.hideCorridorFlanks === true && ((x >= 6 && x <= 9 && (y === 2 || y === 4)) || ((x === 2 || x === 4) && y >= 6 && y <= 8))) {
          fog = 'hidden';
        }
        cells.push({
          x,
          y,
          walkable,
          fog,
          marker: x === 3 && y === 3 ? 'relic' : x === 11 && y === 3 ? 'vault' : 'none',
          hasLantern: !walkable && x === 7 && y === 2,
        });
      }
    }
    return {
      floor,
      width,
      height,
      playerX: opts?.playerX ?? Number.NaN,
      playerY: opts?.playerY ?? Number.NaN,
      cells,
    };
  }

  function extractSingleTileClipOps(
    ops: readonly RecordedOp[],
    tilePxX: number,
    tilePxY: number,
    tileSize: number,
  ): RecordedOp[] {
    const targetRect = `rect(${tilePxX.toFixed(1)},${tilePxY.toFixed(1)},${tileSize.toFixed(1)},${tileSize.toFixed(1)})`;
    let lastBlock: RecordedOp[] = [];
    for (let i = 0; i < ops.length; i += 1) {
      if (ops[i]?.op !== 'save') continue;
      let k = i + 1;
      if (ops[k]?.op === 'setLineDash') k += 1;
      if (
        ops[k]?.op === 'beginPath' &&
        ops[k + 1]?.op === 'rect' &&
        ops[k + 1]?.geometry === targetRect &&
        ops[k + 2]?.op === 'clip' &&
        ops[k + 3]?.op !== 'clearRect'
      ) {
        const block: RecordedOp[] = [];
        let depth = 1;
        block.push(ops[i]!);
        let j = i + 1;
        while (j < ops.length && depth > 0) {
          const cur = ops[j]!;
          if (cur.op === 'save') depth += 1;
          else if (cur.op === 'restore') depth -= 1;
          block.push(cur);
          j += 1;
        }
        lastBlock = block;
      }
    }
    return lastBlock;
  }

  function extractUniqueRgbaStrings(styles: readonly string[]): string[] {
    const rgbaSet = new Set<string>();
    const re = /rgba\([^)]+\)/g;
    for (const s of styles) {
      const matches = s.match(re);
      if (matches !== null) {
        for (const m of matches) {
          rgbaSet.add(m);
        }
      }
    }
    return Array.from(rgbaSet).sort();
  }

  it('emits rich, mutually distinct 1F courtyard room, 1F causeway corridor, and 1F parapet wall geometry across all 5 floors on identical grids', () => {
    const f1Palette = FLOOR_THEMES[1].palette;
    const size = 48;

    // 1. Direct 1F room tile: octagonal chamfered courtyard paving + recessed ±0.42 corner lozenge inlays
    //    with clean clearance from the octagonal chamfer mortar groove and zero lineCap/lineJoin state leaks.
    const f1RoomRec = createRecordingCtx();
    drawDungeonTile(
      f1RoomRec.ctx,
      { floor: 1, gridX: 2, gridY: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      0,
      0,
      size,
      0,
    );
    expect(f1RoomRec.getSaveDepth()).toBe(0);
    expect(f1RoomRec.styles.includes(f1Palette.floorBase)).toBe(true);
    expect(f1RoomRec.styles.includes(withAlpha(f1Palette.crackInk, 0.72))).toBe(true);
    expect(f1RoomRec.styles.includes(withAlpha(f1Palette.wallTrimSubtle, 0.54))).toBe(true);
    expect(f1RoomRec.styles.includes(withAlpha(f1Palette.wallTrimStrong, 0.34))).toBe(true);

    // Confirm 8-sided chamfered octagon perimeter vertices (ch = 0.235 * 48 = 11.28 -> 11.3, 36.7)
    // and recessed ±0.42 corner lozenge inlays centered at (3.84, 3.84) & (44.16, 44.16) (lozR = 0.048 * 48 = 2.304).
    const roomGeoms = f1RoomRec.ops.map((o) => o.geometry);
    expect(roomGeoms.includes('moveTo(11.3,0.8)')).toBe(true);
    expect(roomGeoms.includes('lineTo(36.7,0.8)')).toBe(true);
    expect(roomGeoms.includes('lineTo(47.3,11.3)')).toBe(true);
    expect(roomGeoms.includes('lineTo(47.3,36.7)')).toBe(true);
    // Corner lozenge diamond vertices at ±0.42 inset corners (3.84 ± 2.304 = 1.5 / 6.1, 44.16 ± 2.304 = 41.9 / 46.5).
    expect(roomGeoms.includes('moveTo(3.8,1.5)')).toBe(true);
    expect(roomGeoms.includes('lineTo(6.1,3.8)')).toBe(true);
    expect(roomGeoms.includes('moveTo(44.2,41.9)')).toBe(true);
    expect(roomGeoms.includes('lineTo(46.5,44.2)')).toBe(true);
    // Verify ACTUAL rendered clearance from recorded ops between the top-left corner lozenge
    // SE edge (lozRightX, lozMidY) and octagonal chamfer mortar centerline (chamferX, chamferY)
    // exceeds combined half-strokes (0.75 + 0.40 = 1.15px).
    const parsePt = (geom: string): { readonly x: number; readonly y: number } | null => {
      const m = /^(?:moveTo|lineTo)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(geom);
      if (m === null) return null;
      return { x: Number(m[1]), y: Number(m[2]) };
    };
    const chamferStrokeIdx = f1RoomRec.ops.findIndex(
      (o) => o.op === 'stroke' && o.style === withAlpha(f1Palette.crackInk, 0.72),
    );
    expect(chamferStrokeIdx).toBeGreaterThan(0);
    // Walk backwards from chamfer stroke to its path's first moveTo(ch, pad)
    let chamferStartPt: { readonly x: number; readonly y: number } | null = null;
    for (let k = chamferStrokeIdx - 1; k >= 0; k -= 1) {
      const entry = f1RoomRec.ops[k]!;
      if (entry.op === 'beginPath') break;
      if (entry.op === 'moveTo') {
        chamferStartPt = parsePt(entry.geometry);
      }
    }
    expect(chamferStartPt).not.toBeNull();
    // Extract top-left corner lozenge vertices from the first crackInk@0.68 stroke (4 lozenges)
    const lozStrokeIdx = f1RoomRec.ops.findIndex(
      (o) => o.op === 'stroke' && o.style === withAlpha(f1Palette.crackInk, 0.68),
    );
    expect(lozStrokeIdx).toBeGreaterThan(0);
    let maxTopLeftLozSum = -Infinity;
    for (let k = lozStrokeIdx - 1; k >= 0; k -= 1) {
      const entry = f1RoomRec.ops[k]!;
      if (entry.op === 'beginPath') break;
      const pt = parsePt(entry.geometry);
      if (pt !== null && pt.x < size * 0.25 && pt.y < size * 0.25) {
        maxTopLeftLozSum = Math.max(maxTopLeftLozSum, pt.x + pt.y);
      }
    }
    expect(maxTopLeftLozSum).toBeGreaterThan(0);
    const renderedLozClearancePx =
      (chamferStartPt!.x + chamferStartPt!.y - maxTopLeftLozSum) / Math.SQRT2;
    expect(renderedLozClearancePx).toBeGreaterThan(1.3);

    // Zero lineCap / lineJoin leakage across a 6x6 1F room patch (including cracked tiles that use round caps/joins).
    for (let gy = 0; gy < 6; gy += 1) {
      for (let gx = 0; gx < 6; gx += 1) {
        const directRec = createRecordingCtx();
        drawThemedFloorSurface(directRec.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, size, 'none');
        expect(directRec.getSaveDepth()).toBe(0);
        expect(directRec.ctx.lineCap, `1F room (${gx},${gy}) must restore lineCap='butt'`).toBe('butt');
        expect(directRec.ctx.lineJoin, `1F room (${gx},${gy}) must restore lineJoin='miter'`).toBe('miter');
      }
    }

    // 2. Direct 1F horizontal & vertical corridor tiles: continuous flanking stone-curb gutters (0.15 / 0.85),
    //    symmetric stepping-stone notch pockets (crackInk@0.54), and continuous curb rails across 0..48.
    const f1HorizRec = createRecordingCtx();
    const f1VertRec = createRecordingCtx();
    drawDungeonTile(
      f1HorizRec.ctx,
      { floor: 1, gridX: 7, gridY: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: 'horizontal' },
      0,
      0,
      size,
      0,
    );
    drawDungeonTile(
      f1VertRec.ctx,
      { floor: 1, gridX: 7, gridY: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: 'vertical' },
      0,
      0,
      size,
      0,
    );
    expect(f1HorizRec.getSaveDepth()).toBe(0);
    expect(f1VertRec.getSaveDepth()).toBe(0);
    expect(f1HorizRec.styles.includes(withAlpha(f1Palette.crackInk, 0.46))).toBe(true);
    expect(f1HorizRec.styles.includes(withAlpha(f1Palette.crackInk, 0.54))).toBe(true);
    expect(f1HorizRec.styles.includes(withAlpha(f1Palette.wallTrimStrong, 0.32))).toBe(true);
    expect(f1HorizRec.styles.includes(withAlpha(f1Palette.wallTrimSubtle, 0.52))).toBe(true);
    expect(f1HorizRec.styles.includes(withAlpha(f1Palette.crackInk, 0.76))).toBe(true);

    // Horizontal corridor curb seams at y = 0.15 * 48 = 7.2 & 40.8 and continuous rail catchlight (7.2 + 0.9 = 8.1) 0.0 -> 48.0.
    expect(f1HorizRec.ops.some((o) => o.geometry === 'moveTo(0.0,7.2)')).toBe(true);
    expect(f1HorizRec.ops.some((o) => o.geometry === 'moveTo(0.0,40.8)')).toBe(true);
    expect(f1HorizRec.ops.some((o) => o.geometry === 'moveTo(0.0,8.1)')).toBe(true);
    expect(f1HorizRec.ops.some((o) => o.geometry === 'lineTo(48.0,8.1)')).toBe(true);
    expect(f1VertRec.ops.some((o) => o.geometry === 'moveTo(7.2,0.0)')).toBe(true);
    expect(f1VertRec.ops.some((o) => o.geometry === 'moveTo(40.8,0.0)')).toBe(true);
    expect(f1VertRec.ops.some((o) => o.geometry === 'moveTo(8.1,0.0)')).toBe(true);
    expect(f1VertRec.ops.some((o) => o.geometry === 'lineTo(8.1,48.0)')).toBe(true);
    expect(f1HorizRec.ops.map((o) => o.geometry).join('|')).not.toBe(f1RoomRec.ops.map((o) => o.geometry).join('|'));
    expect(f1HorizRec.ops.map((o) => o.geometry).join('|')).not.toBe(f1VertRec.ops.map((o) => o.geometry).join('|'));

    // 3. 1F wall parapet ashlar blocks + double-bevel lantern-niche pilasters across a 4x4 patch:
    //    variant-0 recessed alcove must use chamfered polygon fill() (NOT protruding fillRect),
    //    and drawWallCapRelief must restore lineCap='butt' before subsequent wall edges & flutes!
    const f1WallRec = createRecordingCtx();
    let seenAlcoveChamferFill = false;
    let seenAlcoveProtrudingFillRect = false;
    for (let gy = 0; gy < 4; gy += 1) {
      for (let gx = 0; gx < 4; gx += 1) {
        const singleWall = createRecordingCtx();
        const capSeenOnTopEdge: string[] = [];
        const origStroke = singleWall.ctx.stroke.bind(singleWall.ctx);
        singleWall.ctx.stroke = () => {
          if (singleWall.ctx.strokeStyle === withAlpha(PALETTE.borderStrong, 0.72)) {
            capSeenOnTopEdge.push(singleWall.ctx.lineCap);
          }
          origStroke();
        };
        drawDungeonTile(
          singleWall.ctx,
          { floor: 1, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          size,
          0,
        );
        expect(capSeenOnTopEdge, `1F wall (${gx},${gy}) top highlight must keep lineCap='butt'`).toEqual(['butt']);

        const alcoveStyle = withAlpha(PALETTE.bgElevated, 0.42);
        if (singleWall.ops.some((o) => o.op === 'fill' && o.style === alcoveStyle)) {
          seenAlcoveChamferFill = true;
        }
        if (singleWall.ops.some((o) => o.op === 'fillRect' && o.style === alcoveStyle)) {
          seenAlcoveProtrudingFillRect = true;
        }

        drawDungeonTile(
          f1WallRec.ctx,
          { floor: 1, gridX: gx, gridY: gy, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          gx * size,
          gy * size,
          size,
          0,
        );
      }
    }
    expect(f1WallRec.getSaveDepth()).toBe(0);
    expect(seenAlcoveChamferFill).toBe(true);
    expect(seenAlcoveProtrudingFillRect).toBe(false);
    expect(f1WallRec.styles.includes(withAlpha(PALETTE.bgElevated, 0.42))).toBe(true);
    expect(f1WallRec.styles.includes(withAlpha(PALETTE.borderStrong, 0.36))).toBe(true);
    expect(f1WallRec.styles.includes(withAlpha(PALETTE.inkDeep, 0.68))).toBe(true);
    expect(f1WallRec.styles.includes(withAlpha(PALETTE.borderStrong, 0.2))).toBe(true);

    // 4. Full static-viewport comparison across ALL 5 floors on an identical room + H/V corridor dungeon:
    //    room tile (2,2), horizontal corridor tile (7,3), vertical corridor tile (3,7), and wall (7,4)
    //    produce 5 mutually distinct geometric signatures across Floors 1-5!
    const roomGeomByFloor = new Set<string>();
    const horizGeomByFloor = new Set<string>();
    const vertGeomByFloor = new Set<string>();
    const wallGeomByFloor = new Set<string>();

    const dungeonW = 15;
    const dungeonH = 11;
    const tileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / dungeonW, (VIEWPORT.height * 0.76) / dungeonH))),
    );
    const pad = tileSize * 2;
    const drawOriginX = Math.round(VIEWPORT.width * 0.5 - ((dungeonW - 1) * 0.5 + 0.5) * tileSize) + pad;
    const drawOriginY = Math.round(VIEWPORT.height * 0.5 - ((dungeonH - 1) * 0.5 + 0.5) * tileSize) + pad;

    for (const floor of [1, 2, 3, 4, 5] as const) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installSpyDom();
      const main = createRecordingCtx();
      drawDungeonViewport(main.ctx, buildRoomAndCorridorDungeon(floor), VIEWPORT.width, VIEWPORT.height, 0, {
        skipPlayerToken: true,
      });
      const sc = activeDom.findStaticDungeonCanvas()!;
      expect(sc).toBeDefined();
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);

      const roomOps = extractSingleTileClipOps(sc.ctxHandle.ops, drawOriginX + 2 * tileSize, drawOriginY + 2 * tileSize, tileSize);
      const horizOps = extractSingleTileClipOps(sc.ctxHandle.ops, drawOriginX + 7 * tileSize, drawOriginY + 3 * tileSize, tileSize);
      const vertOps = extractSingleTileClipOps(sc.ctxHandle.ops, drawOriginX + 3 * tileSize, drawOriginY + 7 * tileSize, tileSize);
      const wallOps = extractSingleTileClipOps(sc.ctxHandle.ops, drawOriginX + 7 * tileSize, drawOriginY + 4 * tileSize, tileSize);

      expect(roomOps.length, `${floor}F room static tile ops`).toBeGreaterThan(15);
      expect(horizOps.length, `${floor}F horiz corridor static tile ops`).toBeGreaterThan(15);
      expect(vertOps.length, `${floor}F vert corridor static tile ops`).toBeGreaterThan(15);
      expect(wallOps.length, `${floor}F wall static tile ops`).toBeGreaterThan(15);

      const roomSig = roomOps.map((o) => o.geometry).join('|');
      const horizSig = horizOps.map((o) => o.geometry).join('|');
      const vertSig = vertOps.map((o) => o.geometry).join('|');
      const wallSig = wallOps.map((o) => o.geometry).join('|');

      roomGeomByFloor.add(roomSig);
      horizGeomByFloor.add(horizSig);
      vertGeomByFloor.add(vertSig);
      wallGeomByFloor.add(wallSig);

      if (floor === 1 || floor === 2) {
        // Both 1F and 2F must distinguish corridor tiles from room tiles AND H vs V corridor runs!
        expect(horizSig, `${floor}F horizontal corridor must differ from room`).not.toBe(roomSig);
        expect(vertSig, `${floor}F vertical corridor must differ from room`).not.toBe(roomSig);
        expect(horizSig, `${floor}F horizontal corridor must differ from vertical`).not.toBe(vertSig);
      }
    }

    expect(roomGeomByFloor.size).toBe(5);
    expect(horizGeomByFloor.size).toBe(5);
    expect(vertGeomByFloor.size).toBe(5);
    expect(wallGeomByFloor.size).toBe(5);
  });

  it('emits 2F carved stone runner track, transverse broken-stele fractures, double-notch tablet marks, and room stele pedestal corner grooves with fog-safe incremental parity', () => {
    const p2 = FLOOR_THEMES[2].palette;
    const size = 48;

    // 1. 2F straight horizontal & vertical corridor runs across a 6-tile stretch emit carved runner rails,
    //    inner cloister fillets, jagged transverse broken-stele cleavage fractures, and double-notch tablet marks.
    const f2HorizPatch = createRecordingCtx();
    const f2VertPatch = createRecordingCtx();
    const f2RoomPatch = createRecordingCtx();
    let seenFracturePolygonWash = false;
    let seenMisalignedRectOnFracturedTile = false;
    const halfWashStyle = withAlpha(p2.floorWash, 0.28);
    const fractureHighlightStyle = withAlpha(p2.wallTrimStrong, 0.42);
    const parsePathPoint = (geom: string): { readonly x: number; readonly y: number } | null => {
      const m = /^(?:moveTo|lineTo)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(geom);
      if (m === null) return null;
      return { x: Number(m[1]), y: Number(m[2]) };
    };
    const grooveDarkStyle = withAlpha(p2.abyssBg, 0.76);
    const grooveLightStyle = withAlpha(p2.wallTrimStrong, 0.3);
    let checked2FRoomTiles = 0;
    for (let i = 0; i < 6; i += 1) {
      const tileH = createRecordingCtx();
      drawThemedFloorSurface(tileH.ctx, FLOOR_THEMES[2], 6 + i, 3, 0, 0, size, 'horizontal');
      expect(tileH.ctx.lineCap, `2F horiz (${6 + i},3) lineCap`).toBe('butt');
      expect(tileH.ctx.lineJoin, `2F horiz (${6 + i},3) lineJoin`).toBe('miter');
      const hasFracture = tileH.styles.includes(fractureHighlightStyle);
      if (hasFracture) {
        if (tileH.ops.some((o) => o.op === 'fill' && o.style === halfWashStyle)) {
          seenFracturePolygonWash = true;
        }
        if (tileH.ops.some((o) => o.op === 'fillRect' && o.style === halfWashStyle)) {
          seenMisalignedRectOnFracturedTile = true;
        }
      }

      const tileV = createRecordingCtx();
      drawThemedFloorSurface(tileV.ctx, FLOOR_THEMES[2], 3, 6 + i, 0, 0, size, 'vertical');
      expect(tileV.ctx.lineCap, `2F vert (3,${6 + i}) lineCap`).toBe('butt');
      expect(tileV.ctx.lineJoin, `2F vert (3,${6 + i}) lineJoin`).toBe('miter');

      // Inspect actual rendered 2F room tile geometry: extract rendered topJointX seam and
      // actual pedestal corner groove endpoints (both highlight & dark) to prove zero seam crossing.
      const tileR = createRecordingCtx();
      drawThemedFloorSurface(tileR.ctx, FLOOR_THEMES[2], 1 + i, 1 + (i % 3), 0, 0, size, 'none');
      expect(tileR.ctx.lineCap, `2F room (${1 + i},${1 + (i % 3)}) lineCap`).toBe('butt');
      expect(tileR.ctx.lineJoin, `2F room (${1 + i},${1 + (i % 3)}) lineJoin`).toBe('miter');

      // Find the first crackInk@0.76 stroke (slab mortar grid) -> vertical segment starting at y = 0.0
      // with x > 4 and ending at row1Y (< size) is the exact rendered topJointX seam.
      const mortarStrokeIdx = tileR.ops.findIndex(
        (o) => o.op === 'stroke' && o.style === withAlpha(p2.crackInk, 0.76),
      );
      expect(mortarStrokeIdx).toBeGreaterThan(0);
      let renderedTopJointX: number | null = null;
      for (let k = mortarStrokeIdx - 1; k >= 1; k -= 1) {
        const cur = tileR.ops[k]!;
        const prev = tileR.ops[k - 1]!;
        if (cur.op === 'beginPath') break;
        if (prev.op === 'moveTo' && cur.op === 'lineTo') {
          const p0 = parsePathPoint(prev.geometry);
          const p1 = parsePathPoint(cur.geometry);
          if (
            p0 !== null &&
            p1 !== null &&
            p0.y === 0 &&
            p0.x > 4 &&
            Math.abs(p0.x - p1.x) < 0.05 &&
            p1.y > 0 &&
            p1.y < size
          ) {
            renderedTopJointX = p0.x;
            break;
          }
        }
      }
      expect(renderedTopJointX).not.toBeNull();

      // Immediately after mortar stroke come the two pedestal corner-groove strokes (light @0.30, dark @0.76).
      const lightGrooveIdx = tileR.ops.findIndex(
        (o, idx) => idx > mortarStrokeIdx && o.op === 'stroke' && o.style === grooveLightStyle,
      );
      const darkGrooveIdx = tileR.ops.findIndex(
        (o, idx) => idx > lightGrooveIdx && o.op === 'stroke' && o.style === grooveDarkStyle,
      );
      expect(lightGrooveIdx).toBeGreaterThan(mortarStrokeIdx);
      expect(darkGrooveIdx).toBeGreaterThan(lightGrooveIdx);

      for (const [label, strokeIdx, maxLeftBound, minRightBound] of [
        ['light', lightGrooveIdx, 9.2, 38.8],
        ['dark', darkGrooveIdx, 8.5, 39.5],
      ] as const) {
        const pts: { readonly x: number; readonly y: number }[] = [];
        for (let k = strokeIdx - 1; k >= 0; k -= 1) {
          const op = tileR.ops[k]!;
          if (op.op === 'beginPath') break;
          const pt = parsePathPoint(op.geometry);
          if (pt !== null) pts.push(pt);
        }
        expect(pts.length, `2F room tile ${i} ${label} groove vertices`).toBeGreaterThanOrEqual(6);
        for (const pt of pts) {
          if (pt.x < size * 0.5) {
            expect(pt.x, `2F room tile ${i} ${label} left groove x=${pt.x} <= ${maxLeftBound}`).toBeLessThanOrEqual(maxLeftBound);
            expect(pt.x, `2F room tile ${i} ${label} left groove x=${pt.x} < min topJointX 9.6`).toBeLessThan(9.6);
            if (renderedTopJointX! < size * 0.5) {
              expect(pt.x, `2F room tile ${i} ${label} left groove must not cross topJointX=${renderedTopJointX}`).toBeLessThan(renderedTopJointX!);
            }
          } else {
            expect(pt.x, `2F room tile ${i} ${label} right groove x=${pt.x} >= ${minRightBound}`).toBeGreaterThanOrEqual(minRightBound);
            expect(pt.x, `2F room tile ${i} ${label} right groove x=${pt.x} > max topJointX 38.4`).toBeGreaterThan(38.4);
            if (renderedTopJointX! > size * 0.5) {
              expect(pt.x, `2F room tile ${i} ${label} right groove must not cross topJointX=${renderedTopJointX}`).toBeGreaterThan(renderedTopJointX!);
            }
          }
        }
      }
      checked2FRoomTiles += 1;

      drawThemedFloorSurface(f2HorizPatch.ctx, FLOOR_THEMES[2], 6 + i, 3, i * size, 0, size, 'horizontal');
      drawThemedFloorSurface(f2VertPatch.ctx, FLOOR_THEMES[2], 3, 6 + i, 0, i * size, size, 'vertical');
      drawThemedFloorSurface(f2RoomPatch.ctx, FLOOR_THEMES[2], 1 + i, 1 + (i % 3), i * size, 0, size, 'none');
    }
    expect(checked2FRoomTiles).toBe(6);
    expect(f2HorizPatch.getSaveDepth()).toBe(0);
    expect(f2VertPatch.getSaveDepth()).toBe(0);
    expect(f2RoomPatch.getSaveDepth()).toBe(0);
    expect(seenFracturePolygonWash).toBe(true);
    expect(seenMisalignedRectOnFracturedTile).toBe(false);

    // Runner rail catchlights (wallTrimStrong@0.40), inner cloister fillets (wallTrimSubtle@0.58),
    // transverse broken-stele fractures (wallTrimStrong@0.42 + accentBright@0.24 + abyssBg@0.80),
    // and carved double-notch tablet marks (wallTrimStrong@0.38 + abyssBg@0.78).
    for (const patch of [f2HorizPatch, f2VertPatch]) {
      expect(patch.styles.includes(withAlpha(p2.wallTrimStrong, 0.4))).toBe(true);
      expect(patch.styles.includes(withAlpha(p2.wallTrimSubtle, 0.58))).toBe(true);
      expect(patch.styles.includes(withAlpha(p2.wallTrimStrong, 0.42))).toBe(true);
      expect(patch.styles.includes(withAlpha(p2.accentBright, 0.24))).toBe(true);
      expect(patch.styles.includes(withAlpha(p2.abyssBg, 0.8))).toBe(true);
      expect(patch.styles.includes(withAlpha(p2.wallTrimStrong, 0.38))).toBe(true);
      expect(patch.styles.includes(withAlpha(p2.abyssBg, 0.78))).toBe(true);
    }

    // Horizontal runner borders & continuous highlight rails span full tile width 0.0 -> 48.0.
    expect(f2HorizPatch.ops.some((o) => o.geometry === 'moveTo(0.0,8.2)')).toBe(true);
    expect(f2HorizPatch.ops.some((o) => o.geometry === 'moveTo(0.0,39.8)')).toBe(true);
    expect(f2HorizPatch.ops.some((o) => o.geometry === 'moveTo(0.0,9.1)')).toBe(true);
    expect(f2HorizPatch.ops.some((o) => o.geometry === 'lineTo(48.0,9.1)')).toBe(true);
    expect(f2VertPatch.ops.some((o) => o.geometry === 'moveTo(8.2,0.0)')).toBe(true);
    expect(f2VertPatch.ops.some((o) => o.geometry === 'moveTo(39.8,0.0)')).toBe(true);
    expect(f2VertPatch.ops.some((o) => o.geometry === 'moveTo(9.1,0.0)')).toBe(true);
    expect(f2VertPatch.ops.some((o) => o.geometry === 'lineTo(9.1,48.0)')).toBe(true);

    // 2F rooms emit carved stele pedestal corner grooves (verified above from actual rendered ops
    // to stay strictly clear of topJointX), plus fractured limestone catchlights (wallTrimStrong@0.24).
    expect(f2RoomPatch.ops.some((o) => o.geometry === 'lineTo(3.6,3.6)')).toBe(true);
    expect(f2RoomPatch.styles.includes(withAlpha(p2.wallTrimStrong, 0.24))).toBe(true);
    expect(f2RoomPatch.ops.map((o) => o.geometry).join('|')).not.toBe(
      f2HorizPatch.ops.map((o) => o.geometry).join('|'),
    );

    // 2. Fog-of-war security & bit-for-bit incremental patch parity on 1F & 2F corridor flank reveals!
    //    When flanking corridor walls are 'hidden', corridor tile MUST render as open room (zero hidden-wall leak).
    //    When those flanking walls reveal ('hidden' -> 'visible'), incremental static patch MUST dirty and repaint
    //    the corridor tile to match a fresh cold full redraw bit-for-bit!
    const dungeonW = 15;
    const dungeonH = 11;
    const tileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / dungeonW, (VIEWPORT.height * 0.76) / dungeonH))),
    );
    const pad = tileSize * 2;
    const drawOriginX = Math.round(VIEWPORT.width * 0.5 - ((dungeonW - 1) * 0.5 + 0.5) * tileSize) + pad;
    const drawOriginY = Math.round(VIEWPORT.height * 0.5 - ((dungeonH - 1) * 0.5 + 0.5) * tileSize) + pad;
    const corrPxX = drawOriginX + 7 * tileSize;
    const corrPxY = drawOriginY + 3 * tileSize;

    for (const floor of [1, 2] as const) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installSpyDom();
      const main = createRecordingCtx();

      // Frame 0: flanking walls hidden -> tile (7,3) must NOT leak corridor geometry!
      const hiddenFlanksView = buildRoomAndCorridorDungeon(floor, { hideCorridorFlanks: true });
      drawDungeonViewport(main.ctx, hiddenFlanksView, VIEWPORT.width, VIEWPORT.height, 0.1, { skipPlayerToken: true });
      const sc = activeDom.findStaticDungeonCanvas()!;
      const hiddenFlankTileOps = extractSingleTileClipOps(sc.ctxHandle.ops, corrPxX, corrPxY, tileSize);

      // Compare directly against a standalone room tile at the same coords/origin: must match room paving, NOT corridor!
      const roomOnlyRef = createRecordingCtx();
      drawDungeonTile(
        roomOnlyRef.ctx,
        { floor, gridX: 7, gridY: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: 'none' },
        corrPxX,
        corrPxY,
        tileSize,
        0,
      );
      expect(hiddenFlankTileOps).toEqual(roomOnlyRef.ops);

      // Frame 1: reveal flanking walls -> incremental patch must repaint (7,3) as horizontal corridor matching cold redraw!
      sc.ctxHandle.reset();
      const revealedView = buildRoomAndCorridorDungeon(floor, { hideCorridorFlanks: false });
      drawDungeonViewport(main.ctx, revealedView, VIEWPORT.width, VIEWPORT.height, 0.2, { skipPlayerToken: true });
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.counts.clearRect).toBe(1);
      const patchedCorrOps = extractSingleTileClipOps(sc.ctxHandle.ops, corrPxX, corrPxY, tileSize);
      expect(patchedCorrOps.length).toBeGreaterThan(15);
      expect(patchedCorrOps).not.toEqual(hiddenFlankTileOps);

      // Fresh cold redraw of revealedView must match the incrementally patched corridor tile bit-for-bit!
      disposeTileCaches();
      activeDom.restore();
      activeDom = installSpyDom();
      const coldMain = createRecordingCtx();
      drawDungeonViewport(coldMain.ctx, revealedView, VIEWPORT.width, VIEWPORT.height, 0.2, { skipPlayerToken: true });
      const coldSc = activeDom.findStaticDungeonCanvas()!;
      const coldCorrOps = extractSingleTileClipOps(coldSc.ctxHandle.ops, corrPxX, corrPxY, tileSize);
      expect(patchedCorrOps).toEqual(coldCorrOps);
    }

    // 3. Edge-case resilience: negative coords, ultra-compact sizes (1, 4, 8, 16, 48, 64), and invalid corridorAxis.
    const axes: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];
    for (const floor of [1, 2] as const) {
      for (const axis of axes) {
        for (const sz of [1, 4, 8, 16, 48, 64] as const) {
          const recA = createRecordingCtx();
          const recB = createRecordingCtx();
          drawThemedFloorSurface(recA.ctx, FLOOR_THEMES[floor], -3, -5, 0, 0, sz, axis);
          drawThemedFloorSurface(recB.ctx, FLOOR_THEMES[floor], -3, -5, 0, 0, sz, axis);
          expect(recA.getSaveDepth()).toBe(0);
          expect(recA.ctx.lineCap, `${floor}F ${axis} @${sz}px lineCap`).toBe('butt');
          expect(recA.ctx.lineJoin, `${floor}F ${axis} @${sz}px lineJoin`).toBe('miter');
          expect(recA.ops).toEqual(recB.ops);
        }
      }
      // Invalid runtime corridorAxis degrades cleanly to room paving ('none').
      const bogusRec = createRecordingCtx();
      const noneRec = createRecordingCtx();
      drawDungeonTile(
        bogusRec.ctx,
        { floor, gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: 'diagonal' as unknown as CorridorAxis },
        0,
        0,
        48,
        0,
      );
      drawDungeonTile(
        noneRec.ctx,
        { floor, gridX: 2, gridY: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: 'none' },
        0,
        0,
        48,
        0,
      );
      expect(bogusRec.getSaveDepth()).toBe(0);
      expect(bogusRec.ops).toEqual(noneRec.ops);
    }
  });

  it('preserves WCAG 2.1 AA (>= 4.5:1), Machado P/D/T CVD (>= 3.66:1 wall rim / >= 4.5:1 entities & all 11 room markers), zero WITH_ALPHA_CACHE churn, zero steady-state redraws, and zero-alloc 1F wall rendering', () => {
    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;

    const allElevenRoomMarkerColors: Readonly<Record<Exclude<RoomMarker, 'none'>, string>> = {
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

    const allForegroundAndMarkerTokens: readonly (readonly [string, string])[] = [
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ...Object.entries(allElevenRoomMarkerColors).map(([k, v]) => [`marker:${k}`, v] as const),
    ];

    // 1. Worst-case composited 1F & 2F room/corridor paving fill surfaces stay strictly dark and clear >= 4.5:1
    //    against ALL foreground entities & ALL 11 room marker primary colors in Normal + Machado P/D/T CVD!
    const p1 = FLOOR_THEMES[1].palette;
    const p2 = FLOOR_THEMES[2].palette;

    // 1F worst-case room octagonal slab: floorWash@0.56 over floorBase, then wallCap@0.14 on top
    const f1Step1 = blendHex(p1.floorWash, p1.floorBase, 0.56);
    const f1CapRgb = hexToRgb(p1.wallCap);
    const f1WorstRoom = {
      r: f1CapRgb.r * 0.14 + f1Step1.r * 0.86,
      g: f1CapRgb.g * 0.14 + f1Step1.g * 0.86,
      b: f1CapRgb.b * 0.14 + f1Step1.b * 0.86,
    };
    const f1WorstCorridor = blendHex(p1.floorWash, p1.floorBase, 0.52);

    // 2F worst-case corridor runner: floorWash@0.86 over floorBase (and 0.68 + 0.28 = 0.7696 < 0.86)
    const f2WorstCorridor = blendHex(p2.floorWash, p2.floorBase, 0.86);
    const f2WorstRoom = blendHex(p2.floorWash, p2.floorBase, 0.68);

    const worstSurfaces = [
      ['1F room worst octagonal slab', f1WorstRoom],
      ['1F corridor worst stepping-stone', f1WorstCorridor],
      ['2F room worst gallery flagstone', f2WorstRoom],
      ['2F corridor worst carved runner', f2WorstCorridor],
    ] as const;

    for (const [surfaceLabel, bgRgb] of worstSurfaces) {
      const bgLum = rgbLuminance(bgRgb.r, bgRgb.g, bgRgb.b);
      expect(bgLum, `${surfaceLabel} luminance must stay dark (<= 0.022)`).toBeLessThanOrEqual(0.022);

      for (const [fgLabel, fgHex] of allForegroundAndMarkerTokens) {
        const fgRgb = hexToRgb(fgHex);
        const normalCr = lumContrastRatio(rgbLuminance(fgRgb.r, fgRgb.g, fgRgb.b), bgLum);
        expect(
          normalCr,
          `${surfaceLabel} vs ${fgLabel} [Normal] = ${normalCr.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(4.5);

        for (const [modeName, matrix] of cvdModes) {
          const cvdCr = lumContrastRatio(
            simulatedLuminanceRgb(fgRgb.r, fgRgb.g, fgRgb.b, matrix),
            simulatedLuminanceRgb(bgRgb.r, bgRgb.g, bgRgb.b, matrix),
          );
          expect(
            cvdCr,
            `${surfaceLabel} vs ${fgLabel} [${modeName}] = ${cvdCr.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // 2. Wall rims on 1F & 2F clear >= 3.66:1 (in fact >= 4.0:1) against wallCap & floorBase in Normal + P/D/T CVD.
    for (const floor of [1, 2] as const) {
      const p = FLOOR_THEMES[floor].palette;
      expect(contrastRatio(p.wallRimColor, p.wallCap)).toBeGreaterThanOrEqual(3.66);
      expect(contrastRatio(p.wallRimColor, p.floorBase)).toBeGreaterThanOrEqual(4.5);
      for (const [modeName, matrix] of cvdModes) {
        expect(
          cvdContrastRatio(p.wallRimColor, p.wallCap, matrix),
          `${floor}F wallRim vs wallCap [${modeName}]`,
        ).toBeGreaterThanOrEqual(3.66);
        expect(
          cvdContrastRatio(p.wallRimColor, p.floorBase, matrix),
          `${floor}F wallRim vs floorBase [${modeName}]`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }

    // 3. Steady-state StaticDungeonCache reuse (0 static redraws) & 0 WITH_ALPHA_CACHE float churn on BOTH 1F & 2F.
    for (const floor of [1, 2] as const) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installSpyDom();
      const main = createRecordingCtx();
      const baseView = buildRoomAndCorridorDungeon(floor);

      // Cold frame 0
      drawDungeonViewport(main.ctx, baseView, VIEWPORT.width, VIEWPORT.height, 0, { skipPlayerToken: true });
      const sc = activeDom.findStaticDungeonCanvas()!;
      expect(sc).toBeDefined();
      expect(sc.ctxHandle.counts.stroke).toBeGreaterThan(120);

      // Steady frames across multiple timestamps & cloned refs: 0 offscreen draws & identical rgba set!
      let refRgba: string[] | null = null;
      for (const sampleT of [0.17, 0.43, 1.19, 2.51] as const) {
        sc.ctxHandle.reset();
        main.reset();
        const cloned: DungeonRenderView = {
          ...baseView,
          cells: baseView.cells.map((c) => ({ ...c })),
        };
        drawDungeonViewport(main.ctx, cloned, VIEWPORT.width, VIEWPORT.height, sampleT, { skipPlayerToken: true });
        expect(main.getSaveDepth()).toBe(0);
        expect(sc.ctxHandle.counts.stroke, `${floor}F steady frame t=${sampleT}: 0 static strokes`).toBe(0);
        expect(sc.ctxHandle.counts.fill, `${floor}F steady frame t=${sampleT}: 0 static fills`).toBe(0);
        expect(sc.ctxHandle.counts.fillRect, `${floor}F steady frame t=${sampleT}: 0 static fillRects`).toBe(0);
        expect(sc.ctxHandle.counts.clearRect, `${floor}F steady frame t=${sampleT}: 0 static clearRects`).toBe(0);

        const rgbaSet = extractUniqueRgbaStrings(main.styles);
        if (refRgba === null) refRgba = rgbaSet;
        else expect(rgbaSet, `${floor}F steady frame t=${sampleT}: 0 WITH_ALPHA_CACHE churn`).toEqual(refRgba);
      }
    }

    // 4. Zero-allocation static source hygiene for upgraded 1F wall & floor helpers.
    const tilesSrc = fs.readFileSync(path.resolve('src/render/tiles.ts'), 'utf8');
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    const wall1Start = tilesSrc.indexOf('function drawCarvedRuinWall(');
    const wall1End = tilesSrc.indexOf('\nfunction drawThemedRuinWall(', wall1Start);
    expect(wall1Start).toBeGreaterThan(-1);
    expect(wall1End).toBeGreaterThan(wall1Start);
    const wall1Body = tilesSrc.slice(wall1Start, wall1End);
    expect(wall1Body).not.toContain('createVisualRng(');
    expect(wall1Body).not.toContain('hashVisualSeed(`');
    expect(wall1Body).not.toMatch(/\[\s*\[0,\s*withAlpha\(/);
    expect(tilesSrc).toContain('FLOOR1_WALL_FACE_STOPS');
    expect(themesSrc).not.toContain('createVisualRng(');
    expect(themesSrc).not.toContain('Math.random');
    expect(themesSrc).not.toContain('Date.now');
    expect(themesSrc).not.toContain('@ts-ignore');
    expect(themesSrc).not.toContain('eslint-disable');
    expect(themesSrc).not.toMatch(/:\s*any\b|\bas\s+any\b/);
  });
});

// =============================================================================
// 8. All-5-Floor Directional Corridors (3F Causeway, 4F Aqueduct Sluice, 5F Bell Gallery)
// =============================================================================

describe('All-5-floor directional corridors: 3F bronze causeway, 4F aqueduct sluice, 5F acoustic standing waves, fog safety & contrast', () => {
  interface StrokedSegment {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
    readonly style: string;
    readonly lineWidth: number;
  }

  interface ParsedFillRect {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly style: string;
  }

  interface ParsedStrokedArc {
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly start: number;
    readonly end: number;
    readonly style: string;
    readonly lineWidth: number;
    readonly prevMoveTo: readonly [number, number] | null;
  }

  function extractStrokedSegments(ops: readonly RecordedOp[]): StrokedSegment[] {
    const segs: StrokedSegment[] = [];
    let pending: Array<readonly [number, number, number, number]> = [];
    let cur: readonly [number, number] | null = null;
    for (const op of ops) {
      if (op.op === 'beginPath') {
        pending = [];
        cur = null;
      } else if (op.op === 'moveTo') {
        const m = /^moveTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        cur = m !== null ? [Number(m[1]), Number(m[2])] : null;
      } else if (op.op === 'lineTo' && cur !== null) {
        const m = /^lineTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          const nx = Number(m[1]);
          const ny = Number(m[2]);
          pending.push([cur[0], cur[1], nx, ny]);
          cur = [nx, ny];
        }
      } else if (op.op === 'stroke' && op.style !== undefined) {
        const lw = op.lineWidth ?? 1;
        for (const [x0, y0, x1, y1] of pending) {
          segs.push({ x0, y0, x1, y1, style: op.style, lineWidth: lw });
        }
      }
    }
    return segs;
  }

  function extractFillRects(ops: readonly RecordedOp[]): ParsedFillRect[] {
    const rects: ParsedFillRect[] = [];
    for (const op of ops) {
      if (op.op === 'fillRect' && op.style !== undefined) {
        const m = /^fillRect\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(
          op.geometry,
        );
        if (m !== null) {
          rects.push({
            x: Number(m[1]),
            y: Number(m[2]),
            w: Number(m[3]),
            h: Number(m[4]),
            style: op.style,
          });
        }
      }
    }
    return rects;
  }

  function extractStrokedArcs(ops: readonly RecordedOp[]): ParsedStrokedArc[] {
    const arcs: ParsedStrokedArc[] = [];
    let pending: Array<{
      cx: number;
      cy: number;
      r: number;
      start: number;
      end: number;
      prevMoveTo: readonly [number, number] | null;
    }> = [];
    let lastMoveTo: readonly [number, number] | null = null;
    for (const op of ops) {
      if (op.op === 'beginPath') {
        pending = [];
        lastMoveTo = null;
      } else if (op.op === 'moveTo') {
        const m = /^moveTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        lastMoveTo = m !== null ? [Number(m[1]), Number(m[2])] : null;
      } else if (op.op === 'arc') {
        const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(
          op.geometry,
        );
        if (m !== null) {
          pending.push({
            cx: Number(m[1]),
            cy: Number(m[2]),
            r: Number(m[3]),
            start: Number(m[4]),
            end: Number(m[5]),
            prevMoveTo: lastMoveTo,
          });
        }
        lastMoveTo = null;
      } else if (op.op === 'stroke' && op.style !== undefined) {
        const lw = op.lineWidth ?? 1;
        for (const a of pending) {
          arcs.push({ ...a, style: op.style, lineWidth: lw });
        }
      }
    }
    return arcs;
  }

  function buildCorridorTestDungeon(
    floor: FloorNumber,
    opts?: {
      readonly hideCorridorFlanks?: boolean | 'south_east_only';
      readonly exploredCorridors?: boolean;
      readonly corrodeTide?: CorrodeTideRenderState;
      readonly patrolLanterns?: readonly PatrolLanternRenderItem[];
    },
  ): DungeonRenderView {
    const width = 15;
    const height = 11;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const inRoomA = x >= 1 && x <= 5 && y >= 1 && y <= 5;
        const inHorizCorridor = y === 3 && x >= 6 && x <= 9;
        const inRoomB = x >= 10 && x <= 13 && y >= 1 && y <= 5;
        const inVertCorridor = x === 3 && y >= 6 && y <= 8;
        const inRoomC = x >= 1 && x <= 5 && y === 9;
        const walkable = inRoomA || inHorizCorridor || inRoomB || inVertCorridor || inRoomC;

        let fog: FogState = 'visible';
        if (
          opts?.hideCorridorFlanks === true &&
          ((x >= 6 && x <= 9 && (y === 2 || y === 4)) || ((x === 2 || x === 4) && y >= 6 && y <= 8))
        ) {
          fog = 'hidden';
        } else if (
          opts?.hideCorridorFlanks === 'south_east_only' &&
          ((x >= 6 && x <= 9 && y === 4) || (x === 4 && y >= 6 && y <= 8))
        ) {
          fog = 'hidden';
        } else if (
          opts?.exploredCorridors === true &&
          ((x >= 6 && x <= 9 && y >= 2 && y <= 4) || (x >= 2 && x <= 4 && y >= 6 && y <= 8))
        ) {
          fog = 'explored';
        }
        cells.push({
          x,
          y,
          walkable,
          fog,
          marker: x === 3 && y === 3 ? 'relic' : x === 11 && y === 3 ? 'vault' : 'none',
          hasLantern: !walkable && x === 7 && y === 2,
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
      ...(opts?.corrodeTide !== undefined ? { corrodeTide: opts.corrodeTide } : {}),
      ...(opts?.patrolLanterns !== undefined ? { patrolLanterns: opts.patrolLanterns } : {}),
    };
  }

  function extractClippedTileOps(
    ops: readonly RecordedOp[],
    tilePxX: number,
    tilePxY: number,
    tileSize: number,
  ): RecordedOp[] {
    const targetRect = `rect(${tilePxX.toFixed(1)},${tilePxY.toFixed(1)},${tileSize.toFixed(1)},${tileSize.toFixed(1)})`;
    let lastBlock: RecordedOp[] = [];
    for (let i = 0; i < ops.length; i += 1) {
      if (ops[i]?.op !== 'save') continue;
      let k = i + 1;
      if (ops[k]?.op === 'setLineDash') k += 1;
      if (
        ops[k]?.op === 'beginPath' &&
        ops[k + 1]?.op === 'rect' &&
        ops[k + 1]?.geometry === targetRect &&
        ops[k + 2]?.op === 'clip' &&
        ops[k + 3]?.op !== 'clearRect'
      ) {
        const block: RecordedOp[] = [];
        let depth = 1;
        block.push(ops[i]!);
        let j = i + 1;
        while (j < ops.length && depth > 0) {
          const cur = ops[j]!;
          if (cur.op === 'save') depth += 1;
          else if (cur.op === 'restore') depth -= 1;
          block.push(cur);
          j += 1;
        }
        lastBlock = block;
      }
    }
    return lastBlock;
  }

  function extractUniqueRgbaStrings(styles: readonly string[]): string[] {
    const rgbaSet = new Set<string>();
    const re = /rgba\([^)]+\)/g;
    for (const s of styles) {
      const matches = s.match(re);
      if (matches !== null) {
        for (const m of matches) {
          rgbaSet.add(m);
        }
      }
    }
    return Array.from(rgbaSet).sort();
  }

  it('distinguishes room vs horizontal vs vertical on ALL 5 floors AND yields 5/5 unique corridor color & pure-geometry signatures across Floors 1-5', () => {
    const size = 48;
    const horizColorSigs = new Set<string>();
    const horizGeomSigs = new Set<string>();
    const vertColorSigs = new Set<string>();
    const vertGeomSigs = new Set<string>();

    // 1. Direct single-tile same-origin (0,0) comparison across all 5 floors on identical grid coords (7,3) & (8,3).
    //    Drawing all 3 axes at identical pixel origin (0,0) ensures pure geometric distinction (not pixel-offset noise).
    for (const floor of [1, 2, 3, 4, 5] as const) {
      const horizPairStyles = new Set<string>();
      const vertPairStyles = new Set<string>();
      const horizPairGeoms: string[] = [];
      const vertPairGeoms: string[] = [];

      for (const [gx, gy] of [
        [7, 3],
        [8, 3],
      ] as const) {
        const roomRec = createRecordingCtx();
        const horizRec = createRecordingCtx();
        const vertRec = createRecordingCtx();

        drawThemedFloorSurface(roomRec.ctx, FLOOR_THEMES[floor], gx, gy, 0, 0, size, 'none');
        drawThemedFloorSurface(horizRec.ctx, FLOOR_THEMES[floor], gx, gy, 0, 0, size, 'horizontal');
        drawThemedFloorSurface(vertRec.ctx, FLOOR_THEMES[floor], gx, gy, 0, 0, size, 'vertical');

        expect(roomRec.getSaveDepth()).toBe(0);
        expect(horizRec.getSaveDepth()).toBe(0);
        expect(vertRec.getSaveDepth()).toBe(0);

        const roomGeom = roomRec.ops.map((o) => o.geometry).join('|');
        const horizGeom = horizRec.ops.map((o) => o.geometry).join('|');
        const vertGeom = vertRec.ops.map((o) => o.geometry).join('|');

        expect(horizGeom, `${floor}F (${gx},${gy}) horizontal corridor must differ from room at identical origin`).not.toBe(roomGeom);
        expect(vertGeom, `${floor}F (${gx},${gy}) vertical corridor must differ from room at identical origin`).not.toBe(roomGeom);
        expect(horizGeom, `${floor}F (${gx},${gy}) horizontal corridor must differ from vertical at identical origin`).not.toBe(vertGeom);

        for (const s of horizRec.styles) horizPairStyles.add(s);
        for (const s of vertRec.styles) vertPairStyles.add(s);
        horizPairGeoms.push(horizGeom);
        vertPairGeoms.push(vertGeom);
      }

      horizColorSigs.add(Array.from(horizPairStyles).sort().join(','));
      horizGeomSigs.add(horizPairGeoms.join('||'));
      vertColorSigs.add(Array.from(vertPairStyles).sort().join(','));
      vertGeomSigs.add(vertPairGeoms.join('||'));
    }

    expect(horizColorSigs.size).toBe(5);
    expect(horizGeomSigs.size).toBe(5);
    expect(vertColorSigs.size).toBe(5);
    expect(vertGeomSigs.size).toBe(5);

    // Confirm single-tile 1-bit grayscale (pure geometry) uniqueness across all 5 floors on a single tile (7,3) at (0,0).
    const singleTileHorizGeoms = new Set<string>();
    const singleTileVertGeoms = new Set<string>();
    for (const floor of [1, 2, 3, 4, 5] as const) {
      const hSingle = createRecordingCtx();
      const vSingle = createRecordingCtx();
      drawThemedFloorSurface(hSingle.ctx, FLOOR_THEMES[floor], 7, 3, 0, 0, size, 'horizontal');
      drawThemedFloorSurface(vSingle.ctx, FLOOR_THEMES[floor], 7, 3, 0, 0, size, 'vertical');
      singleTileHorizGeoms.add(hSingle.ops.map((o) => o.geometry).join('|'));
      singleTileVertGeoms.add(vSingle.ops.map((o) => o.geometry).join('|'));
    }
    expect(singleTileHorizGeoms.size).toBe(5);
    expect(singleTileVertGeoms.size).toBe(5);

    // 2. Full static-viewport comparison across ALL 5 floors: room (2,2), horizontal corridor (7,3),
    //    and vertical corridor (3,7) are mutually distinct on EVERY floor 1..5!
    const dungeonW = 15;
    const dungeonH = 11;
    const tileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / dungeonW, (VIEWPORT.height * 0.76) / dungeonH))),
    );
    const pad = tileSize * 2;
    const drawOriginX = Math.round(VIEWPORT.width * 0.5 - ((dungeonW - 1) * 0.5 + 0.5) * tileSize) + pad;
    const drawOriginY = Math.round(VIEWPORT.height * 0.5 - ((dungeonH - 1) * 0.5 + 0.5) * tileSize) + pad;

    const vpHorizGeomByFloor = new Set<string>();
    const vpVertGeomByFloor = new Set<string>();

    for (const floor of [1, 2, 3, 4, 5] as const) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installSpyDom();
      const main = createRecordingCtx();
      drawDungeonViewport(main.ctx, buildCorridorTestDungeon(floor), VIEWPORT.width, VIEWPORT.height, 0, {
        skipPlayerToken: true,
      });
      const sc = activeDom.findStaticDungeonCanvas()!;
      expect(sc).toBeDefined();
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);

      // Normalize tile coordinates by rendering standalone room references at (7,3) and (3,7) so
      // differences reflect pure corridor-vs-room geometry rather than pixel origin offsets.
      const horizOps = extractClippedTileOps(sc.ctxHandle.ops, drawOriginX + 7 * tileSize, drawOriginY + 3 * tileSize, tileSize);
      const vertOps = extractClippedTileOps(sc.ctxHandle.ops, drawOriginX + 3 * tileSize, drawOriginY + 7 * tileSize, tileSize);

      const roomAtHorizRef = createRecordingCtx();
      drawDungeonTile(
        roomAtHorizRef.ctx,
        { floor, gridX: 7, gridY: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: 'none' },
        drawOriginX + 7 * tileSize,
        drawOriginY + 3 * tileSize,
        tileSize,
        0,
      );
      const roomAtVertRef = createRecordingCtx();
      drawDungeonTile(
        roomAtVertRef.ctx,
        { floor, gridX: 3, gridY: 7, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: 'none' },
        drawOriginX + 3 * tileSize,
        drawOriginY + 7 * tileSize,
        tileSize,
        0,
      );

      expect(horizOps.map((o) => o.geometry).join('|'), `${floor}F viewport horiz corridor must differ from room`).not.toBe(
        roomAtHorizRef.ops.map((o) => o.geometry).join('|'),
      );
      expect(vertOps.map((o) => o.geometry).join('|'), `${floor}F viewport vert corridor must differ from room`).not.toBe(
        roomAtVertRef.ops.map((o) => o.geometry).join('|'),
      );

      vpHorizGeomByFloor.add(horizOps.map((o) => o.geometry).join('|'));
      vpVertGeomByFloor.add(vertOps.map((o) => o.geometry).join('|'));
    }

    expect(vpHorizGeomByFloor.size).toBe(5);
    expect(vpVertGeomByFloor.size).toBe(5);
  });

  it('verifies actual rendered geometry of 3F bronze causeway, 4F aqueduct sluice & iron grates, and 5F acoustic standing-wave bell arcs with zero room regression', () => {
    const size = 48;

    // -------------------------------------------------------------------------
    // 0. Zero regression on 3F, 4F, 5F room paving: omitted corridorAxis === 'none' bit-for-bit
    // -------------------------------------------------------------------------
    for (const floor of [3, 4, 5] as const) {
      for (let gy = 0; gy < 4; gy += 1) {
        for (let gx = 0; gx < 4; gx += 1) {
          const omitted = createRecordingCtx();
          const explicitNone = createRecordingCtx();
          drawThemedFloorSurface(omitted.ctx, FLOOR_THEMES[floor], gx, gy, 0, 0, size);
          drawThemedFloorSurface(explicitNone.ctx, FLOOR_THEMES[floor], gx, gy, 0, 0, size, 'none');
          expect(omitted.ops, `${floor}F room (${gx},${gy}) explicit 'none' must match omitted`).toEqual(explicitNone.ops);

          const tileOmitted = createRecordingCtx();
          const tileExplicit = createRecordingCtx();
          drawDungeonTile(
            tileOmitted.ctx,
            { floor, gridX: gx, gridY: gy, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
            0,
            0,
            size,
            0,
          );
          drawDungeonTile(
            tileExplicit.ctx,
            { floor, gridX: gx, gridY: gy, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: 'none' },
            0,
            0,
            size,
            0,
          );
          expect(tileOmitted.ops).toEqual(tileExplicit.ops);
        }
      }
    }

    // -------------------------------------------------------------------------
    // 1. 3F · 镇碑古庭 Ceremonial Bronze Processional Causeway + 3-Variant Walkway (real rendered ops)
    // -------------------------------------------------------------------------
    const p3 = FLOOR_THEMES[3].palette;
    const f3ChannelStyle = withAlpha(p3.crackInk, 0.48);
    const f3TrackBedStyle = withAlpha(p3.crackInk, 0.38);
    const f3MortarStyle = withAlpha(p3.crackInk, 0.74);
    const f3BronzeHiStyle = withAlpha(p3.wallTrimStrong, 0.28);
    const f3BronzeSubStyle = withAlpha(p3.wallTrimSubtle, 0.42);
    const f3BracketStyle = withAlpha(p3.wallTrimStrong, 0.26);
    const f3V1BevelStyle = withAlpha(p3.wallTrimSubtle, 0.32);
    const f3V2OutlineStyle = withAlpha(p3.crackInk, 0.56);
    const f3V2TickStyle = withAlpha(p3.accentMid, 0.22);
    const f3PinStyle = withAlpha(p3.accentMid, 0.32);
    const f3RunnerWashStyles = new Set([
      withAlpha(p3.floorWash, 0.28),
      withAlpha(p3.floorWash, 0.32),
      withAlpha(p3.floorWash, 0.38),
      withAlpha(p3.floorWash, 0.54),
    ]);

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      let sawBrackets = false;
      let sawAshlarCourses = false;
      let sawCenterPin = false;
      let checkedBracketSizes = false;

      for (let i = 0; i < 12; i += 1) {
        const gx = horiz ? 6 + i : 3;
        const gy = horiz ? 3 : 6 + i;
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, axis);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('miter');

        const segs = extractStrokedSegments(rec.ops);
        const rects = extractFillRects(rec.ops);

        // Zero stray diagonal X segments: every single stroked segment must be strictly orthogonal.
        expect(segs.length).toBeGreaterThan(10);
        for (const s of segs) {
          const isAxisAligned = Math.abs(s.x1 - s.x0) < 0.05 || Math.abs(s.y1 - s.y0) < 0.05;
          expect(isAxisAligned, `3F ${axis} (${gx},${gy}) stray diagonal (${s.x0},${s.y0})->(${s.x1},${s.y1})`).toBe(true);
        }

        // Flanking recessed side channels (0..0.14 & 0.86..1.0), elevated runner (0.16..0.84),
        // and recessed central ritual track bed (0.42..0.58) with verified rendered rect bounds.
        const channelRects = rects.filter((r) => r.style === f3ChannelStyle);
        expect(channelRects.length).toBe(2);
        const expectedSideW = size * 0.14;
        if (horiz) {
          expect(channelRects.every((r) => r.x === 0 && r.w === size && Math.abs(r.h - expectedSideW) <= 0.15)).toBe(true);
          expect(channelRects.some((r) => r.y === 0)).toBe(true);
          expect(channelRects.some((r) => Math.abs(r.y - (size - expectedSideW)) <= 0.15)).toBe(true);
        } else {
          expect(channelRects.every((r) => r.y === 0 && r.h === size && Math.abs(r.w - expectedSideW) <= 0.15)).toBe(true);
          expect(channelRects.some((r) => r.x === 0)).toBe(true);
          expect(channelRects.some((r) => Math.abs(r.x - (size - expectedSideW)) <= 0.15)).toBe(true);
        }

        const runnerRects = rects.filter((r) => f3RunnerWashStyles.has(r.style));
        expect(runnerRects.length).toBeGreaterThanOrEqual(1);
        expect(runnerRects.length).toBeLessThanOrEqual(3);
        let runnerAxialTotal = 0;
        for (const rr of runnerRects) {
          if (horiz) {
            expect(rr.y).toBeCloseTo(size * 0.16, 0);
            expect(rr.h).toBeCloseTo(size * 0.68, 0);
            runnerAxialTotal += rr.w;
          } else {
            expect(rr.x).toBeCloseTo(size * 0.16, 0);
            expect(rr.w).toBeCloseTo(size * 0.68, 0);
            runnerAxialTotal += rr.h;
          }
        }
        expect(runnerAxialTotal).toBeCloseTo(size, 0);

        const trackBedRect = rects.find((r) => r.style === f3TrackBedStyle);
        expect(trackBedRect).toBeDefined();
        if (trackBedRect !== undefined) {
          if (horiz) {
            expect(trackBedRect.x).toBe(0);
            expect(trackBedRect.w).toBe(size);
            expect(trackBedRect.y).toBeCloseTo(size * 0.42, 0);
            expect(trackBedRect.h).toBeCloseTo(size * 0.16, 0);
          } else {
            expect(trackBedRect.y).toBe(0);
            expect(trackBedRect.h).toBe(size);
            expect(trackBedRect.x).toBeCloseTo(size * 0.42, 0);
            expect(trackBedRect.w).toBeCloseTo(size * 0.16, 0);
          }
        }

        // Continuous full-tile 0.0 -> 48.0 border mortar seams (0.15=7.2 & 0.85=40.8) and central track grooves (0.42=20.2 & 0.58=27.8).
        const hasFullSpanSeg = (style: string, crossCoord: number): boolean =>
          segs.some((s) =>
            horiz
              ? s.style === style && s.x0 === 0 && s.x1 === size && Math.abs(s.y0 - crossCoord) <= 0.15 && Math.abs(s.y1 - crossCoord) <= 0.15
              : s.style === style && s.y0 === 0 && s.y1 === size && Math.abs(s.x0 - crossCoord) <= 0.15 && Math.abs(s.x1 - crossCoord) <= 0.15,
          );
        expect(hasFullSpanSeg(f3MortarStyle, size * 0.15), `3F ${axis} 0.15 rail seam`).toBe(true);
        expect(hasFullSpanSeg(f3MortarStyle, size * 0.85), `3F ${axis} 0.85 rail seam`).toBe(true);
        expect(hasFullSpanSeg(f3MortarStyle, size * 0.42), `3F ${axis} 0.42 ritual track`).toBe(true);
        expect(hasFullSpanSeg(f3MortarStyle, size * 0.58), `3F ${axis} 0.58 ritual track`).toBe(true);
        expect(hasFullSpanSeg(f3BronzeHiStyle, size * 0.15 + 0.9), `3F ${axis} bronze highlight bevel`).toBe(true);
        expect(hasFullSpanSeg(f3BronzeSubStyle, size * 0.85 - 0.9), `3F ${axis} bronze subtle bevel`).toBe(true);

        // Verify warm metallic accent focal budget (wallTrimStrong strokes + V2 bronze ticks + accentMid pin) stays strictly <= 10% of tile area.
        let warmPxArea = 0;
        for (const s of segs) {
          if (s.style === f3BronzeHiStyle || s.style === f3BracketStyle || s.style === f3V2TickStyle) {
            warmPxArea += Math.hypot(s.x1 - s.x0, s.y1 - s.y0) * s.lineWidth;
          }
        }
        for (const r of rects) {
          if (r.style === f3PinStyle) {
            warmPxArea += r.w * r.h;
          }
        }
        expect(warmPxArea / (size * size), `3F ${axis} (${gx},${gy}) warm metallic focal area <= 10%`).toBeLessThanOrEqual(0.1);

        const bracketSegs = segs.filter((s) => s.style === f3BracketStyle);
        const v1BevelSegs = segs.filter((s) => s.style === f3V1BevelStyle);
        const pinRect = rects.find((r) => r.style === f3PinStyle);

        if (bracketSegs.length > 0) {
          // Variant 0: Staggered twin basalt slabs ([0.36..0.64]*size split) + 4 antique-bronze corner L-brackets.
          expect(bracketSegs.length).toBe(8);
          expect(pinRect).toBeUndefined();
          expect(v1BevelSegs.length).toBe(0);
          const hasStaggeredSplit = segs.some((s) => {
            if (s.style !== f3MortarStyle) return false;
            const isTrans = horiz ? Math.abs(s.x0 - s.x1) <= 0.1 : Math.abs(s.y0 - s.y1) <= 0.1;
            const aPos = horiz ? s.x0 : s.y0;
            const c0 = horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1);
            const c1 = horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1);
            return isTrans && aPos >= size * 0.35 && aPos <= size * 0.65 && Math.abs(c0 - 7.2) <= 0.1 && Math.abs(c1 - 40.8) <= 0.1;
          });
          expect(hasStaggeredSplit, `3F ${axis} (${gx},${gy}) V0 staggered transverse basalt joint`).toBe(true);
          sawBrackets = true;

          // Verify corner brackets stay strictly clear of outer bronze bevel & track bevel even at compact sizes [10, 12, 16, 48].
          if (!checkedBracketSizes) {
            checkedBracketSizes = true;
            for (const checkSz of [10, 12, 16, 48] as const) {
              const cRec = checkSz === size ? rec : createRecordingCtx();
              if (checkSz !== size) {
                drawThemedFloorSurface(cRec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, checkSz, axis);
              }
              const cSegs = extractStrokedSegments(cRec.ops);
              const cBrackets = cSegs.filter((s) => s.style === f3BracketStyle);
              const outerBevel = cSegs.find((s) => s.style === f3BronzeHiStyle && (horiz ? s.y0 < checkSz * 0.5 : s.x0 < checkSz * 0.5));
              const trackBevel = cSegs.find((s) => s.style === f3BronzeSubStyle && (horiz ? s.y0 < checkSz * 0.5 : s.x0 < checkSz * 0.5));
              expect(outerBevel).toBeDefined();
              expect(trackBevel).toBeDefined();
              if (outerBevel !== undefined && trackBevel !== undefined) {
                const bevelClearMin = (horiz ? outerBevel.y0 : outerBevel.x0) + outerBevel.lineWidth * 0.5;
                const trackClearMax = (horiz ? trackBevel.y0 : trackBevel.x0) - trackBevel.lineWidth * 0.5;
                if (checkSz >= 16) {
                  expect(cBrackets.length, `3F ${axis} @${checkSz}px brackets present`).toBe(8);
                }
                for (const b of cBrackets) {
                  const c0 = horiz ? b.y0 : b.x0;
                  const c1 = horiz ? b.y1 : b.x1;
                  const halfW = b.lineWidth * 0.5;
                  if (c0 < checkSz * 0.5) {
                    expect(Math.min(c0, c1) - halfW, `3F ${axis} @${checkSz}px bracket clears outer bevel`).toBeGreaterThanOrEqual(bevelClearMin - 0.1);
                    expect(Math.max(c0, c1) + halfW, `3F ${axis} @${checkSz}px bracket clears track bevel`).toBeLessThanOrEqual(trackClearMax + 0.1);
                  }
                }
              }
            }
          }
        } else if (v1BevelSegs.length > 0) {
          // Variant 1: Three-course ashlar plinth causeway with 4 chiseled shoulder bevels.
          expect(v1BevelSegs.length).toBe(4);
          expect(pinRect).toBeUndefined();
          sawAshlarCourses = true;
        } else {
          // Variant 2: Recessed bronze seal-cartouche collar (11 explicit lineTo + closePath) + center bronze seal pin strictly inside [0.42..0.58].
          expect(pinRect).toBeDefined();
          expect(segs.filter((s) => s.style === f3V2OutlineStyle).length).toBe(11);
          if (pinRect !== undefined) {
            expect(pinRect.x).toBeGreaterThanOrEqual(size * 0.42);
            expect(pinRect.x + pinRect.w).toBeLessThanOrEqual(size * 0.58);
            expect(pinRect.y).toBeGreaterThanOrEqual(size * 0.42);
            expect(pinRect.y + pinRect.h).toBeLessThanOrEqual(size * 0.58);
          }
          expect(bracketSegs.length).toBe(0);
          sawCenterPin = true;
        }
      }
      expect(sawBrackets, `3F ${axis} must exercise V0 bronze corner brackets`).toBe(true);
      expect(sawAshlarCourses, `3F ${axis} must exercise V1 3-course ashlar plinth`).toBe(true);
      expect(sawCenterPin, `3F ${axis} must exercise V2 seal-cartouche + center seal stud`).toBe(true);
    }

    // -------------------------------------------------------------------------
    // 2. 4F · 蚀渊暗渠 Sunken Central Aqueduct Sluice + 3-Variant Center Features (real rendered ops)
    // -------------------------------------------------------------------------
    const p4 = FLOOR_THEMES[4].palette;
    const f4TroughStyle = withAlpha(p4.crackInk, 0.62);
    const f4IronBarStyle = withAlpha(p4.wallTrimSubtle, 0.56);
    const f4IronShadowStyle = withAlpha(p4.abyssBg, 0.72);
    const f4WeirWashStyle = withAlpha(p4.floorWash, 0.42);
    const f4CollarWashStyle = withAlpha(p4.floorWash, 0.44);
    const f4CurbSubStyle = withAlpha(p4.wallTrimSubtle, 0.38);
    const f4CurbHiStyle = withAlpha(p4.wallTrimStrong, 0.18);
    const f4SeepDarkStyle = withAlpha(p4.accentDark, 0.22);
    const f4SeepBrightStyle = withAlpha(p4.accentBright, 0.05);

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      let sawGrateVariant = false;
      let sawWeirVariant = false;
      let sawCollarVariant = false;
      let verifiedSeepCount = 0;

      for (let i = 0; i < 12; i += 1) {
        const gx = horiz ? 6 + i : 3;
        const gy = horiz ? 3 : 6 + i;
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[4], gx, gy, 0, 0, size, axis);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('miter');

        const rects = extractFillRects(rec.ops);
        const segs = extractStrokedSegments(rec.ops);

        // Continuous full-tile 0.0 -> 48.0 recessed central sluice trough strictly inside [0.28*size..0.72*size].
        const troughRect = rects.find((r) => r.style === f4TroughStyle);
        expect(troughRect, `4F ${axis} (${gx},${gy}) sluice trough fillRect`).toBeDefined();
        if (troughRect !== undefined) {
          if (horiz) {
            expect(troughRect.x).toBe(0);
            expect(troughRect.w).toBe(size);
            expect(Math.abs(troughRect.y - size * 0.28)).toBeLessThanOrEqual(0.15);
            expect(Math.abs(troughRect.y + troughRect.h - size * 0.72)).toBeLessThanOrEqual(0.15);
          } else {
            expect(troughRect.y).toBe(0);
            expect(troughRect.h).toBe(size);
            expect(Math.abs(troughRect.x - size * 0.28)).toBeLessThanOrEqual(0.15);
            expect(Math.abs(troughRect.x + troughRect.w - size * 0.72)).toBeLessThanOrEqual(0.15);
          }
        }

        // Wet-slate flanking catwalk washes stay strictly inside outer catwalks [0..0.28] & [0.72..1.0].
        const f4WashStyles = new Set([withAlpha(p4.floorWash, 0.28), withAlpha(p4.floorWash, 0.56)]);
        for (const wr of rects.filter((r) => f4WashStyles.has(r.style))) {
          const cStart = horiz ? wr.y : wr.x;
          const cEnd = horiz ? wr.y + wr.h : wr.x + wr.w;
          const inOuterCatwalk =
            (cStart >= -0.1 && cEnd <= size * 0.28 + 0.15) || (cStart >= size * 0.72 - 0.15 && cEnd <= size + 0.1);
          expect(inOuterCatwalk, `4F ${axis} catwalk wash [${cStart}..${cEnd}] must not bleed into trough`).toBe(true);
        }

        // Raised damp-stone curb lips span full tile 0.0 -> 48.0 AND stay clear of outer calm tide margins
        // ([0.08..0.22] & [0.78..0.92]) including stroke half-width across compact & standard sizes [8, 16, 48, 64].
        const f4MortarStyle = withAlpha(p4.crackInk, 0.78);
        expect(
          segs.some((s) =>
            horiz ? s.style === f4CurbSubStyle && s.x0 === 0 && s.x1 === size : s.style === f4CurbSubStyle && s.y0 === 0 && s.y1 === size,
          ),
        ).toBe(true);
        expect(
          segs.some((s) =>
            horiz ? s.style === f4CurbHiStyle && s.x0 === 0 && s.x1 === size : s.style === f4CurbHiStyle && s.y0 === 0 && s.y1 === size,
          ),
        ).toBe(true);

        // ZERO mortar seams may cut transversely across the recessed central trough (0.28..0.72),
        // keeping the subterranean canal uninterrupted across adjacent tiles.
        for (const ms of segs.filter((s) => s.style === f4MortarStyle)) {
          const isTransverse = horiz ? Math.abs(ms.x0 - ms.x1) < 0.05 : Math.abs(ms.y0 - ms.y1) < 0.05;
          if (isTransverse) {
            const cMin = horiz ? Math.min(ms.y0, ms.y1) : Math.min(ms.x0, ms.x1);
            const cMax = horiz ? Math.max(ms.y0, ms.y1) : Math.max(ms.x0, ms.x1);
            const outsideTrough = cMax <= size * 0.28 + 0.15 || cMin >= size * 0.72 - 0.15;
            expect(outsideTrough, `4F ${axis} mortar seam [${cMin}..${cMax}] must not cross trough`).toBe(true);
          }
        }

        if (i === 0) {
          for (const checkSz of [8, 16, 48, 64] as const) {
            const cRec = checkSz === size ? rec : createRecordingCtx();
            if (checkSz !== size) {
              drawThemedFloorSurface(cRec.ctx, FLOOR_THEMES[4], gx, gy, 0, 0, checkSz, axis);
            }
            const curbSegs = extractStrokedSegments(cRec.ops).filter(
              (s) => s.style === f4CurbSubStyle || s.style === f4CurbHiStyle,
            );
            expect(curbSegs.length).toBe(3);
            for (const cs of curbSegs) {
              const cross = horiz ? cs.y0 : cs.x0;
              const halfW = cs.lineWidth * 0.5;
              expect(cross - halfW, `4F ${axis} @${checkSz}px curb lip clears 0.22 calm margin`).toBeGreaterThanOrEqual(
                checkSz * 0.22 - 0.06,
              );
              expect(cross + halfW, `4F ${axis} @${checkSz}px curb lip clears 0.78 calm margin`).toBeLessThanOrEqual(
                checkSz * 0.78 + 0.06,
              );
            }
          }
        }

        // Layer A center channel feature: 3-bar transverse iron grate OR staggered weir-baffles OR twin sluice collar plates.
        const barSegs = segs.filter((s) => s.style === f4IronBarStyle);
        const shadowSegs = segs.filter((s) => s.style === f4IronShadowStyle);
        const isWeirTile = rects.some((r) => r.style === f4WeirWashStyle);
        const isCollarTile = rects.some((r) => r.style === f4CollarWashStyle);
        expect(barSegs.length === 0 || barSegs.length === 3, `4F ${axis} barCount=${barSegs.length}`).toBe(true);
        expect(shadowSegs.length).toBe(barSegs.length);
        if (barSegs.length === 3) sawGrateVariant = true;
        if (isWeirTile) sawWeirVariant = true;
        if (isCollarTile) sawCollarVariant = true;

        for (const bar of [...barSegs, ...shadowSegs]) {
          if (horiz) {
            // Perpendicular to horizontal corridor -> vertical rung spanning strictly inside y ∈ [0.28*48..0.72*48].
            expect(Math.abs(bar.x0 - bar.x1)).toBeLessThan(0.05);
            expect(bar.x0).toBeGreaterThan(size * 0.18);
            expect(bar.x0).toBeLessThan(size * 0.86);
            expect(bar.y0).toBeGreaterThan(size * 0.28);
            expect(bar.y1).toBeLessThan(size * 0.72);
          } else {
            // Perpendicular to vertical corridor -> horizontal rung spanning strictly inside x ∈ [0.28*48..0.72*48].
            expect(Math.abs(bar.y0 - bar.y1)).toBeLessThan(0.05);
            expect(bar.y0).toBeGreaterThan(size * 0.18);
            expect(bar.y0).toBeLessThan(size * 0.86);
            expect(bar.x0).toBeGreaterThan(size * 0.28);
            expect(bar.x1).toBeLessThan(size * 0.72);
          }
        }

        // Verdigris mineral seepage anchored directly along trough curbs (0.28*size or 0.72*size).
        for (let idx = 0; idx < rec.ops.length; idx += 1) {
          const op = rec.ops[idx];
          if (op !== undefined && op.op === 'fill' && op.style === f4SeepDarkStyle) {
            let lastTranslate: readonly [number, number] | null = null;
            for (let j = idx - 1; j >= 0; j -= 1) {
              const prevOp = rec.ops[j];
              if (prevOp !== undefined && prevOp.op === 'translate') {
                const tm = /^translate\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(prevOp.geometry);
                if (tm !== null) {
                  lastTranslate = [Number(tm[1]), Number(tm[2])];
                }
                break;
              }
            }
            expect(lastTranslate).not.toBeNull();
            if (lastTranslate !== null) {
              const crossVal = horiz ? lastTranslate[1] : lastTranslate[0];
              const axisVal = horiz ? lastTranslate[0] : lastTranslate[1];
              const onCurb =
                Math.abs(crossVal - size * 0.28) <= 0.15 || Math.abs(crossVal - size * 0.72) <= 0.15;
              expect(onCurb, `4F ${axis} seepage cross=${crossVal} must anchor on 0.28 or 0.72 curb`).toBe(true);
              expect(axisVal).toBeGreaterThanOrEqual(size * 0.24 - 0.1);
              expect(axisVal).toBeLessThanOrEqual(size * 0.76 + 0.1);
              expect(rec.styles.includes(f4SeepBrightStyle)).toBe(true);
              verifiedSeepCount += 1;
            }
          }
        }
      }

      // Deterministic 3-bar grate, weir-baffle, collar plates, and curb seepage all appear across the 12-tile stretch.
      expect(sawGrateVariant, `4F ${axis} must exercise 3-bar iron grate variant`).toBe(true);
      expect(sawWeirVariant, `4F ${axis} must exercise staggered weir-baffle variant`).toBe(true);
      expect(sawCollarVariant, `4F ${axis} must exercise twin sluice collar variant`).toBe(true);
      expect(verifiedSeepCount, `4F ${axis} must emit curb verdigris seepage`).toBeGreaterThan(0);
    }

    // -------------------------------------------------------------------------
    // 3. 5F · 幽鸣钟廊 Acoustic Resonance Rails + Directional Standing-Wave Bell Arcs
    // -------------------------------------------------------------------------
    const p5 = FLOOR_THEMES[5].palette;
    const f5ChamberStyle = withAlpha(p5.crackInk, 0.48);
    const f5RailGrooveStyle = withAlpha(p5.crackInk, 0.72);
    const f5GuideRailStyle = withAlpha(p5.wallTrimSubtle, 0.44);
    const f5OuterArcStyle = withAlpha(p5.crackInk, 0.6);
    const f5ValidResonantStyles = new Set<string>([
      withAlpha(p5.wallTrimSubtle, 0.36),
      withAlpha(p5.accentBright, 0.2),
      withAlpha(PALETTE.clanEmber, 0.2),
    ]);

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      const observedResonantStyles = new Set<string>();
      const prevTileTrailingStyle: Array<string | null> = [];
      let sawCenterCrescents = false;
      let sawNonCrescentNave = false;

      for (let i = 0; i < 16; i += 1) {
        const gx = horiz ? 6 + i : 3;
        const gy = horiz ? 3 : 6 + i;
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[5], gx, gy, 0, 0, size, axis);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('miter');

        const rects = extractFillRects(rec.ops);
        const segs = extractStrokedSegments(rec.ops);
        const arcs = extractStrokedArcs(rec.ops);

        // Flanking recessed sound-chambers (0..0.15 & 0.85..1.0), continuous mortar grooves (0.15/0.85),
        // and continuous parallel bronze-amethyst acoustic guide rails (0.16/0.84) across 0.0 -> 48.0.
        const chamberRects = rects.filter((r) => r.style === f5ChamberStyle);
        expect(chamberRects.length).toBe(2);
        const expectedChamberW = size * 0.15;
        if (horiz) {
          expect(chamberRects.every((r) => r.x === 0 && r.w === size && Math.abs(r.h - expectedChamberW) <= 0.15)).toBe(true);
          expect(chamberRects.some((r) => r.y === 0)).toBe(true);
          expect(chamberRects.some((r) => Math.abs(r.y - (size - expectedChamberW)) <= 0.15)).toBe(true);
        } else {
          expect(chamberRects.every((r) => r.y === 0 && r.h === size && Math.abs(r.w - expectedChamberW) <= 0.15)).toBe(true);
          expect(chamberRects.some((r) => r.x === 0)).toBe(true);
          expect(chamberRects.some((r) => Math.abs(r.x - (size - expectedChamberW)) <= 0.15)).toBe(true);
        }
        const hasFullRail = (style: string, crossCoord: number): boolean =>
          segs.some((s) =>
            horiz
              ? s.style === style && s.x0 === 0 && s.x1 === size && Math.abs(s.y0 - crossCoord) <= 0.15 && Math.abs(s.y1 - crossCoord) <= 0.15
              : s.style === style && s.y0 === 0 && s.y1 === size && Math.abs(s.x0 - crossCoord) <= 0.15 && Math.abs(s.x1 - crossCoord) <= 0.15,
          );
        expect(hasFullRail(f5RailGrooveStyle, size * 0.15), `5F ${axis} 0.15 mortar rail`).toBe(true);
        expect(hasFullRail(f5RailGrooveStyle, size * 0.85), `5F ${axis} 0.85 mortar rail`).toBe(true);
        expect(hasFullRail(f5GuideRailStyle, size * 0.16), `5F ${axis} 0.16 guide rail`).toBe(true);
        expect(hasFullRail(f5GuideRailStyle, size * 0.84), `5F ${axis} 0.84 guide rail`).toBe(true);

        // Directional standing-wave bell arcs: 2 continuous shared-edge crackInk@0.60 arcs on every tile
        // (+ 2 optional center crescents on crescent-motif tiles -> 2 or 4 total) + 2 inner harmonic filament arcs.
        const outerArcs = arcs.filter((a) => a.style === f5OuterArcStyle);
        const innerArcs = arcs.filter((a) => f5ValidResonantStyles.has(a.style));
        const sharedEdgeOuterArcs = outerArcs.filter((a) => (horiz ? a.cx === 0 || a.cx === size : a.cy === 0 || a.cy === size));
        expect(sharedEdgeOuterArcs.length, `5F ${axis} (${gx},${gy}) must emit 2 shared-edge outer standing-wave arcs`).toBe(2);
        expect(outerArcs.length === 2 || outerArcs.length === 4, `5F ${axis} (${gx},${gy}) outer arcs=${outerArcs.length}`).toBe(true);
        if (outerArcs.length === 4) sawCenterCrescents = true;
        else sawNonCrescentNave = true;
        expect(innerArcs.length).toBe(2);

        // Sample 25 points along EVERY rendered arc across sizes [8, 10, 12, 16, 48, 64] and verify:
        // (a) moveTo precedes every arc at its exact start point (zero accidental Canvas2D chord lines), and
        // (b) actual painted stroke extent (centerline +/- lineWidth*0.5) has ZERO bleed outside [0..sz] AND nave [0.18*sz..0.82*sz]!
        for (const checkSz of [8, 10, 12, 16, 48, 64] as const) {
          const checkRec = checkSz === size ? rec : createRecordingCtx();
          if (checkSz !== size) {
            drawThemedFloorSurface(checkRec.ctx, FLOOR_THEMES[5], gx, gy, 0, 0, checkSz, axis);
            expect(checkRec.getSaveDepth()).toBe(0);
          }
          const szArcs = extractStrokedArcs(checkRec.ops);
          expect(szArcs.length, `5F ${axis} @${checkSz}px must emit standing-wave arcs`).toBeGreaterThanOrEqual(4);
          const naveMin = checkSz * 0.18;
          const naveMax = checkSz * 0.82;
          const quantTol = 0.08;
          for (const a of szArcs) {
            expect(a.end).toBeGreaterThan(a.start);
            expect(a.prevMoveTo, `5F ${axis} @${checkSz}px arc must have matching moveTo`).not.toBeNull();
            const startX = a.cx + a.r * Math.cos(a.start);
            const startY = a.cy + a.r * Math.sin(a.start);
            expect(Math.abs(a.prevMoveTo![0] - startX), `5F ${axis} @${checkSz}px arc moveTo X matches start`).toBeLessThanOrEqual(0.15);
            expect(Math.abs(a.prevMoveTo![1] - startY), `5F ${axis} @${checkSz}px arc moveTo Y matches start`).toBeLessThanOrEqual(0.15);

            const halfStroke = a.lineWidth * 0.5;
            for (let s = 0; s <= 24; s += 1) {
              const theta = a.start + ((a.end - a.start) * s) / 24;
              const cosT = Math.cos(theta);
              const sinT = Math.sin(theta);
              const px = a.cx + a.r * cosT;
              const py = a.cy + a.r * sinT;
              const radDx = halfStroke * Math.abs(cosT);
              const radDy = halfStroke * Math.abs(sinT);
              expect(px - radDx, `5F ${axis} @${checkSz}px painted arc xMin inside [0..${checkSz}]`).toBeGreaterThanOrEqual(-quantTol);
              expect(px + radDx, `5F ${axis} @${checkSz}px painted arc xMax inside [0..${checkSz}]`).toBeLessThanOrEqual(checkSz + quantTol);
              expect(py - radDy, `5F ${axis} @${checkSz}px painted arc yMin inside [0..${checkSz}]`).toBeGreaterThanOrEqual(-quantTol);
              expect(py + radDy, `5F ${axis} @${checkSz}px painted arc yMax inside [0..${checkSz}]`).toBeLessThanOrEqual(checkSz + quantTol);
              const crossPt = horiz ? py : px;
              const crossHalf = horiz ? radDy : radDx;
              expect(
                crossPt - crossHalf,
                `5F ${axis} @${checkSz}px painted arc crossMin=${(crossPt - crossHalf).toFixed(2)} inside nave [${naveMin.toFixed(2)}..${naveMax.toFixed(2)}]`,
              ).toBeGreaterThanOrEqual(naveMin - quantTol);
              expect(
                crossPt + crossHalf,
                `5F ${axis} @${checkSz}px painted arc crossMax=${(crossPt + crossHalf).toFixed(2)} inside nave [${naveMin.toFixed(2)}..${naveMax.toFixed(2)}]`,
              ).toBeLessThanOrEqual(naveMax + quantTol);
            }
          }
        }

        // Verify shared-seam harmonic filament continuity between adjacent corridor tiles!
        const leadingArc = innerArcs.find((a) => (horiz ? a.cx === 0 : a.cy === 0));
        const trailingArc = innerArcs.find((a) => (horiz ? a.cx === size : a.cy === size));
        expect(leadingArc).toBeDefined();
        expect(trailingArc).toBeDefined();
        observedResonantStyles.add(leadingArc!.style);
        observedResonantStyles.add(trailingArc!.style);
        if (i > 0) {
          expect(
            leadingArc!.style,
            `5F ${axis} seam continuity between tile ${i - 1} and ${i}`,
          ).toBe(prevTileTrailingStyle[i - 1]);
        }
        prevTileTrailingStyle.push(trailingArc!.style);
      }

      // All 3 deterministic harmonic vein styles (amethyst, echo blue, ember brass) exercise across corridor runs,
      // and both crescent-nave and quiet/stud-nave corridor tiles appear across the 16-tile stretch.
      expect(observedResonantStyles.has(withAlpha(p5.wallTrimSubtle, 0.36))).toBe(true);
      expect(observedResonantStyles.has(withAlpha(p5.accentBright, 0.2))).toBe(true);
      expect(observedResonantStyles.has(withAlpha(PALETTE.clanEmber, 0.2))).toBe(true);
      expect(sawCenterCrescents, `5F ${axis} must exercise center standing-wave crescent motif`).toBe(true);
      expect(sawNonCrescentNave, `5F ${axis} must exercise non-crescent central nave variation`).toBe(true);
    }
  });

  it('enforces fog-of-war security & bit-for-bit tryIncrementalStaticPatch parity on 3F, 4F, and 5F corridor flank reveals (both H and V)', () => {
    const dungeonW = 15;
    const dungeonH = 11;
    const tileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / dungeonW, (VIEWPORT.height * 0.76) / dungeonH))),
    );
    const pad = tileSize * 2;
    const drawOriginX = Math.round(VIEWPORT.width * 0.5 - ((dungeonW - 1) * 0.5 + 0.5) * tileSize) + pad;
    const drawOriginY = Math.round(VIEWPORT.height * 0.5 - ((dungeonH - 1) * 0.5 + 0.5) * tileSize) + pad;
    const targets: readonly (readonly [string, number, number])[] = [
      ['horizontal', 7, 3],
      ['vertical', 3, 7],
    ];

    for (const floor of [3, 4, 5] as const) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installSpyDom();
      const main = createRecordingCtx();

      // Frame 0: flanking walls hidden -> corridor tiles MUST render identically to room paving ('none'), zero leak!
      const hiddenFlanksView = buildCorridorTestDungeon(floor, { hideCorridorFlanks: true });
      drawDungeonViewport(main.ctx, hiddenFlanksView, VIEWPORT.width, VIEWPORT.height, 0.1, { skipPlayerToken: true });
      const sc = activeDom.findStaticDungeonCanvas()!;
      expect(sc).toBeDefined();
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);

      const hiddenOpsByTarget: RecordedOp[][] = [];
      for (const [axisLabel, gx, gy] of targets) {
        const pxX = drawOriginX + gx * tileSize;
        const pxY = drawOriginY + gy * tileSize;
        const hiddenTileOps = extractClippedTileOps(sc.ctxHandle.ops, pxX, pxY, tileSize);
        hiddenOpsByTarget.push(hiddenTileOps);

        const roomRef = createRecordingCtx();
        drawDungeonTile(
          roomRef.ctx,
          { floor, gridX: gx, gridY: gy, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: 'none' },
          pxX,
          pxY,
          tileSize,
          0,
        );
        expect(hiddenTileOps, `${floor}F ${axisLabel} (${gx},${gy}) hidden flanks must match room paving`).toEqual(roomRef.ops);
      }

      // Frame 1: PARTIAL flank reveal (only north wall for H / west wall for V revealed; south/east remain 'hidden') ->
      //          incremental patch runs, yet corridor tiles MUST STILL render identically to room paving ('none') with ZERO leak!
      sc.ctxHandle.reset();
      const partialFlankView = buildCorridorTestDungeon(floor, { hideCorridorFlanks: 'south_east_only' });
      drawDungeonViewport(main.ctx, partialFlankView, VIEWPORT.width, VIEWPORT.height, 0.15, { skipPlayerToken: true });
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.counts.clearRect, `${floor}F partial flank reveal must use incremental static patch`).toBe(1);
      for (let tIdx = 0; tIdx < targets.length; tIdx += 1) {
        const [axisLabel, gx, gy] = targets[tIdx]!;
        const partialOps = extractClippedTileOps(
          sc.ctxHandle.ops,
          drawOriginX + gx * tileSize,
          drawOriginY + gy * tileSize,
          tileSize,
        );
        expect(
          partialOps,
          `${floor}F ${axisLabel} (${gx},${gy}) with only 1 of 2 flanks visible must still render as room ('none')`,
        ).toEqual(hiddenOpsByTarget[tIdx]);
      }

      // Frame 2: reveal remaining flanking walls ('hidden' -> 'visible') -> incremental patch MUST dirty & repaint both H and V
      // corridor tiles via tryIncrementalStaticPatch (clearRect === 1, saveDepth === 0) matching cold redraw bit-for-bit!
      sc.ctxHandle.reset();
      const revealedView = buildCorridorTestDungeon(floor, { hideCorridorFlanks: false });
      drawDungeonViewport(main.ctx, revealedView, VIEWPORT.width, VIEWPORT.height, 0.2, { skipPlayerToken: true });
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.counts.clearRect, `${floor}F corridor flank reveal must use incremental static patch`).toBe(1);

      const patchedOpsByTarget: RecordedOp[][] = targets.map(([, gx, gy]) =>
        extractClippedTileOps(sc.ctxHandle.ops, drawOriginX + gx * tileSize, drawOriginY + gy * tileSize, tileSize),
      );

      // Fresh cold redraw of revealedView must match incrementally patched corridor tiles bit-for-bit!
      disposeTileCaches();
      activeDom.restore();
      activeDom = installSpyDom();
      const coldMain = createRecordingCtx();
      drawDungeonViewport(coldMain.ctx, revealedView, VIEWPORT.width, VIEWPORT.height, 0.2, { skipPlayerToken: true });
      const coldSc = activeDom.findStaticDungeonCanvas()!;

      for (let tIdx = 0; tIdx < targets.length; tIdx += 1) {
        const [axisLabel, gx, gy] = targets[tIdx]!;
        const patchedOps = patchedOpsByTarget[tIdx]!;
        const coldOps = extractClippedTileOps(
          coldSc.ctxHandle.ops,
          drawOriginX + gx * tileSize,
          drawOriginY + gy * tileSize,
          tileSize,
        );
        expect(patchedOps.length, `${floor}F ${axisLabel} patched ops`).toBeGreaterThan(15);
        expect(patchedOps, `${floor}F ${axisLabel} must switch away from hidden-flank room paving`).not.toEqual(
          hiddenOpsByTarget[tIdx],
        );
        expect(patchedOps, `${floor}F ${axisLabel} incremental patch must equal cold redraw bit-for-bit`).toEqual(coldOps);
      }

      // Explored-fog corridor tiles with explored flanking walls keep directional corridor paving under the 50% abyssBg veil!
      disposeTileCaches();
      activeDom.restore();
      activeDom = installSpyDom();
      const expMain = createRecordingCtx();
      const exploredView = buildCorridorTestDungeon(floor, { exploredCorridors: true });
      drawDungeonViewport(expMain.ctx, exploredView, VIEWPORT.width, VIEWPORT.height, 0.25, { skipPlayerToken: true });
      const expSc = activeDom.findStaticDungeonCanvas()!;
      for (const [axisLabel, gx, gy] of targets) {
        const pxX = drawOriginX + gx * tileSize;
        const pxY = drawOriginY + gy * tileSize;
        const expOps = extractClippedTileOps(expSc.ctxHandle.ops, pxX, pxY, tileSize);
        const expRef = createRecordingCtx();
        drawDungeonTile(
          expRef.ctx,
          {
            floor,
            gridX: gx,
            gridY: gy,
            walkable: true,
            fog: 'explored',
            marker: 'none',
            hasLantern: false,
            corridorAxis: axisLabel as CorridorAxis,
          },
          pxX,
          pxY,
          tileSize,
          0,
        );
        expect(expOps, `${floor}F explored ${axisLabel} corridor must match explored drawDungeonTile`).toEqual(expRef.ops);
      }

      // Combined scroll shift (hasShift: camera moves 3 tiles -> exceeds pad = 2 tiles) + corridor flank reveal
      // on the same frame must achieve bit-for-bit parity with a cold redraw via tryIncrementalStaticPatch!
      disposeTileCaches();
      activeDom.restore();
      activeDom = installSpyDom();
      const shiftMain = createRecordingCtx();
      drawDungeonViewport(shiftMain.ctx, hiddenFlanksView, VIEWPORT.width, VIEWPORT.height, 0.3, {
        skipPlayerToken: true,
        cameraX: 5,
        cameraY: 5,
      });
      const shiftSc = activeDom.findStaticDungeonCanvas()!;
      shiftSc.ctxHandle.reset();
      drawDungeonViewport(shiftMain.ctx, revealedView, VIEWPORT.width, VIEWPORT.height, 0.35, {
        skipPlayerToken: true,
        cameraX: 8,
        cameraY: 5,
      });
      expect(shiftSc.ctxHandle.getSaveDepth()).toBe(0);
      expect(shiftSc.ctxHandle.counts.drawImage, `${floor}F scroll shift must self-blit static cache`).toBe(1);
      expect(shiftSc.ctxHandle.counts.clearRect, `${floor}F scroll shift + flank reveal must use incremental patch`).toBe(1);
      const shiftedDrawOriginX = Math.round(VIEWPORT.width * 0.5 - (8 + 0.5) * tileSize) + pad;
      const shiftedDrawOriginY = Math.round(VIEWPORT.height * 0.5 - (5 + 0.5) * tileSize) + pad;
      const shiftedPatchedHoriz = extractClippedTileOps(
        shiftSc.ctxHandle.ops,
        shiftedDrawOriginX + 7 * tileSize,
        shiftedDrawOriginY + 3 * tileSize,
        tileSize,
      );

      disposeTileCaches();
      activeDom.restore();
      activeDom = installSpyDom();
      const coldShiftMain = createRecordingCtx();
      drawDungeonViewport(coldShiftMain.ctx, revealedView, VIEWPORT.width, VIEWPORT.height, 0.35, {
        skipPlayerToken: true,
        cameraX: 8,
        cameraY: 5,
      });
      const coldShiftSc = activeDom.findStaticDungeonCanvas()!;
      const coldShiftedHoriz = extractClippedTileOps(
        coldShiftSc.ctxHandle.ops,
        shiftedDrawOriginX + 7 * tileSize,
        shiftedDrawOriginY + 3 * tileSize,
        tileSize,
      );
      expect(shiftedPatchedHoriz.length).toBeGreaterThan(15);
      expect(shiftedPatchedHoriz, `${floor}F shifted + revealed corridor must match cold redraw bit-for-bit`).toEqual(coldShiftedHoriz);
    }
  });

  it('meets WCAG 2.1 AA (>= 4.5:1) & Machado P/D/T CVD (>= 4.5:1) on worst-case 3F/4F/5F corridor surfaces, keeps 4F corrodeTide crisp, sustains 0 steady-state redraws & 0 WITH_ALPHA_CACHE churn, and passes edge-case resilience', () => {
    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;

    const allElevenRoomMarkerColors: Readonly<Record<Exclude<RoomMarker, 'none'>, string>> = {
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

    const allForegroundAndMarkerTokens: readonly (readonly [string, string])[] = [
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ...Object.entries(allElevenRoomMarkerColors).map(([k, v]) => [`marker:${k}`, v] as const),
    ];

    // 1. Worst-case composited 3F, 4F, and 5F corridor surfaces stay strictly dark (L <= 0.022) and
    //    clear >= 4.5:1 in Normal vision AND Machado P/D/T CVD against ALL foreground tokens & ALL 11 room markers.
    const p3 = FLOOR_THEMES[3].palette;
    const p4 = FLOOR_THEMES[4].palette;
    const p5 = FLOOR_THEMES[5].palette;

    const worstCorridorSurfaces = [
      ['3F corridor worst bronze causeway (floorWash@0.54)', blendHex(p3.floorWash, p3.floorBase, 0.54)],
      ['4F corridor worst wet-slate catwalk (floorWash@0.56)', blendHex(p4.floorWash, p4.floorBase, 0.56)],
      ['4F corridor worst recessed trough (crackInk@0.62)', blendHex(p4.crackInk, p4.floorBase, 0.62)],
      ['5F corridor worst obsidian nave (floorWash@0.56)', blendHex(p5.floorWash, p5.floorBase, 0.56)],
    ] as const;

    for (const [surfaceLabel, bgRgb] of worstCorridorSurfaces) {
      const bgLum = rgbLuminance(bgRgb.r, bgRgb.g, bgRgb.b);
      expect(bgLum, `${surfaceLabel} luminance must stay dark (<= 0.022)`).toBeLessThanOrEqual(0.022);

      for (const [fgLabel, fgHex] of allForegroundAndMarkerTokens) {
        const fgRgb = hexToRgb(fgHex);
        const normalCr = lumContrastRatio(rgbLuminance(fgRgb.r, fgRgb.g, fgRgb.b), bgLum);
        expect(
          normalCr,
          `${surfaceLabel} vs ${fgLabel} [Normal] = ${normalCr.toFixed(2)}:1`,
        ).toBeGreaterThanOrEqual(4.5);

        for (const [modeName, matrix] of cvdModes) {
          const cvdCr = lumContrastRatio(
            simulatedLuminanceRgb(fgRgb.r, fgRgb.g, fgRgb.b, matrix),
            simulatedLuminanceRgb(bgRgb.r, bgRgb.g, bgRgb.b, matrix),
          );
          expect(
            cvdCr,
            `${surfaceLabel} vs ${fgLabel} [${modeName}] = ${cvdCr.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // 2. Steady-state StaticDungeonCache reuse (0 static redraws) & 0 WITH_ALPHA_CACHE churn across 3F, 4F, and 5F
    //    room+corridor dungeons (including flooded 4F corridor tiles across calm/warning/surge tide phases!).
    for (const floor of [3, 4, 5] as const) {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installSpyDom();
      const main = createRecordingCtx();
      const floodedMask = Array<boolean>(15 * 11).fill(false);
      floodedMask[3 * 15 + 7] = true; // horizontal 4F corridor tile
      floodedMask[7 * 15 + 3] = true; // vertical 4F corridor tile
      const baseView = buildCorridorTestDungeon(
        floor,
        floor === 3
          ? { patrolLanterns: [{ x: 7, y: 3, lightRadius: 3 }] }
          : floor === 4
            ? { corrodeTide: { phase: 'warning', floodedMask } }
            : undefined,
      );

      // Cold frame 0
      drawDungeonViewport(main.ctx, baseView, VIEWPORT.width, VIEWPORT.height, 0, { skipPlayerToken: true });
      const sc = activeDom.findStaticDungeonCanvas()!;
      expect(sc).toBeDefined();
      expect(sc.ctxHandle.counts.stroke).toBeGreaterThan(120);

      // Steady frames across multiple timestamps & cloned refs: 0 static redraws & 0 WITH_ALPHA_CACHE churn!
      let refRgba: string[] | null = null;
      for (const sampleT of [0.19, 0.47, 1.23, 2.61] as const) {
        sc.ctxHandle.reset();
        main.reset();
        const cloned: DungeonRenderView = {
          ...baseView,
          cells: baseView.cells.map((c) => ({ ...c })),
        };
        drawDungeonViewport(main.ctx, cloned, VIEWPORT.width, VIEWPORT.height, sampleT, { skipPlayerToken: true });
        expect(main.getSaveDepth()).toBe(0);
        expect(sc.ctxHandle.counts.stroke, `${floor}F steady frame t=${sampleT}: 0 static strokes`).toBe(0);
        expect(sc.ctxHandle.counts.fill, `${floor}F steady frame t=${sampleT}: 0 static fills`).toBe(0);
        expect(sc.ctxHandle.counts.fillRect, `${floor}F steady frame t=${sampleT}: 0 static fillRects`).toBe(0);
        expect(sc.ctxHandle.counts.clearRect, `${floor}F steady frame t=${sampleT}: 0 static clearRects`).toBe(0);

        const rgbaSet = extractUniqueRgbaStrings(main.styles);
        if (refRgba === null) refRgba = rgbaSet;
        else expect(rgbaSet, `${floor}F steady frame t=${sampleT}: 0 WITH_ALPHA_CACHE churn`).toEqual(refRgba);
      }

      // On 4F, cycling calm -> warning -> surge corrodeTide across flooded corridor tiles triggers 0 static redraws
      // and emits distinct tide overlay ops above the static aqueduct sluice buffer.
      if (floor === 4) {
        const tidePhaseGeoms = new Set<string>();
        for (const phase of ['calm', 'warning', 'surge'] as const) {
          sc.ctxHandle.reset();
          main.reset();
          drawDungeonViewport(
            main.ctx,
            buildCorridorTestDungeon(4, { corrodeTide: { phase, floodedMask } }),
            VIEWPORT.width,
            VIEWPORT.height,
            0.5,
            { skipPlayerToken: true },
          );
          expect(main.getSaveDepth()).toBe(0);
          expect(sc.ctxHandle.counts.stroke, `4F corridor tide phase=${phase}: 0 static strokes`).toBe(0);
          expect(sc.ctxHandle.counts.fillRect, `4F corridor tide phase=${phase}: 0 static fillRects`).toBe(0);
          tidePhaseGeoms.add(main.ops.map((o) => o.geometry).join('|'));
        }
        expect(tidePhaseGeoms.size).toBe(3);
      }
    }

    // 2b. Direct fallback viewport path (no DOM document) also renders 3F/4F/5F corridors identically to static cache!
    disposeTileCaches();
    if (activeDom !== null) {
      activeDom.restore();
      activeDom = null;
    }
    const dungeonW = 15;
    const dungeonH = 11;
    const directTileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / dungeonW, (VIEWPORT.height * 0.76) / dungeonH))),
    );
    const directOriginX = Math.round(VIEWPORT.width * 0.5 - ((dungeonW - 1) * 0.5 + 0.5) * directTileSize);
    const directOriginY = Math.round(VIEWPORT.height * 0.5 - ((dungeonH - 1) * 0.5 + 0.5) * directTileSize);
    for (const floor of [3, 4, 5] as const) {
      const directRec = createRecordingCtx();
      drawDungeonViewport(directRec.ctx, buildCorridorTestDungeon(floor), VIEWPORT.width, VIEWPORT.height, 0, {
        skipPlayerToken: true,
      });
      expect(directRec.getSaveDepth()).toBe(0);
      const directHoriz = extractClippedTileOps(
        directRec.ops,
        directOriginX + 7 * directTileSize,
        directOriginY + 3 * directTileSize,
        directTileSize,
      );
      const refHoriz = createRecordingCtx();
      drawDungeonTile(
        refHoriz.ctx,
        { floor, gridX: 7, gridY: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: 'horizontal' },
        directOriginX + 7 * directTileSize,
        directOriginY + 3 * directTileSize,
        directTileSize,
        0,
      );
      expect(directHoriz, `${floor}F direct fallback horizontal corridor must match drawDungeonTile`).toEqual(refHoriz.ops);
    }

    // 3. Edge-case resilience across 3F, 4F, and 5F: negative grid & canvas coords, tiny-to-large sizes [1, 4, 8, 16, 48, 64],
    //    degenerate/non-finite inputs, polluted lineCap/lineJoin restoration ('butt' / 'miter'), saveDepth === 0, and invalid corridorAxis fallback.
    const axes: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];
    for (const floor of [3, 4, 5] as const) {
      for (const axis of axes) {
        for (const sz of [1, 4, 8, 16, 48, 64] as const) {
          for (const [ox, oy] of [
            [0, 0],
            [-96, -144],
          ] as const) {
            const recA = createRecordingCtx();
            const recB = createRecordingCtx();
            recA.ctx.lineCap = 'round';
            recA.ctx.lineJoin = 'bevel';
            recB.ctx.lineCap = 'square';
            recB.ctx.lineJoin = 'round';
            drawThemedFloorSurface(recA.ctx, FLOOR_THEMES[floor], -3, -5, ox, oy, sz, axis);
            drawThemedFloorSurface(recB.ctx, FLOOR_THEMES[floor], -3, -5, ox, oy, sz, axis);
            expect(recA.getSaveDepth()).toBe(0);
            expect(recB.getSaveDepth()).toBe(0);
            expect(recA.ctx.lineCap, `${floor}F ${axis} @${sz}px (${ox},${oy}) lineCap`).toBe('butt');
            expect(recA.ctx.lineJoin, `${floor}F ${axis} @${sz}px (${ox},${oy}) lineJoin`).toBe('miter');
            expect(recB.ctx.lineCap, `${floor}F ${axis} @${sz}px (${ox},${oy}) lineCap`).toBe('butt');
            expect(recB.ctx.lineJoin, `${floor}F ${axis} @${sz}px (${ox},${oy}) lineJoin`).toBe('miter');
            expect(recA.ops).toEqual(recB.ops);
          }
        }

        // Degenerate / non-finite size & coordinate inputs must safely no-op with 0 ops & saveDepth === 0.
        for (const [gx, gy, ox, oy, badSz] of [
          [2, 3, 0, 0, 0],
          [2, 3, 0, 0, -16],
          [2, 3, 0, 0, Number.NaN],
          [2, 3, 0, 0, Number.POSITIVE_INFINITY],
          [Number.NaN, 3, 0, 0, 48],
          [2, 3, Number.NEGATIVE_INFINITY, 0, 48],
        ] as const) {
          const badRec = createRecordingCtx();
          drawThemedFloorSurface(badRec.ctx, FLOOR_THEMES[floor], gx, gy, ox, oy, badSz, axis);
          expect(badRec.getSaveDepth()).toBe(0);
          expect(badRec.ops.length).toBe(0);
        }
      }

      // Invalid runtime corridorAxis ('diagonal' cast via unknown) degrades cleanly to room paving ('none').
      const bogusRec = createRecordingCtx();
      const noneRec = createRecordingCtx();
      drawDungeonTile(
        bogusRec.ctx,
        {
          floor,
          gridX: 2,
          gridY: 3,
          walkable: true,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
          corridorAxis: 'diagonal' as unknown as CorridorAxis,
        },
        0,
        0,
        48,
        0,
      );
      drawDungeonTile(
        noneRec.ctx,
        {
          floor,
          gridX: 2,
          gridY: 3,
          walkable: true,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
          corridorAxis: 'none',
        },
        0,
        0,
        48,
        0,
      );
      expect(bogusRec.getSaveDepth()).toBe(0);
      expect(bogusRec.ops).toEqual(noneRec.ops);
    }

    // 4. Static source hygiene for 3F/4F/5F corridor helpers (zero heap-allocating RNG / template strings / any).
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    for (const fnName of [
      'drawSealCourtCorridor',
      'drawAqueductCorridor',
      'traceBellCorridorStandingArc',
      'drawBellGalleryCorridor',
    ] as const) {
      const start = themesSrc.indexOf(`function ${fnName}(`);
      expect(start, `${fnName} must exist`).toBeGreaterThan(-1);
      const end = themesSrc.indexOf('\n}\n', start + 1);
      expect(end, `${fnName} closing brace`).toBeGreaterThan(start);
      const body = themesSrc.slice(start, end + 2);
      expect(body, `${fnName} must not allocate template strings`).not.toContain('`');
      expect(body, `${fnName} must not allocate arrow closures`).not.toContain('=>');
      expect(body, `${fnName} must not call createVisualRng`).not.toContain('createVisualRng(');
    }
  });
});

// =============================================================================
// 9. Audit Findings #2 [P1] & #4 [P2]: Pillar/Colonnade Non-Misfire,
//    8-Neighbor Diagonal Incremental Patch Parity & Polluted lineCap/lineJoin Immunity
// =============================================================================

describe('Audit fixes: pillar/colonnade non-misfire, 8-neighbor incremental parity & polluted lineCap/lineJoin immunity', () => {
  function extractTileClipBlock(
    ops: readonly RecordedOp[],
    tilePxX: number,
    tilePxY: number,
    tileSize: number,
  ): RecordedOp[] {
    const targetRect = `rect(${tilePxX.toFixed(1)},${tilePxY.toFixed(1)},${tileSize.toFixed(1)},${tileSize.toFixed(1)})`;
    let lastBlock: RecordedOp[] = [];
    for (let i = 0; i < ops.length; i += 1) {
      if (ops[i]?.op !== 'save') continue;
      let k = i + 1;
      if (ops[k]?.op === 'setLineDash') k += 1;
      if (
        ops[k]?.op === 'beginPath' &&
        ops[k + 1]?.op === 'rect' &&
        ops[k + 1]?.geometry === targetRect &&
        ops[k + 2]?.op === 'clip' &&
        ops[k + 3]?.op !== 'clearRect'
      ) {
        const block: RecordedOp[] = [];
        let depth = 1;
        block.push(ops[i]!);
        let j = i + 1;
        while (j < ops.length && depth > 0) {
          const cur = ops[j]!;
          if (cur.op === 'save') depth += 1;
          else if (cur.op === 'restore') depth -= 1;
          block.push(cur);
          j += 1;
        }
        lastBlock = block;
      }
    }
    return lastBlock;
  }

  function buildPillarAndColonnadeDungeon(
    floor: FloorNumber,
    opts?: {
      readonly isCorridorOverride?: (x: number, y: number, isRealCorridor: boolean) => boolean | undefined;
      readonly fogOverride?: (x: number, y: number) => FogState | undefined;
      readonly duplicateCornerCell?: boolean;
    },
  ): DungeonRenderView {
    // 20x13 grid (960x624px @48px -> 100% inside 1280x720 viewport & static cache):
    // - Standard Room A: x in [1..6], y in [1..5] with placeRuinedPillars 1x1 interior pillars at (2,2), (5,2), (2,4)
    // - Real Horizontal Corridor: y = 3, x in [7..9] (walls at y = 2 & y = 4)
    // - Boss Hall B (9x7): x in [10..18], y in [1..7] with placeBossHallSymmetricPillars colonnade
    //   at (12,2), (16,2), (12,4), (16,4), (12,6), (16,6)
    // - Real Vertical Corridor: x = 4, y in [6..8] (walls at x = 3 & x = 5)
    // - Room C: x in [1..6], y in [9..11] with horizontally aligned interior pillars at (2,10) & (4,10)
    const width = 20;
    const height = 13;
    const pillarSet = new Set<string>([
      '2,2',
      '5,2',
      '2,4',
      '12,2',
      '16,2',
      '12,4',
      '16,4',
      '12,6',
      '16,6',
      '2,10',
      '4,10',
    ]);
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const inRoomA = x >= 1 && x <= 6 && y >= 1 && y <= 5;
        const inHorizCorr = y === 3 && x >= 7 && x <= 9;
        const inBossHallB = x >= 10 && x <= 18 && y >= 1 && y <= 7;
        const inVertCorr = x === 4 && y >= 6 && y <= 8;
        const inRoomC = x >= 1 && x <= 6 && y >= 9 && y <= 11;
        const isPillar = pillarSet.has(`${x},${y}`);
        const walkable = (inRoomA || inHorizCorr || inBossHallB || inVertCorr || inRoomC) && !isPillar;
        const isRealCorridor = inHorizCorr || inVertCorr;
        const fog = opts?.fogOverride?.(x, y) ?? 'visible';
        const isCorridor = opts?.isCorridorOverride?.(x, y, isRealCorridor);
        cells.push({
          x,
          y,
          walkable,
          fog,
          marker: 'none',
          hasLantern: false,
          ...(isCorridor !== undefined ? { isCorridor } : {}),
        });
      }
    }
    if (opts?.duplicateCornerCell === true) {
      // Forces cellLookup Map fallback path in drawDungeonViewport to exercise non-grid 8-neighbor lookup too.
      cells.push({ x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false });
    }
    return {
      floor,
      width,
      height,
      playerX: Number.NaN,
      playerY: Number.NaN,
      cells,
    };
  }

  it('[P1] prevents corridor paving misfires on room corner pillars & 3F/5F Boss Hall colonnades across Floors 1-5 (isCorridor undefined / false / true) and invalidates StaticDungeonCache on isCorridor toggles', () => {
    const dungeonW = 20;
    const dungeonH = 13;
    const tileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / dungeonW, (VIEWPORT.height * 0.76) / dungeonH))),
    );
    const pad = tileSize * 2;
    const drawOriginX = Math.round(VIEWPORT.width * 0.5 - ((dungeonW - 1) * 0.5 + 0.5) * tileSize) + pad;
    const drawOriginY = Math.round(VIEWPORT.height * 0.5 - ((dungeonH - 1) * 0.5 + 0.5) * tileSize) + pad;

    const renderTileRef = (floor: FloorNumber, gx: number, gy: number, axis: CorridorAxis): RecordedOp[] => {
      const ref = createRecordingCtx();
      drawDungeonTile(
        ref.ctx,
        {
          floor,
          gridX: gx,
          gridY: gy,
          walkable: true,
          fog: 'visible',
          marker: 'none',
          hasLantern: false,
          corridorAxis: axis,
        },
        drawOriginX + gx * tileSize,
        drawOriginY + gy * tileSize,
        tileSize,
        0,
      );
      expect(ref.getSaveDepth()).toBe(0);
      return ref.ops;
    };

    const pillarAdjacentRoomTiles: readonly (readonly [string, number, number])[] = [
      ['Room A wall-to-pillar N/S pinch', 2, 1],
      ['Room A wall-to-pillar W/E pinch', 1, 2],
      ['Room A pillar-to-pillar N/S pinch', 2, 3],
      ['Boss Hall B north-wall-to-colonnade pinch', 12, 1],
      ['Boss Hall B colonnade-to-colonnade N/S pinch (left)', 12, 3],
      ['Boss Hall B colonnade-to-colonnade N/S pinch (right)', 16, 5],
      ['Boss Hall B colonnade-to-south-wall pinch', 16, 7],
      ['Room C pillar-to-pillar W/E pinch', 3, 10],
    ];

    const realCorridorTiles: readonly (readonly [string, number, number, CorridorAxis])[] = [
      ['Horiz corridor entry', 7, 3, 'horizontal'],
      ['Horiz corridor center', 8, 3, 'horizontal'],
      ['Horiz corridor exit', 9, 3, 'horizontal'],
      ['Vert corridor entry', 4, 6, 'vertical'],
      ['Vert corridor center', 4, 7, 'vertical'],
      ['Vert corridor exit', 4, 8, 'vertical'],
    ];

    for (const floor of [1, 2, 3, 4, 5] as const) {
      // 1. Legacy callers (isCorridor: undefined): 8-neighbor isolated-pillar exclusion MUST keep ALL
      //    pillar-adjacent & Boss Hall colonnade tiles on room paving ('none') while preserving real corridors!
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installSpyDom();
      const main = createRecordingCtx();
      drawDungeonViewport(main.ctx, buildPillarAndColonnadeDungeon(floor), VIEWPORT.width, VIEWPORT.height, 0, {
        skipPlayerToken: true,
      });
      const sc = activeDom.findStaticDungeonCanvas()!;
      expect(sc).toBeDefined();
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);

      for (const [label, gx, gy] of pillarAdjacentRoomTiles) {
        const rendered = extractTileClipBlock(
          sc.ctxHandle.ops,
          drawOriginX + gx * tileSize,
          drawOriginY + gy * tileSize,
          tileSize,
        );
        const roomRef = renderTileRef(floor, gx, gy, 'none');
        expect(rendered.length, `${floor}F ${label} (${gx},${gy}) rendered ops`).toBeGreaterThan(10);
        expect(rendered, `${floor}F ${label} (${gx},${gy}) must render as room paving ('none')`).toEqual(roomRef);
      }

      for (const [label, gx, gy, expectedAxis] of realCorridorTiles) {
        const rendered = extractTileClipBlock(
          sc.ctxHandle.ops,
          drawOriginX + gx * tileSize,
          drawOriginY + gy * tileSize,
          tileSize,
        );
        const corrRef = renderTileRef(floor, gx, gy, expectedAxis);
        const roomRef = renderTileRef(floor, gx, gy, 'none');
        expect(rendered, `${floor}F ${label} (${gx},${gy}) must preserve ${expectedAxis} corridor paving`).toEqual(corrRef);
        expect(rendered, `${floor}F ${label} (${gx},${gy}) must differ from room paving`).not.toEqual(roomRef);
      }

      // 2. Map-based cellLookup fallback (duplicate cell disables gridCells): must match gridCells 100%!
      disposeTileCaches();
      activeDom.restore();
      activeDom = installSpyDom();
      const mapMain = createRecordingCtx();
      drawDungeonViewport(
        mapMain.ctx,
        buildPillarAndColonnadeDungeon(floor, { duplicateCornerCell: true }),
        VIEWPORT.width,
        VIEWPORT.height,
        0,
        { skipPlayerToken: true },
      );
      const mapSc = activeDom.findStaticDungeonCanvas()!;
      expect(
        extractTileClipBlock(mapSc.ctxHandle.ops, drawOriginX + 12 * tileSize, drawOriginY + 3 * tileSize, tileSize),
        `${floor}F cellLookup fallback colonnade (12,3) must stay room paving`,
      ).toEqual(renderTileRef(floor, 12, 3, 'none'));
      expect(
        extractTileClipBlock(mapSc.ctxHandle.ops, drawOriginX + 8 * tileSize, drawOriginY + 3 * tileSize, tileSize),
        `${floor}F cellLookup fallback corridor (8,3) must stay horizontal`,
      ).toEqual(renderTileRef(floor, 8, 3, 'horizontal'));

      // 3. Explicit isCorridor: false forces 'none' even in a real 1-tile corridor pinch,
      //    while explicit isCorridor: true renders directional corridor paving (and still respects hidden flanks)!
      disposeTileCaches();
      activeDom.restore();
      activeDom = installSpyDom();
      const explicitMain = createRecordingCtx();
      const explicitView = buildPillarAndColonnadeDungeon(floor, {
        isCorridorOverride: (x, y) => {
          if (x === 8 && y === 3) return false; // real H corridor forced to room
          if (x === 4 && y === 7) return false; // real V corridor forced to room
          if (x === 2 && y === 1) return true; // wall-pillar N/S pinch explicitly flagged corridor
          if (x === 1 && y === 2) return true; // wall-pillar W/E pinch explicitly flagged corridor
          if (x === 9 && y === 3) return true; // corridor with hidden south flank below -> must stay 'none'
          return undefined;
        },
        fogOverride: (x, y) => (x === 9 && y === 4 ? 'hidden' : 'visible'),
      });
      drawDungeonViewport(explicitMain.ctx, explicitView, VIEWPORT.width, VIEWPORT.height, 0, {
        skipPlayerToken: true,
      });
      const expSc = activeDom.findStaticDungeonCanvas()!;
      expect(
        extractTileClipBlock(expSc.ctxHandle.ops, drawOriginX + 8 * tileSize, drawOriginY + 3 * tileSize, tileSize),
        `${floor}F explicit isCorridor=false on (8,3) must force room paving`,
      ).toEqual(renderTileRef(floor, 8, 3, 'none'));
      expect(
        extractTileClipBlock(expSc.ctxHandle.ops, drawOriginX + 4 * tileSize, drawOriginY + 7 * tileSize, tileSize),
        `${floor}F explicit isCorridor=false on (4,7) must force room paving`,
      ).toEqual(renderTileRef(floor, 4, 7, 'none'));
      expect(
        extractTileClipBlock(expSc.ctxHandle.ops, drawOriginX + 2 * tileSize, drawOriginY + 1 * tileSize, tileSize),
        `${floor}F explicit isCorridor=true on (2,1) must render horizontal corridor`,
      ).toEqual(renderTileRef(floor, 2, 1, 'horizontal'));
      expect(
        extractTileClipBlock(expSc.ctxHandle.ops, drawOriginX + 1 * tileSize, drawOriginY + 2 * tileSize, tileSize),
        `${floor}F explicit isCorridor=true on (1,2) must render vertical corridor`,
      ).toEqual(renderTileRef(floor, 1, 2, 'vertical'));
      expect(
        extractTileClipBlock(expSc.ctxHandle.ops, drawOriginX + 9 * tileSize, drawOriginY + 3 * tileSize, tileSize),
        `${floor}F explicit isCorridor=true on (9,3) with hidden flank (9,4) must stay room paving (zero fog leak)`,
      ).toEqual(renderTileRef(floor, 9, 3, 'none'));

      // 4. Toggling ONLY cell.isCorridor (true -> false -> undefined) MUST invalidate StaticDungeonCache
      //    and repaint incrementally with bit-for-bit parity, while steady frames stay at 0 draws!
      disposeTileCaches();
      activeDom.restore();
      activeDom = installSpyDom();
      const cacheMain = createRecordingCtx();

      const viewTrue = buildPillarAndColonnadeDungeon(floor, {
        isCorridorOverride: (x, y) => (x === 8 && y === 3 ? true : undefined),
      });
      const viewFalse = buildPillarAndColonnadeDungeon(floor, {
        isCorridorOverride: (x, y) => (x === 8 && y === 3 ? false : undefined),
      });
      const viewUndef = buildPillarAndColonnadeDungeon(floor);

      drawDungeonViewport(cacheMain.ctx, viewTrue, VIEWPORT.width, VIEWPORT.height, 0.1, { skipPlayerToken: true });
      const cacheSc = activeDom.findStaticDungeonCanvas()!;
      expect(
        extractTileClipBlock(cacheSc.ctxHandle.ops, drawOriginX + 8 * tileSize, drawOriginY + 3 * tileSize, tileSize),
      ).toEqual(renderTileRef(floor, 8, 3, 'horizontal'));

      // Toggle true -> false (ONLY isCorridor changes on (8,3))
      cacheSc.ctxHandle.reset();
      drawDungeonViewport(cacheMain.ctx, viewFalse, VIEWPORT.width, VIEWPORT.height, 0.2, { skipPlayerToken: true });
      expect(cacheSc.ctxHandle.getSaveDepth()).toBe(0);
      expect(cacheSc.ctxHandle.counts.clearRect, `${floor}F isCorridor true->false must trigger incremental patch`).toBe(1);
      expect(
        extractTileClipBlock(cacheSc.ctxHandle.ops, drawOriginX + 8 * tileSize, drawOriginY + 3 * tileSize, tileSize),
        `${floor}F isCorridor true->false must repaint (8,3) to room paving`,
      ).toEqual(renderTileRef(floor, 8, 3, 'none'));

      // Steady cloned viewFalse -> 0 offscreen draws (signature matches!)
      cacheSc.ctxHandle.reset();
      drawDungeonViewport(
        cacheMain.ctx,
        { ...viewFalse, cells: viewFalse.cells.map((c) => ({ ...c })) },
        VIEWPORT.width,
        VIEWPORT.height,
        0.25,
        { skipPlayerToken: true },
      );
      expect(cacheSc.ctxHandle.counts.clearRect).toBe(0);
      expect(cacheSc.ctxHandle.counts.stroke).toBe(0);

      // Toggle false -> undefined (ONLY isCorridor changes on (8,3))
      cacheSc.ctxHandle.reset();
      drawDungeonViewport(cacheMain.ctx, viewUndef, VIEWPORT.width, VIEWPORT.height, 0.3, { skipPlayerToken: true });
      expect(cacheSc.ctxHandle.getSaveDepth()).toBe(0);
      expect(cacheSc.ctxHandle.counts.clearRect, `${floor}F isCorridor false->undefined must trigger incremental patch`).toBe(1);
      expect(
        extractTileClipBlock(cacheSc.ctxHandle.ops, drawOriginX + 8 * tileSize, drawOriginY + 3 * tileSize, tileSize),
        `${floor}F isCorridor false->undefined must repaint (8,3) to horizontal corridor`,
      ).toEqual(renderTileRef(floor, 8, 3, 'horizontal'));
    }
  });

  it('[P1] repaints pillar-adjacent tiles on diagonal fog reveals via 8-neighbor tryIncrementalStaticPatch with bit-for-bit cold redraw parity', () => {
    const width = 11;
    const height = 9;
    const tileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / width, (VIEWPORT.height * 0.76) / height))),
    );
    const pad = tileSize * 2;
    const drawOriginX = Math.round(VIEWPORT.width * 0.5 - ((width - 1) * 0.5 + 0.5) * tileSize) + pad;
    const drawOriginY = Math.round(VIEWPORT.height * 0.5 - ((height - 1) * 0.5 + 0.5) * tileSize) + pad;

    // Room interior: x in [1..9], y in [1..7].
    // - N/S pillar at (5,2): tile (5,1) has visible north wall (5,0) & visible south pillar (5,2),
    //   with diagonal room tiles sw=(4,2) & se=(6,2) flanking the pillar.
    // - W/E pillar at (2,5): tile (1,5) has visible west wall (0,5) & visible east pillar (2,5),
    //   with diagonal room tiles ne=(2,4) & se=(2,6) flanking the pillar.
    const buildDiagRevealView = (floor: FloorNumber, hiddenCoords: ReadonlySet<string>): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const isOuterWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
          const isPillar = (x === 5 && y === 2) || (x === 2 && y === 5);
          cells.push({
            x,
            y,
            walkable: !isOuterWall && !isPillar,
            fog: hiddenCoords.has(`${x},${y}`) ? 'hidden' : 'visible',
            marker: 'none',
            hasLantern: false,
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

    const renderColdTile = (view: DungeonRenderView, gx: number, gy: number): RecordedOp[] => {
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installSpyDom();
      const coldMain = createRecordingCtx();
      drawDungeonViewport(coldMain.ctx, view, VIEWPORT.width, VIEWPORT.height, 0, { skipPlayerToken: true });
      const coldSc = activeDom.findStaticDungeonCanvas()!;
      expect(coldSc.ctxHandle.getSaveDepth()).toBe(0);
      return extractTileClipBlock(
        coldSc.ctxHandle.ops,
        drawOriginX + gx * tileSize,
        drawOriginY + gy * tileSize,
        tileSize,
      );
    };

    const renderRoomRef = (floor: FloorNumber, gx: number, gy: number): RecordedOp[] => {
      const ref = createRecordingCtx();
      drawDungeonTile(
        ref.ctx,
        { floor, gridX: gx, gridY: gy, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: 'none' },
        drawOriginX + gx * tileSize,
        drawOriginY + gy * tileSize,
        tileSize,
        0,
      );
      return ref.ops;
    };

    const renderCorridorRef = (floor: FloorNumber, gx: number, gy: number, axis: CorridorAxis): RecordedOp[] => {
      const ref = createRecordingCtx();
      drawDungeonTile(
        ref.ctx,
        { floor, gridX: gx, gridY: gy, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: axis },
        drawOriginX + gx * tileSize,
        drawOriginY + gy * tileSize,
        tileSize,
        0,
      );
      return ref.ops;
    };

    for (const floor of [1, 2, 3, 4, 5] as const) {
      const hiddenAllDiags = new Set<string>(['4,2', '6,2', '5,3', '2,4', '2,6', '3,5']);
      const hiddenOnePerPillar = new Set<string>(['6,2', '5,3', '2,6', '3,5']);
      const hiddenNone = new Set<string>(['5,3', '3,5']);

      const view0 = buildDiagRevealView(floor, hiddenAllDiags);
      const view1 = buildDiagRevealView(floor, hiddenOnePerPillar);
      const view2 = buildDiagRevealView(floor, hiddenNone);

      // Compute fresh cold references first so our incremental session runs cleanly afterward.
      const cold2H = renderColdTile(view2, 5, 1);
      const cold2V = renderColdTile(view2, 1, 5);
      const cold1H = renderColdTile(view1, 5, 1);
      const cold1V = renderColdTile(view1, 1, 5);

      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installSpyDom();
      const main = createRecordingCtx();

      // Frame 0: both diagonal room tiles flanking each pillar are 'hidden' -> zero hidden-tile leak!
      drawDungeonViewport(main.ctx, view0, VIEWPORT.width, VIEWPORT.height, 0.1, { skipPlayerToken: true });
      const sc = activeDom.findStaticDungeonCanvas()!;
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);
      const frame0H = extractTileClipBlock(sc.ctxHandle.ops, drawOriginX + 5 * tileSize, drawOriginY + 1 * tileSize, tileSize);
      const frame0V = extractTileClipBlock(sc.ctxHandle.ops, drawOriginX + 1 * tileSize, drawOriginY + 5 * tileSize, tileSize);
      expect(frame0H, `${floor}F Frame 0 (5,1) with hidden diagonals must not leak hidden pillar status`).toEqual(
        renderCorridorRef(floor, 5, 1, 'horizontal'),
      );
      expect(frame0V, `${floor}F Frame 0 (1,5) with hidden diagonals must not leak hidden pillar status`).toEqual(
        renderCorridorRef(floor, 1, 5, 'vertical'),
      );

      // Frame 1: reveal only ONE diagonal room tile per pillar ((4,2) & (2,4)) -> still not proven isolated pillar!
      sc.ctxHandle.reset();
      drawDungeonViewport(main.ctx, view1, VIEWPORT.width, VIEWPORT.height, 0.2, { skipPlayerToken: true });
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.counts.clearRect, `${floor}F Frame 1 partial diagonal reveal must patch incrementally`).toBe(1);
      expect(
        extractTileClipBlock(sc.ctxHandle.ops, drawOriginX + 5 * tileSize, drawOriginY + 1 * tileSize, tileSize),
        `${floor}F Frame 1 (5,1) must match cold redraw (still horizontal)`,
      ).toEqual(cold1H);
      expect(
        extractTileClipBlock(sc.ctxHandle.ops, drawOriginX + 1 * tileSize, drawOriginY + 5 * tileSize, tileSize),
        `${floor}F Frame 1 (1,5) must match cold redraw (still vertical)`,
      ).toEqual(cold1V);

      // Frame 2: reveal ONLY the second diagonal room tiles ((6,2) & (2,6) — strictly Chebyshev diagonal from (5,1) & (1,5)!) ->
      // tryIncrementalStaticPatch MUST mark 8-neighbor ring dirty and repaint (5,1) & (1,5) to room paving bit-for-bit!
      sc.ctxHandle.reset();
      drawDungeonViewport(main.ctx, view2, VIEWPORT.width, VIEWPORT.height, 0.3, { skipPlayerToken: true });
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.counts.clearRect, `${floor}F Frame 2 diagonal reveal must patch incrementally`).toBe(1);
      const patched2H = extractTileClipBlock(sc.ctxHandle.ops, drawOriginX + 5 * tileSize, drawOriginY + 1 * tileSize, tileSize);
      const patched2V = extractTileClipBlock(sc.ctxHandle.ops, drawOriginX + 1 * tileSize, drawOriginY + 5 * tileSize, tileSize);
      expect(patched2H.length, `${floor}F Frame 2 (5,1) must be repainted by 8-neighbor dirtying`).toBeGreaterThan(10);
      expect(patched2V.length, `${floor}F Frame 2 (1,5) must be repainted by 8-neighbor dirtying`).toBeGreaterThan(10);
      expect(patched2H, `${floor}F Frame 2 (5,1) must match room paving`).toEqual(renderRoomRef(floor, 5, 1));
      expect(patched2V, `${floor}F Frame 2 (1,5) must match room paving`).toEqual(renderRoomRef(floor, 1, 5));
      expect(patched2H, `${floor}F Frame 2 (5,1) incremental patch must match cold redraw bit-for-bit`).toEqual(cold2H);
      expect(patched2V, `${floor}F Frame 2 (1,5) incremental patch must match cold redraw bit-for-bit`).toEqual(cold2V);

      // Frame 3: reverse (re-hide (6,2) & (2,6)) -> incremental patch MUST also revert (5,1) & (1,5) bit-for-bit!
      sc.ctxHandle.reset();
      drawDungeonViewport(main.ctx, view1, VIEWPORT.width, VIEWPORT.height, 0.4, { skipPlayerToken: true });
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.counts.clearRect).toBe(1);
      expect(
        extractTileClipBlock(sc.ctxHandle.ops, drawOriginX + 5 * tileSize, drawOriginY + 1 * tileSize, tileSize),
      ).toEqual(cold1H);
      expect(
        extractTileClipBlock(sc.ctxHandle.ops, drawOriginX + 1 * tileSize, drawOriginY + 5 * tileSize, tileSize),
      ).toEqual(cold1V);

      // Frame 4: diagonal reveal directly to 'explored' (hidden -> explored) MUST also flip (5,1) & (1,5) to room paving!
      const viewExploredDiags: DungeonRenderView = {
        ...view1,
        cells: view1.cells.map((c) =>
          (c.x === 6 && c.y === 2) || (c.x === 2 && c.y === 6) ? { ...c, fog: 'explored' } : c,
        ),
      };
      sc.ctxHandle.reset();
      drawDungeonViewport(main.ctx, viewExploredDiags, VIEWPORT.width, VIEWPORT.height, 0.45, { skipPlayerToken: true });
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.counts.clearRect).toBe(1);
      expect(
        extractTileClipBlock(sc.ctxHandle.ops, drawOriginX + 5 * tileSize, drawOriginY + 1 * tileSize, tileSize),
        `${floor}F Frame 4 hidden->explored diagonal reveal must repaint (5,1) to room paving`,
      ).toEqual(cold2H);
      expect(
        extractTileClipBlock(sc.ctxHandle.ops, drawOriginX + 1 * tileSize, drawOriginY + 5 * tileSize, tileSize),
        `${floor}F Frame 4 hidden->explored diagonal reveal must repaint (1,5) to room paving`,
      ).toEqual(cold2V);

      // Frame 5: diagonal tile (6,2) becomes a wall (walkable: true -> false while explored) ->
      // (5,2) is no longer an isolated 1x1 pillar, so (5,1) MUST revert to horizontal corridor paving bit-for-bit!
      const viewDiagWall: DungeonRenderView = {
        ...viewExploredDiags,
        cells: viewExploredDiags.cells.map((c) => (c.x === 6 && c.y === 2 ? { ...c, walkable: false } : c)),
      };
      sc.ctxHandle.reset();
      drawDungeonViewport(main.ctx, viewDiagWall, VIEWPORT.width, VIEWPORT.height, 0.5, { skipPlayerToken: true });
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.counts.clearRect).toBe(1);
      expect(
        extractTileClipBlock(sc.ctxHandle.ops, drawOriginX + 5 * tileSize, drawOriginY + 1 * tileSize, tileSize),
        `${floor}F Frame 5 diagonal walkable->wall flip must repaint (5,1) to horizontal corridor`,
      ).toEqual(cold1H);
    }
  });

  it('[P2] insulates 2F-5F drawThemedRuinWall & drawFloorRoomSeal / drawDungeonViewport Pass 2b from polluted caller ctx.lineCap and ctx.lineJoin', () => {
    const pollutedStates: readonly (readonly [CanvasLineCap, CanvasLineJoin])[] = [
      ['round', 'round'],
      ['square', 'bevel'],
    ];

    // 1. Standalone drawDungeonTile on 1F-5F walls (2F-5F drawThemedRuinWall + 1F drawCarvedRuinWall)
    //    across visible/explored states, with/without lantern sconces, and multiple coords (relief & non-relief).
    for (const [pollutedCap, pollutedJoin] of pollutedStates) {
      for (const floor of [1, 2, 3, 4, 5] as const) {
        for (const fog of ['visible', 'explored'] as const) {
          for (const hasLantern of [false, true] as const) {
            for (const [gx, gy] of [
              [1, 1],
              [2, 3],
              [4, 2],
            ] as const) {
              const wallTile: TileRenderInput = {
                floor,
                gridX: gx,
                gridY: gy,
                walkable: false,
                fog,
                marker: 'none',
                hasLantern,
              };
              const cleanRec = createRecordingCtx();
              const pollutedRec = createRecordingCtx();
              pollutedRec.ctx.lineCap = pollutedCap;
              pollutedRec.ctx.lineJoin = pollutedJoin;

              drawDungeonTile(cleanRec.ctx, wallTile, 0, 0, 48, 0.35);
              drawDungeonTile(pollutedRec.ctx, wallTile, 0, 0, 48, 0.35);

              expect(cleanRec.getSaveDepth()).toBe(0);
              expect(pollutedRec.getSaveDepth()).toBe(0);
              expect(pollutedRec.ctx.lineCap, `${floor}F wall (${gx},${gy}) must restore caller lineCap`).toBe(pollutedCap);
              expect(pollutedRec.ctx.lineJoin, `${floor}F wall (${gx},${gy}) must restore caller lineJoin`).toBe(pollutedJoin);
              expect(
                pollutedRec.ops,
                `${floor}F ${fog} wall (${gx},${gy}) lantern=${hasLantern} polluted (${pollutedCap}/${pollutedJoin}) must match clean ops 100%`,
              ).toEqual(cleanRec.ops);
              expect(pollutedRec.styles).toEqual(cleanRec.styles);
            }
          }
        }

        // 2. Standalone drawDungeonTile with floor room seals ('exit', 'boss', 'relic', 'altar')
        for (const marker of ['exit', 'boss', 'relic', 'altar'] as const) {
          for (const fog of ['visible', 'explored'] as const) {
            const sealTile: TileRenderInput = {
              floor,
              gridX: 3,
              gridY: 3,
              walkable: true,
              fog,
              marker,
              hasLantern: false,
            };
            const cleanRec = createRecordingCtx();
            const pollutedRec = createRecordingCtx();
            pollutedRec.ctx.lineCap = pollutedCap;
            pollutedRec.ctx.lineJoin = pollutedJoin;

            drawDungeonTile(cleanRec.ctx, sealTile, 0, 0, 48, 0.5);
            drawDungeonTile(pollutedRec.ctx, sealTile, 0, 0, 48, 0.5);

            expect(cleanRec.getSaveDepth()).toBe(0);
            expect(pollutedRec.getSaveDepth()).toBe(0);
            expect(pollutedRec.ctx.lineCap).toBe(pollutedCap);
            expect(pollutedRec.ctx.lineJoin).toBe(pollutedJoin);
            expect(
              pollutedRec.ops,
              `${floor}F ${fog} ${marker} seal polluted (${pollutedCap}/${pollutedJoin}) must match clean ops 100%`,
            ).toEqual(cleanRec.ops);
            expect(pollutedRec.styles).toEqual(cleanRec.styles);
          }
        }
      }
    }

    // 3. Full drawDungeonViewport with visible 'exit' & 'boss' seals (Pass 2b!), visible sconces, and player token
    //    on BOTH cached Spy DOM path AND direct fallback path (no DOM)!
    const buildSealViewportDungeon = (floor: FloorNumber): DungeonRenderView => {
      const width = 9;
      const height = 7;
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const isWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
          cells.push({
            x,
            y,
            walkable: !isWall,
            fog: 'visible',
            marker: x === 2 && y === 3 ? 'exit' : x === 6 && y === 3 ? 'boss' : x === 4 && y === 2 ? 'relic' : 'none',
            hasLantern: x === 4 && y === 0,
          });
        }
      }
      return { floor, width, height, playerX: 4, playerY: 3, cells };
    };

    for (const [pollutedCap, pollutedJoin] of pollutedStates) {
      for (const floor of [1, 2, 3, 4, 5] as const) {
        const view = buildSealViewportDungeon(floor);

        // 3a. Cached static buffer path (Pass 2b animated exit/boss seals + sconces + Pass 5 player token run directly on caller ctx!)
        disposeTileCaches();
        if (activeDom !== null) {
          activeDom.restore();
        }
        activeDom = installSpyDom();
        const cachedClean = createRecordingCtx();
        drawDungeonViewport(cachedClean.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.45);

        const cachedPolluted = createRecordingCtx();
        cachedPolluted.ctx.lineCap = pollutedCap;
        cachedPolluted.ctx.lineJoin = pollutedJoin;
        drawDungeonViewport(cachedPolluted.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.45);

        expect(cachedClean.getSaveDepth()).toBe(0);
        expect(cachedPolluted.getSaveDepth()).toBe(0);
        expect(cachedPolluted.ctx.lineCap, `${floor}F cached viewport must restore caller lineCap`).toBe(pollutedCap);
        expect(cachedPolluted.ctx.lineJoin, `${floor}F cached viewport must restore caller lineJoin`).toBe(pollutedJoin);
        expect(
          cachedPolluted.ops,
          `${floor}F cached viewport Pass 2b seals polluted (${pollutedCap}/${pollutedJoin}) must match clean ops 100%`,
        ).toEqual(cachedClean.ops);
        expect(cachedPolluted.styles).toEqual(cachedClean.styles);

        // 3b. Direct fallback path (no DOM: Pass 1 walls/floors + Pass 2 depth + Pass 2b seals all run directly on caller ctx!)
        disposeTileCaches();
        activeDom.restore();
        activeDom = null;
        const directClean = createRecordingCtx();
        drawDungeonViewport(directClean.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.45);

        const directPolluted = createRecordingCtx();
        directPolluted.ctx.lineCap = pollutedCap;
        directPolluted.ctx.lineJoin = pollutedJoin;
        drawDungeonViewport(directPolluted.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.45);

        expect(directClean.getSaveDepth()).toBe(0);
        expect(directPolluted.getSaveDepth()).toBe(0);
        expect(directPolluted.ctx.lineCap, `${floor}F direct viewport must restore caller lineCap`).toBe(pollutedCap);
        expect(directPolluted.ctx.lineJoin, `${floor}F direct viewport must restore caller lineJoin`).toBe(pollutedJoin);
        expect(
          directPolluted.ops,
          `${floor}F direct viewport polluted (${pollutedCap}/${pollutedJoin}) must match clean ops 100%`,
        ).toEqual(directClean.ops);
        expect(directPolluted.styles).toEqual(directClean.styles);
      }
    }
  });

  it('[P1] keeps 4-walled enclosed pockets on room paving (\'none\') even when diagonals outside one wall are walkable', () => {
    // 7x7 grid containing TWO 4-walled 1x1 walkable pockets:
    // - Pocket A at (2,2): N=(2,1), S=(2,3), W=(1,2), E=(3,2) are all walls;
    //   diagonals NW=(1,1) & NE=(3,1) are walkable (adjacent room north of (2,1)), while SW & SE are walls.
    // - Pocket B at (4,4): N=(4,3), S=(4,5), W=(3,4), E=(5,4) are all walls;
    //   diagonals NW=(3,3) & SW=(3,5) are walkable, while NE & SE are walls.
    // Neither pocket may falsely classify as 'vertical' or 'horizontal' when isCorridor is undefined!
    const width = 7;
    const height = 7;
    const tileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / width, (VIEWPORT.height * 0.76) / height))),
    );
    const pad = tileSize * 2;
    const drawOriginX = Math.round(VIEWPORT.width * 0.5 - ((width - 1) * 0.5 + 0.5) * tileSize) + pad;
    const drawOriginY = Math.round(VIEWPORT.height * 0.5 - ((height - 1) * 0.5 + 0.5) * tileSize) + pad;

    const walkableSet = new Set<string>(['2,2', '1,1', '3,1', '4,4', '3,3', '3,5']);
    for (const floor of [1, 2, 3, 4, 5] as const) {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          cells.push({
            x,
            y,
            walkable: walkableSet.has(`${x},${y}`),
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
          });
        }
      }
      const view: DungeonRenderView = {
        floor,
        width,
        height,
        playerX: Number.NaN,
        playerY: Number.NaN,
        cells,
      };

      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installSpyDom();
      const main = createRecordingCtx();
      drawDungeonViewport(main.ctx, view, VIEWPORT.width, VIEWPORT.height, 0, { skipPlayerToken: true });
      const sc = activeDom.findStaticDungeonCanvas()!;
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);

      for (const [label, gx, gy] of [
        ['4-walled pocket with walkable NW+NE', 2, 2],
        ['4-walled pocket with walkable NW+SW', 4, 4],
      ] as const) {
        const rendered = extractTileClipBlock(
          sc.ctxHandle.ops,
          drawOriginX + gx * tileSize,
          drawOriginY + gy * tileSize,
          tileSize,
        );
        const roomRef = createRecordingCtx();
        drawDungeonTile(
          roomRef.ctx,
          { floor, gridX: gx, gridY: gy, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: 'none' },
          drawOriginX + gx * tileSize,
          drawOriginY + gy * tileSize,
          tileSize,
          0,
        );
        expect(rendered, `${floor}F ${label} (${gx},${gy}) must remain room paving ('none')`).toEqual(roomRef.ops);
      }
    }
  });

  it('[P1] renders zero corridor misfires on room & Boss Hall colonnade tiles across real generated 1F-5F dungeons when isCorridor is omitted', () => {
    // Verify real generator.ts maps across all 5 floors (including 3F & 5F Boss Halls with placeBossHallSymmetricPillars
    // and 1F-5F standard rooms with placeRuinedPillars) through drawDungeonViewport with isCorridor omitted.
    const floorSeeds: readonly (readonly [FloorNumber, number])[] = [
      [1, 1000],
      [2, 1001],
      [3, 1002],
      [4, 1003],
      [5, 1004],
    ];

    for (const [floor, seed] of floorSeeds) {
      const generated = generateDungeonFloor(createRngCursor(createRngState(seed)), { floorIndex: floor });
      const { width, height, tiles, rooms } = generated;
      const focusRoom = rooms.find((r) => r.kind === 'stairs') ?? rooms[0]!;
      const focusX = focusRoom.center.x;
      const focusY = focusRoom.center.y;

      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const kind = tiles[y * width + x]!;
          cells.push({
            x,
            y,
            walkable: kind !== 'wall',
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
          });
        }
      }

      const view: DungeonRenderView = { floor, width, height, playerX: focusX, playerY: focusY, cells };
      const tileSize = Math.max(
        48,
        Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / width, (VIEWPORT.height * 0.76) / height))),
      );
      const pad = tileSize * 2;
      const bufW = VIEWPORT.width + pad * 2;
      const bufH = VIEWPORT.height + pad * 2;
      const drawOriginX = Math.round(VIEWPORT.width * 0.5 - (focusX + 0.5) * tileSize) + pad;
      const drawOriginY = Math.round(VIEWPORT.height * 0.5 - (focusY + 0.5) * tileSize) + pad;

      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installSpyDom();
      const main = createRecordingCtx();
      drawDungeonViewport(main.ctx, view, VIEWPORT.width, VIEWPORT.height, 0, { skipPlayerToken: true });
      const sc = activeDom.findStaticDungeonCanvas()!;
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);

      let checkedRoomPinchCount = 0;
      let checkedStraightCorrCount = 0;

      for (let y = 1; y < height - 1; y += 1) {
        for (let x = 1; x < width - 1; x += 1) {
          const kind = tiles[y * width + x]!;
          if (kind === 'wall') continue;
          const tx = drawOriginX + x * tileSize;
          const ty = drawOriginY + y * tileSize;
          if (tx + tileSize <= 0 || tx >= bufW || ty + tileSize <= 0 || ty >= bufH) continue;

          const nWall = tiles[(y - 1) * width + x] === 'wall';
          const sWall = tiles[(y + 1) * width + x] === 'wall';
          const wWall = tiles[y * width + (x - 1)] === 'wall';
          const eWall = tiles[y * width + (x + 1)] === 'wall';
          const rawNS = nWall && sWall;
          const rawWE = wWall && eWall;

          if (kind !== 'corridor' && rawNS !== rawWE) {
            // Room/stairs tile pinched between walls/pillars: MUST render as room paving ('none')!
            const rendered = extractTileClipBlock(sc.ctxHandle.ops, tx, ty, tileSize);
            const roomRef = createRecordingCtx();
            drawDungeonTile(
              roomRef.ctx,
              { floor, gridX: x, gridY: y, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: 'none' },
              tx,
              ty,
              tileSize,
              0,
            );
            expect(rendered, `${floor}F seed=${seed} room tile (${x},${y}) pinched by pillar must not misfire corridor paving`).toEqual(
              roomRef.ops,
            );
            checkedRoomPinchCount += 1;
          } else if (kind === 'corridor' && rawNS !== rawWE) {
            // Real straight corridor whose flanking walls are solid (no walkable on both sides of either wall):
            const nwWalk = tiles[(y - 1) * width + (x - 1)] !== 'wall';
            const neWalk = tiles[(y - 1) * width + (x + 1)] !== 'wall';
            const swWalk = tiles[(y + 1) * width + (x - 1)] !== 'wall';
            const seWalk = tiles[(y + 1) * width + (x + 1)] !== 'wall';
            const solidH = rawNS && !(nwWalk && neWalk) && !(swWalk && seWalk);
            const solidV = rawWE && !(nwWalk && swWalk) && !(neWalk && seWalk);
            if (solidH || solidV) {
              const axis: CorridorAxis = solidH ? 'horizontal' : 'vertical';
              const rendered = extractTileClipBlock(sc.ctxHandle.ops, tx, ty, tileSize);
              const corrRef = createRecordingCtx();
              drawDungeonTile(
                corrRef.ctx,
                { floor, gridX: x, gridY: y, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: axis },
                tx,
                ty,
                tileSize,
                0,
              );
              expect(rendered, `${floor}F seed=${seed} straight corridor (${x},${y}) must keep ${axis} paving`).toEqual(
                corrRef.ops,
              );
              checkedStraightCorrCount += 1;
            }
          }
        }
      }

      expect(checkedStraightCorrCount, `${floor}F seed=${seed} should verify straight corridors in viewport`).toBeGreaterThan(0);
      if (floor === 3 || floor === 5) {
        expect(checkedRoomPinchCount, `${floor}F Boss Hall colonnade must exercise pillar-pinched room tiles`).toBeGreaterThan(0);
      }
    }
  });

  it('[P1] preserves bit-for-bit cold redraw parity on simultaneous hasShift scroll + strictly diagonal-only pillar reveal & absent<->present diagonal transitions', () => {
    // 26x13 grid: player starts at x=8, jumps to x=11 (+3 tiles -> crosses 2-tile pad, forcing hasShift!)
    // on the EXACT same frame that diagonal room tile (10,2) transitions hidden->visible beside pillar (9,2),
    // flipping room tile (9,1) from horizontal corridor to room paving ('none').
    const width = 26;
    const height = 13;
    const tileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / width, (VIEWPORT.height * 0.76) / height))),
    );
    const pad = tileSize * 2;

    const buildShiftDiagView = (
      floor: FloorNumber,
      playerX: number,
      diagMode: 'hidden' | 'visible' | 'absent',
    ): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          if (x === 10 && y === 2 && diagMode === 'absent') {
            continue;
          }
          const isOuterWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
          const isPillar = x === 9 && y === 2;
          const fog: FogState = x === 10 && y === 2 && diagMode === 'hidden' ? 'hidden' : 'visible';
          cells.push({
            x,
            y,
            walkable: !isOuterWall && !isPillar,
            fog,
            marker: 'none',
            hasLantern: false,
          });
        }
      }
      return { floor, width, height, playerX, playerY: 6, cells };
    };

    for (const floor of [1, 3, 5] as const) {
      const viewStart = buildShiftDiagView(floor, 8, 'hidden');
      const viewShiftReveal = buildShiftDiagView(floor, 11, 'visible');
      const viewAbsent = buildShiftDiagView(floor, 11, 'absent');

      const shiftDrawOriginX = Math.round(VIEWPORT.width * 0.5 - (11 + 0.5) * tileSize) + pad;
      const shiftDrawOriginY = Math.round(VIEWPORT.height * 0.5 - (6 + 0.5) * tileSize) + pad;

      // Fresh cold references at shifted origin (playerX = 11)
      const renderColdAt = (view: DungeonRenderView): RecordedOp[] => {
        disposeTileCaches();
        if (activeDom !== null) {
          activeDom.restore();
        }
        activeDom = installSpyDom();
        const coldMain = createRecordingCtx();
        drawDungeonViewport(coldMain.ctx, view, VIEWPORT.width, VIEWPORT.height, 0, { skipPlayerToken: true });
        const coldSc = activeDom.findStaticDungeonCanvas()!;
        expect(coldSc.ctxHandle.getSaveDepth()).toBe(0);
        return extractTileClipBlock(
          coldSc.ctxHandle.ops,
          shiftDrawOriginX + 9 * tileSize,
          shiftDrawOriginY + 1 * tileSize,
          tileSize,
        );
      };

      const coldRoomOps = renderColdAt(viewShiftReveal);
      const coldAbsentHorizOps = renderColdAt(viewAbsent);
      expect(coldRoomOps).not.toEqual(coldAbsentHorizOps);

      // Incremental session: Frame 0 (playerX=8, diag hidden) -> Frame 1 (playerX=11 hasShift + diag visible!)
      disposeTileCaches();
      if (activeDom !== null) {
        activeDom.restore();
      }
      activeDom = installSpyDom();
      const main = createRecordingCtx();
      drawDungeonViewport(main.ctx, viewStart, VIEWPORT.width, VIEWPORT.height, 0.1, { skipPlayerToken: true });
      const sc = activeDom.findStaticDungeonCanvas()!;
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);

      sc.ctxHandle.reset();
      drawDungeonViewport(main.ctx, viewShiftReveal, VIEWPORT.width, VIEWPORT.height, 0.2, { skipPlayerToken: true });
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.counts.drawImage, `${floor}F Frame 1 must execute hasShift self-blit`).toBe(1);
      expect(sc.ctxHandle.counts.clearRect, `${floor}F Frame 1 must patch incrementally`).toBe(1);
      const patchedReveal = extractTileClipBlock(
        sc.ctxHandle.ops,
        shiftDrawOriginX + 9 * tileSize,
        shiftDrawOriginY + 1 * tileSize,
        tileSize,
      );
      expect(patchedReveal, `${floor}F combined hasShift + diagonal reveal must match cold redraw bit-for-bit`).toEqual(
        coldRoomOps,
      );

      // Frame 2: diagonal cell (10,2) becomes absent -> (9,1) must incrementally revert to horizontal corridor!
      sc.ctxHandle.reset();
      drawDungeonViewport(main.ctx, viewAbsent, VIEWPORT.width, VIEWPORT.height, 0.3, { skipPlayerToken: true });
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.counts.clearRect).toBe(1);
      const patchedAbsent = extractTileClipBlock(
        sc.ctxHandle.ops,
        shiftDrawOriginX + 9 * tileSize,
        shiftDrawOriginY + 1 * tileSize,
        tileSize,
      );
      expect(patchedAbsent, `${floor}F diagonal present->absent must repaint (9,1) bit-for-bit`).toEqual(
        coldAbsentHorizOps,
      );

      // Frame 3: absent -> present visible diagonal -> (9,1) must incrementally return to room paving!
      sc.ctxHandle.reset();
      drawDungeonViewport(main.ctx, viewShiftReveal, VIEWPORT.width, VIEWPORT.height, 0.4, { skipPlayerToken: true });
      expect(sc.ctxHandle.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.counts.clearRect).toBe(1);
      const patchedBack = extractTileClipBlock(
        sc.ctxHandle.ops,
        shiftDrawOriginX + 9 * tileSize,
        shiftDrawOriginY + 1 * tileSize,
        tileSize,
      );
      expect(patchedBack, `${floor}F diagonal absent->present must repaint (9,1) bit-for-bit`).toEqual(coldRoomOps);
    }
  });

  it('[P2] insulates drawDungeonTile (including early-return non-finite grid coords + lantern sconce), standalone drawPlayerToken, and viewport corrodeTide/patrolLanterns from polluted lineCap/lineJoin', () => {
    const pollutedStates: readonly (readonly [CanvasLineCap, CanvasLineJoin])[] = [
      ['round', 'round'],
      ['square', 'bevel'],
    ];

    for (const [pollutedCap, pollutedJoin] of pollutedStates) {
      // 1. drawDungeonTile on walkable tile where drawThemedFloorSurface early-returns (non-finite gridX)
      //    before drawLanternSconce strokes plinth/housing/eaves!
      const nanGridLanternTile: TileRenderInput = {
        floor: 2,
        gridX: Number.NaN,
        gridY: 0,
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: true,
      };
      const tileClean = createRecordingCtx();
      const tilePolluted = createRecordingCtx();
      tilePolluted.ctx.lineCap = pollutedCap;
      tilePolluted.ctx.lineJoin = pollutedJoin;
      drawDungeonTile(tileClean.ctx, nanGridLanternTile, 0, 0, 48, 0.4);
      drawDungeonTile(tilePolluted.ctx, nanGridLanternTile, 0, 0, 48, 0.4);

      expect(tilePolluted.getSaveDepth()).toBe(0);
      expect(tilePolluted.ctx.lineCap).toBe(pollutedCap);
      expect(tilePolluted.ctx.lineJoin).toBe(pollutedJoin);
      expect(
        tilePolluted.ops,
        `drawDungeonTile early-return floor + lantern sconce polluted (${pollutedCap}/${pollutedJoin}) must match clean ops 100%`,
      ).toEqual(tileClean.ops);

      // 2. Standalone drawPlayerToken
      const playerClean = createRecordingCtx();
      const playerPolluted = createRecordingCtx();
      playerPolluted.ctx.lineCap = pollutedCap;
      playerPolluted.ctx.lineJoin = pollutedJoin;
      drawPlayerToken(playerClean.ctx, 120, 120, 48, 0.4);
      drawPlayerToken(playerPolluted.ctx, 120, 120, 48, 0.4);

      expect(playerPolluted.getSaveDepth()).toBe(0);
      expect(playerPolluted.ctx.lineCap).toBe(pollutedCap);
      expect(playerPolluted.ctx.lineJoin).toBe(pollutedJoin);
      expect(playerPolluted.ops).toEqual(playerClean.ops);

      // 3. Full drawDungeonViewport with 4F corrodeTide (calm/warning/surge + flooded static seal) & 3F patrolLanterns
      for (const phase of ['calm', 'warning', 'surge'] as const) {
        const w = 7;
        const h = 5;
        const floodedMask = new Array<boolean>(w * h).fill(false);
        const cells: DungeonRenderCell[] = [];
        for (let y = 0; y < h; y += 1) {
          for (let x = 0; x < w; x += 1) {
            const isWall = x === 0 || y === 0 || x === w - 1 || y === h - 1;
            if (!isWall) floodedMask[y * w + x] = true;
            cells.push({
              x,
              y,
              walkable: !isWall,
              fog: 'visible',
              marker: x === 2 && y === 2 ? 'relic' : x === 4 && y === 2 ? 'exit' : x === 5 && y === 2 ? 'boss' : 'none',
              hasLantern: x === 3 && y === 0,
            });
          }
        }
        const tide: CorrodeTideRenderState = { phase, floodedMask };
        const patrolLanterns: readonly PatrolLanternRenderItem[] = [{ x: 3, y: 3, lightRadius: 3 }];
        const view: DungeonRenderView = {
          floor: 4,
          width: w,
          height: h,
          playerX: 3,
          playerY: 2,
          cells,
          corrodeTide: tide,
          patrolLanterns,
        };

        disposeTileCaches();
        if (activeDom !== null) {
          activeDom.restore();
        }
        activeDom = null;
        const vpClean = createRecordingCtx();
        const vpPolluted = createRecordingCtx();
        vpPolluted.ctx.lineCap = pollutedCap;
        vpPolluted.ctx.lineJoin = pollutedJoin;
        drawDungeonViewport(vpClean.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.55);
        drawDungeonViewport(vpPolluted.ctx, view, VIEWPORT.width, VIEWPORT.height, 0.55);

        expect(vpPolluted.getSaveDepth()).toBe(0);
        expect(vpPolluted.ctx.lineCap).toBe(pollutedCap);
        expect(vpPolluted.ctx.lineJoin).toBe(pollutedJoin);
        expect(
          vpPolluted.ops,
          `viewport corrodeTide(${phase})+patrolLanterns polluted (${pollutedCap}/${pollutedJoin}) must match clean ops 100%`,
        ).toEqual(vpClean.ops);
      }
    }
  });
});

// =============================================================================
// 10. 3F 镇碑古庭 (seal_court) Elevated Stonework Richness & Corridor Variety
// =============================================================================

describe('3F 镇碑古庭 (seal_court): room stonework richness, corridor ABAB break, bounds, contrast & edge-case resilience', () => {
  interface ParsedSegment {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
    readonly style: string;
    readonly lineWidth: number;
  }

  interface ParsedRect {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly style: string;
  }

  interface ParsedEllipse {
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly style: string;
  }

  function extractSegmentsIncludingClose(ops: readonly RecordedOp[]): ParsedSegment[] {
    const segs: ParsedSegment[] = [];
    let pending: Array<readonly [number, number, number, number]> = [];
    let cur: readonly [number, number] | null = null;
    let subpathStart: readonly [number, number] | null = null;
    for (const op of ops) {
      if (op.op === 'beginPath') {
        pending = [];
        cur = null;
        subpathStart = null;
      } else if (op.op === 'moveTo') {
        const m = /^moveTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        cur = m !== null ? [Number(m[1]), Number(m[2])] : null;
        subpathStart = cur;
      } else if (op.op === 'lineTo' && cur !== null) {
        const m = /^lineTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          const nx = Number(m[1]);
          const ny = Number(m[2]);
          pending.push([cur[0], cur[1], nx, ny]);
          cur = [nx, ny];
        }
      } else if (op.op === 'closePath' && cur !== null && subpathStart !== null) {
        if (Math.abs(cur[0] - subpathStart[0]) > 1e-4 || Math.abs(cur[1] - subpathStart[1]) > 1e-4) {
          pending.push([cur[0], cur[1], subpathStart[0], subpathStart[1]]);
        }
        cur = subpathStart;
      } else if (op.op === 'stroke' && op.style !== undefined) {
        const lw = op.lineWidth ?? 1;
        for (const [x0, y0, x1, y1] of pending) {
          segs.push({ x0, y0, x1, y1, style: op.style, lineWidth: lw });
        }
      }
    }
    return segs;
  }

  function extractRects(ops: readonly RecordedOp[]): ParsedRect[] {
    const rects: ParsedRect[] = [];
    for (const op of ops) {
      if (op.op === 'fillRect' && op.style !== undefined) {
        const m = /^fillRect\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(
          op.geometry,
        );
        if (m !== null) {
          rects.push({
            x: Number(m[1]),
            y: Number(m[2]),
            w: Number(m[3]),
            h: Number(m[4]),
            style: op.style,
          });
        }
      }
    }
    return rects;
  }

  function extractFilledEllipses(ops: readonly RecordedOp[]): ParsedEllipse[] {
    const ellipses: ParsedEllipse[] = [];
    const transformStack: Array<readonly [number, number]> = [];
    let sx = 1;
    let sy = 1;
    let arcCenter: readonly [number, number] | null = null;
    let arcR: number | null = null;
    for (const op of ops) {
      if (op.op === 'save') {
        transformStack.push([sx, sy]);
      } else if (op.op === 'restore') {
        const prev = transformStack.pop();
        sx = prev !== undefined ? prev[0] : 1;
        sy = prev !== undefined ? prev[1] : 1;
      } else if (op.op === 'scale') {
        const m = /^scale\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          sx *= Number(m[1]);
          sy *= Number(m[2]);
        }
      } else if (op.op === 'beginPath') {
        arcCenter = null;
        arcR = null;
      } else if (op.op === 'arc') {
        const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),/.exec(op.geometry);
        if (m !== null) {
          arcCenter = [Number(m[1]), Number(m[2])];
          arcR = Number(m[3]);
        }
      } else if (op.op === 'fill' && op.style !== undefined && arcCenter !== null && arcR !== null) {
        ellipses.push({
          cx: arcCenter[0],
          cy: arcCenter[1],
          rx: Math.abs(arcR * sx),
          ry: Math.abs(arcR * sy),
          style: op.style,
        });
      }
    }
    return ellipses;
  }

  function extractUniqueRgba(styles: readonly string[]): string[] {
    const set = new Set<string>();
    const re = /rgba\([^)]+\)/g;
    for (const s of styles) {
      const m = s.match(re);
      if (m !== null) {
        for (const token of m) set.add(token);
      }
    }
    return Array.from(set).sort();
  }

  function expectAllTileGeometryInBounds(
    ops: readonly RecordedOp[],
    ox: number,
    oy: number,
    sz: number,
    label: string,
  ): void {
    const eps = 1e-6;
    const transformStack: Array<readonly [number, number]> = [];
    let sx = 1;
    let sy = 1;
    let parsedFillRects = 0;

    for (const op of ops) {
      expect(
        /NaN|Infinity/i.test(op.geometry),
        `${label} op ${op.op} emitted non-finite geometry: ${op.geometry}`,
      ).toBe(false);

      if (op.op === 'save') {
        transformStack.push([sx, sy]);
      } else if (op.op === 'restore') {
        const prev = transformStack.pop();
        sx = prev !== undefined ? prev[0] : 1;
        sy = prev !== undefined ? prev[1] : 1;
      } else if (op.op === 'translate') {
        expect(
          /^translate\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.test(op.geometry),
          `${label} unparseable translate: ${op.geometry}`,
        ).toBe(true);
      } else if (op.op === 'scale') {
        const m = /^scale\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable scale: ${op.geometry}`).not.toBeNull();
        sx *= Number(m![1]);
        sy *= Number(m![2]);
      } else if (op.op === 'moveTo') {
        const m = /^moveTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable moveTo: ${op.geometry}`).not.toBeNull();
        const mx = Number(m![1]);
        const my = Number(m![2]);
        expect(mx, `${label} moveTo x >= ox`).toBeGreaterThanOrEqual(ox - eps);
        expect(mx, `${label} moveTo x <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
        expect(my, `${label} moveTo y >= oy`).toBeGreaterThanOrEqual(oy - eps);
        expect(my, `${label} moveTo y <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
      } else if (op.op === 'lineTo') {
        const m = /^lineTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable lineTo: ${op.geometry}`).not.toBeNull();
        const lx = Number(m![1]);
        const ly = Number(m![2]);
        expect(lx, `${label} lineTo x >= ox`).toBeGreaterThanOrEqual(ox - eps);
        expect(lx, `${label} lineTo x <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
        expect(ly, `${label} lineTo y >= oy`).toBeGreaterThanOrEqual(oy - eps);
        expect(ly, `${label} lineTo y <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
      } else if (op.op === 'qCurve') {
        const m = /^qCurve\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable qCurve: ${op.geometry}`).not.toBeNull();
        for (const [cx, cy] of [
          [Number(m![1]), Number(m![2])],
          [Number(m![3]), Number(m![4])],
        ] as const) {
          expect(cx, `${label} qCurve x >= ox`).toBeGreaterThanOrEqual(ox - eps);
          expect(cx, `${label} qCurve x <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
          expect(cy, `${label} qCurve y >= oy`).toBeGreaterThanOrEqual(oy - eps);
          expect(cy, `${label} qCurve y <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
        }
      } else if (op.op === 'bezier') {
        expect.fail(`${label} emitted unexpected bezierCurveTo op whose bounds cannot be verified`);
      } else if (op.op === 'rect' || op.op === 'fillRect' || op.op === 'strokeRect') {
        const m = new RegExp(`^${op.op}\\((-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?)\\)$`).exec(
          op.geometry,
        );
        expect(m, `${label} unparseable ${op.op}: ${op.geometry}`).not.toBeNull();
        const rx = Number(m![1]);
        const ry = Number(m![2]);
        const rw = Number(m![3]);
        const rh = Number(m![4]);
        expect(rw, `${label} ${op.op} w >= 0`).toBeGreaterThanOrEqual(0);
        expect(rh, `${label} ${op.op} h >= 0`).toBeGreaterThanOrEqual(0);
        expect(rx, `${label} ${op.op} x >= ox`).toBeGreaterThanOrEqual(ox - eps);
        expect(rx + rw, `${label} ${op.op} x+w <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
        expect(ry, `${label} ${op.op} y >= oy`).toBeGreaterThanOrEqual(oy - eps);
        expect(ry + rh, `${label} ${op.op} y+h <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
        if (op.op === 'fillRect') parsedFillRects += 1;
      } else if (op.op === 'arc') {
        const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),/.exec(op.geometry);
        expect(m, `${label} unparseable arc: ${op.geometry}`).not.toBeNull();
        const acx = Number(m![1]);
        const acy = Number(m![2]);
        const ar = Number(m![3]);
        const arx = Math.abs(ar * sx);
        const ary = Math.abs(ar * sy);
        expect(ar, `${label} arc r >= 0`).toBeGreaterThanOrEqual(0);
        expect(acx - arx, `${label} arc xMin >= ox`).toBeGreaterThanOrEqual(ox - eps);
        expect(acx + arx, `${label} arc xMax <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
        expect(acy - ary, `${label} arc yMin >= oy`).toBeGreaterThanOrEqual(oy - eps);
        expect(acy + ary, `${label} arc yMax <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
      }
    }

    for (const s of extractSegmentsIncludingClose(ops)) {
      expect(Math.min(s.x0, s.x1), `${label} seg xMin >= ox`).toBeGreaterThanOrEqual(ox - eps);
      expect(Math.max(s.x0, s.x1), `${label} seg xMax <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
      expect(Math.min(s.y0, s.y1), `${label} seg yMin >= oy`).toBeGreaterThanOrEqual(oy - eps);
      expect(Math.max(s.y0, s.y1), `${label} seg yMax <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
    }
    const parsedRects = extractRects(ops);
    expect(parsedRects.length, `${label} every fillRect op must be parsed`).toBe(parsedFillRects);
    for (const e of extractFilledEllipses(ops)) {
      expect(e.cx - e.rx, `${label} ellipse xMin >= ox`).toBeGreaterThanOrEqual(ox - eps);
      expect(e.cx + e.rx, `${label} ellipse xMax <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
      expect(e.cy - e.ry, `${label} ellipse yMin >= oy`).toBeGreaterThanOrEqual(oy - eps);
      expect(e.cy + e.ry, `${label} ellipse yMax <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
    }
  }

  it('produces rich deterministic 3F room stonework variety across a 6x6 grid with strict geometry bounds, <=10% warm focal budget, L<=0.022 & WCAG AA + CVD >=4.5:1', () => {
    const p3 = FLOOR_THEMES[3].palette;
    const size = 48;
    const inset = size * 0.16;
    const innerS = size - inset * 2;

    const bracketStyle = withAlpha(p3.wallTrimStrong, 0.26);
    const cartoucheBevelStyle = withAlpha(p3.wallTrimSubtle, 0.32);
    const cartoucheInkStyle = withAlpha(p3.crackInk, 0.54);
    const glyphInkStyle = withAlpha(p3.crackInk, 0.56);
    const glyphBevelStyle = withAlpha(p3.wallTrimSubtle, 0.3);
    const collarStyle = withAlpha(p3.crackInk, 0.52);
    const pinStyle = withAlpha(p3.accentMid, 0.32);
    const crackLipStyle = withAlpha(p3.wallTrimSubtle, 0.22);
    const patinaDarkStyle = withAlpha(p3.accentDark, 0.42);
    const patinaMidStyle = withAlpha(p3.accentMid, 0.24);
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const forbiddenAmberPrefix = `rgba(${amberRgb.r}, ${amberRgb.g}, ${amberRgb.b},`;
    const washRgb = hexToRgb(p3.floorWash);
    const floorWashRgbaRe = new RegExp(`^rgba\\(${washRgb.r},\\s*${washRgb.g},\\s*${washRgb.b},\\s*([0-9]+(?:\\.[0-9]+)?)\\)$`);
    const parseFloorWashAlpha = (style: string): number | null => {
      if (style === p3.floorWash) return 1;
      const m = floorWashRgbaRe.exec(style);
      return m !== null ? Number(m[1]) : null;
    };

    const geomSigs = new Set<string>();
    const cartoucheShapeSigs = new Set<string>();
    const glyphShapeSigs = new Set<string>();
    let cartoucheTiles = 0;
    let glyphTiles = 0;
    let collaredPinTiles = 0;
    let unadornedCenterTiles = 0;
    let crackTiles = 0;
    let bothCartoucheAndCrackTiles = 0;
    let patinaTiles = 0;
    let maxOuterWashAlpha = 0;
    let maxInnerWashAlpha = 0;

    for (let gy = 0; gy < 6; gy += 1) {
      for (let gx = 0; gx < 6; gx += 1) {
        const rec = createRecordingCtx();
        const recRepeat = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, 'none');
        drawThemedFloorSurface(recRepeat.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, 'none');
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('miter');
        expect(rec.ops, `3F room (${gx},${gy}) must be bit-exact deterministic`).toEqual(recRepeat.ops);
        expectAllTileGeometryInBounds(rec.ops, 0, 0, size, `3F room @48px (${gx},${gy})`);

        geomSigs.add(rec.ops.map((o) => o.geometry).join('|'));

        // Zero diagonal X segments from (0,0) and zero accentBright/amberPrimary overload.
        expect(rec.ops.some((o) => o.geometry === 'moveTo(0.0,0.0)'), `3F room (${gx},${gy}) stray (0,0) diagonal`).toBe(false);
        expect(
          rec.styles.some((s) => s === p3.accentBright || s === PALETTE.amberPrimary || s.startsWith(forbiddenAmberPrefix)),
          `3F room (${gx},${gy}) must never emit accentBright/amberPrimary`,
        ).toBe(false);

        const segs = extractSegmentsIncludingClose(rec.ops);
        const rects = extractRects(rec.ops);
        const ellipses = extractFilledEllipses(rec.ops);

        // Parse actual rendered fillRect floorWash alphas and forbid any unexpected brighter background fillRect or path fill.
        for (const op of rec.ops) {
          if (op.op === 'fillRect' || op.op === 'fill' || op.op === 'stroke' || op.op === 'strokeRect') {
            expect(op.alpha, `3F room (${gx},${gy}) ${op.op} globalAlpha must be 1`).toBe(1);
            expect(op.compositeOp, `3F room (${gx},${gy}) ${op.op} compositeOp must be source-over`).toBe('source-over');
          }
        }
        expect(rec.counts.fillRect, `3F room (${gx},${gy}) every fillRect must be accounted for`).toBe(rects.length);
        expect(rec.counts.strokeRect, `3F room (${gx},${gy}) must emit 0 unexpected strokeRects`).toBe(0);
        let baseFillCount = 0;
        let outerWashCount = 0;
        let innerWashCount = 0;
        let collarFillCount = 0;
        let pinFillCount = 0;
        for (const r of rects) {
          const isFullTile =
            Math.abs(r.x) <= 0.05 &&
            Math.abs(r.y) <= 0.05 &&
            Math.abs(r.w - size) <= 0.1 &&
            Math.abs(r.h - size) <= 0.1;
          const isInnerSquare =
            Math.abs(r.x - inset) <= 0.1 &&
            Math.abs(r.y - inset) <= 0.1 &&
            Math.abs(r.w - innerS) <= 0.15 &&
            Math.abs(r.h - innerS) <= 0.15;
          const washAlpha = parseFloorWashAlpha(r.style);
          if (washAlpha !== null) {
            expect(washAlpha, `3F room (${gx},${gy}) parsed floorWash alpha must be in [0..1]`).toBeGreaterThanOrEqual(0);
            expect(washAlpha, `3F room (${gx},${gy}) parsed floorWash alpha must be in [0..1]`).toBeLessThanOrEqual(1);
          }
          if (r.style === p3.floorBase && isFullTile) {
            baseFillCount += 1;
          } else if (washAlpha !== null && isFullTile) {
            outerWashCount += 1;
            maxOuterWashAlpha = Math.max(maxOuterWashAlpha, washAlpha);
          } else if (washAlpha !== null && isInnerSquare) {
            innerWashCount += 1;
            maxInnerWashAlpha = Math.max(maxInnerWashAlpha, washAlpha);
          } else if (r.style === collarStyle) {
            collarFillCount += 1;
          } else if (r.style === pinStyle) {
            pinFillCount += 1;
          } else {
            expect.fail(
              `3F room (${gx},${gy}) emitted unexpected background fillRect style=${r.style} rect=(${r.x},${r.y},${r.w},${r.h})`,
            );
          }
        }
        expect(baseFillCount, `3F room (${gx},${gy}) must emit exactly 1 full-tile floorBase fillRect`).toBe(1);
        expect(outerWashCount, `3F room (${gx},${gy}) must emit at most 1 full-tile floorWash fillRect`).toBeLessThanOrEqual(1);
        expect(innerWashCount, `3F room (${gx},${gy}) must emit exactly 1 inner-square floorWash fillRect`).toBe(1);
        expect(collarFillCount).toBeLessThanOrEqual(1);
        expect(pinFillCount).toBeLessThanOrEqual(1);

        // Even-only antique-bronze corner brackets (wallTrimStrong@0.26).
        const parity = (gx + gy) & 1;
        const bracketSegs = segs.filter((s) => s.style === bracketStyle);
        if (parity === 0) {
          expect(bracketSegs.length, `3F even room (${gx},${gy}) must draw 4 corner L-brackets`).toBe(8);
        } else {
          expect(bracketSegs.length, `3F odd room (${gx},${gy}) must omit wallTrimStrong@0.26 brackets`).toBe(0);
          expect(rec.styles.includes(bracketStyle)).toBe(false);
        }

        // 1. Stepped Eastern seal-stamp cartouche frame (strictly axis-aligned & inside innerS).
        const cartoucheBevels = segs.filter((s) => s.style === cartoucheBevelStyle);
        if (cartoucheBevels.length > 0) {
          cartoucheTiles += 1;
          cartoucheShapeSigs.add(
            cartoucheBevels.map((s) => `${s.x0.toFixed(1)},${s.y0.toFixed(1)}->${s.x1.toFixed(1)},${s.y1.toFixed(1)}`).join(';'),
          );
          expect(segs.some((s) => s.style === cartoucheInkStyle)).toBe(true);
          for (const cs of cartoucheBevels) {
            const isOrtho = Math.abs(cs.x1 - cs.x0) < 0.05 || Math.abs(cs.y1 - cs.y0) < 0.05;
            expect(isOrtho, `3F room (${gx},${gy}) cartouche must be axis-aligned`).toBe(true);
            expect(Math.min(cs.x0, cs.x1)).toBeGreaterThanOrEqual(inset - 0.1);
            expect(Math.max(cs.x0, cs.x1)).toBeLessThanOrEqual(size - inset + 0.1);
            expect(Math.min(cs.y0, cs.y1)).toBeGreaterThanOrEqual(inset - 0.1);
            expect(Math.max(cs.y0, cs.y1)).toBeLessThanOrEqual(size - inset + 0.1);
          }
        }

        // 2. Center motif: ancient incised seal-glyph vs collared antique-bronze boss stud vs calm unadorned stone.
        const glyphSegs = segs.filter((s) => s.style === glyphInkStyle);
        const glyphBevelSegs = segs.filter((s) => s.style === glyphBevelStyle);
        const pinRect = rects.find((r) => r.style === pinStyle);
        const collarRect = rects.find((r) => r.style === collarStyle);
        const collarSegs = segs.filter((s) => s.style === collarStyle);

        if (glyphSegs.length > 0) {
          glyphTiles += 1;
          expect(pinRect, `3F room (${gx},${gy}) glyph and pin are mutually exclusive`).toBeUndefined();
          expect(collarRect, `3F room (${gx},${gy}) glyph and collar are mutually exclusive`).toBeUndefined();
          expect(collarSegs.length).toBe(0);
          expect(glyphBevelSegs.length, `3F room (${gx},${gy}) glyph bevel count must match glyph ink`).toBe(glyphSegs.length);
          glyphShapeSigs.add(
            glyphSegs.map((s) => `${s.x0.toFixed(1)},${s.y0.toFixed(1)}->${s.x1.toFixed(1)},${s.y1.toFixed(1)}`).join(';'),
          );
          for (const gs of [...glyphSegs, ...glyphBevelSegs]) {
            const isOrtho = Math.abs(gs.x1 - gs.x0) < 0.05 || Math.abs(gs.y1 - gs.y0) < 0.05;
            const halfW = gs.lineWidth * 0.5;
            expect(isOrtho, `3F room (${gx},${gy}) center glyph ink/bevel must be axis-aligned`).toBe(true);
            expect(Math.min(gs.x0, gs.x1) - halfW).toBeGreaterThanOrEqual(size * 0.34 - 0.05);
            expect(Math.max(gs.x0, gs.x1) + halfW).toBeLessThanOrEqual(size * 0.66 + 0.05);
            expect(Math.min(gs.y0, gs.y1) - halfW).toBeGreaterThanOrEqual(size * 0.34 - 0.05);
            expect(Math.max(gs.y0, gs.y1) + halfW).toBeLessThanOrEqual(size * 0.66 + 0.05);
          }
        } else if (pinRect !== undefined) {
          collaredPinTiles += 1;
          expect(collarRect, `3F room (${gx},${gy}) bronze boss pin must sit in a recessed crackInk@0.52 collar`).toBeDefined();
          expect(collarSegs.length).toBe(4);
          expect(glyphBevelSegs.length, `3F room (${gx},${gy}) collared boss stud must emit 2-segment lower-right bevel`).toBe(2);
          // Defect #1 guard: exact 4-step paint order:
          // collar fill -> 4-segment crackInk@0.52 collar border -> 2-segment wallTrimSubtle@0.30 bevel -> inner boss pin fill.
          const collarFillOps = rec.ops.filter((o) => o.op === 'fillRect' && o.style === collarStyle);
          const collarStrokeOps = rec.ops.filter((o) => o.op === 'stroke' && o.style === collarStyle);
          const collarBevelStrokeOps = rec.ops.filter((o) => o.op === 'stroke' && o.style === glyphBevelStyle);
          const pinFillOps = rec.ops.filter((o) => o.op === 'fillRect' && o.style === pinStyle);
          expect(collarFillOps.length).toBe(1);
          expect(collarStrokeOps.length).toBe(1);
          expect(collarBevelStrokeOps.length).toBe(1);
          expect(pinFillOps.length).toBe(1);
          const collarFillIdx = rec.ops.findIndex((o) => o.op === 'fillRect' && o.style === collarStyle);
          const collarStrokeIdx = rec.ops.findIndex((o) => o.op === 'stroke' && o.style === collarStyle);
          const collarBevelStrokeIdx = rec.ops.findIndex((o) => o.op === 'stroke' && o.style === glyphBevelStyle);
          const pinFillIdx = rec.ops.findIndex((o) => o.op === 'fillRect' && o.style === pinStyle);
          expect(collarStrokeIdx, `3F room (${gx},${gy}) collar border must follow collar fill`).toBeGreaterThan(collarFillIdx);
          expect(
            collarBevelStrokeIdx,
            `3F room (${gx},${gy}) collar catchlight bevel must be stroked AFTER recessed collar border`,
          ).toBeGreaterThan(collarStrokeIdx);
          expect(pinFillIdx, `3F room (${gx},${gy}) inner boss pin must be filled AFTER collar bevel`).toBeGreaterThan(collarBevelStrokeIdx);

          for (const cs of [...collarSegs, ...glyphBevelSegs]) {
            const isOrtho = Math.abs(cs.x1 - cs.x0) < 0.05 || Math.abs(cs.y1 - cs.y0) < 0.05;
            const halfW = cs.lineWidth * 0.5;
            expect(isOrtho, `3F room (${gx},${gy}) collar border/bevel must be axis-aligned`).toBe(true);
            expect(Math.min(cs.x0, cs.x1) - halfW).toBeGreaterThanOrEqual(size * 0.34 - 0.05);
            expect(Math.max(cs.x0, cs.x1) + halfW).toBeLessThanOrEqual(size * 0.66 + 0.05);
            expect(Math.min(cs.y0, cs.y1) - halfW).toBeGreaterThanOrEqual(size * 0.34 - 0.05);
            expect(Math.max(cs.y0, cs.y1) + halfW).toBeLessThanOrEqual(size * 0.66 + 0.05);
          }
          // Verify the 2-segment collar bevel spans the full bottom (y = collarRect.y + h) & right (x = collarRect.x + w) edges.
          const hasBottomBevel = glyphBevelSegs.some(
            (s) =>
              Math.abs(s.y0 - s.y1) < 0.05 &&
              Math.abs(s.y0 - (collarRect!.y + collarRect!.h)) <= 0.15 &&
              Math.abs(Math.min(s.x0, s.x1) - collarRect!.x) <= 0.15 &&
              Math.abs(Math.max(s.x0, s.x1) - (collarRect!.x + collarRect!.w)) <= 0.15,
          );
          const hasRightBevel = glyphBevelSegs.some(
            (s) =>
              Math.abs(s.x0 - s.x1) < 0.05 &&
              Math.abs(s.x0 - (collarRect!.x + collarRect!.w)) <= 0.15 &&
              Math.abs(Math.min(s.y0, s.y1) - collarRect!.y) <= 0.15 &&
              Math.abs(Math.max(s.y0, s.y1) - (collarRect!.y + collarRect!.h)) <= 0.15,
          );
          expect(hasBottomBevel && hasRightBevel, `3F room (${gx},${gy}) collar bevel must span full bottom & right lip`).toBe(true);

          expect(collarRect!.w).toBeGreaterThan(pinRect.w);
          expect(collarRect!.h).toBeGreaterThan(pinRect.h);
          expect(collarRect!.x).toBeGreaterThanOrEqual(size * 0.34 - 0.05);
          expect(collarRect!.x + collarRect!.w).toBeLessThanOrEqual(size * 0.66 + 0.05);
          expect(collarRect!.y).toBeGreaterThanOrEqual(size * 0.34 - 0.05);
          expect(collarRect!.y + collarRect!.h).toBeLessThanOrEqual(size * 0.66 + 0.05);
        } else {
          unadornedCenterTiles += 1;
          expect(collarRect).toBeUndefined();
          expect(collarSegs.length).toBe(0);
          expect(glyphBevelSegs.length).toBe(0);
        }

        // 3a. Combined cartouche ink & weathered outer-margin basalt hairline fracture
        //     (unconditionally partition crackInk@0.54 into [0, cartoucheBevels.length) and [cartoucheBevels.length, end)).
        const crackLips = segs.filter((s) => s.style === crackLipStyle);
        const ink054Segs = segs.filter((s) => s.style === cartoucheInkStyle);
        expect(
          ink054Segs.length,
          `3F room (${gx},${gy}) crackInk@0.54 segs must equal cartoucheBevels + crackLips`,
        ).toBe(cartoucheBevels.length + crackLips.length);

        const cartoucheInkSlice = ink054Segs.slice(0, cartoucheBevels.length);
        for (const ci of cartoucheInkSlice) {
          const isOrtho = Math.abs(ci.x1 - ci.x0) < 0.05 || Math.abs(ci.y1 - ci.y0) < 0.05;
          expect(isOrtho, `3F room (${gx},${gy}) cartouche ink must be axis-aligned`).toBe(true);
          expect(Math.min(ci.x0, ci.x1)).toBeGreaterThanOrEqual(inset - 0.1);
          expect(Math.max(ci.x0, ci.x1)).toBeLessThanOrEqual(size - inset + 0.1);
          expect(Math.min(ci.y0, ci.y1)).toBeGreaterThanOrEqual(inset - 0.1);
          expect(Math.max(ci.y0, ci.y1)).toBeLessThanOrEqual(size - inset + 0.1);
        }

        const crackInkSlice = ink054Segs.slice(cartoucheBevels.length);
        expect(crackInkSlice.length).toBe(crackLips.length);
        if (crackLips.length > 0) {
          crackTiles += 1;
          if (cartoucheBevels.length > 0) {
            bothCartoucheAndCrackTiles += 1;
          }
          for (const cl of [...crackLips, ...crackInkSlice]) {
            const inTopOrBotMargin =
              (Math.min(cl.y0, cl.y1) >= -0.05 &&
                Math.max(cl.y0, cl.y1) <= inset + 0.1 &&
                Math.min(cl.x0, cl.x1) >= size * 0.22 &&
                Math.max(cl.x0, cl.x1) <= size * 0.78) ||
              (Math.min(cl.y0, cl.y1) >= size - inset - 0.1 &&
                Math.max(cl.y0, cl.y1) <= size + 0.05 &&
                Math.min(cl.x0, cl.x1) >= size * 0.22 &&
                Math.max(cl.x0, cl.x1) <= size * 0.78);
            const inLeftOrRightMargin =
              (Math.min(cl.x0, cl.x1) >= -0.05 &&
                Math.max(cl.x0, cl.x1) <= inset + 0.1 &&
                Math.min(cl.y0, cl.y1) >= size * 0.22 &&
                Math.max(cl.y0, cl.y1) <= size * 0.78) ||
              (Math.min(cl.x0, cl.x1) >= size - inset - 0.1 &&
                Math.max(cl.x0, cl.x1) <= size + 0.05 &&
                Math.min(cl.y0, cl.y1) >= size * 0.22 &&
                Math.max(cl.y0, cl.y1) <= size * 0.78);
            expect(inTopOrBotMargin || inLeftOrRightMargin, `3F room (${gx},${gy}) crack must stay in outer margin away from corners`).toBe(true);
          }
        }

        // 3b. Quiet antique-patina flecks tucked along the concentric mortar groove & strictly inside [0..size].
        const patinaEllipses = ellipses.filter((e) => e.style === patinaDarkStyle || e.style === patinaMidStyle);
        // Every path fill() on a 3F room tile must be a verified patina ellipse (forbids hidden rect+fill background washes).
        expect(rec.counts.fill, `3F room (${gx},${gy}) must emit no non-patina path fill() ops`).toBe(patinaEllipses.length);
        if (patinaEllipses.length > 0) {
          patinaTiles += 1;
          expect(patinaEllipses.length).toBeGreaterThanOrEqual(2);
          expect(patinaEllipses.length).toBeLessThanOrEqual(3);
          expect(patinaEllipses.some((e) => e.style === patinaDarkStyle)).toBe(true);
          expect(patinaEllipses.some((e) => e.style === patinaMidStyle)).toBe(true);
          for (const pe of patinaEllipses) {
            expect(pe.cx - pe.rx, `3F room (${gx},${gy}) patina fleck xMin >= 0`).toBeGreaterThanOrEqual(0);
            expect(pe.cx + pe.rx, `3F room (${gx},${gy}) patina fleck xMax <= size`).toBeLessThanOrEqual(size);
            expect(pe.cy - pe.ry, `3F room (${gx},${gy}) patina fleck yMin >= 0`).toBeGreaterThanOrEqual(0);
            expect(pe.cy + pe.ry, `3F room (${gx},${gy}) patina fleck yMax <= size`).toBeLessThanOrEqual(size);
            const distToInnerEdge = Math.min(
              Math.abs(pe.cx - inset),
              Math.abs(pe.cx - (size - inset)),
              Math.abs(pe.cy - inset),
              Math.abs(pe.cy - (size - inset)),
            );
            expect(distToInnerEdge, `3F room (${gx},${gy}) patina fleck must hug concentric mortar groove`).toBeLessThanOrEqual(size * 0.04);
          }
        }

        // Warm metallic focal budget (brackets + boss pin + patina flecks) <= 10% of tile area.
        let warmPxArea = 0;
        for (const bs of bracketSegs) {
          warmPxArea += Math.hypot(bs.x1 - bs.x0, bs.y1 - bs.y0) * bs.lineWidth;
        }
        if (pinRect !== undefined) {
          warmPxArea += pinRect.w * pinRect.h;
        }
        for (const pe of patinaEllipses) {
          warmPxArea += Math.PI * pe.rx * pe.ry;
        }
        expect(warmPxArea / (size * size), `3F room (${gx},${gy}) warm focal area <= 10%`).toBeLessThanOrEqual(0.1);
      }
    }

    // Rich room variety across 36 stones: >= 6 distinct pure-geometry signatures & all ceremonial features exercised.
    expect(geomSigs.size, `3F 6x6 room grid must produce >= 6 distinct pure-geometry signatures (got ${geomSigs.size})`).toBeGreaterThanOrEqual(6);
    expect(cartoucheTiles, '3F room grid must exercise stepped seal-tablet cartouche frames').toBeGreaterThanOrEqual(6);
    expect(cartoucheShapeSigs.size, '3F room grid must exercise multiple cartouche variants').toBeGreaterThanOrEqual(2);
    expect(glyphTiles, '3F room grid must exercise incised center seal-stamp glyphs').toBeGreaterThanOrEqual(3);
    expect(glyphShapeSigs.size, '3F room grid must exercise multiple seal-glyph variants').toBeGreaterThanOrEqual(2);
    expect(collaredPinTiles, '3F room grid must exercise collared antique-bronze boss pins').toBeGreaterThanOrEqual(4);
    expect(unadornedCenterTiles, '3F room grid must preserve calm unadorned center stones').toBeGreaterThanOrEqual(8);
    expect(crackTiles, '3F room grid must exercise weathered outer-margin hairline fractures').toBeGreaterThanOrEqual(2);
    expect(bothCartoucheAndCrackTiles, '3F room grid must exercise simultaneous cartouche + hairline crack tiles').toBeGreaterThanOrEqual(1);
    expect(patinaTiles, '3F room grid must exercise quiet mortar-groove patina flecks').toBeGreaterThanOrEqual(3);

    // Worst-case composited 3F room luminance derived from ACTUAL rendered fillRect floorWash alphas
    // stays strictly <= 0.015 (<= 0.022) and passes WCAG 2.1 AA + Machado P/D/T CVD >= 4.5:1 against ALL foregrounds & 11 markers.
    expect(maxOuterWashAlpha, '3F 6x6 room grid must render positive outer full-tile floorWash alpha').toBeGreaterThan(0);
    expect(maxInnerWashAlpha, '3F 6x6 room grid must render positive inner-square floorWash alpha').toBeGreaterThan(0);
    const step1 = blendHex(p3.floorWash, p3.floorBase, maxOuterWashAlpha);
    const doubleWashed = {
      r: washRgb.r * maxInnerWashAlpha + step1.r * (1 - maxInnerWashAlpha),
      g: washRgb.g * maxInnerWashAlpha + step1.g * (1 - maxInnerWashAlpha),
      b: washRgb.b * maxInnerWashAlpha + step1.b * (1 - maxInnerWashAlpha),
    };
    const roomSurfaces = [
      ['3F room floorBase', hexToRgb(p3.floorBase)],
      [
        `3F room observed worst-case double-washed seal inner square (${maxOuterWashAlpha.toFixed(3)} + ${maxInnerWashAlpha.toFixed(3)})`,
        doubleWashed,
      ],
      ['3F room ceiling pure floorWash', washRgb],
    ] as const;

    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;

    const allElevenRoomMarkers: Readonly<Record<Exclude<RoomMarker, 'none'>, string>> = {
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
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ...Object.entries(allElevenRoomMarkers).map(([k, v]) => [`marker:${k}`, v] as const),
    ];

    for (const [label, bgRgb] of roomSurfaces) {
      const bgLum = rgbLuminance(bgRgb.r, bgRgb.g, bgRgb.b);
      expect(bgLum, `${label} luminance must stay <= 0.015`).toBeLessThanOrEqual(0.015);
      expect(bgLum, `${label} luminance must stay <= 0.022`).toBeLessThanOrEqual(0.022);
      for (const [fgLabel, fgHex] of allTokens) {
        const fgRgb = hexToRgb(fgHex);
        const normalCr = lumContrastRatio(rgbLuminance(fgRgb.r, fgRgb.g, fgRgb.b), bgLum);
        expect(normalCr, `${label} vs ${fgLabel} [Normal]`).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of cvdModes) {
          const cvdCr = lumContrastRatio(
            simulatedLuminanceRgb(fgRgb.r, fgRgb.g, fgRgb.b, matrix),
            simulatedLuminanceRgb(bgRgb.r, bgRgb.g, bgRgb.b, matrix),
          );
          expect(cvdCr, `${label} vs ${fgLabel} [${modeName}]`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('breaks strict ABAB repetition on 3F corridors (>=4 distinct signatures per 8-tile H/V run), bounds side-channel stonework to [0..0.14]/[0.86..1.0], and closes dead seedTileRng', () => {
    const p3 = FLOOR_THEMES[3].palette;
    const size = 48;
    const sideChannelJointStyle = withAlpha(p3.crackInk, 0.6);
    const patinaDarkStyle = withAlpha(p3.accentDark, 0.4);
    const patinaMidStyle = withAlpha(p3.accentMid, 0.22);
    const bronzeHiStyle = withAlpha(p3.wallTrimStrong, 0.28);
    const bracketStyle = withAlpha(p3.wallTrimStrong, 0.26);
    const pinStyle = withAlpha(p3.accentMid, 0.32);
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const forbiddenAmberPrefix = `rgba(${amberRgb.r}, ${amberRgb.g}, ${amberRgb.b},`;

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      const geomSigs = new Set<string>();
      const channelAPositions = new Set<string>();
      const channelBPositions = new Set<string>();
      let sawCurbLedgeSeam = false;
      let patinaTileCount = 0;

      for (let i = 0; i < 8; i += 1) {
        const gx = horiz ? 6 + i : 3;
        const gy = horiz ? 3 : 6 + i;
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, axis);
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('miter');
        expectAllTileGeometryInBounds(rec.ops, 0, 0, size, `3F ${axis} corridor @48px (${gx},${gy})`);

        expect(
          rec.styles.some((s) => s === p3.accentBright || s === PALETTE.amberPrimary || s.startsWith(forbiddenAmberPrefix)),
          `3F ${axis} corridor (${gx},${gy}) must never emit accentBright/amberPrimary`,
        ).toBe(false);

        geomSigs.add(rec.ops.map((o) => o.geometry).join('|'));

        const segs = extractSegmentsIncludingClose(rec.ops);
        const rects = extractRects(rec.ops);
        const ellipses = extractFilledEllipses(rec.ops);
        expect(rec.counts.fillRect, `3F ${axis} (${gx},${gy}) every fillRect must be parsed`).toBe(rects.length);
        expect(rec.counts.strokeRect, `3F ${axis} (${gx},${gy}) must emit 0 unexpected strokeRects`).toBe(0);

        // Every single stroked segment in 3F corridors must remain strictly axis-aligned.
        for (const s of segs) {
          const isOrtho = Math.abs(s.x1 - s.x0) < 0.05 || Math.abs(s.y1 - s.y0) < 0.05;
          expect(isOrtho, `3F ${axis} (${gx},${gy}) segment (${s.x0},${s.y0})->(${s.x1},${s.y1}) must be axis-aligned`).toBe(true);
        }

        // Flanking side-channel staggered cross-joints & optional curb ledge seam (crackInk@0.60)
        // must stay strictly bounded within [0..0.14*size] or [0.86*size..size] cross-axis AND [0..size] along-axis.
        const curbSegs = segs.filter((s) => s.style === sideChannelJointStyle);
        expect(curbSegs.length, `3F ${axis} (${gx},${gy}) must emit >=2 outer curbstone cross-joints`).toBeGreaterThanOrEqual(2);
        for (const cs of curbSegs) {
          const cMin = horiz ? Math.min(cs.y0, cs.y1) : Math.min(cs.x0, cs.x1);
          const cMax = horiz ? Math.max(cs.y0, cs.y1) : Math.max(cs.x0, cs.x1);
          const aMin = horiz ? Math.min(cs.x0, cs.x1) : Math.min(cs.y0, cs.y1);
          const aMax = horiz ? Math.max(cs.x0, cs.x1) : Math.max(cs.y0, cs.y1);
          const inChannelA = cMin >= -0.05 && cMax <= size * 0.14 + 0.1;
          const inChannelB = cMin >= size * 0.86 - 0.1 && cMax <= size + 0.05;
          expect(inChannelA || inChannelB, `3F ${axis} (${gx},${gy}) curbstone seg [${cMin}..${cMax}] escaped side channel`).toBe(true);
          expect(aMin, `3F ${axis} (${gx},${gy}) curbstone seg along-axis min >= 0`).toBeGreaterThanOrEqual(0);
          expect(aMax, `3F ${axis} (${gx},${gy}) curbstone seg along-axis max <= size`).toBeLessThanOrEqual(size);

          const isTransverse = horiz ? Math.abs(cs.x0 - cs.x1) < 0.05 : Math.abs(cs.y0 - cs.y1) < 0.05;
          if (isTransverse) {
            const axisCoord = (horiz ? cs.x0 : cs.y0).toFixed(1);
            if (inChannelA) channelAPositions.add(axisCoord);
            else channelBPositions.add(axisCoord);
          } else {
            sawCurbLedgeSeam = true;
          }
        }

        // Quiet outer-channel aged-bronze patina flecks strictly tucked inside <=0.13 or >=0.87 & full [0..size].
        const patinaEllipses = ellipses.filter((e) => e.style === patinaDarkStyle || e.style === patinaMidStyle);
        expect(rec.counts.fill, `3F ${axis} (${gx},${gy}) must emit no non-patina path fill() ops`).toBe(patinaEllipses.length);
        if (patinaEllipses.length > 0) {
          patinaTileCount += 1;
          expect(patinaEllipses.some((e) => e.style === patinaDarkStyle)).toBe(true);
          expect(patinaEllipses.some((e) => e.style === patinaMidStyle)).toBe(true);
          for (const pe of patinaEllipses) {
            expect(pe.cx - pe.rx, `3F ${axis} (${gx},${gy}) patina fleck xMin >= 0`).toBeGreaterThanOrEqual(0);
            expect(pe.cx + pe.rx, `3F ${axis} (${gx},${gy}) patina fleck xMax <= size`).toBeLessThanOrEqual(size);
            expect(pe.cy - pe.ry, `3F ${axis} (${gx},${gy}) patina fleck yMin >= 0`).toBeGreaterThanOrEqual(0);
            expect(pe.cy + pe.ry, `3F ${axis} (${gx},${gy}) patina fleck yMax <= size`).toBeLessThanOrEqual(size);
            const crossCenter = horiz ? pe.cy : pe.cx;
            const crossR = horiz ? pe.ry : pe.rx;
            const inOuterA = crossCenter - crossR >= -0.1 && crossCenter + crossR <= size * 0.13 + 0.1;
            const inOuterB = crossCenter - crossR >= size * 0.87 - 0.1 && crossCenter + crossR <= size + 0.1;
            expect(inOuterA || inOuterB, `3F ${axis} (${gx},${gy}) patina fleck cross=${crossCenter}±${crossR} escaped outer channel`).toBe(true);
          }
        }

        // Total warm focal area (rails + brackets + pin + outer-channel patina) strictly <= 10%.
        let warmPxArea = 0;
        for (const s of segs) {
          if (s.style === bronzeHiStyle || s.style === bracketStyle) {
            warmPxArea += Math.hypot(s.x1 - s.x0, s.y1 - s.y0) * s.lineWidth;
          }
        }
        for (const r of rects) {
          if (r.style === pinStyle) warmPxArea += r.w * r.h;
        }
        for (const pe of patinaEllipses) {
          warmPxArea += Math.PI * pe.rx * pe.ry;
        }
        expect(warmPxArea / (size * size), `3F ${axis} (${gx},${gy}) total warm focal area <= 10%`).toBeLessThanOrEqual(0.1);
      }

      // Breaks pure 2-tile ABAB repetition decisively across 8 consecutive tiles!
      expect(geomSigs.size, `3F ${axis} 8-tile corridor must yield >= 4 distinct geometry signatures (got ${geomSigs.size})`).toBeGreaterThanOrEqual(4);
      expect(channelAPositions.size, `3F ${axis} channel A cross-joints must stagger across tiles`).toBeGreaterThanOrEqual(4);
      expect(channelBPositions.size, `3F ${axis} channel B cross-joints must stagger across tiles`).toBeGreaterThanOrEqual(4);
      expect(sawCurbLedgeSeam || patinaTileCount > 0, `3F ${axis} 8-tile corridor must exercise secondary channel detail`).toBe(true);

      // Verify curbstone cross-joints, ledge seams & patina flecks over a 16-tile stretch (~32% patina rate) stay strictly bounded.
      let extendedPatinaTiles = 0;
      let sawExtendedCurbLedgeSeam = false;
      for (let i = 0; i < 16; i += 1) {
        const gx = horiz ? 6 + i : 3;
        const gy = horiz ? 3 : 6 + i;
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, axis);
        expectAllTileGeometryInBounds(rec.ops, 0, 0, size, `3F ${axis} extended @48px (${gx},${gy})`);
        const segs = extractSegmentsIncludingClose(rec.ops);
        const curbSegs = segs.filter((s) => s.style === sideChannelJointStyle);
        expect(curbSegs.length, `3F ${axis} extended (${gx},${gy}) must emit >=2 curbstone joints`).toBeGreaterThanOrEqual(2);
        for (const cs of curbSegs) {
          const cMin = horiz ? Math.min(cs.y0, cs.y1) : Math.min(cs.x0, cs.x1);
          const cMax = horiz ? Math.max(cs.y0, cs.y1) : Math.max(cs.x0, cs.x1);
          const aMin = horiz ? Math.min(cs.x0, cs.x1) : Math.min(cs.y0, cs.y1);
          const aMax = horiz ? Math.max(cs.x0, cs.x1) : Math.max(cs.y0, cs.y1);
          const inChannelA = cMin >= -0.05 && cMax <= size * 0.14 + 0.1;
          const inChannelB = cMin >= size * 0.86 - 0.1 && cMax <= size + 0.05;
          expect(inChannelA || inChannelB, `3F ${axis} extended (${gx},${gy}) curbstone seg escaped side channel`).toBe(true);
          expect(aMin, `3F ${axis} extended (${gx},${gy}) curbstone seg along-axis min >= 0`).toBeGreaterThanOrEqual(0);
          expect(aMax, `3F ${axis} extended (${gx},${gy}) curbstone seg along-axis max <= size`).toBeLessThanOrEqual(size);
          const isTransverse = horiz ? Math.abs(cs.x0 - cs.x1) < 0.05 : Math.abs(cs.y0 - cs.y1) < 0.05;
          if (!isTransverse) sawExtendedCurbLedgeSeam = true;
        }
        const patinaEllipses = extractFilledEllipses(rec.ops).filter((e) => e.style === patinaDarkStyle || e.style === patinaMidStyle);
        expect(rec.counts.fill, `3F ${axis} extended (${gx},${gy}) must emit no non-patina path fill() ops`).toBe(patinaEllipses.length);
        if (patinaEllipses.length > 0) {
          extendedPatinaTiles += 1;
          expect(patinaEllipses.some((e) => e.style === patinaDarkStyle)).toBe(true);
          expect(patinaEllipses.some((e) => e.style === patinaMidStyle)).toBe(true);
          for (const pe of patinaEllipses) {
            expect(pe.cx - pe.rx, `3F ${axis} extended (${gx},${gy}) patina fleck xMin >= 0`).toBeGreaterThanOrEqual(0);
            expect(pe.cx + pe.rx, `3F ${axis} extended (${gx},${gy}) patina fleck xMax <= size`).toBeLessThanOrEqual(size);
            expect(pe.cy - pe.ry, `3F ${axis} extended (${gx},${gy}) patina fleck yMin >= 0`).toBeGreaterThanOrEqual(0);
            expect(pe.cy + pe.ry, `3F ${axis} extended (${gx},${gy}) patina fleck yMax <= size`).toBeLessThanOrEqual(size);
            const crossCenter = horiz ? pe.cy : pe.cx;
            const crossR = horiz ? pe.ry : pe.rx;
            const inOuterA = crossCenter - crossR >= -0.1 && crossCenter + crossR <= size * 0.13 + 0.1;
            const inOuterB = crossCenter - crossR >= size * 0.87 - 0.1 && crossCenter + crossR <= size + 0.1;
            expect(inOuterA || inOuterB, `3F ${axis} extended (${gx},${gy}) patina fleck escaped outer channel`).toBe(true);
          }
        }
      }
      expect(sawExtendedCurbLedgeSeam, `3F ${axis} 16-tile corridor must exercise curb ledge seam`).toBe(true);
      expect(extendedPatinaTiles, `3F ${axis} 16-tile corridor must exercise outer-channel patina flecks`).toBeGreaterThanOrEqual(2);
    }

    // Static source hygiene & dead-RNG closure check: drawSealCourtCorridor actively consumes nextTileRng().
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    for (const fnName of ['drawSealCourtCorridor', 'drawSealCourtFloor'] as const) {
      const start = themesSrc.indexOf(`function ${fnName}(`);
      expect(start, `${fnName} must exist`).toBeGreaterThan(-1);
      const end = themesSrc.indexOf('\n}\n', start + 1);
      expect(end, `${fnName} closing brace`).toBeGreaterThan(start);
      const body = themesSrc.slice(start, end + 2);
      expect(body, `${fnName} must consume nextTileRng()`).toContain('nextTileRng(');
      expect(body, `${fnName} must not allocate template strings`).not.toContain('`');
      expect(body, `${fnName} must not allocate arrow closures`).not.toContain('=>');
      expect(body, `${fnName} must not call createVisualRng`).not.toContain('createVisualRng(');
      expect(body, `${fnName} must not call Math.random`).not.toContain('Math.random');
      expect(body, `${fnName} must not call Date.now`).not.toContain('Date.now');
      expect(body, `${fnName} must not use accentBright`).not.toContain('accentBright');
      expect(body, `${fnName} must not use amberPrimary`).not.toContain('amberPrimary');
    }
  });

  it('passes compact-to-large sizes [1,4,8,10,12,16,48,64], negative coords, polluted lineCap/lineJoin, zero WITH_ALPHA_CACHE churn & zero steady-state redraws on 3F', () => {
    const p3 = FLOOR_THEMES[3].palette;
    const cartoucheBevelStyle = withAlpha(p3.wallTrimSubtle, 0.32);
    const cartoucheInkStyle = withAlpha(p3.crackInk, 0.54);
    const glyphInkStyle = withAlpha(p3.crackInk, 0.56);
    const glyphBevelStyle = withAlpha(p3.wallTrimSubtle, 0.3);
    const pinStyle = withAlpha(p3.accentMid, 0.32);
    const collarStyle = withAlpha(p3.crackInk, 0.52);
    const crackLipStyle = withAlpha(p3.wallTrimSubtle, 0.22);
    const patinaDarkRoomStyle = withAlpha(p3.accentDark, 0.42);
    const patinaMidRoomStyle = withAlpha(p3.accentMid, 0.24);
    const sideChannelJointStyle = withAlpha(p3.crackInk, 0.6);
    const patinaDarkCorrStyle = withAlpha(p3.accentDark, 0.4);
    const patinaMidCorrStyle = withAlpha(p3.accentMid, 0.22);

    const sizes = [1, 4, 8, 10, 12, 16, 48, 64] as const;
    const axes: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];
    const coords: readonly (readonly [number, number, number, number])[] = [
      [2, 3, 0, 0],
      [-7, -11, -96, -144],
    ];

    for (const axis of axes) {
      for (const sz of sizes) {
        for (const [gx, gy, ox, oy] of coords) {
          const recA = createRecordingCtx();
          const recB = createRecordingCtx();
          recA.ctx.lineCap = 'round';
          recA.ctx.lineJoin = 'bevel';
          recB.ctx.lineCap = 'square';
          recB.ctx.lineJoin = 'round';

          drawThemedFloorSurface(recA.ctx, FLOOR_THEMES[3], gx, gy, ox, oy, sz, axis);
          drawThemedFloorSurface(recB.ctx, FLOOR_THEMES[3], gx, gy, ox, oy, sz, axis);

          expect(recA.getSaveDepth()).toBe(0);
          expect(recB.getSaveDepth()).toBe(0);
          expect(recA.ctx.lineCap, `3F ${axis} @${sz}px (${gx},${gy}) lineCap`).toBe('butt');
          expect(recA.ctx.lineJoin, `3F ${axis} @${sz}px (${gx},${gy}) lineJoin`).toBe('miter');
          expect(recB.ctx.lineCap).toBe('butt');
          expect(recB.ctx.lineJoin).toBe('miter');
          expect(recA.ops, `3F ${axis} @${sz}px (${gx},${gy}) polluted parity`).toEqual(recB.ops);
          expectAllTileGeometryInBounds(recA.ops, ox, oy, sz, `3F ${axis} @${sz}px (${gx},${gy})@(${ox},${oy})`);
        }
      }
    }

    // Non-vacuous multi-tile size-gating proof:
    // Step A: Prove at 48px that the 6x6 room grid & 16-tile H/V corridor stretches trigger EVERY feature.
    let ref48Cartouche = 0;
    let ref48Crack = 0;
    let ref48RoomPatina = 0;
    let ref48Glyph = 0;
    let ref48CollaredPin = 0;
    for (let gy = 0; gy < 6; gy += 1) {
      for (let gx = 0; gx < 6; gx += 1) {
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, 48, 'none');
        if (rec.styles.includes(cartoucheBevelStyle)) ref48Cartouche += 1;
        if (rec.styles.includes(crackLipStyle)) ref48Crack += 1;
        if (rec.styles.includes(patinaDarkRoomStyle) && rec.styles.includes(patinaMidRoomStyle)) ref48RoomPatina += 1;
        if (rec.styles.includes(glyphInkStyle)) ref48Glyph += 1;
        if (rec.styles.includes(pinStyle) && rec.styles.includes(collarStyle)) ref48CollaredPin += 1;
      }
    }
    expect(ref48Cartouche, '48px 6x6 room baseline must trigger cartouche').toBeGreaterThan(0);
    expect(ref48Crack, '48px 6x6 room baseline must trigger hairline crack').toBeGreaterThan(0);
    expect(ref48RoomPatina, '48px 6x6 room baseline must trigger room patina').toBeGreaterThan(0);
    expect(ref48Glyph, '48px 6x6 room baseline must trigger center glyph').toBeGreaterThan(0);
    expect(ref48CollaredPin, '48px 6x6 room baseline must trigger collared boss pin').toBeGreaterThan(0);

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      let ref48CurbJoints = 0;
      let ref48CorrPatina = 0;
      for (let i = 0; i < 16; i += 1) {
        const gx = horiz ? 6 + i : 3;
        const gy = horiz ? 3 : 6 + i;
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, 48, axis);
        if (rec.styles.includes(sideChannelJointStyle)) ref48CurbJoints += 1;
        if (rec.styles.includes(patinaDarkCorrStyle) && rec.styles.includes(patinaMidCorrStyle)) ref48CorrPatina += 1;
      }
      expect(ref48CurbJoints, `48px 16-tile ${axis} corridor baseline must trigger curbstone joints`).toBe(16);
      expect(ref48CorrPatina, `48px 16-tile ${axis} corridor baseline must trigger corridor patina`).toBeGreaterThanOrEqual(2);
    }

    // Step B: Verify strict size-gating absence & full tile containment across those exact proven multi-tile windows
    // (including immediate off-by-one pre-threshold sizes 7, 9, 11, 15):
    // - Corridor sz < 8 (1, 4, 7): Step 5b sideChannelJointStyle absent;
    // - Corridor sz < 10 (1, 4, 7, 8, 9): Step 5c corridor patina absent;
    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      for (const sz of [1, 4, 7, 8, 9] as const) {
        for (let i = 0; i < 16; i += 1) {
          const gx = horiz ? 6 + i : 3;
          const gy = horiz ? 3 : 6 + i;
          const rec = createRecordingCtx();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, sz, axis);
          expectAllTileGeometryInBounds(rec.ops, 0, 0, sz, `3F ${axis} gate @${sz}px (${gx},${gy})`);
          if (sz < 8) {
            expect(rec.styles.includes(sideChannelJointStyle), `3F ${axis} @${sz}px (${gx},${gy}) must omit curbstone joints`).toBe(false);
          }
          expect(rec.styles.includes(patinaDarkCorrStyle), `3F ${axis} @${sz}px (${gx},${gy}) must omit dark corridor patina`).toBe(false);
          expect(rec.styles.includes(patinaMidCorrStyle), `3F ${axis} @${sz}px (${gx},${gy}) must omit mid corridor patina`).toBe(false);
          expect(rec.counts.fill, `3F ${axis} @${sz}px (${gx},${gy}) must emit 0 path fills`).toBe(0);
          expect(extractFilledEllipses(rec.ops).length, `3F ${axis} @${sz}px (${gx},${gy}) must emit 0 patina ellipses`).toBe(0);
        }
      }
    }

    // - Room sz < 12 (1, 4, 8, 10, 11): cartouche, crack, room-patina absent;
    // - Room sz < 16 (1, 4, 8, 10, 11, 12, 15): glyph, pin, collar absent.
    for (const sz of [1, 4, 8, 10, 11, 12, 15] as const) {
      for (let gy = 0; gy < 6; gy += 1) {
        for (let gx = 0; gx < 6; gx += 1) {
          const rec = createRecordingCtx();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, sz, 'none');
          expectAllTileGeometryInBounds(rec.ops, 0, 0, sz, `3F room gate @${sz}px (${gx},${gy})`);
          if (sz < 12) {
            expect(rec.styles.includes(cartoucheBevelStyle), `3F room @${sz}px (${gx},${gy}) must omit cartouche bevel`).toBe(false);
            expect(rec.styles.includes(cartoucheInkStyle), `3F room @${sz}px (${gx},${gy}) must omit cartouche/crack ink`).toBe(false);
            expect(rec.styles.includes(crackLipStyle), `3F room @${sz}px (${gx},${gy}) must omit crack lip`).toBe(false);
            expect(rec.styles.includes(patinaDarkRoomStyle), `3F room @${sz}px (${gx},${gy}) must omit dark room patina`).toBe(false);
            expect(rec.styles.includes(patinaMidRoomStyle), `3F room @${sz}px (${gx},${gy}) must omit mid room patina`).toBe(false);
            expect(rec.counts.fill, `3F room @${sz}px (${gx},${gy}) must emit 0 path fills`).toBe(0);
            expect(extractFilledEllipses(rec.ops).length, `3F room @${sz}px (${gx},${gy}) must emit 0 patina ellipses`).toBe(0);
          }
          expect(rec.styles.includes(glyphInkStyle), `3F room @${sz}px (${gx},${gy}) must omit center glyph ink`).toBe(false);
          expect(rec.styles.includes(glyphBevelStyle), `3F room @${sz}px (${gx},${gy}) must omit center glyph/collar bevel`).toBe(false);
          expect(rec.styles.includes(pinStyle), `3F room @${sz}px (${gx},${gy}) must omit boss pin`).toBe(false);
          expect(rec.styles.includes(collarStyle), `3F room @${sz}px (${gx},${gy}) must omit recessed collar`).toBe(false);
        }
      }
    }

    // Step C: Activation-threshold geometry containment strictly inside [ox..ox+sz, oy..oy+sz]
    // at BOTH (0, 0) AND negative canvas origins (-96, -144):
    const testOrigins: readonly (readonly [number, number])[] = [
      [0, 0],
      [-96, -144],
    ];

    for (const [ox, oy] of testOrigins) {
      // - @8px: corridor curbstone joints (H & V across 16-tile stretches).
      for (const axis of ['horizontal', 'vertical'] as const) {
        const horiz = axis === 'horizontal';
        let checked8CurbTiles = 0;
        for (let i = 0; i < 16; i += 1) {
          const gx = horiz ? 6 + i : 3;
          const gy = horiz ? 3 : 6 + i;
          const rec = createRecordingCtx();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, ox, oy, 8, axis);
          expectAllTileGeometryInBounds(rec.ops, ox, oy, 8, `3F ${axis} @8px (${gx},${gy})@(${ox},${oy})`);
          const curbSegs = extractSegmentsIncludingClose(rec.ops).filter((s) => s.style === sideChannelJointStyle);
          expect(curbSegs.length, `3F ${axis} @8px (${gx},${gy}) must activate >=2 curbstone joints`).toBeGreaterThanOrEqual(2);
          checked8CurbTiles += 1;
          const cOrig = horiz ? oy : ox;
          const aOrig = horiz ? ox : oy;
          for (const cs of curbSegs) {
            const isOrtho = Math.abs(cs.x1 - cs.x0) < 0.05 || Math.abs(cs.y1 - cs.y0) < 0.05;
            expect(isOrtho, `3F ${axis} @8px (${gx},${gy}) curbstone seg must be orthogonal`).toBe(true);
            const cMin = horiz ? Math.min(cs.y0, cs.y1) : Math.min(cs.x0, cs.x1);
            const cMax = horiz ? Math.max(cs.y0, cs.y1) : Math.max(cs.x0, cs.x1);
            const aMin = horiz ? Math.min(cs.x0, cs.x1) : Math.min(cs.y0, cs.y1);
            const aMax = horiz ? Math.max(cs.x0, cs.x1) : Math.max(cs.y0, cs.y1);
            const inA = cMin >= cOrig - 0.05 && cMax <= cOrig + 8 * 0.14 + 0.1;
            const inB = cMin >= cOrig + 8 * 0.86 - 0.1 && cMax <= cOrig + 8 + 0.05;
            expect(inA || inB, `3F ${axis} @8px (${gx},${gy})@(${ox},${oy}) curbstone seg escaped side channel`).toBe(true);
            expect(aMin).toBeGreaterThanOrEqual(aOrig);
            expect(aMax).toBeLessThanOrEqual(aOrig + 8);
          }
        }
        expect(checked8CurbTiles).toBe(16);
      }

      // - @10px: corridor outer-channel patina flecks (BOTH H & V across 16-tile stretches).
      for (const axis of ['horizontal', 'vertical'] as const) {
        const horiz = axis === 'horizontal';
        let checked10PatinaTiles = 0;
        for (let i = 0; i < 16; i += 1) {
          const gx = horiz ? 6 + i : 3;
          const gy = horiz ? 3 : 6 + i;
          const rec = createRecordingCtx();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, ox, oy, 10, axis);
          expectAllTileGeometryInBounds(rec.ops, ox, oy, 10, `3F ${axis} @10px (${gx},${gy})@(${ox},${oy})`);
          const patinaEllipses = extractFilledEllipses(rec.ops).filter(
            (e) => e.style === patinaDarkCorrStyle || e.style === patinaMidCorrStyle,
          );
          expect(rec.counts.fill, `3F ${axis} @10px (${gx},${gy})@(${ox},${oy}) path fills must equal patina ellipses`).toBe(
            patinaEllipses.length,
          );
          if (patinaEllipses.length > 0) {
            checked10PatinaTiles += 1;
            expect(patinaEllipses.some((e) => e.style === patinaDarkCorrStyle)).toBe(true);
            expect(patinaEllipses.some((e) => e.style === patinaMidCorrStyle)).toBe(true);
            const cOrig = horiz ? oy : ox;
            for (const pe of patinaEllipses) {
              expect(pe.cx - pe.rx).toBeGreaterThanOrEqual(ox);
              expect(pe.cx + pe.rx).toBeLessThanOrEqual(ox + 10);
              expect(pe.cy - pe.ry).toBeGreaterThanOrEqual(oy);
              expect(pe.cy + pe.ry).toBeLessThanOrEqual(oy + 10);
              const crossCenter = horiz ? pe.cy : pe.cx;
              const crossR = horiz ? pe.ry : pe.rx;
              const inA = crossCenter - crossR >= cOrig - 0.1 && crossCenter + crossR <= cOrig + 10 * 0.13 + 0.1;
              const inB = crossCenter - crossR >= cOrig + 10 * 0.87 - 0.1 && crossCenter + crossR <= cOrig + 10 + 0.1;
              expect(
                inA || inB,
                `3F ${axis} @10px (${gx},${gy})@(${ox},${oy}) corridor patina fleck cross=${crossCenter}±${crossR} escaped outer channel`,
              ).toBe(true);
            }
          }
        }
        expect(checked10PatinaTiles, `3F ${axis} @10px @(${ox},${oy}) must activate corridor patina`).toBeGreaterThanOrEqual(2);
      }

      // - @12px: room cartouche, hairline crack & patina flecks across the 6x6 room grid.
      const inset12 = 12 * 0.16;
      let checked12Cartouche = 0;
      let checked12Crack = 0;
      let checked12BothCartoucheAndCrack = 0;
      let checked12Patina = 0;
      for (let gy = 0; gy < 6; gy += 1) {
        for (let gx = 0; gx < 6; gx += 1) {
          const rec = createRecordingCtx();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, ox, oy, 12, 'none');
          expectAllTileGeometryInBounds(rec.ops, ox, oy, 12, `3F room @12px (${gx},${gy})@(${ox},${oy})`);
          const segs = extractSegmentsIncludingClose(rec.ops);
          const cartoucheBevels = segs.filter((s) => s.style === cartoucheBevelStyle);
          const crackLips = segs.filter((s) => s.style === crackLipStyle);
          const ink054Segs = segs.filter((s) => s.style === cartoucheInkStyle);
          expect(ink054Segs.length).toBe(cartoucheBevels.length + crackLips.length);

          if (cartoucheBevels.length > 0) {
            checked12Cartouche += 1;
            const cartoucheInkSlice = ink054Segs.slice(0, cartoucheBevels.length);
            for (const cs of [...cartoucheBevels, ...cartoucheInkSlice]) {
              const isOrtho = Math.abs(cs.x1 - cs.x0) < 0.05 || Math.abs(cs.y1 - cs.y0) < 0.05;
              expect(isOrtho, `3F room @12px (${gx},${gy}) cartouche must be axis-aligned`).toBe(true);
              expect(Math.min(cs.x0, cs.x1)).toBeGreaterThanOrEqual(ox + inset12 - 0.1);
              expect(Math.max(cs.x0, cs.x1)).toBeLessThanOrEqual(ox + 12 - inset12 + 0.1);
              expect(Math.min(cs.y0, cs.y1)).toBeGreaterThanOrEqual(oy + inset12 - 0.1);
              expect(Math.max(cs.y0, cs.y1)).toBeLessThanOrEqual(oy + 12 - inset12 + 0.1);
            }
          }

          if (crackLips.length > 0) {
            checked12Crack += 1;
            if (cartoucheBevels.length > 0) {
              checked12BothCartoucheAndCrack += 1;
            }
            const crackInkSlice = ink054Segs.slice(cartoucheBevels.length);
            for (const cl of [...crackLips, ...crackInkSlice]) {
              const inTopOrBotMargin =
                (Math.min(cl.y0, cl.y1) >= oy - 0.05 &&
                  Math.max(cl.y0, cl.y1) <= oy + inset12 + 0.1 &&
                  Math.min(cl.x0, cl.x1) >= ox + 12 * 0.22 - 0.05 &&
                  Math.max(cl.x0, cl.x1) <= ox + 12 * 0.78 + 0.05) ||
                (Math.min(cl.y0, cl.y1) >= oy + 12 - inset12 - 0.1 &&
                  Math.max(cl.y0, cl.y1) <= oy + 12 + 0.05 &&
                  Math.min(cl.x0, cl.x1) >= ox + 12 * 0.22 - 0.05 &&
                  Math.max(cl.x0, cl.x1) <= ox + 12 * 0.78 + 0.05);
              const inLeftOrRightMargin =
                (Math.min(cl.x0, cl.x1) >= ox - 0.05 &&
                  Math.max(cl.x0, cl.x1) <= ox + inset12 + 0.1 &&
                  Math.min(cl.y0, cl.y1) >= oy + 12 * 0.22 - 0.05 &&
                  Math.max(cl.y0, cl.y1) <= oy + 12 * 0.78 + 0.05) ||
                (Math.min(cl.x0, cl.x1) >= ox + 12 - inset12 - 0.1 &&
                  Math.max(cl.x0, cl.x1) <= ox + 12 + 0.05 &&
                  Math.min(cl.y0, cl.y1) >= oy + 12 * 0.22 - 0.05 &&
                  Math.max(cl.y0, cl.y1) <= oy + 12 * 0.78 + 0.05);
              expect(
                inTopOrBotMargin || inLeftOrRightMargin,
                `3F room @12px (${gx},${gy})@(${ox},${oy}) crack escaped outer margin`,
              ).toBe(true);
            }
          }

          const patinaEllipses = extractFilledEllipses(rec.ops).filter(
            (e) => e.style === patinaDarkRoomStyle || e.style === patinaMidRoomStyle,
          );
          expect(rec.counts.fill, `3F room @12px (${gx},${gy})@(${ox},${oy}) path fills must equal patina ellipses`).toBe(
            patinaEllipses.length,
          );
          if (patinaEllipses.length > 0) {
            checked12Patina += 1;
            expect(patinaEllipses.some((e) => e.style === patinaDarkRoomStyle)).toBe(true);
            expect(patinaEllipses.some((e) => e.style === patinaMidRoomStyle)).toBe(true);
            for (const pe of patinaEllipses) {
              expect(pe.cx - pe.rx).toBeGreaterThanOrEqual(ox);
              expect(pe.cx + pe.rx).toBeLessThanOrEqual(ox + 12);
              expect(pe.cy - pe.ry).toBeGreaterThanOrEqual(oy);
              expect(pe.cy + pe.ry).toBeLessThanOrEqual(oy + 12);
              const distToInnerEdge = Math.min(
                Math.abs(pe.cx - (ox + inset12)),
                Math.abs(pe.cx - (ox + 12 - inset12)),
                Math.abs(pe.cy - (oy + inset12)),
                Math.abs(pe.cy - (oy + 12 - inset12)),
              );
              expect(distToInnerEdge, `3F room @12px (${gx},${gy})@(${ox},${oy}) patina must hug concentric groove`).toBeLessThanOrEqual(
                12 * 0.04,
              );
            }
          }
        }
      }
      expect(checked12Cartouche, `3F room @12px @(${ox},${oy}) must activate cartouche`).toBeGreaterThanOrEqual(6);
      expect(checked12Crack, `3F room @12px @(${ox},${oy}) must activate hairline crack`).toBeGreaterThanOrEqual(2);
      expect(checked12BothCartoucheAndCrack, `3F room @12px @(${ox},${oy}) must exercise simultaneous cartouche + crack`).toBeGreaterThanOrEqual(1);
      expect(checked12Patina, `3F room @12px @(${ox},${oy}) must activate room patina`).toBeGreaterThanOrEqual(3);

      // - @16px: room center glyphs (ink + bevel) & collared bronze boss studs (border + bevel order + bounds)
      //   stay strictly inside [ox+0.34*16..ox+0.66*16] & [oy+0.34*16..oy+0.66*16] including half-stroke width.
      let checked16Glyph = 0;
      let checked16Pin = 0;
      for (let gy = 0; gy < 6; gy += 1) {
        for (let gx = 0; gx < 6; gx += 1) {
          const rec = createRecordingCtx();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, ox, oy, 16, 'none');
          expectAllTileGeometryInBounds(rec.ops, ox, oy, 16, `3F room @16px (${gx},${gy})@(${ox},${oy})`);
          const segs = extractSegmentsIncludingClose(rec.ops);
          const rects = extractRects(rec.ops);
          const glyphSegs = segs.filter((s) => s.style === glyphInkStyle);
          const glyphBevelSegs = segs.filter((s) => s.style === glyphBevelStyle);
          const collarRect = rects.find((r) => r.style === collarStyle);
          const pinRect = rects.find((r) => r.style === pinStyle);
          const collarSegs = segs.filter((s) => s.style === collarStyle);

          if (glyphSegs.length > 0) {
            checked16Glyph += 1;
            expect(pinRect).toBeUndefined();
            expect(collarRect).toBeUndefined();
            expect(collarSegs.length).toBe(0);
            expect(glyphBevelSegs.length, `3F room @16px (${gx},${gy}) glyph bevel count must match glyph ink`).toBe(glyphSegs.length);
            for (const gs of [...glyphSegs, ...glyphBevelSegs]) {
              const isOrtho = Math.abs(gs.x1 - gs.x0) < 0.05 || Math.abs(gs.y1 - gs.y0) < 0.05;
              const halfW = gs.lineWidth * 0.5;
              expect(isOrtho, `3F room @16px (${gx},${gy}) glyph ink/bevel must be orthogonal`).toBe(true);
              expect(Math.min(gs.x0, gs.x1) - halfW).toBeGreaterThanOrEqual(ox + 16 * 0.34 - 0.05);
              expect(Math.max(gs.x0, gs.x1) + halfW).toBeLessThanOrEqual(ox + 16 * 0.66 + 0.05);
              expect(Math.min(gs.y0, gs.y1) - halfW).toBeGreaterThanOrEqual(oy + 16 * 0.34 - 0.05);
              expect(Math.max(gs.y0, gs.y1) + halfW).toBeLessThanOrEqual(oy + 16 * 0.66 + 0.05);
            }
          } else if (collarRect !== undefined) {
            checked16Pin += 1;
            expect(pinRect).toBeDefined();
            expect(collarSegs.length).toBe(4);
            expect(glyphBevelSegs.length).toBe(2);
            expect(rec.ops.filter((o) => o.op === 'fillRect' && o.style === collarStyle).length).toBe(1);
            expect(rec.ops.filter((o) => o.op === 'stroke' && o.style === collarStyle).length).toBe(1);
            expect(rec.ops.filter((o) => o.op === 'stroke' && o.style === glyphBevelStyle).length).toBe(1);
            expect(rec.ops.filter((o) => o.op === 'fillRect' && o.style === pinStyle).length).toBe(1);
            const collarFillIdx = rec.ops.findIndex((o) => o.op === 'fillRect' && o.style === collarStyle);
            const collarStrokeIdx = rec.ops.findIndex((o) => o.op === 'stroke' && o.style === collarStyle);
            const collarBevelStrokeIdx = rec.ops.findIndex((o) => o.op === 'stroke' && o.style === glyphBevelStyle);
            const pinFillIdx = rec.ops.findIndex((o) => o.op === 'fillRect' && o.style === pinStyle);
            expect(collarFillIdx).toBeGreaterThan(-1);
            expect(collarStrokeIdx, `3F room @16px (${gx},${gy})@(${ox},${oy}) collar border must follow collar fill`).toBeGreaterThan(
              collarFillIdx,
            );
            expect(
              collarBevelStrokeIdx,
              `3F room @16px (${gx},${gy})@(${ox},${oy}) collar catchlight bevel must follow collar border`,
            ).toBeGreaterThan(collarStrokeIdx);
            expect(pinFillIdx, `3F room @16px (${gx},${gy})@(${ox},${oy}) inner boss pin must follow collar bevel`).toBeGreaterThan(
              collarBevelStrokeIdx,
            );

            for (const cs of [...collarSegs, ...glyphBevelSegs]) {
              const isOrtho = Math.abs(cs.x1 - cs.x0) < 0.05 || Math.abs(cs.y1 - cs.y0) < 0.05;
              const halfW = cs.lineWidth * 0.5;
              expect(isOrtho, `3F room @16px (${gx},${gy}) collar border/bevel must be orthogonal`).toBe(true);
              expect(Math.min(cs.x0, cs.x1) - halfW).toBeGreaterThanOrEqual(ox + 16 * 0.34 - 0.05);
              expect(Math.max(cs.x0, cs.x1) + halfW).toBeLessThanOrEqual(ox + 16 * 0.66 + 0.05);
              expect(Math.min(cs.y0, cs.y1) - halfW).toBeGreaterThanOrEqual(oy + 16 * 0.34 - 0.05);
              expect(Math.max(cs.y0, cs.y1) + halfW).toBeLessThanOrEqual(oy + 16 * 0.66 + 0.05);
            }
            const hasBottomBevel = glyphBevelSegs.some(
              (s) =>
                Math.abs(s.y0 - s.y1) < 0.05 &&
                Math.abs(s.y0 - (collarRect.y + collarRect.h)) <= 0.15 &&
                Math.abs(Math.min(s.x0, s.x1) - collarRect.x) <= 0.15 &&
                Math.abs(Math.max(s.x0, s.x1) - (collarRect.x + collarRect.w)) <= 0.15,
            );
            const hasRightBevel = glyphBevelSegs.some(
              (s) =>
                Math.abs(s.x0 - s.x1) < 0.05 &&
                Math.abs(s.x0 - (collarRect.x + collarRect.w)) <= 0.15 &&
                Math.abs(Math.min(s.y0, s.y1) - collarRect.y) <= 0.15 &&
                Math.abs(Math.max(s.y0, s.y1) - (collarRect.y + collarRect.h)) <= 0.15,
            );
            expect(hasBottomBevel && hasRightBevel, `3F room @16px (${gx},${gy}) collar bevel must span full bottom & right lip`).toBe(true);

            expect(collarRect.w).toBeGreaterThan(pinRect!.w);
            expect(collarRect.h).toBeGreaterThan(pinRect!.h);
            expect(collarRect.x).toBeGreaterThanOrEqual(ox + 16 * 0.34 - 0.05);
            expect(collarRect.x + collarRect.w).toBeLessThanOrEqual(ox + 16 * 0.66 + 0.05);
            expect(collarRect.y).toBeGreaterThanOrEqual(oy + 16 * 0.34 - 0.05);
            expect(collarRect.y + collarRect.h).toBeLessThanOrEqual(oy + 16 * 0.66 + 0.05);
          } else {
            expect(pinRect).toBeUndefined();
            expect(collarSegs.length).toBe(0);
            expect(glyphBevelSegs.length).toBe(0);
          }
        }
      }
      expect(checked16Glyph, `3F room @16px @(${ox},${oy}) must activate center glyphs`).toBeGreaterThanOrEqual(3);
      expect(checked16Pin, `3F room @16px @(${ox},${oy}) must activate collared boss pins`).toBeGreaterThanOrEqual(4);
    }

    // Verify zero WITH_ALPHA_CACHE float churn across 600 distinct 3F room + H/V corridor tiles:
    // every withAlpha() call in drawSealCourtFloor & drawSealCourtCorridor must use constant literal alphas
    // (a completely different coordinate window adds 0 new rgba strings).
    const firstWindowRgba = new Set<string>();
    for (let gy = 0; gy < 10; gy += 1) {
      for (let gx = 0; gx < 10; gx += 1) {
        for (const axis of axes) {
          const rec = createRecordingCtx();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, 48, axis);
          for (const token of extractUniqueRgba(rec.styles)) {
            firstWindowRgba.add(token);
          }
        }
      }
    }
    const combinedWindowRgba = new Set<string>(firstWindowRgba);
    for (let gy = 100; gy < 110; gy += 1) {
      for (let gx = 100; gx < 110; gx += 1) {
        for (const axis of axes) {
          const rec = createRecordingCtx();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, 48, axis);
          for (const token of extractUniqueRgba(rec.styles)) {
            combinedWindowRgba.add(token);
          }
        }
      }
    }
    expect(firstWindowRgba.size, `3F room+corridor finite constant rgba set (got ${firstWindowRgba.size})`).toBeLessThanOrEqual(27);
    expect(combinedWindowRgba.size, 'second 300-tile 3F coordinate window must add 0 new WITH_ALPHA_CACHE keys').toBe(firstWindowRgba.size);

    // Full 3F viewport steady-state check: 0 static redraws & 0 WITH_ALPHA_CACHE churn across frames.
    disposeTileCaches();
    if (activeDom !== null) {
      activeDom.restore();
    }
    activeDom = installSpyDom();

    const width = 13;
    const height = 9;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const inRoomL = x >= 1 && x <= 4 && y >= 1 && y <= 7;
        const inCorrH = y === 4 && x >= 5 && x <= 8;
        const inRoomR = x >= 9 && x <= 11 && y >= 1 && y <= 7;
        cells.push({
          x,
          y,
          walkable: inRoomL || inCorrH || inRoomR,
          fog: 'visible',
          marker: x === 2 && y === 4 ? 'relic' : x === 10 && y === 4 ? 'vault' : 'none',
          hasLantern: x === 6 && y === 3,
        });
      }
    }
    const view3F: DungeonRenderView = {
      floor: 3,
      width,
      height,
      playerX: Number.NaN,
      playerY: Number.NaN,
      cells,
      patrolLanterns: [{ x: 3, y: 3, lightRadius: 3 }],
    };

    const main = createRecordingCtx();
    drawDungeonViewport(main.ctx, view3F, VIEWPORT.width, VIEWPORT.height, 0, { skipPlayerToken: true });
    const sc = activeDom.findStaticDungeonCanvas()!;
    expect(sc).toBeDefined();
    expect(sc.ctxHandle.getSaveDepth()).toBe(0);
    expect(sc.ctxHandle.counts.stroke).toBeGreaterThan(150);

    let refRgba: string[] | null = null;
    for (const t of [0.13, 0.51, 1.37, 2.89] as const) {
      sc.ctxHandle.reset();
      main.reset();
      drawDungeonViewport(
        main.ctx,
        { ...view3F, cells: view3F.cells.map((c) => ({ ...c })) },
        VIEWPORT.width,
        VIEWPORT.height,
        t,
        { skipPlayerToken: true },
      );
      expect(main.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.counts.stroke, `3F steady frame t=${t}: 0 static strokes`).toBe(0);
      expect(sc.ctxHandle.counts.fill, `3F steady frame t=${t}: 0 static fills`).toBe(0);
      expect(sc.ctxHandle.counts.fillRect, `3F steady frame t=${t}: 0 static fillRects`).toBe(0);
      expect(sc.ctxHandle.counts.clearRect, `3F steady frame t=${t}: 0 static clearRects`).toBe(0);

      const rgbaSet = extractUniqueRgba(main.styles);
      if (refRgba === null) refRgba = rgbaSet;
      else expect(rgbaSet, `3F steady frame t=${t}: 0 WITH_ALPHA_CACHE churn`).toEqual(refRgba);
    }
  });
});

// =============================================================================
// 11. 5F 幽鸣钟廊 (bell_gallery) Room Floor Acoustic Craft & Visual Variety
// =============================================================================

describe('5F 幽鸣钟廊 (bell_gallery): 3-tier vertex continuity, acoustic stone craft, bounds, contrast & edge-case resilience', () => {
  interface ParsedSegment {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
    readonly style: string;
    readonly lineWidth: number;
  }

  interface ParsedRect {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly style: string;
  }

  interface ParsedEllipse {
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly style: string;
  }

  interface ParsedArc {
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly start: number;
    readonly end: number;
    readonly style: string;
    readonly lineWidth: number;
    readonly prevMoveTo: readonly [number, number] | null;
  }

  interface ParsedFilledPoly {
    readonly points: readonly (readonly [number, number])[];
    readonly style: string;
    readonly opIndex: number;
  }

  function extractSegmentsIncludingClose(ops: readonly RecordedOp[]): ParsedSegment[] {
    const segs: ParsedSegment[] = [];
    let pending: Array<readonly [number, number, number, number]> = [];
    let cur: readonly [number, number] | null = null;
    let subpathStart: readonly [number, number] | null = null;
    for (const op of ops) {
      if (op.op === 'beginPath') {
        pending = [];
        cur = null;
        subpathStart = null;
      } else if (op.op === 'moveTo') {
        const m = /^moveTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        cur = m !== null ? [Number(m[1]), Number(m[2])] : null;
        subpathStart = cur;
      } else if (op.op === 'lineTo' && cur !== null) {
        const m = /^lineTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          const next: readonly [number, number] = [Number(m[1]), Number(m[2])];
          pending.push([cur[0], cur[1], next[0], next[1]]);
          cur = next;
        }
      } else if (op.op === 'closePath' && cur !== null && subpathStart !== null) {
        if (Math.abs(cur[0] - subpathStart[0]) > 1e-6 || Math.abs(cur[1] - subpathStart[1]) > 1e-6) {
          pending.push([cur[0], cur[1], subpathStart[0], subpathStart[1]]);
          cur = subpathStart;
        }
      } else if (op.op === 'rect') {
        const m = /^rect\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          const rx = Number(m[1]);
          const ry = Number(m[2]);
          const rw = Number(m[3]);
          const rh = Number(m[4]);
          pending.push([rx, ry, rx + rw, ry]);
          pending.push([rx + rw, ry, rx + rw, ry + rh]);
          pending.push([rx + rw, ry + rh, rx, ry + rh]);
          pending.push([rx, ry + rh, rx, ry]);
          cur = [rx, ry];
          subpathStart = cur;
        }
      } else if (op.op === 'stroke' && op.style !== undefined) {
        const lw = op.lineWidth ?? 1;
        for (const [x0, y0, x1, y1] of pending) {
          segs.push({ x0, y0, x1, y1, style: op.style, lineWidth: lw });
        }
      }
    }
    return segs;
  }

  function extractRects(ops: readonly RecordedOp[]): ParsedRect[] {
    const rects: ParsedRect[] = [];
    for (const op of ops) {
      if (op.op === 'fillRect' && op.style !== undefined) {
        const m = /^fillRect\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          rects.push({ x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]), style: op.style });
        }
      }
    }
    return rects;
  }

  function extractFilledEllipses(ops: readonly RecordedOp[]): ParsedEllipse[] {
    const ellipses: ParsedEllipse[] = [];
    const transformStack: Array<readonly [number, number]> = [];
    let sx = 1;
    let sy = 1;
    let arcCenter: readonly [number, number] | null = null;
    let arcR: number | null = null;
    for (const op of ops) {
      if (op.op === 'save') {
        transformStack.push([sx, sy]);
      } else if (op.op === 'restore') {
        const prev = transformStack.pop();
        sx = prev !== undefined ? prev[0] : 1;
        sy = prev !== undefined ? prev[1] : 1;
      } else if (op.op === 'scale') {
        const m = /^scale\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          sx *= Number(m[1]);
          sy *= Number(m[2]);
        }
      } else if (op.op === 'beginPath') {
        arcCenter = null;
        arcR = null;
      } else if (op.op === 'arc') {
        const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),/.exec(op.geometry);
        if (m !== null) {
          arcCenter = [Number(m[1]), Number(m[2])];
          arcR = Number(m[3]);
        }
      } else if (op.op === 'fill' && op.style !== undefined && arcCenter !== null && arcR !== null) {
        ellipses.push({
          cx: arcCenter[0],
          cy: arcCenter[1],
          rx: Math.abs(arcR * sx),
          ry: Math.abs(arcR * sy),
          style: op.style,
        });
      }
    }
    return ellipses;
  }

  function extractFilledPolygons(ops: readonly RecordedOp[]): ParsedFilledPoly[] {
    const polys: ParsedFilledPoly[] = [];
    let pts: Array<readonly [number, number]> = [];
    let hasArc = false;
    for (let i = 0; i < ops.length; i += 1) {
      const op = ops[i]!;
      if (op.op === 'beginPath') {
        pts = [];
        hasArc = false;
      } else if (op.op === 'arc') {
        hasArc = true;
      } else if (op.op === 'moveTo' || op.op === 'lineTo') {
        const m = /^(?:moveTo|lineTo)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          pts.push([Number(m[1]), Number(m[2])]);
        }
      } else if (op.op === 'fill' && op.style !== undefined && !hasArc && pts.length >= 3) {
        polys.push({ points: [...pts], style: op.style, opIndex: i });
      }
    }
    return polys;
  }

  function extractStrokedArcs(ops: readonly RecordedOp[]): ParsedArc[] {
    const arcs: ParsedArc[] = [];
    let pending: Array<{
      cx: number;
      cy: number;
      r: number;
      start: number;
      end: number;
      prevMoveTo: readonly [number, number] | null;
    }> = [];
    let lastMoveTo: readonly [number, number] | null = null;
    for (const op of ops) {
      if (op.op === 'beginPath') {
        pending = [];
        lastMoveTo = null;
      } else if (op.op === 'moveTo') {
        const m = /^moveTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        lastMoveTo = m !== null ? [Number(m[1]), Number(m[2])] : null;
      } else if (op.op === 'arc') {
        const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(
          op.geometry,
        );
        if (m !== null) {
          pending.push({
            cx: Number(m[1]),
            cy: Number(m[2]),
            r: Number(m[3]),
            start: Number(m[4]),
            end: Number(m[5]),
            prevMoveTo: lastMoveTo,
          });
          lastMoveTo = null;
        }
      } else if (op.op === 'stroke' && op.style !== undefined) {
        const lw = op.lineWidth ?? 1;
        for (const a of pending) {
          arcs.push({ ...a, style: op.style, lineWidth: lw });
        }
      }
    }
    return arcs;
  }

  function extractUniqueRgba(styles: readonly string[]): string[] {
    const set = new Set<string>();
    const re = /rgba\([^)]+\)/g;
    for (const s of styles) {
      const m = s.match(re);
      if (m !== null) {
        for (const token of m) set.add(token);
      }
    }
    return Array.from(set).sort();
  }

  function polygonArea(points: readonly (readonly [number, number])[]): number {
    let sum = 0;
    for (let i = 0; i < points.length; i += 1) {
      const a = points[i]!;
      const b = points[(i + 1) % points.length]!;
      sum += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(sum) * 0.5;
  }

  /**
   * 5F-aware strict tile-bounds verifier matching Section 10's `expectAllTileGeometryInBounds`:
   * verifies zero NaN/Infinity across all ops, full-box containment of rects/ellipses/segments/curves,
   * and parametric arc-curve containment of quarter-arcs strictly inside `[ox..ox+sz, oy..oy+sz]`.
   */
  function expectAllTileGeometryInBounds(
    ops: readonly RecordedOp[],
    ox: number,
    oy: number,
    sz: number,
    label: string,
  ): void {
    const eps = 0.08;
    const transformStack: Array<readonly [number, number]> = [];
    let sx = 1;
    let sy = 1;
    let parsedFillRects = 0;

    for (const op of ops) {
      expect(
        /NaN|Infinity/i.test(op.geometry),
        `${label} op ${op.op} emitted non-finite geometry: ${op.geometry}`,
      ).toBe(false);

      if (op.op === 'save') {
        transformStack.push([sx, sy]);
      } else if (op.op === 'restore') {
        const prev = transformStack.pop();
        sx = prev !== undefined ? prev[0] : 1;
        sy = prev !== undefined ? prev[1] : 1;
      } else if (op.op === 'translate') {
        expect(
          /^translate\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.test(op.geometry),
          `${label} unparseable translate: ${op.geometry}`,
        ).toBe(true);
      } else if (op.op === 'scale') {
        const m = /^scale\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable scale: ${op.geometry}`).not.toBeNull();
        sx *= Number(m![1]);
        sy *= Number(m![2]);
      } else if (op.op === 'moveTo') {
        const m = /^moveTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable moveTo: ${op.geometry}`).not.toBeNull();
        const mx = Number(m![1]);
        const my = Number(m![2]);
        expect(mx, `${label} moveTo x >= ox`).toBeGreaterThanOrEqual(ox - eps);
        expect(mx, `${label} moveTo x <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
        expect(my, `${label} moveTo y >= oy`).toBeGreaterThanOrEqual(oy - eps);
        expect(my, `${label} moveTo y <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
      } else if (op.op === 'lineTo') {
        const m = /^lineTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable lineTo: ${op.geometry}`).not.toBeNull();
        const lx = Number(m![1]);
        const ly = Number(m![2]);
        expect(lx, `${label} lineTo x >= ox`).toBeGreaterThanOrEqual(ox - eps);
        expect(lx, `${label} lineTo x <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
        expect(ly, `${label} lineTo y >= oy`).toBeGreaterThanOrEqual(oy - eps);
        expect(ly, `${label} lineTo y <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
      } else if (op.op === 'qCurve') {
        const m = /^qCurve\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable qCurve: ${op.geometry}`).not.toBeNull();
        for (const [cx, cy] of [
          [Number(m![1]), Number(m![2])],
          [Number(m![3]), Number(m![4])],
        ] as const) {
          expect(cx, `${label} qCurve x >= ox`).toBeGreaterThanOrEqual(ox - eps);
          expect(cx, `${label} qCurve x <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
          expect(cy, `${label} qCurve y >= oy`).toBeGreaterThanOrEqual(oy - eps);
          expect(cy, `${label} qCurve y <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
        }
      } else if (op.op === 'bezier') {
        expect.fail(`${label} emitted unexpected bezierCurveTo op whose bounds cannot be verified`);
      } else if (op.op === 'rotate') {
        expect.fail(`${label} emitted unexpected rotate op whose bounds cannot be verified`);
      } else if (op.op === 'rect' || op.op === 'fillRect' || op.op === 'strokeRect') {
        const m = new RegExp(`^${op.op}\\((-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?)\\)$`).exec(
          op.geometry,
        );
        expect(m, `${label} unparseable ${op.op}: ${op.geometry}`).not.toBeNull();
        const rx = Number(m![1]);
        const ry = Number(m![2]);
        const rw = Number(m![3]);
        const rh = Number(m![4]);
        expect(rw, `${label} ${op.op} w >= 0`).toBeGreaterThanOrEqual(0);
        expect(rh, `${label} ${op.op} h >= 0`).toBeGreaterThanOrEqual(0);
        expect(rx, `${label} ${op.op} x >= ox`).toBeGreaterThanOrEqual(ox - eps);
        expect(rx + rw, `${label} ${op.op} x+w <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
        expect(ry, `${label} ${op.op} y >= oy`).toBeGreaterThanOrEqual(oy - eps);
        expect(ry + rh, `${label} ${op.op} y+h <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
        if (op.op === 'fillRect') parsedFillRects += 1;
      } else if (op.op === 'arc') {
        const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(
          op.geometry,
        );
        expect(m, `${label} unparseable arc: ${op.geometry}`).not.toBeNull();
        const acx = Number(m![1]);
        const acy = Number(m![2]);
        const ar = Number(m![3]);
        const aStart = Number(m![4]);
        const aEnd = Number(m![5]);
        const arx = Math.abs(ar * sx);
        const ary = Math.abs(ar * sy);
        expect(ar, `${label} arc r >= 0`).toBeGreaterThanOrEqual(0);
        expect(aEnd, `${label} arc end > start`).toBeGreaterThan(aStart);
        if (Math.abs(aEnd - aStart) >= Math.PI * 1.98) {
          expect(acx - arx, `${label} full arc xMin >= ox`).toBeGreaterThanOrEqual(ox - eps);
          expect(acx + arx, `${label} full arc xMax <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
          expect(acy - ary, `${label} full arc yMin >= oy`).toBeGreaterThanOrEqual(oy - eps);
          expect(acy + ary, `${label} full arc yMax <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
        } else {
          for (let step = 0; step <= 16; step += 1) {
            const theta = aStart + ((aEnd - aStart) * step) / 16;
            const px = acx + arx * Math.cos(theta);
            const py = acy + ary * Math.sin(theta);
            expect(px, `${label} quarter-arc pt x >= ox`).toBeGreaterThanOrEqual(ox - eps);
            expect(px, `${label} quarter-arc pt x <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
            expect(py, `${label} quarter-arc pt y >= oy`).toBeGreaterThanOrEqual(oy - eps);
            expect(py, `${label} quarter-arc pt y <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
          }
        }
      }
    }

    for (const s of extractSegmentsIncludingClose(ops)) {
      expect(Math.min(s.x0, s.x1), `${label} seg xMin >= ox`).toBeGreaterThanOrEqual(ox - eps);
      expect(Math.max(s.x0, s.x1), `${label} seg xMax <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
      expect(Math.min(s.y0, s.y1), `${label} seg yMin >= oy`).toBeGreaterThanOrEqual(oy - eps);
      expect(Math.max(s.y0, s.y1), `${label} seg yMax <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
      const dx = s.x1 - s.x0;
      const dy = s.y1 - s.y0;
      const len = Math.hypot(dx, dy);
      if (len > 1e-6) {
        const nx = (-dy / len) * s.lineWidth * 0.5;
        const ny = (dx / len) * s.lineWidth * 0.5;
        for (const [px, py] of [
          [s.x0 + nx, s.y0 + ny],
          [s.x0 - nx, s.y0 - ny],
          [s.x1 + nx, s.y1 + ny],
          [s.x1 - nx, s.y1 - ny],
        ] as const) {
          expect(px, `${label} painted seg x >= ox`).toBeGreaterThanOrEqual(ox - eps);
          expect(px, `${label} painted seg x <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
          expect(py, `${label} painted seg y >= oy`).toBeGreaterThanOrEqual(oy - eps);
          expect(py, `${label} painted seg y <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
        }
      }
    }
    for (const a of extractStrokedArcs(ops)) {
      const rOut = a.r + a.lineWidth * 0.5;
      const rIn = a.r - a.lineWidth * 0.5;
      expect(rIn, `${label} painted arc inner edge r - lw/2 >= 0`).toBeGreaterThanOrEqual(-eps);
      for (let step = 0; step <= 16; step += 1) {
        const theta = a.start + ((a.end - a.start) * step) / 16;
        const cos = Math.cos(theta);
        const sin = Math.sin(theta);
        for (const rad of [rIn, rOut] as const) {
          const px = a.cx + rad * cos;
          const py = a.cy + rad * sin;
          expect(px, `${label} painted arc x >= ox`).toBeGreaterThanOrEqual(ox - eps);
          expect(px, `${label} painted arc x <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
          expect(py, `${label} painted arc y >= oy`).toBeGreaterThanOrEqual(oy - eps);
          expect(py, `${label} painted arc y <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
        }
      }
    }
    const parsedRects = extractRects(ops);
    expect(parsedRects.length, `${label} every fillRect op must be parsed`).toBe(parsedFillRects);
    for (const e of extractFilledEllipses(ops)) {
      expect(e.cx - e.rx, `${label} ellipse xMin >= ox`).toBeGreaterThanOrEqual(ox - eps);
      expect(e.cx + e.rx, `${label} ellipse xMax <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
      expect(e.cy - e.ry, `${label} ellipse yMin >= oy`).toBeGreaterThanOrEqual(oy - eps);
      expect(e.cy + e.ry, `${label} ellipse yMax <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
    }
  }

  it('breaks monotonous 5F checkerboard via 3-tier seamless 4-quadrant vertices, per-tile acoustic stone craft, <=10% warm focal budget, L<=0.022 & WCAG AA + CVD >=4.5:1 across a 6x6 room grid', () => {
    const p5 = FLOOR_THEMES[5].palette;
    const size = 48;

    const majorOuterStyle = withAlpha(p5.crackInk, 0.62);
    const majorRimTickStyle = withAlpha(p5.wallTrimSubtle, 0.24);
    const minorOuterStyle = withAlpha(p5.crackInk, 0.54);
    const minorInnerStyle = withAlpha(p5.accentMid, 0.2);
    const crackLipStyle = withAlpha(p5.wallTrimSubtle, 0.2);
    const crackInkStyle = withAlpha(p5.crackInk, 0.54);
    const patinaDarkStyle = withAlpha(p5.crackInk, 0.28);
    const patinaSheenStyle = withAlpha(p5.wallTrimSubtle, 0.12);
    const studCollarStyle = withAlpha(p5.crackInk, 0.5);
    const studBevelStyle = withAlpha(p5.wallTrimSubtle, 0.28);
    const studCoreStyle = withAlpha(p5.accentMid, 0.3);
    const validMajorInnerStyles = new Set<string>([
      withAlpha(p5.wallTrimSubtle, 0.36),
      withAlpha(p5.accentBright, 0.2),
      withAlpha(PALETTE.clanEmber, 0.2),
    ]);

    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const forbiddenAmberPrefix = `rgba(${amberRgb.r}, ${amberRgb.g}, ${amberRgb.b},`;
    const echoRgb = hexToRgb(p5.accentBright);
    const echoPrefix = `rgba(${echoRgb.r}, ${echoRgb.g}, ${echoRgb.b},`;
    const allowedEchoHairline = withAlpha(p5.accentBright, 0.2);

    const washRgb = hexToRgb(p5.floorWash);
    const floorWashRgbaRe = new RegExp(`^rgba\\(${washRgb.r},\\s*${washRgb.g},\\s*${washRgb.b},\\s*([0-9]+(?:\\.[0-9]+)?)\\)$`);
    const parseFloorWashAlpha = (style: string): number | null => {
      if (style === p5.floorWash) return 1;
      const m = floorWashRgbaRe.exec(style);
      return m !== null ? Number(m[1]) : null;
    };

    // 1. Statistical distribution, edge-input resilience & determinism of resolveBellVertexTier across 40x40 even vertices + negative/degenerate coords.
    expect(resolveBellVertexTier(-97, -143)).toBe(resolveBellVertexTier(-97, -143));
    expect(resolveBellVertexTier(-0, 0)).toBe(resolveBellVertexTier(0, 0));
    for (const edgeCoord of [
      Number.MAX_SAFE_INTEGER,
      Number.MIN_SAFE_INTEGER,
      1.5,
      -2.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ] as const) {
      const tEdge = resolveBellVertexTier(edgeCoord, edgeCoord);
      expect(tEdge === 'major' || tEdge === 'minor' || tEdge === 'quiet').toBe(true);
      expect(resolveBellVertexTier(edgeCoord, edgeCoord)).toBe(tEdge);
    }
    let statMajor = 0;
    let statMinor = 0;
    let statQuiet = 0;
    for (let vy = -20; vy < 20; vy += 1) {
      for (let vx = -20; vx < 20; vx += 1) {
        if (((vx + vy) & 1) !== 0) continue;
        const t = resolveBellVertexTier(vx, vy);
        if (t === 'major') statMajor += 1;
        else if (t === 'minor') statMinor += 1;
        else statQuiet += 1;
      }
    }
    const statTotal = statMajor + statMinor + statQuiet;
    expect(statTotal).toBe(800);
    expect(statMajor / statTotal, 'resolveBellVertexTier major rate ~45%').toBeGreaterThanOrEqual(0.39);
    expect(statMajor / statTotal, 'resolveBellVertexTier major rate ~45%').toBeLessThanOrEqual(0.51);
    expect(statMinor / statTotal, 'resolveBellVertexTier minor rate ~35%').toBeGreaterThanOrEqual(0.29);
    expect(statMinor / statTotal, 'resolveBellVertexTier minor rate ~35%').toBeLessThanOrEqual(0.41);
    expect(statQuiet / statTotal, 'resolveBellVertexTier quiet rate ~20%').toBeGreaterThanOrEqual(0.14);
    expect(statQuiet / statTotal, 'resolveBellVertexTier quiet rate ~20%').toBeLessThanOrEqual(0.26);

    // 2. Seamless 4-quadrant continuity on EVERY shared interior even vertex (vx, vy) of the 6x6 room grid
    //    at BOTH 48px and 16px, including exact 12-pitch radial bell-tuning ticks on 'major' medallions.
    const expectedQuadrants = [
      `${(0).toFixed(2)}..${(Math.PI * 0.5).toFixed(2)}`,
      `${(Math.PI * 0.5).toFixed(2)}..${Math.PI.toFixed(2)}`,
      `${Math.PI.toFixed(2)}..${(Math.PI * 1.5).toFixed(2)}`,
      `${(Math.PI * 1.5).toFixed(2)}..${(Math.PI * 2).toFixed(2)}`,
    ].sort();

    for (const checkSz of [48, 16] as const) {
      for (const [windowLabel, vMin, vMax] of [
        ['positive 6x6', 1, 5],
        ['negative/zero 6x6', -4, 0],
      ] as const) {
        let interiorMajor = 0;
        let interiorMinor = 0;
        let interiorQuiet = 0;

        for (let vy = vMin; vy <= vMax; vy += 1) {
          for (let vx = vMin; vx <= vMax; vx += 1) {
            if (((vx + vy) & 1) !== 0) continue;
            const tier = resolveBellVertexTier(vx, vy);
            const rec = createRecordingCtx();
            const incident: readonly (readonly [number, number])[] = [
              [vx - 1, vy - 1],
              [vx, vy - 1],
              [vx - 1, vy],
              [vx, vy],
            ];
            for (const [gx, gy] of incident) {
              drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[5], gx, gy, gx * checkSz, gy * checkSz, checkSz, 'none');
            }
            expect(rec.getSaveDepth()).toBe(0);

            const vCx = vx * checkSz;
            const vCy = vy * checkSz;
            const vertexArcs = extractStrokedArcs(rec.ops).filter(
              (a) => Math.abs(a.cx - vCx) <= 0.15 && Math.abs(a.cy - vCy) <= 0.15,
            );
            // Every rendered arc must be preceded by a matching moveTo at its exact start point (zero stray chord lines).
            for (const a of vertexArcs) {
              expect(a.prevMoveTo, `5F ${windowLabel} (${vx},${vy}) @${checkSz}px arc must have matching moveTo`).not.toBeNull();
              const sx = a.cx + a.r * Math.cos(a.start);
              const sy = a.cy + a.r * Math.sin(a.start);
              expect(Math.abs(a.prevMoveTo![0] - sx)).toBeLessThanOrEqual(0.15);
              expect(Math.abs(a.prevMoveTo![1] - sy)).toBeLessThanOrEqual(0.15);
            }

            if (tier === 'quiet') {
              interiorQuiet += 1;
              expect(vertexArcs.length, `5F ${windowLabel} quiet interior vertex (${vx},${vy}) @${checkSz}px must emit 0 arcs`).toBe(0);
            } else if (tier === 'major') {
              interiorMajor += 1;
              const outerA = vertexArcs.filter((a) => Math.abs(a.r - checkSz * 0.52) <= 0.15);
              const rimA = vertexArcs.filter((a) => Math.abs(a.r - checkSz * 0.48) <= 0.15);
              const innerA = vertexArcs.filter((a) => Math.abs(a.r - checkSz * 0.3) <= 0.15);
              expect(vertexArcs.length, `5F ${windowLabel} major vertex (${vx},${vy}) @${checkSz}px must emit 12 quadrant arcs`).toBe(12);
              expect(outerA.map((a) => `${a.start.toFixed(2)}..${a.end.toFixed(2)}`).sort()).toEqual(expectedQuadrants);
              expect(rimA.map((a) => `${a.start.toFixed(2)}..${a.end.toFixed(2)}`).sort()).toEqual(expectedQuadrants);
              expect(innerA.map((a) => `${a.start.toFixed(2)}..${a.end.toFixed(2)}`).sort()).toEqual(expectedQuadrants);
              expect(outerA.every((a) => a.style === majorOuterStyle)).toBe(true);
              expect(rimA.every((a) => a.style === majorRimTickStyle)).toBe(true);
              expect(new Set(innerA.map((a) => a.style)).size, `5F ${windowLabel} major (${vx},${vy}) @${checkSz}px unified inner vein`).toBe(1);
              expect(validMajorInnerStyles.has(innerA[0]!.style)).toBe(true);

              // Verify 8 symmetric radial tuning ticks around the 360-degree major bell dial (2 per quadrant at 30/60 deg).
              const dialTicks = extractSegmentsIncludingClose(rec.ops).filter((s) => {
                if (s.style !== majorRimTickStyle) return false;
                const d0 = Math.hypot(s.x0 - vCx, s.y0 - vCy);
                const d1 = Math.hypot(s.x1 - vCx, s.y1 - vCy);
                return Math.abs(d0 - checkSz * 0.37) <= 0.2 && Math.abs(d1 - checkSz * 0.45) <= 0.2;
              });
              expect(dialTicks.length, `5F ${windowLabel} major vertex (${vx},${vy}) @${checkSz}px must emit 8 symmetric radial ticks`).toBe(8);
              const tickAnglesDeg = dialTicks
                .map((s) => {
                  const raw = (Math.atan2(s.y1 - vCy, s.x1 - vCx) * 180) / Math.PI;
                  return Math.round(raw < 0 ? raw + 360 : raw);
                })
                .sort((a, b) => a - b);
              expect(tickAnglesDeg, `5F ${windowLabel} major vertex (${vx},${vy}) @${checkSz}px 12-pitch dial angles`).toEqual([
                30, 60, 120, 150, 210, 240, 300, 330,
              ]);
            } else {
              interiorMinor += 1;
              const minorOuterA = vertexArcs.filter((a) => Math.abs(a.r - checkSz * 0.4) <= 0.15);
              const minorInnerA = vertexArcs.filter((a) => Math.abs(a.r - checkSz * 0.22) <= 0.15);
              expect(vertexArcs.length, `5F ${windowLabel} minor vertex (${vx},${vy}) @${checkSz}px must emit 8 quadrant arcs`).toBe(8);
              expect(minorOuterA.map((a) => `${a.start.toFixed(2)}..${a.end.toFixed(2)}`).sort()).toEqual(expectedQuadrants);
              expect(minorInnerA.map((a) => `${a.start.toFixed(2)}..${a.end.toFixed(2)}`).sort()).toEqual(expectedQuadrants);
              expect(minorOuterA.every((a) => a.style === minorOuterStyle)).toBe(true);
              expect(minorInnerA.every((a) => a.style === minorInnerStyle)).toBe(true);
            }
          }
        }

        expect(interiorMajor, `5F ${windowLabel} interior @${checkSz}px major vertices`).toBeGreaterThanOrEqual(2);
        expect(interiorMinor, `5F ${windowLabel} interior @${checkSz}px minor vertices`).toBeGreaterThanOrEqual(2);
        expect(interiorQuiet, `5F ${windowLabel} interior @${checkSz}px quiet vertices`).toBeGreaterThanOrEqual(1);
        expect(interiorMajor + interiorMinor + interiorQuiet).toBe(13);
      }
    }

    // 3. Per-tile craft, anti-bypass background wash parsing, paint order & warm focal budget across the 6x6 grid.
    const geomSigs = new Set<string>();
    let crackTiles = 0;
    let patinaTiles = 0;
    let patina1DarkTiles = 0;
    let patina2DarkTiles = 0;
    let studTiles = 0;
    let unadornedCenterTiles = 0;
    let crackAndPatinaTiles = 0;
    let studAndCrackTiles = 0;
    let maxWashAlpha = 0;
    let maxWarmRatio = 0;

    for (let gy = 0; gy < 6; gy += 1) {
      for (let gx = 0; gx < 6; gx += 1) {
        const rec = createRecordingCtx();
        const recRepeat = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[5], gx, gy, 0, 0, size, 'none');
        drawThemedFloorSurface(recRepeat.ctx, FLOOR_THEMES[5], gx, gy, 0, 0, size, 'none');
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('miter');
        expect(rec.ops, `5F room (${gx},${gy}) must be bit-exact deterministic`).toEqual(recRepeat.ops);
        expectAllTileGeometryInBounds(rec.ops, 0, 0, size, `5F room @48px (${gx},${gy})`);

        geomSigs.add(rec.ops.map((o) => o.geometry).join('|'));

        // Forbid PALETTE.amberPrimary at ANY alpha and forbid solid p5.accentBright;
        // ONLY the shared-vertex resolveBellRingStrokeStyle hairline (accentBright@0.20) may touch accentBright.
        for (const s of rec.styles) {
          expect(
            s === PALETTE.amberPrimary || s.startsWith(forbiddenAmberPrefix),
            `5F room (${gx},${gy}) must never emit amberPrimary (${s})`,
          ).toBe(false);
          expect(s === p5.accentBright, `5F room (${gx},${gy}) must never emit solid accentBright`).toBe(false);
          if (s.startsWith(echoPrefix)) {
            expect(s, `5F room (${gx},${gy}) only resolveBellRingStrokeStyle hairline may use accentBright@0.20`).toBe(
              allowedEchoHairline,
            );
          }
        }

        const segs = extractSegmentsIncludingClose(rec.ops);
        const rects = extractRects(rec.ops);
        const arcs = extractStrokedArcs(rec.ops);
        const ellipses = extractFilledEllipses(rec.ops);
        const polys = extractFilledPolygons(rec.ops);

        // Anti-bypass audit on every paint op, fillRect, and path fill().
        for (const op of rec.ops) {
          if (op.op === 'fillRect' || op.op === 'fill' || op.op === 'stroke' || op.op === 'strokeRect') {
            expect(op.alpha, `5F room (${gx},${gy}) ${op.op} globalAlpha must be 1`).toBe(1);
            expect(op.compositeOp, `5F room (${gx},${gy}) ${op.op} compositeOp must be source-over`).toBe('source-over');
          }
        }
        expect(rec.counts.fillRect, `5F room (${gx},${gy}) every fillRect must be parsed`).toBe(rects.length);
        expect(rec.counts.strokeRect, `5F room (${gx},${gy}) must emit 0 unexpected strokeRects`).toBe(0);
        let baseFillCount = 0;
        let washFillCount = 0;
        for (const r of rects) {
          const isFullTile =
            Math.abs(r.x) <= 0.05 &&
            Math.abs(r.y) <= 0.05 &&
            Math.abs(r.w - size) <= 0.1 &&
            Math.abs(r.h - size) <= 0.1;
          const washAlpha = parseFloorWashAlpha(r.style);
          if (r.style === p5.floorBase && isFullTile) {
            baseFillCount += 1;
          } else if (washAlpha !== null && isFullTile) {
            expect(washAlpha).toBeGreaterThanOrEqual(0);
            expect(washAlpha).toBeLessThanOrEqual(1);
            washFillCount += 1;
            maxWashAlpha = Math.max(maxWashAlpha, washAlpha);
          } else {
            expect.fail(`5F room (${gx},${gy}) emitted unexpected fillRect style=${r.style} rect=(${r.x},${r.y},${r.w},${r.h})`);
          }
        }
        expect(baseFillCount, `5F room (${gx},${gy}) must emit exactly 1 full-tile floorBase fillRect`).toBe(1);
        expect(washFillCount, `5F room (${gx},${gy}) must emit at most 1 full-tile floorWash fillRect`).toBeLessThanOrEqual(1);

        // Every path fill() must be either a verified patina ellipse OR a verified center lozenge polygon!
        const patinaEllipses = ellipses.filter((e) => e.style === patinaDarkStyle || e.style === patinaSheenStyle);
        const studPolys = polys.filter((pl) => pl.style === studCollarStyle || pl.style === studCoreStyle);
        expect(
          rec.counts.fill,
          `5F room (${gx},${gy}) every path fill() must be accounted for as patina ellipse or center lozenge polygon`,
        ).toBe(patinaEllipses.length + studPolys.length);

        // 3a. Outer-margin hairline stone fracture (wallTrimSubtle@0.20 lip BEFORE crackInk@0.54 crease,
        //     with catchlight lip strictly anchored inside [halfMortar..size-halfMortar] on all 4 edges).
        const crackLips = segs.filter((s) => s.style === crackLipStyle);
        const crackInks = segs.filter((s) => s.style === crackInkStyle);
        expect(crackInks.length, `5F room (${gx},${gy}) crack ink segs must match lip segs`).toBe(crackLips.length);
        if (crackLips.length > 0) {
          crackTiles += 1;
          expect(crackLips.length, `5F room (${gx},${gy}) stepped fracture must have 3 orthogonal segments`).toBe(3);
          const lipIdx = rec.ops.findIndex((o) => o.op === 'stroke' && o.style === crackLipStyle);
          let creaseIdx = -1;
          let seenSegInCurrentPath = false;
          for (let oi = 0; oi < rec.ops.length; oi += 1) {
            const op = rec.ops[oi]!;
            if (op.op === 'beginPath') seenSegInCurrentPath = false;
            else if (op.op === 'lineTo') seenSegInCurrentPath = true;
            else if (op.op === 'stroke' && op.style === crackInkStyle && seenSegInCurrentPath) {
              creaseIdx = oi;
            }
          }
          expect(creaseIdx, `5F room (${gx},${gy}) fracture crease seg stroke must follow catchlight lip`).toBeGreaterThan(lipIdx);
          const halfMortar48 = 0.75;
          for (const cs of [...crackLips, ...crackInks]) {
            const isOrtho = Math.abs(cs.x1 - cs.x0) < 0.05 || Math.abs(cs.y1 - cs.y0) < 0.05;
            expect(isOrtho, `5F room (${gx},${gy}) fracture segment must be orthogonal`).toBe(true);
            const inTopOrBot =
              (Math.min(cs.y0, cs.y1) >= halfMortar48 - 0.08 &&
                Math.max(cs.y0, cs.y1) <= size * 0.15 + 0.1 &&
                Math.min(cs.x0, cs.x1) >= size * 0.22 - 0.05 &&
                Math.max(cs.x0, cs.x1) <= size * 0.78 + 0.05) ||
              (Math.min(cs.y0, cs.y1) >= size * 0.85 - 0.1 &&
                Math.max(cs.y0, cs.y1) <= size - halfMortar48 + 0.08 &&
                Math.min(cs.x0, cs.x1) >= size * 0.22 - 0.05 &&
                Math.max(cs.x0, cs.x1) <= size * 0.78 + 0.05);
            const inLeftOrRight =
              (Math.min(cs.x0, cs.x1) >= halfMortar48 - 0.08 &&
                Math.max(cs.x0, cs.x1) <= size * 0.15 + 0.1 &&
                Math.min(cs.y0, cs.y1) >= size * 0.22 - 0.05 &&
                Math.max(cs.y0, cs.y1) <= size * 0.78 + 0.05) ||
              (Math.min(cs.x0, cs.x1) >= size * 0.85 - 0.1 &&
                Math.max(cs.x0, cs.x1) <= size - halfMortar48 + 0.08 &&
                Math.min(cs.y0, cs.y1) >= size * 0.22 - 0.05 &&
                Math.max(cs.y0, cs.y1) <= size * 0.78 + 0.05);
            expect(inTopOrBot || inLeftOrRight, `5F room (${gx},${gy}) fracture escaped outer margin or overshot mortar seam`).toBe(true);
          }
        }

        // 3b. Amethyst-slate patina / wear flecks (1-2 dark scuffs crackInk@0.28 + 1 sheen wallTrimSubtle@0.12).
        if (patinaEllipses.length > 0) {
          patinaTiles += 1;
          const darkCount = patinaEllipses.filter((e) => e.style === patinaDarkStyle).length;
          const sheenCount = patinaEllipses.filter((e) => e.style === patinaSheenStyle).length;
          expect(darkCount).toBeGreaterThanOrEqual(1);
          expect(darkCount).toBeLessThanOrEqual(2);
          expect(sheenCount).toBe(1);
          if (darkCount === 1) patina1DarkTiles += 1;
          else patina2DarkTiles += 1;
          if (crackLips.length > 0) crackAndPatinaTiles += 1;
          for (const pe of patinaEllipses) {
            expect(pe.cx - pe.rx).toBeGreaterThanOrEqual(0);
            expect(pe.cx + pe.rx).toBeLessThanOrEqual(size);
            expect(pe.cy - pe.ry).toBeGreaterThanOrEqual(0);
            expect(pe.cy + pe.ry).toBeLessThanOrEqual(size);
          }
        }

        // 3c. Center acoustic tuning pin / resonant lozenge stud with exact 4-step paint order:
        //     collarFill < collarStroke < collarBevel < coreFill.
        const collarPolys = studPolys.filter((pl) => pl.style === studCollarStyle);
        const corePolys = studPolys.filter((pl) => pl.style === studCoreStyle);
        const collarSegs = segs.filter((s) => s.style === studCollarStyle);
        const bevelSegs = segs.filter((s) => s.style === studBevelStyle);

        if (collarPolys.length > 0) {
          studTiles += 1;
          if (crackLips.length > 0) studAndCrackTiles += 1;
          expect(collarPolys.length, `5F room (${gx},${gy}) must emit exactly 1 collar fill polygon`).toBe(1);
          expect(corePolys.length, `5F room (${gx},${gy}) must emit exactly 1 core fill polygon`).toBe(1);
          expect(studPolys.length, `5F room (${gx},${gy}) must emit no extra stud polygons`).toBe(2);
          const collarPoly = collarPolys[0]!;
          const corePoly = corePolys[0]!;
          expect(collarPoly.points.length).toBe(4);
          expect(corePoly.points.length).toBe(4);
          expect(collarSegs.length).toBe(4);
          expect(bevelSegs.length).toBe(2);
          expect(polygonArea(corePoly.points)).toBeGreaterThan(0);
          expect(polygonArea(collarPoly.points)).toBeGreaterThan(polygonArea(corePoly.points));
          for (const [px, py] of [...collarPoly.points, ...corePoly.points]) {
            expect(px, `5F room (${gx},${gy}) stud poly vertex x >= 0.38*size`).toBeGreaterThanOrEqual(size * 0.38 - 0.05);
            expect(px, `5F room (${gx},${gy}) stud poly vertex x <= 0.62*size`).toBeLessThanOrEqual(size * 0.62 + 0.05);
            expect(py, `5F room (${gx},${gy}) stud poly vertex y >= 0.38*size`).toBeGreaterThanOrEqual(size * 0.38 - 0.05);
            expect(py, `5F room (${gx},${gy}) stud poly vertex y <= 0.62*size`).toBeLessThanOrEqual(size * 0.62 + 0.05);
          }

          const collarFillIdx = rec.ops.findIndex((o) => o.op === 'fill' && o.style === studCollarStyle);
          const collarStrokeIdx = rec.ops.findIndex((o) => o.op === 'stroke' && o.style === studCollarStyle);
          const collarBevelIdx = rec.ops.findIndex((o) => o.op === 'stroke' && o.style === studBevelStyle);
          const coreFillIdx = rec.ops.findIndex((o) => o.op === 'fill' && o.style === studCoreStyle);
          expect(collarFillIdx).toBeGreaterThan(-1);
          expect(collarStrokeIdx, `5F room (${gx},${gy}) collarStroke after collarFill`).toBeGreaterThan(collarFillIdx);
          expect(collarBevelIdx, `5F room (${gx},${gy}) collarBevel after collarStroke`).toBeGreaterThan(collarStrokeIdx);
          expect(coreFillIdx, `5F room (${gx},${gy}) coreFill after collarBevel`).toBeGreaterThan(collarBevelIdx);

          for (const cs of [...collarSegs, ...bevelSegs]) {
            const halfW = cs.lineWidth * 0.5;
            expect(Math.min(cs.x0, cs.x1) - halfW).toBeGreaterThanOrEqual(size * 0.38 - 0.05);
            expect(Math.max(cs.x0, cs.x1) + halfW).toBeLessThanOrEqual(size * 0.62 + 0.05);
            expect(Math.min(cs.y0, cs.y1) - halfW).toBeGreaterThanOrEqual(size * 0.38 - 0.05);
            expect(Math.max(cs.y0, cs.y1) + halfW).toBeLessThanOrEqual(size * 0.62 + 0.05);
          }
          // Verify the 2-segment lower catchlight bevel spans both lower edges (L -> B -> R) of the collar lozenge.
          const cCenter = size * 0.5;
          const cRad = size * 0.075;
          const hasLowerLeftBevel = bevelSegs.some(
            (s) =>
              Math.abs(s.x0 - (cCenter - cRad)) <= 0.15 &&
              Math.abs(s.y0 - cCenter) <= 0.15 &&
              Math.abs(s.x1 - cCenter) <= 0.15 &&
              Math.abs(s.y1 - (cCenter + cRad)) <= 0.15,
          );
          const hasLowerRightBevel = bevelSegs.some(
            (s) =>
              Math.abs(s.x0 - cCenter) <= 0.15 &&
              Math.abs(s.y0 - (cCenter + cRad)) <= 0.15 &&
              Math.abs(s.x1 - (cCenter + cRad)) <= 0.15 &&
              Math.abs(s.y1 - cCenter) <= 0.15,
          );
          expect(hasLowerLeftBevel && hasLowerRightBevel, `5F room (${gx},${gy}) collar bevel must span L->B->R lip`).toBe(true);
        } else {
          unadornedCenterTiles += 1;
          expect(corePolys.length).toBe(0);
          expect(studPolys.length).toBe(0);
          expect(collarSegs.length).toBe(0);
          expect(bevelSegs.length).toBe(0);
        }

        // 3d. Warm / accent focal area budget <= 10% (strict accent veins + chime thread + stud core + sheen < 4%,
        //     and even ALL non-crackInk highlight/trim/accent strokes & fills combined <= 10%).
        const crackInkRgb = hexToRgb(p5.crackInk);
        const crackInkPrefix = `rgba(${crackInkRgb.r}, ${crackInkRgb.g}, ${crackInkRgb.b},`;
        let warmPxArea = 0;
        let allNonInkPxArea = 0;
        for (const a of arcs) {
          const arcArea = a.r * (a.end - a.start) * a.lineWidth;
          if (validMajorInnerStyles.has(a.style) || a.style === minorInnerStyle) {
            warmPxArea += arcArea;
          }
          if (!a.style.startsWith(crackInkPrefix)) {
            allNonInkPxArea += arcArea;
          }
        }
        for (const s of segs) {
          if (!s.style.startsWith(crackInkPrefix)) {
            allNonInkPxArea += Math.hypot(s.x1 - s.x0, s.y1 - s.y0) * s.lineWidth;
          }
        }
        for (const cp of corePolys) {
          const area = polygonArea(cp.points);
          warmPxArea += area;
          allNonInkPxArea += area;
        }
        for (const pe of patinaEllipses) {
          if (pe.style === patinaSheenStyle) {
            const area = Math.PI * pe.rx * pe.ry;
            warmPxArea += area;
            allNonInkPxArea += area;
          }
        }
        const warmRatio = warmPxArea / (size * size);
        maxWarmRatio = Math.max(maxWarmRatio, warmRatio);
        expect(warmRatio, `5F room (${gx},${gy}) warm/accent focal area <= 10%`).toBeLessThanOrEqual(0.1);
        expect(
          allNonInkPxArea / (size * size),
          `5F room (${gx},${gy}) ALL non-crackInk highlights/accents combined <= 10%`,
        ).toBeLessThanOrEqual(0.1);
      }
    }

    // Non-vacuous visual variety across 36 tiles of the 6x6 5F room grid.
    expect(geomSigs.size, `5F 6x6 room grid must yield >= 12 distinct pure-geometry signatures (got ${geomSigs.size})`).toBeGreaterThanOrEqual(12);
    expect(crackTiles, '5F 6x6 room grid must exercise outer-margin hairline fractures').toBeGreaterThanOrEqual(4);
    expect(patinaTiles, '5F 6x6 room grid must exercise amethyst-slate patina scuffs').toBeGreaterThanOrEqual(4);
    expect(patina1DarkTiles, '5F 6x6 room grid must exercise 1-scuff patina variant').toBeGreaterThanOrEqual(1);
    expect(patina2DarkTiles, '5F 6x6 room grid must exercise 2-scuff patina variant').toBeGreaterThanOrEqual(1);
    expect(studTiles, '5F 6x6 room grid must exercise center resonant lozenge studs').toBeGreaterThanOrEqual(6);
    expect(unadornedCenterTiles, '5F 6x6 room grid must preserve calm unadorned centers').toBeGreaterThanOrEqual(12);
    expect(crackAndPatinaTiles, '5F 6x6 room grid must exercise simultaneous fracture + patina tiles').toBeGreaterThanOrEqual(1);
    expect(studAndCrackTiles, '5F 6x6 room grid must exercise simultaneous stud + fracture tiles').toBeGreaterThanOrEqual(1);
    expect(maxWarmRatio, '5F room max warm/accent focal area should remain < 4%').toBeLessThan(0.04);

    // 4. Actual rendered worst-case 5F room luminance (parsed from rendered fillRects) -> L <= 0.022
    //    and Normal + Machado P/D/T CVD >= 4.5:1 against ALL foregrounds & all 11 room markers.
    expect(maxWashAlpha, '5F 6x6 room grid must render positive floorWash alpha').toBeGreaterThan(0);
    const worstWashed = blendHex(p5.floorWash, p5.floorBase, maxWashAlpha);
    const roomSurfaces = [
      ['5F room floorBase', hexToRgb(p5.floorBase)],
      [`5F room observed worst-case floorWash (${maxWashAlpha.toFixed(3)})`, worstWashed],
      ['5F room ceiling pure floorWash', washRgb],
    ] as const;

    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;

    const allElevenRoomMarkers: Readonly<Record<Exclude<RoomMarker, 'none'>, string>> = {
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
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ...Object.entries(allElevenRoomMarkers).map(([k, v]) => [`marker:${k}`, v] as const),
    ];

    for (const [label, bgRgb] of roomSurfaces) {
      const bgLum = rgbLuminance(bgRgb.r, bgRgb.g, bgRgb.b);
      expect(bgLum, `${label} luminance must stay <= 0.015`).toBeLessThanOrEqual(0.015);
      expect(bgLum, `${label} luminance must stay <= 0.022`).toBeLessThanOrEqual(0.022);
      for (const [fgLabel, fgHex] of allTokens) {
        const fgRgb = hexToRgb(fgHex);
        const normalCr = lumContrastRatio(rgbLuminance(fgRgb.r, fgRgb.g, fgRgb.b), bgLum);
        expect(normalCr, `${label} vs ${fgLabel} [Normal]`).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of cvdModes) {
          const cvdCr = lumContrastRatio(
            simulatedLuminanceRgb(fgRgb.r, fgRgb.g, fgRgb.b, matrix),
            simulatedLuminanceRgb(bgRgb.r, bgRgb.g, bgRgb.b, matrix),
          );
          expect(cvdCr, `${label} vs ${fgLabel} [${modeName}]`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('verifies arc-to-center clearance (>= 1.5px at 16px), exact multi-tile size-gating across [1,4,7,8,10,11,12,15,16,48] + negative origins (-96,-144), and polluted lineCap/lineJoin parity', () => {
    const p5 = FLOOR_THEMES[5].palette;
    const majorRimTickStyle = withAlpha(p5.wallTrimSubtle, 0.24);
    const minorInnerStyle = withAlpha(p5.accentMid, 0.2);
    const crackLipStyle = withAlpha(p5.wallTrimSubtle, 0.2);
    const patinaDarkStyle = withAlpha(p5.crackInk, 0.28);
    const patinaSheenStyle = withAlpha(p5.wallTrimSubtle, 0.12);
    const studCollarStyle = withAlpha(p5.crackInk, 0.5);
    const studBevelStyle = withAlpha(p5.wallTrimSubtle, 0.28);
    const studCoreStyle = withAlpha(p5.accentMid, 0.3);

    const allSizes = [0.25, 0.5, 1, 4, 7, 8, 10, 11, 11.9, 12, 12.1, 15, 15.9, 16, 16.1, 48] as const;
    const testOrigins: readonly (readonly [number, number])[] = [
      [0, 0],
      [-96, -144],
    ];

    // 1. Polluted lineCap / lineJoin immunity & strict tile containment at every size and negative coords/origins.
    const sampleCoords: readonly (readonly [number, number, number, number])[] = [
      [2, 3, 0, 0],
      [-7, -11, -96, -144],
    ];
    for (const sz of allSizes) {
      for (const [gx, gy, ox, oy] of sampleCoords) {
        const recA = createRecordingCtx();
        const recB = createRecordingCtx();
        recA.ctx.lineCap = 'round';
        recA.ctx.lineJoin = 'bevel';
        recB.ctx.lineCap = 'square';
        recB.ctx.lineJoin = 'round';

        drawThemedFloorSurface(recA.ctx, FLOOR_THEMES[5], gx, gy, ox, oy, sz, 'none');
        drawThemedFloorSurface(recB.ctx, FLOOR_THEMES[5], gx, gy, ox, oy, sz, 'none');

        expect(recA.getSaveDepth()).toBe(0);
        expect(recB.getSaveDepth()).toBe(0);
        expect(recA.ctx.lineCap).toBe('butt');
        expect(recA.ctx.lineJoin).toBe('miter');
        expect(recB.ctx.lineCap).toBe('butt');
        expect(recB.ctx.lineJoin).toBe('miter');
        expect(recA.ops, `5F room @${sz}px (${gx},${gy}) polluted parity`).toEqual(recB.ops);
        expectAllTileGeometryInBounds(recA.ops, ox, oy, sz, `5F room @${sz}px (${gx},${gy})@(${ox},${oy})`);
      }
    }

    // 2. Non-vacuous baseline at 48px proving all 5 size-gated features fire inside the 6x6 window.
    let ref48MinorInner = 0;
    let ref48Crack = 0;
    let ref48Patina = 0;
    let ref48MajorDial = 0;
    let ref48Stud = 0;
    for (let gy = 0; gy < 6; gy += 1) {
      for (let gx = 0; gx < 6; gx += 1) {
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[5], gx, gy, 0, 0, 48, 'none');
        if (rec.styles.includes(minorInnerStyle)) ref48MinorInner += 1;
        if (rec.styles.includes(crackLipStyle)) ref48Crack += 1;
        if (rec.styles.includes(patinaDarkStyle) && rec.styles.includes(patinaSheenStyle)) ref48Patina += 1;
        if (rec.styles.includes(majorRimTickStyle)) ref48MajorDial += 1;
        if (rec.styles.includes(studCollarStyle) && rec.styles.includes(studCoreStyle)) ref48Stud += 1;
      }
    }
    expect(ref48MinorInner).toBeGreaterThan(0);
    expect(ref48Crack).toBeGreaterThan(0);
    expect(ref48Patina).toBeGreaterThan(0);
    expect(ref48MajorDial).toBeGreaterThan(0);
    expect(ref48Stud).toBeGreaterThan(0);

    // 3. Below-threshold absence across the entire 6x6 grid (including exact off-by-one 11px & 15px!).
    for (const sz of [1, 4, 7, 8, 10, 11, 12, 15] as const) {
      for (let gy = 0; gy < 6; gy += 1) {
        for (let gx = 0; gx < 6; gx += 1) {
          const rec = createRecordingCtx();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[5], gx, gy, 0, 0, sz, 'none');
          expect(rec.getSaveDepth()).toBe(0);
          expectAllTileGeometryInBounds(rec.ops, 0, 0, sz, `5F room gate @${sz}px (${gx},${gy})`);
          if (sz < 12) {
            expect(rec.styles.includes(minorInnerStyle), `5F @${sz}px (${gx},${gy}) must omit minor chime thread`).toBe(false);
            expect(rec.styles.includes(crackLipStyle), `5F @${sz}px (${gx},${gy}) must omit fracture lip`).toBe(false);
            expect(rec.styles.includes(patinaDarkStyle), `5F @${sz}px (${gx},${gy}) must omit patina dark`).toBe(false);
            expect(rec.styles.includes(patinaSheenStyle), `5F @${sz}px (${gx},${gy}) must omit patina sheen`).toBe(false);
            expect(rec.counts.fill, `5F @${sz}px (${gx},${gy}) must emit 0 path fills`).toBe(0);
          }
          expect(rec.styles.includes(majorRimTickStyle), `5F @${sz}px (${gx},${gy}) must omit major dial rim/ticks`).toBe(false);
          expect(rec.styles.includes(studCollarStyle), `5F @${sz}px (${gx},${gy}) must omit center stud collar`).toBe(false);
          expect(rec.styles.includes(studBevelStyle), `5F @${sz}px (${gx},${gy}) must omit center stud bevel`).toBe(false);
          expect(rec.styles.includes(studCoreStyle), `5F @${sz}px (${gx},${gy}) must omit center stud core`).toBe(false);
        }
      }
    }

    // 4. Activation-threshold verification at BOTH (0, 0) AND (-96, -144):
    //    - @12px: minorInner, fracture, patina activate strictly inside [ox..ox+12, oy..oy+12];
    //    - @16px: majorDialRimAndTicks + center lozenge stud activate with exact paint order
    //             AND verified arc-to-center clearance >= 1.5px!
    const distPointToSegment = (
      px: number,
      py: number,
      x0: number,
      y0: number,
      x1: number,
      y1: number,
    ): number => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const lenSq = dx * dx + dy * dy;
      if (lenSq <= 1e-12) return Math.hypot(px - x0, py - y0);
      const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / lenSq));
      return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
    };

    for (const [ox, oy] of testOrigins) {
      let act12MinorInner = 0;
      let act12Crack = 0;
      let act12Patina = 0;
      let act16MajorDial = 0;
      let act16Stud = 0;
      let act16StudWithMajorArc = 0;

      for (let gy = 0; gy < 6; gy += 1) {
        for (let gx = 0; gx < 6; gx += 1) {
          // @12px
          const rec12 = createRecordingCtx();
          drawThemedFloorSurface(rec12.ctx, FLOOR_THEMES[5], gx, gy, ox, oy, 12, 'none');
          expect(rec12.getSaveDepth()).toBe(0);
          expectAllTileGeometryInBounds(rec12.ops, ox, oy, 12, `5F room @12px (${gx},${gy})@(${ox},${oy})`);
          if (rec12.styles.includes(minorInnerStyle)) act12MinorInner += 1;
          if (rec12.styles.includes(crackLipStyle)) act12Crack += 1;
          const patina12 = extractFilledEllipses(rec12.ops).filter(
            (e) => e.style === patinaDarkStyle || e.style === patinaSheenStyle,
          );
          expect(rec12.counts.fill).toBe(patina12.length);
          if (patina12.length > 0) act12Patina += 1;

          // @16px
          const rec16 = createRecordingCtx();
          drawThemedFloorSurface(rec16.ctx, FLOOR_THEMES[5], gx, gy, ox, oy, 16, 'none');
          expect(rec16.getSaveDepth()).toBe(0);
          expectAllTileGeometryInBounds(rec16.ops, ox, oy, 16, `5F room @16px (${gx},${gy})@(${ox},${oy})`);
          if (rec16.styles.includes(majorRimTickStyle)) act16MajorDial += 1;

          const polys16 = extractFilledPolygons(rec16.ops);
          const collarPolys16 = polys16.filter((pl) => pl.style === studCollarStyle);
          const corePolys16 = polys16.filter((pl) => pl.style === studCoreStyle);
          if (collarPolys16.length > 0) {
            act16Stud += 1;
            expect(collarPolys16.length).toBe(1);
            expect(corePolys16.length).toBe(1);
            expect(polys16.length).toBe(2);
            const collarPoly16 = collarPolys16[0]!;
            const corePoly16 = corePolys16[0]!;
            expect(polygonArea(corePoly16.points)).toBeGreaterThan(0);
            expect(polygonArea(collarPoly16.points)).toBeGreaterThan(polygonArea(corePoly16.points));
            for (const [px, py] of [...collarPoly16.points, ...corePoly16.points]) {
              expect(px).toBeGreaterThanOrEqual(ox + 16 * 0.38 - 0.05);
              expect(px).toBeLessThanOrEqual(ox + 16 * 0.62 + 0.05);
              expect(py).toBeGreaterThanOrEqual(oy + 16 * 0.38 - 0.05);
              expect(py).toBeLessThanOrEqual(oy + 16 * 0.62 + 0.05);
            }

            const collarFillIdx = rec16.ops.findIndex((o) => o.op === 'fill' && o.style === studCollarStyle);
            const collarStrokeIdx = rec16.ops.findIndex((o) => o.op === 'stroke' && o.style === studCollarStyle);
            const collarBevelIdx = rec16.ops.findIndex((o) => o.op === 'stroke' && o.style === studBevelStyle);
            const coreFillIdx = rec16.ops.findIndex((o) => o.op === 'fill' && o.style === studCoreStyle);
            expect(collarStrokeIdx).toBeGreaterThan(collarFillIdx);
            expect(collarBevelIdx).toBeGreaterThan(collarStrokeIdx);
            expect(coreFillIdx).toBeGreaterThan(collarBevelIdx);

            const segs16 = extractSegmentsIncludingClose(rec16.ops);
            const collarSegs16 = segs16.filter((s) => s.style === studCollarStyle);
            const bevelSegs16 = segs16.filter((s) => s.style === studBevelStyle);
            expect(collarSegs16.length).toBe(4);
            expect(bevelSegs16.length).toBe(2);
            for (const cs of [...collarSegs16, ...bevelSegs16]) {
              const halfW = cs.lineWidth * 0.5;
              expect(Math.min(cs.x0, cs.x1) - halfW).toBeGreaterThanOrEqual(ox + 16 * 0.38 - 0.05);
              expect(Math.max(cs.x0, cs.x1) + halfW).toBeLessThanOrEqual(ox + 16 * 0.62 + 0.05);
              expect(Math.min(cs.y0, cs.y1) - halfW).toBeGreaterThanOrEqual(oy + 16 * 0.38 - 0.05);
              expect(Math.max(cs.y0, cs.y1) + halfW).toBeLessThanOrEqual(oy + 16 * 0.62 + 0.05);
            }

            // Explicit TRUE painted-edge-to-painted-edge AND 90-degree miter-tip clearance >= 1.5px
            // between every corner arc (including arc outer half-stroke) and the center lozenge collar
            // AND bevel strokes (including their outer half-strokes) at size = 16!
            const arcs16 = extractStrokedArcs(rec16.ops);
            const hasMajorOuterArc = arcs16.some((a) => Math.abs(a.r - 16 * 0.52) <= 0.15);
            if (hasMajorOuterArc) act16StudWithMajorArc += 1;
            const studCx16 = ox + 8;
            const studCy16 = oy + 8;
            for (const a of arcs16) {
              const arcOuterR = a.r + a.lineWidth * 0.5;
              let minPaintedClear = Number.POSITIVE_INFINITY;
              let minMiterClear = Number.POSITIVE_INFINITY;
              for (const cs of [...collarSegs16, ...bevelSegs16]) {
                const segDist = distPointToSegment(a.cx, a.cy, cs.x0, cs.y0, cs.x1, cs.y1);
                minPaintedClear = Math.min(minPaintedClear, segDist - arcOuterR - cs.lineWidth * 0.5);
                for (const [vx, vy] of [
                  [cs.x0, cs.y0],
                  [cs.x1, cs.y1],
                ] as const) {
                  const dx = vx - studCx16;
                  const dy = vy - studCy16;
                  const len = Math.hypot(dx, dy);
                  if (len > 1e-6) {
                    const mx = vx + (dx / len) * cs.lineWidth * 0.5 * Math.SQRT2;
                    const my = vy + (dy / len) * cs.lineWidth * 0.5 * Math.SQRT2;
                    minMiterClear = Math.min(minMiterClear, Math.hypot(mx - a.cx, my - a.cy) - arcOuterR);
                  }
                }
              }
              expect(
                minPaintedClear,
                `5F room @16px (${gx},${gy})@(${ox},${oy}) arc(r=${a.r}+${(a.lineWidth * 0.5).toFixed(2)}) painted-edge-to-painted-edge clearance >= 1.5px`,
              ).toBeGreaterThanOrEqual(1.5);
              expect(
                minMiterClear,
                `5F room @16px (${gx},${gy})@(${ox},${oy}) arc(r=${a.r}+${(a.lineWidth * 0.5).toFixed(2)}) miter-tip clearance >= 1.5px`,
              ).toBeGreaterThanOrEqual(1.5);
            }
          }
        }
      }

      expect(act12MinorInner).toBe(ref48MinorInner);
      expect(act12Crack).toBe(ref48Crack);
      expect(act12Patina).toBe(ref48Patina);
      expect(act16MajorDial).toBe(ref48MajorDial);
      expect(act16Stud).toBe(ref48Stud);
      expect(act16StudWithMajorArc, `5F @16px @(${ox},${oy}) must test >= 4 tiles with BOTH major outer arc and center stud`).toBeGreaterThanOrEqual(4);
    }
  });

  it('enforces finite bounded WITH_ALPHA_CACHE, zero steady-state 5F viewport redraws, and zero-allocation static source hygiene', () => {
    const axes: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];
    const firstWindowRgba = new Set<string>();
    for (let gy = 0; gy < 10; gy += 1) {
      for (let gx = 0; gx < 10; gx += 1) {
        for (const axis of axes) {
          const rec = createRecordingCtx();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[5], gx, gy, 0, 0, 48, axis);
          for (const token of extractUniqueRgba(rec.styles)) {
            firstWindowRgba.add(token);
          }
        }
      }
    }
    const combinedWindowRgba = new Set<string>(firstWindowRgba);
    for (let gy = 100; gy < 110; gy += 1) {
      for (let gx = 100; gx < 110; gx += 1) {
        for (const axis of axes) {
          const rec = createRecordingCtx();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[5], gx, gy, 0, 0, 48, axis);
          for (const token of extractUniqueRgba(rec.styles)) {
            combinedWindowRgba.add(token);
          }
        }
      }
    }
    expect(firstWindowRgba.size, `5F room+corridor finite constant rgba set (got ${firstWindowRgba.size})`).toBeLessThanOrEqual(22);
    expect(combinedWindowRgba.size, 'second 300-tile 5F coordinate window must add 0 new WITH_ALPHA_CACHE keys').toBe(firstWindowRgba.size);

    // Full 5F viewport steady-state check: 0 static redraws & 0 WITH_ALPHA_CACHE churn across frames.
    disposeTileCaches();
    if (activeDom !== null) {
      activeDom.restore();
    }
    activeDom = installSpyDom();

    const width = 13;
    const height = 9;
    const cells: DungeonRenderCell[] = [];
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const inRoomL = x >= 1 && x <= 4 && y >= 1 && y <= 7;
        const inCorrH = y === 4 && x >= 5 && x <= 8;
        const inRoomR = x >= 9 && x <= 11 && y >= 1 && y <= 7;
        cells.push({
          x,
          y,
          walkable: inRoomL || inCorrH || inRoomR,
          fog: 'visible',
          marker: x === 2 && y === 4 ? 'relic' : x === 10 && y === 4 ? 'vault' : 'none',
          hasLantern: x === 6 && y === 3,
        });
      }
    }
    const view5F: DungeonRenderView = {
      floor: 5,
      width,
      height,
      playerX: Number.NaN,
      playerY: Number.NaN,
      cells,
    };

    const main = createRecordingCtx();
    drawDungeonViewport(main.ctx, view5F, VIEWPORT.width, VIEWPORT.height, 0, { skipPlayerToken: true });
    const sc = activeDom.findStaticDungeonCanvas()!;
    expect(sc).toBeDefined();
    expect(sc.ctxHandle.getSaveDepth()).toBe(0);
    expect(sc.ctxHandle.counts.stroke).toBeGreaterThan(100);

    let refRgba: string[] | null = null;
    for (const t of [0.13, 0.51, 1.37, 2.89] as const) {
      sc.ctxHandle.reset();
      main.reset();
      drawDungeonViewport(
        main.ctx,
        { ...view5F, cells: view5F.cells.map((c) => ({ ...c })) },
        VIEWPORT.width,
        VIEWPORT.height,
        t,
        { skipPlayerToken: true },
      );
      expect(main.getSaveDepth()).toBe(0);
      expect(sc.ctxHandle.counts.stroke, `5F steady frame t=${t}: 0 static strokes`).toBe(0);
      expect(sc.ctxHandle.counts.fill, `5F steady frame t=${t}: 0 static fills`).toBe(0);
      expect(sc.ctxHandle.counts.fillRect, `5F steady frame t=${t}: 0 static fillRects`).toBe(0);
      expect(sc.ctxHandle.counts.clearRect, `5F steady frame t=${t}: 0 static clearRects`).toBe(0);

      const rgbaSet = extractUniqueRgba(main.styles);
      if (refRgba === null) refRgba = rgbaSet;
      else expect(rgbaSet, `5F steady frame t=${t}: 0 WITH_ALPHA_CACHE churn`).toEqual(refRgba);
    }

    // Static source hygiene for 5F room helpers (zero heap allocations, closures, template strings, or bright overload).
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    for (const fnName of [
      'resolveBellVertexTier',
      'traceBellCornerArc',
      'traceBellMajorDialTicks',
      'drawBellGalleryFloor',
    ] as const) {
      const start = themesSrc.indexOf(`function ${fnName}(`);
      expect(start, `${fnName} must exist`).toBeGreaterThan(-1);
      const end = themesSrc.indexOf('\n}\n', start + 1);
      expect(end, `${fnName} closing brace`).toBeGreaterThan(start);
      const body = themesSrc.slice(start, end + 2);
      expect(body, `${fnName} must not allocate template strings`).not.toContain('`');
      expect(body, `${fnName} must not allocate arrow closures`).not.toContain('=>');
      expect(body, `${fnName} must not allocate via new`).not.toContain('new ');
      expect(body, `${fnName} must not allocate Array`).not.toContain('Array(');
      expect(body, `${fnName} must not allocate via .push(`).not.toContain('.push(');
      expect(body, `${fnName} must not allocate via .map(`).not.toContain('.map(');
      expect(body, `${fnName} must not allocate via .filter(`).not.toContain('.filter(');
      expect(body, `${fnName} must not call createVisualRng`).not.toContain('createVisualRng(');
      expect(body, `${fnName} must not call Math.random`).not.toContain('Math.random');
      expect(body, `${fnName} must not call Date.now`).not.toContain('Date.now');
      expect(body, `${fnName} must not directly use accentBright`).not.toContain('accentBright');
      expect(body, `${fnName} must not directly use amberPrimary`).not.toContain('amberPrimary');
      if (fnName === 'drawBellGalleryFloor') {
        expect(body, 'drawBellGalleryFloor must actively consume nextTileRng()').toContain('nextTileRng(');
        expect(body, 'drawBellGalleryFloor must invoke resolveBellVertexTier()').toContain('resolveBellVertexTier(');
      }
    }
  });
});

// =============================================================================
// 12. Audit 1788ebd6 Findings 2 & 3: 5F Corridor Visual Variety &
//     3F (seal_grid) / 5F (bell_arc) Wall Coping Cap Relief Variants
// =============================================================================

describe('Audit 1788ebd6 Findings 2 & 3: 5F corridor visual variety and 3F/5F wall cap relief variants', () => {
  interface ParsedSegment {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
    readonly style: string;
    readonly lineWidth: number;
  }

  interface ParsedRect {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly style: string;
  }

  interface ParsedEllipse {
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly style: string;
  }

  interface ParsedArc {
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly start: number;
    readonly end: number;
    readonly style: string;
    readonly lineWidth: number;
    readonly prevMoveTo: readonly [number, number] | null;
  }

  interface ParsedFilledPoly {
    readonly points: readonly (readonly [number, number])[];
    readonly style: string;
    readonly opIndex: number;
  }

  function requireDefined<T>(value: T | null | undefined, label: string): T {
    expect(value, label).toBeDefined();
    expect(value, label).not.toBeNull();
    if (value === null || value === undefined) {
      throw new Error(`Expected defined value: ${label}`);
    }
    return value;
  }

  function extractSegmentsIncludingClose(ops: readonly RecordedOp[]): ParsedSegment[] {
    const segs: ParsedSegment[] = [];
    let pending: Array<readonly [number, number, number, number]> = [];
    let cur: readonly [number, number] | null = null;
    let subpathStart: readonly [number, number] | null = null;
    for (const op of ops) {
      if (op.op === 'beginPath') {
        pending = [];
        cur = null;
        subpathStart = null;
      } else if (op.op === 'moveTo') {
        const m = /^moveTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        cur = m !== null ? [Number(m[1]), Number(m[2])] : null;
        subpathStart = cur;
      } else if (op.op === 'lineTo' && cur !== null) {
        const m = /^lineTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          const next: readonly [number, number] = [Number(m[1]), Number(m[2])];
          pending.push([cur[0], cur[1], next[0], next[1]]);
          cur = next;
        }
      } else if (op.op === 'closePath' && cur !== null && subpathStart !== null) {
        if (Math.abs(cur[0] - subpathStart[0]) > 1e-6 || Math.abs(cur[1] - subpathStart[1]) > 1e-6) {
          pending.push([cur[0], cur[1], subpathStart[0], subpathStart[1]]);
          cur = subpathStart;
        }
      } else if (op.op === 'rect') {
        const m = /^rect\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          const rx = Number(m[1]);
          const ry = Number(m[2]);
          const rw = Number(m[3]);
          const rh = Number(m[4]);
          pending.push([rx, ry, rx + rw, ry]);
          pending.push([rx + rw, ry, rx + rw, ry + rh]);
          pending.push([rx + rw, ry + rh, rx, ry + rh]);
          pending.push([rx, ry + rh, rx, ry]);
          cur = [rx, ry];
          subpathStart = cur;
        }
      } else if (op.op === 'stroke' && op.style !== undefined) {
        const lw = op.lineWidth ?? 1;
        for (const [x0, y0, x1, y1] of pending) {
          segs.push({ x0, y0, x1, y1, style: op.style, lineWidth: lw });
        }
      }
    }
    return segs;
  }

  function extractRects(ops: readonly RecordedOp[]): ParsedRect[] {
    const rects: ParsedRect[] = [];
    for (const op of ops) {
      if (op.op === 'fillRect' && op.style !== undefined) {
        const m = /^fillRect\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          rects.push({ x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]), style: op.style });
        }
      }
    }
    return rects;
  }

  function extractFilledEllipses(ops: readonly RecordedOp[]): ParsedEllipse[] {
    const ellipses: ParsedEllipse[] = [];
    const transformStack: Array<readonly [number, number]> = [];
    let sx = 1;
    let sy = 1;
    let arcCenter: readonly [number, number] | null = null;
    let arcR: number | null = null;
    for (const op of ops) {
      if (op.op === 'save') {
        transformStack.push([sx, sy]);
      } else if (op.op === 'restore') {
        const prev = transformStack.pop();
        sx = prev !== undefined ? prev[0] : 1;
        sy = prev !== undefined ? prev[1] : 1;
      } else if (op.op === 'scale') {
        const m = /^scale\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          sx *= Number(m[1]);
          sy *= Number(m[2]);
        }
      } else if (op.op === 'beginPath') {
        arcCenter = null;
        arcR = null;
      } else if (op.op === 'arc') {
        const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),/.exec(op.geometry);
        if (m !== null) {
          arcCenter = [Number(m[1]), Number(m[2])];
          arcR = Number(m[3]);
        }
      } else if (op.op === 'fill' && op.style !== undefined && arcCenter !== null && arcR !== null) {
        ellipses.push({
          cx: arcCenter[0],
          cy: arcCenter[1],
          rx: Math.abs(arcR * sx),
          ry: Math.abs(arcR * sy),
          style: op.style,
        });
      }
    }
    return ellipses;
  }

  function extractFilledPolygons(ops: readonly RecordedOp[]): ParsedFilledPoly[] {
    const polys: ParsedFilledPoly[] = [];
    let pts: Array<readonly [number, number]> = [];
    let hasArc = false;
    for (const [i, op] of ops.entries()) {
      if (op.op === 'beginPath') {
        pts = [];
        hasArc = false;
      } else if (op.op === 'arc') {
        hasArc = true;
      } else if (op.op === 'moveTo' || op.op === 'lineTo') {
        const m = /^(?:moveTo|lineTo)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          pts.push([Number(m[1]), Number(m[2])]);
        }
      } else if (op.op === 'fill' && op.style !== undefined && !hasArc && pts.length >= 3) {
        polys.push({ points: [...pts], style: op.style, opIndex: i });
      }
    }
    return polys;
  }

  function extractStrokedArcs(ops: readonly RecordedOp[]): ParsedArc[] {
    const arcs: ParsedArc[] = [];
    let pending: Array<{
      cx: number;
      cy: number;
      r: number;
      start: number;
      end: number;
      prevMoveTo: readonly [number, number] | null;
    }> = [];
    let lastMoveTo: readonly [number, number] | null = null;
    for (const op of ops) {
      if (op.op === 'beginPath') {
        pending = [];
        lastMoveTo = null;
      } else if (op.op === 'moveTo') {
        const m = /^moveTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        lastMoveTo = m !== null ? [Number(m[1]), Number(m[2])] : null;
      } else if (op.op === 'arc') {
        const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(
          op.geometry,
        );
        if (m !== null) {
          pending.push({
            cx: Number(m[1]),
            cy: Number(m[2]),
            r: Number(m[3]),
            start: Number(m[4]),
            end: Number(m[5]),
            prevMoveTo: lastMoveTo,
          });
          lastMoveTo = null;
        }
      } else if (op.op === 'stroke' && op.style !== undefined) {
        const lw = op.lineWidth ?? 1;
        for (const a of pending) {
          arcs.push({ ...a, style: op.style, lineWidth: lw });
        }
      }
    }
    return arcs;
  }

  function extractUniqueRgba(styles: readonly string[]): string[] {
    const set = new Set<string>();
    const re = /rgba\([^)]+\)/g;
    for (const s of styles) {
      const m = s.match(re);
      if (m !== null) {
        for (const token of m) set.add(token);
      }
    }
    return Array.from(set).sort();
  }

  function polygonArea(points: readonly (readonly [number, number])[]): number {
    let sum = 0;
    for (let i = 0; i < points.length; i += 1) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      if (a === undefined || b === undefined) continue;
      sum += a[0] * b[1] - b[0] * a[1];
    }
    return Math.abs(sum) * 0.5;
  }

  function expectStrictTileBounds(
    ops: readonly RecordedOp[],
    ox: number,
    oy: number,
    sz: number,
    label: string,
  ): void {
    const eps = 0.08;
    const transformStack: Array<readonly [number, number]> = [];
    let sx = 1;
    let sy = 1;
    for (const op of ops) {
      expect(/NaN|Infinity/i.test(op.geometry), `${label} non-finite op: ${op.geometry}`).toBe(false);
      expect(op.op === 'setLineDash', `${label} must never call setLineDash`).toBe(false);
      if (op.op === 'save') {
        transformStack.push([sx, sy]);
      } else if (op.op === 'restore') {
        const prev = transformStack.pop();
        sx = prev !== undefined ? prev[0] : 1;
        sy = prev !== undefined ? prev[1] : 1;
      } else if (op.op === 'scale') {
        const m = /^scale\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable scale`).not.toBeNull();
        if (m === null) continue;
        sx *= Number(m[1]);
        sy *= Number(m[2]);
      } else if (op.op === 'fillRect' || op.op === 'strokeRect' || op.op === 'rect') {
        const m = new RegExp(`^${op.op}\\((-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?),(-?\\d+(?:\\.\\d+)?)\\)$`).exec(
          op.geometry,
        );
        expect(m, `${label} unparseable ${op.op}: ${op.geometry}`).not.toBeNull();
        if (m === null) continue;
        const rx = Number(m[1]);
        const ry = Number(m[2]);
        const rw = Number(m[3]);
        const rh = Number(m[4]);
        expect(rx, `${label} ${op.op} x >= ox`).toBeGreaterThanOrEqual(ox - eps);
        expect(rx + rw, `${label} ${op.op} x+w <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
        expect(ry, `${label} ${op.op} y >= oy`).toBeGreaterThanOrEqual(oy - eps);
        expect(ry + rh, `${label} ${op.op} y+h <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
      } else if (op.op === 'moveTo' || op.op === 'lineTo') {
        const m = /^(?:moveTo|lineTo)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable ${op.op}: ${op.geometry}`).not.toBeNull();
        if (m === null) continue;
        const px = Number(m[1]);
        const py = Number(m[2]);
        expect(px, `${label} ${op.op} x >= ox`).toBeGreaterThanOrEqual(ox - eps);
        expect(px, `${label} ${op.op} x <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
        expect(py, `${label} ${op.op} y >= oy`).toBeGreaterThanOrEqual(oy - eps);
        expect(py, `${label} ${op.op} y <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
      } else if (op.op === 'arc') {
        const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(
          op.geometry,
        );
        expect(m, `${label} unparseable arc: ${op.geometry}`).not.toBeNull();
        if (m === null) continue;
        const acx = Number(m[1]);
        const acy = Number(m[2]);
        const ar = Number(m[3]);
        const aStart = Number(m[4]);
        const aEndRaw = Number(m[5]);
        const aEnd = aEndRaw < aStart ? aEndRaw + Math.PI * 2 : aEndRaw;
        const arx = Math.abs(ar * sx);
        const ary = Math.abs(ar * sy);
        if (Math.abs(aEnd - aStart) >= Math.PI * 1.98) {
          expect(acx - arx, `${label} full arc xMin >= ox`).toBeGreaterThanOrEqual(ox - eps);
          expect(acx + arx, `${label} full arc xMax <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
          expect(acy - ary, `${label} full arc yMin >= oy`).toBeGreaterThanOrEqual(oy - eps);
          expect(acy + ary, `${label} full arc yMax <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
        } else {
          for (let step = 0; step <= 16; step += 1) {
            const theta = aStart + ((aEnd - aStart) * step) / 16;
            const px = acx + arx * Math.cos(theta);
            const py = acy + ary * Math.sin(theta);
            expect(px, `${label} arc pt x >= ox`).toBeGreaterThanOrEqual(ox - eps);
            expect(px, `${label} arc pt x <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
            expect(py, `${label} arc pt y >= oy`).toBeGreaterThanOrEqual(oy - eps);
            expect(py, `${label} arc pt y <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
          }
        }
      }
    }

    for (const s of extractSegmentsIncludingClose(ops)) {
      const dx = s.x1 - s.x0;
      const dy = s.y1 - s.y0;
      const len = Math.hypot(dx, dy);
      if (len > 1e-6) {
        const nx = (-dy / len) * s.lineWidth * 0.5;
        const ny = (dx / len) * s.lineWidth * 0.5;
        for (const [px, py] of [
          [s.x0 + nx, s.y0 + ny],
          [s.x0 - nx, s.y0 - ny],
          [s.x1 + nx, s.y1 + ny],
          [s.x1 - nx, s.y1 - ny],
        ] as const) {
          expect(px, `${label} painted seg x >= ox`).toBeGreaterThanOrEqual(ox - eps);
          expect(px, `${label} painted seg x <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
          expect(py, `${label} painted seg y >= oy`).toBeGreaterThanOrEqual(oy - eps);
          expect(py, `${label} painted seg y <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
        }
      }
    }

    for (const a of extractStrokedArcs(ops)) {
      const aEnd = a.end < a.start ? a.end + Math.PI * 2 : a.end;
      const halfStroke = a.lineWidth * 0.5;
      for (let step = 0; step <= 16; step += 1) {
        const theta = a.start + ((aEnd - a.start) * step) / 16;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const px = a.cx + a.r * cosT;
        const py = a.cy + a.r * sinT;
        const radDx = halfStroke * Math.abs(cosT);
        const radDy = halfStroke * Math.abs(sinT);
        expect(px - radDx, `${label} painted arc xMin >= ox`).toBeGreaterThanOrEqual(ox - eps);
        expect(px + radDx, `${label} painted arc xMax <= ox+sz`).toBeLessThanOrEqual(ox + sz + eps);
        expect(py - radDy, `${label} painted arc yMin >= oy`).toBeGreaterThanOrEqual(oy - eps);
        expect(py + radDy, `${label} painted arc yMax <= oy+sz`).toBeLessThanOrEqual(oy + sz + eps);
      }
    }
  }

  function expectReliefBoxBounds(
    ops: readonly RecordedOp[],
    style: string,
    bx: number,
    by: number,
    bw: number,
    bh: number,
    label: string,
    includeStrokeWidth = false,
  ): void {
    const eps = 0.12;
    let matchedPass = false;
    let pendingPts: Array<readonly [number, number]> = [];
    let pendingSegs: Array<readonly [number, number, number, number]> = [];
    let pendingArcs: Array<{ cx: number; cy: number; r: number; start: number; end: number }> = [];
    let curPt: readonly [number, number] | null = null;
    for (const op of ops) {
      if (op.op === 'beginPath') {
        pendingPts = [];
        pendingSegs = [];
        pendingArcs = [];
        curPt = null;
      } else if (op.op === 'moveTo') {
        const m = /^moveTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          curPt = [Number(m[1]), Number(m[2])];
          pendingPts.push(curPt);
        }
      } else if (op.op === 'lineTo') {
        const m = /^lineTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          const nextPt: readonly [number, number] = [Number(m[1]), Number(m[2])];
          pendingPts.push(nextPt);
          if (curPt !== null) pendingSegs.push([curPt[0], curPt[1], nextPt[0], nextPt[1]]);
          curPt = nextPt;
        }
      } else if (op.op === 'rect') {
        const m = /^rect\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          const rx = Number(m[1]);
          const ry = Number(m[2]);
          const rw = Number(m[3]);
          const rh = Number(m[4]);
          pendingPts.push([rx, ry], [rx + rw, ry], [rx + rw, ry + rh], [rx, ry + rh]);
          pendingSegs.push(
            [rx, ry, rx + rw, ry],
            [rx + rw, ry, rx + rw, ry + rh],
            [rx + rw, ry + rh, rx, ry + rh],
            [rx, ry + rh, rx, ry],
          );
          curPt = [rx, ry];
        }
      } else if (op.op === 'arc') {
        const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(
          op.geometry,
        );
        if (m !== null) {
          pendingArcs.push({
            cx: Number(m[1]),
            cy: Number(m[2]),
            r: Number(m[3]),
            start: Number(m[4]),
            end: Number(m[5]),
          });
        }
      } else if (op.op === 'stroke' && op.style === style) {
        matchedPass = true;
        const hw = includeStrokeWidth ? (op.lineWidth ?? 1) * 0.5 : 0;
        const capExt = includeStrokeWidth && op.lineCap === 'square' ? hw : 0;
        expect(pendingPts.length + pendingArcs.length, `${label} pass must emit geometry`).toBeGreaterThan(0);
        if (includeStrokeWidth) {
          for (const [x0, y0, x1, y1] of pendingSegs) {
            const dx = x1 - x0;
            const dy = y1 - y0;
            const len = Math.hypot(dx, dy);
            if (len > 1e-6) {
              const ux = dx / len;
              const uy = dy / len;
              const ex = ux * capExt;
              const ey = uy * capExt;
              const nx = -uy * hw;
              const ny = ux * hw;
              for (const [px, py] of [
                [x0 - ex + nx, y0 - ey + ny],
                [x0 - ex - nx, y0 - ey - ny],
                [x1 + ex + nx, y1 + ey + ny],
                [x1 + ex - nx, y1 + ey - ny],
              ] as const) {
                expect(px, `${label} painted seg x=${px} >= ${bx}`).toBeGreaterThanOrEqual(bx - eps);
                expect(px, `${label} painted seg x=${px} <= ${bx + bw}`).toBeLessThanOrEqual(bx + bw + eps);
                expect(py, `${label} painted seg y=${py} >= ${by}`).toBeGreaterThanOrEqual(by - eps);
                expect(py, `${label} painted seg y=${py} <= ${by + bh}`).toBeLessThanOrEqual(by + bh + eps);
              }
            }
          }
        } else {
          for (const [px, py] of pendingPts) {
            expect(px, `${label} pt x=${px} >= ${bx}`).toBeGreaterThanOrEqual(bx - eps);
            expect(px, `${label} pt x=${px} <= ${bx + bw}`).toBeLessThanOrEqual(bx + bw + eps);
            expect(py, `${label} pt y=${py} >= ${by}`).toBeGreaterThanOrEqual(by - eps);
            expect(py, `${label} pt y=${py} <= ${by + bh}`).toBeLessThanOrEqual(by + bh + eps);
          }
        }
        for (const a of pendingArcs) {
          const endAngle = a.end < a.start ? a.end + Math.PI * 2 : a.end;
          for (let step = 0; step <= 24; step += 1) {
            const theta = a.start + ((endAngle - a.start) * step) / 24;
            const px = a.cx + a.r * Math.cos(theta);
            const py = a.cy + a.r * Math.sin(theta);
            expect(px - hw, `${label} arc x=${px - hw} >= ${bx}`).toBeGreaterThanOrEqual(bx - eps);
            expect(px + hw, `${label} arc x=${px + hw} <= ${bx + bw}`).toBeLessThanOrEqual(bx + bw + eps);
            expect(py - hw, `${label} arc y=${py - hw} >= ${by}`).toBeGreaterThanOrEqual(by - eps);
            expect(py + hw, `${label} arc y=${py + hw} <= ${by + bh}`).toBeLessThanOrEqual(by + bh + eps);
          }
        }
      }
    }
    expect(matchedPass, `${label} must emit stroke pass for ${style}`).toBe(true);
  }

  it('[Finding 2] breaks stamp-cloned 5F bell gallery corridors (>=5 distinct signatures per 8-tile H/V run), preserves seamless standing-wave seams, bounds, L<=0.022, CVD AA & zero cache churn', () => {
    const p5 = FLOOR_THEMES[5].palette;
    const size = 48;
    const chamberStyle = withAlpha(p5.crackInk, 0.48);
    const railGrooveStyle = withAlpha(p5.crackInk, 0.72);
    const guideRailStyle = withAlpha(p5.wallTrimSubtle, 0.44);
    const outerArcStyle = withAlpha(p5.crackInk, 0.6);
    const crackLipStyle = withAlpha(p5.wallTrimSubtle, 0.2);
    const crackInkStyle = withAlpha(p5.crackInk, 0.54);
    const patinaDarkStyle = withAlpha(p5.crackInk, 0.28);
    const patinaSheenStyle = withAlpha(p5.wallTrimSubtle, 0.12);
    const studCollarStyle = withAlpha(p5.crackInk, 0.5);
    const studBevelStyle = withAlpha(p5.wallTrimSubtle, 0.28);
    const studCoreStyle = withAlpha(p5.accentMid, 0.3);
    const validResonantStyles = new Set<string>([
      withAlpha(p5.wallTrimSubtle, 0.36),
      withAlpha(p5.accentBright, 0.2),
      withAlpha(PALETTE.clanEmber, 0.2),
    ]);
    const amberRgb = hexToRgb(PALETTE.amberPrimary);
    const forbiddenAmberPrefix = `rgba(${amberRgb.r}, ${amberRgb.g}, ${amberRgb.b},`;
    const echoRgb = hexToRgb(p5.accentBright);
    const echoPrefix = `rgba(${echoRgb.r}, ${echoRgb.g}, ${echoRgb.b},`;
    const allowedEchoHairline = withAlpha(p5.accentBright, 0.2);
    const washRgb = hexToRgb(p5.floorWash);
    const washPrefix = `rgba(${washRgb.r}, ${washRgb.g}, ${washRgb.b},`;
    const parseFloorWashAlpha = (style: string): number | null => {
      if (style === p5.floorWash) return 1;
      if (!style.startsWith(washPrefix)) return null;
      const m = /,\s*(-?\d+(?:\.\d+)?)\)$/.exec(style);
      return m !== null ? Number(m[1]) : null;
    };

    let observedMaxWashAlpha = 0;

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      const sigs8 = new Set<string>();
      const pureSigs8 = new Set<string>();
      const sigs16 = new Set<string>();
      const chamberABaffles8 = new Set<string>();
      const chamberBBaffles8 = new Set<string>();
      let crescentTiles16 = 0;
      let studTiles16 = 0;
      let quietNaveTiles16 = 0;
      let patinaTiles16 = 0;
      let fractureTiles16 = 0;

      let prevTrailingOuter: ParsedArc | null = null;
      let prevTrailingInner: ParsedArc | null = null;

      for (let i = 0; i < 16; i += 1) {
        const gx = horiz ? 6 + i : 3;
        const gy = horiz ? 3 : 6 + i;
        const rec = createRecordingCtx();
        const recRepeat = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[5], gx, gy, 0, 0, size, axis);
        drawThemedFloorSurface(recRepeat.ctx, FLOOR_THEMES[5], gx, gy, 0, 0, size, axis);

        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('miter');
        expect(rec.ops, `5F ${axis} corridor (${gx},${gy}) must be bit-exact deterministic`).toEqual(recRepeat.ops);
        expectStrictTileBounds(rec.ops, 0, 0, size, `5F ${axis} corridor @48px (${gx},${gy})`);

        // Forbid amberPrimary and solid accentBright.
        for (const s of rec.styles) {
          expect(s === PALETTE.amberPrimary || s.startsWith(forbiddenAmberPrefix)).toBe(false);
          expect(s === p5.accentBright).toBe(false);
          if (s.startsWith(echoPrefix)) {
            expect(s).toBe(allowedEchoHairline);
          }
        }

        const geomSig = rec.ops.map((o) => o.geometry).join('|');
        sigs16.add(geomSig);
        if (i < 8) sigs8.add(geomSig);

        const rects = extractRects(rec.ops);
        const segs = extractSegmentsIncludingClose(rec.ops);
        const arcs = extractStrokedArcs(rec.ops);
        const ellipses = extractFilledEllipses(rec.ops);
        const polys = extractFilledPolygons(rec.ops);

        // Pure stroke+feature geometry signature (excluding fillRect wash and arc style-batch splits)
        // also guarantees genuine geometric variety rather than wash/split artifacts.
        const pureGeomSig = [
          ...segs.map((s) => `S:${s.x0.toFixed(1)},${s.y0.toFixed(1)}-${s.x1.toFixed(1)},${s.y1.toFixed(1)}`),
          ...arcs.map((a) => `A:${a.cx.toFixed(1)},${a.cy.toFixed(1)},${a.r.toFixed(1)}`),
          ...ellipses.map((e) => `E:${e.cx.toFixed(1)},${e.cy.toFixed(1)},${e.rx.toFixed(1)},${e.ry.toFixed(1)}`),
          ...polys.map((pl) => `P:${pl.points.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(';')}`),
        ]
          .sort()
          .join('|');
        if (i < 8) pureSigs8.add(pureGeomSig);

        // Anti-bypass fillRect check: 1 base, 2 chambers, at most 1 nave wash (<= 0.56).
        expect(rec.counts.fillRect).toBe(rects.length);
        expect(rec.counts.strokeRect).toBe(0);
        let baseCount = 0;
        let chamberCount = 0;
        let washCount = 0;
        for (const r of rects) {
          const wa = parseFloorWashAlpha(r.style);
          if (r.style === p5.floorBase) {
            baseCount += 1;
          } else if (r.style === chamberStyle) {
            chamberCount += 1;
          } else if (wa !== null) {
            expect(wa).toBeLessThanOrEqual(0.56);
            observedMaxWashAlpha = Math.max(observedMaxWashAlpha, wa);
            washCount += 1;
          } else {
            expect.fail(`5F ${axis} corridor (${gx},${gy}) unexpected fillRect style=${r.style}`);
          }
        }
        expect(baseCount).toBe(1);
        expect(chamberCount).toBe(2);
        expect(washCount).toBeLessThanOrEqual(1);

        // Staggered outer sound-chamber baffle seams strictly inside [0..0.15] & [0.85..1.0], never entering nave.
        const baffleSegs = segs.filter((s) => {
          if (s.style !== railGrooveStyle) return false;
          return horiz ? Math.abs(s.x0 - s.x1) < 0.05 : Math.abs(s.y0 - s.y1) < 0.05;
        });
        expect(baffleSegs.length, `5F ${axis} (${gx},${gy}) must emit 2 staggered sound-chamber baffles`).toBe(2);
        const baffleAxisCoords: number[] = [];
        let baffleSide0Axis = -1;
        let baffleSide1Axis = -1;
        let baffleLineW = 1;
        for (const bs of baffleSegs) {
          baffleLineW = bs.lineWidth;
          const cMin = horiz ? Math.min(bs.y0, bs.y1) : Math.min(bs.x0, bs.x1);
          const cMax = horiz ? Math.max(bs.y0, bs.y1) : Math.max(bs.x0, bs.x1);
          const aCoord = horiz ? bs.x0 : bs.y0;
          baffleAxisCoords.push(aCoord);
          const inChamberA = cMin >= -0.05 && cMax <= size * 0.15 + 0.1;
          const inChamberB = cMin >= size * 0.85 - 0.1 && cMax <= size + 0.05;
          expect(inChamberA || inChamberB, `5F ${axis} (${gx},${gy}) baffle [${cMin}..${cMax}] escaped sound-chamber`).toBe(true);
          expect(aCoord, `5F ${axis} (${gx},${gy}) baffle along-axis >= 0.18*size`).toBeGreaterThanOrEqual(size * 0.18 - 0.1);
          expect(aCoord, `5F ${axis} (${gx},${gy}) baffle along-axis <= 0.82*size`).toBeLessThanOrEqual(size * 0.82 + 0.1);
          if (inChamberA) baffleSide0Axis = aCoord;
          else baffleSide1Axis = aCoord;
          if (i < 8) {
            if (inChamberA) chamberABaffles8.add(aCoord.toFixed(1));
            else chamberBBaffles8.add(aCoord.toFixed(1));
          }
        }
        expect(baffleSide0Axis, `5F ${axis} (${gx},${gy}) missing sound-chamber A baffle`).toBeGreaterThan(0);
        expect(baffleSide1Axis, `5F ${axis} (${gx},${gy}) missing sound-chamber B baffle`).toBeGreaterThan(0);
        const baffle0 = requireDefined(baffleAxisCoords[0], `5F ${axis} (${gx},${gy}) baffleAxisCoords[0]`);
        const baffle1 = requireDefined(baffleAxisCoords[1], `5F ${axis} (${gx},${gy}) baffleAxisCoords[1]`);
        expect(
          Math.abs(baffle0 - baffle1),
          `5F ${axis} (${gx},${gy}) opposite baffles must stay well-separated (>= 0.12*size)`,
        ).toBeGreaterThanOrEqual(size * 0.12 - 0.15);

        // Outer sound-chamber patina flecks strictly confined inside [0..0.15*size] or [0.85*size..size],
        // clear of the same-side baffle mortar seam, with consistent lower-right (+x, +y) lighting direction.
        const patinaEllipses = ellipses.filter((e) => e.style === patinaDarkStyle || e.style === patinaSheenStyle);
        let patinaSideObserved = -1;
        if (patinaEllipses.length > 0) {
          patinaTiles16 += 1;
          for (const pe of patinaEllipses) {
            const crossC = horiz ? pe.cy : pe.cx;
            const crossR = horiz ? pe.ry : pe.rx;
            const axisC = horiz ? pe.cx : pe.cy;
            const axisR = horiz ? pe.rx : pe.ry;
            const inOuterA = crossC - crossR >= -0.08 && crossC + crossR <= size * 0.15 + 0.08;
            const inOuterB = crossC - crossR >= size * 0.85 - 0.08 && crossC + crossR <= size + 0.08;
            expect(inOuterA || inOuterB, `5F ${axis} (${gx},${gy}) chamber patina escaped sound-chamber`).toBe(true);
            patinaSideObserved = inOuterA ? 0 : 1;
            const sideBaffle = inOuterA ? baffleSide0Axis : baffleSide1Axis;
            expect(
              Math.abs(axisC - sideBaffle),
              `5F ${axis} (${gx},${gy}) chamber patina must stay clear of same-side baffle seam`,
            ).toBeGreaterThan(axisR + baffleLineW * 0.5);
          }
          const darkPat = patinaEllipses.find((e) => e.style === patinaDarkStyle);
          const hiPat = patinaEllipses.find((e) => e.style === patinaSheenStyle);
          expect(darkPat, `5F ${axis} (${gx},${gy}) chamber patina missing dark base ellipse`).toBeDefined();
          expect(hiPat, `5F ${axis} (${gx},${gy}) chamber patina missing sheen ellipse`).toBeDefined();
          if (darkPat !== undefined && hiPat !== undefined) {
            expect(hiPat.cx, `5F ${axis} (${gx},${gy}) patina sheen must preserve +x lower-right global light`).toBeGreaterThan(darkPat.cx);
            expect(hiPat.cy, `5F ${axis} (${gx},${gy}) patina sheen must preserve +y lower-right global light`).toBeGreaterThan(darkPat.cy);
          }
        }

        // Outer sound-chamber hairline fracture micro-detail strictly confined inside [0..0.15*size] or [0.85*size..size],
        // clear of same-side baffle seam, never piling onto patina strip, with consistent lower-right (+x, +y) catchlight direction.
        const chamberFracSegs = segs.filter((s) => s.style === crackLipStyle || s.style === crackInkStyle);
        if (chamberFracSegs.length > 0) {
          fractureTiles16 += 1;
          let fracSideObserved = -1;
          for (const fsSeg of chamberFracSegs) {
            const cMin = (horiz ? Math.min(fsSeg.y0, fsSeg.y1) : Math.min(fsSeg.x0, fsSeg.x1)) - fsSeg.lineWidth * 0.5;
            const cMax = (horiz ? Math.max(fsSeg.y0, fsSeg.y1) : Math.max(fsSeg.x0, fsSeg.x1)) + fsSeg.lineWidth * 0.5;
            const inOuterA = cMin >= -0.08 && cMax <= size * 0.15 + 0.08;
            const inOuterB = cMin >= size * 0.85 - 0.08 && cMax <= size + 0.08;
            expect(inOuterA || inOuterB, `5F ${axis} (${gx},${gy}) chamber fracture [${cMin}..${cMax}] escaped sound-chamber`).toBe(true);
            fracSideObserved = inOuterA ? 0 : 1;
            const sideBaffle = inOuterA ? baffleSide0Axis : baffleSide1Axis;
            const aMin = horiz ? Math.min(fsSeg.x0, fsSeg.x1) : Math.min(fsSeg.y0, fsSeg.y1);
            const aMax = horiz ? Math.max(fsSeg.x0, fsSeg.x1) : Math.max(fsSeg.y0, fsSeg.y1);
            const clearsBaffle = aMax + baffleLineW * 0.5 < sideBaffle || aMin - baffleLineW * 0.5 > sideBaffle;
            expect(clearsBaffle, `5F ${axis} (${gx},${gy}) chamber fracture [${aMin}..${aMax}] must not cross baffle=${sideBaffle}`).toBe(true);
          }
          if (patinaSideObserved !== -1) {
            expect(fracSideObserved, `5F ${axis} (${gx},${gy}) fracture and patina must occupy opposite sound-chambers`).not.toBe(patinaSideObserved);
          }
          const inkSeg0 = chamberFracSegs.find((s) => s.style === crackInkStyle);
          const lipSeg0 = chamberFracSegs.find((s) => s.style === crackLipStyle);
          expect(inkSeg0, `5F ${axis} (${gx},${gy}) chamber fracture missing dark ink segment`).toBeDefined();
          expect(lipSeg0, `5F ${axis} (${gx},${gy}) chamber fracture missing catchlight lip segment`).toBeDefined();
          if (inkSeg0 !== undefined && lipSeg0 !== undefined) {
            expect(lipSeg0.x0, `5F ${axis} (${gx},${gy}) fracture lip must preserve +x lower-right global light`).toBeGreaterThan(inkSeg0.x0);
            expect(lipSeg0.y0, `5F ${axis} (${gx},${gy}) fracture lip must preserve +y lower-right global light`).toBeGreaterThan(inkSeg0.y0);
          }
        }

        // Shared-edge standing-wave continuity across adjacent corridor tiles (BOTH outer rOuter and inner rInner!).
        const outerArcs = arcs.filter((a) => a.style === outerArcStyle);
        const innerArcs = arcs.filter((a) => validResonantStyles.has(a.style));
        const edge0Outer = requireDefined(
          outerArcs.find((a) => (horiz ? Math.abs(a.cx) <= 0.1 : Math.abs(a.cy) <= 0.1)),
          `5F ${axis} (${gx},${gy}) missing leading outer standing arc`,
        );
        const edge1Outer = requireDefined(
          outerArcs.find((a) => (horiz ? Math.abs(a.cx - size) <= 0.1 : Math.abs(a.cy - size) <= 0.1)),
          `5F ${axis} (${gx},${gy}) missing trailing outer standing arc`,
        );
        const edge0Inner = requireDefined(
          innerArcs.find((a) => (horiz ? Math.abs(a.cx) <= 0.1 : Math.abs(a.cy) <= 0.1)),
          `5F ${axis} (${gx},${gy}) missing leading inner harmonic arc`,
        );
        const edge1Inner = requireDefined(
          innerArcs.find((a) => (horiz ? Math.abs(a.cx - size) <= 0.1 : Math.abs(a.cy - size) <= 0.1)),
          `5F ${axis} (${gx},${gy}) missing trailing inner harmonic arc`,
        );
        if (prevTrailingOuter !== null && prevTrailingInner !== null) {
          expect(edge0Outer.r, `5F ${axis} tile ${i - 1}->${i} shared-edge rOuter match`).toBeCloseTo(prevTrailingOuter.r, 1);
          expect(edge0Outer.style, `5F ${axis} tile ${i - 1}->${i} shared-edge outer style match`).toBe(prevTrailingOuter.style);
          expect(edge0Inner.r, `5F ${axis} tile ${i - 1}->${i} shared-edge rInner match`).toBeCloseTo(prevTrailingInner.r, 1);
          expect(edge0Inner.style, `5F ${axis} tile ${i - 1}->${i} shared-edge inner style match`).toBe(prevTrailingInner.style);
        }
        prevTrailingOuter = edge1Outer;
        prevTrailingInner = edge1Inner;

        // Central nave motif classification: paired crescents vs collared tuning stud vs quiet open nave.
        const centerCrescents = outerArcs.filter(
          (a) => Math.abs(a.cx - size * 0.5) <= 0.15 && Math.abs(a.cy - size * 0.5) <= 0.15,
        );
        const studPolys = polys.filter((pl) => pl.style === studCollarStyle || pl.style === studCoreStyle);
        expect(rec.counts.fill).toBe(patinaEllipses.length + studPolys.length);

        if (centerCrescents.length === 2) {
          crescentTiles16 += 1;
          expect(studPolys.length).toBe(0);
        } else if (studPolys.length === 2) {
          studTiles16 += 1;
          expect(centerCrescents.length).toBe(0);
          const collarFillIdx = rec.ops.findIndex((o) => o.op === 'fill' && o.style === studCollarStyle);
          const collarStrokeIdx = rec.ops.findIndex((o) => o.op === 'stroke' && o.style === studCollarStyle);
          const collarBevelIdx = rec.ops.findIndex((o) => o.op === 'stroke' && o.style === studBevelStyle);
          const coreFillIdx = rec.ops.findIndex((o) => o.op === 'fill' && o.style === studCoreStyle);
          expect(collarFillIdx).toBeGreaterThan(-1);
          expect(collarStrokeIdx).toBeGreaterThan(collarFillIdx);
          expect(collarBevelIdx).toBeGreaterThan(collarStrokeIdx);
          expect(coreFillIdx).toBeGreaterThan(collarBevelIdx);
          for (const pl of studPolys) {
            expect(polygonArea(pl.points)).toBeGreaterThan(0);
            for (const [px, py] of pl.points) {
              expect(px).toBeGreaterThanOrEqual(size * 0.38 - 0.05);
              expect(px).toBeLessThanOrEqual(size * 0.62 + 0.05);
              expect(py).toBeGreaterThanOrEqual(size * 0.38 - 0.05);
              expect(py).toBeLessThanOrEqual(size * 0.62 + 0.05);
            }
          }
        } else {
          quietNaveTiles16 += 1;
          expect(centerCrescents.length).toBe(0);
          expect(studPolys.length).toBe(0);
        }

        // Accent / highlight focal budget strictly <= 10%.
        let accentPxArea = 0;
        for (const a of innerArcs) {
          accentPxArea += a.r * (a.end - a.start) * a.lineWidth;
        }
        for (const s of segs) {
          if (s.style === guideRailStyle || s.style === studBevelStyle || s.style === crackLipStyle) {
            accentPxArea += Math.hypot(s.x1 - s.x0, s.y1 - s.y0) * s.lineWidth;
          }
        }
        for (const pl of studPolys) {
          if (pl.style === studCoreStyle) accentPxArea += polygonArea(pl.points);
        }
        for (const pe of patinaEllipses) {
          if (pe.style === patinaSheenStyle) accentPxArea += Math.PI * pe.rx * pe.ry;
        }
        expect(accentPxArea / (size * size), `5F ${axis} (${gx},${gy}) accent/highlight area <= 10%`).toBeLessThanOrEqual(0.1);
      }

      // Variety & richness thresholds (pre-fix yields <= 2 distinct signatures -> RED!).
      expect(sigs8.size, `5F ${axis} 8-tile corridor must yield >= 5 distinct geometry signatures (got ${sigs8.size})`).toBeGreaterThanOrEqual(5);
      expect(pureSigs8.size, `5F ${axis} 8-tile corridor pure stroke+feature geometry must yield >= 5 distinct signatures (got ${pureSigs8.size})`).toBeGreaterThanOrEqual(5);
      expect(sigs16.size, `5F ${axis} 16-tile corridor must yield >= 10 distinct geometry signatures (got ${sigs16.size})`).toBeGreaterThanOrEqual(10);
      expect(chamberABaffles8.size, `5F ${axis} chamber A baffles must vary across 8 tiles`).toBeGreaterThanOrEqual(5);
      expect(chamberBBaffles8.size, `5F ${axis} chamber B baffles must vary across 8 tiles`).toBeGreaterThanOrEqual(5);
      expect(crescentTiles16, `5F ${axis} 16-tile corridor must exercise crescent center motif`).toBeGreaterThanOrEqual(2);
      expect(studTiles16, `5F ${axis} 16-tile corridor must exercise collared tuning-stud center motif`).toBeGreaterThanOrEqual(2);
      expect(quietNaveTiles16, `5F ${axis} 16-tile corridor must exercise quiet open nave motif`).toBeGreaterThanOrEqual(2);
      expect(patinaTiles16, `5F ${axis} 16-tile corridor must exercise outer sound-chamber patina`).toBeGreaterThanOrEqual(2);
      expect(fractureTiles16, `5F ${axis} 16-tile corridor must exercise outer sound-chamber fractures`).toBeGreaterThanOrEqual(2);
    }

    // Luminance (L <= 0.022) + Normal & Machado P/D/T CVD (>= 4.5:1) against all foreground tokens & 11 room markers.
    expect(observedMaxWashAlpha).toBeGreaterThan(0);
    const worstNaveRgb = blendHex(p5.floorWash, p5.floorBase, observedMaxWashAlpha);
    const worstNaveLum = rgbLuminance(worstNaveRgb.r, worstNaveRgb.g, worstNaveRgb.b);
    expect(worstNaveLum, `5F corridor worst nave L=${worstNaveLum.toFixed(4)} <= 0.022`).toBeLessThanOrEqual(0.022);
    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;
    const allElevenRoomMarkers: Readonly<Record<Exclude<RoomMarker, 'none'>, string>> = {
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
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ...Object.entries(allElevenRoomMarkers).map(([k, v]) => [`marker:${k}`, v] as const),
    ];
    for (const [fgLabel, fgHex] of allTokens) {
      const fgRgb = hexToRgb(fgHex);
      expect(lumContrastRatio(rgbLuminance(fgRgb.r, fgRgb.g, fgRgb.b), worstNaveLum), `5F corridor vs ${fgLabel} [Normal]`).toBeGreaterThanOrEqual(4.5);
      for (const [modeName, matrix] of cvdModes) {
        expect(
          lumContrastRatio(
            simulatedLuminanceRgb(fgRgb.r, fgRgb.g, fgRgb.b, matrix),
            simulatedLuminanceRgb(worstNaveRgb.r, worstNaveRgb.g, worstNaveRgb.b, matrix),
          ),
          `5F corridor vs ${fgLabel} [${modeName}]`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }

    // Size-gating check below 12px (8, 10, 11px): omit center motif & outer-chamber micro-details,
    // and at 12px/16px verify collared tuning stud clears shared-edge standing-wave outer arcs cleanly.
    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      for (const subSz of [8, 10, 11] as const) {
        for (let i = 0; i < 16; i += 1) {
          const gx = horiz ? 6 + i : 3;
          const gy = horiz ? 3 : 6 + i;
          const rec = createRecordingCtx();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[5], gx, gy, 0, 0, subSz, axis);
          expect(rec.counts.fill, `5F ${axis} @${subSz}px (${gx},${gy}) must omit patina & stud fills`).toBe(0);
          expect(rec.styles.includes(crackLipStyle), `5F ${axis} @${subSz}px (${gx},${gy}) must omit chamber fracture lip`).toBe(false);
          expect(rec.styles.includes(studBevelStyle), `5F ${axis} @${subSz}px (${gx},${gy}) must omit stud bevel`).toBe(false);
          const outerArcsSub = extractStrokedArcs(rec.ops).filter((a) => a.style === outerArcStyle);
          expect(outerArcsSub.length, `5F ${axis} @${subSz}px (${gx},${gy}) must emit only 2 edge standing arcs`).toBe(2);
        }
      }
      for (const compactSz of [12, 16] as const) {
        let verifiedStudClearance = 0;
        for (let i = 0; i < 16; i += 1) {
          const gx = horiz ? 6 + i : 3;
          const gy = horiz ? 3 : 6 + i;
          const rec = createRecordingCtx();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[5], gx, gy, 0, 0, compactSz, axis);
          expectStrictTileBounds(rec.ops, 0, 0, compactSz, `5F ${axis} compact @${compactSz}px (${gx},${gy})`);
          const studPolysC = extractFilledPolygons(rec.ops).filter((pl) => pl.style === studCollarStyle);
          if (studPolysC.length > 0) {
            verifiedStudClearance += 1;
            const collarSegsC = extractSegmentsIncludingClose(rec.ops).filter((s) => s.style === studCollarStyle);
            const outerArcsC = extractStrokedArcs(rec.ops).filter((a) => a.style === outerArcStyle);
            expect(outerArcsC.length).toBe(2);
            for (const a of outerArcsC) {
              const arcOuterR = a.r + a.lineWidth * 0.5;
              for (const cs of collarSegsC) {
                const halfW = cs.lineWidth * 0.5;
                for (const [vx, vy] of [
                  [cs.x0, cs.y0],
                  [cs.x1, cs.y1],
                ] as const) {
                  expect(
                    Math.hypot(vx - a.cx, vy - a.cy) - arcOuterR - halfW * Math.SQRT2,
                    `5F ${axis} @${compactSz}px (${gx},${gy}) stud clears outer standing arc`,
                  ).toBeGreaterThan(0.2);
                }
              }
            }
          }
        }
        expect(verifiedStudClearance, `5F ${axis} @${compactSz}px must verify stud clearance on >=2 tiles`).toBeGreaterThanOrEqual(2);
      }
    }

    // Multi-size safety across 0.25..96px, negative coords/origins, and polluted lineCap/lineJoin parity.
    for (const axis of ['horizontal', 'vertical'] as const) {
      for (const sz of [0.25, 0.5, 1, 4, 8, 10, 11, 12, 16, 48, 64, 96] as const) {
        for (const [gx, gy, ox, oy] of [
          [7, 3, 0, 0],
          [-5, -9, -96, -144],
        ] as const) {
          const recA = createRecordingCtx();
          const recB = createRecordingCtx();
          recA.ctx.lineCap = 'round';
          recA.ctx.lineJoin = 'bevel';
          recB.ctx.lineCap = 'square';
          recB.ctx.lineJoin = 'round';
          drawThemedFloorSurface(recA.ctx, FLOOR_THEMES[5], gx, gy, ox, oy, sz, axis);
          drawThemedFloorSurface(recB.ctx, FLOOR_THEMES[5], gx, gy, ox, oy, sz, axis);
          expect(recA.getSaveDepth()).toBe(0);
          expect(recB.getSaveDepth()).toBe(0);
          expect(recA.ctx.lineCap).toBe('butt');
          expect(recA.ctx.lineJoin).toBe('miter');
          expect(recA.ops, `5F ${axis} @${sz}px (${gx},${gy}) polluted parity`).toEqual(recB.ops);
          expectStrictTileBounds(recA.ops, ox, oy, sz, `5F ${axis} @${sz}px (${gx},${gy})@(${ox},${oy})`);
        }
      }
    }

    // Zero WITH_ALPHA_CACHE churn across two distant 100-tile 5F corridor windows.
    const win1Rgba = new Set<string>();
    const win2Rgba = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      for (const axis of ['horizontal', 'vertical'] as const) {
        const r1 = createRecordingCtx();
        drawThemedFloorSurface(r1.ctx, FLOOR_THEMES[5], i, 3, 0, 0, 48, axis);
        for (const t of extractUniqueRgba(r1.styles)) win1Rgba.add(t);
        const r2 = createRecordingCtx();
        drawThemedFloorSurface(r2.ctx, FLOOR_THEMES[5], 200 + i, 50, 0, 0, 48, axis);
        for (const t of extractUniqueRgba(r2.styles)) win2Rgba.add(t);
      }
    }
    expect(win1Rgba.size, `5F corridor finite rgba set (got ${win1Rgba.size})`).toBeLessThanOrEqual(18);
    expect(Array.from(win2Rgba).sort()).toEqual(Array.from(win1Rgba).sort());

    // Static source hygiene for drawBellGalleryCorridor.
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    const start = themesSrc.indexOf('function drawBellGalleryCorridor(');
    expect(start).toBeGreaterThan(-1);
    const end = themesSrc.indexOf('\n}\n', start + 1);
    expect(end).toBeGreaterThan(start);
    const body = themesSrc.slice(start, end + 2);
    expect(body, 'drawBellGalleryCorridor must actively consume nextTileRng()').toContain('nextTileRng(');
    expect(body).not.toContain('`');
    expect(body).not.toContain('=>');
    expect(body).not.toContain('new ');
    expect(body).not.toContain('Array(');
    expect(body).not.toContain('.push(');
    expect(body).not.toContain('.map(');
    expect(body).not.toContain('.filter(');
    expect(body).not.toContain('setLineDash');
    expect(body).not.toContain('Math.random');
    expect(body).not.toContain('accentBright');
    expect(body).not.toContain('amberPrimary');
  });

  it('[Finding 3] distinguishes variant=0 vs variant=1 on 3F (seal_grid) and 5F (bell_arc) wall coping cap reliefs, preserves variant=0 intact, maintains positive internal clearances, and stays strictly inside [rx,rx+rw]x[ry,ry+rh] across 12..64px & extreme aspect ratios', () => {
    const testCases: readonly { readonly label: string; readonly sz: number; readonly capH: number; readonly scale: number }[] = [
      { label: '12px', sz: 12, capH: 12 * 0.68, scale: 12 / 48 },
      { label: '16px', sz: 16, capH: 16 * 0.68, scale: 16 / 48 },
      { label: '32px', sz: 32, capH: 32 * 0.68, scale: 32 / 48 },
      { label: '48px', sz: 48, capH: 48 * 0.68, scale: 1 },
      { label: '64px', sz: 64, capH: 64 * 0.68, scale: 64 / 48 },
      { label: 'min-thresh(6x4)', sz: 6.01 / 0.68, capH: 4.01 / 0.56, scale: 10 / 48 },
      { label: 'wide(40x4)', sz: 40.01 / 0.68, capH: 4.01 / 0.56, scale: 1 },
      { label: 'tall(6x40)', sz: 6.01 / 0.68, capH: 40.01 / 0.56, scale: 1 },
    ];
    const testOrigins: readonly (readonly [number, number])[] = [
      [0, 0],
      [-48, -32],
    ];

    for (const floor of [3, 5] as const) {
      const theme = FLOOR_THEMES[floor];
      const p = theme.palette;
      const highlightStyle = withAlpha(p.wallTrimStrong, 0.3);
      const shadowStyle = withAlpha(p.wallShadowInk, 0.72);

      for (const tc of testCases) {
        const { label, sz, capH, scale } = tc;
        const padX = sz * 0.16;
        const padY = capH * 0.22;
        const rw = sz - padX * 2;
        const rh = capH - padY * 2;
        const grooveW = Math.max(0.9, 1.05 * scale);
        const offset = 0.8 * scale;

        for (const [ox, oy] of testOrigins) {
          const rx = ox + padX;
          const ry = oy + padY;

          const rec0 = createRecordingCtx();
          const rec0Repeat = createRecordingCtx();
          const rec1 = createRecordingCtx();
          const rec1Repeat = createRecordingCtx();
          rec0.ctx.lineCap = 'round';
          rec0.ctx.lineJoin = 'bevel';
          rec1.ctx.lineCap = 'round';
          rec1.ctx.lineJoin = 'bevel';

          drawThemedWallCapRelief(rec0.ctx, theme, ox, oy, sz, capH, scale, 0);
          drawThemedWallCapRelief(rec0Repeat.ctx, theme, ox, oy, sz, capH, scale, 0);
          drawThemedWallCapRelief(rec1.ctx, theme, ox, oy, sz, capH, scale, 1);
          drawThemedWallCapRelief(rec1Repeat.ctx, theme, ox, oy, sz, capH, scale, 1);

          // Determinism, balanced saveDepth, lineCap/lineJoin restoration, zero setLineDash.
          expect(rec0.getSaveDepth()).toBe(0);
          expect(rec1.getSaveDepth()).toBe(0);
          expect(rec0.ctx.lineCap).toBe('round');
          expect(rec0.ctx.lineJoin).toBe('bevel');
          expect(rec1.ctx.lineCap).toBe('round');
          expect(rec1.ctx.lineJoin).toBe('bevel');
          expect(rec0.ops).toEqual(rec0Repeat.ops);
          expect(rec1.ops).toEqual(rec1Repeat.ops);
          expect(rec0.ops.some((o) => o.op === 'setLineDash')).toBe(false);
          expect(rec1.ops.some((o) => o.op === 'setLineDash')).toBe(false);

          // Exact relief stroke styles preserved (zero extra WITH_ALPHA_CACHE keys).
          expect(rec0.styles).toEqual([highlightStyle, shadowStyle]);
          expect(rec1.styles).toEqual([highlightStyle, shadowStyle]);

          // Pure-geometry distinctness between variant=0 and variant=1 (pre-fix 100% identical -> RED!).
          const geom0 = rec0.ops.map((o) => o.geometry).join('|');
          const geom1 = rec1.ops.map((o) => o.geometry).join('|');
          expect(geom1, `${floor}F (${theme.motif}) @${label} variant=1 must differ from variant=0`).not.toBe(geom0);

          // Strict centerline containment inside [rx, rx+rw] x [ry, ry+rh] for base groove pass
          // and [rx+offset, rx+rw+offset] x [ry+offset, ry+rh+offset] for highlight pass,
          // PLUS painted stroke bounds (with grooveW/2 & square caps) strictly inside coping cap [ox..ox+sz, oy..oy+capH].
          for (const [vLabel, ops] of [
            ['v0', rec0.ops],
            ['v1', rec1.ops],
          ] as const) {
            expectReliefBoxBounds(
              ops,
              shadowStyle,
              rx,
              ry,
              rw,
              rh,
              `${floor}F ${theme.motif} ${vLabel} @${label} base`,
            );
            expectReliefBoxBounds(
              ops,
              highlightStyle,
              rx + offset,
              ry + offset,
              rw,
              rh,
              `${floor}F ${theme.motif} ${vLabel} @${label} highlight`,
            );
            expectReliefBoxBounds(
              ops,
              shadowStyle,
              ox,
              oy,
              sz,
              capH,
              `${floor}F ${theme.motif} ${vLabel} @${label} painted-base-in-cap`,
              true,
            );
            expectReliefBoxBounds(
              ops,
              highlightStyle,
              ox,
              oy,
              sz,
              capH,
              `${floor}F ${theme.motif} ${vLabel} @${label} painted-highlight-in-cap`,
              true,
            );
          }

          // Structural checks & positive internal painted clearances (zero self-overlap even at 12px & 6x4 threshold):
          if (floor === 3) {
            // 3F variant=0: exact concentric double-square cartouche (2 rects per pass = 4 rect ops total).
            const v0Rects = rec0.ops.filter((o) => o.op === 'rect');
            expect(v0Rects.length, `3F seal_grid v0 @${label} must emit concentric double-square rects`).toBe(4);
            // 3F variant=1: strictly orthogonal temple-seal corner-stamp + cross (zero diagonals, positive internal gaps).
            const v1Segs = extractSegmentsIncludingClose(rec1.ops).filter((s) => s.style === shadowStyle);
            expect(v1Segs.length, `3F seal_grid v1 @${label} must emit 10 stepped corner + cross segments`).toBe(10);
            for (const s of v1Segs) {
              const isOrtho = Math.abs(s.x1 - s.x0) < 0.05 || Math.abs(s.y1 - s.y0) < 0.05;
              expect(isOrtho, `3F seal_grid v1 @${label} segment must stay strictly orthogonal`).toBe(true);
            }
            const leftVerts = v1Segs
              .filter((s) => Math.abs(s.x0 - rx) <= 0.15 && Math.abs(s.x1 - rx) <= 0.15)
              .sort((a, b) => Math.min(a.y0, a.y1) - Math.min(b.y0, b.y1));
            expect(leftVerts.length, `3F seal_grid v1 @${label} must have top & bottom left corner brackets`).toBe(2);
            const leftVertTop = requireDefined(leftVerts[0], `3F seal_grid v1 @${label} leftVerts[0]`);
            const leftVertBot = requireDefined(leftVerts[1], `3F seal_grid v1 @${label} leftVerts[1]`);
            const vertGap = Math.min(leftVertBot.y0, leftVertBot.y1) - Math.max(leftVertTop.y0, leftVertTop.y1) - grooveW;
            expect(vertGap, `3F seal_grid v1 @${label} corner bracket vertical gap > 0 (got ${vertGap.toFixed(2)})`).toBeGreaterThan(0);

            const crossVert = requireDefined(
              v1Segs.find((s) => Math.abs(s.x0 - (rx + rw * 0.5)) <= 0.15 && Math.abs(s.x0 - s.x1) < 0.05),
              `3F seal_grid v1 @${label} missing vertical center cross bar`,
            );
            const crossHoriz = requireDefined(
              v1Segs.find((s) => Math.abs(s.y0 - (ry + rh * 0.5)) <= 0.15 && Math.abs(s.y0 - s.y1) < 0.05),
              `3F seal_grid v1 @${label} missing horizontal center cross bar`,
            );
            expect(
              Math.min(crossVert.y0, crossVert.y1) - ry - grooveW,
              `3F seal_grid v1 @${label} center cross clears top bracket bar`,
            ).toBeGreaterThan(0);
            expect(
              Math.min(crossHoriz.x0, crossHoriz.x1) - rx - grooveW,
              `3F seal_grid v1 @${label} center cross clears left bracket bar`,
            ).toBeGreaterThan(0);
          } else {
            // 5F variant=0: single vaulted bell-arch + vertical central clapper per pass.
            const v0Arcs = extractStrokedArcs(rec0.ops).filter((a) => a.style === shadowStyle);
            const v0Segs = extractSegmentsIncludingClose(rec0.ops).filter((s) => s.style === shadowStyle);
            expect(v0Arcs.length, `5F bell_arc v0 @${label} base pass must emit 1 bell dome arc`).toBe(1);
            expect(v0Segs.length, `5F bell_arc v0 @${label} base pass must emit 1 hanging clapper`).toBe(1);
            // 5F variant=1: twin concentric acoustic arches (2 arcs with matching moveTo) + 2 flanking chime ribs.
            const v1Arcs = extractStrokedArcs(rec1.ops)
              .filter((a) => a.style === shadowStyle)
              .sort((a, b) => b.r - a.r);
            const v1Segs = extractSegmentsIncludingClose(rec1.ops)
              .filter((s) => s.style === shadowStyle)
              .sort((a, b) => a.x0 - b.x0);
            expect(v1Arcs.length, `5F bell_arc v1 @${label} base pass must emit 2 nested acoustic arches`).toBe(2);
            expect(v1Segs.length, `5F bell_arc v1 @${label} base pass must emit 2 flanking chime ribs`).toBe(2);
            for (const a of v1Arcs) {
              const prevMoveTo = requireDefined(
                a.prevMoveTo,
                `5F bell_arc v1 @${label} arc must have matching moveTo (zero stray chord)`,
              );
              const startX = a.cx + a.r * Math.cos(a.start);
              const startY = a.cy + a.r * Math.sin(a.start);
              expect(Math.abs(prevMoveTo[0] - startX)).toBeLessThanOrEqual(0.15);
              expect(Math.abs(prevMoveTo[1] - startY)).toBeLessThanOrEqual(0.15);
            }
            const outerArch = requireDefined(v1Arcs[0], `5F bell_arc v1 @${label} outerArch`);
            const innerArch = requireDefined(v1Arcs[1], `5F bell_arc v1 @${label} innerArch`);
            const leftRib = requireDefined(v1Segs[0], `5F bell_arc v1 @${label} leftRib`);
            const rightRib = requireDefined(v1Segs[1], `5F bell_arc v1 @${label} rightRib`);
            const ribToArchGap = outerArch.cx - outerArch.r - leftRib.x0 - grooveW;
            const rightRibToArchGap = rightRib.x0 - (outerArch.cx + outerArch.r) - grooveW;
            const archToArchGap = outerArch.r - innerArch.r - grooveW;
            const innerHoleW = innerArch.r * 2 - grooveW;
            expect(ribToArchGap, `5F bell_arc v1 @${label} rib-to-outer-arch clearance > 0 (got ${ribToArchGap.toFixed(3)})`).toBeGreaterThan(0);
            expect(rightRibToArchGap, `5F bell_arc v1 @${label} right-rib-to-outer-arch clearance > 0 (got ${rightRibToArchGap.toFixed(3)})`).toBeGreaterThan(0);
            expect(archToArchGap, `5F bell_arc v1 @${label} outer-to-inner-arch clearance > 0 (got ${archToArchGap.toFixed(3)})`).toBeGreaterThan(0);
            expect(innerHoleW, `5F bell_arc v1 @${label} inner arch opening > 0 (got ${innerHoleW.toFixed(3)})`).toBeGreaterThan(0);
            if (sz >= 12 && rw >= 8) {
              expect(ribToArchGap, `5F bell_arc v1 @${label} rib-to-outer-arch clearly separated`).toBeGreaterThan(0.4);
              expect(rightRibToArchGap, `5F bell_arc v1 @${label} right-rib-to-outer-arch clearly separated`).toBeGreaterThan(0.4);
              expect(archToArchGap, `5F bell_arc v1 @${label} outer-to-inner-arch clearly separated`).toBeGreaterThan(0.4);
              expect(innerHoleW, `5F bell_arc v1 @${label} inner arch opening clearly separated`).toBeGreaterThan(0.5);
            }
          }
        }
      }

      // Non-binary variant inputs (-1, 2, NaN) resolve deterministically to variant=1 with zero NaN/throw.
      const refV1 = createRecordingCtx();
      drawThemedWallCapRelief(refV1.ctx, theme, 0, 0, 48, 48 * 0.68, 1, 1);
      for (const nonBinaryVariant of [-1, 2, Number.NaN] as const) {
        const nbRec = createRecordingCtx();
        drawThemedWallCapRelief(nbRec.ctx, theme, 0, 0, 48, 48 * 0.68, 1, nonBinaryVariant);
        expect(nbRec.getSaveDepth()).toBe(0);
        expect(nbRec.ops, `${floor}F non-binary variant=${nonBinaryVariant} resolves deterministically to v1`).toEqual(refV1.ops);
      }
    }

    // All 8 themed wall cap reliefs across Floors 2..5 x variant {0, 1} must be mutually distinct in 1-bit grayscale!
    const allEightReliefGeoms = new Set<string>();
    for (const floor of [2, 3, 4, 5] as const) {
      for (const variant of [0, 1] as const) {
        const rec = createRecordingCtx();
        drawThemedWallCapRelief(rec.ctx, FLOOR_THEMES[floor], 0, 0, 48, 32, 1, variant);
        allEightReliefGeoms.add(rec.ops.map((o) => o.geometry).join('|'));
      }
    }
    expect(allEightReliefGeoms.size, 'Floors 2-5 x variant {0,1} must yield 8 mutually distinct relief geometries').toBe(8);

    // Wall-tile integration check: across 24 real wall tiles on 3F & 5F via drawDungeonTile,
    // BOTH variant=0 and variant=1 carved cap reliefs appear!
    for (const floor of [3, 5] as const) {
      const theme = FLOOR_THEMES[floor];
      const shadowStyle = withAlpha(theme.palette.wallShadowInk, 0.72);
      const ref0 = createRecordingCtx();
      const ref1 = createRecordingCtx();
      const capH48 = 48 * 0.68;
      drawThemedWallCapRelief(ref0.ctx, theme, 0, 0, 48, capH48, 1, 0);
      drawThemedWallCapRelief(ref1.ctx, theme, 0, 0, 48, capH48, 1, 1);
      const extractShadowPassSig = (ops: readonly RecordedOp[]): string | null => {
        let cur: string[] = [];
        for (const op of ops) {
          if (op.op === 'beginPath') cur = [];
          else if (op.op === 'stroke') {
            if (op.style === shadowStyle) return cur.join('|');
          } else {
            cur.push(op.geometry);
          }
        }
        return null;
      };
      const sig0 = extractShadowPassSig(ref0.ops);
      const sig1 = extractShadowPassSig(ref1.ops);
      expect(sig0).not.toBeNull();
      expect(sig1).not.toBeNull();
      expect(sig1).not.toBe(sig0);

      let sawV0Walls = 0;
      let sawV1Walls = 0;
      for (let gx = 0; gx < 24; gx += 1) {
        const wRec = createRecordingCtx();
        drawDungeonTile(
          wRec.ctx,
          { floor, gridX: gx, gridY: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
          0,
          0,
          48,
          0,
        );
        expect(wRec.getSaveDepth()).toBe(0);
        const wSig = extractShadowPassSig(wRec.ops);
        if (wSig === sig0) sawV0Walls += 1;
        else if (wSig === sig1) sawV1Walls += 1;
      }
      expect(sawV0Walls, `${floor}F real walls must exercise variant=0 cap relief`).toBeGreaterThanOrEqual(2);
      expect(sawV1Walls, `${floor}F real walls must exercise variant=1 cap relief`).toBeGreaterThanOrEqual(2);
    }

    // Degenerate / tiny coping cap inputs safely no-op for variant=1 as well as variant=0.
    for (const floor of [3, 5] as const) {
      for (const variant of [0, 1] as const) {
        for (const [sz, capH, scale] of [
          [0, 32, 1],
          [48, 0, 1],
          [48, 32, 0],
          [8, 5, 8 / 48], // rw = 5.44 < 6, rh = 2.8 < 4
          [Number.NaN, 32, 1],
        ] as const) {
          const degRec = createRecordingCtx();
          drawThemedWallCapRelief(degRec.ctx, FLOOR_THEMES[floor], 0, 0, sz, capH, scale, variant);
          expect(degRec.ops.length).toBe(0);
          expect(degRec.getSaveDepth()).toBe(0);
        }
      }
    }

    // Static source hygiene for traceThemedWallCapReliefPath.
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    const fnStart = themesSrc.indexOf('function traceThemedWallCapReliefPath(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = themesSrc.indexOf('\n}\n', fnStart + 1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = themesSrc.slice(fnStart, fnEnd + 2);
    expect(fnBody).not.toContain('`');
    expect(fnBody).not.toContain('=>');
    expect(fnBody).not.toContain('new ');
    expect(fnBody).not.toContain('setLineDash');
  });
});

// =============================================================================
// 13. Track T: 2F 残碑回廊 (Stele Cloister) Recessed Inlaid Stele-Tablet Anchor
// =============================================================================

describe('2F 残碑回廊 (stele_slab): recessed inlaid stele-tablet room anchors, variants, clearances, bounds & corridor isolation', () => {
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

  function segmentDistance(a: PaintedSeg, b: PaintedSeg): number {
    const ptSegDist = (px: number, py: number, x0: number, y0: number, x1: number, y1: number): number => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const l2 = dx * dx + dy * dy;
      if (l2 < 1e-12) return Math.hypot(px - x0, py - y0);
      const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / l2));
      return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
    };
    const cross = (ux: number, uy: number, vx: number, vy: number): number => ux * vy - uy * vx;
    const d1 = cross(b.x1 - b.x0, b.y1 - b.y0, a.x0 - b.x0, a.y0 - b.y0);
    const d2 = cross(b.x1 - b.x0, b.y1 - b.y0, a.x1 - b.x0, a.y1 - b.y0);
    const d3 = cross(a.x1 - a.x0, a.y1 - a.y0, b.x0 - a.x0, b.y0 - a.y0);
    const d4 = cross(a.x1 - a.x0, a.y1 - a.y0, b.x1 - a.x0, b.y1 - a.y0);
    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
      return 0;
    }
    return Math.min(
      ptSegDist(a.x0, a.y0, b.x0, b.y0, b.x1, b.y1),
      ptSegDist(a.x1, a.y1, b.x0, b.y0, b.x1, b.y1),
      ptSegDist(b.x0, b.y0, a.x0, a.y0, a.x1, a.y1),
      ptSegDist(b.x1, b.y1, a.x0, a.y0, a.x1, a.y1),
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

  function assertStrictTileBoundsNoBang(
    ops: readonly RecordedOp[],
    ox: number,
    oy: number,
    sz: number,
    label: string,
  ): void {
    const eps = 0.08;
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
        if (prev !== undefined) {
          sx = prev[0];
          sy = prev[1];
        } else {
          sx = 1;
          sy = 1;
        }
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

    // Also enforce painted stroke extents (centerline +- lineWidth/2 & round caps) stay inside [ox..ox+sz, oy..oy+sz].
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
        expect(px, `${label} painted seg x >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
        expect(px, `${label} painted seg x <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
        expect(py, `${label} painted seg y >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
        expect(py, `${label} painted seg y <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
      }
    }
  }

  function extractFilledPathSignatures(ops: readonly RecordedOp[], targetStyle: string): string[] {
    const sigs: string[] = [];
    let currentPath: string[] = [];
    for (const op of ops) {
      if (op.op === 'beginPath') {
        currentPath = [];
      } else if (op.op === 'moveTo' || op.op === 'lineTo' || op.op === 'closePath' || op.op === 'rect') {
        currentPath.push(op.geometry);
      } else if (op.op === 'fill' && op.style === targetStyle) {
        sigs.push(currentPath.join('|'));
      }
    }
    return sigs;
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

  it('renders recessed inlaid stele-tablet anchors across 20%-38% of an 8x8 2F room grid with zero cardinal crowding, >=2 architectural variants, focal restraint, and strict contrast safety', () => {
    const p2 = FLOOR_THEMES[2].palette;
    const size = 48;
    const gridW = 8;
    const gridH = 8;

    const mortiseRimStyle = withAlpha(p2.wallTrimStrong, 0.26);
    const mortisePitStyle = withAlpha(p2.abyssBg, 0.74);
    const mortiseBorderStyle = withAlpha(p2.crackInk, 0.78);
    const plaquePrimaryFillStyle = withAlpha(p2.floorWash, 0.84);
    const plaqueShardFillStyle = withAlpha(p2.floorWash, 0.64);
    const plaqueBevelStyle = withAlpha(p2.wallTrimSubtle, 0.6);
    const plaqueOutlineStyle = withAlpha(p2.abyssBg, 0.8);
    const plaqueInscribeLightStyle = withAlpha(p2.wallTrimStrong, 0.32);
    const plaqueInscribeDarkStyle = withAlpha(p2.abyssBg, 0.78);

    const hasPlaqueGrid: boolean[][] = Array.from({ length: gridH }, () => Array<boolean>(gridW).fill(false));
    const plaqueVariantSigs = new Set<string>();
    let plaqueCount = 0;
    let plainCount = 0;
    let uprightCrownCount = 0;
    let cleavedFragmentCount = 0;

    for (let gy = 0; gy < gridH; gy += 1) {
      const row = hasPlaqueGrid[gy];
      expect(row).toBeDefined();
      for (let gx = 0; gx < gridW; gx += 1) {
        const rec = createRecordingCtx();
        const recRepeat = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, size, 'none');
        drawThemedFloorSurface(recRepeat.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, size, 'none');

        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('miter');
        expect(rec.ops, `2F room (${gx},${gy}) must be 100% deterministic`).toEqual(recRepeat.ops);
        assertStrictTileBoundsNoBang(rec.ops, 0, 0, size, `2F room @48px (${gx},${gy})`);

        const primaryTabletPolys = extractFilledPathSignatures(rec.ops, plaquePrimaryFillStyle);
        const isPlaque = primaryTabletPolys.length > 0;
        if (row !== undefined) {
          row[gx] = isPlaque;
        }

        if (isPlaque) {
          plaqueCount += 1;
          // Every recessed stele plaque tile must sit in a recessed mortise bed with catchlight rim,
          // incised border, raised bevel, incised tablet outline, and carved interior inscription grooves.
          expect(rec.styles.includes(mortisePitStyle), `2F plaque (${gx},${gy}) missing recessed mortise pit fill`).toBe(true);
          expect(rec.styles.includes(mortiseRimStyle), `2F plaque (${gx},${gy}) missing mortise rim catchlight`).toBe(true);
          expect(rec.styles.includes(mortiseBorderStyle), `2F plaque (${gx},${gy}) missing mortise border groove`).toBe(true);
          expect(rec.styles.includes(plaqueBevelStyle), `2F plaque (${gx},${gy}) missing top-left limestone bevel`).toBe(true);
          expect(rec.styles.includes(plaqueOutlineStyle), `2F plaque (${gx},${gy}) missing incised stele outline`).toBe(true);
          expect(rec.styles.includes(plaqueInscribeLightStyle), `2F plaque (${gx},${gy}) missing inscription catchlight`).toBe(true);
          expect(rec.styles.includes(plaqueInscribeDarkStyle), `2F plaque (${gx},${gy}) missing inscription groove`).toBe(true);

          // Plaque bright highlight strokes (mortise rim + carved inscription lips) must stay <= 8% of tile area
          // so floor plaques stay subtle architectural masonry beneath player tokens and centered room markers.
          const plaqueLightSegs = extractPaintedSegments(rec.ops).filter(
            (s) => s.style === mortiseRimStyle || s.style === plaqueInscribeLightStyle,
          );
          let plaqueHighlightArea = 0;
          for (const s of plaqueLightSegs) {
            plaqueHighlightArea += Math.hypot(s.x1 - s.x0, s.y1 - s.y0) * s.lineWidth;
          }
          expect(
            plaqueHighlightArea / (size * size),
            `2F plaque (${gx},${gy}) bright highlight area <= 8%`,
          ).toBeLessThanOrEqual(0.08);

          const shardPolys = extractFilledPathSignatures(rec.ops, plaqueShardFillStyle);
          const combinedSilhouette = `${primaryTabletPolys.join('||')}##${shardPolys.join('||')}`;
          plaqueVariantSigs.add(combinedSilhouette);

          if (shardPolys.length > 0) {
            cleavedFragmentCount += 1;
          } else {
            uprightCrownCount += 1;
            // Upright notched-crown stele must trace an 8-vertex closed crown silhouette (1 moveTo + 7 lineTo + closePath).
            const poly = primaryTabletPolys[0] ?? '';
            const lineToMatches = poly.match(/lineTo\(/g);
            expect(lineToMatches?.length ?? 0, `2F upright crown stele (${gx},${gy}) vertex count`).toBeGreaterThanOrEqual(7);
          }
        } else {
          plainCount += 1;
          expect(rec.styles.includes(mortiseRimStyle), `2F plain tile (${gx},${gy}) must not draw plaque rim`).toBe(false);
          expect(rec.styles.includes(plaqueShardFillStyle), `2F plain tile (${gx},${gy}) must not draw cleaved shard`).toBe(false);
        }
      }
    }

    const hitRate = plaqueCount / (gridW * gridH);
    expect(hitRate, `2F 8x8 plaque hit rate ${(hitRate * 100).toFixed(1)}% must be >= 20%`).toBeGreaterThanOrEqual(0.2);
    expect(hitRate, `2F 8x8 plaque hit rate ${(hitRate * 100).toFixed(1)}% must be <= 38%`).toBeLessThanOrEqual(0.38);
    expect(plainCount, '2F 8x8 grid must retain majority 3-course ashlar flagstone tiles').toBeGreaterThanOrEqual(36);
    expect(plaqueVariantSigs.size, '2F 8x8 grid must emit at least 2 distinct stele-tablet plaque variants').toBeGreaterThanOrEqual(2);
    expect(uprightCrownCount, '2F 8x8 grid must render multiple upright notched-crown stele plaques').toBeGreaterThanOrEqual(3);
    expect(cleavedFragmentCount, '2F 8x8 grid must render multiple cleaved broken stele fragments').toBeGreaterThanOrEqual(3);

    // Zero cardinal-adjacent plaque crowding across the entire 8x8 room grid (and negative-coordinate 8x8 window).
    for (let gy = 0; gy < gridH; gy += 1) {
      const curRow = hasPlaqueGrid[gy];
      const nextRow = hasPlaqueGrid[gy + 1];
      if (curRow === undefined) continue;
      for (let gx = 0; gx < gridW; gx += 1) {
        if (curRow[gx] !== true) continue;
        if (gx + 1 < gridW) {
          expect(curRow[gx + 1], `2F stele plaques must not double-stack horizontally at (${gx},${gy})`).toBe(false);
        }
        if (nextRow !== undefined) {
          expect(nextRow[gx], `2F stele plaques must not double-stack vertically at (${gx},${gy})`).toBe(false);
        }
      }
    }

    // Negative-coordinate 8x8 window ([-8..-1] x [-8..-1]): deterministic, bounded, non-empty, zero cardinal adjacency.
    let negPlaqueCount = 0;
    const negPlaqueGrid: boolean[][] = [];
    for (let ny = 0; ny < gridH; ny += 1) {
      const negRow: boolean[] = [];
      const gy = ny - gridH;
      for (let nx = 0; nx < gridW; nx += 1) {
        const gx = nx - gridW;
        const recNegA = createRecordingCtx();
        const recNegB = createRecordingCtx();
        drawThemedFloorSurface(recNegA.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, size, 'none');
        drawThemedFloorSurface(recNegB.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, size, 'none');
        expect(recNegA.ops, `2F negative tile (${gx},${gy}) must be deterministic`).toEqual(recNegB.ops);
        assertStrictTileBoundsNoBang(recNegA.ops, 0, 0, size, `2F negative tile (${gx},${gy})`);
        const isNegPlaque = recNegA.styles.includes(plaquePrimaryFillStyle);
        negRow.push(isNegPlaque);
        if (isNegPlaque) {
          negPlaqueCount += 1;
        }
      }
      negPlaqueGrid.push(negRow);
    }
    expect(negPlaqueCount, '2F negative 8x8 window must emit inlaid stele plaques').toBeGreaterThanOrEqual(8);
    expect(negPlaqueCount, '2F negative 8x8 window must stay sparse (<= 38%)').toBeLessThanOrEqual(24);
    for (let ny = 0; ny < gridH; ny += 1) {
      const curRow = negPlaqueGrid[ny];
      const nextRow = negPlaqueGrid[ny + 1];
      if (curRow === undefined) continue;
      for (let nx = 0; nx < gridW; nx += 1) {
        if (curRow[nx] !== true) continue;
        if (nx + 1 < gridW) {
          expect(curRow[nx + 1], `2F negative window plaques must not double-stack horizontally at (${nx - gridW},${ny - gridH})`).toBe(false);
        }
        if (nextRow !== undefined) {
          expect(nextRow[nx], `2F negative window plaques must not double-stack vertically at (${nx - gridW},${ny - gridH})`).toBe(false);
        }
      }
    }

    // Worst-case plaque stone fill (floorWash@0.84 over floorBase) stays strictly dark (L <= 0.022)
    // and clears >= 4.5:1 WCAG 2.1 AA + Machado P/D/T CVD against all foreground tokens & all 11 room markers.
    const plaqueWorstRgb = blendHex(p2.floorWash, p2.floorBase, 0.84);
    const plaqueWorstLum = rgbLuminance(plaqueWorstRgb.r, plaqueWorstRgb.g, plaqueWorstRgb.b);
    expect(plaqueWorstLum, '2F plaque surface luminance must stay <= 0.022').toBeLessThanOrEqual(0.022);
    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;
    const allElevenRoomMarkerColors: Readonly<Record<Exclude<RoomMarker, 'none'>, string>> = {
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
    const fgAndMarkerTokens: readonly (readonly [string, string])[] = [
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ...Object.entries(allElevenRoomMarkerColors).map(([k, v]) => [`marker:${k}`, v] as const),
    ];
    for (const [fgName, fgHex] of fgAndMarkerTokens) {
      const fgRgb = hexToRgb(fgHex);
      expect(
        lumContrastRatio(rgbLuminance(fgRgb.r, fgRgb.g, fgRgb.b), plaqueWorstLum),
        `2F plaque vs ${fgName} [Normal] >= 4.5:1`,
      ).toBeGreaterThanOrEqual(4.5);
      for (const [modeName, matrix] of cvdModes) {
        expect(
          lumContrastRatio(
            simulatedLuminanceRgb(fgRgb.r, fgRgb.g, fgRgb.b, matrix),
            simulatedLuminanceRgb(plaqueWorstRgb.r, plaqueWorstRgb.g, plaqueWorstRgb.b, matrix),
          ),
          `2F plaque vs ${fgName} [${modeName}] >= 4.5:1`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('bounds all 2F room painted strokes/fills strictly inside [x,x+size]x[y,y+size] across [6,8,10,12,16,24,40,48,64] with LOD size-gating and positive painted internal clearances', () => {
    const p2 = FLOOR_THEMES[2].palette;
    const cornerLightStyle = withAlpha(p2.wallTrimStrong, 0.3);
    const cornerDarkStyle = withAlpha(p2.abyssBg, 0.76);
    const mortiseRimStyle = withAlpha(p2.wallTrimStrong, 0.26);
    const mortiseBorderStyle = withAlpha(p2.crackInk, 0.78);
    const plaquePrimaryFillStyle = withAlpha(p2.floorWash, 0.84);
    const plaqueShardFillStyle = withAlpha(p2.floorWash, 0.64);
    const plaqueBevelStyle = withAlpha(p2.wallTrimSubtle, 0.6);
    const plaqueOutlineStyle = withAlpha(p2.abyssBg, 0.8);
    const plaqueInscribeLightStyle = withAlpha(p2.wallTrimStrong, 0.32);
    const plaqueInscribeDarkStyle = withAlpha(p2.abyssBg, 0.78);

    // Find a concrete Variant A plaque tile, Variant B plaque tile, and plain tile at 48px.
    let samplePlaqueA: readonly [number, number] | null = null;
    let samplePlaqueB: readonly [number, number] | null = null;
    let samplePlain: readonly [number, number] | null = null;

    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, 48, 'none');
        const hasPrimary = rec.styles.includes(plaquePrimaryFillStyle);
        const hasShard = rec.styles.includes(plaqueShardFillStyle);
        if (hasPrimary && !hasShard && samplePlaqueA === null) {
          samplePlaqueA = [gx, gy];
        } else if (hasPrimary && hasShard && samplePlaqueB === null) {
          samplePlaqueB = [gx, gy];
        } else if (!hasPrimary && samplePlain === null) {
          samplePlain = [gx, gy];
        }
      }
    }
    expect(samplePlaqueA, 'Must locate a 2F Variant A upright stele plaque tile in 8x8 grid').not.toBeNull();
    expect(samplePlaqueB, 'Must locate a 2F Variant B cleaved stele plaque tile in 8x8 grid').not.toBeNull();
    expect(samplePlain, 'Must locate a 2F plain 3-course flagstone tile in 8x8 grid').not.toBeNull();

    const samples: Array<readonly [string, number, number, 'A' | 'B' | 'plain']> = [];
    if (samplePlaqueA !== null) samples.push(['plaqueA', samplePlaqueA[0], samplePlaqueA[1], 'A']);
    if (samplePlaqueB !== null) samples.push(['plaqueB', samplePlaqueB[0], samplePlaqueB[1], 'B']);
    if (samplePlain !== null) samples.push(['plain', samplePlain[0], samplePlain[1], 'plain']);

    const origins: readonly (readonly [number, number])[] = [
      [0, 0],
      [48, 96],
      [-96, -144],
    ];

    for (const sz of [6, 8, 10, 12, 16, 20, 24, 40, 48, 64] as const) {
      for (const [ox, oy] of origins) {
        for (const [tag, gx, gy, kind] of samples) {
          const recA = createRecordingCtx();
          const recB = createRecordingCtx();
          recA.ctx.lineCap = 'round';
          recA.ctx.lineJoin = 'bevel';
          drawThemedFloorSurface(recA.ctx, FLOOR_THEMES[2], gx, gy, ox, oy, sz, 'none');
          drawThemedFloorSurface(recB.ctx, FLOOR_THEMES[2], gx, gy, ox, oy, sz, 'none');

          expect(recA.getSaveDepth()).toBe(0);
          expect(recA.ctx.lineCap, `2F ${tag} @${sz}px must normalize lineCap='butt'`).toBe('butt');
          expect(recA.ctx.lineJoin, `2F ${tag} @${sz}px must normalize lineJoin='miter'`).toBe('miter');
          expect(recA.ops, `2F ${tag} @${sz}px (${ox},${oy}) must be deterministic`).toEqual(recB.ops);
          assertStrictTileBoundsNoBang(recA.ops, ox, oy, sz, `2F ${tag} @${sz}px origin=(${ox},${oy})`);

          if (kind !== 'plain') {
            if (sz < 8) {
              expect(
                recA.styles.includes(plaquePrimaryFillStyle),
                `2F ${tag} @${sz}px must gate plaque silhouette off for tiny tiles`,
              ).toBe(false);
              expect(
                recA.styles.includes(plaqueInscribeLightStyle),
                `2F ${tag} @${sz}px must gate interior inscription grooves off`,
              ).toBe(false);
            } else if (sz < 12) {
              expect(recA.styles.includes(plaquePrimaryFillStyle), `2F ${tag} @${sz}px must render plaque silhouette`).toBe(
                true,
              );
              expect(
                recA.styles.includes(plaqueInscribeLightStyle),
                `2F ${tag} @${sz}px must gate fine interior inscription grooves off below 12px`,
              ).toBe(false);
            } else {
              expect(recA.styles.includes(plaquePrimaryFillStyle), `2F ${tag} @${sz}px must render inlaid stele plaque`).toBe(
                true,
              );
              expect(
                recA.styles.includes(plaqueInscribeLightStyle),
                `2F ${tag} @${sz}px must render carved interior inscriptions`,
              ).toBe(true);
            }

            // Internal painted clearances on origin=(0,0) across ALL active plaque sizes >= 8px:
            if (ox === 0 && oy === 0 && sz >= 8) {
              const allSegs = extractPaintedSegments(recA.ops);
              const mortiseSegs = allSegs.filter((s) => s.style === mortiseRimStyle || s.style === mortiseBorderStyle);
              const outlineSegs = allSegs.filter((s) => s.style === plaqueOutlineStyle);
              expect(mortiseSegs.length, `2F ${tag} @${sz}px mortise segments`).toBeGreaterThanOrEqual(6);
              expect(outlineSegs.length, `2F ${tag} @${sz}px tablet outline segments`).toBeGreaterThanOrEqual(8);

              // 1. Recessed mortise border must clear inlaid tablet outline (moat gap > 0).
              const moatGap = minPaintedGap(mortiseSegs, outlineSegs);
              expect(moatGap, `2F ${tag} @${sz}px mortise-to-tablet moat > 0 (got ${moatGap.toFixed(3)})`).toBeGreaterThan(0);

              // 2. When pedestal corner grooves are active (size >= 10), mortise bed & rim must strictly clear them.
              if (sz >= 10) {
                const cornerSegs = allSegs.filter((s) => s.style === cornerLightStyle || s.style === cornerDarkStyle);
                expect(cornerSegs.length, `2F ${tag} @${sz}px pedestal corner segments`).toBeGreaterThanOrEqual(16);
                const cornerGap = minPaintedGap(cornerSegs, mortiseSegs);
                expect(
                  cornerGap,
                  `2F ${tag} @${sz}px mortise must clear pedestal corner grooves (got ${cornerGap.toFixed(3)})`,
                ).toBeGreaterThan(0);
              }

              // 3. When raised top-left tablet bevel is active (size >= 16), bevel must stay strictly inside outline (> 0),
              //    and Variant A must draw a single continuous mitered 4-segment top-left polyline (no split inner elbow).
              if (sz >= 16) {
                const bevelSegs = allSegs.filter((s) => s.style === plaqueBevelStyle);
                expect(bevelSegs.length, `2F ${tag} @${sz}px tablet bevel segments`).toBeGreaterThanOrEqual(
                  kind === 'A' ? 4 : 2,
                );
                const bevelGap = minPaintedGap(bevelSegs, outlineSegs);
                expect(
                  bevelGap,
                  `2F ${tag} @${sz}px bevel must clear tablet outline (got ${bevelGap.toFixed(3)})`,
                ).toBeGreaterThan(0);
                const insSegsForBevel = allSegs.filter(
                  (s) => s.style === plaqueInscribeLightStyle || s.style === plaqueInscribeDarkStyle,
                );
                expect(insSegsForBevel.length, `2F ${tag} @${sz}px inscription segments for bevel gap`).toBeGreaterThanOrEqual(4);
                const bevelToInsGap = minPaintedGap(bevelSegs, insSegsForBevel);
                expect(
                  bevelToInsGap,
                  `2F ${tag} @${sz}px bevel must clear interior inscriptions (got ${bevelToInsGap.toFixed(3)})`,
                ).toBeGreaterThan(0);
                if (kind === 'A') {
                  // Verify first 4 bevel segments form one connected chain (s[k].x1,y1 === s[k+1].x0,y0).
                  for (let k = 0; k < 3; k += 1) {
                    const prev = bevelSegs[k];
                    const next = bevelSegs[k + 1];
                    expect(prev).toBeDefined();
                    expect(next).toBeDefined();
                    if (prev !== undefined && next !== undefined) {
                      expect(Math.hypot(prev.x1 - next.x0, prev.y1 - next.y0)).toBeLessThan(0.05);
                    }
                  }
                }
              }

              // 4. Variant B cleaved halves: left vs right outline chasm > 0 at ALL sizes >= 8px,
              //    and carved inscriptions + cleavage catchlight strictly clear both shard outlines at size >= 12px.
              if (kind === 'B') {
                // First 6 outline segments belong to traceCleavedSteleLeft, remaining 6 belong to traceCleavedSteleRight.
                expect(outlineSegs.length, `2F plaqueB @${sz}px must emit 12 cleaved outline segments`).toBe(12);
                const leftOut = outlineSegs.slice(0, 6);
                const rightOut = outlineSegs.slice(6, 12);
                const chasmGap = minPaintedGap(leftOut, rightOut);
                expect(
                  chasmGap,
                  `2F plaqueB @${sz}px cleavage chasm must stay open > 0 (got ${chasmGap.toFixed(3)})`,
                ).toBeGreaterThan(0);

                if (sz >= 12) {
                  const insSegs = allSegs.filter(
                    (s) => s.style === plaqueInscribeLightStyle || s.style === plaqueInscribeDarkStyle,
                  );
                  expect(insSegs.length, `2F plaqueB @${sz}px inscription segments`).toBeGreaterThanOrEqual(4);
                  const insToOutGap = minPaintedGap(insSegs, outlineSegs);
                  expect(
                    insToOutGap,
                    `2F plaqueB @${sz}px inscriptions/cleavage catchlight must clear shard outlines (got ${insToOutGap.toFixed(3)})`,
                  ).toBeGreaterThan(0);
                }
              }

              // 5. Variant A carved lintel & vertical columns must strictly clear crown outline at size >= 12px.
              if (kind === 'A' && sz >= 12) {
                const insSegs = allSegs.filter(
                  (s) => s.style === plaqueInscribeLightStyle || s.style === plaqueInscribeDarkStyle,
                );
                expect(insSegs.length, `2F plaqueA @${sz}px inscription segments`).toBeGreaterThanOrEqual(6);
                const insToOutGap = minPaintedGap(insSegs, outlineSegs);
                expect(
                  insToOutGap,
                  `2F plaqueA @${sz}px inscriptions must clear crown outline (got ${insToOutGap.toFixed(3)})`,
                ).toBeGreaterThan(0);
              }
            }
          }
        }
      }
    }

    // Exhaustive painted-bounds check at tiny size=6 across an entire 8x8 grid (catching any edge-case crack/lichen/seam protrusion).
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec6 = createRecordingCtx();
        drawThemedFloorSurface(rec6.ctx, FLOOR_THEMES[2], gx, gy, 12, 18, 6, 'none');
        expect(rec6.getSaveDepth()).toBe(0);
        assertStrictTileBoundsNoBang(rec6.ops, 12, 18, 6, `2F grid (${gx},${gy}) @6px`);
      }
    }
  });

  it('keeps 2F room plaques distinct from Floors 1/3/4/5, leaves 2F horizontal/vertical corridors completely clean, prevents WITH_ALPHA_CACHE churn, and maintains zero-alloc static hygiene', () => {
    const p2 = FLOOR_THEMES[2].palette;
    const size = 48;
    const mortisePitStyle = withAlpha(p2.abyssBg, 0.74);
    const mortiseRimStyle = withAlpha(p2.wallTrimStrong, 0.26);
    const plaquePrimaryFillStyle = withAlpha(p2.floorWash, 0.84);
    const plaqueShardFillStyle = withAlpha(p2.floorWash, 0.64);
    const plaqueInscribeLightStyle = withAlpha(p2.wallTrimStrong, 0.32);

    // 1. All 5 floors remain mutually distinct in both pure geometry and color sets across a 6x6 room patch.
    const floorGeomSigs = new Set<string>();
    const floorColorSigs = new Set<string>();
    for (const floor of [1, 2, 3, 4, 5] as const) {
      const rec = createRecordingCtx();
      for (let gy = 0; gy < 6; gy += 1) {
        for (let gx = 0; gx < 6; gx += 1) {
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[floor], gx, gy, gx * size, gy * size, size, 'none');
        }
      }
      expect(rec.getSaveDepth()).toBe(0);
      floorGeomSigs.add(rec.ops.map((o) => o.geometry).join('|'));
      floorColorSigs.add(Array.from(new Set(rec.styles)).sort().join(','));
    }
    expect(floorGeomSigs.size).toBe(5);
    expect(floorColorSigs.size).toBe(5);

    // 2. 2F corridors (both 'horizontal' and 'vertical') emit zero room-plaque styles and stay cleanly bounded & distinct.
    for (const axis of ['horizontal', 'vertical'] as const) {
      for (let i = 0; i < 8; i += 1) {
        const gx = axis === 'horizontal' ? i : 2;
        const gy = axis === 'horizontal' ? 2 : i;
        const corrRec = createRecordingCtx();
        const roomRec = createRecordingCtx();
        drawThemedFloorSurface(corrRec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, size, axis);
        drawThemedFloorSurface(roomRec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, size, 'none');

        expect(corrRec.getSaveDepth()).toBe(0);
        expect(corrRec.ctx.lineCap).toBe('butt');
        expect(corrRec.ctx.lineJoin).toBe('miter');
        assertStrictTileBoundsNoBang(corrRec.ops, 0, 0, size, `2F ${axis} corridor (${gx},${gy})`);

        expect(corrRec.styles.includes(mortisePitStyle), `2F ${axis} corridor must not emit room mortise pit`).toBe(false);
        expect(corrRec.styles.includes(mortiseRimStyle), `2F ${axis} corridor must not emit room mortise rim`).toBe(false);
        expect(corrRec.styles.includes(plaquePrimaryFillStyle), `2F ${axis} corridor must not emit room plaque fill`).toBe(false);
        expect(corrRec.styles.includes(plaqueShardFillStyle), `2F ${axis} corridor must not emit room plaque shard`).toBe(false);
        expect(corrRec.styles.includes(plaqueInscribeLightStyle), `2F ${axis} corridor must not emit room plaque inscription`).toBe(false);
        expect(corrRec.ops.map((o) => o.geometry).join('|')).not.toBe(
          roomRec.ops.map((o) => o.geometry).join('|'),
        );
      }
    }

    // 3. Zero WITH_ALPHA_CACHE churn across two distant 100-tile 2F room windows.
    const win1Rgba = new Set<string>();
    const win2Rgba = new Set<string>();
    for (let gy = 0; gy < 10; gy += 1) {
      for (let gx = 0; gx < 10; gx += 1) {
        const r1 = createRecordingCtx();
        drawThemedFloorSurface(r1.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, size, 'none');
        for (const token of extractUniqueRgbaTokens(r1.styles)) win1Rgba.add(token);

        const r2 = createRecordingCtx();
        drawThemedFloorSurface(r2.ctx, FLOOR_THEMES[2], 200 + gx, 150 + gy, 0, 0, size, 'none');
        for (const token of extractUniqueRgbaTokens(r2.styles)) win2Rgba.add(token);
      }
    }
    expect(win1Rgba.size, `2F room finite rgba cache set (got ${win1Rgba.size})`).toBeLessThanOrEqual(24);
    expect(Array.from(win2Rgba).sort()).toEqual(Array.from(win1Rgba).sort());

    // 4. Static hygiene check across all 2F stele plaque helpers & drawSteleCloisterFloor: zero allocations & zero `!`.
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    for (const fnSig of [
      'function traceNotchedSteleCrown(',
      'function traceCleavedSteleLeft(',
      'function traceCleavedSteleRight(',
      'function drawSteleInlaidPlaque(',
      'function drawSteleCloisterFloor(',
    ] as const) {
      const fnStart = themesSrc.indexOf(fnSig);
      expect(fnStart, `src/render/floorThemes.ts must define ${fnSig}`).toBeGreaterThan(-1);
      const fnEnd = themesSrc.indexOf('\n}\n', fnStart + 1);
      expect(fnEnd).toBeGreaterThan(fnStart);
      const fnBody = themesSrc.slice(fnStart, fnEnd + 2);
      expect(fnBody, `${fnSig} must not use template literals`).not.toContain('`');
      expect(fnBody, `${fnSig} must not allocate closures`).not.toContain('=>');
      expect(fnBody, `${fnSig} must not allocate objects with new`).not.toContain('new ');
      expect(fnBody, `${fnSig} must not allocate arrays`).not.toContain('Array(');
      expect(fnBody, `${fnSig} must not call setLineDash`).not.toContain('setLineDash');
      expect(fnBody, `${fnSig} must not use ! non-null assertions`).not.toMatch(/[\w)\]]!\s*[.[,;)]/);
    }
  });
});

// =============================================================================
// 14. Chunk B: 1F 残灯外庭 (Courtyard) Recessed Octagonal Lantern-Plinth Anchors
// =============================================================================

describe('1F 残灯外庭 (courtyard): recessed octagonal lantern-plinth room anchors, variants, clearances, bounds & corridor isolation', () => {
  interface PaintedSeg {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly style: string;
  }

  interface PaintedArc {
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly lineWidth: number;
    readonly op: 'stroke' | 'fill';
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

  function extractFilledPolygonEdges(ops: readonly RecordedOp[], targetStyle: string): PaintedSeg[] {
    const segs: PaintedSeg[] = [];
    let curPath: Array<
      | { readonly t: 'M' | 'L'; readonly x: number; readonly y: number }
      | { readonly t: 'Z' }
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
      } else if (op.op === 'fill' && op.style === targetStyle) {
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
              segs.push({ x0: px, y0: py, x1: cmd.x, y1: cmd.y, lineWidth: 0, lineCap: 'butt', style: targetStyle });
            }
            px = cmd.x;
            py = cmd.y;
          } else if (cmd.t === 'Z') {
            if (hasSub && (Math.abs(px - mx) > 1e-6 || Math.abs(py - my) > 1e-6)) {
              segs.push({ x0: px, y0: py, x1: mx, y1: my, lineWidth: 0, lineCap: 'butt', style: targetStyle });
            }
            px = mx;
            py = my;
          }
        }
      }
    }
    return segs;
  }

  function extractPaintedArcs(ops: readonly RecordedOp[]): PaintedArc[] {
    const arcs: PaintedArc[] = [];
    let pendingArcs: Array<{ readonly cx: number; readonly cy: number; readonly r: number }> = [];
    for (const op of ops) {
      if (op.op === 'beginPath') {
        pendingArcs = [];
      } else if (op.op === 'arc') {
        const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),/.exec(op.geometry);
        if (m !== null) {
          pendingArcs.push({ cx: Number(m[1]), cy: Number(m[2]), r: Number(m[3]) });
        }
      } else if (op.op === 'stroke' || op.op === 'fill') {
        const lw = op.op === 'stroke' ? (op.lineWidth ?? 1) : 0;
        const style = op.style ?? '';
        for (const a of pendingArcs) {
          arcs.push({ cx: a.cx, cy: a.cy, r: a.r, lineWidth: lw, op: op.op, style });
        }
      }
    }
    return arcs;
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

  function assertStrictTileBounds(
    ops: readonly RecordedOp[],
    ox: number,
    oy: number,
    sz: number,
    label: string,
  ): void {
    const eps = 0.08;
    const scaleStack: Array<readonly [number, number]> = [];
    let sx = 1;
    let sy = 1;
    let pendingArcs: Array<{ readonly cx: number; readonly cy: number; readonly r: number }> = [];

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
        if (prev !== undefined) {
          sx = prev[0];
          sy = prev[1];
        } else {
          sx = 1;
          sy = 1;
        }
      } else if (op.op === 'scale') {
        const m = /^scale\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable scale: ${op.geometry}`).not.toBeNull();
        if (m !== null) {
          sx *= Number(m[1]);
          sy *= Number(m[2]);
        }
      } else if (op.op === 'beginPath') {
        pendingArcs = [];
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
          pendingArcs.push({ cx: acx, cy: acy, r: Math.max(arx, ary) });
          expect(ar, `${label} arc r >= 0`).toBeGreaterThanOrEqual(0);
          expect(acx - arx, `${label} arc xMin >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
          expect(acx + arx, `${label} arc xMax <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
          expect(acy - ary, `${label} arc yMin >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
          expect(acy + ary, `${label} arc yMax <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
        }
      } else if (op.op === 'stroke' && pendingArcs.length > 0) {
        const hw = (op.lineWidth ?? 1) * 0.5;
        for (const a of pendingArcs) {
          expect(a.cx - a.r - hw, `${label} stroked arc xMin >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
          expect(a.cx + a.r + hw, `${label} stroked arc xMax <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
          expect(a.cy - a.r - hw, `${label} stroked arc yMin >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
          expect(a.cy + a.r + hw, `${label} stroked arc yMax <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
        }
      }
    }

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
        expect(px, `${label} painted seg x >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
        expect(px, `${label} painted seg x <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
        expect(py, `${label} painted seg y >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
        expect(py, `${label} painted seg y <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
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

  it('renders recessed octagonal lantern-plinth & compass-stone anchors across 20%-36% of an 8x8 1F room grid with zero cardinal adjacency, >=3 of each variant, zero plain-tile RNG drift, focal restraint & strict WCAG/CVD contrast', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const size = 48;
    const gridW = 8;
    const gridH = 8;

    const socketPitStyle = withAlpha(PALETTE.inkDeep, 0.72);
    const socketRimStyle = withAlpha(PALETTE.inkDeep, 0.86);
    const variantASeatStyle = withAlpha(PALETTE.inkDeep, 0.52);
    const variantABevelStyle = withAlpha(PALETTE.borderSubtle, 0.52);
    const variantANotchDarkStyle = withAlpha(PALETTE.inkDeep, 0.84);
    const variantANotchLightStyle = withAlpha(PALETTE.borderSubtle, 0.44);
    const variantABronzeRingStyle = withAlpha(PALETTE.amberMuted, 0.24);
    const variantADowelWellStyle = withAlpha(PALETTE.inkDeep, 0.88);
    const variantBPlaqueStyle = withAlpha(PALETTE.inkDeep, 0.42);
    const variantBOutlineStyle = withAlpha(PALETTE.bgAbyss, 0.78);
    const variantBBevelStyle = withAlpha(PALETTE.borderStrong, 0.24);
    const variantBCrossStyle = withAlpha(PALETTE.inkDeep, 0.82);
    const variantBPinHeadStyle = withAlpha(PALETTE.borderSubtle, 0.56);

    const hasAnchorGrid: boolean[][] = Array.from({ length: gridH }, () => Array<boolean>(gridW).fill(false));
    let anchorCount = 0;
    let plainCount = 0;
    let variantACount = 0;
    let variantBCount = 0;
    let plainWithInnerFrame = 0;
    let plainWithCrack = 0;
    let plainWithMoss = 0;

    for (let gy = 0; gy < gridH; gy += 1) {
      const row = hasAnchorGrid[gy];
      expect(row).toBeDefined();
      for (let gx = 0; gx < gridW; gx += 1) {
        const rec = createRecordingCtx();
        const recRepeat = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, size, 'none');
        drawThemedFloorSurface(recRepeat.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, size, 'none');

        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('miter');
        expect(rec.ops, `1F room (${gx},${gy}) must be 100% deterministic`).toEqual(recRepeat.ops);
        assertStrictTileBounds(rec.ops, 0, 0, size, `1F room @48px (${gx},${gy})`);

        const isAnchor = rec.styles.includes(socketPitStyle);
        if (row !== undefined) {
          row[gx] = isAnchor;
        }

        if (isAnchor) {
          anchorCount += 1;
          expect(((gx + gy) & 1) === 0, `1F anchor (${gx},${gy}) must be parity-gated`).toBe(true);
          expect(rec.styles.includes(socketRimStyle), `1F anchor (${gx},${gy}) missing socket rim`).toBe(true);

          const isVariantA = rec.styles.includes(variantABronzeRingStyle);
          const isVariantB = rec.styles.includes(variantBPlaqueStyle);
          expect(isVariantA !== isVariantB, `1F anchor (${gx},${gy}) must be strictly Variant A XOR Variant B`).toBe(
            true,
          );

          if (isVariantA) {
            variantACount += 1;
            expect(rec.styles.includes(variantASeatStyle)).toBe(true);
            expect(rec.styles.includes(variantABevelStyle)).toBe(true);
            expect(rec.styles.includes(variantANotchDarkStyle)).toBe(true);
            expect(rec.styles.includes(variantANotchLightStyle)).toBe(true);
            expect(rec.styles.includes(variantADowelWellStyle)).toBe(true);
          } else {
            variantBCount += 1;
            expect(rec.styles.includes(variantBOutlineStyle)).toBe(true);
            expect(rec.styles.includes(variantBBevelStyle)).toBe(true);
            expect(rec.styles.includes(variantBCrossStyle)).toBe(true);
            expect(rec.styles.includes(variantBPinHeadStyle)).toBe(true);
          }
        } else {
          plainCount += 1;
          expect(rec.styles.includes(socketRimStyle), `1F plain tile (${gx},${gy}) must not draw anchor rim`).toBe(false);
          expect(rec.styles.includes(variantABronzeRingStyle)).toBe(false);
          expect(rec.styles.includes(variantBPlaqueStyle)).toBe(false);
          expect(rec.styles.includes(variantBBevelStyle)).toBe(false);
          if (rec.styles.includes(withAlpha(p1.wallTrimSubtle, 0.34))) plainWithInnerFrame += 1;
          if (rec.styles.includes(withAlpha(p1.crackInk, 0.56))) plainWithCrack += 1;
          if (rec.styles.includes(withAlpha(p1.accentDark, 0.42))) plainWithMoss += 1;
        }
      }
    }

    // 1. Cadence: 20%-36% density on 8x8 grid (13..23 of 64), >= 3 of each variant, intact plain-tile RNG features.
    const density = anchorCount / (gridW * gridH);
    expect(density, `1F 8x8 anchor density ${(density * 100).toFixed(1)}% must be >= 20%`).toBeGreaterThanOrEqual(0.2);
    expect(density, `1F 8x8 anchor density ${(density * 100).toFixed(1)}% must be <= 36%`).toBeLessThanOrEqual(0.36);
    expect(plainCount).toBe(gridW * gridH - anchorCount);
    expect(variantACount, '1F 8x8 grid must render >= 3 Variant A lantern-plinth sockets').toBeGreaterThanOrEqual(3);
    expect(variantBCount, '1F 8x8 grid must render >= 3 Variant B compass-stone plaques').toBeGreaterThanOrEqual(3);
    expect(plainWithInnerFrame, '1F plain tiles retain inner framing hairline roll').toBeGreaterThanOrEqual(10);
    expect(plainWithCrack, '1F plain tiles retain hairline crack roll').toBeGreaterThanOrEqual(4);
    expect(plainWithMoss, '1F plain tiles retain jade-moss fleck roll').toBeGreaterThanOrEqual(5);

    // 2. Zero cardinal adjacency across both positive [0..7]x[0..7] and negative [-8..-1]x[-8..-1] 8x8 grids.
    for (let gy = 0; gy < gridH; gy += 1) {
      const curRow = hasAnchorGrid[gy];
      const nextRow = hasAnchorGrid[gy + 1];
      if (curRow === undefined) continue;
      for (let gx = 0; gx < gridW; gx += 1) {
        if (curRow[gx] !== true) continue;
        if (gx + 1 < gridW) {
          expect(curRow[gx + 1], `1F anchors must not touch horizontally at (${gx},${gy})`).toBe(false);
        }
        if (nextRow !== undefined) {
          expect(nextRow[gx], `1F anchors must not touch vertically at (${gx},${gy})`).toBe(false);
        }
      }
    }

    let negAnchorCount = 0;
    const negGrid: boolean[][] = [];
    for (let ny = 0; ny < gridH; ny += 1) {
      const negRow: boolean[] = [];
      const gy = ny - gridH;
      for (let nx = 0; nx < gridW; nx += 1) {
        const gx = nx - gridW;
        const recNeg = createRecordingCtx();
        drawThemedFloorSurface(recNeg.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, size, 'none');
        assertStrictTileBounds(recNeg.ops, 0, 0, size, `1F negative room (${gx},${gy})`);
        const isNegAnchor = recNeg.styles.includes(socketPitStyle);
        negRow.push(isNegAnchor);
        if (isNegAnchor) negAnchorCount += 1;
      }
      negGrid.push(negRow);
    }
    expect(negAnchorCount, '1F negative 8x8 grid must emit sparse anchors').toBeGreaterThanOrEqual(8);
    expect(negAnchorCount, '1F negative 8x8 grid must stay <= 36%').toBeLessThanOrEqual(23);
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

    // 3. Zero plain-tile RNG drift: odd-parity tiles (never anchors) match exact pre-change FNV-1a + Mulberry32 rolls.
    const floor1SeedPrefix = ((): number => {
      let h = 0x811c9dc5;
      const s = 'floor:f1:';
      for (let i = 0; i < s.length; i += 1) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
      }
      return h >>> 0;
    })();
    const hashStrSeed = (gx: number, gy: number): number => {
      const key = `${gx}:${gy}`;
      let h = floor1SeedPrefix;
      for (let i = 0; i < key.length; i += 1) {
        h ^= key.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
      }
      return h >>> 0;
    };
    const makeExpectedRolls = (gx: number, gy: number) => {
      let st = hashStrSeed(gx, gy);
      const next = (): number => {
        st = (st + 0x6d2b79f5) >>> 0;
        let t = Math.imul(st ^ (st >>> 15), 1 | st);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const washIdx = Math.floor(next() * 3);
      const slateTint = next();
      const lozengeMoss = next();
      const innerFrame = next();
      const crack = next();
      const moss = next();
      return { washIdx, slateTint, lozengeMoss, innerFrame, crack, moss };
    };
    for (let gy = 0; gy < 6; gy += 1) {
      for (let gx = 0; gx < 6; gx += 1) {
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, size, 'none');
        if (rec.styles.includes(socketPitStyle)) continue;
        const rolls = makeExpectedRolls(gx, gy);
        expect(rec.styles.includes(withAlpha(p1.wallCap, 0.14))).toBe(rolls.slateTint < 0.24);
        expect(rec.styles.includes(withAlpha(p1.accentDark, 0.56))).toBe(rolls.lozengeMoss < 0.36);
        expect(rec.styles.includes(withAlpha(p1.wallTrimSubtle, 0.34))).toBe(rolls.innerFrame < 0.44);
        expect(rec.styles.includes(withAlpha(p1.crackInk, 0.56))).toBe(rolls.crack < 0.22);
        expect(rec.styles.includes(withAlpha(p1.accentDark, 0.42))).toBe(rolls.moss < 0.26);
      }
    }

    // 4. Focal restraint & contrast: max floor luminance delta <= 0.025 (both fills AND stroke blends over substrate)
    //    and WCAG AA + Machado Protanopia/Deuteranopia/Tritanopia CVD >= 4.5:1 against all foreground tokens & 11 markers.
    const baseRgb = hexToRgb(p1.floorBase);
    const baseLum = rgbLuminance(baseRgb.r, baseRgb.g, baseRgb.b);
    const socketBedRgb = blendHex(PALETTE.inkDeep, p1.floorBase, 0.72);
    const variantASeatRgb = blendHex(PALETTE.inkDeep, p1.floorBase, 0.52);
    const variantBPlaqueRgb = blendHex(PALETTE.inkDeep, p1.floorBase, 0.42);
    const blendOverRgb = (fgHex: string, bg: { readonly r: number; readonly g: number; readonly b: number }, a: number) => {
      const fg = hexToRgb(fgHex);
      return {
        r: fg.r * a + bg.r * (1 - a),
        g: fg.g * a + bg.g * (1 - a),
        b: fg.b * a + bg.b * (1 - a),
      };
    };
    const variantABronzeOverSeat = blendOverRgb(PALETTE.amberMuted, variantASeatRgb, 0.24);
    const variantBBevelOverPlaque = blendOverRgb(PALETTE.borderStrong, variantBPlaqueRgb, 0.24);
    const variantBPinOverPlaque = blendOverRgb(PALETTE.borderSubtle, variantBPlaqueRgb, 0.56);
    const f1RoomStep1 = blendHex(p1.floorWash, p1.floorBase, 0.56);
    const f1WorstRoomRgb = blendOverRgb(p1.wallCap, f1RoomStep1, 0.14);

    const anchorFillSurfaces = [
      ['1F room worst octagonal slab', f1WorstRoomRgb],
      ['1F socket bed (inkDeep@0.72)', socketBedRgb],
      ['1F Variant A seat (inkDeep@0.52)', variantASeatRgb],
      ['1F Variant B plaque (inkDeep@0.42)', variantBPlaqueRgb],
    ] as const;

    const allLuminanceSamples = [
      ...anchorFillSurfaces,
      ['1F Variant A bronze ring blend (amberMuted@0.24)', variantABronzeOverSeat],
      ['1F Variant B bevel blend (borderStrong@0.24)', variantBBevelOverPlaque],
      ['1F Variant B pin head blend (borderSubtle@0.56)', variantBPinOverPlaque],
    ] as const;

    let maxLumDelta = 0;
    for (const [label, surfRgb] of allLuminanceSamples) {
      const lum = rgbLuminance(surfRgb.r, surfRgb.g, surfRgb.b);
      const delta = Math.abs(lum - baseLum);
      if (delta > maxLumDelta) maxLumDelta = delta;
      expect(delta, `${label} luminance delta ${delta.toFixed(4)} must stay <= 0.025`).toBeLessThanOrEqual(0.025);
    }
    expect(maxLumDelta).toBeLessThanOrEqual(0.025);

    // Focal restraint: hairline accent strokes (bronze ring / top-left bevel) cover <= 5% of tile area.
    for (let gy = 0; gy < gridH; gy += 1) {
      for (let gx = 0; gx < gridW; gx += 1) {
        if (hasAnchorGrid[gy]?.[gx] !== true) continue;
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, size, 'none');
        let accentArea = 0;
        for (const s of extractPaintedSegments(rec.ops)) {
          if (s.style === variantBBevelStyle || s.style === variantABevelStyle || s.style === variantANotchLightStyle) {
            accentArea += Math.hypot(s.x1 - s.x0, s.y1 - s.y0) * s.lineWidth;
          }
        }
        for (const a of extractPaintedArcs(rec.ops)) {
          if (a.op === 'stroke' && a.style === variantABronzeRingStyle) {
            accentArea += 2 * Math.PI * a.r * a.lineWidth;
          }
        }
        expect(accentArea / (size * size), `1F anchor (${gx},${gy}) accent stroke area <= 5%`).toBeLessThanOrEqual(0.05);
      }
    }

    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;
    const allElevenRoomMarkerColors: Readonly<Record<Exclude<RoomMarker, 'none'>, string>> = {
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
    const fgAndMarkerTokens: readonly (readonly [string, string])[] = [
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ...Object.entries(allElevenRoomMarkerColors).map(([k, v]) => [`marker:${k}`, v] as const),
    ];

    for (const [surfLabel, bgRgb] of anchorFillSurfaces) {
      const bgLum = rgbLuminance(bgRgb.r, bgRgb.g, bgRgb.b);
      for (const [fgName, fgHex] of fgAndMarkerTokens) {
        const fgRgb = hexToRgb(fgHex);
        const normalCr = lumContrastRatio(rgbLuminance(fgRgb.r, fgRgb.g, fgRgb.b), bgLum);
        expect(normalCr, `${surfLabel} vs ${fgName} [Normal] = ${normalCr.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of cvdModes) {
          const cvdCr = lumContrastRatio(
            simulatedLuminanceRgb(fgRgb.r, fgRgb.g, fgRgb.b, matrix),
            simulatedLuminanceRgb(bgRgb.r, bgRgb.g, bgRgb.b, matrix),
          );
          expect(cvdCr, `${surfLabel} vs ${fgName} [${modeName}] = ${cvdCr.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('enforces strict bounds across [6,8,10,12,16,24,40,48,64] and negative origins (-96,-144), <12px/<16px LOD gating, positive internal clearances, and polluted lineCap/lineJoin parity', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const outerBevelSubtleStyle = withAlpha(p1.wallTrimSubtle, 0.54);
    const outerBevelStrongStyle = withAlpha(p1.wallTrimStrong, 0.34);
    const socketPitStyle = withAlpha(PALETTE.inkDeep, 0.72);
    const socketRimStyle = withAlpha(PALETTE.inkDeep, 0.86);
    const variantABevelStyle = withAlpha(PALETTE.borderSubtle, 0.52);
    const variantANotchDarkStyle = withAlpha(PALETTE.inkDeep, 0.84);
    const variantANotchLightStyle = withAlpha(PALETTE.borderSubtle, 0.44);
    const variantABronzeRingStyle = withAlpha(PALETTE.amberMuted, 0.24);
    const variantADowelWellStyle = withAlpha(PALETTE.inkDeep, 0.88);
    const variantBPlaqueStyle = withAlpha(PALETTE.inkDeep, 0.42);
    const variantBOutlineStyle = withAlpha(PALETTE.bgAbyss, 0.78);
    const variantBBevelStyle = withAlpha(PALETTE.borderStrong, 0.24);
    const variantBCrossStyle = withAlpha(PALETTE.inkDeep, 0.82);
    const variantBPinCollarStyle = withAlpha(PALETTE.inkDeep, 0.84);
    const variantBPinHeadStyle = withAlpha(PALETTE.borderSubtle, 0.56);

    let sampleA: readonly [number, number] | null = null;
    let sampleB: readonly [number, number] | null = null;
    let samplePlain: readonly [number, number] | null = null;

    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, 48, 'none');
        if (rec.styles.includes(variantABronzeRingStyle) && sampleA === null) {
          sampleA = [gx, gy];
        } else if (rec.styles.includes(variantBPlaqueStyle) && sampleB === null) {
          sampleB = [gx, gy];
        } else if (!rec.styles.includes(socketPitStyle) && samplePlain === null) {
          samplePlain = [gx, gy];
        }
      }
    }
    expect(sampleA, 'Must locate a 1F Variant A lantern-plinth tile in 8x8 grid').not.toBeNull();
    expect(sampleB, 'Must locate a 1F Variant B compass-stone tile in 8x8 grid').not.toBeNull();
    expect(samplePlain, 'Must locate a 1F plain flagstone tile in 8x8 grid').not.toBeNull();

    const samples: Array<readonly [string, number, number, 'A' | 'B' | 'plain']> = [];
    if (sampleA !== null) samples.push(['plinthA', sampleA[0], sampleA[1], 'A']);
    if (sampleB !== null) samples.push(['compassB', sampleB[0], sampleB[1], 'B']);
    if (samplePlain !== null) samples.push(['plain', samplePlain[0], samplePlain[1], 'plain']);

    const origins: readonly (readonly [number, number])[] = [
      [0, 0],
      [48, 96],
      [-96, -144],
    ];

    for (const sz of [6, 8, 10, 12, 16, 24, 40, 48, 64] as const) {
      for (const [ox, oy] of origins) {
        for (const [tag, gx, gy, kind] of samples) {
          const recPolluted = createRecordingCtx();
          const recClean = createRecordingCtx();
          recPolluted.ctx.lineCap = 'round';
          recPolluted.ctx.lineJoin = 'bevel';
          drawThemedFloorSurface(recPolluted.ctx, FLOOR_THEMES[1], gx, gy, ox, oy, sz, 'none');
          drawThemedFloorSurface(recClean.ctx, FLOOR_THEMES[1], gx, gy, ox, oy, sz, 'none');

          expect(recPolluted.getSaveDepth()).toBe(0);
          expect(recPolluted.ctx.lineCap, `1F ${tag} @${sz}px must normalize lineCap='butt'`).toBe('butt');
          expect(recPolluted.ctx.lineJoin, `1F ${tag} @${sz}px must normalize lineJoin='miter'`).toBe('miter');
          expect(recPolluted.ops, `1F ${tag} @${sz}px polluted lineCap/lineJoin parity`).toEqual(recClean.ops);
          assertStrictTileBounds(recPolluted.ops, ox, oy, sz, `1F ${tag} @${sz}px origin=(${ox},${oy})`);

          if (kind !== 'plain') {
            if (sz < 12) {
              // Strict LOD < 12px: skip anchor completely.
              expect(recClean.styles.includes(socketPitStyle), `1F ${tag} @${sz}px must skip anchor below 12px`).toBe(false);
              expect(recClean.styles.includes(socketRimStyle)).toBe(false);
              expect(recClean.styles.includes(variantABronzeRingStyle)).toBe(false);
              expect(recClean.styles.includes(variantBPlaqueStyle)).toBe(false);
              expect(recClean.styles.includes(variantBBevelStyle)).toBe(false);
            } else if (sz < 16) {
              // Strict LOD 12..15px: outer recessed socket/plaque active, fine interior details skipped.
              expect(recClean.styles.includes(socketPitStyle), `1F ${tag} @${sz}px must draw anchor socket`).toBe(true);
              expect(recClean.styles.includes(socketRimStyle)).toBe(true);
              expect(recClean.styles.includes(variantABronzeRingStyle), `1F ${tag} @${sz}px must skip bronze ring <16px`).toBe(false);
              expect(recClean.styles.includes(variantANotchDarkStyle), `1F ${tag} @${sz}px must skip cardinal notches <16px`).toBe(false);
              expect(recClean.styles.includes(variantBCrossStyle), `1F ${tag} @${sz}px must skip compass cross <16px`).toBe(false);
              expect(recClean.styles.includes(variantBPinHeadStyle), `1F ${tag} @${sz}px must skip corner pins <16px`).toBe(false);
              if (kind === 'B') {
                expect(recClean.styles.includes(variantBPlaqueStyle)).toBe(true);
                expect(recClean.styles.includes(variantBBevelStyle)).toBe(true);
              }
            } else {
              // Full detail >= 16px.
              expect(recClean.styles.includes(socketPitStyle)).toBe(true);
              if (kind === 'A') {
                expect(recClean.styles.includes(variantABronzeRingStyle)).toBe(true);
                expect(recClean.styles.includes(variantANotchDarkStyle)).toBe(true);
                expect(recClean.styles.includes(variantANotchLightStyle)).toBe(true);
              } else {
                expect(recClean.styles.includes(variantBPlaqueStyle)).toBe(true);
                expect(recClean.styles.includes(variantBBevelStyle)).toBe(true);
                expect(recClean.styles.includes(variantBCrossStyle)).toBe(true);
                expect(recClean.styles.includes(variantBPinHeadStyle)).toBe(true);
              }
            }

            // Strictly positive painted internal clearances on origin=(0,0) across ALL active sizes >= 12px.
            if (ox === 0 && oy === 0 && sz >= 12) {
              const allSegs = extractPaintedSegments(recClean.ops);
              const outerBevelSegs = allSegs.filter(
                (s) => s.style === outerBevelSubtleStyle || s.style === outerBevelStrongStyle,
              );
              const socketRimSegs = allSegs.filter((s) => s.style === socketRimStyle);
              expect(outerBevelSegs.length).toBeGreaterThanOrEqual(6);
              expect(socketRimSegs.length).toBe(8);

              const outerToSocketGap = minPaintedGap(outerBevelSegs, socketRimSegs);
              expect(
                outerToSocketGap,
                `1F ${tag} @${sz}px outer bevel -> socket rim gap > 0 (got ${outerToSocketGap.toFixed(3)})`,
              ).toBeGreaterThan(0);

              if (kind === 'A') {
                const stepBevelSegs = allSegs.filter((s) => s.style === variantABevelStyle);
                expect(stepBevelSegs.length).toBe(3);
                const rimToBevelGap = minPaintedGap(socketRimSegs, stepBevelSegs);
                expect(
                  rimToBevelGap,
                  `1F plinthA @${sz}px socket rim -> inner bevel gap > 0 (got ${rimToBevelGap.toFixed(3)})`,
                ).toBeGreaterThan(0);

                if (sz >= 16) {
                  const notchDarkSegs = allSegs.filter((s) => s.style === variantANotchDarkStyle);
                  const notchLightSegs = allSegs.filter((s) => s.style === variantANotchLightStyle);
                  expect(notchDarkSegs.length).toBe(4);
                  expect(notchLightSegs.length).toBe(4);
                  const notchAll = [...notchDarkSegs, ...notchLightSegs];
                  expect(
                    minPaintedGap(notchAll, socketRimSegs),
                    `1F plinthA @${sz}px cardinal notches must clear socket rim`,
                  ).toBeGreaterThan(0);
                  expect(
                    minPaintedGap(notchAll, outerBevelSegs),
                    `1F plinthA @${sz}px cardinal notches must clear outer flagstone bevel`,
                  ).toBeGreaterThan(0);
                  expect(
                    minPaintedGap(notchDarkSegs, notchLightSegs),
                    `1F plinthA @${sz}px cardinal notch groove must clear catchlight lip`,
                  ).toBeGreaterThan(0);

                  const arcs = extractPaintedArcs(recClean.ops);
                  const bronzeRing = arcs.find((a) => a.op === 'stroke' && a.style === variantABronzeRingStyle);
                  const dowelWell = arcs.find((a) => a.op === 'fill' && a.style === variantADowelWellStyle);
                  expect(bronzeRing).toBeDefined();
                  expect(dowelWell).toBeDefined();
                  if (bronzeRing !== undefined && dowelWell !== undefined) {
                    const ringOuterR = bronzeRing.r + bronzeRing.lineWidth * 0.5;
                    const ringInnerR = bronzeRing.r - bronzeRing.lineWidth * 0.5;
                    expect(
                      ringInnerR - dowelWell.r,
                      `1F plinthA @${sz}px bronze ring must clear center dowel well`,
                    ).toBeGreaterThan(0);
                    for (const bevSeg of stepBevelSegs) {
                      const dist = pointToSegDist(bronzeRing.cx, bronzeRing.cy, bevSeg) - bevSeg.lineWidth * 0.5;
                      expect(
                        dist - ringOuterR,
                        `1F plinthA @${sz}px bronze ring must clear inner socket bevel`,
                      ).toBeGreaterThan(0);
                    }
                  }
                }
              } else {
                const plaqueOutlineSegs = allSegs.filter((s) => s.style === variantBOutlineStyle);
                const plaqueBevelSegs = allSegs.filter((s) => s.style === variantBBevelStyle);
                expect(plaqueOutlineSegs.length).toBe(8);
                expect(plaqueBevelSegs.length).toBe(3);

                const moatGap = minPaintedGap(socketRimSegs, plaqueOutlineSegs);
                expect(
                  moatGap,
                  `1F compassB @${sz}px mortise rim -> square plaque moat > 0 (got ${moatGap.toFixed(3)})`,
                ).toBeGreaterThan(0);
                const bevelGap = minPaintedGap(plaqueOutlineSegs, plaqueBevelSegs);
                expect(
                  bevelGap,
                  `1F compassB @${sz}px square plaque outline -> top-left bevel > 0 (got ${bevelGap.toFixed(3)})`,
                ).toBeGreaterThan(0);

                if (sz >= 16) {
                  const crossSegs = allSegs.filter((s) => s.style === variantBCrossStyle);
                  const pinEdges = extractFilledPolygonEdges(recClean.ops, variantBPinCollarStyle);
                  expect(crossSegs.length).toBe(2);
                  expect(pinEdges.length).toBe(16);
                  expect(
                    minPaintedGap(crossSegs, plaqueBevelSegs),
                    `1F compassB @${sz}px compass cross must clear top-left bevel`,
                  ).toBeGreaterThan(0);
                  expect(
                    minPaintedGap(crossSegs, pinEdges),
                    `1F compassB @${sz}px compass cross must clear all 4 corner pins`,
                  ).toBeGreaterThan(0);
                  expect(
                    minPaintedGap(pinEdges, plaqueBevelSegs),
                    `1F compassB @${sz}px 4 corner pins must clear top-left bevel`,
                  ).toBeGreaterThan(0);
                  expect(
                    minPaintedGap(pinEdges, plaqueOutlineSegs),
                    `1F compassB @${sz}px 4 corner pins must clear square plaque outline`,
                  ).toBeGreaterThan(0);
                }
              }
            }
          }
        }
      }
    }
  });

  it('guarantees zero 1F corridor bleed, zero WITH_ALPHA_CACHE churn, and strict zero-allocation static hygiene', () => {
    const size = 48;
    const anchorOnlyStyles = [
      withAlpha(PALETTE.inkDeep, 0.72),
      withAlpha(PALETTE.inkDeep, 0.86),
      withAlpha(PALETTE.inkDeep, 0.52),
      withAlpha(PALETTE.inkDeep, 0.42),
      withAlpha(PALETTE.inkDeep, 0.82),
      withAlpha(PALETTE.inkDeep, 0.84),
      withAlpha(PALETTE.inkDeep, 0.88),
      withAlpha(PALETTE.amberMuted, 0.24),
      withAlpha(PALETTE.borderStrong, 0.24),
    ] as const;

    // 1. 1F horizontal & vertical corridors emit zero room-anchor tokens even on coordinates that are room anchors.
    let testedAnchorCoordCount = 0;
    for (let gy = 0; gy < 6; gy += 1) {
      for (let gx = 0; gx < 6; gx += 1) {
        const roomRec = createRecordingCtx();
        drawThemedFloorSurface(roomRec.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, size, 'none');
        if (roomRec.styles.includes(withAlpha(PALETTE.inkDeep, 0.72))) {
          testedAnchorCoordCount += 1;
        }
        for (const axis of ['horizontal', 'vertical'] as const) {
          const corrRec = createRecordingCtx();
          drawThemedFloorSurface(corrRec.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, size, axis);
          expect(corrRec.getSaveDepth()).toBe(0);
          expect(corrRec.ctx.lineCap).toBe('butt');
          expect(corrRec.ctx.lineJoin).toBe('miter');
          assertStrictTileBounds(corrRec.ops, 0, 0, size, `1F ${axis} corridor (${gx},${gy})`);
          for (const forbiddenStyle of anchorOnlyStyles) {
            expect(
              corrRec.styles.includes(forbiddenStyle),
              `1F ${axis} corridor (${gx},${gy}) must not bleed room anchor style ${forbiddenStyle}`,
            ).toBe(false);
          }
        }
      }
    }
    expect(testedAnchorCoordCount, 'Corridor isolation sweep must cover actual room-anchor coordinates').toBeGreaterThanOrEqual(6);

    // 2. Zero WITH_ALPHA_CACHE churn across two distant 100-tile 1F room windows.
    const win1Rgba = new Set<string>();
    const win2Rgba = new Set<string>();
    for (let gy = 0; gy < 10; gy += 1) {
      for (let gx = 0; gx < 10; gx += 1) {
        const r1 = createRecordingCtx();
        drawThemedFloorSurface(r1.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, size, 'none');
        for (const token of extractUniqueRgbaTokens(r1.styles)) win1Rgba.add(token);

        const r2 = createRecordingCtx();
        drawThemedFloorSurface(r2.ctx, FLOOR_THEMES[1], 240 + gx, 180 + gy, 0, 0, size, 'none');
        for (const token of extractUniqueRgbaTokens(r2.styles)) win2Rgba.add(token);
      }
    }
    expect(win1Rgba.size, `1F room finite rgba cache set (got ${win1Rgba.size})`).toBeLessThanOrEqual(28);
    expect(Array.from(win2Rgba).sort()).toEqual(Array.from(win1Rgba).sort());

    // 3. Static hygiene check for drawCourtyardPlinthAnchor & drawCourtyardFloor: zero allocs, zero `!`, zero `any`.
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    for (const fnSig of ['function drawCourtyardPlinthAnchor(', 'function drawCourtyardFloor('] as const) {
      const fnStart = themesSrc.indexOf(fnSig);
      expect(fnStart, `src/render/floorThemes.ts must define ${fnSig}`).toBeGreaterThan(-1);
      const fnEnd = themesSrc.indexOf('\n}\n', fnStart + 1);
      expect(fnEnd).toBeGreaterThan(fnStart);
      const fnBody = themesSrc.slice(fnStart, fnEnd + 2);
      expect(fnBody, `${fnSig} must not use template literals`).not.toContain('`');
      expect(fnBody, `${fnSig} must not allocate closures`).not.toContain('=>');
      expect(fnBody, `${fnSig} must not allocate objects with new`).not.toContain('new ');
      expect(fnBody, `${fnSig} must not allocate arrays`).not.toContain('Array(');
      expect(fnBody, `${fnSig} must not call setLineDash`).not.toContain('setLineDash');
      expect(fnBody, `${fnSig} must not use ! non-null assertions`).not.toMatch(/[\w)\]]!\s*[.[,;)]/);
      expect(fnBody, `${fnSig} must not use any`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    }
  });
});

// =============================================================================
// 15. Round 5.5B: 4F 蚀渊暗渠 (Aqueduct) Corridor Visual Variety,
//     Seamless Channel Continuity, Bounds, LOD, Contrast & Hygiene
// =============================================================================

describe('Round 5.5B: 4F 蚀渊暗渠 (aqueduct) corridor visual variety, seamless channel continuity, bounds & contrast', () => {
  interface PaintedSeg {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly style: string;
  }

  interface PaintedRect {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly style: string;
  }

  interface PaintedEllipse {
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly style: string;
  }

  function extractRects(ops: readonly RecordedOp[]): PaintedRect[] {
    const out: PaintedRect[] = [];
    for (const op of ops) {
      if (op.op !== 'fillRect') continue;
      const m = /^fillRect\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
      if (m !== null) {
        out.push({ x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]), style: op.style ?? '' });
      }
    }
    return out;
  }

  function extractPaintedSegments(ops: readonly RecordedOp[]): PaintedSeg[] {
    const segs: PaintedSeg[] = [];
    let cmds: Array<
      | { readonly t: 'M'; readonly x: number; readonly y: number }
      | { readonly t: 'L'; readonly x: number; readonly y: number }
      | { readonly t: 'Z' }
    > = [];
    for (const op of ops) {
      if (op.op === 'beginPath') {
        cmds = [];
      } else if (op.op === 'moveTo' || op.op === 'lineTo') {
        const m = /^(?:moveTo|lineTo)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          cmds.push({ t: op.op === 'moveTo' ? 'M' : 'L', x: Number(m[1]), y: Number(m[2]) });
        }
      } else if (op.op === 'closePath') {
        cmds.push({ t: 'Z' });
      } else if (op.op === 'stroke') {
        const lw = op.lineWidth ?? 1;
        const cap = op.lineCap ?? 'butt';
        const style = op.style ?? '';
        let mx = 0;
        let my = 0;
        let px = 0;
        let py = 0;
        let hasSub = false;
        for (const cmd of cmds) {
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
          } else {
            if (hasSub && (Math.abs(px - mx) > 1e-6 || Math.abs(py - my) > 1e-6)) {
              segs.push({ x0: px, y0: py, x1: mx, y1: my, lineWidth: lw, lineCap: cap, style });
            }
            px = mx;
            py = my;
          }
        }
      }
    }
    return segs;
  }

  function extractFilledEllipses(ops: readonly RecordedOp[]): PaintedEllipse[] {
    const out: PaintedEllipse[] = [];
    const scaleStack: Array<readonly [number, number]> = [];
    let sx = 1;
    let sy = 1;
    let pending: Array<{ readonly cx: number; readonly cy: number; readonly rx: number; readonly ry: number }> = [];
    for (const op of ops) {
      if (op.op === 'save') {
        scaleStack.push([sx, sy]);
      } else if (op.op === 'restore') {
        const prev = scaleStack.pop();
        if (prev !== undefined) {
          sx = prev[0];
          sy = prev[1];
        } else {
          sx = 1;
          sy = 1;
        }
      } else if (op.op === 'scale') {
        const m = /^scale\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          sx *= Number(m[1]);
          sy *= Number(m[2]);
        }
      } else if (op.op === 'beginPath') {
        pending = [];
      } else if (op.op === 'arc') {
        const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),/.exec(op.geometry);
        if (m !== null) {
          const r = Number(m[3]);
          pending.push({ cx: Number(m[1]), cy: Number(m[2]), rx: Math.abs(r * sx), ry: Math.abs(r * sy) });
        }
      } else if (op.op === 'fill' && pending.length > 0) {
        const style = op.style ?? '';
        for (const e of pending) {
          out.push({ cx: e.cx, cy: e.cy, rx: e.rx, ry: e.ry, style });
        }
      }
    }
    return out;
  }

  function assertStrictTileBounds(
    ops: readonly RecordedOp[],
    ox: number,
    oy: number,
    sz: number,
    label: string,
  ): void {
    const eps = 0.08;
    const scaleStack: Array<readonly [number, number]> = [];
    let sx = 1;
    let sy = 1;

    for (const op of ops) {
      expect(/NaN|Infinity/i.test(op.geometry), `${label} non-finite op: ${op.geometry}`).toBe(false);
      expect(op.op === 'setLineDash', `${label} must never call setLineDash`).toBe(false);
      if (op.op === 'save') {
        scaleStack.push([sx, sy]);
      } else if (op.op === 'restore') {
        const prev = scaleStack.pop();
        if (prev !== undefined) {
          sx = prev[0];
          sy = prev[1];
        } else {
          sx = 1;
          sy = 1;
        }
      } else if (op.op === 'scale') {
        const m = /^scale\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable scale`).not.toBeNull();
        if (m !== null) {
          sx *= Number(m[1]);
          sy *= Number(m[2]);
        }
      } else if (op.op === 'moveTo' || op.op === 'lineTo') {
        const m = /^(?:moveTo|lineTo)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable ${op.op}`).not.toBeNull();
        if (m !== null) {
          const px = Number(m[1]);
          const py = Number(m[2]);
          expect(px, `${label} ${op.op} x >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
          expect(px, `${label} ${op.op} x <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
          expect(py, `${label} ${op.op} y >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
          expect(py, `${label} ${op.op} y <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
        }
      } else if (op.op === 'rect' || op.op === 'fillRect' || op.op === 'strokeRect') {
        const m = /^(?:rect|fillRect|strokeRect)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(
          op.geometry,
        );
        expect(m, `${label} unparseable ${op.op}`).not.toBeNull();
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
        expect(m, `${label} unparseable arc`).not.toBeNull();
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
        expect(px, `${label} painted seg x >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
        expect(px, `${label} painted seg x <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
        expect(py, `${label} painted seg y >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
        expect(py, `${label} painted seg y <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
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

  it('breaks stamp-cloned 4F aqueduct corridors (>=5 distinct signatures per 8-tile H/V run), preserves seamless sluice continuity, exercises all 3 orthogonal layers, and keeps 4F rooms 100% bit-identical', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const size = 48;
    const troughStyle = withAlpha(p4.crackInk, 0.62);
    const mortarStyle = withAlpha(p4.crackInk, 0.78);
    const curbSubStyle = withAlpha(p4.wallTrimSubtle, 0.38);
    const curbHiStyle = withAlpha(p4.wallTrimStrong, 0.18);
    const grateBarStyle = withAlpha(p4.wallTrimSubtle, 0.56);
    const grateShadowStyle = withAlpha(p4.abyssBg, 0.72);
    const weirWashStyle = withAlpha(p4.floorWash, 0.42);
    const weirBevelStyle = withAlpha(p4.wallTrimSubtle, 0.44);
    const shimmerMidStyle = withAlpha(p4.accentMid, 0.18);
    const shimmerBrightStyle = withAlpha(p4.accentBright, 0.12);
    const collarWashStyle = withAlpha(p4.floorWash, 0.44);
    const collarInnerStyle = withAlpha(p4.abyssBg, 0.48);
    const collarBevelStyle = withAlpha(p4.wallTrimSubtle, 0.46);
    const weepFillStyle = withAlpha(p4.abyssBg, 0.82);
    const weepCheekStyle = withAlpha(p4.wallTrimSubtle, 0.42);
    const seepDarkStyle = withAlpha(p4.accentDark, 0.22);
    const seepMidStyle = withAlpha(p4.accentMid, 0.08);
    const seepBrightStyle = withAlpha(p4.accentBright, 0.05);
    const crackInkStyle = withAlpha(p4.crackInk, 0.66);
    const crackLipStyle = withAlpha(p4.wallTrimSubtle, 0.2);

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      const sigs8 = new Set<string>();
      const pureSigs8 = new Set<string>();
      const sigs16 = new Set<string>();
      const jointASet8 = new Set<string>();
      const jointBSet8 = new Set<string>();
      let grateTiles16 = 0;
      let weirTiles16 = 0;
      let collarTiles16 = 0;
      let weepSide0Tiles16 = 0;
      let weepSide1Tiles16 = 0;
      let seepTiles16 = 0;
      let crackTiles16 = 0;

      for (let i = 0; i < 16; i += 1) {
        const gx = horiz ? 6 + i : 3;
        const gy = horiz ? 3 : 6 + i;
        const rec = createRecordingCtx();
        const recRepeat = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[4], gx, gy, 0, 0, size, axis);
        drawThemedFloorSurface(recRepeat.ctx, FLOOR_THEMES[4], gx, gy, 0, 0, size, axis);

        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('miter');
        expect(rec.ops, `4F ${axis} corridor (${gx},${gy}) must be 100% deterministic`).toEqual(recRepeat.ops);
        assertStrictTileBounds(rec.ops, 0, 0, size, `4F ${axis} corridor @48px (${gx},${gy})`);

        const rects = extractRects(rec.ops);
        const segs = extractPaintedSegments(rec.ops);
        const ellipses = extractFilledEllipses(rec.ops);

        const fullSig = rec.ops.map((o) => o.geometry).join('|');
        sigs16.add(fullSig);
        if (i < 8) sigs8.add(fullSig);

        const pureGeomSig = [
          ...segs.map((s) => `S:${s.x0.toFixed(1)},${s.y0.toFixed(1)}-${s.x1.toFixed(1)},${s.y1.toFixed(1)}`),
          ...ellipses.map((e) => `E:${e.cx.toFixed(1)},${e.cy.toFixed(1)},${e.rx.toFixed(1)},${e.ry.toFixed(1)}`),
          ...rects
            .filter(
              (r) =>
                r.style === weirWashStyle ||
                r.style === collarWashStyle ||
                r.style === collarInnerStyle ||
                r.style === weepFillStyle,
            )
            .map((r) => `R:${r.x.toFixed(1)},${r.y.toFixed(1)},${r.w.toFixed(1)},${r.h.toFixed(1)}`),
        ]
          .sort()
          .join('|');
        if (i < 8) pureSigs8.add(pureGeomSig);

        // 1. Seamless central sluice trough & curb rail alignment across every tile seam (0 -> size).
        const troughRects = rects.filter((r) => r.style === troughStyle);
        expect(troughRects.length).toBe(1);
        const tr = troughRects[0];
        expect(tr).toBeDefined();
        if (tr !== undefined) {
          if (horiz) {
            expect(tr.x).toBe(0);
            expect(tr.w).toBe(size);
            expect(Math.abs(tr.y - size * 0.28)).toBeLessThanOrEqual(0.15);
            expect(Math.abs(tr.y + tr.h - size * 0.72)).toBeLessThanOrEqual(0.15);
          } else {
            expect(tr.y).toBe(0);
            expect(tr.h).toBe(size);
            expect(Math.abs(tr.x - size * 0.28)).toBeLessThanOrEqual(0.15);
            expect(Math.abs(tr.x + tr.w - size * 0.72)).toBeLessThanOrEqual(0.15);
          }
        }

        const hasFullRail = (style: string, crossTarget: number): boolean =>
          segs.some((s) =>
            horiz
              ? s.style === style &&
                s.x0 === 0 &&
                s.x1 === size &&
                Math.abs(s.y0 - crossTarget) <= 0.15 &&
                Math.abs(s.y1 - crossTarget) <= 0.15
              : s.style === style &&
                s.y0 === 0 &&
                s.y1 === size &&
                Math.abs(s.x0 - crossTarget) <= 0.15 &&
                Math.abs(s.x1 - crossTarget) <= 0.15,
          );
        expect(hasFullRail(mortarStyle, size * 0.28), `4F ${axis} continuous 0.28 curb groove`).toBe(true);
        expect(hasFullRail(mortarStyle, size * 0.72), `4F ${axis} continuous 0.72 curb groove`).toBe(true);
        const curbLipSegs = segs.filter((s) => s.style === curbSubStyle || s.style === curbHiStyle);
        expect(curbLipSegs.length, `4F ${axis} (${gx},${gy}) exact 3 continuous curb lips`).toBe(3);

        // 2. Layer A: strictly one of 3 variants inside [0.28..0.72].
        const grateBars = segs.filter((s) => s.style === grateBarStyle);
        const grateShadows = segs.filter((s) => s.style === grateShadowStyle);
        const weirRects = rects.filter((r) => r.style === weirWashStyle);
        const collarRects = rects.filter((r) => r.style === collarWashStyle);

        const isGrate = grateBars.length === 3;
        const isWeir = weirRects.length === 2;
        const isCollar = collarRects.length === 2;
        expect(Number(isGrate) + Number(isWeir) + Number(isCollar), `4F ${axis} (${gx},${gy}) exact 1 Layer A variant`).toBe(1);

        if (isGrate) {
          grateTiles16 += 1;
          expect(grateShadows.length).toBe(3);
        } else if (isWeir) {
          weirTiles16 += 1;
          expect(segs.some((s) => s.style === weirBevelStyle)).toBe(true);
          expect(segs.some((s) => s.style === shimmerMidStyle)).toBe(true);
          expect(segs.some((s) => s.style === shimmerBrightStyle)).toBe(true);
          for (const wr of weirRects) {
            const c0 = horiz ? wr.y : wr.x;
            const c1 = horiz ? wr.y + wr.h : wr.x + wr.w;
            expect(c0).toBeGreaterThan(size * 0.28);
            expect(c1).toBeLessThan(size * 0.72);
          }
        } else {
          collarTiles16 += 1;
          expect(rects.filter((r) => r.style === collarInnerStyle).length).toBe(2);
          expect(segs.some((s) => s.style === collarBevelStyle)).toBe(true);
          expect(segs.some((s) => s.style === shimmerMidStyle)).toBe(true);
          for (const cr of collarRects) {
            const c0 = horiz ? cr.y : cr.x;
            const c1 = horiz ? cr.y + cr.h : cr.x + cr.w;
            expect(c0).toBeGreaterThan(size * 0.28);
            expect(c1).toBeLessThan(size * 0.72);
          }
          // Twin collar plates must leave an open center drainage gap around 0.5*size.
          const cAxes = collarRects.map((cr) => (horiz ? [cr.x, cr.x + cr.w] as const : [cr.y, cr.y + cr.h] as const));
          const leftEnd = Math.min(...cAxes.map((a) => a[1]));
          const rightStart = Math.max(...cAxes.map((a) => a[0]));
          expect(rightStart - leftEnd, `4F ${axis} (${gx},${gy}) collar plates center gap`).toBeGreaterThan(size * 0.12);
        }

        // 3. Layer B: staggered transverse flanking slab joints + drainage weep-slots strictly outside trough.
        const slabJoints = segs.filter((s) => {
          if (s.style !== mortarStyle) return false;
          const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 0.05 : Math.abs(s.y0 - s.y1) < 0.05;
          if (!isTrans) return false;
          const axisCoord = horiz ? s.x0 : s.y0;
          return axisCoord > size * 0.1;
        });
        expect(slabJoints.length, `4F ${axis} (${gx},${gy}) must emit 2 staggered catwalk slab joints`).toBe(2);
        let side0Joint = -1;
        let side1Joint = -1;
        for (const sj of slabJoints) {
          const cMax = horiz ? Math.max(sj.y0, sj.y1) : Math.max(sj.x0, sj.x1);
          const aPos = horiz ? sj.x0 : sj.y0;
          if (cMax <= size * 0.28 + 0.15) {
            side0Joint = aPos;
            if (i < 8) jointASet8.add(aPos.toFixed(1));
          } else {
            side1Joint = aPos;
            if (i < 8) jointBSet8.add(aPos.toFixed(1));
          }
        }
        expect(side0Joint).toBeGreaterThan(0);
        expect(side1Joint).toBeGreaterThan(0);
        expect(Math.abs(side0Joint - side1Joint), `4F ${axis} (${gx},${gy}) staggered slab joint separation`).toBeGreaterThanOrEqual(
          size * 0.12 - 0.15,
        );

        const weepRects = rects.filter((r) => r.style === weepFillStyle);
        const weepCheeks = segs.filter((s) => s.style === weepCheekStyle);
        expect(weepCheeks.length).toBe(weepRects.length * 2);
        for (const wr of weepRects) {
          const c0 = horiz ? wr.y : wr.x;
          const c1 = horiz ? wr.y + wr.h : wr.x + wr.w;
          const a0 = horiz ? wr.x : wr.y;
          const a1 = horiz ? wr.x + wr.w : wr.y + wr.h;
          const onSide0 = c0 >= size * 0.2 && c1 <= size * 0.28 + 0.15;
          const onSide1 = c0 >= size * 0.72 - 0.15 && c1 <= size * 0.8;
          expect(onSide0 || onSide1, `4F ${axis} (${gx},${gy}) weep-slot [${c0}..${c1}] stays on curb shoulder`).toBe(true);
          if (onSide0) {
            weepSide0Tiles16 += 1;
            expect(a1 < side0Joint - 0.4 || a0 > side0Joint + 0.4, `4F weep-slot clears side0 joint`).toBe(true);
          } else {
            weepSide1Tiles16 += 1;
            expect(a1 < side1Joint - 0.4 || a0 > side1Joint + 0.4, `4F weep-slot clears side1 joint`).toBe(true);
          }
        }

        // 4. Layer C: restrained verdigris mineral seepage & flanking-curb hairline fractures clear of tile borders.
        const seepEllipses = ellipses.filter(
          (e) => e.style === seepDarkStyle || e.style === seepMidStyle || e.style === seepBrightStyle,
        );
        if (seepEllipses.length > 0) {
          seepTiles16 += 1;
          expect(seepEllipses.length).toBe(3);
        }

        const crackSegs = segs.filter((s) => s.style === crackInkStyle || s.style === crackLipStyle);
        if (crackSegs.length > 0) {
          crackTiles16 += 1;
          for (const cs of crackSegs) {
            const cMin = (horiz ? Math.min(cs.y0, cs.y1) : Math.min(cs.x0, cs.x1)) - cs.lineWidth * 0.5;
            const cMax = (horiz ? Math.max(cs.y0, cs.y1) : Math.max(cs.x0, cs.x1)) + cs.lineWidth * 0.5;
            const aMin = (horiz ? Math.min(cs.x0, cs.x1) : Math.min(cs.y0, cs.y1)) - cs.lineWidth * 0.5;
            const aMax = (horiz ? Math.max(cs.x0, cs.x1) : Math.max(cs.y0, cs.y1)) + cs.lineWidth * 0.5;
            const inCurb0 = cMin >= 0.4 && cMax <= size * 0.22;
            const inCurb1 = cMin >= size * 0.78 && cMax <= size - 0.4;
            expect(inCurb0 || inCurb1, `4F ${axis} (${gx},${gy}) crack [${cMin}..${cMax}] stays in flanking curb`).toBe(true);
            expect(aMin, `4F ${axis} (${gx},${gy}) crack clears leading tile border`).toBeGreaterThan(size * 0.08);
            expect(aMax, `4F ${axis} (${gx},${gy}) crack clears trailing tile border`).toBeLessThan(size * 0.92);
          }
        }
      }

      // Variety & feature coverage assertions (>= 5 distinct signatures per 8-tile H/V run!).
      expect(sigs8.size, `4F ${axis} 8-tile corridor unique signatures >= 5 (got ${sigs8.size})`).toBeGreaterThanOrEqual(5);
      expect(pureSigs8.size, `4F ${axis} 8-tile corridor pure geometry signatures >= 5 (got ${pureSigs8.size})`).toBeGreaterThanOrEqual(5);
      expect(sigs16.size, `4F ${axis} 16-tile corridor unique signatures >= 12 (got ${sigs16.size})`).toBeGreaterThanOrEqual(12);
      expect(jointASet8.size, `4F ${axis} catwalk A joints vary across 8 tiles`).toBeGreaterThanOrEqual(5);
      expect(jointBSet8.size, `4F ${axis} catwalk B joints vary across 8 tiles`).toBeGreaterThanOrEqual(5);
      expect(grateTiles16, `4F ${axis} 16-tile run must exercise Variant 0 iron grates`).toBeGreaterThanOrEqual(2);
      expect(weirTiles16, `4F ${axis} 16-tile run must exercise Variant 1 stone weir-baffles`).toBeGreaterThanOrEqual(2);
      expect(collarTiles16, `4F ${axis} 16-tile run must exercise Variant 2 twin collar plates`).toBeGreaterThanOrEqual(2);
      expect(weepSide0Tiles16, `4F ${axis} 16-tile run must exercise side-0 curb weep-slots`).toBeGreaterThanOrEqual(2);
      expect(weepSide1Tiles16, `4F ${axis} 16-tile run must exercise side-1 curb weep-slots`).toBeGreaterThanOrEqual(2);
      expect(seepTiles16, `4F ${axis} 16-tile run must exercise verdigris mineral seepage`).toBeGreaterThanOrEqual(3);
      expect(crackTiles16, `4F ${axis} 16-tile run must exercise flanking-curb hairline cracks`).toBeGreaterThanOrEqual(2);
    }

    // 5. 4F room tiles (`corridorAxis === 'none'`) stay 100% deterministic & untouched by corridor-only styles.
    //    (Note: Round 5.5C + Audit #2 aligned 4F room seepage/dampness to accentDark@0.22 & accentMid@0.08 for deltaL<=0.022;
    //     shimmerBrightStyle = accentBright@0.12 remains strictly corridor-only alongside weir/collar/weep/crack styles.)
    const corridorOnlyStyles = [
      weirWashStyle,
      weirBevelStyle,
      collarWashStyle,
      collarInnerStyle,
      collarBevelStyle,
      weepFillStyle,
      weepCheekStyle,
      shimmerBrightStyle,
      crackInkStyle,
      crackLipStyle,
    ] as const;
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const roomOmitted = createRecordingCtx();
        const roomExplicit = createRecordingCtx();
        drawThemedFloorSurface(roomOmitted.ctx, FLOOR_THEMES[4], gx, gy, 0, 0, size);
        drawThemedFloorSurface(roomExplicit.ctx, FLOOR_THEMES[4], gx, gy, 0, 0, size, 'none');
        expect(roomOmitted.ops).toEqual(roomExplicit.ops);
        for (const forbidden of corridorOnlyStyles) {
          expect(
            roomExplicit.styles.includes(forbidden),
            `4F room (${gx},${gy}) must not bleed corridor style ${forbidden}`,
          ).toBe(false);
        }
      }
    }
  });

  it('enforces strict bounds across [6,8,10,12,15,16,24,40,48,64] and (-96,-144), clean <16px LOD gating, L<=0.022 & deltaL<=0.022, Normal & Machado P/D/T CVD >=4.5:1, zero WITH_ALPHA_CACHE churn, polluted lineCap/lineJoin parity & zero-alloc static hygiene', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const grateBarStyle = withAlpha(p4.wallTrimSubtle, 0.56);
    const weirWashStyle = withAlpha(p4.floorWash, 0.42);
    const weirShadowStyle = withAlpha(p4.abyssBg, 0.76);
    const collarWashStyle = withAlpha(p4.floorWash, 0.44);
    const weepFillStyle = withAlpha(p4.abyssBg, 0.82);
    const seepDarkStyle = withAlpha(p4.accentDark, 0.22);
    const crackInkStyle = withAlpha(p4.crackInk, 0.66);
    const shimmerMidStyle = withAlpha(p4.accentMid, 0.18);
    const shimmerBrightStyle = withAlpha(p4.accentBright, 0.12);

    // 1. Locate representative coordinates exercising all 3 Layer A variants + weathering for H & V.
    let horizontalSeepCoord: readonly [number, number] | null = null;
    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      const pickedCoords: Array<readonly [number, number]> = [];
      const allWeirCoords: Array<readonly [number, number]> = [];
      let foundGrate = false;
      let foundWeir = false;
      let foundCollar = false;
      let foundWeep = false;
      let foundSeep = false;
      let foundCrack = false;
      for (let i = 0; i < 32; i += 1) {
        const gx = horiz ? 6 + i : 3;
        const gy = horiz ? 3 : 6 + i;
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[4], gx, gy, 0, 0, 48, axis);
        const hasGrate = rec.styles.includes(grateBarStyle);
        const hasWeir = rec.styles.includes(weirWashStyle);
        const hasCollar = rec.styles.includes(collarWashStyle);
        const hasWeep = rec.styles.includes(weepFillStyle);
        const hasSeep = rec.counts.fill > 0;
        const hasCrack = rec.styles.includes(crackInkStyle);
        if (hasWeir) {
          allWeirCoords.push([gx, gy]);
        }
        if (horiz && hasSeep && horizontalSeepCoord === null) {
          horizontalSeepCoord = [gx, gy];
        }
        const want =
          (!foundGrate && hasGrate) ||
          (!foundWeir && hasWeir) ||
          (!foundCollar && hasCollar) ||
          (!foundWeep && hasWeep) ||
          (!foundSeep && hasSeep) ||
          (!foundCrack && hasCrack);
        if (want) {
          pickedCoords.push([gx, gy]);
          if (hasGrate) foundGrate = true;
          if (hasWeir) foundWeir = true;
          if (hasCollar) foundCollar = true;
          if (hasWeep) foundWeep = true;
          if (hasSeep) foundSeep = true;
          if (hasCrack) foundCrack = true;
        }
      }
      expect(
        foundGrate && foundWeir && foundCollar && foundWeep && foundSeep && foundCrack,
        `4F ${axis} must cover all 3 Layer A variants + weep + seepage + crack`,
      ).toBe(true);
      expect(allWeirCoords.length, `4F ${axis} must exercise multiple Variant 1 weir tiles`).toBeGreaterThanOrEqual(4);
      pickedCoords.push([-5, -9]);

      // Bounds, <16px LOD gating, cross-size RNG invariance, negative origins & polluted lineCap/lineJoin parity.
      const detailStyles = [
        grateBarStyle,
        weirWashStyle,
        collarWashStyle,
        weepFillStyle,
        seepDarkStyle,
        crackInkStyle,
        shimmerMidStyle,
        shimmerBrightStyle,
      ] as const;

      const featureFlagsByCoord = new Map<string, string>();
      for (const sz of [6, 8, 10, 12, 15, 16, 24, 40, 48, 64] as const) {
        for (const [ox, oy] of [
          [0, 0],
          [48, 96],
          [-96, -144],
        ] as const) {
          for (const [gx, gy] of pickedCoords) {
            const recA = createRecordingCtx();
            const recB = createRecordingCtx();
            recA.ctx.lineCap = 'round';
            recA.ctx.lineJoin = 'bevel';
            recB.ctx.lineCap = 'square';
            recB.ctx.lineJoin = 'round';
            drawThemedFloorSurface(recA.ctx, FLOOR_THEMES[4], gx, gy, ox, oy, sz, axis);
            drawThemedFloorSurface(recB.ctx, FLOOR_THEMES[4], gx, gy, ox, oy, sz, axis);

            expect(recA.getSaveDepth()).toBe(0);
            expect(recB.getSaveDepth()).toBe(0);
            expect(recA.ctx.lineCap).toBe('butt');
            expect(recA.ctx.lineJoin).toBe('miter');
            expect(recA.ops, `4F ${axis} @${sz}px (${gx},${gy}) polluted lineCap/lineJoin parity`).toEqual(recB.ops);
            assertStrictTileBounds(recA.ops, ox, oy, sz, `4F ${axis} @${sz}px (${gx},${gy})@(${ox},${oy})`);

            if (sz < 16) {
              expect(recA.counts.fill, `4F ${axis} @${sz}px must omit seepage ellipses < 16px`).toBe(0);
              for (const ds of detailStyles) {
                expect(recA.styles.includes(ds), `4F ${axis} @${sz}px must gate ${ds} at >= 16px`).toBe(false);
              }
            } else if (ox === 0 && oy === 0) {
              // Cross-size RNG/feature invariance across [16, 24, 40, 48, 64].
              const variantSig = [
                recA.styles.includes(grateBarStyle) ? 'G' : '',
                recA.styles.includes(weirWashStyle) ? 'W' : '',
                recA.styles.includes(collarWashStyle) ? 'C' : '',
                recA.styles.includes(weepFillStyle) ? 'P' : '',
                recA.counts.fill > 0 ? 'S' : '',
                recA.styles.includes(crackInkStyle) ? 'K' : '',
              ].join('');
              const key = `${gx},${gy}`;
              const prev = featureFlagsByCoord.get(key);
              if (prev === undefined) {
                featureFlagsByCoord.set(key, variantSig);
              } else {
                expect(variantSig, `4F ${axis} (${key}) feature invariance @${sz}px`).toBe(prev);
              }
            }
          }
        }
      }

      // [RedTeam R1/R2 P1 #2] Sweep ALL Variant 1 weir tiles across the 32-tile run:
      // - At size=16 and size=23 (just below >=24 gate): zero secondary micro-glint strokes,
      //   and primary shimmer stays strictly clear of both weir-baffle shadow strokes.
      // - At size=24 and size=48: BOTH primary shimmer and secondary micro-glint are strictly
      //   disjoint beyond .toFixed(1) rounding (centerSep > minDisjoint + 0.1) AND strictly clear
      //   of both Baffle 1 and Baffle 2 painted shadow strokes.
      for (const [wgx, wgy] of allWeirCoords) {
        for (const subSz of [16, 23] as const) {
          const recSub = createRecordingCtx();
          drawThemedFloorSurface(recSub.ctx, FLOOR_THEMES[4], wgx, wgy, 0, 0, subSz, axis);
          const subSegs = extractPaintedSegments(recSub.ops);
          expect(
            subSegs.filter((s) => s.style === shimmerBrightStyle).length,
            `4F ${axis} Variant 1 (${wgx},${wgy}) @${subSz}px must omit secondary micro-glint (<24px)`,
          ).toBe(0);
          const subMid = subSegs.find((s) => s.style === shimmerMidStyle);
          const subShadows = subSegs.filter((s) => s.style === weirShadowStyle);
          expect(subMid).toBeDefined();
          expect(subShadows.length).toBeGreaterThanOrEqual(2);
          if (subMid !== undefined) {
            const midC = horiz ? subMid.y0 : subMid.x0;
            const midMin = midC - subMid.lineWidth * 0.5;
            const midMax = midC + subMid.lineWidth * 0.5;
            let b1Max = -Infinity;
            let b2Min = Infinity;
            for (const bs of subShadows) {
              const lo = (horiz ? Math.min(bs.y0, bs.y1) : Math.min(bs.x0, bs.x1)) - bs.lineWidth * 0.5;
              const hi = (horiz ? Math.max(bs.y0, bs.y1) : Math.max(bs.x0, bs.x1)) + bs.lineWidth * 0.5;
              if ((lo + hi) * 0.5 < subSz * 0.5) {
                if (hi > b1Max) b1Max = hi;
              } else if (lo < b2Min) {
                b2Min = lo;
              }
            }
            expect(midMin, `4F ${axis} (${wgx},${wgy}) @${subSz}px shimmer clears Baffle 1`).toBeGreaterThan(b1Max);
            expect(midMax, `4F ${axis} (${wgx},${wgy}) @${subSz}px shimmer clears Baffle 2`).toBeLessThan(b2Min);
          }
        }

        for (const sz of [24, 48] as const) {
          const recW = createRecordingCtx();
          drawThemedFloorSurface(recW.ctx, FLOOR_THEMES[4], wgx, wgy, 0, 0, sz, axis);
          const segs = extractPaintedSegments(recW.ops);
          const midSegs = segs.filter((s) => s.style === shimmerMidStyle);
          const glintSegs = segs.filter((s) => s.style === shimmerBrightStyle);
          const shadowSegs = segs.filter((s) => s.style === weirShadowStyle);
          expect(midSegs.length, `4F ${axis} Variant 1 (${wgx},${wgy}) @${sz}px primary shimmer present`).toBe(1);
          expect(glintSegs.length, `4F ${axis} Variant 1 (${wgx},${wgy}) @${sz}px secondary micro-glint present`).toBe(1);
          expect(shadowSegs.length, `4F ${axis} Variant 1 (${wgx},${wgy}) @${sz}px weir baffle shadows present`).toBeGreaterThanOrEqual(2);
          const mSeg = midSegs[0];
          const gSeg = glintSegs[0];
          expect(mSeg).toBeDefined();
          expect(gSeg).toBeDefined();
          if (mSeg !== undefined && gSeg !== undefined) {
            const midCross = horiz ? mSeg.y0 : mSeg.x0;
            const glintCross = horiz ? gSeg.y0 : gSeg.x0;
            const centerSep = Math.abs(glintCross - midCross);
            const minDisjoint = (mSeg.lineWidth + gSeg.lineWidth) * 0.5;
            expect(
              centerSep,
              `4F ${axis} Variant 1 (${wgx},${wgy}) @${sz}px shimmer/glint separation ${centerSep.toFixed(3)} > ${(minDisjoint + 0.1).toFixed(3)}`,
            ).toBeGreaterThan(minDisjoint + 0.1);

            let b1Max = -Infinity;
            let b2Min = Infinity;
            for (const bs of shadowSegs) {
              const lo = (horiz ? Math.min(bs.y0, bs.y1) : Math.min(bs.x0, bs.x1)) - bs.lineWidth * 0.5;
              const hi = (horiz ? Math.max(bs.y0, bs.y1) : Math.max(bs.x0, bs.x1)) + bs.lineWidth * 0.5;
              if ((lo + hi) * 0.5 < sz * 0.5) {
                if (hi > b1Max) b1Max = hi;
              } else if (lo < b2Min) {
                b2Min = lo;
              }
            }
            for (const [lbl, seg, c] of [
              ['primary shimmer', mSeg, midCross],
              ['secondary micro-glint', gSeg, glintCross],
            ] as const) {
              expect(
                c - seg.lineWidth * 0.5,
                `4F ${axis} Variant 1 (${wgx},${wgy}) @${sz}px ${lbl} clears Baffle 1 shadow (${b1Max.toFixed(3)})`,
              ).toBeGreaterThan(b1Max + 0.05);
              expect(
                c + seg.lineWidth * 0.5,
                `4F ${axis} Variant 1 (${wgx},${wgy}) @${sz}px ${lbl} clears Baffle 2 shadow (${b2Min.toFixed(3)})`,
              ).toBeLessThan(b2Min - 0.05);
            }
          }
        }
      }
    }

    // 2. Contrast & restraint: max floor luminance <= 0.022, weathering/shimmer deltaL <= 0.022,
    //    and Normal + Machado P/D/T CVD >= 4.5:1 against ALL foreground tokens & ALL 11 room markers.
    const blendOverRgb = (
      fgHex: string,
      bg: { readonly r: number; readonly g: number; readonly b: number },
      a: number,
    ) => {
      const fg = hexToRgb(fgHex);
      return {
        r: fg.r * a + bg.r * (1 - a),
        g: fg.g * a + bg.g * (1 - a),
        b: fg.b * a + bg.b * (1 - a),
      };
    };

    const baseRgb = hexToRgb(p4.floorBase);
    const catwalkRgb = blendHex(p4.floorWash, p4.floorBase, 0.56);
    const troughRgb = blendHex(p4.crackInk, p4.floorBase, 0.62);
    const weirRgb = blendHex(p4.floorWash, p4.floorBase, 0.42);
    const collarOuterRgb = blendHex(p4.floorWash, p4.floorBase, 0.44);
    const collarInnerRgb = blendOverRgb(p4.abyssBg, collarOuterRgb, 0.48);
    const weepRgb = blendOverRgb(p4.abyssBg, catwalkRgb, 0.82);

    const floorSurfaces = [
      ['4F corridor floorBase', baseRgb],
      ['4F corridor catwalk (floorWash@0.56)', catwalkRgb],
      ['4F corridor trough (crackInk@0.62)', troughRgb],
      ['4F corridor weir-baffle (floorWash@0.42)', weirRgb],
      ['4F corridor collar outer (floorWash@0.44)', collarOuterRgb],
      ['4F corridor collar inner (abyssBg@0.48)', collarInnerRgb],
      ['4F corridor weep-slot (abyssBg@0.82)', weepRgb],
    ] as const;

    for (const [label, bgRgb] of floorSurfaces) {
      const lum = rgbLuminance(bgRgb.r, bgRgb.g, bgRgb.b);
      expect(lum, `${label} luminance L=${lum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
    }

    // [RedTeam P1 #1] Weathering & water specular streaks strictly satisfy deltaL <= 0.022 over
    // their actual substrates — including ACTUAL sequentially stacked rendered seepage ellipses
    // parsed straight from fill() ops, which must ALSO stay strictly darker than 4F wallCap!
    const catwalkLum = rgbLuminance(catwalkRgb.r, catwalkRgb.g, catwalkRgb.b);
    const troughLum = rgbLuminance(troughRgb.r, troughRgb.g, troughRgb.b);
    const wallCapRgb = hexToRgb(p4.wallCap);
    const wallCapLum = rgbLuminance(wallCapRgb.r, wallCapRgb.g, wallCapRgb.b);
    const curbGrooveRgb = blendOverRgb(p4.crackInk, catwalkRgb, 0.78);
    const detailBlends = [
      ['water shimmer mid (accentMid@0.18 over trough)', blendOverRgb(p4.accentMid, troughRgb, 0.18), troughLum],
      ['water shimmer bright (accentBright@0.12 over trough)', blendOverRgb(p4.accentBright, troughRgb, 0.12), troughLum],
      ['crack catchlight (wallTrimSubtle@0.20 over catwalk)', blendOverRgb(p4.wallTrimSubtle, catwalkRgb, 0.2), catwalkLum],
    ] as const;
    for (const [label, blendedRgb, subLum] of detailBlends) {
      const deltaL = Math.abs(rgbLuminance(blendedRgb.r, blendedRgb.g, blendedRgb.b) - subLum);
      expect(deltaL, `${label} deltaL=${deltaL.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
    }

    // Parse the actual rendered seepage ellipse rgba(r,g,b,a) layers directly from drawThemedFloorSurface.
    const parseRgba = (style: string): { readonly r: number; readonly g: number; readonly b: number; readonly a: number } => {
      const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(style);
      if (m === null) {
        throw new Error(`Expected rgba() style for seepage ellipse, got: ${style}`);
      }
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: Number(m[4]) };
    };
    const compositeRgba = (
      fg: { readonly r: number; readonly g: number; readonly b: number; readonly a: number },
      bg: { readonly r: number; readonly g: number; readonly b: number },
    ) => ({
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
    });

    expect(horizontalSeepCoord, '4F horizontal must locate a seepage tile').not.toBeNull();
    let renderedSeepLayers: Array<{ readonly r: number; readonly g: number; readonly b: number; readonly a: number }> = [];
    if (horizontalSeepCoord !== null) {
      const [sgx, sgy] = horizontalSeepCoord;
      const recSeep = createRecordingCtx();
      drawThemedFloorSurface(recSeep.ctx, FLOOR_THEMES[4], sgx, sgy, 0, 0, 48, 'horizontal');
      const ellipses = extractFilledEllipses(recSeep.ops);
      renderedSeepLayers = ellipses.map((e) => parseRgba(e.style));
    }
    expect(renderedSeepLayers.length, 'must capture all 3 rendered seepage ellipse layers').toBe(3);
    const [seepL0, seepL1, seepL2] = renderedSeepLayers;
    expect(seepL0).toBeDefined();
    expect(seepL1).toBeDefined();
    expect(seepL2).toBeDefined();
    if (seepL0 !== undefined && seepL1 !== undefined && seepL2 !== undefined) {
      const seepageSubstrates = [
        ['catwalk', catwalkRgb],
        ['curbGroove', curbGrooveRgb],
        ['trough', troughRgb],
        ['floorBase', baseRgb],
      ] as const;
      for (const [subName, subRgb] of seepageSubstrates) {
        const subLum = rgbLuminance(subRgb.r, subRgb.g, subRgb.b);
        const afterDark = compositeRgba(seepL0, subRgb);
        const afterDarkMid = compositeRgba(seepL1, afterDark);
        const afterDarkBright = compositeRgba(seepL2, afterDark);
        const afterTriple = compositeRgba(seepL2, afterDarkMid);
        for (const [stackLabel, rgb] of [
          [`${subName}->dark`, afterDark],
          [`${subName}->dark->mid`, afterDarkMid],
          [`${subName}->dark->bright`, afterDarkBright],
          [`${subName}->dark->mid->bright`, afterTriple],
        ] as const) {
          const lum = rgbLuminance(rgb.r, rgb.g, rgb.b);
          const dL = Math.abs(lum - subLum);
          expect(dL, `seepage stack ${stackLabel} deltaL=${dL.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
          expect(lum, `seepage stack ${stackLabel} L=${lum.toFixed(5)} < 4F wallCap L=${wallCapLum.toFixed(5)}`).toBeLessThan(wallCapLum);
        }
      }
    }

    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;
    const allElevenRoomMarkers: Readonly<Record<Exclude<RoomMarker, 'none'>, string>> = {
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
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ...Object.entries(allElevenRoomMarkers).map(([k, v]) => [`marker:${k}`, v] as const),
    ];

    for (const [surfLabel, bgRgb] of floorSurfaces) {
      const bgLum = rgbLuminance(bgRgb.r, bgRgb.g, bgRgb.b);
      for (const [fgLabel, fgHex] of allTokens) {
        const fgRgb = hexToRgb(fgHex);
        const normalCr = lumContrastRatio(rgbLuminance(fgRgb.r, fgRgb.g, fgRgb.b), bgLum);
        expect(normalCr, `${surfLabel} vs ${fgLabel} [Normal] = ${normalCr.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of cvdModes) {
          const cvdCr = lumContrastRatio(
            simulatedLuminanceRgb(fgRgb.r, fgRgb.g, fgRgb.b, matrix),
            simulatedLuminanceRgb(bgRgb.r, bgRgb.g, bgRgb.b, matrix),
          );
          expect(cvdCr, `${surfLabel} vs ${fgLabel} [${modeName}] = ${cvdCr.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // 3. Zero WITH_ALPHA_CACHE churn across two distant 100-tile 4F corridor windows.
    const win1Rgba = new Set<string>();
    const win2Rgba = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      for (const axis of ['horizontal', 'vertical'] as const) {
        const r1 = createRecordingCtx();
        drawThemedFloorSurface(r1.ctx, FLOOR_THEMES[4], i, 3, 0, 0, 48, axis);
        for (const token of extractUniqueRgbaTokens(r1.styles)) win1Rgba.add(token);

        const r2 = createRecordingCtx();
        drawThemedFloorSurface(r2.ctx, FLOOR_THEMES[4], 240 + i, 180, 0, 0, 48, axis);
        for (const token of extractUniqueRgbaTokens(r2.styles)) win2Rgba.add(token);
      }
    }
    expect(win1Rgba.size, `4F corridor finite constant rgba set (got ${win1Rgba.size})`).toBeLessThanOrEqual(24);
    expect(Array.from(win2Rgba).sort()).toEqual(Array.from(win1Rgba).sort());

    // 4. Static hygiene check for drawAqueductCurbWeepSlot & drawAqueductCorridor.
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    for (const fnSig of ['function drawAqueductCurbWeepSlot(', 'function drawAqueductCorridor('] as const) {
      const fnStart = themesSrc.indexOf(fnSig);
      expect(fnStart, `src/render/floorThemes.ts must define ${fnSig}`).toBeGreaterThan(-1);
      const fnEnd = themesSrc.indexOf('\n}\n', fnStart + 1);
      expect(fnEnd).toBeGreaterThan(fnStart);
      const fnBody = themesSrc.slice(fnStart, fnEnd + 2);
      expect(fnBody, `${fnSig} must not use template literals`).not.toContain('`');
      expect(fnBody, `${fnSig} must not allocate closures`).not.toContain('=>');
      expect(fnBody, `${fnSig} must not allocate objects with new`).not.toContain('new ');
      expect(fnBody, `${fnSig} must not allocate arrays`).not.toContain('Array(');
      expect(fnBody, `${fnSig} must not call push`).not.toContain('.push(');
      expect(fnBody, `${fnSig} must not call map`).not.toContain('.map(');
      expect(fnBody, `${fnSig} must not call filter`).not.toContain('.filter(');
      expect(fnBody, `${fnSig} must not call setLineDash`).not.toContain('setLineDash');
      expect(fnBody, `${fnSig} must not call Math.random`).not.toContain('Math.random');
      expect(fnBody, `${fnSig} must not use ! non-null assertions`).not.toMatch(/[\w)\]]!\s*[.[,;)]/);
      expect(fnBody, `${fnSig} must not use any`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    }
  });
});

// =============================================================================
// 16. Round 5.5C: 4F 蚀渊暗渠 (Aqueduct) Room Floor Anchor Upgrade +
//     4F Wall-Cap Variant-1 Sluice-Arch Relief
// =============================================================================

describe('Round 5.5C: 4F 蚀渊暗渠 room anchor upgrade (riveted grates + sluice-valve catch-basins) & 4F wall-cap variant=1 sluice-arch relief', () => {
  interface SegOp {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly style: string;
  }

  interface ArcOp {
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly start: number;
    readonly end: number;
    readonly rx: number;
    readonly ry: number;
    readonly mode: 'fill' | 'stroke';
    readonly lineWidth: number;
    readonly style: string;
    readonly prevMoveTo: readonly [number, number] | null;
  }

  interface RectOp {
    readonly op: 'fillRect' | 'strokeRect';
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly lineWidth: number;
    readonly style: string;
  }

  function requireValue<T>(value: T | null | undefined, label: string): T {
    expect(value, label).toBeDefined();
    expect(value, label).not.toBeNull();
    if (value === null || value === undefined) {
      throw new Error(`Expected defined value for ${label}`);
    }
    return value;
  }

  function parseSegments(ops: readonly RecordedOp[]): SegOp[] {
    const out: SegOp[] = [];
    let cmds: Array<
      | { readonly t: 'M'; readonly x: number; readonly y: number }
      | { readonly t: 'L'; readonly x: number; readonly y: number }
      | { readonly t: 'Z' }
    > = [];
    for (const op of ops) {
      if (op.op === 'beginPath') {
        cmds = [];
      } else if (op.op === 'moveTo' || op.op === 'lineTo') {
        const m = /^(?:moveTo|lineTo)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          cmds.push({ t: op.op === 'moveTo' ? 'M' : 'L', x: Number(m[1]), y: Number(m[2]) });
        }
      } else if (op.op === 'closePath') {
        cmds.push({ t: 'Z' });
      } else if (op.op === 'stroke') {
        const lw = op.lineWidth ?? 1;
        const cap = op.lineCap ?? 'butt';
        const style = op.style ?? '';
        let mx = 0;
        let my = 0;
        let px = 0;
        let py = 0;
        let hasSub = false;
        for (const cmd of cmds) {
          if (cmd.t === 'M') {
            mx = cmd.x;
            my = cmd.y;
            px = cmd.x;
            py = cmd.y;
            hasSub = true;
          } else if (cmd.t === 'L') {
            if (hasSub) {
              out.push({ x0: px, y0: py, x1: cmd.x, y1: cmd.y, lineWidth: lw, lineCap: cap, style });
            }
            px = cmd.x;
            py = cmd.y;
          } else {
            if (hasSub && (Math.abs(px - mx) > 1e-6 || Math.abs(py - my) > 1e-6)) {
              out.push({ x0: px, y0: py, x1: mx, y1: my, lineWidth: lw, lineCap: cap, style });
            }
            px = mx;
            py = my;
          }
        }
      }
    }
    return out;
  }

  function parseArcs(ops: readonly RecordedOp[]): ArcOp[] {
    const out: ArcOp[] = [];
    const scaleStack: Array<readonly [number, number]> = [];
    let sx = 1;
    let sy = 1;
    let lastMove: readonly [number, number] | null = null;
    let pending: Array<{
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
      readonly start: number;
      readonly end: number;
      readonly rx: number;
      readonly ry: number;
      readonly prevMoveTo: readonly [number, number] | null;
    }> = [];
    for (const op of ops) {
      if (op.op === 'save') {
        scaleStack.push([sx, sy]);
      } else if (op.op === 'restore') {
        const prev = scaleStack.pop();
        if (prev !== undefined) {
          sx = prev[0];
          sy = prev[1];
        } else {
          sx = 1;
          sy = 1;
        }
      } else if (op.op === 'scale') {
        const m = /^scale\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          sx *= Number(m[1]);
          sy *= Number(m[2]);
        }
      } else if (op.op === 'beginPath') {
        pending = [];
        lastMove = null;
      } else if (op.op === 'moveTo') {
        const m = /^moveTo\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        lastMove = m !== null ? [Number(m[1]), Number(m[2])] : null;
      } else if (op.op === 'lineTo' || op.op === 'closePath' || op.op === 'rect') {
        lastMove = null;
      } else if (op.op === 'arc') {
        const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(
          op.geometry,
        );
        if (m !== null) {
          const r = Number(m[3]);
          pending.push({
            cx: Number(m[1]),
            cy: Number(m[2]),
            r,
            start: Number(m[4]),
            end: Number(m[5]),
            rx: Math.abs(r * sx),
            ry: Math.abs(r * sy),
            prevMoveTo: lastMove,
          });
        }
        lastMove = null;
      } else if ((op.op === 'fill' || op.op === 'stroke') && pending.length > 0) {
        const style = op.style ?? '';
        const lw = op.op === 'stroke' ? (op.lineWidth ?? 1) : 0;
        for (const a of pending) {
          out.push({
            cx: a.cx,
            cy: a.cy,
            r: a.r,
            start: a.start,
            end: a.end,
            rx: a.rx,
            ry: a.ry,
            mode: op.op,
            lineWidth: lw,
            style,
            prevMoveTo: a.prevMoveTo,
          });
        }
      }
    }
    return out;
  }

  function parseRects(ops: readonly RecordedOp[]): RectOp[] {
    const out: RectOp[] = [];
    for (const op of ops) {
      if (op.op !== 'fillRect' && op.op !== 'strokeRect') continue;
      const m = /^(?:fillRect|strokeRect)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(
        op.geometry,
      );
      if (m !== null) {
        out.push({
          op: op.op,
          x: Number(m[1]),
          y: Number(m[2]),
          w: Number(m[3]),
          h: Number(m[4]),
          lineWidth: op.op === 'strokeRect' ? (op.lineWidth ?? 1) : 0,
          style: op.style ?? '',
        });
      }
    }
    return out;
  }

  function assertStrictPaintedTileBounds(
    ops: readonly RecordedOp[],
    ox: number,
    oy: number,
    sz: number,
    label: string,
  ): void {
    const eps = 0.08;
    for (const op of ops) {
      expect(/NaN|Infinity/i.test(op.geometry), `${label} non-finite op: ${op.geometry}`).toBe(false);
      expect(op.op === 'setLineDash', `${label} must never call setLineDash`).toBe(false);
    }

    for (const r of parseRects(ops)) {
      const hw = r.op === 'strokeRect' ? r.lineWidth * 0.5 : 0;
      expect(r.w, `${label} ${r.op} w >= 0`).toBeGreaterThanOrEqual(0);
      expect(r.h, `${label} ${r.op} h >= 0`).toBeGreaterThanOrEqual(0);
      expect(r.x - hw, `${label} ${r.op} xMin >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
      expect(r.x + r.w + hw, `${label} ${r.op} xMax <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
      expect(r.y - hw, `${label} ${r.op} yMin >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
      expect(r.y + r.h + hw, `${label} ${r.op} yMax <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
    }

    for (const s of parseSegments(ops)) {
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
        expect(px, `${label} painted seg x >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
        expect(px, `${label} painted seg x <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
        expect(py, `${label} painted seg y >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
        expect(py, `${label} painted seg y <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
      }
    }

    for (const a of parseArcs(ops)) {
      const hw = a.mode === 'stroke' ? a.lineWidth * 0.5 : 0;
      expect(a.r, `${label} arc r >= 0`).toBeGreaterThanOrEqual(0);
      expect(a.cx - a.rx - hw, `${label} painted arc xMin >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
      expect(a.cx + a.rx + hw, `${label} painted arc xMax <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
      expect(a.cy - a.ry - hw, `${label} painted arc yMin >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
      expect(a.cy + a.ry + hw, `${label} painted arc yMax <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
    }
  }

  function assertReliefBoxBounds(
    ops: readonly RecordedOp[],
    style: string,
    bx: number,
    by: number,
    bw: number,
    bh: number,
    label: string,
    includeStrokeWidth: boolean,
  ): void {
    const eps = 0.12;
    const segs = parseSegments(ops).filter((s) => s.style === style);
    const arcs = parseArcs(ops).filter((a) => a.mode === 'stroke' && a.style === style);
    expect(segs.length + arcs.length, `${label} must emit stroked geometry`).toBeGreaterThan(0);

    for (const s of segs) {
      const dx = s.x1 - s.x0;
      const dy = s.y1 - s.y0;
      const len = Math.hypot(dx, dy);
      if (len <= 1e-6) continue;
      const hw = includeStrokeWidth ? s.lineWidth * 0.5 : 0;
      const capExt = includeStrokeWidth && (s.lineCap === 'square' || s.lineCap === 'round') ? hw : 0;
      const nx = (-dy / len) * hw;
      const ny = (dx / len) * hw;
      const cx = (dx / len) * capExt;
      const cy = (dy / len) * capExt;
      for (const [px, py] of [
        [s.x0 + nx - cx, s.y0 + ny - cy],
        [s.x0 - nx - cx, s.y0 - ny - cy],
        [s.x1 + nx + cx, s.y1 + ny + cy],
        [s.x1 - nx + cx, s.y1 - ny + cy],
      ] as const) {
        expect(px, `${label} seg x >= ${bx.toFixed(2)}`).toBeGreaterThanOrEqual(bx - eps);
        expect(px, `${label} seg x <= ${(bx + bw).toFixed(2)}`).toBeLessThanOrEqual(bx + bw + eps);
        expect(py, `${label} seg y >= ${by.toFixed(2)}`).toBeGreaterThanOrEqual(by - eps);
        expect(py, `${label} seg y <= ${(by + bh).toFixed(2)}`).toBeLessThanOrEqual(by + bh + eps);
      }
    }

    for (const a of arcs) {
      const hw = includeStrokeWidth ? a.lineWidth * 0.5 : 0;
      const samplePts: Array<readonly [number, number]> = [
        [a.cx + a.r * Math.cos(a.start), a.cy + a.r * Math.sin(a.start)],
        [a.cx + a.r * Math.cos(a.end), a.cy + a.r * Math.sin(a.end)],
      ];
      if (Math.abs(a.start - Math.PI) < 0.05 && Math.abs(a.end) < 0.05) {
        samplePts.push([a.cx, a.cy - a.r]);
      }
      for (const [px, py] of samplePts) {
        expect(px - hw, `${label} arc xMin >= ${bx.toFixed(2)}`).toBeGreaterThanOrEqual(bx - eps);
        expect(px + hw, `${label} arc xMax <= ${(bx + bw).toFixed(2)}`).toBeLessThanOrEqual(bx + bw + eps);
        expect(py - hw, `${label} arc yMin >= ${by.toFixed(2)}`).toBeGreaterThanOrEqual(by - eps);
        expect(py + hw, `${label} arc yMax <= ${(by + bh).toFixed(2)}`).toBeLessThanOrEqual(by + bh + eps);
      }
    }
  }

  function extractUniqueRgba(styles: readonly string[]): string[] {
    const set = new Set<string>();
    const re = /rgba\([^)]+\)/g;
    for (const s of styles) {
      const matches = s.match(re);
      if (matches !== null) {
        for (const m of matches) set.add(m);
      }
    }
    return Array.from(set).sort();
  }

  it('upgrades 4F rooms with riveted/specular 3-bar grates + sparse even-parity sluice-valve catch-basins (0 cardinal adjacency, 0 strokeRect on valves, 0 corridor bleed, distinct from 1F/2F/3F/5F)', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const size = 48;
    const grateBarStyle = withAlpha(p4.wallTrimSubtle, 0.56);
    const rivetSocketStyle = withAlpha(p4.crackInk, 0.72);
    const rivetCapStyle = withAlpha(p4.wallTrimStrong, 0.2);
    const waterSpecularStyle = withAlpha(p4.accentMid, 0.18);
    const seepDarkStyle = withAlpha(p4.accentDark, 0.22);
    const seepBrightStyle = withAlpha(p4.accentBright, 0.05);
    const valveBedStyle = withAlpha(p4.crackInk, 0.56);
    const valveRibShadowStyle = withAlpha(p4.abyssBg, 0.68);
    const valveRibStyle = withAlpha(p4.wallTrimSubtle, 0.38);
    const valveGrooveStyle = withAlpha(p4.crackInk, 0.76);
    const valveCatchlightStyle = withAlpha(p4.wallTrimSubtle, 0.32);
    const corridorForbiddenStyles = [
      withAlpha(p4.floorWash, 0.42),
      withAlpha(p4.floorWash, 0.44),
      withAlpha(p4.abyssBg, 0.82),
      withAlpha(p4.accentBright, 0.12),
      withAlpha(p4.crackInk, 0.66),
    ] as const;

    const gridW = 8;
    const gridH = 8;
    const kindGrid: Array<Array<'plain' | 'grate' | 'valve'>> = Array.from({ length: gridH }, () =>
      Array<'plain' | 'grate' | 'valve'>(gridW).fill('plain'),
    );
    let grateCount = 0;
    let valveCount = 0;
    let plainOddCount = 0;
    let sampleGrateGeom = '';
    let sampleValveGeom = '';
    let sampleGrateCoord: readonly [number, number] | null = null;
    let sampleValveCoord: readonly [number, number] | null = null;
    let sampleOddPlainCoord: readonly [number, number] | null = null;

    for (let gy = 0; gy < gridH; gy += 1) {
      const row = requireValue(kindGrid[gy], `kindGrid[${gy}]`);
      for (let gx = 0; gx < gridW; gx += 1) {
        const rec = createRecordingCtx();
        const recExplicit = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[4], gx, gy, 0, 0, size);
        drawThemedFloorSurface(recExplicit.ctx, FLOOR_THEMES[4], gx, gy, 0, 0, size, 'none');
        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ops).toEqual(recExplicit.ops);
        assertStrictPaintedTileBounds(rec.ops, 0, 0, size, `4F room @48px (${gx},${gy})`);

        for (const forbidden of corridorForbiddenStyles) {
          expect(rec.styles.includes(forbidden), `4F room (${gx},${gy}) zero corridor bleed ${forbidden}`).toBe(false);
        }

        const isEven = ((gx + gy) & 1) === 0;
        const isGrate = rec.counts.strokeRect > 0;
        const isValve = rec.styles.includes(valveRibStyle);

        if (isGrate) {
          expect(isEven, `4F grate (${gx},${gy}) must be strictly even parity`).toBe(true);
          expect(isValve, `4F grate (${gx},${gy}) must not overlap valve anchor`).toBe(false);
          row[gx] = 'grate';
          grateCount += 1;
          if (sampleGrateCoord === null) {
            sampleGrateCoord = [gx, gy];
            sampleGrateGeom = rec.ops.map((o) => o.geometry).join('|');
          }

          const barSegs = parseSegments(rec.ops).filter((s) => s.style === grateBarStyle);
          expect(barSegs.length, `4F grate (${gx},${gy}) keeps 3 iron bars`).toBe(3);

          const rivetSockets = parseArcs(rec.ops).filter((a) => a.mode === 'fill' && a.style === rivetSocketStyle);
          const rivetCaps = parseArcs(rec.ops).filter((a) => a.mode === 'fill' && a.style === rivetCapStyle);
          expect(rivetSockets.length, `4F grate (${gx},${gy}) emits 4 corner rivet sockets`).toBe(4);
          expect(rivetCaps.length, `4F grate (${gx},${gy}) emits 4 corner rivet caps`).toBe(4);
          const frameRect = requireValue(
            parseRects(rec.ops).find((r) => r.op === 'strokeRect'),
            `4F grate (${gx},${gy}) strokeRect frame`,
          );
          const fxMin = frameRect.x - frameRect.lineWidth * 0.5;
          const fxMax = frameRect.x + frameRect.w + frameRect.lineWidth * 0.5;
          const fyMin = frameRect.y - frameRect.lineWidth * 0.5;
          const fyMax = frameRect.y + frameRect.h + frameRect.lineWidth * 0.5;
          for (const rv of rivetSockets) {
            const outsideX = rv.cx + rv.r < fxMin || rv.cx - rv.r > fxMax;
            const outsideY = rv.cy + rv.r < fyMin || rv.cy - rv.r > fyMax;
            expect(outsideX && outsideY, `4F grate (${gx},${gy}) rivet (${rv.cx},${rv.cy}) clears strokeRect`).toBe(true);
            expect(rv.cx - rv.r, `4F grate (${gx},${gy}) rivet clears left perimeter mortar`).toBeGreaterThan(2.0);
            expect(rv.cy - rv.r, `4F grate (${gx},${gy}) rivet clears top perimeter mortar`).toBeGreaterThan(2.0);
          }

          const waterSegs = parseSegments(rec.ops).filter((s) => s.style === waterSpecularStyle);
          expect(waterSegs.length, `4F grate (${gx},${gy}) emits 2 recessed basin water streaks`).toBe(2);

          expect(rec.styles.includes(seepDarkStyle), `4F grate (${gx},${gy}) uses accentDark@0.22 seepage`).toBe(true);
          expect(rec.styles.includes(seepBrightStyle), `4F grate (${gx},${gy}) uses accentBright@0.05 seepage`).toBe(true);
          expect(rec.styles.includes(withAlpha(p4.accentDark, 0.48))).toBe(false);
          expect(rec.styles.includes(withAlpha(p4.accentBright, 0.22))).toBe(false);
        } else if (isValve) {
          expect(isEven, `4F valve (${gx},${gy}) must be strictly even parity`).toBe(true);
          expect(rec.counts.strokeRect, `4F valve (${gx},${gy}) must NEVER emit strokeRect`).toBe(0);
          row[gx] = 'valve';
          valveCount += 1;
          if (sampleValveCoord === null) {
            sampleValveCoord = [gx, gy];
            sampleValveGeom = rec.ops.map((o) => o.geometry).join('|');
          }

          const arcs = parseArcs(rec.ops);
          const bedArc = requireValue(
            arcs.find((a) => a.mode === 'fill' && a.style === valveBedStyle),
            `4F valve (${gx},${gy}) sunken well bed arc`,
          );
          const hubFillArc = requireValue(
            arcs.find((a) => a.mode === 'fill' && a.style === p4.floorBase && a.r < size * 0.12),
            `4F valve (${gx},${gy}) floorBase center hub arc`,
          );
          const patinaArc = arcs.find((a) => a.mode === 'stroke' && a.style === seepDarkStyle);
          const grooveArcs = arcs.filter((a) => a.mode === 'stroke' && a.style === valveGrooveStyle);
          const catchArc = arcs.find((a) => a.mode === 'stroke' && a.style === valveCatchlightStyle);
          expect(patinaArc, `4F valve (${gx},${gy}) inner verdigris-patina ring`).toBeDefined();
          expect(grooveArcs.length, `4F valve (${gx},${gy}) outer coping + hub collar grooves`).toBe(2);
          expect(catchArc, `4F valve (${gx},${gy}) lower-right damp catchlight arc`).toBeDefined();
          expect(Math.abs(bedArc.r - size * 0.27)).toBeLessThanOrEqual(0.15);
          expect(Math.abs(hubFillArc.r - size * 0.085)).toBeLessThanOrEqual(0.15);

          const ribSegs = parseSegments(rec.ops).filter((s) => s.style === valveRibStyle);
          const shadowRibSegs = parseSegments(rec.ops).filter((s) => s.style === valveRibShadowStyle);
          expect(ribSegs.length, `4F valve (${gx},${gy}) emits 4 orthogonal N/S/E/W radial ribs`).toBe(4);
          expect(shadowRibSegs.length, `4F valve (${gx},${gy}) emits 4 drop-shadow radial ribs`).toBe(4);
          for (const rb of ribSegs) {
            const isOrtho = Math.abs(rb.x0 - rb.x1) < 0.05 || Math.abs(rb.y0 - rb.y1) < 0.05;
            expect(isOrtho, `4F valve (${gx},${gy}) radial rib must be strictly orthogonal`).toBe(true);
          }
        } else {
          row[gx] = 'plain';
          if (!isEven) {
            plainOddCount += 1;
            if (sampleOddPlainCoord === null) sampleOddPlainCoord = [gx, gy];
            expect(rec.counts.strokeRect).toBe(0);
            expect(rec.styles.includes(valveBedStyle)).toBe(false);
            expect(rec.styles.includes(rivetSocketStyle)).toBe(false);
          }
        }
      }
    }

    const totalTiles = gridW * gridH;
    const gratePct = grateCount / totalTiles;
    const valvePct = valveCount / totalTiles;
    expect(gratePct, `4F 8x8 grate share=${(gratePct * 100).toFixed(1)}% near ~34%`).toBeGreaterThanOrEqual(0.22);
    expect(gratePct, `4F 8x8 grate share=${(gratePct * 100).toFixed(1)}% <= 44%`).toBeLessThanOrEqual(0.44);
    expect(valveCount, `4F 8x8 valve count=${valveCount} >= 4`).toBeGreaterThanOrEqual(4);
    expect(valvePct, `4F 8x8 valve share=${(valvePct * 100).toFixed(1)}% in [8%, 18%]`).toBeGreaterThanOrEqual(0.08);
    expect(valvePct, `4F 8x8 valve share=${(valvePct * 100).toFixed(1)}% in [8%, 18%]`).toBeLessThanOrEqual(0.18);
    expect(plainOddCount).toBe(32);

    // ZERO cardinal adjacency between ANY grate and ANY valve ring (or same-kind anchor).
    for (let gy = 0; gy < gridH; gy += 1) {
      const row = requireValue(kindGrid[gy], `kindGrid[${gy}]`);
      for (let gx = 0; gx < gridW; gx += 1) {
        const k = requireValue(row[gx], `kindGrid[${gy}][${gx}]`);
        if (k === 'plain') continue;
        if (gx + 1 < gridW) {
          expect(row[gx + 1], `4F (${gx},${gy})=${k} must not touch (${gx + 1},${gy})`).toBe('plain');
        }
        if (gy + 1 < gridH) {
          const nextRow = requireValue(kindGrid[gy + 1], `kindGrid[${gy + 1}]`);
          expect(nextRow[gx], `4F (${gx},${gy})=${k} must not touch (${gx},${gy + 1})`).toBe('plain');
        }
      }
    }

    // Distinctness from 1F/2F/3F/5F room anchors in pure geometry.
    expect(sampleGrateCoord).not.toBeNull();
    expect(sampleValveCoord).not.toBeNull();
    expect(sampleOddPlainCoord).not.toBeNull();
    expect(sampleGrateGeom).not.toBe(sampleValveGeom);

    const otherFloorRoomGeoms = new Set<string>();
    for (const otherFloor of [1, 2, 3, 5] as const) {
      for (let gy = 0; gy < 4; gy += 1) {
        for (let gx = 0; gx < 4; gx += 1) {
          const r = createRecordingCtx();
          drawThemedFloorSurface(r.ctx, FLOOR_THEMES[otherFloor], gx, gy, 0, 0, size);
          otherFloorRoomGeoms.add(r.ops.map((o) => o.geometry).join('|'));
        }
      }
    }
    expect(otherFloorRoomGeoms.has(sampleGrateGeom), '4F grate anchor distinct from 1F/2F/3F/5F rooms').toBe(false);
    expect(otherFloorRoomGeoms.has(sampleValveGeom), '4F valve catch-basin distinct from 1F/2F/3F/5F rooms').toBe(false);
  });

  it('enforces strict painted bounds across [6..64px] & (-96,-144), clean <16px LOD gating, polluted lineCap/lineJoin parity, L<=0.022 & parsed deltaL<=0.022, Normal & Machado CVD >=4.5:1, zero WITH_ALPHA_CACHE churn & zero-alloc static hygiene', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const rivetSocketStyle = withAlpha(p4.crackInk, 0.72);
    const rivetCapStyle = withAlpha(p4.wallTrimStrong, 0.2);
    const waterSpecularStyle = withAlpha(p4.accentMid, 0.18);
    const valveRibStyle = withAlpha(p4.wallTrimSubtle, 0.38);
    const valveBedStyle = withAlpha(p4.crackInk, 0.56);
    const valveGrooveStyle = withAlpha(p4.crackInk, 0.76);
    const seepDarkStyle = withAlpha(p4.accentDark, 0.22);
    const seepBrightStyle = withAlpha(p4.accentBright, 0.05);

    let foundGrateCoord: readonly [number, number] | null = null;
    let foundValveCoord: readonly [number, number] | null = null;
    let foundOddCoord: readonly [number, number] | null = null;
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[4], gx, gy, 0, 0, 48);
        if (foundGrateCoord === null && rec.counts.strokeRect > 0) foundGrateCoord = [gx, gy];
        else if (foundValveCoord === null && rec.styles.includes(valveRibStyle)) foundValveCoord = [gx, gy];
        else if (foundOddCoord === null && ((gx + gy) & 1) === 1) foundOddCoord = [gx, gy];
      }
    }
    const grateCoord = requireValue(foundGrateCoord, '4F room grate coordinate');
    const valveCoord = requireValue(foundValveCoord, '4F room valve coordinate');
    const oddPlainCoord = requireValue(foundOddCoord, '4F room odd plain coordinate');

    const probeCoords: readonly (readonly [number, number])[] = [
      grateCoord,
      valveCoord,
      oddPlainCoord,
      [-4, -6],
      [-5, -8],
    ];

    const gated16Styles = [
      rivetSocketStyle,
      rivetCapStyle,
      waterSpecularStyle,
      valveBedStyle,
      valveRibStyle,
      valveGrooveStyle,
    ] as const;

    for (const sz of [6, 8, 10, 12, 15, 16, 24, 40, 48, 64] as const) {
      for (const [ox, oy] of [
        [0, 0],
        [48, 96],
        [-96, -144],
      ] as const) {
        for (const [gx, gy] of probeCoords) {
          const recA = createRecordingCtx();
          const recB = createRecordingCtx();
          recA.ctx.lineCap = 'round';
          recA.ctx.lineJoin = 'bevel';
          recB.ctx.lineCap = 'square';
          recB.ctx.lineJoin = 'round';
          drawThemedFloorSurface(recA.ctx, FLOOR_THEMES[4], gx, gy, ox, oy, sz);
          drawThemedFloorSurface(recB.ctx, FLOOR_THEMES[4], gx, gy, ox, oy, sz);

          expect(recA.getSaveDepth()).toBe(0);
          expect(recB.getSaveDepth()).toBe(0);
          expect(recA.ctx.lineCap).toBe('butt');
          expect(recA.ctx.lineJoin).toBe('miter');
          expect(recA.ops, `4F room @${sz}px (${gx},${gy}) polluted lineCap/lineJoin parity`).toEqual(recB.ops);
          assertStrictPaintedTileBounds(recA.ops, ox, oy, sz, `4F room @${sz}px (${gx},${gy})@(${ox},${oy})`);

          if (sz < 16) {
            for (const gs of gated16Styles) {
              expect(recA.styles.includes(gs), `4F room @${sz}px (${gx},${gy}) must omit >=16px detail ${gs}`).toBe(false);
            }
          } else if (ox === 0 && oy === 0) {
            // [RedTeam 72b1a52c P1 #1 & P2 #4] On grate tiles at 16..64px:
            // - Both recessed water specular streaks must stay strictly inside strokeRect and have
            //   positive X-clearance from all 3 vertical iron bars AND their drop shadows.
            // - All 4 corner rivet sockets must clear perimeter mortar, slab bevel (> 0.05px),
            //   inner strokeRect frame, and lower-right damp lip.
            if (gx === grateCoord[0] && gy === grateCoord[1]) {
              const segs = parseSegments(recA.ops);
              const grateBarStyle = withAlpha(p4.wallTrimSubtle, 0.56);
              const grateShadowStyle = withAlpha(p4.abyssBg, 0.72);
              const waterSegs = segs.filter((s) => s.style === waterSpecularStyle);
              const barSegs = segs.filter((s) => s.style === grateBarStyle);
              const shadowSegs = segs.filter((s) => s.style === grateShadowStyle);
              const frameRect = requireValue(
                parseRects(recA.ops).find((r) => r.op === 'strokeRect'),
                `4F grate @${sz}px strokeRect`,
              );
              const fxInMin = frameRect.x + frameRect.lineWidth * 0.5;
              const fxInMax = frameRect.x + frameRect.w - frameRect.lineWidth * 0.5;
              const fyInMin = frameRect.y + frameRect.lineWidth * 0.5;
              const fyInMax = frameRect.y + frameRect.h - frameRect.lineWidth * 0.5;
              expect(waterSegs.length, `4F grate @${sz}px emits 2 water streaks`).toBe(2);
              expect(barSegs.length, `4F grate @${sz}px emits 3 iron bars`).toBe(3);
              expect(shadowSegs.length, `4F grate @${sz}px emits 3 bar shadows`).toBe(3);
              for (const ws of waterSegs) {
                const wx0 = Math.min(ws.x0, ws.x1);
                const wx1 = Math.max(ws.x0, ws.x1);
                const wy = ws.y0;
                expect(wx0, `4F grate @${sz}px water streak clears left frame`).toBeGreaterThan(fxInMin);
                expect(wx1, `4F grate @${sz}px water streak clears right frame`).toBeLessThan(fxInMax);
                expect(wy - ws.lineWidth * 0.5, `4F grate @${sz}px water streak inside top frame`).toBeGreaterThan(fyInMin);
                expect(wy + ws.lineWidth * 0.5, `4F grate @${sz}px water streak inside bottom frame`).toBeLessThan(fyInMax);
                for (const ob of [...barSegs, ...shadowSegs]) {
                  const obMinX = Math.min(ob.x0, ob.x1) - ob.lineWidth * 0.5;
                  const obMaxX = Math.max(ob.x0, ob.x1) + ob.lineWidth * 0.5;
                  const disjointX = wx1 < obMinX || wx0 > obMaxX;
                  expect(
                    disjointX,
                    `4F grate @${sz}px water streak [${wx0.toFixed(2)},${wx1.toFixed(2)}] must clear bar/shadow [${obMinX.toFixed(2)},${obMaxX.toFixed(2)}]`,
                  ).toBe(true);
                }
              }

              // [Audit f6a74e0a P2 #2] Corner rivets LOD-skip at sz < 24 (16px collar between
              // 4F tide warning L-bracket & grate frame is only 0.34px wide) and at 24..64px
              // must clear mortar, slab bevel, 4F tide calm/warning corner L-brackets (> 0.1px),
              // inner strokeRect frame, and lower-right damp lip.
              const scaleSz = sz / 48;
              const mortarWSz = Math.max(1, 1.5 * scaleSz);
              const bevelInsetSz = mortarWSz * 0.9;
              const bevelLWSz = Math.max(0.75, 0.85 * scaleSz);
              const bevelEdge = bevelInsetSz + bevelLWSz * 0.5;
              const tideWarnInner = sz * 0.08 + Math.max(1.3, 1.6 * scaleSz) * 0.5;
              const fxOutMin = frameRect.x - frameRect.lineWidth * 0.5;
              const fxOutMax = frameRect.x + frameRect.w + frameRect.lineWidth * 0.5;
              const fyOutMin = frameRect.y - frameRect.lineWidth * 0.5;
              const fyOutMax = frameRect.y + frameRect.h + frameRect.lineWidth * 0.5;
              const lipLWSz = Math.max(0.8, 0.95 * scaleSz);
              const lipOuterX = frameRect.x + frameRect.w + scaleSz * 0.5 + lipLWSz * 0.5;
              const lipOuterY = frameRect.y + frameRect.h + scaleSz * 0.5 + lipLWSz * 0.5;
              const rivetSockets = parseArcs(recA.ops).filter((a) => a.mode === 'fill' && a.style === rivetSocketStyle);
              const rivetCaps = parseArcs(recA.ops).filter((a) => a.mode === 'fill' && a.style === rivetCapStyle);
              if (sz < 24) {
                expect(rivetSockets.length, `4F grate @${sz}px omits corner rivets (<24px LOD)`).toBe(0);
                expect(rivetCaps.length, `4F grate @${sz}px omits corner rivet caps (<24px LOD)`).toBe(0);
              } else {
                expect(rivetSockets.length, `4F grate @${sz}px 4 corner rivets`).toBe(4);
                expect(rivetCaps.length, `4F grate @${sz}px 4 corner rivet caps`).toBe(4);
                for (const rv of rivetSockets) {
                  expect(rv.cx - rv.r - bevelEdge, `4F grate @${sz}px rivet clears left bevel`).toBeGreaterThan(0.05);
                  expect(rv.cy - rv.r - bevelEdge, `4F grate @${sz}px rivet clears top bevel`).toBeGreaterThan(0.05);
                  expect(sz - bevelEdge - (rv.cx + rv.r), `4F grate @${sz}px rivet clears right bevel`).toBeGreaterThan(0.05);
                  expect(sz - bevelEdge - (rv.cy + rv.r), `4F grate @${sz}px rivet clears bottom bevel`).toBeGreaterThan(0.05);
                  expect(rv.cx - rv.r - tideWarnInner, `4F grate @${sz}px rivet clears left tide warning bracket`).toBeGreaterThan(0.05);
                  expect(rv.cy - rv.r - tideWarnInner, `4F grate @${sz}px rivet clears top tide warning bracket`).toBeGreaterThan(0.05);
                  expect(sz - tideWarnInner - (rv.cx + rv.r), `4F grate @${sz}px rivet clears right tide warning bracket`).toBeGreaterThan(0.05);
                  expect(sz - tideWarnInner - (rv.cy + rv.r), `4F grate @${sz}px rivet clears bottom tide warning bracket`).toBeGreaterThan(0.05);
                  const outsideX = rv.cx + rv.r < fxOutMin || rv.cx - rv.r > fxOutMax;
                  const outsideY = rv.cy + rv.r < fyOutMin || rv.cy - rv.r > fyOutMax;
                  expect(outsideX && outsideY, `4F grate @${sz}px rivet clears strokeRect`).toBe(true);
                  if (rv.cx > sz * 0.5 && rv.cy > sz * 0.5) {
                    expect(rv.cx - rv.r, `4F grate @${sz}px BR rivet clears lower-right lip X`).toBeGreaterThan(lipOuterX);
                    expect(rv.cy - rv.r, `4F grate @${sz}px BR rivet clears lower-right lip Y`).toBeGreaterThan(lipOuterY);
                  }
                }
              }
            }

            // [RedTeam 72b1a52c P1 #3] On valve tiles at 16..64px: strict radial ring clearances
            // 0 < hubInner < hubOuter < patinaInner < patinaOuter < grooveInner < grooveOuter < catchlightInner < catchlightOuter <= sz*0.5.
            if (gx === valveCoord[0] && gy === valveCoord[1]) {
              const vArcs = parseArcs(recA.ops);
              const hubRing = requireValue(
                vArcs.find((a) => a.mode === 'stroke' && a.style === valveGrooveStyle && a.r < sz * 0.15),
                `4F valve @${sz}px hub rim`,
              );
              const patinaRing = requireValue(
                vArcs.find((a) => a.mode === 'stroke' && a.style === seepDarkStyle),
                `4F valve @${sz}px inner patina ring`,
              );
              const outerGroove = requireValue(
                vArcs.find((a) => a.mode === 'stroke' && a.style === valveGrooveStyle && a.r > sz * 0.2),
                `4F valve @${sz}px outer coping groove`,
              );
              const catchArc = requireValue(
                vArcs.find((a) => a.mode === 'stroke' && a.r > outerGroove.r),
                `4F valve @${sz}px outer catchlight arc`,
              );
              const hubInner = hubRing.r - hubRing.lineWidth * 0.5;
              const hubOuter = hubRing.r + hubRing.lineWidth * 0.5;
              const patinaInner = patinaRing.r - patinaRing.lineWidth * 0.5;
              const patinaOuter = patinaRing.r + patinaRing.lineWidth * 0.5;
              const grooveInner = outerGroove.r - outerGroove.lineWidth * 0.5;
              const grooveOuter = outerGroove.r + outerGroove.lineWidth * 0.5;
              const catchInner = catchArc.r - catchArc.lineWidth * 0.5;
              const catchOuter = catchArc.r + catchArc.lineWidth * 0.5;
              expect(hubInner, `4F valve @${sz}px hubInner > 0`).toBeGreaterThan(0);
              expect(patinaInner, `4F valve @${sz}px patina clears hub`).toBeGreaterThan(hubOuter);
              expect(grooveInner, `4F valve @${sz}px outer groove clears patina`).toBeGreaterThan(patinaOuter);
              expect(catchInner, `4F valve @${sz}px catchlight clears outer groove`).toBeGreaterThan(grooveOuter);
              expect(catchOuter, `4F valve @${sz}px catchlight inside tile`).toBeLessThanOrEqual(sz * 0.5);
            }
          }
        }
      }
    }

    const blendOverRgb = (
      fgHex: string,
      bg: { readonly r: number; readonly g: number; readonly b: number },
      a: number,
    ) => {
      const fg = hexToRgb(fgHex);
      return {
        r: fg.r * a + bg.r * (1 - a),
        g: fg.g * a + bg.g * (1 - a),
        b: fg.b * a + bg.b * (1 - a),
      };
    };
    const parseRgba = (style: string): { readonly r: number; readonly g: number; readonly b: number; readonly a: number } => {
      const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(style);
      if (m === null) throw new Error(`Expected rgba() style, got: ${style}`);
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: Number(m[4]) };
    };
    const compositeRgba = (
      fg: { readonly r: number; readonly g: number; readonly b: number; readonly a: number },
      bg: { readonly r: number; readonly g: number; readonly b: number },
    ) => ({
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
    });

    const baseRgb = hexToRgb(p4.floorBase);
    const wash56Rgb = blendHex(p4.floorWash, p4.floorBase, 0.56);
    const doubleWashRgb = blendOverRgb(p4.floorWash, wash56Rgb, 0.56 * 0.7);
    const fullWashRgb = hexToRgb(p4.floorWash);
    const grateBasinRgb = blendOverRgb(p4.crackInk, wash56Rgb, 0.62);
    const valveWellRgb = blendOverRgb(p4.crackInk, baseRgb, 0.56);
    const rivetSocketRgb = blendOverRgb(p4.crackInk, wash56Rgb, 0.72);
    const wallCapRgb = hexToRgb(p4.wallCap);
    const wallCapLum = rgbLuminance(wallCapRgb.r, wallCapRgb.g, wallCapRgb.b);

    const anchorSubstrates = [
      ['4F room floorBase', baseRgb],
      ['4F room slab wash (floorWash@0.56)', wash56Rgb],
      ['4F room double-washed half-slab', doubleWashRgb],
      ['4F room full floorWash ceiling', fullWashRgb],
      ['4F grate recessed basin bed (crackInk@0.62)', grateBasinRgb],
      ['4F valve sunken culvert well (crackInk@0.56)', valveWellRgb],
      ['4F grate rivet socket (crackInk@0.72)', rivetSocketRgb],
    ] as const;

    for (const [lbl, bg] of anchorSubstrates) {
      const lum = rgbLuminance(bg.r, bg.g, bg.b);
      expect(lum, `${lbl} L=${lum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
    }

    // Parse ACTUAL rendered grate seepage layers directly from drawThemedFloorSurface fill() ops.
    const recGrate = createRecordingCtx();
    drawThemedFloorSurface(recGrate.ctx, FLOOR_THEMES[4], grateCoord[0], grateCoord[1], 0, 0, 48);
    const grateSeepArcs = parseArcs(recGrate.ops).filter(
      (a) => a.mode === 'fill' && (a.style === seepDarkStyle || a.style === seepBrightStyle),
    );
    expect(grateSeepArcs.length, '4F grate must emit 2 parsed seepage ellipse ops').toBe(2);
    const seepL0 = parseRgba(requireValue(grateSeepArcs[0], 'grateSeepArcs[0]').style);
    const seepL1 = parseRgba(requireValue(grateSeepArcs[1], 'grateSeepArcs[1]').style);

    for (const [subName, subRgb] of [
      ['floorBase', baseRgb],
      ['wash56', wash56Rgb],
      ['fullFloorWash', fullWashRgb],
      ['grateBasin', grateBasinRgb],
    ] as const) {
      const subLum = rgbLuminance(subRgb.r, subRgb.g, subRgb.b);
      const afterDark = compositeRgba(seepL0, subRgb);
      const afterStack = compositeRgba(seepL1, afterDark);
      for (const [lbl, rgb] of [
        [`grate seepage ${subName}->dark`, afterDark],
        [`grate seepage ${subName}->dark->bright`, afterStack],
      ] as const) {
        const lum = rgbLuminance(rgb.r, rgb.g, rgb.b);
        const dL = Math.abs(lum - subLum);
        expect(dL, `${lbl} deltaL=${dL.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
        expect(lum, `${lbl} L=${lum.toFixed(5)} < wallCap L=${wallCapLum.toFixed(5)}`).toBeLessThan(wallCapLum);
      }
    }

    // Parse ACTUAL rendered highlights & patina strokes/fills from grate and valve tiles.
    const recValve = createRecordingCtx();
    drawThemedFloorSurface(recValve.ctx, FLOOR_THEMES[4], valveCoord[0], valveCoord[1], 0, 0, 48);
    const parsedRivetCap = parseRgba(
      requireValue(
        parseArcs(recGrate.ops).find((a) => a.mode === 'fill' && a.style === rivetCapStyle),
        'parsed grate rivet cap',
      ).style,
    );
    const parsedWaterStreak = parseRgba(
      requireValue(
        parseSegments(recGrate.ops).find((s) => s.style === waterSpecularStyle),
        'parsed grate water streak',
      ).style,
    );
    const parsedValvePatina = parseRgba(
      requireValue(
        parseArcs(recValve.ops).find((a) => a.mode === 'stroke' && a.style === seepDarkStyle),
        'parsed valve patina ring',
      ).style,
    );
    const parsedValveCatchlight = parseRgba(
      requireValue(
        parseArcs(recValve.ops).find((a) => a.mode === 'stroke' && a.r > 48 * 0.27),
        'parsed valve catchlight arc',
      ).style,
    );
    const parsedValveRib = parseRgba(
      requireValue(
        parseSegments(recValve.ops).find(
          (s) => s.style.startsWith('rgba(') && s.style !== withAlpha(p4.abyssBg, 0.68) && s.style !== withAlpha(p4.crackInk, 0.62) && s.style !== withAlpha(p4.wallTrimSubtle, 0.28) && s.style !== withAlpha(p4.wallTrimStrong, 0.14),
        ),
        'parsed valve iron rib',
      ).style,
    );

    const slabBevelRgbDouble = blendOverRgb(p4.wallTrimSubtle, doubleWashRgb, 0.28);
    const slabBevelRgbFull = blendOverRgb(p4.wallTrimSubtle, fullWashRgb, 0.28);
    const valvePatinaOverWell = compositeRgba(parsedValvePatina, valveWellRgb);

    const highlightChecks = [
      ['grate rivet cap over socket', compositeRgba(parsedRivetCap, rivetSocketRgb), rgbLuminance(rivetSocketRgb.r, rivetSocketRgb.g, rivetSocketRgb.b)],
      ['grate rivet cap over fullFloorWash', compositeRgba(parsedRivetCap, fullWashRgb), rgbLuminance(fullWashRgb.r, fullWashRgb.g, fullWashRgb.b)],
      ['grate water specular over basin', compositeRgba(parsedWaterStreak, grateBasinRgb), rgbLuminance(grateBasinRgb.r, grateBasinRgb.g, grateBasinRgb.b)],
      ['valve inner patina over well', valvePatinaOverWell, rgbLuminance(valveWellRgb.r, valveWellRgb.g, valveWellRgb.b)],
      ['valve inner patina over fullFloorWash', compositeRgba(parsedValvePatina, fullWashRgb), rgbLuminance(fullWashRgb.r, fullWashRgb.g, fullWashRgb.b)],
      ['valve catchlight over doubleWash', compositeRgba(parsedValveCatchlight, doubleWashRgb), rgbLuminance(doubleWashRgb.r, doubleWashRgb.g, doubleWashRgb.b)],
      ['valve catchlight over fullFloorWash', compositeRgba(parsedValveCatchlight, fullWashRgb), rgbLuminance(fullWashRgb.r, fullWashRgb.g, fullWashRgb.b)],
      // [RedTeam 72b1a52c P1 #2] Actual stacked geometric intersections:
      ['stacked doubleWash->slabBevel->valveCatchlight', compositeRgba(parsedValveCatchlight, slabBevelRgbDouble), rgbLuminance(doubleWashRgb.r, doubleWashRgb.g, doubleWashRgb.b)],
      ['stacked fullFloorWash->slabBevel->valveCatchlight', compositeRgba(parsedValveCatchlight, slabBevelRgbFull), rgbLuminance(fullWashRgb.r, fullWashRgb.g, fullWashRgb.b)],
      ['stacked valveWell->valvePatina->valveRib', compositeRgba(parsedValveRib, valvePatinaOverWell), rgbLuminance(valveWellRgb.r, valveWellRgb.g, valveWellRgb.b)],
      ['valve iron rib over sunken well', compositeRgba(parsedValveRib, valveWellRgb), rgbLuminance(valveWellRgb.r, valveWellRgb.g, valveWellRgb.b)],
    ] as const;

    for (const [lbl, rgb, subLum] of highlightChecks) {
      const lum = rgbLuminance(rgb.r, rgb.g, rgb.b);
      const dL = Math.abs(lum - subLum);
      expect(dL, `${lbl} deltaL=${dL.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(lum, `${lbl} L=${lum.toFixed(5)} < wallCap L=${wallCapLum.toFixed(5)}`).toBeLessThan(wallCapLum);
    }

    // [Audit 5e7c7b42 #2 P1] Plain-slab 4F room seam dampness (parsed from actual rendered ellipses)
    // must strictly satisfy stacked deltaL <= 0.022 AND L < L(p4.wallCap) even over double-washed slabs!
    let plainDampLayers: Array<{ readonly r: number; readonly g: number; readonly b: number; readonly a: number }> = [];
    for (let gy = 0; gy < 16 && plainDampLayers.length === 0; gy += 1) {
      for (let gx = 0; gx < 16 && plainDampLayers.length === 0; gx += 1) {
        if (((gx + gy) & 1) === 0) continue;
        const recPlain = createRecordingCtx();
        drawThemedFloorSurface(recPlain.ctx, FLOOR_THEMES[4], gx, gy, 0, 0, 48);
        const ellipses = parseArcs(recPlain.ops).filter((a) => a.mode === 'fill');
        if (ellipses.length === 2) {
          plainDampLayers = ellipses.map((e) => parseRgba(e.style));
        }
      }
    }
    expect(plainDampLayers.length, 'must locate plain-slab 4F room seam dampness ellipses').toBe(2);
    const dampL0 = requireValue(plainDampLayers[0], 'plain damp dark layer');
    const dampL1 = requireValue(plainDampLayers[1], 'plain damp mid layer');
    for (const [subName, subRgb] of [
      ['plain floorBase', baseRgb],
      ['plain doubleWash', doubleWashRgb],
      ['plain fullFloorWash', fullWashRgb],
    ] as const) {
      const subLum = rgbLuminance(subRgb.r, subRgb.g, subRgb.b);
      const afterL0 = compositeRgba(dampL0, subRgb);
      const afterStack = compositeRgba(dampL1, afterL0);
      for (const [stackLbl, rgb] of [
        [`${subName}->dampDark`, afterL0],
        [`${subName}->dampDark->dampMid`, afterStack],
      ] as const) {
        const lum = rgbLuminance(rgb.r, rgb.g, rgb.b);
        const dL = Math.abs(lum - subLum);
        expect(dL, `4F plain seam dampness ${stackLbl} deltaL=${dL.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
        expect(lum, `4F plain seam dampness ${stackLbl} L=${lum.toFixed(5)} < wallCap L=${wallCapLum.toFixed(5)}`).toBeLessThan(wallCapLum);
      }
    }

    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;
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
    const fgTokens: readonly (readonly [string, string])[] = [
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ...Object.entries(allElevenMarkers).map(([k, v]) => [`marker:${k}`, v] as const),
    ];

    for (const [surfLabel, bgRgb] of anchorSubstrates) {
      const bgLum = rgbLuminance(bgRgb.r, bgRgb.g, bgRgb.b);
      for (const [fgLabel, fgHex] of fgTokens) {
        const fgRgb = hexToRgb(fgHex);
        const normalCr = lumContrastRatio(rgbLuminance(fgRgb.r, fgRgb.g, fgRgb.b), bgLum);
        expect(normalCr, `${surfLabel} vs ${fgLabel} [Normal]=${normalCr.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of cvdModes) {
          const cvdCr = lumContrastRatio(
            simulatedLuminanceRgb(fgRgb.r, fgRgb.g, fgRgb.b, matrix),
            simulatedLuminanceRgb(bgRgb.r, bgRgb.g, bgRgb.b, matrix),
          );
          expect(cvdCr, `${surfLabel} vs ${fgLabel} [${modeName}]=${cvdCr.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // Zero WITH_ALPHA_CACHE churn across two distant 100-tile 4F room windows.
    const win1 = new Set<string>();
    const win2 = new Set<string>();
    for (let gy = 0; gy < 10; gy += 1) {
      for (let gx = 0; gx < 10; gx += 1) {
        const r1 = createRecordingCtx();
        drawThemedFloorSurface(r1.ctx, FLOOR_THEMES[4], gx, gy, 0, 0, 48);
        for (const t of extractUniqueRgba(r1.styles)) win1.add(t);

        const r2 = createRecordingCtx();
        drawThemedFloorSurface(r2.ctx, FLOOR_THEMES[4], 320 + gx, 240 + gy, 0, 0, 48);
        for (const t of extractUniqueRgba(r2.styles)) win2.add(t);
      }
    }
    expect(win1.size, `4F room finite constant rgba set (got ${win1.size})`).toBeLessThanOrEqual(24);
    expect(Array.from(win2).sort()).toEqual(Array.from(win1).sort());

    // [RedTeam 72b1a52c P2 #5] Corridor non-bleed on room-anchor coordinates: rendering horizontal/vertical
    // corridors on grateCoord & valveCoord must emit zero room-anchor strokeRect, rivets, or valve styles.
    for (const [agx, agy] of [grateCoord, valveCoord] as const) {
      for (const axis of ['horizontal', 'vertical'] as const) {
        const cRec = createRecordingCtx();
        drawThemedFloorSurface(cRec.ctx, FLOOR_THEMES[4], agx, agy, 0, 0, 48, axis);
        expect(cRec.counts.strokeRect, `4F ${axis} corridor (${agx},${agy}) must emit 0 room strokeRect`).toBe(0);
        expect(cRec.styles.includes(rivetSocketStyle), `4F ${axis} corridor (${agx},${agy}) must omit room rivet sockets`).toBe(false);
        expect(cRec.styles.includes(rivetCapStyle), `4F ${axis} corridor (${agx},${agy}) must omit room rivet caps`).toBe(false);
        expect(cRec.styles.includes(valveBedStyle), `4F ${axis} corridor (${agx},${agy}) must omit room valve bed`).toBe(false);
        expect(cRec.styles.includes(valveGrooveStyle), `4F ${axis} corridor (${agx},${agy}) must omit room valve groove`).toBe(false);
        expect(cRec.styles.includes(withAlpha(p4.wallTrimSubtle, 0.32)), `4F ${axis} corridor (${agx},${agy}) must omit room valve catchlight`).toBe(false);
      }
    }

    // Static zero-alloc hygiene check for drawAqueductValveCatchBasin, drawAqueductFloor & traceThemedWallCapReliefPath.
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    for (const fnSig of [
      'function drawAqueductValveCatchBasin(',
      'function drawAqueductFloor(',
      'function traceThemedWallCapReliefPath(',
    ] as const) {
      const fnStart = themesSrc.indexOf(fnSig);
      expect(fnStart, `src/render/floorThemes.ts must define ${fnSig}`).toBeGreaterThan(-1);
      const fnEnd = themesSrc.indexOf('\n}\n', fnStart + 1);
      expect(fnEnd).toBeGreaterThan(fnStart);
      const fnBody = themesSrc.slice(fnStart, fnEnd + 2);
      expect(fnBody, `${fnSig} must not use template literals`).not.toContain('`');
      expect(fnBody, `${fnSig} must not allocate closures`).not.toContain('=>');
      expect(fnBody, `${fnSig} must not allocate objects with new`).not.toContain('new ');
      expect(fnBody, `${fnSig} must not allocate arrays`).not.toContain('Array(');
      expect(fnBody, `${fnSig} must not call push`).not.toContain('.push(');
      expect(fnBody, `${fnSig} must not call map`).not.toContain('.map(');
      expect(fnBody, `${fnSig} must not call filter`).not.toContain('.filter(');
      expect(fnBody, `${fnSig} must not call setLineDash`).not.toContain('setLineDash');
      expect(fnBody, `${fnSig} must not call Math.random`).not.toContain('Math.random');
      expect(fnBody, `${fnSig} must not use ! non-null assertions`).not.toMatch(/[\w)\]]!\s*[.[,;)]/);
      expect(fnBody, `${fnSig} must not use any`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    }
  });

  it('upgrades 4F wall-cap relief variant=1 to carved arched sluice-culvert gate + weir crossbar + twin outer flutes while preserving variant=0 bit-identically across 12..64px & extreme aspect ratios', () => {
    const theme4 = FLOOR_THEMES[4];
    const p4 = theme4.palette;
    const highlightStyle = withAlpha(p4.wallTrimStrong, 0.3);
    const shadowStyle = withAlpha(p4.wallShadowInk, 0.72);

    const cases: readonly { readonly label: string; readonly sz: number; readonly capH: number; readonly scale: number }[] = [
      { label: '12px', sz: 12, capH: 12 * 0.68, scale: 12 / 48 },
      { label: '16px', sz: 16, capH: 16 * 0.68, scale: 16 / 48 },
      { label: '32px', sz: 32, capH: 32 * 0.68, scale: 32 / 48 },
      { label: '48px', sz: 48, capH: 48 * 0.68, scale: 1 },
      { label: '64px', sz: 64, capH: 64 * 0.68, scale: 64 / 48 },
      { label: '48x16', sz: 48, capH: 16, scale: 1 },
      { label: '24x32', sz: 24, capH: 32, scale: 24 / 48 },
      { label: '64x44', sz: 64, capH: 44, scale: 64 / 48 },
      { label: 'min-thresh(6x4)', sz: 6.01 / 0.68, capH: 4.01 / 0.56, scale: 10 / 48 },
      { label: 'wide(40x4)', sz: 40.01 / 0.68, capH: 4.01 / 0.56, scale: 1 },
      { label: 'tall(6x40)', sz: 6.01 / 0.68, capH: 40.01 / 0.56, scale: 1 },
    ];
    const origins: readonly (readonly [number, number])[] = [
      [0, 0],
      [-48, -32],
    ];

    for (const tc of cases) {
      const { label, sz, capH, scale } = tc;
      const padX = sz * 0.16;
      const padY = capH * 0.22;
      const rw = sz - padX * 2;
      const rh = capH - padY * 2;
      const grooveW = Math.max(0.9, 1.05 * scale);
      const offset = 0.8 * scale;

      for (const [ox, oy] of origins) {
        const rx = ox + padX;
        const ry = oy + padY;

        const rec0 = createRecordingCtx();
        const rec1 = createRecordingCtx();
        const rec1Repeat = createRecordingCtx();
        rec0.ctx.lineCap = 'round';
        rec0.ctx.lineJoin = 'bevel';
        rec1.ctx.lineCap = 'round';
        rec1.ctx.lineJoin = 'bevel';

        drawThemedWallCapRelief(rec0.ctx, theme4, ox, oy, sz, capH, scale, 0);
        drawThemedWallCapRelief(rec1.ctx, theme4, ox, oy, sz, capH, scale, 1);
        drawThemedWallCapRelief(rec1Repeat.ctx, theme4, ox, oy, sz, capH, scale, 1);

        expect(rec0.getSaveDepth()).toBe(0);
        expect(rec1.getSaveDepth()).toBe(0);
        expect(rec0.ctx.lineCap).toBe('round');
        expect(rec0.ctx.lineJoin).toBe('bevel');
        expect(rec1.ctx.lineCap).toBe('round');
        expect(rec1.ctx.lineJoin).toBe('bevel');
        expect(rec1.ops).toEqual(rec1Repeat.ops);
        expect(rec0.styles).toEqual([highlightStyle, shadowStyle]);
        expect(rec1.styles).toEqual([highlightStyle, shadowStyle]);

        const v0Segs = parseSegments(rec0.ops).filter((s) => s.style === shadowStyle);
        const v0Arcs = parseArcs(rec0.ops).filter((a) => a.mode === 'stroke' && a.style === shadowStyle);
        expect(v0Arcs.length, `4F v0 @${label} emits 0 arcs`).toBe(0);
        expect(v0Segs.length, `4F v0 @${label} emits exactly 4 vertical flutes`).toBe(4);
        const step0 = rw / 3;
        for (let i = 0; i < 4; i += 1) {
          const s = requireValue(v0Segs[i], `4F v0 @${label} flute[${i}]`);
          expect(Math.abs(s.x0 - (rx + step0 * i))).toBeLessThanOrEqual(0.15);
          expect(Math.abs(s.x1 - (rx + step0 * i))).toBeLessThanOrEqual(0.15);
          expect(Math.abs(s.y0 - ry)).toBeLessThanOrEqual(0.15);
          expect(Math.abs(s.y1 - (ry + rh))).toBeLessThanOrEqual(0.15);
        }

        const geom0 = rec0.ops.map((o) => o.geometry).join('|');
        const geom1 = rec1.ops.map((o) => o.geometry).join('|');
        expect(geom1, `4F v1 @${label} must differ from v0`).not.toBe(geom0);

        for (const [vLabel, ops] of [
          ['v0', rec0.ops],
          ['v1', rec1.ops],
        ] as const) {
          assertReliefBoxBounds(ops, shadowStyle, rx, ry, rw, rh, `4F ${vLabel} @${label} base`, false);
          assertReliefBoxBounds(ops, highlightStyle, rx + offset, ry + offset, rw, rh, `4F ${vLabel} @${label} highlight`, false);
          assertReliefBoxBounds(ops, shadowStyle, ox, oy, sz, capH, `4F ${vLabel} @${label} painted-base`, true);
          assertReliefBoxBounds(ops, highlightStyle, ox, oy, sz, capH, `4F ${vLabel} @${label} painted-highlight`, true);
        }

        const v1Segs = parseSegments(rec1.ops).filter((s) => s.style === shadowStyle);
        const v1Arcs = parseArcs(rec1.ops).filter((a) => a.mode === 'stroke' && a.style === shadowStyle);
        expect(v1Arcs.length, `4F v1 @${label} base pass emits 1 vaulted sluice arch`).toBe(1);
        expect(v1Segs.length, `4F v1 @${label} base pass emits 2 outer flutes + 1 horizontal weir crossbar`).toBe(3);

        const arch = requireValue(v1Arcs[0], `4F v1 @${label} arch`);
        const expectedArchR = Math.min(rw * 0.24, rh * 0.52);
        const expectedArchBaseY = ry + rh * 0.78;
        const expectedCx = rx + rw * 0.5;
        expect(Math.abs(arch.cx - expectedCx)).toBeLessThanOrEqual(0.15);
        expect(Math.abs(arch.cy - expectedArchBaseY)).toBeLessThanOrEqual(0.15);
        expect(Math.abs(arch.r - expectedArchR)).toBeLessThanOrEqual(0.15);
        const archMove = requireValue(arch.prevMoveTo, `4F v1 @${label} arch matching moveTo`);
        expect(Math.abs(archMove[0] - (arch.cx - arch.r))).toBeLessThanOrEqual(0.15);
        expect(Math.abs(archMove[1] - arch.cy)).toBeLessThanOrEqual(0.15);

        expect(arch.cx - arch.r, `4F v1 @${label} arch left >= rx + 0.22*rw`).toBeGreaterThanOrEqual(rx + rw * 0.22 - 0.12);
        expect(arch.cx + arch.r, `4F v1 @${label} arch right <= rx + 0.78*rw`).toBeLessThanOrEqual(rx + rw * 0.78 + 0.12);
        expect(arch.cy - arch.r, `4F v1 @${label} arch crown >= ry`).toBeGreaterThanOrEqual(ry - 0.12);
        expect(arch.cy, `4F v1 @${label} arch base <= ry + rh`).toBeLessThanOrEqual(ry + rh + 0.12);

        const vertFlutes = v1Segs.filter((s) => Math.abs(s.x0 - s.x1) < 0.05).sort((a, b) => a.x0 - b.x0);
        const weirBar = requireValue(
          v1Segs.find((s) => Math.abs(s.y0 - s.y1) < 0.05),
          `4F v1 @${label} horizontal weir crossbar`,
        );
        expect(vertFlutes.length, `4F v1 @${label} has 2 outer vertical guide flutes`).toBe(2);
        expect(Math.abs(weirBar.y0 - expectedArchBaseY)).toBeLessThanOrEqual(0.15);
        expect(Math.abs(Math.min(weirBar.x0, weirBar.x1) - (expectedCx - expectedArchR))).toBeLessThanOrEqual(0.15);
        expect(Math.abs(Math.max(weirBar.x0, weirBar.x1) - (expectedCx + expectedArchR))).toBeLessThanOrEqual(0.15);

        const leftFlute = requireValue(vertFlutes[0], `4F v1 @${label} leftFlute`);
        const rightFlute = requireValue(vertFlutes[1], `4F v1 @${label} rightFlute`);
        const leftGap = arch.cx - arch.r - leftFlute.x0 - grooveW;
        const rightGap = rightFlute.x0 - (arch.cx + arch.r) - grooveW;
        const innerOpeningW = arch.r * 2 - grooveW;
        expect(leftGap, `4F v1 @${label} left flute-to-arch clearance=${leftGap.toFixed(2)} > 0`).toBeGreaterThan(0);
        expect(rightGap, `4F v1 @${label} right flute-to-arch clearance=${rightGap.toFixed(2)} > 0`).toBeGreaterThan(0);
        expect(innerOpeningW, `4F v1 @${label} inner arch opening=${innerOpeningW.toFixed(2)} > 0`).toBeGreaterThan(0);
        if (sz === 48) {
          expect(leftGap, `4F v1 @${label} left flute-to-arch >= 1.5px`).toBeGreaterThanOrEqual(1.5);
          expect(rightGap, `4F v1 @${label} right flute-to-arch >= 1.5px`).toBeGreaterThanOrEqual(1.5);
        }
      }
    }

    const refV1 = createRecordingCtx();
    drawThemedWallCapRelief(refV1.ctx, theme4, 0, 0, 48, 48 * 0.68, 1, 1);
    for (const nbVariant of [-1, 2, Number.NaN] as const) {
      const nbRec = createRecordingCtx();
      drawThemedWallCapRelief(nbRec.ctx, theme4, 0, 0, 48, 48 * 0.68, 1, nbVariant);
      expect(nbRec.getSaveDepth()).toBe(0);
      expect(nbRec.ops, `4F non-binary variant=${nbVariant} matches variant=1`).toEqual(refV1.ops);
    }

    const allEight = new Set<string>();
    for (const floor of [2, 3, 4, 5] as const) {
      for (const variant of [0, 1] as const) {
        const rec = createRecordingCtx();
        drawThemedWallCapRelief(rec.ctx, FLOOR_THEMES[floor], 0, 0, 48, 32, 1, variant);
        allEight.add(rec.ops.map((o) => o.geometry).join('|'));
      }
    }
    expect(allEight.size, 'All 8 wall-cap reliefs (2F..5F x v0/v1) must be mutually distinct').toBe(8);

    const ref0 = createRecordingCtx();
    const capH48 = 48 * 0.68;
    drawThemedWallCapRelief(ref0.ctx, theme4, 0, 0, 48, capH48, 1, 0);
    const extractShadowSig = (ops: readonly RecordedOp[]): string | null => {
      let cur: string[] = [];
      for (const op of ops) {
        if (op.op === 'beginPath') cur = [];
        else if (op.op === 'stroke') {
          if (op.style === shadowStyle) return cur.join('|');
        } else {
          cur.push(op.geometry);
        }
      }
      return null;
    };
    const sig0 = extractShadowSig(ref0.ops);
    const sig1 = extractShadowSig(refV1.ops);
    expect(sig0).not.toBeNull();
    expect(sig1).not.toBeNull();
    expect(sig1).not.toBe(sig0);

    let sawV0 = 0;
    let sawV1 = 0;
    for (let gx = 0; gx < 24; gx += 1) {
      const wRec = createRecordingCtx();
      drawDungeonTile(
        wRec.ctx,
        { floor: 4, gridX: gx, gridY: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        48,
        0,
      );
      expect(wRec.getSaveDepth()).toBe(0);
      const wSig = extractShadowSig(wRec.ops);
      if (wSig === sig0) sawV0 += 1;
      else if (wSig === sig1) sawV1 += 1;
    }
    expect(sawV0, '4F real walls must exercise variant=0 relief').toBeGreaterThanOrEqual(2);
    expect(sawV1, '4F real walls must exercise variant=1 sluice-arch relief').toBeGreaterThanOrEqual(2);
  });

  it('[Audit f6a74e0a P2 #2] keeps 4F grate corner rivets strictly clear of 4F corrodeTide calm/warning corner L-brackets, grate frame & lower-right lip with unrounded IEEE-754 precision across 16..64px', () => {
    const theme4 = FLOOR_THEMES[4];
    const p4 = theme4.palette;
    const rivetSocketStyle = withAlpha(p4.crackInk, 0.72);
    const rivetCapStyle = withAlpha(p4.wallTrimStrong, 0.2);

    let grateCoord: readonly [number, number] | null = null;
    for (let gy = 0; gy < 16 && grateCoord === null; gy += 1) {
      for (let gx = 0; gx < 16 && grateCoord === null; gx += 1) {
        if (((gx + gy) & 1) !== 0) continue;
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, theme4, gx, gy, 0, 0, 48);
        if (rec.ops.some((o) => o.op === 'strokeRect')) {
          grateCoord = [gx, gy];
        }
      }
    }
    const [gx, gy] = requireValue(grateCoord, '4F grate coordinate for tide rivet clearance');

    interface ExactArc {
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
      readonly style: string;
    }
    interface ExactRect {
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
      readonly lw: number;
    }

    const recordExactGrate = (
      sz: number,
    ): { readonly arcs: ExactArc[]; readonly strokeRects: ExactRect[] } => {
      const arcs: ExactArc[] = [];
      const strokeRects: ExactRect[] = [];
      let pendingArcs: Array<{ cx: number; cy: number; r: number }> = [];
      const state = { fillStyle: '', strokeStyle: '', lineWidth: 1 };
      const ctx = {
        get fillStyle() {
          return state.fillStyle;
        },
        set fillStyle(v: string) {
          state.fillStyle = v;
        },
        get strokeStyle() {
          return state.strokeStyle;
        },
        set strokeStyle(v: string) {
          state.strokeStyle = v;
        },
        get lineWidth() {
          return state.lineWidth;
        },
        set lineWidth(v: number) {
          state.lineWidth = v;
        },
        lineCap: 'butt',
        lineJoin: 'miter',
        globalAlpha: 1,
        save() {},
        restore() {},
        translate() {},
        scale() {},
        beginPath() {
          pendingArcs = [];
        },
        closePath() {},
        moveTo() {},
        lineTo() {},
        rect() {},
        fillRect() {},
        strokeRect(x: number, y: number, w: number, h: number) {
          strokeRects.push({ x, y, w, h, lw: state.lineWidth });
        },
        arc(cx: number, cy: number, r: number) {
          pendingArcs.push({ cx, cy, r });
        },
        ellipse() {},
        fill() {
          for (const a of pendingArcs) {
            arcs.push({ ...a, style: state.fillStyle });
          }
        },
        stroke() {},
        setLineDash() {},
        createLinearGradient() {
          return { addColorStop() {} };
        },
      } as unknown as CanvasRenderingContext2D;
      drawThemedFloorSurface(ctx, theme4, gx, gy, 0, 0, sz);
      return { arcs, strokeRects };
    };

    for (const sz of [16, 24, 32, 40, 48, 64] as const) {
      const { arcs, strokeRects } = recordExactGrate(sz);
      const sockets = arcs.filter((a) => a.style === rivetSocketStyle);
      const caps = arcs.filter((a) => a.style === rivetCapStyle);

      if (sz < 24) {
        expect(sockets.length, `4F grate @${sz}px omits corner rivets`).toBe(0);
        expect(caps.length, `4F grate @${sz}px omits corner caps`).toBe(0);
        continue;
      }

      expect(sockets.length, `4F grate @${sz}px emits 4 corner rivet sockets`).toBe(4);
      expect(caps.length, `4F grate @${sz}px emits 4 corner rivet caps`).toBe(4);
      const fr = requireValue(strokeRects[0], `4F grate @${sz}px strokeRect`);
      const scale = sz / 48;
      // Mirrors drawCorrodeTideOverlay() in src/render/tiles.ts (calm lw=max(1.1,1.35*scale), warning lw=max(1.3,1.6*scale)).
      const calmInner = sz * 0.08 + Math.max(1.1, 1.35 * scale) * 0.5;
      const warnInner = sz * 0.08 + Math.max(1.3, 1.6 * scale) * 0.5;
      const fxOutMin = fr.x - fr.lw * 0.5;
      const fxOutMax = fr.x + fr.w + fr.lw * 0.5;
      const fyOutMin = fr.y - fr.lw * 0.5;
      const fyOutMax = fr.y + fr.h + fr.lw * 0.5;
      const lipLW = Math.max(0.8, 0.95 * scale);
      const lipOutX = fr.x + fr.w + scale * 0.5 + lipLW * 0.5;
      const lipOutY = fr.y + fr.h + scale * 0.5 + lipLW * 0.5;

      for (const rv of sockets) {
        expect(rv.cx - rv.r - warnInner, `@${sz}px rivet clears left warning bracket by >0.1px`).toBeGreaterThan(0.1);
        expect(rv.cy - rv.r - warnInner, `@${sz}px rivet clears top warning bracket by >0.1px`).toBeGreaterThan(0.1);
        expect(sz - warnInner - (rv.cx + rv.r), `@${sz}px rivet clears right warning bracket by >0.1px`).toBeGreaterThan(0.1);
        expect(sz - warnInner - (rv.cy + rv.r), `@${sz}px rivet clears bottom warning bracket by >0.1px`).toBeGreaterThan(0.1);
        expect(rv.cx - rv.r - calmInner, `@${sz}px rivet clears left calm bracket`).toBeGreaterThan(0.1);
        expect(sz - calmInner - (rv.cx + rv.r), `@${sz}px rivet clears right calm bracket`).toBeGreaterThan(0.1);
        const clearFrameX = rv.cx + rv.r < fxOutMin - 0.1 || rv.cx - rv.r > fxOutMax + 0.1;
        const clearFrameY = rv.cy + rv.r < fyOutMin - 0.1 || rv.cy - rv.r > fyOutMax + 0.1;
        expect(clearFrameX && clearFrameY, `@${sz}px rivet clears grate frame by >0.1px`).toBe(true);
        if (rv.cx > sz * 0.5 && rv.cy > sz * 0.5) {
          expect(rv.cx - rv.r - lipOutX, `@${sz}px BR rivet clears lower-right lip X by >0.1px`).toBeGreaterThan(0.1);
          expect(rv.cy - rv.r - lipOutY, `@${sz}px BR rivet clears lower-right lip Y by >0.1px`).toBeGreaterThan(0.1);
        }
      }
    }
  });
});

// =============================================================================
// 17. Round 5.5D / Audit #6 [P2]: 1F 残灯外庭 (Courtyard) Corridor Visual Variety,
//     Staggered Curb Cross-Joints, Bounds, LOD, Stacked Luminance, CVD & Hygiene
// =============================================================================

describe('Round 5.5D: 1F 残灯外庭 (courtyard) corridor visual variety, staggered curb joints, bounds & contrast', () => {
  interface PaintedSeg {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly style: string;
  }

  interface PaintedRect {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly style: string;
  }

  interface PaintedEllipse {
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly style: string;
  }

  function extractRects(ops: readonly RecordedOp[]): PaintedRect[] {
    const out: PaintedRect[] = [];
    for (const op of ops) {
      if (op.op !== 'fillRect') continue;
      const m = /^fillRect\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
      if (m !== null) {
        out.push({ x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]), style: op.style ?? '' });
      }
    }
    return out;
  }

  function extractPaintedSegments(ops: readonly RecordedOp[]): PaintedSeg[] {
    const segs: PaintedSeg[] = [];
    let cmds: Array<
      | { readonly t: 'M'; readonly x: number; readonly y: number }
      | { readonly t: 'L'; readonly x: number; readonly y: number }
      | { readonly t: 'Z' }
    > = [];
    for (const op of ops) {
      if (op.op === 'beginPath') {
        cmds = [];
      } else if (op.op === 'moveTo' || op.op === 'lineTo') {
        const m = /^(?:moveTo|lineTo)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          cmds.push({ t: op.op === 'moveTo' ? 'M' : 'L', x: Number(m[1]), y: Number(m[2]) });
        }
      } else if (op.op === 'closePath') {
        cmds.push({ t: 'Z' });
      } else if (op.op === 'stroke') {
        const lw = op.lineWidth ?? 1;
        const cap = op.lineCap ?? 'butt';
        const style = op.style ?? '';
        let mx = 0;
        let my = 0;
        let px = 0;
        let py = 0;
        let hasSub = false;
        for (const cmd of cmds) {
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
          } else {
            if (hasSub && (Math.abs(px - mx) > 1e-6 || Math.abs(py - my) > 1e-6)) {
              segs.push({ x0: px, y0: py, x1: mx, y1: my, lineWidth: lw, lineCap: cap, style });
            }
            px = mx;
            py = my;
          }
        }
      }
    }
    return segs;
  }

  function extractFilledEllipses(ops: readonly RecordedOp[]): PaintedEllipse[] {
    const out: PaintedEllipse[] = [];
    const scaleStack: Array<readonly [number, number]> = [];
    let sx = 1;
    let sy = 1;
    let pending: Array<{ readonly cx: number; readonly cy: number; readonly rx: number; readonly ry: number }> = [];
    for (const op of ops) {
      if (op.op === 'save') {
        scaleStack.push([sx, sy]);
      } else if (op.op === 'restore') {
        const prev = scaleStack.pop();
        if (prev !== undefined) {
          sx = prev[0];
          sy = prev[1];
        } else {
          sx = 1;
          sy = 1;
        }
      } else if (op.op === 'scale') {
        const m = /^scale\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          sx *= Number(m[1]);
          sy *= Number(m[2]);
        }
      } else if (op.op === 'beginPath') {
        pending = [];
      } else if (op.op === 'arc') {
        const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),/.exec(op.geometry);
        if (m !== null) {
          const r = Number(m[3]);
          pending.push({ cx: Number(m[1]), cy: Number(m[2]), rx: Math.abs(r * sx), ry: Math.abs(r * sy) });
        }
      } else if (op.op === 'fill' && pending.length > 0) {
        const style = op.style ?? '';
        for (const e of pending) {
          out.push({ cx: e.cx, cy: e.cy, rx: e.rx, ry: e.ry, style });
        }
      }
    }
    return out;
  }

  function assertStrictTileBounds(
    ops: readonly RecordedOp[],
    ox: number,
    oy: number,
    sz: number,
    label: string,
  ): void {
    const eps = 0.08;
    const scaleStack: Array<readonly [number, number]> = [];
    let sx = 1;
    let sy = 1;

    for (const op of ops) {
      expect(/NaN|Infinity/i.test(op.geometry), `${label} non-finite op: ${op.geometry}`).toBe(false);
      expect(op.op === 'setLineDash', `${label} must never call setLineDash`).toBe(false);
      if (op.op === 'save') {
        scaleStack.push([sx, sy]);
      } else if (op.op === 'restore') {
        const prev = scaleStack.pop();
        if (prev !== undefined) {
          sx = prev[0];
          sy = prev[1];
        } else {
          sx = 1;
          sy = 1;
        }
      } else if (op.op === 'scale') {
        const m = /^scale\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable scale`).not.toBeNull();
        if (m !== null) {
          sx *= Number(m[1]);
          sy *= Number(m[2]);
        }
      } else if (op.op === 'moveTo' || op.op === 'lineTo') {
        const m = /^(?:moveTo|lineTo)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable ${op.op}`).not.toBeNull();
        if (m !== null) {
          const px = Number(m[1]);
          const py = Number(m[2]);
          expect(px, `${label} ${op.op} x >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
          expect(px, `${label} ${op.op} x <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
          expect(py, `${label} ${op.op} y >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
          expect(py, `${label} ${op.op} y <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
        }
      } else if (op.op === 'rect' || op.op === 'fillRect' || op.op === 'strokeRect') {
        const m = /^(?:rect|fillRect|strokeRect)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(
          op.geometry,
        );
        expect(m, `${label} unparseable ${op.op}`).not.toBeNull();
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
        expect(m, `${label} unparseable arc`).not.toBeNull();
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
        expect(px, `${label} painted seg x >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
        expect(px, `${label} painted seg x <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
        expect(py, `${label} painted seg y >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
        expect(py, `${label} painted seg y <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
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

  function createExactGeometryRecorder(): {
    readonly ctx: CanvasRenderingContext2D;
    readonly rects: PaintedRect[];
    readonly segs: PaintedSeg[];
    readonly ellipses: PaintedEllipse[];
    readonly styles: string[];
  } {
    const rects: PaintedRect[] = [];
    const segs: PaintedSeg[] = [];
    const ellipses: PaintedEllipse[] = [];
    const styles: string[] = [];

    interface ExactFrame {
      fillStyle: string;
      strokeStyle: string;
      lineWidth: number;
      lineCap: CanvasLineCap;
      lineJoin: CanvasLineJoin;
      tx: number;
      ty: number;
      sx: number;
      sy: number;
    }
    const stack: ExactFrame[] = [];
    let fillStyle = '';
    let strokeStyle = '';
    let lineWidth = 1;
    let lineCap: CanvasLineCap = 'butt';
    let lineJoin: CanvasLineJoin = 'miter';
    let tx = 0;
    let ty = 0;
    let sx = 1;
    let sy = 1;

    let cmds: Array<
      | { readonly t: 'M'; readonly x: number; readonly y: number }
      | { readonly t: 'L'; readonly x: number; readonly y: number }
      | { readonly t: 'Z' }
    > = [];
    let pendingArcs: Array<{ readonly cx: number; readonly cy: number; readonly rx: number; readonly ry: number }> = [];

    const ctx = {
      get fillStyle() {
        return fillStyle;
      },
      set fillStyle(v: unknown) {
        fillStyle = typeof v === 'string' ? v : '';
      },
      get strokeStyle() {
        return strokeStyle;
      },
      set strokeStyle(v: unknown) {
        strokeStyle = typeof v === 'string' ? v : '';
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
      save(): void {
        stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, tx, ty, sx, sy });
      },
      restore(): void {
        const prev = stack.pop();
        if (prev !== undefined) {
          fillStyle = prev.fillStyle;
          strokeStyle = prev.strokeStyle;
          lineWidth = prev.lineWidth;
          lineCap = prev.lineCap;
          lineJoin = prev.lineJoin;
          tx = prev.tx;
          ty = prev.ty;
          sx = prev.sx;
          sy = prev.sy;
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
      beginPath(): void {
        cmds = [];
        pendingArcs = [];
      },
      closePath(): void {
        cmds.push({ t: 'Z' });
      },
      moveTo(px: number, py: number): void {
        cmds.push({ t: 'M', x: px * sx + tx, y: py * sy + ty });
      },
      lineTo(px: number, py: number): void {
        cmds.push({ t: 'L', x: px * sx + tx, y: py * sy + ty });
      },
      arc(cx: number, cy: number, r: number): void {
        pendingArcs.push({
          cx: cx * sx + tx,
          cy: cy * sy + ty,
          rx: Math.abs(r * sx),
          ry: Math.abs(r * sy),
        });
      },
      fillRect(rx: number, ry: number, rw: number, rh: number): void {
        styles.push(fillStyle);
        rects.push({ x: rx * sx + tx, y: ry * sy + ty, w: rw * sx, h: rh * sy, style: fillStyle });
      },
      fill(): void {
        styles.push(fillStyle);
        for (const a of pendingArcs) {
          ellipses.push({ cx: a.cx, cy: a.cy, rx: a.rx, ry: a.ry, style: fillStyle });
        }
      },
      stroke(): void {
        styles.push(strokeStyle);
        let mx = 0;
        let my = 0;
        let px = 0;
        let py = 0;
        let hasSub = false;
        for (const cmd of cmds) {
          if (cmd.t === 'M') {
            mx = cmd.x;
            my = cmd.y;
            px = cmd.x;
            py = cmd.y;
            hasSub = true;
          } else if (cmd.t === 'L') {
            if (hasSub) {
              segs.push({ x0: px, y0: py, x1: cmd.x, y1: cmd.y, lineWidth, lineCap, style: strokeStyle });
            }
            px = cmd.x;
            py = cmd.y;
          } else {
            if (hasSub && (Math.abs(px - mx) > 1e-9 || Math.abs(py - my) > 1e-9)) {
              segs.push({ x0: px, y0: py, x1: mx, y1: my, lineWidth, lineCap, style: strokeStyle });
            }
            px = mx;
            py = my;
          }
        }
      },
    } as unknown as CanvasRenderingContext2D;

    return { ctx, rects, segs, ellipses, styles };
  }

  it('[Audit #6 P2] breaks locked 0.28/0.72 1F curb cross-joints (>=4 distinct ratios/12-tile H&V), yields >=5 distinct pure-geometry signatures/8-tile run across all 3 Layer A variants + drain notches + weathering, preserves continuous frame & zero room/floor-parity regression', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const size = 48;
    const gutterW = size * 0.14;
    const gutterStyle = withAlpha(p1.crackInk, 0.46);
    const notchStyle = withAlpha(p1.crackInk, 0.54);
    const mortarStyle = withAlpha(p1.crackInk, 0.76);
    const railStrongStyle = withAlpha(p1.wallTrimStrong, 0.32);
    const railSubtleStyle = withAlpha(p1.wallTrimSubtle, 0.52);
    const v0WashAStyle = withAlpha(p1.floorWash, 0.3);
    const v0WashBStyle = withAlpha(p1.floorWash, 0.52);
    const v1WashMidStyle = withAlpha(p1.floorWash, 0.48);
    const v1BevelStyle = withAlpha(p1.wallTrimStrong, 0.22);
    const v2RunnerStyle = withAlpha(p1.floorWash, 0.38);
    const v2BedStyle = withAlpha(p1.crackInk, 0.28);
    const v2PerimStyle = withAlpha(p1.crackInk, 0.72);
    const v2LipStyle = withAlpha(p1.wallTrimSubtle, 0.42);
    const v2TickStyle = withAlpha(p1.wallTrimStrong, 0.2);
    const drainFillStyle = withAlpha(p1.abyssBg, 0.78);
    const drainCheekStyle = withAlpha(p1.wallTrimSubtle, 0.38);
    const mossDarkStyle = withAlpha(p1.accentDark, 0.18);
    const mossMidStyle = withAlpha(p1.accentMid, 0.1);
    const crackInkStyle = withAlpha(p1.crackInk, 0.64);
    const crackLipStyle = withAlpha(p1.wallTrimSubtle, 0.2);

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      const sigs8 = new Set<string>();
      const pureSigs8 = new Set<string>();
      const jointARatios12 = new Set<string>();
      const jointBRatios12 = new Set<string>();
      const combinedJointRatios12 = new Set<string>();
      let v0Count16 = 0;
      let v1Count16 = 0;
      let v2Count16 = 0;
      let drainCount16 = 0;
      let mossCount16 = 0;
      let crackCount16 = 0;

      for (let i = 0; i < 16; i += 1) {
        const gx = horiz ? 4 + i : 3;
        const gy = horiz ? 3 : 4 + i;
        const rec = createRecordingCtx();
        const recRepeat = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, size, axis);
        drawThemedFloorSurface(recRepeat.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, size, axis);

        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('miter');
        expect(rec.ops, `1F ${axis} corridor (${gx},${gy}) must be 100% deterministic`).toEqual(recRepeat.ops);
        assertStrictTileBounds(rec.ops, 0, 0, size, `1F ${axis} corridor @48px (${gx},${gy})`);

        const rects = extractRects(rec.ops);
        const segs = extractPaintedSegments(rec.ops);
        const ellipses = extractFilledEllipses(rec.ops);

        const fullSig = rec.ops.map((o) => o.geometry).join('|');
        if (i < 8) sigs8.add(fullSig);

        const pureGeomSig = [
          ...segs.map((s) => `S:${s.x0.toFixed(1)},${s.y0.toFixed(1)}-${s.x1.toFixed(1)},${s.y1.toFixed(1)}`),
          ...ellipses.map((e) => `E:${e.cx.toFixed(1)},${e.cy.toFixed(1)},${e.rx.toFixed(1)},${e.ry.toFixed(1)}`),
          ...rects
            .filter(
              (r) =>
                r.style === v2BedStyle ||
                r.style === drainFillStyle ||
                r.style === v1WashMidStyle,
            )
            .map((r) => `R:${r.x.toFixed(1)},${r.y.toFixed(1)},${r.w.toFixed(1)},${r.h.toFixed(1)}`),
        ]
          .sort()
          .join('|');
        if (i < 8) pureSigs8.add(pureGeomSig);

        // 1. Continuous structural frame preserved unbroken 0..size on every tile.
        const gutterRects = rects.filter((r) => r.style === gutterStyle);
        expect(gutterRects.length, `1F ${axis} (${gx},${gy}) must emit 2 flanking gutters`).toBe(2);
        for (const gr of gutterRects) {
          if (horiz) {
            expect(gr.x).toBe(0);
            expect(gr.w).toBe(size);
            expect(Math.abs(gr.h - gutterW)).toBeLessThanOrEqual(0.15);
          } else {
            expect(gr.y).toBe(0);
            expect(gr.h).toBe(size);
            expect(Math.abs(gr.w - gutterW)).toBeLessThanOrEqual(0.15);
          }
        }

        const hasFullSpanSeg = (style: string, crossTarget: number): boolean =>
          segs.some((s) =>
            horiz
              ? s.style === style &&
                s.x0 === 0 &&
                s.x1 === size &&
                Math.abs(s.y0 - crossTarget) <= 0.15 &&
                Math.abs(s.y1 - crossTarget) <= 0.15
              : s.style === style &&
                s.y0 === 0 &&
                s.y1 === size &&
                Math.abs(s.x0 - crossTarget) <= 0.15 &&
                Math.abs(s.x1 - crossTarget) <= 0.15,
          );
        expect(hasFullSpanSeg(mortarStyle, size * 0.15), `1F ${axis} continuous 0.15 curb seam`).toBe(true);
        expect(hasFullSpanSeg(mortarStyle, size * 0.85), `1F ${axis} continuous 0.85 curb seam`).toBe(true);
        expect(hasFullSpanSeg(railStrongStyle, size * 0.15 + 0.9), `1F ${axis} continuous strong curb rail`).toBe(true);
        expect(hasFullSpanSeg(railSubtleStyle, size * 0.85 - 0.9), `1F ${axis} continuous subtle curb rail`).toBe(true);
        expect(rec.styles.includes(notchStyle), `1F ${axis} (${gx},${gy}) seamless tile-seam corner notches`).toBe(true);

        // 2. Layer A: strictly one of 3 courtyard causeway variants inside [0.16..0.84].
        const hasV0Wash = rec.styles.includes(v0WashAStyle) || rec.styles.includes(v0WashBStyle);
        const hasV1 = rec.styles.includes(v1WashMidStyle) && rec.styles.includes(v1BevelStyle);
        const hasV2 =
          rec.styles.includes(v2RunnerStyle) &&
          rec.styles.includes(v2PerimStyle) &&
          rec.styles.includes(v2LipStyle) &&
          rec.styles.includes(v2TickStyle);
        expect(Number(hasV0Wash) + Number(hasV1) + Number(hasV2), `1F ${axis} (${gx},${gy}) exact 1 Layer A variant`).toBe(1);
        if (hasV0Wash) v0Count16 += 1;
        else if (hasV1) v1Count16 += 1;
        else v2Count16 += 1;

        // 3. Layer B: staggered flanking curbstone cross-joints (not locked to 0.28/0.72!) + catchlights inside gutters.
        const curbJoints = segs.filter((s) => {
          if (s.style !== mortarStyle) return false;
          const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 0.05 : Math.abs(s.y0 - s.y1) < 0.05;
          if (!isTrans) return false;
          const cMin = horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1);
          const cMax = horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1);
          return cMax <= size * 0.15 + 0.15 || cMin >= size * 0.85 - 0.15;
        });
        expect(curbJoints.length, `1F ${axis} (${gx},${gy}) must emit 2 flanking curbstone cross-joints`).toBe(2);
        let side0Joint = -1;
        let side1Joint = -1;
        for (const cj of curbJoints) {
          const cMax = horiz ? Math.max(cj.y0, cj.y1) : Math.max(cj.x0, cj.x1);
          const aPos = horiz ? cj.x0 : cj.y0;
          const ratioStr = (aPos / size).toFixed(3);
          if (cMax <= size * 0.15 + 0.15) {
            side0Joint = aPos;
            if (i < 12) {
              jointARatios12.add(ratioStr);
              combinedJointRatios12.add(ratioStr);
            }
          } else {
            side1Joint = aPos;
            if (i < 12) {
              jointBRatios12.add(ratioStr);
              combinedJointRatios12.add(ratioStr);
            }
          }
        }
        expect(side0Joint).toBeGreaterThan(size * 0.17);
        expect(side1Joint).toBeGreaterThan(size * 0.17);
        expect(Math.abs(side0Joint - side1Joint), `1F ${axis} (${gx},${gy}) staggered curb cross-joints`).toBeGreaterThanOrEqual(
          size * 0.14,
        );

        // Matching cross-joint catchlight bevels strictly bounded inside [0..gutterW] & [size - gutterW..size].
        const curbCatchlights = segs.filter((s) => {
          if (s.style !== railSubtleStyle) return false;
          return horiz ? Math.abs(s.x0 - s.x1) < 0.05 : Math.abs(s.y0 - s.y1) < 0.05;
        });
        expect(curbCatchlights.length, `1F ${axis} (${gx},${gy}) 2 curb cross-joint catchlights`).toBe(2);
        for (const cl of curbCatchlights) {
          const cMin = horiz ? Math.min(cl.y0, cl.y1) : Math.min(cl.x0, cl.x1);
          const cMax = horiz ? Math.max(cl.y0, cl.y1) : Math.max(cl.x0, cl.x1);
          const inSide0 = cMin >= 0 - 0.05 && cMax <= gutterW + 0.08;
          const inSide1 = cMin >= size - gutterW - 0.08 && cMax <= size + 0.05;
          expect(inSide0 || inSide1, `1F ${axis} (${gx},${gy}) curb catchlight [${cMin}..${cMax}] strictly inside gutter`).toBe(true);
        }

        // Layer B: gutter drain notch tucked inside outer gutter, clear of that side's cross-joint & tile borders.
        const drainRects = rects.filter((r) => r.style === drainFillStyle);
        const drainCheeks = segs.filter((s) => s.style === drainCheekStyle);
        expect(drainCheeks.length).toBe(drainRects.length * 2);
        if (drainRects.length > 0) {
          drainCount16 += 1;
          expect(drainRects.length).toBe(1);
          const dr = drainRects[0];
          if (dr !== undefined) {
            const c0 = horiz ? dr.y : dr.x;
            const c1 = horiz ? dr.y + dr.h : dr.x + dr.w;
            const a0 = horiz ? dr.x : dr.y;
            const a1 = horiz ? dr.x + dr.w : dr.y + dr.h;
            const inGutter0 = c0 > 0.3 && c1 < gutterW - 0.2;
            const inGutter1 = c0 > size - gutterW + 0.2 && c1 < size - 0.3;
            expect(inGutter0 || inGutter1, `1F ${axis} (${gx},${gy}) drain notch [${c0}..${c1}] inside outer gutter`).toBe(true);
            expect(a0, `1F drain notch clears leading border`).toBeGreaterThan(size * 0.14);
            expect(a1, `1F drain notch clears trailing border`).toBeLessThan(size * 0.86);
            const sj = inGutter0 ? side0Joint : side1Joint;
            expect(a1 < sj - 1.0 || a0 > sj + 1.0, `1F drain notch [${a0}..${a1}] clears curb joint ${sj}`).toBe(true);
          }
        }

        // Layer C: moss tufts & hairline slate fractures.
        const mossEllipses = ellipses.filter((e) => e.style === mossDarkStyle || e.style === mossMidStyle);
        if (mossEllipses.length > 0) {
          mossCount16 += 1;
          expect(mossEllipses.length).toBeGreaterThanOrEqual(2);
          expect(mossEllipses.length).toBeLessThanOrEqual(3);
        }
        const crackSegs = segs.filter((s) => s.style === crackInkStyle || s.style === crackLipStyle);
        if (crackSegs.length > 0) {
          crackCount16 += 1;
          for (const cs of crackSegs) {
            const cMin = (horiz ? Math.min(cs.y0, cs.y1) : Math.min(cs.x0, cs.x1)) - cs.lineWidth * 0.5;
            const cMax = (horiz ? Math.max(cs.y0, cs.y1) : Math.max(cs.x0, cs.x1)) + cs.lineWidth * 0.5;
            expect(cMin, `1F ${axis} (${gx},${gy}) crack clears top/left curb rail & notches`).toBeGreaterThan(size * 0.22);
            expect(cMax, `1F ${axis} (${gx},${gy}) crack clears bottom/right curb rail & notches`).toBeLessThan(size * 0.78);
            if (hasV2) {
              const aMax = (horiz ? Math.max(cs.x0, cs.x1) : Math.max(cs.y0, cs.y1)) + cs.lineWidth * 0.5;
              expect(aMax, `1F ${axis} (${gx},${gy}) Variant 2 crack clears key-stone perimeter`).toBeLessThan(size * 0.22 - 0.3);
            }
          }
        }
      }

      // Audit #6 [P2] acceptance assertions.
      expect(
        jointARatios12.size,
        `1F ${axis} 12-tile side-0 curb cross-joint ratios >= 4 (got ${jointARatios12.size})`,
      ).toBeGreaterThanOrEqual(4);
      expect(
        jointBRatios12.size,
        `1F ${axis} 12-tile side-1 curb cross-joint ratios >= 4 (got ${jointBRatios12.size})`,
      ).toBeGreaterThanOrEqual(4);
      expect(
        combinedJointRatios12.size,
        `1F ${axis} 12-tile combined curb cross-joint ratios >= 8 (got ${combinedJointRatios12.size})`,
      ).toBeGreaterThanOrEqual(8);
      expect(sigs8.size, `1F ${axis} 8-tile full signatures >= 5 (got ${sigs8.size})`).toBeGreaterThanOrEqual(5);
      expect(pureSigs8.size, `1F ${axis} 8-tile pure-geometry signatures >= 5 (got ${pureSigs8.size})`).toBeGreaterThanOrEqual(5);
      expect(v0Count16, `1F ${axis} 16-tile run exercises Variant 0 stepping stones`).toBeGreaterThanOrEqual(2);
      expect(v1Count16, `1F ${axis} 16-tile run exercises Variant 1 3-course flags`).toBeGreaterThanOrEqual(2);
      expect(v2Count16, `1F ${axis} 16-tile run exercises Variant 2 key-stones`).toBeGreaterThanOrEqual(2);
      expect(drainCount16, `1F ${axis} 16-tile run exercises gutter drain notches`).toBeGreaterThanOrEqual(2);
      expect(mossCount16, `1F ${axis} 16-tile run exercises gutter moss tufts`).toBeGreaterThanOrEqual(2);
      expect(crackCount16, `1F ${axis} 16-tile run exercises hairline slate cracks`).toBeGreaterThanOrEqual(2);
    }

    // Zero Regression: 1F rooms (`corridorAxis === 'none'`) 100% bit-identical with 0 corridor bleed,
    // 1F corridors emit 0 room-plinth tokens, and `floor: undefined === floor: 1` for H & V corridors.
    const corridorOnlyStyles = [
      gutterStyle,
      notchStyle,
      mortarStyle,
      railStrongStyle,
      v0WashAStyle,
      v0WashBStyle,
      v1WashMidStyle,
      v1BevelStyle,
      v2RunnerStyle,
      v2BedStyle,
      v2LipStyle,
      v2TickStyle,
      drainCheekStyle,
      mossDarkStyle,
      mossMidStyle,
      crackInkStyle,
      crackLipStyle,
    ] as const;
    const roomPlinthOnlyStyles = [
      withAlpha(PALETTE.inkDeep, 0.72),
      withAlpha(PALETTE.inkDeep, 0.86),
      withAlpha(PALETTE.inkDeep, 0.52),
      withAlpha(PALETTE.inkDeep, 0.42),
      withAlpha(PALETTE.amberMuted, 0.24),
      withAlpha(PALETTE.borderStrong, 0.24),
    ] as const;

    for (let gy = 0; gy < 6; gy += 1) {
      for (let gx = 0; gx < 6; gx += 1) {
        const roomOmitted = createRecordingCtx();
        const roomExplicit = createRecordingCtx();
        drawThemedFloorSurface(roomOmitted.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, size);
        drawThemedFloorSurface(roomExplicit.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, size, 'none');
        expect(roomOmitted.ops).toEqual(roomExplicit.ops);
        for (const forbidden of corridorOnlyStyles) {
          expect(
            roomExplicit.styles.includes(forbidden),
            `1F room (${gx},${gy}) must not bleed corridor style ${forbidden}`,
          ).toBe(false);
        }
        expect(
          extractRects(roomExplicit.ops).some((r) => r.style === drainFillStyle),
          `1F room (${gx},${gy}) must not bleed corridor drain fillRect`,
        ).toBe(false);
        for (const axis of ['horizontal', 'vertical'] as const) {
          const tileDef = createRecordingCtx();
          const tileF1 = createRecordingCtx();
          drawDungeonTile(
            tileDef.ctx,
            { gridX: gx, gridY: gy, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: axis },
            0,
            0,
            size,
            0,
          );
          drawDungeonTile(
            tileF1.ctx,
            { floor: 1, gridX: gx, gridY: gy, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: axis },
            0,
            0,
            size,
            0,
          );
          expect(tileDef.ops, `floor: undefined === floor: 1 on 1F ${axis} (${gx},${gy})`).toEqual(tileF1.ops);
          for (const plinthStyle of roomPlinthOnlyStyles) {
            expect(
              tileF1.styles.includes(plinthStyle),
              `1F ${axis} corridor (${gx},${gy}) must not bleed room plinth style ${plinthStyle}`,
            ).toBe(false);
          }
        }
      }
    }
  });

  it('enforces strict bounds across [6,8,10,12,15,16,24,40,48,64] & origins [0,0],[48,96],[-96,-144], Variant 2 disjoint lip clearance, clean <16px LOD, cross-size invariance, L<=0.022 & stacked deltaL<=0.022 < L(wallCap), Normal & Machado P/D/T CVD >=4.5:1, zero cache churn & zero-alloc hygiene', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const v0WashAStyle = withAlpha(p1.floorWash, 0.3);
    const v0WashBStyle = withAlpha(p1.floorWash, 0.52);
    const v1WashMidStyle = withAlpha(p1.floorWash, 0.48);
    const v1BevelStyle = withAlpha(p1.wallTrimStrong, 0.22);
    const v2RunnerStyle = withAlpha(p1.floorWash, 0.38);
    const v2BedStyle = withAlpha(p1.crackInk, 0.28);
    const v2PerimStyle = withAlpha(p1.crackInk, 0.72);
    const v2LipStyle = withAlpha(p1.wallTrimSubtle, 0.42);
    const v2TickStyle = withAlpha(p1.wallTrimStrong, 0.2);
    const railSubtleStyle = withAlpha(p1.wallTrimSubtle, 0.52);
    const drainFillStyle = withAlpha(p1.abyssBg, 0.78);
    const drainCheekStyle = withAlpha(p1.wallTrimSubtle, 0.38);
    const mossDarkStyle = withAlpha(p1.accentDark, 0.18);
    const mossMidStyle = withAlpha(p1.accentMid, 0.1);
    const crackInkStyle = withAlpha(p1.crackInk, 0.64);
    const crackLipStyle = withAlpha(p1.wallTrimSubtle, 0.2);

    let moss2Coord: readonly [number, number] | null = null;
    let moss3Coord: readonly [number, number] | null = null;
    let sampleV1Coord: readonly [number, number] | null = null;
    let sampleV2Coord: readonly [number, number] | null = null;
    let sampleDrainCoord: readonly [number, number] | null = null;
    let sampleCrackCoord: readonly [number, number] | null = null;

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      const pickedCoords: Array<readonly [number, number]> = [];
      const v2Coords: Array<readonly [number, number]> = [];
      let foundV0 = false;
      let foundV1 = false;
      let foundV2 = false;
      let foundDrain = false;
      let foundMoss = false;
      let foundCrack = false;

      for (let i = 0; i < 40; i += 1) {
        const gx = horiz ? 4 + i : 3;
        const gy = horiz ? 3 : 4 + i;
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, 48, axis);
        const hasV0 = rec.styles.includes(v0WashAStyle) || rec.styles.includes(v0WashBStyle);
        const hasV1 = rec.styles.includes(v1WashMidStyle);
        const hasV2 = rec.styles.includes(v2RunnerStyle);
        const hasDrain = rec.styles.includes(drainFillStyle);
        const mossEllipses = extractFilledEllipses(rec.ops).filter(
          (e) => e.style === mossDarkStyle || e.style === mossMidStyle,
        );
        const hasMoss = mossEllipses.length > 0;
        const hasCrack = rec.styles.includes(crackInkStyle);

        if (horiz && hasV1 && sampleV1Coord === null) sampleV1Coord = [gx, gy];
        if (hasV2) {
          v2Coords.push([gx, gy]);
          if (horiz && sampleV2Coord === null) sampleV2Coord = [gx, gy];
        }
        if (horiz && hasDrain && sampleDrainCoord === null) sampleDrainCoord = [gx, gy];
        if (horiz && hasCrack && sampleCrackCoord === null) sampleCrackCoord = [gx, gy];
        if (horiz && mossEllipses.length === 2 && moss2Coord === null) moss2Coord = [gx, gy];
        if (horiz && mossEllipses.length === 3 && moss3Coord === null) moss3Coord = [gx, gy];

        const want =
          (!foundV0 && hasV0) ||
          (!foundV1 && hasV1) ||
          (!foundV2 && hasV2) ||
          (!foundDrain && hasDrain) ||
          (!foundMoss && hasMoss) ||
          (!foundCrack && hasCrack);
        if (want) {
          pickedCoords.push([gx, gy]);
          if (hasV0) foundV0 = true;
          if (hasV1) foundV1 = true;
          if (hasV2) foundV2 = true;
          if (hasDrain) foundDrain = true;
          if (hasMoss) foundMoss = true;
          if (hasCrack) foundCrack = true;
        }
      }

      expect(
        foundV0 && foundV1 && foundV2 && foundDrain && foundMoss && foundCrack,
        `1F ${axis} must cover all 3 variants + drain + moss + crack`,
      ).toBe(true);
      expect(v2Coords.length, `1F ${axis} must exercise multiple Variant 2 key-stones`).toBeGreaterThanOrEqual(4);
      pickedCoords.push([-5, -9]);

      const sub16GatedStyles = [
        v1WashMidStyle,
        v1BevelStyle,
        v2RunnerStyle,
        v2BedStyle,
        v2PerimStyle,
        v2LipStyle,
        v2TickStyle,
        drainFillStyle,
        drainCheekStyle,
        crackInkStyle,
        crackLipStyle,
      ] as const;

      const featureFlagsByCoord = new Map<string, string>();
      for (const sz of [6, 8, 10, 12, 15, 16, 24, 40, 48, 64] as const) {
        for (const [ox, oy] of [
          [0, 0],
          [48, 96],
          [-96, -144],
        ] as const) {
          for (const [gx, gy] of pickedCoords) {
            const recA = createRecordingCtx();
            const recB = createRecordingCtx();
            recA.ctx.lineCap = 'round';
            recA.ctx.lineJoin = 'bevel';
            recB.ctx.lineCap = 'square';
            recB.ctx.lineJoin = 'round';
            drawThemedFloorSurface(recA.ctx, FLOOR_THEMES[1], gx, gy, ox, oy, sz, axis);
            drawThemedFloorSurface(recB.ctx, FLOOR_THEMES[1], gx, gy, ox, oy, sz, axis);

            expect(recA.getSaveDepth()).toBe(0);
            expect(recB.getSaveDepth()).toBe(0);
            expect(recA.ctx.lineCap).toBe('butt');
            expect(recA.ctx.lineJoin).toBe('miter');
            expect(recA.ops, `1F ${axis} @${sz}px (${gx},${gy}) polluted lineCap/lineJoin parity`).toEqual(recB.ops);
            assertStrictTileBounds(recA.ops, ox, oy, sz, `1F ${axis} @${sz}px (${gx},${gy})@(${ox},${oy})`);

            if (sz < 10) {
              expect(recA.styles.includes(mossDarkStyle), `1F ${axis} @${sz}px omits moss < 10px`).toBe(false);
              expect(recA.styles.includes(mossMidStyle), `1F ${axis} @${sz}px omits moss < 10px`).toBe(false);
            }
            if (sz < 16) {
              for (const ds of sub16GatedStyles) {
                expect(recA.styles.includes(ds), `1F ${axis} @${sz}px must gate ${ds} at >= 16px`).toBe(false);
              }
            } else if (ox === 0 && oy === 0) {
              const sig = [
                recA.styles.includes(v0WashAStyle) || recA.styles.includes(v0WashBStyle) ? '0' : '',
                recA.styles.includes(v1WashMidStyle) ? '1' : '',
                recA.styles.includes(v2RunnerStyle) ? '2' : '',
                recA.styles.includes(drainFillStyle) ? 'D' : '',
                recA.styles.includes(mossDarkStyle) ? 'M' : '',
                recA.styles.includes(crackInkStyle) ? 'K' : '',
              ].join('');
              const key = `${gx},${gy}`;
              const prev = featureFlagsByCoord.get(key);
              if (prev === undefined) {
                featureFlagsByCoord.set(key, sig);
              } else {
                expect(sig, `1F ${axis} (${key}) cross-size feature invariance @${sz}px`).toBe(prev);
              }
            }
          }
        }
      }

      // Variant 2 Key-Stone geometric disjointness check across [16, 24, 40, 48, 64]:
      // lower-right damp stone lip (wallTrimSubtle@0.42) strictly clears incised perimeter (crackInk@0.72)
      // AND outer curb rail (wallTrimSubtle@0.52); centered directional guide tick clears perimeter!
      for (const [kgx, kgy] of v2Coords.slice(0, 4)) {
        for (const sz of [16, 24, 40, 48, 64] as const) {
          const kRec = createExactGeometryRecorder();
          drawThemedFloorSurface(kRec.ctx, FLOOR_THEMES[1], kgx, kgy, 0, 0, sz, axis);
          const segs = kRec.segs;
          const perimSegs = segs.filter((s) => s.style === v2PerimStyle);
          const lipSegs = segs.filter((s) => s.style === v2LipStyle);
          const tickSegs = segs.filter((s) => s.style === v2TickStyle);
          const curbRailSeg = segs.find((s) =>
            s.style === railSubtleStyle && (horiz ? s.x0 === 0 && s.x1 === sz : s.y0 === 0 && s.y1 === sz),
          );

          expect(perimSegs.length, `1F ${axis} V2 @${sz}px 4 perimeter sides`).toBe(4);
          expect(lipSegs.length, `1F ${axis} V2 @${sz}px 2 lower-right lip legs`).toBe(2);
          expect(tickSegs.length, `1F ${axis} V2 @${sz}px 1 centered guide tick`).toBe(1);
          expect(curbRailSeg).toBeDefined();

          const perimLW = perimSegs[0]?.lineWidth ?? 0;
          const lipLW = lipSegs[0]?.lineWidth ?? 0;
          const perimMaxA = Math.max(...perimSegs.map((s) => (horiz ? Math.max(s.x0, s.x1) : Math.max(s.y0, s.y1))));
          const perimMaxC = Math.max(...perimSegs.map((s) => (horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1))));
          const perimMinA = Math.min(...perimSegs.map((s) => (horiz ? Math.min(s.x0, s.x1) : Math.min(s.y0, s.y1))));
          const perimMinC = Math.min(...perimSegs.map((s) => (horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1))));

          const lipCrossLeg = lipSegs.find((s) => (horiz ? Math.abs(s.y0 - s.y1) < 1e-6 : Math.abs(s.x0 - s.x1) < 1e-6));
          const lipAxialLeg = lipSegs.find((s) => (horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6));
          expect(lipCrossLeg).toBeDefined();
          expect(lipAxialLeg).toBeDefined();
          if (lipCrossLeg !== undefined && lipAxialLeg !== undefined && curbRailSeg !== undefined) {
            const lipCrossPos = horiz ? lipCrossLeg.y0 : lipCrossLeg.x0;
            const lipAxialPos = horiz ? lipAxialLeg.x0 : lipAxialLeg.y0;
            const crossGap = lipCrossPos - perimMaxC - (perimLW + lipLW) * 0.5;
            const axialGap = lipAxialPos - perimMaxA - (perimLW + lipLW) * 0.5;
            expect(crossGap, `1F ${axis} V2 @${sz}px lip cross gap > 0.1 (got ${crossGap.toFixed(3)})`).toBeGreaterThan(0.1);
            expect(axialGap, `1F ${axis} V2 @${sz}px lip axial gap > 0.1 (got ${axialGap.toFixed(3)})`).toBeGreaterThan(0.1);

            const railCross = horiz ? curbRailSeg.y0 : curbRailSeg.x0;
            const railClear = railCross - curbRailSeg.lineWidth * 0.5 - (lipCrossPos + lipLW * 0.5);
            expect(railClear, `1F ${axis} V2 @${sz}px lip clears outer curb rail > 0.1 (got ${railClear.toFixed(3)})`).toBeGreaterThan(0.1);
          }

          const tick = tickSegs[0];
          if (tick !== undefined) {
            const tA0 = horiz ? Math.min(tick.x0, tick.x1) : Math.min(tick.y0, tick.y1);
            const tA1 = horiz ? Math.max(tick.x0, tick.x1) : Math.max(tick.y0, tick.y1);
            const tC = horiz ? tick.y0 : tick.x0;
            expect(tA0 - (perimMinA + perimLW * 0.5), `1F V2 @${sz}px tick clears left/top perimeter`).toBeGreaterThan(1.0);
            expect(perimMaxA - perimLW * 0.5 - tA1, `1F V2 @${sz}px tick clears right/bottom perimeter`).toBeGreaterThan(1.0);
            expect(tC - tick.lineWidth * 0.5 - (perimMinC + perimLW * 0.5), `1F V2 @${sz}px tick cross clearance`).toBeGreaterThan(1.0);
            expect(perimMaxC - perimLW * 0.5 - (tC + tick.lineWidth * 0.5), `1F V2 @${sz}px tick cross clearance`).toBeGreaterThan(1.0);
          }
        }
      }
    }

    // 2. Luminance, parsed stacked deltaL <= 0.022 & L < L(p1.wallCap), and Normal + Machado CVD >= 4.5:1.
    const parseRgba = (style: string): { readonly r: number; readonly g: number; readonly b: number; readonly a: number } => {
      const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(style);
      if (m === null) {
        throw new Error(`Expected rgba() style, got: ${style}`);
      }
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: Number(m[4]) };
    };
    const compositeRgba = (
      fg: { readonly r: number; readonly g: number; readonly b: number; readonly a: number },
      bg: { readonly r: number; readonly g: number; readonly b: number },
    ) => ({
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
    });
    const blendOverRgb = (
      fgHex: string,
      bg: { readonly r: number; readonly g: number; readonly b: number },
      a: number,
    ) => {
      const fg = hexToRgb(fgHex);
      return {
        r: fg.r * a + bg.r * (1 - a),
        g: fg.g * a + bg.g * (1 - a),
        b: fg.b * a + bg.b * (1 - a),
      };
    };

    const baseRgb = hexToRgb(p1.floorBase);
    const fullWashRgb = hexToRgb(p1.floorWash);
    const gutterRgb = blendHex(p1.crackInk, p1.floorBase, 0.46);
    const wash26Rgb = blendHex(p1.floorWash, p1.floorBase, 0.26);
    const wash30Rgb = blendHex(p1.floorWash, p1.floorBase, 0.3);
    const wash34Rgb = blendHex(p1.floorWash, p1.floorBase, 0.34);
    const wash38Rgb = blendHex(p1.floorWash, p1.floorBase, 0.38);
    const wash48Rgb = blendHex(p1.floorWash, p1.floorBase, 0.48);
    const wash52Rgb = blendHex(p1.floorWash, p1.floorBase, 0.52);
    const v2RecessedRgb = blendOverRgb(p1.crackInk, wash38Rgb, 0.28);
    const drainRgb = blendOverRgb(p1.abyssBg, gutterRgb, 0.78);
    const wallCapRgb = hexToRgb(p1.wallCap);
    const wallCapLum = rgbLuminance(wallCapRgb.r, wallCapRgb.g, wallCapRgb.b);

    const floorSurfaces = [
      ['1F corridor floorBase', baseRgb],
      ['1F corridor gutter (crackInk@0.46)', gutterRgb],
      ['1F corridor V1 wash@0.26', wash26Rgb],
      ['1F corridor V0 wash@0.30', wash30Rgb],
      ['1F corridor V1 wash@0.34', wash34Rgb],
      ['1F corridor V2 runner wash@0.38', wash38Rgb],
      ['1F corridor V1 wash@0.48', wash48Rgb],
      ['1F corridor V0 wash@0.52', wash52Rgb],
      ['1F corridor V2 recessed bed (crackInk@0.28)', v2RecessedRgb],
      ['1F corridor gutter drain notch (abyssBg@0.78)', drainRgb],
    ] as const;

    for (const [label, bgRgb] of floorSurfaces) {
      const lum = rgbLuminance(bgRgb.r, bgRgb.g, bgRgb.b);
      expect(lum, `${label} luminance L=${lum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
    }

    // Parse actual rendered moss ellipses (2-fleck AND 3-fleck), V1 bevel, key-stone lip & tick, drain cheeks & crack catchlight.
    expect(moss2Coord, '1F must locate a 2-fleck moss tile').not.toBeNull();
    expect(moss3Coord, '1F must locate a 3-fleck moss tile').not.toBeNull();
    expect(sampleV1Coord, '1F must locate a Variant 1 3-course flagstone tile').not.toBeNull();
    expect(sampleV2Coord, '1F must locate a Variant 2 key-stone tile').not.toBeNull();
    expect(sampleDrainCoord, '1F must locate a gutter drain tile').not.toBeNull();
    expect(sampleCrackCoord, '1F must locate a hairline crack tile').not.toBeNull();

    const mossSubstrates = [
      ['gutter', gutterRgb],
      ['floorBase', baseRgb],
      ['wash52', wash52Rgb],
      ['fullFloorWash', fullWashRgb],
    ] as const;

    for (const [tag, coord, expectedLen] of [
      ['2-fleck moss', moss2Coord, 2],
      ['3-fleck moss', moss3Coord, 3],
    ] as const) {
      if (coord !== null) {
        const mRec = createRecordingCtx();
        drawThemedFloorSurface(mRec.ctx, FLOOR_THEMES[1], coord[0], coord[1], 0, 0, 48, 'horizontal');
        const layers = extractFilledEllipses(mRec.ops).map((e) => parseRgba(e.style));
        expect(layers.length, `${tag} rendered ellipse count`).toBe(expectedLen);
        for (const [subName, subRgb] of mossSubstrates) {
          const subLum = rgbLuminance(subRgb.r, subRgb.g, subRgb.b);
          let cur = subRgb;
          for (let li = 0; li < layers.length; li += 1) {
            const layer = layers[li];
            if (layer !== undefined) {
              cur = compositeRgba(layer, cur);
              const lum = rgbLuminance(cur.r, cur.g, cur.b);
              const dL = Math.abs(lum - subLum);
              expect(dL, `${tag} step ${li + 1} over ${subName} deltaL=${dL.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
              expect(lum, `${tag} step ${li + 1} over ${subName} L=${lum.toFixed(5)} < wallCap`).toBeLessThan(wallCapLum);
            }
          }
        }
      }
    }

    if (sampleV1Coord !== null) {
      const v1Rec = createExactGeometryRecorder();
      drawThemedFloorSurface(v1Rec.ctx, FLOOR_THEMES[1], sampleV1Coord[0], sampleV1Coord[1], 0, 0, 48, 'horizontal');
      const strongTrimRgb = hexToRgb(p1.wallTrimStrong);
      const railStrongStyleLocal = withAlpha(p1.wallTrimStrong, 0.32);
      const v1BevelSegs = v1Rec.segs.filter((s) => {
        if (
          Math.abs(s.x0 - s.x1) >= 1e-6 ||
          Math.min(s.y0, s.y1) <= 48 * 0.16 ||
          Math.max(s.y0, s.y1) >= 48 * 0.84 ||
          s.style === railStrongStyleLocal ||
          !s.style.startsWith('rgba(')
        ) {
          return false;
        }
        const c = parseRgba(s.style);
        return c.r === strongTrimRgb.r && c.g === strongTrimRgb.g && c.b === strongTrimRgb.b;
      });
      expect(v1BevelSegs.length, '1F V1 must emit 3 transverse flagstone bevels').toBe(3);
      const v1BevelSeg = v1BevelSegs[0];
      expect(v1BevelSeg).toBeDefined();
      if (v1BevelSeg !== undefined) {
        const bevelRgba = parseRgba(v1BevelSeg.style);
        for (const [subName, subRgb] of [
          ['floorBase', baseRgb],
          ['wash26', wash26Rgb],
          ['wash34', wash34Rgb],
          ['wash48', wash48Rgb],
          ['fullFloorWash', fullWashRgb],
        ] as const) {
          const subLum = rgbLuminance(subRgb.r, subRgb.g, subRgb.b);
          const comp = compositeRgba(bevelRgba, subRgb);
          const lum = rgbLuminance(comp.r, comp.g, comp.b);
          const dL = Math.abs(lum - subLum);
          expect(
            dL,
            `V1 transverse bevel (${v1BevelSeg.style}) over ${subName} deltaL=${dL.toFixed(5)} <= 0.022`,
          ).toBeLessThanOrEqual(0.022);
          expect(
            lum,
            `V1 transverse bevel (${v1BevelSeg.style}) over ${subName} L=${lum.toFixed(5)} < wallCap`,
          ).toBeLessThan(wallCapLum);
        }
      }
    }

    if (sampleV2Coord !== null) {
      const v2Rec = createRecordingCtx();
      drawThemedFloorSurface(v2Rec.ctx, FLOOR_THEMES[1], sampleV2Coord[0], sampleV2Coord[1], 0, 0, 48, 'horizontal');
      const v2Segs = extractPaintedSegments(v2Rec.ops);
      const lipSeg = v2Segs.find((s) => s.style === v2LipStyle);
      const tickSeg = v2Segs.find((s) => s.style === v2TickStyle);
      expect(lipSeg).toBeDefined();
      expect(tickSeg).toBeDefined();
      if (lipSeg !== undefined && tickSeg !== undefined) {
        const lipRgba = parseRgba(lipSeg.style);
        const tickRgba = parseRgba(tickSeg.style);
        for (const [subName, subRgb] of [
          ['V2 runner', wash38Rgb],
          ['V2 recessed bed', v2RecessedRgb],
          ['wash52', wash52Rgb],
        ] as const) {
          const subLum = rgbLuminance(subRgb.r, subRgb.g, subRgb.b);
          const lipComp = compositeRgba(lipRgba, subRgb);
          const lipLum = rgbLuminance(lipComp.r, lipComp.g, lipComp.b);
          expect(Math.abs(lipLum - subLum), `V2 lip over ${subName} deltaL <= 0.022`).toBeLessThanOrEqual(0.022);
          expect(lipLum, `V2 lip over ${subName} L < wallCap`).toBeLessThan(wallCapLum);

          const tickComp = compositeRgba(tickRgba, subRgb);
          const tickLum = rgbLuminance(tickComp.r, tickComp.g, tickComp.b);
          expect(Math.abs(tickLum - subLum), `V2 tick over ${subName} deltaL <= 0.022`).toBeLessThanOrEqual(0.022);
          expect(tickLum, `V2 tick over ${subName} L < wallCap`).toBeLessThan(wallCapLum);
        }
      }
    }

    if (sampleDrainCoord !== null) {
      const dRec = createRecordingCtx();
      drawThemedFloorSurface(dRec.ctx, FLOOR_THEMES[1], sampleDrainCoord[0], sampleDrainCoord[1], 0, 0, 48, 'horizontal');
      const cheekSeg = extractPaintedSegments(dRec.ops).find((s) => s.style === drainCheekStyle);
      expect(cheekSeg).toBeDefined();
      if (cheekSeg !== undefined) {
        const cheekRgba = parseRgba(cheekSeg.style);
        for (const [subName, subRgb] of [
          ['gutter', gutterRgb],
          ['floorBase', baseRgb],
          ['wash52', wash52Rgb],
        ] as const) {
          const subLum = rgbLuminance(subRgb.r, subRgb.g, subRgb.b);
          const comp = compositeRgba(cheekRgba, subRgb);
          const lum = rgbLuminance(comp.r, comp.g, comp.b);
          expect(Math.abs(lum - subLum), `drain cheek over ${subName} deltaL <= 0.022`).toBeLessThanOrEqual(0.022);
          expect(lum, `drain cheek over ${subName} L < wallCap`).toBeLessThan(wallCapLum);
        }
      }
    }

    if (sampleCrackCoord !== null) {
      const cRec = createRecordingCtx();
      drawThemedFloorSurface(cRec.ctx, FLOOR_THEMES[1], sampleCrackCoord[0], sampleCrackCoord[1], 0, 0, 48, 'horizontal');
      const lipSeg = extractPaintedSegments(cRec.ops).find((s) => s.style === crackLipStyle);
      expect(lipSeg).toBeDefined();
      if (lipSeg !== undefined) {
        const lipRgba = parseRgba(lipSeg.style);
        for (const [subName, subRgb] of [
          ['floorBase', baseRgb],
          ['wash52', wash52Rgb],
          ['V2 runner', wash38Rgb],
        ] as const) {
          const subLum = rgbLuminance(subRgb.r, subRgb.g, subRgb.b);
          const comp = compositeRgba(lipRgba, subRgb);
          const lum = rgbLuminance(comp.r, comp.g, comp.b);
          expect(Math.abs(lum - subLum), `crack catchlight over ${subName} deltaL <= 0.022`).toBeLessThanOrEqual(0.022);
          expect(lum, `crack catchlight over ${subName} L < wallCap`).toBeLessThan(wallCapLum);
        }
      }
    }

    // Normal & Machado P/D/T CVD >= 4.5:1 against ALL foreground tokens & ALL 11 room markers.
    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;
    const allElevenRoomMarkers: Readonly<Record<Exclude<RoomMarker, 'none'>, string>> = {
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
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ...Object.entries(allElevenRoomMarkers).map(([k, v]) => [`marker:${k}`, v] as const),
    ];

    for (const [surfLabel, bgRgb] of floorSurfaces) {
      const bgLum = rgbLuminance(bgRgb.r, bgRgb.g, bgRgb.b);
      for (const [fgLabel, fgHex] of allTokens) {
        const fgRgb = hexToRgb(fgHex);
        const normalCr = lumContrastRatio(rgbLuminance(fgRgb.r, fgRgb.g, fgRgb.b), bgLum);
        expect(normalCr, `${surfLabel} vs ${fgLabel} [Normal]=${normalCr.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of cvdModes) {
          const cvdCr = lumContrastRatio(
            simulatedLuminanceRgb(fgRgb.r, fgRgb.g, fgRgb.b, matrix),
            simulatedLuminanceRgb(bgRgb.r, bgRgb.g, bgRgb.b, matrix),
          );
          expect(cvdCr, `${surfLabel} vs ${fgLabel} [${modeName}]=${cvdCr.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // 3. Zero WITH_ALPHA_CACHE churn across two distant 100-tile 1F corridor windows.
    const win1Rgba = new Set<string>();
    const win2Rgba = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      for (const axis of ['horizontal', 'vertical'] as const) {
        const r1 = createRecordingCtx();
        drawThemedFloorSurface(r1.ctx, FLOOR_THEMES[1], i, 3, 0, 0, 48, axis);
        for (const token of extractUniqueRgbaTokens(r1.styles)) win1Rgba.add(token);

        const r2 = createRecordingCtx();
        drawThemedFloorSurface(r2.ctx, FLOOR_THEMES[1], 240 + i, 180, 0, 0, 48, axis);
        for (const token of extractUniqueRgbaTokens(r2.styles)) win2Rgba.add(token);
      }
    }
    expect(win1Rgba.size, `1F corridor finite constant rgba set (got ${win1Rgba.size})`).toBeLessThanOrEqual(24);
    expect(Array.from(win2Rgba).sort()).toEqual(Array.from(win1Rgba).sort());

    // 4. Static zero-alloc hygiene check for drawCourtyardCorridor (100% locked to FLOOR_THEMES[1].palette).
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    const fnSig = 'function drawCourtyardCorridor(';
    const fnStart = themesSrc.indexOf(fnSig);
    expect(fnStart, `src/render/floorThemes.ts must define ${fnSig}`).toBeGreaterThan(-1);
    const fnEnd = themesSrc.indexOf('\n}\n', fnStart + 1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = themesSrc.slice(fnStart, fnEnd + 2);
    expect(fnBody, `${fnSig} must not use template literals`).not.toContain('`');
    expect(fnBody, `${fnSig} must not allocate closures`).not.toContain('=>');
    expect(fnBody, `${fnSig} must not allocate objects with new`).not.toContain('new ');
    expect(fnBody, `${fnSig} must not allocate arrays`).not.toContain('Array(');
    expect(fnBody, `${fnSig} must not call push`).not.toContain('.push(');
    expect(fnBody, `${fnSig} must not call map`).not.toContain('.map(');
    expect(fnBody, `${fnSig} must not call filter`).not.toContain('.filter(');
    expect(fnBody, `${fnSig} must not call setLineDash`).not.toContain('setLineDash');
    expect(fnBody, `${fnSig} must not call Math.random`).not.toContain('Math.random');
    expect(fnBody, `${fnSig} must not use ! non-null assertions`).not.toMatch(/[\w)\]]!\s*[.[,;)]/);
    expect(fnBody, `${fnSig} must not use any`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    expect(fnBody, `${fnSig} must not use @ts-ignore`).not.toContain('@ts-ignore');
    expect(fnBody, `${fnSig} must not use eslint-disable`).not.toContain('eslint-disable');
    expect(fnBody, `${fnSig} must not hardcode raw hex colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('strictly clears moss tufts from curb cross-joint catchlights, drain notches/cheeks & curb seams/rails across [10,16,24,40,48,64]', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const mortarStyle = withAlpha(p1.crackInk, 0.76);
    const railStrongStyle = withAlpha(p1.wallTrimStrong, 0.32);
    const railSubtleStyle = withAlpha(p1.wallTrimSubtle, 0.52);
    const drainFillStyle = withAlpha(p1.abyssBg, 0.78);
    const drainCheekStyle = withAlpha(p1.wallTrimSubtle, 0.38);
    const mossDarkStyle = withAlpha(p1.accentDark, 0.18);
    const mossMidStyle = withAlpha(p1.accentMid, 0.1);

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      const mossCoords: Array<readonly [number, number]> = [];
      let mossAndDrainCount = 0;

      for (let i = 0; i < 80; i += 1) {
        const gx = horiz ? 4 + i : 3;
        const gy = horiz ? 3 : 4 + i;
        const probe = createExactGeometryRecorder();
        drawThemedFloorSurface(probe.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, 48, axis);
        const hasMoss = probe.ellipses.some((e) => e.style === mossDarkStyle || e.style === mossMidStyle);
        const hasDrain = probe.rects.some((r) => r.style === drainFillStyle);
        if (hasMoss) {
          mossCoords.push([gx, gy]);
          if (hasDrain) mossAndDrainCount += 1;
        }
      }

      expect(mossCoords.length, `1F ${axis} must locate moss tiles`).toBeGreaterThanOrEqual(8);
      expect(mossAndDrainCount, `1F ${axis} must locate co-occurring moss + drain tiles`).toBeGreaterThanOrEqual(2);

      for (const [gx, gy] of mossCoords) {
        let prevSide: 0 | 1 | null = null;
        for (const sz of [10, 16, 24, 40, 48, 64] as const) {
          const rec = createExactGeometryRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, sz, axis);

          const moss = rec.ellipses.filter((e) => e.style === mossDarkStyle || e.style === mossMidStyle);
          expect(moss.length, `1F ${axis} (${gx},${gy}) @${sz}px moss ellipse count`).toBeGreaterThanOrEqual(2);

          const curbSeam0 = rec.segs.find(
            (s) =>
              s.style === mortarStyle &&
              (horiz
                ? s.x0 === 0 && s.x1 === sz && Math.abs(s.y0 - sz * 0.15) < 1e-6
                : s.y0 === 0 && s.y1 === sz && Math.abs(s.x0 - sz * 0.15) < 1e-6),
          );
          const curbSeam1 = rec.segs.find(
            (s) =>
              s.style === mortarStyle &&
              (horiz
                ? s.x0 === 0 && s.x1 === sz && Math.abs(s.y0 - sz * 0.85) < 1e-6
                : s.y0 === 0 && s.y1 === sz && Math.abs(s.x0 - sz * 0.85) < 1e-6),
          );
          const railStrong = rec.segs.find(
            (s) => s.style === railStrongStyle && (horiz ? s.x0 === 0 && s.x1 === sz : s.y0 === 0 && s.y1 === sz),
          );
          const railSubtle = rec.segs.find(
            (s) => s.style === railSubtleStyle && (horiz ? s.x0 === 0 && s.x1 === sz : s.y0 === 0 && s.y1 === sz),
          );
          expect(curbSeam0).toBeDefined();
          expect(curbSeam1).toBeDefined();
          expect(railStrong).toBeDefined();
          expect(railSubtle).toBeDefined();

          const curbJoints = rec.segs.filter((s) => {
            if (s.style !== mortarStyle) return false;
            const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6;
            if (!isTrans) return false;
            const cMin = horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1);
            const cMax = horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1);
            return cMax <= sz * 0.15 + 1e-6 || cMin >= sz * 0.85 - 1e-6;
          });
          const curbCatchlights = rec.segs.filter(
            (s) => s.style === railSubtleStyle && (horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6),
          );
          expect(curbJoints.length).toBe(2);
          expect(curbCatchlights.length).toBe(2);

          const drainRects = rec.rects.filter((r) => r.style === drainFillStyle);
          const drainCheeks = rec.segs.filter((s) => s.style === drainCheekStyle);

          for (const e of moss) {
            const a0 = horiz ? e.cx - e.rx : e.cy - e.ry;
            const a1 = horiz ? e.cx + e.rx : e.cy + e.ry;
            const c0 = horiz ? e.cy - e.ry : e.cx - e.rx;
            const c1 = horiz ? e.cy + e.ry : e.cx + e.rx;
            const side: 0 | 1 = (c0 + c1) * 0.5 < sz * 0.5 ? 0 : 1;
            if (prevSide === null) {
              prevSide = side;
            } else {
              expect(side, `1F ${axis} (${gx},${gy}) @${sz}px moss side cross-size invariant`).toBe(prevSide);
            }

            // Tile borders clearance.
            expect(a0, `1F ${axis} (${gx},${gy}) @${sz}px moss axial start clears border`).toBeGreaterThanOrEqual(
              sz * 0.06 - 1e-6,
            );
            expect(a1, `1F ${axis} (${gx},${gy}) @${sz}px moss axial end clears border`).toBeLessThanOrEqual(
              sz * 0.94 + 1e-6,
            );
            expect(c0, `1F ${axis} (${gx},${gy}) @${sz}px moss cross start clears border`).toBeGreaterThan(0.1);
            expect(c1, `1F ${axis} (${gx},${gy}) @${sz}px moss cross end clears border`).toBeLessThan(sz - 0.1);

            // Curb seam & rail clearance.
            if (curbSeam0 !== undefined && curbSeam1 !== undefined && railStrong !== undefined && railSubtle !== undefined) {
              const seam0Outer = (horiz ? curbSeam0.y0 : curbSeam0.x0) - curbSeam0.lineWidth * 0.5;
              const seam1Outer = (horiz ? curbSeam1.y0 : curbSeam1.x0) + curbSeam1.lineWidth * 0.5;
              const strongOuter = (horiz ? railStrong.y0 : railStrong.x0) - railStrong.lineWidth * 0.5;
              const subtleOuter = (horiz ? railSubtle.y0 : railSubtle.x0) + railSubtle.lineWidth * 0.5;
              if (side === 0) {
                expect(
                  seam0Outer - c1,
                  `1F ${axis} (${gx},${gy}) @${sz}px side-0 moss clears curb seam0 (got ${(seam0Outer - c1).toFixed(3)})`,
                ).toBeGreaterThan(0.1);
                expect(strongOuter - c1, `1F ${axis} (${gx},${gy}) @${sz}px side-0 moss clears strong rail`).toBeGreaterThan(
                  0.1,
                );
              } else {
                expect(
                  c0 - seam1Outer,
                  `1F ${axis} (${gx},${gy}) @${sz}px side-1 moss clears curb seam1 (got ${(c0 - seam1Outer).toFixed(3)})`,
                ).toBeGreaterThan(0.1);
                expect(c0 - subtleOuter, `1F ${axis} (${gx},${gy}) @${sz}px side-1 moss clears subtle rail`).toBeGreaterThan(
                  0.1,
                );
              }
            }

            // Same-side curb cross-joint mortar & catchlight clearance.
            const sideJointSeg = curbJoints.find((s) => {
              const cMid = horiz ? (s.y0 + s.y1) * 0.5 : (s.x0 + s.x1) * 0.5;
              return side === 0 ? cMid < sz * 0.5 : cMid > sz * 0.5;
            });
            const sideCatchSeg = curbCatchlights.find((s) => {
              const cMid = horiz ? (s.y0 + s.y1) * 0.5 : (s.x0 + s.x1) * 0.5;
              return side === 0 ? cMid < sz * 0.5 : cMid > sz * 0.5;
            });
            expect(sideJointSeg).toBeDefined();
            expect(sideCatchSeg).toBeDefined();
            if (sideJointSeg !== undefined && sideCatchSeg !== undefined) {
              const jPos = horiz ? sideJointSeg.x0 : sideJointSeg.y0;
              const cPos = horiz ? sideCatchSeg.x0 : sideCatchSeg.y0;
              const jLo = Math.min(jPos - sideJointSeg.lineWidth * 0.5, cPos - sideCatchSeg.lineWidth * 0.5);
              const jHi = Math.max(jPos + sideJointSeg.lineWidth * 0.5, cPos + sideCatchSeg.lineWidth * 0.5);
              const clearLeft = jLo - a1;
              const clearRight = a0 - jHi;
              expect(
                Math.max(clearLeft, clearRight),
                `1F ${axis} (${gx},${gy}) @${sz}px moss [${a0.toFixed(2)}..${a1.toFixed(2)}] clears joint+catchlight [${jLo.toFixed(2)}..${jHi.toFixed(2)}]`,
              ).toBeGreaterThan(0.1);
            }

            // Drain notch & cheeks clearance (opposite gutter whenever drain triggers).
            for (const dr of drainRects) {
              const dc0 = horiz ? dr.y : dr.x;
              const dc1 = horiz ? dr.y + dr.h : dr.x + dr.w;
              const drainSide: 0 | 1 = (dc0 + dc1) * 0.5 < sz * 0.5 ? 0 : 1;
              expect(side, `1F ${axis} (${gx},${gy}) @${sz}px moss sits on opposite gutter from drain`).not.toBe(drainSide);
            }
            for (const ch of drainCheeks) {
              const cc0 = horiz ? Math.min(ch.y0, ch.y1) : Math.min(ch.x0, ch.x1);
              const cc1 = horiz ? Math.max(ch.y0, ch.y1) : Math.max(ch.x0, ch.x1);
              const cheekSide: 0 | 1 = (cc0 + cc1) * 0.5 < sz * 0.5 ? 0 : 1;
              expect(side, `1F ${axis} (${gx},${gy}) @${sz}px moss sits on opposite gutter from drain cheeks`).not.toBe(
                cheekSide,
              );
            }
          }
        }
      }
    }
  });

  it('strictly clears Variant 0 & Variant 1 transverse rib/course bevel endpoints from strong & subtle curb rails across [8,10,12,15,16,24,40,48,64]', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const railStrongStyle = withAlpha(p1.wallTrimStrong, 0.32);
    const railSubtleStyle = withAlpha(p1.wallTrimSubtle, 0.52);
    const v0WashAStyle = withAlpha(p1.floorWash, 0.3);
    const v0WashBStyle = withAlpha(p1.floorWash, 0.52);
    const v1WashMidStyle = withAlpha(p1.floorWash, 0.48);
    const strongRgb = hexToRgb(p1.wallTrimStrong);
    const parseRgbaLocal = (style: string): { readonly r: number; readonly g: number; readonly b: number } | null => {
      const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(style);
      return m === null ? null : { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
    };

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      const v0Coords: Array<readonly [number, number]> = [];
      const v1Coords: Array<readonly [number, number]> = [];

      for (let i = 0; i < 40; i += 1) {
        const gx = horiz ? 4 + i : 3;
        const gy = horiz ? 3 : 4 + i;
        const probe = createExactGeometryRecorder();
        drawThemedFloorSurface(probe.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, 48, axis);
        if (probe.styles.includes(v0WashAStyle) || probe.styles.includes(v0WashBStyle)) {
          if (v0Coords.length < 4) v0Coords.push([gx, gy]);
        } else if (probe.styles.includes(v1WashMidStyle)) {
          if (v1Coords.length < 4) v1Coords.push([gx, gy]);
        }
      }
      expect(v0Coords.length).toBeGreaterThanOrEqual(3);
      expect(v1Coords.length).toBeGreaterThanOrEqual(3);

      for (const sz of [8, 10, 12, 15, 16, 24, 40, 48, 64] as const) {
        const targets = sz >= 16 ? [...v0Coords, ...v1Coords] : v0Coords;
        for (const [gx, gy] of targets) {
          const rec = createExactGeometryRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, sz, axis);

          const railStrong = rec.segs.find(
            (s) => s.style === railStrongStyle && (horiz ? s.x0 === 0 && s.x1 === sz : s.y0 === 0 && s.y1 === sz),
          );
          const railSubtle = rec.segs.find(
            (s) => s.style === railSubtleStyle && (horiz ? s.x0 === 0 && s.x1 === sz : s.y0 === 0 && s.y1 === sz),
          );
          expect(railStrong).toBeDefined();
          expect(railSubtle).toBeDefined();
          if (railStrong === undefined || railSubtle === undefined) continue;

          const strongInner = (horiz ? railStrong.y0 : railStrong.x0) + railStrong.lineWidth * 0.5;
          const subtleInner = (horiz ? railSubtle.y0 : railSubtle.x0) - railSubtle.lineWidth * 0.5;

          const transBevels = rec.segs.filter((s) => {
            const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6;
            if (!isTrans) return false;
            const rgb = parseRgbaLocal(s.style);
            return rgb !== null && rgb.r === strongRgb.r && rgb.g === strongRgb.g && rgb.b === strongRgb.b;
          });
          const isV1Active = sz >= 16 && rec.styles.includes(v1WashMidStyle);
          expect(transBevels.length, `1F ${axis} (${gx},${gy}) @${sz}px transverse bevel count`).toBe(isV1Active ? 3 : 2);

          for (const bev of transBevels) {
            const cMin = horiz ? Math.min(bev.y0, bev.y1) : Math.min(bev.x0, bev.x1);
            const cMax = horiz ? Math.max(bev.y0, bev.y1) : Math.max(bev.x0, bev.x1);
            const strongGap = cMin - strongInner;
            const subtleGap = subtleInner - cMax;
            expect(
              strongGap,
              `1F ${axis} (${gx},${gy}) @${sz}px bevel clears strong curb rail (got ${strongGap.toFixed(3)})`,
            ).toBeGreaterThan(0.2);
            expect(
              subtleGap,
              `1F ${axis} (${gx},${gy}) @${sz}px bevel clears subtle curb rail (got ${subtleGap.toFixed(3)})`,
            ).toBeGreaterThan(0.2);
          }
        }
      }
    }
  });

  it('strictly clears drain notches/cheeks & V0/V1/V2 hairline cracks from curb seams/rails, cross-joints, transverse joints/bevels & V2 perimeter/lip across [16,24,40,48,64]', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const mortarStyle = withAlpha(p1.crackInk, 0.76);
    const railStrongStyle = withAlpha(p1.wallTrimStrong, 0.32);
    const railSubtleStyle = withAlpha(p1.wallTrimSubtle, 0.52);
    const v0WashAStyle = withAlpha(p1.floorWash, 0.3);
    const v0WashBStyle = withAlpha(p1.floorWash, 0.52);
    const v1WashMidStyle = withAlpha(p1.floorWash, 0.48);
    const v2RunnerStyle = withAlpha(p1.floorWash, 0.38);
    const v2PerimStyle = withAlpha(p1.crackInk, 0.72);
    const v2LipStyle = withAlpha(p1.wallTrimSubtle, 0.42);
    const drainFillStyle = withAlpha(p1.abyssBg, 0.78);
    const drainCheekStyle = withAlpha(p1.wallTrimSubtle, 0.38);
    const crackInkStyle = withAlpha(p1.crackInk, 0.64);
    const crackLipStyle = withAlpha(p1.wallTrimSubtle, 0.2);
    const strongRgb = hexToRgb(p1.wallTrimStrong);
    const parseRgbaLocal = (style: string): { readonly r: number; readonly g: number; readonly b: number } | null => {
      const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(style);
      return m === null ? null : { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
    };

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      const drainCoords: Array<readonly [number, number]> = [];
      const v0CrackCoords: Array<readonly [number, number]> = [];
      const v1CrackCoords: Array<readonly [number, number]> = [];
      const v2CrackCoords: Array<readonly [number, number]> = [];

      for (let i = 0; i < 100; i += 1) {
        const gx = horiz ? 4 + i : 3;
        const gy = horiz ? 3 : 4 + i;
        const probe = createExactGeometryRecorder();
        drawThemedFloorSurface(probe.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, 48, axis);
        const hasDrain = probe.rects.some((r) => r.style === drainFillStyle);
        const hasCrack = probe.styles.includes(crackInkStyle);
        if (hasDrain && drainCoords.length < 8) drainCoords.push([gx, gy]);
        if (hasCrack) {
          if (probe.styles.includes(v0WashAStyle) || probe.styles.includes(v0WashBStyle)) {
            if (v0CrackCoords.length < 4) v0CrackCoords.push([gx, gy]);
          } else if (probe.styles.includes(v1WashMidStyle)) {
            if (v1CrackCoords.length < 4) v1CrackCoords.push([gx, gy]);
          } else if (probe.styles.includes(v2RunnerStyle)) {
            if (v2CrackCoords.length < 4) v2CrackCoords.push([gx, gy]);
          }
        }
      }

      expect(drainCoords.length, `1F ${axis} drain samples`).toBeGreaterThanOrEqual(4);
      expect(v0CrackCoords.length, `1F ${axis} V0 crack samples`).toBeGreaterThanOrEqual(2);
      expect(v1CrackCoords.length, `1F ${axis} V1 crack samples`).toBeGreaterThanOrEqual(2);
      expect(v2CrackCoords.length, `1F ${axis} V2 crack samples`).toBeGreaterThanOrEqual(2);

      // 1. Drain notch & cheeks exact clearance sweep across [16, 24, 40, 48, 64].
      for (const [gx, gy] of drainCoords) {
        for (const sz of [16, 24, 40, 48, 64] as const) {
          const rec = createExactGeometryRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, sz, axis);

          const dr = rec.rects.find((r) => r.style === drainFillStyle);
          const cheeks = rec.segs.filter((s) => s.style === drainCheekStyle);
          expect(dr, `1F ${axis} (${gx},${gy}) @${sz}px drain rect`).toBeDefined();
          expect(cheeks.length, `1F ${axis} (${gx},${gy}) @${sz}px 2 drain cheeks`).toBe(2);
          if (dr === undefined) continue;

          const curbSeam0 = rec.segs.find(
            (s) =>
              s.style === mortarStyle &&
              (horiz
                ? s.x0 === 0 && s.x1 === sz && Math.abs(s.y0 - sz * 0.15) < 1e-6
                : s.y0 === 0 && s.y1 === sz && Math.abs(s.x0 - sz * 0.15) < 1e-6),
          );
          const curbSeam1 = rec.segs.find(
            (s) =>
              s.style === mortarStyle &&
              (horiz
                ? s.x0 === 0 && s.x1 === sz && Math.abs(s.y0 - sz * 0.85) < 1e-6
                : s.y0 === 0 && s.y1 === sz && Math.abs(s.x0 - sz * 0.85) < 1e-6),
          );
          expect(curbSeam0).toBeDefined();
          expect(curbSeam1).toBeDefined();
          if (curbSeam0 === undefined || curbSeam1 === undefined) continue;

          const seam0Outer = (horiz ? curbSeam0.y0 : curbSeam0.x0) - curbSeam0.lineWidth * 0.5;
          const seam1Outer = (horiz ? curbSeam1.y0 : curbSeam1.x0) + curbSeam1.lineWidth * 0.5;

          const dc0 = horiz ? dr.y : dr.x;
          const dc1 = horiz ? dr.y + dr.h : dr.x + dr.w;
          const dSide: 0 | 1 = (dc0 + dc1) * 0.5 < sz * 0.5 ? 0 : 1;

          if (dSide === 0) {
            expect(dc0, `1F ${axis} (${gx},${gy}) @${sz}px drain border gap > 0.1`).toBeGreaterThan(0.1);
            expect(
              seam0Outer - dc1,
              `1F ${axis} (${gx},${gy}) @${sz}px drain curb seam0 gap > 0.1 (got ${(seam0Outer - dc1).toFixed(3)})`,
            ).toBeGreaterThan(0.1);
          } else {
            expect(sz - dc1, `1F ${axis} (${gx},${gy}) @${sz}px drain border gap > 0.1`).toBeGreaterThan(0.1);
            expect(
              dc0 - seam1Outer,
              `1F ${axis} (${gx},${gy}) @${sz}px drain curb seam1 gap > 0.1 (got ${(dc0 - seam1Outer).toFixed(3)})`,
            ).toBeGreaterThan(0.1);
          }

          const sideJointSeg = rec.segs.find((s) => {
            if (s.style !== mortarStyle) return false;
            const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6;
            if (!isTrans) return false;
            const cMid = horiz ? (s.y0 + s.y1) * 0.5 : (s.x0 + s.x1) * 0.5;
            return dSide === 0 ? cMid < sz * 0.15 : cMid > sz * 0.85;
          });
          const sideCatchSeg = rec.segs.find((s) => {
            if (s.style !== railSubtleStyle) return false;
            const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6;
            if (!isTrans) return false;
            const cMid = horiz ? (s.y0 + s.y1) * 0.5 : (s.x0 + s.x1) * 0.5;
            return dSide === 0 ? cMid < sz * 0.15 : cMid > sz * 0.85;
          });
          expect(sideJointSeg).toBeDefined();
          expect(sideCatchSeg).toBeDefined();
          if (sideJointSeg !== undefined && sideCatchSeg !== undefined) {
            const jPos = horiz ? sideJointSeg.x0 : sideJointSeg.y0;
            const cPos = horiz ? sideCatchSeg.x0 : sideCatchSeg.y0;
            const jLo = Math.min(jPos - sideJointSeg.lineWidth * 0.5, cPos - sideCatchSeg.lineWidth * 0.5);
            const jHi = Math.max(jPos + sideJointSeg.lineWidth * 0.5, cPos + sideCatchSeg.lineWidth * 0.5);

            for (const ch of cheeks) {
              const caPos = horiz ? ch.x0 : ch.y0;
              const caLo = caPos - ch.lineWidth * 0.5;
              const caHi = caPos + ch.lineWidth * 0.5;
              const cc0 = horiz ? Math.min(ch.y0, ch.y1) : Math.min(ch.x0, ch.x1);
              const cc1 = horiz ? Math.max(ch.y0, ch.y1) : Math.max(ch.x0, ch.x1);
              expect(
                Math.max(jLo - caHi, caLo - jHi),
                `1F ${axis} (${gx},${gy}) @${sz}px drain cheek clears cross-joint+catchlight`,
              ).toBeGreaterThan(0.1);
              if (dSide === 0) {
                expect(seam0Outer - cc1, `1F ${axis} (${gx},${gy}) @${sz}px drain cheek clears curb seam0`).toBeGreaterThan(
                  0.1,
                );
              } else {
                expect(cc0 - seam1Outer, `1F ${axis} (${gx},${gy}) @${sz}px drain cheek clears curb seam1`).toBeGreaterThan(
                  0.1,
                );
              }
            }
          }
        }
      }

      // 2. V0 / V1 / V2 hairline crack exact clearance sweep across [16, 24, 40, 48, 64].
      const allCrackTargets: Array<readonly [0 | 1 | 2, number, number]> = [
        ...v0CrackCoords.map(([gx, gy]) => [0, gx, gy] as const),
        ...v1CrackCoords.map(([gx, gy]) => [1, gx, gy] as const),
        ...v2CrackCoords.map(([gx, gy]) => [2, gx, gy] as const),
      ];
      for (const [variant, gx, gy] of allCrackTargets) {
        for (const sz of [16, 24, 40, 48, 64] as const) {
          const rec = createExactGeometryRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, sz, axis);

          const crackSegs = rec.segs.filter((s) => s.style === crackInkStyle || s.style === crackLipStyle);
          expect(crackSegs.length, `1F ${axis} V${variant} (${gx},${gy}) @${sz}px crack segments`).toBe(6);

          const railStrong = rec.segs.find(
            (s) => s.style === railStrongStyle && (horiz ? s.x0 === 0 && s.x1 === sz : s.y0 === 0 && s.y1 === sz),
          );
          const railSubtle = rec.segs.find(
            (s) => s.style === railSubtleStyle && (horiz ? s.x0 === 0 && s.x1 === sz : s.y0 === 0 && s.y1 === sz),
          );
          expect(railStrong).toBeDefined();
          expect(railSubtle).toBeDefined();
          if (railStrong === undefined || railSubtle === undefined) continue;

          const strongInner = (horiz ? railStrong.y0 : railStrong.x0) + railStrong.lineWidth * 0.5;
          const subtleInner = (horiz ? railSubtle.y0 : railSubtle.x0) - railSubtle.lineWidth * 0.5;
          const notchTop = sz * 0.16 + sz * 0.045;
          const notchBot = sz * 0.84 - sz * 0.045;

          // Causeway transverse mortar joints (leading mortar + ribSplit or course1/course2).
          const transMortars = rec.segs.filter((s) => {
            if (s.style !== mortarStyle) return false;
            const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6;
            if (!isTrans) return false;
            const cMin = horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1);
            const cMax = horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1);
            return cMin <= sz * 0.16 && cMax >= sz * 0.84;
          });
          // Causeway transverse bevels (V0 rib bevels or V1 3-course bevels).
          const transBevels = rec.segs.filter((s) => {
            const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6;
            if (!isTrans) return false;
            const rgb = parseRgbaLocal(s.style);
            return rgb !== null && rgb.r === strongRgb.r && rgb.g === strongRgb.g && rgb.b === strongRgb.b;
          });
          const v2PerimSegs = rec.segs.filter((s) => s.style === v2PerimStyle);
          const v2LipSegs = rec.segs.filter((s) => s.style === v2LipStyle);

          let crackMinA = Number.POSITIVE_INFINITY;
          let crackMaxA = Number.NEGATIVE_INFINITY;
          let crackMinC = Number.POSITIVE_INFINITY;
          let crackMaxC = Number.NEGATIVE_INFINITY;
          for (const cs of crackSegs) {
            const hw = cs.lineWidth * 0.5;
            const isAxialSeg = horiz ? Math.abs(cs.y0 - cs.y1) < 1e-6 : Math.abs(cs.x0 - cs.x1) < 1e-6;
            const segA0 = (horiz ? Math.min(cs.x0, cs.x1) : Math.min(cs.y0, cs.y1)) - (isAxialSeg ? 0 : hw);
            const segA1 = (horiz ? Math.max(cs.x0, cs.x1) : Math.max(cs.y0, cs.y1)) + (isAxialSeg ? 0 : hw);
            const segC0 = (horiz ? Math.min(cs.y0, cs.y1) : Math.min(cs.x0, cs.x1)) - (isAxialSeg ? hw : 0);
            const segC1 = (horiz ? Math.max(cs.y0, cs.y1) : Math.max(cs.x0, cs.x1)) + (isAxialSeg ? hw : 0);
            if (segA0 < crackMinA) crackMinA = segA0;
            if (segA1 > crackMaxA) crackMaxA = segA1;
            if (segC0 < crackMinC) crackMinC = segC0;
            if (segC1 > crackMaxC) crackMaxC = segC1;
          }

          // Cross-axis clearance from both curb rails & corner notches.
          expect(
            crackMinC - Math.max(strongInner, notchTop),
            `1F ${axis} V${variant} (${gx},${gy}) @${sz}px crack clears top/left rail & notch`,
          ).toBeGreaterThan(0.1);
          expect(
            Math.min(subtleInner, notchBot) - crackMaxC,
            `1F ${axis} V${variant} (${gx},${gy}) @${sz}px crack clears bottom/right rail & notch`,
          ).toBeGreaterThan(0.1);

          // Axial clearance from trailing tile border.
          expect(sz - crackMaxA, `1F ${axis} V${variant} (${gx},${gy}) @${sz}px crack clears trailing border`).toBeGreaterThan(
            0.1,
          );

          // Axial clearance from all causeway transverse mortar joints (leading mortar, ribSplit, course1, course2).
          for (const tm of transMortars) {
            const pos = horiz ? tm.x0 : tm.y0;
            const lo = pos - tm.lineWidth * 0.5;
            const hi = pos + tm.lineWidth * 0.5;
            expect(
              Math.max(lo - crackMaxA, crackMinA - hi),
              `1F ${axis} V${variant} (${gx},${gy}) @${sz}px crack [${crackMinA.toFixed(2)}..${crackMaxA.toFixed(2)}] clears transverse mortar [${lo.toFixed(2)}..${hi.toFixed(2)}]`,
            ).toBeGreaterThan(0.1);
          }

          // Axial clearance from all causeway transverse bevels (V0 rib bevels, V1 course bevels).
          for (const tb of transBevels) {
            const pos = horiz ? tb.x0 : tb.y0;
            const lo = pos - tb.lineWidth * 0.5;
            const hi = pos + tb.lineWidth * 0.5;
            expect(
              Math.max(lo - crackMaxA, crackMinA - hi),
              `1F ${axis} V${variant} (${gx},${gy}) @${sz}px crack [${crackMinA.toFixed(2)}..${crackMaxA.toFixed(2)}] clears transverse bevel [${lo.toFixed(2)}..${hi.toFixed(2)}]`,
            ).toBeGreaterThan(0.1);
          }

          // Variant 2: axial clearance from key-stone perimeter & lip.
          if (variant === 2) {
            expect(v2PerimSegs.length).toBe(4);
            expect(v2LipSegs.length).toBe(2);
            const perimLW = v2PerimSegs[0]?.lineWidth ?? 0;
            const perimMinA =
              Math.min(...v2PerimSegs.map((s) => (horiz ? Math.min(s.x0, s.x1) : Math.min(s.y0, s.y1)))) - perimLW * 0.5;
            expect(
              perimMinA - crackMaxA,
              `1F ${axis} V2 (${gx},${gy}) @${sz}px crack clears key-stone perimeter (got ${(perimMinA - crackMaxA).toFixed(3)})`,
            ).toBeGreaterThan(0.1);
            const lipLW = v2LipSegs[0]?.lineWidth ?? 0;
            const lipMinA =
              Math.min(...v2LipSegs.map((s) => (horiz ? Math.min(s.x0, s.x1) : Math.min(s.y0, s.y1)))) - lipLW * 0.5;
            expect(
              lipMinA - crackMaxA,
              `1F ${axis} V2 (${gx},${gy}) @${sz}px crack clears key-stone lip`,
            ).toBeGreaterThan(0.1);
          }
        }
      }
    }
  });
});

// =============================================================================
// 18. Round 5.6 / Audit 6abb5136 Defect #2 [P1]: 2F 残碑回廊 (Stele Cloister)
//     Corridor 3-Variant Gallery, Staggered Side Seams, Doorway-Band Clearance,
//     Exact Precision Bounds, Stacked Luminance, CVD & Zero-Alloc Hygiene
// =============================================================================

describe('Round 5.6 / Audit 6abb5136 Defect #2: 2F 残碑回廊 corridor 3-variant gallery, staggered side seams, doorway-band clearance & exact precision bounds', () => {
  interface PaintedSeg {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly style: string;
  }

  interface PaintedRect {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly style: string;
  }

  interface PaintedEllipse {
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly style: string;
  }

  function extractRects(ops: readonly RecordedOp[]): PaintedRect[] {
    const out: PaintedRect[] = [];
    for (const op of ops) {
      if (op.op !== 'fillRect') continue;
      const m = /^fillRect\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
      if (m !== null) {
        out.push({ x: Number(m[1]), y: Number(m[2]), w: Number(m[3]), h: Number(m[4]), style: op.style ?? '' });
      }
    }
    return out;
  }

  function extractPaintedSegments(ops: readonly RecordedOp[]): PaintedSeg[] {
    const segs: PaintedSeg[] = [];
    let cmds: Array<
      | { readonly t: 'M'; readonly x: number; readonly y: number }
      | { readonly t: 'L'; readonly x: number; readonly y: number }
      | { readonly t: 'Z' }
    > = [];
    for (const op of ops) {
      if (op.op === 'beginPath') {
        cmds = [];
      } else if (op.op === 'moveTo' || op.op === 'lineTo') {
        const m = /^(?:moveTo|lineTo)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          cmds.push({ t: op.op === 'moveTo' ? 'M' : 'L', x: Number(m[1]), y: Number(m[2]) });
        }
      } else if (op.op === 'closePath') {
        cmds.push({ t: 'Z' });
      } else if (op.op === 'stroke') {
        const lw = op.lineWidth ?? 1;
        const cap = op.lineCap ?? 'butt';
        const style = op.style ?? '';
        let mx = 0;
        let my = 0;
        let px = 0;
        let py = 0;
        let hasSub = false;
        for (const cmd of cmds) {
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
          } else {
            if (hasSub && (Math.abs(px - mx) > 1e-6 || Math.abs(py - my) > 1e-6)) {
              segs.push({ x0: px, y0: py, x1: mx, y1: my, lineWidth: lw, lineCap: cap, style });
            }
            px = mx;
            py = my;
          }
        }
      }
    }
    return segs;
  }

  function extractFilledEllipses(ops: readonly RecordedOp[]): PaintedEllipse[] {
    const out: PaintedEllipse[] = [];
    const scaleStack: Array<{ readonly sx: number; readonly sy: number }> = [];
    let sx = 1;
    let sy = 1;
    let pendingArcs: Array<{ readonly cx: number; readonly cy: number; readonly rx: number; readonly ry: number }> = [];
    for (const op of ops) {
      if (op.op === 'save') {
        scaleStack.push({ sx, sy });
      } else if (op.op === 'restore') {
        const prev = scaleStack.pop();
        if (prev !== undefined) {
          sx = prev.sx;
          sy = prev.sy;
        }
      } else if (op.op === 'scale') {
        const m = /^scale\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          sx *= Number(m[1]);
          sy *= Number(m[2]);
        }
      } else if (op.op === 'beginPath') {
        pendingArcs = [];
      } else if (op.op === 'arc') {
        const m = /^arc\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),/.exec(op.geometry);
        if (m !== null) {
          const r = Number(m[3]);
          pendingArcs.push({ cx: Number(m[1]), cy: Number(m[2]), rx: Math.abs(r * sx), ry: Math.abs(r * sy) });
        }
      } else if (op.op === 'fill') {
        const style = op.style ?? '';
        for (const a of pendingArcs) {
          out.push({ cx: a.cx, cy: a.cy, rx: a.rx, ry: a.ry, style });
        }
      }
    }
    return out;
  }

  function assertStrictTileBounds(ops: readonly RecordedOp[], ox: number, oy: number, sz: number, label: string): void {
    const eps = 0.08;
    const scaleStack: Array<{ readonly sx: number; readonly sy: number }> = [];
    let sx = 1;
    let sy = 1;
    for (const op of ops) {
      if (op.op === 'save') {
        scaleStack.push({ sx, sy });
      } else if (op.op === 'restore') {
        const prev = scaleStack.pop();
        if (prev !== undefined) {
          sx = prev.sx;
          sy = prev.sy;
        }
      } else if (op.op === 'scale') {
        const m = /^scale\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        if (m !== null) {
          sx *= Number(m[1]);
          sy *= Number(m[2]);
        }
      } else if (op.op === 'moveTo' || op.op === 'lineTo') {
        const m = /^(?:moveTo|lineTo)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(op.geometry);
        expect(m, `${label} unparseable ${op.op}`).not.toBeNull();
        if (m !== null) {
          const px = Number(m[1]);
          const py = Number(m[2]);
          expect(px, `${label} ${op.op} x >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
          expect(px, `${label} ${op.op} x <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
          expect(py, `${label} ${op.op} y >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
          expect(py, `${label} ${op.op} y <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
        }
      } else if (op.op === 'rect' || op.op === 'fillRect' || op.op === 'strokeRect') {
        const m = /^(?:rect|fillRect|strokeRect)\((-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)\)$/.exec(
          op.geometry,
        );
        expect(m, `${label} unparseable ${op.op}`).not.toBeNull();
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
        expect(m, `${label} unparseable arc`).not.toBeNull();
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
        expect(px, `${label} painted seg x >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
        expect(px, `${label} painted seg x <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
        expect(py, `${label} painted seg y >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
        expect(py, `${label} painted seg y <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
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

  function createExactGeometryRecorder(): {
    readonly ctx: CanvasRenderingContext2D;
    readonly rects: PaintedRect[];
    readonly segs: PaintedSeg[];
    readonly ellipses: PaintedEllipse[];
    readonly styles: string[];
  } {
    const rects: PaintedRect[] = [];
    const segs: PaintedSeg[] = [];
    const ellipses: PaintedEllipse[] = [];
    const styles: string[] = [];

    interface ExactFrame {
      fillStyle: string;
      strokeStyle: string;
      lineWidth: number;
      lineCap: CanvasLineCap;
      lineJoin: CanvasLineJoin;
      tx: number;
      ty: number;
      sx: number;
      sy: number;
    }
    const stack: ExactFrame[] = [];
    let fillStyle = '';
    let strokeStyle = '';
    let lineWidth = 1;
    let lineCap: CanvasLineCap = 'butt';
    let lineJoin: CanvasLineJoin = 'miter';
    let tx = 0;
    let ty = 0;
    let sx = 1;
    let sy = 1;

    let cmds: Array<
      | { readonly t: 'M'; readonly x: number; readonly y: number }
      | { readonly t: 'L'; readonly x: number; readonly y: number }
      | { readonly t: 'Z' }
    > = [];
    let pendingArcs: Array<{ readonly cx: number; readonly cy: number; readonly rx: number; readonly ry: number }> = [];

    const ctx = {
      get fillStyle() {
        return fillStyle;
      },
      set fillStyle(v: unknown) {
        fillStyle = typeof v === 'string' ? v : '';
      },
      get strokeStyle() {
        return strokeStyle;
      },
      set strokeStyle(v: unknown) {
        strokeStyle = typeof v === 'string' ? v : '';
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
      save(): void {
        stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, tx, ty, sx, sy });
      },
      restore(): void {
        const prev = stack.pop();
        if (prev !== undefined) {
          fillStyle = prev.fillStyle;
          strokeStyle = prev.strokeStyle;
          lineWidth = prev.lineWidth;
          lineCap = prev.lineCap;
          lineJoin = prev.lineJoin;
          tx = prev.tx;
          ty = prev.ty;
          sx = prev.sx;
          sy = prev.sy;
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
      beginPath(): void {
        cmds = [];
        pendingArcs = [];
      },
      closePath(): void {
        cmds.push({ t: 'Z' });
      },
      moveTo(px: number, py: number): void {
        cmds.push({ t: 'M', x: px * sx + tx, y: py * sy + ty });
      },
      lineTo(px: number, py: number): void {
        cmds.push({ t: 'L', x: px * sx + tx, y: py * sy + ty });
      },
      arc(cx: number, cy: number, r: number): void {
        pendingArcs.push({
          cx: cx * sx + tx,
          cy: cy * sy + ty,
          rx: Math.abs(r * sx),
          ry: Math.abs(r * sy),
        });
      },
      fillRect(rx: number, ry: number, rw: number, rh: number): void {
        styles.push(fillStyle);
        rects.push({ x: rx * sx + tx, y: ry * sy + ty, w: rw * sx, h: rh * sy, style: fillStyle });
      },
      fill(): void {
        styles.push(fillStyle);
        for (const a of pendingArcs) {
          ellipses.push({ cx: a.cx, cy: a.cy, rx: a.rx, ry: a.ry, style: fillStyle });
        }
      },
      stroke(): void {
        styles.push(strokeStyle);
        let mx = 0;
        let my = 0;
        let px = 0;
        let py = 0;
        let hasSub = false;
        for (const cmd of cmds) {
          if (cmd.t === 'M') {
            mx = cmd.x;
            my = cmd.y;
            px = cmd.x;
            py = cmd.y;
            hasSub = true;
          } else if (cmd.t === 'L') {
            if (hasSub) {
              segs.push({ x0: px, y0: py, x1: cmd.x, y1: cmd.y, lineWidth, lineCap, style: strokeStyle });
            }
            px = cmd.x;
            py = cmd.y;
          } else {
            if (hasSub && (Math.abs(px - mx) > 1e-9 || Math.abs(py - my) > 1e-9)) {
              segs.push({ x0: px, y0: py, x1: mx, y1: my, lineWidth, lineCap, style: strokeStyle });
            }
            px = mx;
            py = my;
          }
        }
      },
    } as unknown as CanvasRenderingContext2D;

    return { ctx, rects, segs, ellipses, styles };
  }

  it('[Audit 6abb5136 Defect #2 P1] breaks hardcoded 0.5 side seams (>=4 distinct side-0/side-1 ratios/12-tile H&V), yields >=5 distinct pure-geometry signatures/8-tile run across all 3 variants + H/V RNG independence + doorway-band clearance + zero room/plaque bleed', () => {
    const p2 = FLOOR_THEMES[2].palette;
    const size = 48;
    const mortarStyle = withAlpha(p2.crackInk, 0.78);
    const railStrongStyle = withAlpha(p2.wallTrimStrong, 0.4);
    const innerFilletStyle = withAlpha(p2.wallTrimSubtle, 0.58);
    const innerGrooveStyle = withAlpha(p2.abyssBg, 0.76);
    const sideCatchStyle = withAlpha(p2.wallTrimSubtle, 0.4);

    // Layer A Variant tokens
    const v0HalfWashStyle = withAlpha(p2.floorWash, 0.28);
    const v0FracLightStyle = withAlpha(p2.wallTrimStrong, 0.42);
    const v0FracVeinStyle = withAlpha(p2.accentBright, 0.24);
    const v0FracDarkStyle = withAlpha(p2.abyssBg, 0.8);
    const v0ShoulderStyle = withAlpha(p2.wallTrimSubtle, 0.38);

    const v1MidWashStyle = withAlpha(p2.floorWash, 0.78);
    const v1BevelStyle = withAlpha(p2.wallTrimStrong, 0.2);
    const v1RegLightStyle = withAlpha(p2.wallTrimSubtle, 0.38);
    const v1RegDarkStyle = withAlpha(p2.abyssBg, 0.72);

    const v2RunnerStyle = withAlpha(p2.floorWash, 0.62);
    const v2BedStyle = withAlpha(p2.crackInk, 0.42);
    const v2BevelStyle = withAlpha(p2.wallTrimSubtle, 0.38);
    const v2EpiLightStyle = withAlpha(p2.wallTrimStrong, 0.38);
    const v2InkStyle = withAlpha(p2.abyssBg, 0.78);

    // Layer C Weathering tokens
    const lichenDarkStyle = withAlpha(p2.accentDark, 0.2);
    const lichenMidStyle = withAlpha(p2.accentMid, 0.12);
    const crackInkStyle = withAlpha(p2.crackInk, 0.66);
    const crackLipStyle = withAlpha(p2.wallTrimSubtle, 0.24);

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      const sigs8 = new Set<string>();
      const pureSigs8 = new Set<string>();
      const jointARatios12 = new Set<string>();
      const jointBRatios12 = new Set<string>();
      const combinedJointRatios12 = new Set<string>();
      let v0Count16 = 0;
      let v1Count16 = 0;
      let v2Count16 = 0;
      let lichenCount16 = 0;
      let crackCount16 = 0;

      for (let i = 0; i < 16; i += 1) {
        const gx = horiz ? 4 + i : 3;
        const gy = horiz ? 3 : 4 + i;
        const rec = createRecordingCtx();
        const recRepeat = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, size, axis);
        drawThemedFloorSurface(recRepeat.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, size, axis);

        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('miter');
        expect(rec.ops, `2F ${axis} corridor (${gx},${gy}) must be 100% deterministic`).toEqual(recRepeat.ops);
        assertStrictTileBounds(rec.ops, 0, 0, size, `2F ${axis} corridor @48px (${gx},${gy})`);

        const rects = extractRects(rec.ops);
        const segs = extractPaintedSegments(rec.ops);
        const ellipses = extractFilledEllipses(rec.ops);

        if (i < 8) sigs8.add(rec.ops.map((o) => o.geometry).join('|'));
        const pureGeomSig = [
          ...segs.map((s) => `S:${s.x0.toFixed(1)},${s.y0.toFixed(1)}-${s.x1.toFixed(1)},${s.y1.toFixed(1)}`),
          ...ellipses.map((e) => `E:${e.cx.toFixed(1)},${e.cy.toFixed(1)},${e.rx.toFixed(1)},${e.ry.toFixed(1)}`),
          ...rects
            .filter((r) => r.style === v1MidWashStyle || r.style === v2RunnerStyle)
            .map((r) => `R:${r.x.toFixed(1)},${r.y.toFixed(1)},${r.w.toFixed(1)},${r.h.toFixed(1)}`),
        ]
          .sort()
          .join('|');
        if (i < 8) pureSigs8.add(pureGeomSig);

        // 1. Continuous seamless double-bordered runner track preserved unbroken 0..size on every tile.
        const hasFullSpanSeg = (style: string, crossTarget: number): boolean =>
          segs.some((s) =>
            horiz
              ? s.style === style &&
                s.x0 === 0 &&
                s.x1 === size &&
                Math.abs(s.y0 - crossTarget) <= 0.15 &&
                Math.abs(s.y1 - crossTarget) <= 0.15
              : s.style === style &&
                s.y0 === 0 &&
                s.y1 === size &&
                Math.abs(s.x0 - crossTarget) <= 0.15 &&
                Math.abs(s.x1 - crossTarget) <= 0.15,
          );
        expect(hasFullSpanSeg(mortarStyle, size * 0.17), `2F ${axis} continuous 0.17 runner border`).toBe(true);
        expect(hasFullSpanSeg(mortarStyle, size * 0.83), `2F ${axis} continuous 0.83 runner border`).toBe(true);
        expect(hasFullSpanSeg(railStrongStyle, size * 0.17 + 0.95), `2F ${axis} continuous outer rail 0`).toBe(true);
        expect(hasFullSpanSeg(railStrongStyle, size * 0.83 + 0.95), `2F ${axis} continuous outer rail 1`).toBe(true);
        expect(hasFullSpanSeg(innerFilletStyle, size * 0.24), `2F ${axis} continuous 0.24 inner fillet`).toBe(true);
        expect(hasFullSpanSeg(innerFilletStyle, size * 0.76), `2F ${axis} continuous 0.76 inner fillet`).toBe(true);
        expect(hasFullSpanSeg(innerGrooveStyle, size * 0.24 - 0.75), `2F ${axis} continuous inner groove 0`).toBe(true);
        expect(hasFullSpanSeg(innerGrooveStyle, size * 0.76 + 0.75), `2F ${axis} continuous inner groove 1`).toBe(true);

        // 2. Layer B: Staggered flanking cloister masonry cross-seams in [0.20..0.42] (side 0) & [0.58..0.80] (side 1).
        const sideJoints = segs.filter((s) => {
          if (s.style !== mortarStyle) return false;
          const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 0.05 : Math.abs(s.y0 - s.y1) < 0.05;
          if (!isTrans) return false;
          const cMin = horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1);
          const cMax = horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1);
          return cMax <= size * 0.17 + 0.15 || cMin >= size * 0.83 - 0.15;
        });
        expect(sideJoints.length, `2F ${axis} (${gx},${gy}) must emit 2 staggered side-border cross-seams`).toBe(2);
        let side0Joint = -1;
        let side1Joint = -1;
        for (const sj of sideJoints) {
          const cMax = horiz ? Math.max(sj.y0, sj.y1) : Math.max(sj.x0, sj.x1);
          const aPos = horiz ? sj.x0 : sj.y0;
          const ratioStr = (aPos / size).toFixed(3);
          if (cMax <= size * 0.17 + 0.15) {
            side0Joint = aPos;
            expect(aPos / size, `2F ${axis} (${gx},${gy}) jointA in [0.20..0.42]`).toBeGreaterThanOrEqual(0.198);
            expect(aPos / size, `2F ${axis} (${gx},${gy}) jointA in [0.20..0.42]`).toBeLessThanOrEqual(0.422);
            if (i < 12) {
              jointARatios12.add(ratioStr);
              combinedJointRatios12.add(ratioStr);
            }
          } else {
            side1Joint = aPos;
            expect(aPos / size, `2F ${axis} (${gx},${gy}) jointB in [0.58..0.80]`).toBeGreaterThanOrEqual(0.578);
            expect(aPos / size, `2F ${axis} (${gx},${gy}) jointB in [0.58..0.80]`).toBeLessThanOrEqual(0.802);
            if (i < 12) {
              jointBRatios12.add(ratioStr);
              combinedJointRatios12.add(ratioStr);
            }
          }
        }
        expect(side1Joint - side0Joint, `2F ${axis} (${gx},${gy}) staggered side seams`).toBeGreaterThanOrEqual(size * 0.155);

        const sideCatchSegs = segs.filter((s) => s.style === sideCatchStyle);
        expect(sideCatchSegs.length, `2F ${axis} (${gx},${gy}) must emit 2 side-border catchlights`).toBe(2);

        // 3. Layer A: Strictly 1 of 3 architectural stele-gallery variants per tile.
        const hasV0 =
          rec.styles.includes(v0HalfWashStyle) &&
          rec.styles.includes(v0FracLightStyle) &&
          rec.styles.includes(v0FracVeinStyle) &&
          rec.styles.includes(v0FracDarkStyle) &&
          rec.styles.includes(v0ShoulderStyle);
        const hasV1 =
          rec.styles.includes(v1MidWashStyle) &&
          rec.styles.includes(v1BevelStyle) &&
          rec.styles.includes(v1RegLightStyle) &&
          rec.styles.includes(v1RegDarkStyle);
        const hasV2 =
          rec.styles.includes(v2RunnerStyle) &&
          rec.styles.includes(v2BedStyle) &&
          rec.styles.includes(v2BevelStyle) &&
          rec.styles.includes(v2EpiLightStyle) &&
          rec.styles.includes(v2InkStyle);
        expect(Number(hasV0) + Number(hasV1) + Number(hasV2), `2F ${axis} (${gx},${gy}) exact 1 Layer A variant`).toBe(1);
        if (hasV0) v0Count16 += 1;
        else if (hasV1) v1Count16 += 1;
        else v2Count16 += 1;

        // 4. Doorway sill band clearance [0, 0.14*size] & [0.86*size, size] for all non-continuous ornaments!
        const nonContinuousStyles = new Set([
          sideCatchStyle,
          v0FracLightStyle,
          v0FracVeinStyle,
          v0FracDarkStyle,
          v0ShoulderStyle,
          v1BevelStyle,
          v1RegLightStyle,
          v1RegDarkStyle,
          v2BevelStyle,
          v2EpiLightStyle,
          v2InkStyle,
          crackInkStyle,
          crackLipStyle,
        ]);
        for (const s of segs) {
          if (!nonContinuousStyles.has(s.style)) continue;
          const aMin = (horiz ? Math.min(s.x0, s.x1) : Math.min(s.y0, s.y1)) - s.lineWidth * 0.5;
          const aMax = (horiz ? Math.max(s.x0, s.x1) : Math.max(s.y0, s.y1)) + s.lineWidth * 0.5;
          expect(aMin, `2F ${axis} (${gx},${gy}) ${s.style} clears [0,0.14*size] doorway sill`).toBeGreaterThan(size * 0.14);
          expect(aMax, `2F ${axis} (${gx},${gy}) ${s.style} clears [0.86*size,size] doorway sill`).toBeLessThan(size * 0.86);
        }

        // Layer C counts
        const lichenEllipses = ellipses.filter((e) => e.style === lichenDarkStyle || e.style === lichenMidStyle);
        if (lichenEllipses.length > 0) {
          lichenCount16 += 1;
          expect(lichenEllipses.length).toBeGreaterThanOrEqual(2);
          expect(lichenEllipses.length).toBeLessThanOrEqual(3);
          for (const e of lichenEllipses) {
            const a0 = horiz ? e.cx - e.rx : e.cy - e.ry;
            const a1 = horiz ? e.cx + e.rx : e.cy + e.ry;
            expect(a0, `2F ${axis} (${gx},${gy}) lichen clears 0.14 doorway sill`).toBeGreaterThan(size * 0.14);
            expect(a1, `2F ${axis} (${gx},${gy}) lichen clears 0.86 doorway sill`).toBeLessThan(size * 0.86);
          }
        }
        if (rec.styles.includes(crackInkStyle)) {
          crackCount16 += 1;
        }
      }

      expect(jointARatios12.size, `2F ${axis} 12-tile side-0 seam ratios >= 4 (got ${jointARatios12.size})`).toBeGreaterThanOrEqual(4);
      expect(jointBRatios12.size, `2F ${axis} 12-tile side-1 seam ratios >= 4 (got ${jointBRatios12.size})`).toBeGreaterThanOrEqual(4);
      expect(combinedJointRatios12.size, `2F ${axis} 12-tile combined side-seam ratios >= 8`).toBeGreaterThanOrEqual(8);
      expect(sigs8.size, `2F ${axis} 8-tile full signatures >= 5 (got ${sigs8.size})`).toBeGreaterThanOrEqual(5);
      expect(pureSigs8.size, `2F ${axis} 8-tile pure-geometry signatures >= 5 (got ${pureSigs8.size})`).toBeGreaterThanOrEqual(5);
      expect(v0Count16, `2F ${axis} 16-tile run exercises Variant 0 cleaved stele`).toBeGreaterThanOrEqual(2);
      expect(v1Count16, `2F ${axis} 16-tile run exercises Variant 1 3-course ashlar`).toBeGreaterThanOrEqual(2);
      expect(v2Count16, `2F ${axis} 16-tile run exercises Variant 2 notched epitaph cartouche`).toBeGreaterThanOrEqual(2);
      expect(lichenCount16, `2F ${axis} 16-tile run exercises side-border lichen`).toBeGreaterThanOrEqual(2);
      expect(crackCount16, `2F ${axis} 16-tile run exercises limestone micro-cracks`).toBeGreaterThanOrEqual(2);
    }

    // 5. H vs V RNG independence at identical (gridX, gridY) coordinates!
    let variantDiffCount = 0;
    let jointDiffCount = 0;
    for (let i = 0; i < 16; i += 1) {
      const gx = 4 + i;
      const gy = 3;
      const hRec = createExactGeometryRecorder();
      const vRec = createExactGeometryRecorder();
      drawThemedFloorSurface(hRec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, size, 'horizontal');
      drawThemedFloorSurface(vRec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, size, 'vertical');

      const tagOf = (styles: readonly string[]): number =>
        styles.includes(v1MidWashStyle) ? 1 : styles.includes(v2RunnerStyle) ? 2 : 0;
      if (tagOf(hRec.styles) !== tagOf(vRec.styles)) variantDiffCount += 1;

      const hSide0 = hRec.segs.find(
        (s) => s.style === mortarStyle && Math.abs(s.x0 - s.x1) < 1e-6 && Math.max(s.y0, s.y1) <= size * 0.17 + 1e-6,
      );
      const vSide0 = vRec.segs.find(
        (s) => s.style === mortarStyle && Math.abs(s.y0 - s.y1) < 1e-6 && Math.max(s.x0, s.x1) <= size * 0.17 + 1e-6,
      );
      if (hSide0 !== undefined && vSide0 !== undefined && Math.abs(hSide0.x0 - vSide0.y0) > 0.2) {
        jointDiffCount += 1;
      }
    }
    expect(variantDiffCount, `2F H vs V independent variant choices at identical (gx,gy)`).toBeGreaterThanOrEqual(4);
    expect(jointDiffCount, `2F H vs V independent side-seam positions at identical (gx,gy)`).toBeGreaterThanOrEqual(12);

    // 6. Zero 2F room tile drift & zero corridor / room-plaque style cross-bleed across a 6x6 grid.
    const corridorOnlyStyles = [
      railStrongStyle,
      innerFilletStyle,
      sideCatchStyle,
      v0ShoulderStyle,
      v1MidWashStyle,
      v1BevelStyle,
      v2RunnerStyle,
      v2BedStyle,
      v2EpiLightStyle,
      lichenDarkStyle,
      lichenMidStyle,
      crackInkStyle,
      crackLipStyle,
    ] as const;
    const roomPlaqueOnlyStyles = [
      withAlpha(p2.abyssBg, 0.74),
      withAlpha(p2.wallTrimStrong, 0.26),
      withAlpha(p2.floorWash, 0.84),
      withAlpha(p2.floorWash, 0.64),
      withAlpha(p2.wallTrimStrong, 0.32),
    ] as const;
    for (let gy = 0; gy < 6; gy += 1) {
      for (let gx = 0; gx < 6; gx += 1) {
        const roomOmitted = createRecordingCtx();
        const roomExplicit = createRecordingCtx();
        drawThemedFloorSurface(roomOmitted.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, size);
        drawThemedFloorSurface(roomExplicit.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, size, 'none');
        expect(roomOmitted.ops).toEqual(roomExplicit.ops);
        for (const cs of corridorOnlyStyles) {
          expect(roomExplicit.styles.includes(cs), `2F room (${gx},${gy}) must not bleed corridor style ${cs}`).toBe(false);
        }
        for (const axis of ['horizontal', 'vertical'] as const) {
          const corrRec = createRecordingCtx();
          drawThemedFloorSurface(corrRec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, size, axis);
          for (const ps of roomPlaqueOnlyStyles) {
            expect(corrRec.styles.includes(ps), `2F ${axis} corridor (${gx},${gy}) must not bleed room plaque ${ps}`).toBe(false);
          }
        }
      }
    }
  });

  it('enforces strict bounds across [1,4,6,8,10,12,15,16,24,40,48,64] & origins [0,0],[48,96],[-96,-144], polluted lineCap/lineJoin parity, clean <16px LOD, zero cross-size RNG drift, L<=0.022 & stacked deltaL<=0.022 < L(wallCap), Normal & Machado P/D/T CVD >=4.5:1, finite WITH_ALPHA_CACHE & zero-alloc hygiene', () => {
    const p2 = FLOOR_THEMES[2].palette;
    const sideCatchStyle = withAlpha(p2.wallTrimSubtle, 0.4);
    const v0HalfWashStyle = withAlpha(p2.floorWash, 0.28);
    const v0ShoulderStyle = withAlpha(p2.wallTrimSubtle, 0.38);
    const v1MidWashStyle = withAlpha(p2.floorWash, 0.78);
    const v1BevelStyle = withAlpha(p2.wallTrimStrong, 0.2);
    const v1RegLightStyle = withAlpha(p2.wallTrimSubtle, 0.38);
    const v1RegDarkStyle = withAlpha(p2.abyssBg, 0.72);
    const v2RunnerStyle = withAlpha(p2.floorWash, 0.62);
    const v2BedStyle = withAlpha(p2.crackInk, 0.42);
    const v2BevelStyle = withAlpha(p2.wallTrimSubtle, 0.38);
    const v2EpiLightStyle = withAlpha(p2.wallTrimStrong, 0.38);
    const v2InkStyle = withAlpha(p2.abyssBg, 0.78);
    const lichenDarkStyle = withAlpha(p2.accentDark, 0.2);
    const lichenMidStyle = withAlpha(p2.accentMid, 0.12);
    const crackInkStyle = withAlpha(p2.crackInk, 0.66);
    const crackLipStyle = withAlpha(p2.wallTrimSubtle, 0.24);

    let lichen2Coord: readonly [number, number] | null = null;
    let lichen3Coord: readonly [number, number] | null = null;
    let sampleV0Coord: readonly [number, number] | null = null;
    let sampleV1Coord: readonly [number, number] | null = null;
    let sampleV2Coord: readonly [number, number] | null = null;
    let sampleCrackCoord: readonly [number, number] | null = null;

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      const pickedCoords: Array<readonly [number, number]> = [];
      let foundV0 = false;
      let foundV1 = false;
      let foundV2 = false;
      let foundLichen = false;
      let foundCrack = false;

      for (let i = 0; i < 48; i += 1) {
        const gx = horiz ? 4 + i : 3;
        const gy = horiz ? 3 : 4 + i;
        const rec = createRecordingCtx();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, 48, axis);
        const hasV0 = rec.styles.includes(v0HalfWashStyle);
        const hasV1 = rec.styles.includes(v1MidWashStyle);
        const hasV2 = rec.styles.includes(v2RunnerStyle);
        const licEllipses = extractFilledEllipses(rec.ops).filter(
          (e) => e.style === lichenDarkStyle || e.style === lichenMidStyle,
        );
        const hasLichen = licEllipses.length > 0;
        const hasCrack = rec.styles.includes(crackInkStyle);

        if (horiz && hasV0 && sampleV0Coord === null) sampleV0Coord = [gx, gy];
        if (horiz && hasV1 && sampleV1Coord === null) sampleV1Coord = [gx, gy];
        if (horiz && hasV2 && sampleV2Coord === null) sampleV2Coord = [gx, gy];
        if (horiz && hasCrack && sampleCrackCoord === null) sampleCrackCoord = [gx, gy];
        if (horiz && licEllipses.length === 2 && lichen2Coord === null) lichen2Coord = [gx, gy];
        if (horiz && licEllipses.length === 3 && lichen3Coord === null) lichen3Coord = [gx, gy];

        if (
          (!foundV0 && hasV0) ||
          (!foundV1 && hasV1) ||
          (!foundV2 && hasV2) ||
          (!foundLichen && hasLichen) ||
          (!foundCrack && hasCrack)
        ) {
          pickedCoords.push([gx, gy]);
          if (hasV0) foundV0 = true;
          if (hasV1) foundV1 = true;
          if (hasV2) foundV2 = true;
          if (hasLichen) foundLichen = true;
          if (hasCrack) foundCrack = true;
        }
      }

      expect(foundV0 && foundV1 && foundV2 && foundLichen && foundCrack, `2F ${axis} covers all features`).toBe(true);
      pickedCoords.push([-5, -9]);

      const sub16GatedStyles = [
        v0ShoulderStyle,
        v1MidWashStyle,
        v1BevelStyle,
        v1RegLightStyle,
        v1RegDarkStyle,
        v2RunnerStyle,
        v2BedStyle,
        v2BevelStyle,
        v2EpiLightStyle,
        v2InkStyle,
        crackInkStyle,
        crackLipStyle,
      ] as const;

      const featureFlagsByCoord = new Map<string, string>();
      const lichenCountByCoord = new Map<string, number>();

      for (const sz of [1, 4, 6, 8, 10, 12, 15, 16, 24, 40, 48, 64] as const) {
        for (const [ox, oy] of [
          [0, 0],
          [48, 96],
          [-96, -144],
        ] as const) {
          for (const [gx, gy] of pickedCoords) {
            const recA = createRecordingCtx();
            const recB = createRecordingCtx();
            recA.ctx.lineCap = 'round';
            recA.ctx.lineJoin = 'bevel';
            recB.ctx.lineCap = 'square';
            recB.ctx.lineJoin = 'round';
            drawThemedFloorSurface(recA.ctx, FLOOR_THEMES[2], gx, gy, ox, oy, sz, axis);
            drawThemedFloorSurface(recB.ctx, FLOOR_THEMES[2], gx, gy, ox, oy, sz, axis);

            expect(recA.getSaveDepth()).toBe(0);
            expect(recB.getSaveDepth()).toBe(0);
            expect(recA.ctx.lineCap).toBe('butt');
            expect(recA.ctx.lineJoin).toBe('miter');
            expect(recA.ops, `2F ${axis} @${sz}px (${gx},${gy}) polluted lineCap/lineJoin parity`).toEqual(recB.ops);
            assertStrictTileBounds(recA.ops, ox, oy, sz, `2F ${axis} @${sz}px (${gx},${gy})@(${ox},${oy})`);

            if (sz < 10) {
              expect(recA.styles.includes(lichenDarkStyle), `2F ${axis} @${sz}px omits lichen < 10px`).toBe(false);
              expect(recA.styles.includes(lichenMidStyle), `2F ${axis} @${sz}px omits lichen < 10px`).toBe(false);
            } else if (ox === 0 && oy === 0) {
              const licCnt = extractFilledEllipses(recA.ops).filter(
                (e) => e.style === lichenDarkStyle || e.style === lichenMidStyle,
              ).length;
              const key = `${gx},${gy}`;
              const prevCnt = lichenCountByCoord.get(key);
              if (prevCnt === undefined) {
                lichenCountByCoord.set(key, licCnt);
              } else {
                expect(licCnt, `2F ${axis} (${key}) zero cross-size lichen RNG drift @${sz}px`).toBe(prevCnt);
              }
            }

            if (sz < 16) {
              for (const ds of sub16GatedStyles) {
                expect(recA.styles.includes(ds), `2F ${axis} @${sz}px must gate ${ds} at >= 16px`).toBe(false);
              }
            } else if (ox === 0 && oy === 0) {
              const sig = [
                recA.styles.includes(v0HalfWashStyle) ? '0' : '',
                recA.styles.includes(v1MidWashStyle) ? '1' : '',
                recA.styles.includes(v2RunnerStyle) ? '2' : '',
                recA.styles.includes(lichenDarkStyle) ? 'L' : '',
                recA.styles.includes(crackInkStyle) ? 'K' : '',
              ].join('');
              const key = `${gx},${gy}`;
              const prev = featureFlagsByCoord.get(key);
              if (prev === undefined) {
                featureFlagsByCoord.set(key, sig);
              } else {
                expect(sig, `2F ${axis} (${key}) zero cross-size RNG feature drift @${sz}px`).toBe(prev);
              }
            }
          }
        }
      }
    }

    // 2. Luminance, parsed stacked deltaL <= 0.022 & L < L(p2.wallCap), and Normal + Machado P/D/T CVD >= 4.5:1.
    const parseRgba = (style: string): { readonly r: number; readonly g: number; readonly b: number; readonly a: number } => {
      const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/.exec(style);
      if (m === null) throw new Error(`Expected rgba() style, got: ${style}`);
      return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: Number(m[4]) };
    };
    const compositeRgba = (
      fg: { readonly r: number; readonly g: number; readonly b: number; readonly a: number },
      bg: { readonly r: number; readonly g: number; readonly b: number },
    ) => ({
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
    });
    const blendOverRgb = (
      fgHex: string,
      bg: { readonly r: number; readonly g: number; readonly b: number },
      a: number,
    ) => {
      const fg = hexToRgb(fgHex);
      return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a) };
    };

    const baseRgb = hexToRgb(p2.floorBase);
    const fullWashRgb = hexToRgb(p2.floorWash);
    const wash48Rgb = blendHex(p2.floorWash, p2.floorBase, 0.48);
    const wash62Rgb = blendHex(p2.floorWash, p2.floorBase, 0.62);
    const wash68Rgb = blendHex(p2.floorWash, p2.floorBase, 0.68);
    const wash68Plus28Rgb = blendOverRgb(p2.floorWash, wash68Rgb, 0.28);
    const wash78Rgb = blendHex(p2.floorWash, p2.floorBase, 0.78);
    const v2BedRgb = blendOverRgb(p2.crackInk, wash62Rgb, 0.42);
    const wallCapRgb = hexToRgb(p2.wallCap);
    const wallCapLum = rgbLuminance(wallCapRgb.r, wallCapRgb.g, wallCapRgb.b);

    const floorSurfaces = [
      ['2F corridor floorBase', baseRgb],
      ['2F corridor V0/V1 wash@0.48', wash48Rgb],
      ['2F corridor V2 runner wash@0.62', wash62Rgb],
      ['2F corridor V0/V1 wash@0.68', wash68Rgb],
      ['2F corridor V0 cleaved wash@0.68+0.28', wash68Plus28Rgb],
      ['2F corridor V1 central wash@0.78', wash78Rgb],
      ['2F corridor V2 recessed cartouche bed', v2BedRgb],
      ['2F corridor fullFloorWash', fullWashRgb],
    ] as const;

    for (const [label, bgRgb] of floorSurfaces) {
      const lum = rgbLuminance(bgRgb.r, bgRgb.g, bgRgb.b);
      expect(lum, `${label} luminance L=${lum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
    }

    expect(lichen2Coord, '2F must locate a 2-fleck lichen tile').not.toBeNull();
    expect(lichen3Coord, '2F must locate a 3-fleck lichen tile').not.toBeNull();
    expect(sampleV0Coord, '2F must locate a Variant 0 cleaved stele tile').not.toBeNull();
    expect(sampleV1Coord, '2F must locate a Variant 1 3-course ashlar tile').not.toBeNull();
    expect(sampleV2Coord, '2F must locate a Variant 2 epitaph cartouche tile').not.toBeNull();
    expect(sampleCrackCoord, '2F must locate a micro-crack tile').not.toBeNull();

    // Stacked 2-fleck & 3-fleck lichen luminance strictly <= 0.022 deltaL and < L(wallCap).
    const testSubstrates = [
      ['floorBase', baseRgb],
      ['wash62', wash62Rgb],
      ['wash78', wash78Rgb],
      ['fullFloorWash', fullWashRgb],
    ] as const;
    for (const [tag, coord, expectedLen] of [
      ['2-fleck lichen', lichen2Coord, 2],
      ['3-fleck lichen', lichen3Coord, 3],
    ] as const) {
      if (coord !== null) {
        const lRec = createRecordingCtx();
        drawThemedFloorSurface(lRec.ctx, FLOOR_THEMES[2], coord[0], coord[1], 0, 0, 48, 'horizontal');
        const layers = extractFilledEllipses(lRec.ops).map((e) => parseRgba(e.style));
        expect(layers.length, `${tag} rendered ellipse count`).toBe(expectedLen);
        for (const [subName, subRgb] of testSubstrates) {
          const subLum = rgbLuminance(subRgb.r, subRgb.g, subRgb.b);
          let cur = subRgb;
          for (let li = 0; li < layers.length; li += 1) {
            const layer = layers[li];
            if (layer !== undefined) {
              cur = compositeRgba(layer, cur);
              const lum = rgbLuminance(cur.r, cur.g, cur.b);
              const dL = Math.abs(lum - subLum);
              expect(dL, `${tag} step ${li + 1} over ${subName} deltaL=${dL.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
              expect(lum, `${tag} step ${li + 1} over ${subName} L=${lum.toFixed(5)} < wallCap`).toBeLessThan(wallCapLum);
            }
          }
        }
      }
    }

    // All NEW rendered bevels & catchlights strictly <= 0.022 deltaL and < L(wallCap).
    const accentChecks: ReadonlyArray<readonly [string, readonly [number, number] | null, string]> = [
      ['side-seam catchlight', sampleV0Coord, sideCatchStyle],
      ['V0 shoulder bevel', sampleV0Coord, v0ShoulderStyle],
      ['V1 transverse bevel', sampleV1Coord, v1BevelStyle],
      ['V1 registration highlight', sampleV1Coord, v1RegLightStyle],
      ['V2 cartouche bevel', sampleV2Coord, v2BevelStyle],
      ['micro-crack catchlight', sampleCrackCoord, crackLipStyle],
    ];
    for (const [label, coord, styleToken] of accentChecks) {
      if (coord === null) continue;
      const aRec = createRecordingCtx();
      drawThemedFloorSurface(aRec.ctx, FLOOR_THEMES[2], coord[0], coord[1], 0, 0, 48, 'horizontal');
      const seg = extractPaintedSegments(aRec.ops).find((s) => s.style === styleToken);
      expect(seg, `${label} must emit ${styleToken}`).toBeDefined();
      if (seg !== undefined) {
        const rgba = parseRgba(seg.style);
        for (const [subName, subRgb] of testSubstrates) {
          const subLum = rgbLuminance(subRgb.r, subRgb.g, subRgb.b);
          const comp = compositeRgba(rgba, subRgb);
          const lum = rgbLuminance(comp.r, comp.g, comp.b);
          expect(Math.abs(lum - subLum), `${label} over ${subName} deltaL <= 0.022`).toBeLessThanOrEqual(0.022);
          expect(lum, `${label} over ${subName} L < wallCap`).toBeLessThan(wallCapLum);
        }
      }
    }

    // Normal & Machado P/D/T CVD >= 4.5:1 against ALL foreground tokens & ALL 11 room markers.
    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;
    const allElevenRoomMarkers: Readonly<Record<Exclude<RoomMarker, 'none'>, string>> = {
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
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ...Object.entries(allElevenRoomMarkers).map(([k, v]) => [`marker:${k}`, v] as const),
    ];
    for (const [surfLabel, bgRgb] of floorSurfaces) {
      const bgLum = rgbLuminance(bgRgb.r, bgRgb.g, bgRgb.b);
      for (const [fgLabel, fgHex] of allTokens) {
        const fgRgb = hexToRgb(fgHex);
        const normalCr = lumContrastRatio(rgbLuminance(fgRgb.r, fgRgb.g, fgRgb.b), bgLum);
        expect(normalCr, `${surfLabel} vs ${fgLabel} [Normal]=${normalCr.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of cvdModes) {
          const cvdCr = lumContrastRatio(
            simulatedLuminanceRgb(fgRgb.r, fgRgb.g, fgRgb.b, matrix),
            simulatedLuminanceRgb(bgRgb.r, bgRgb.g, bgRgb.b, matrix),
          );
          expect(cvdCr, `${surfLabel} vs ${fgLabel} [${modeName}]=${cvdCr.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // 3. Finite WITH_ALPHA_CACHE style set across two distant 100-tile 2F corridor windows.
    const win1Rgba = new Set<string>();
    const win2Rgba = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      for (const axis of ['horizontal', 'vertical'] as const) {
        const r1 = createRecordingCtx();
        drawThemedFloorSurface(r1.ctx, FLOOR_THEMES[2], i, 3, 0, 0, 48, axis);
        for (const token of extractUniqueRgbaTokens(r1.styles)) win1Rgba.add(token);

        const r2 = createRecordingCtx();
        drawThemedFloorSurface(r2.ctx, FLOOR_THEMES[2], 240 + i, 180, 0, 0, 48, axis);
        for (const token of extractUniqueRgbaTokens(r2.styles)) win2Rgba.add(token);
      }
    }
    expect(win1Rgba.size, `2F corridor finite rgba cache set (got ${win1Rgba.size})`).toBeLessThanOrEqual(24);
    expect(Array.from(win2Rgba).sort()).toEqual(Array.from(win1Rgba).sort());

    // 4. Static zero-allocation & red-line hygiene check for drawSteleCloisterCorridor & cartouche helper.
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    for (const fnSig of ['function traceSteleCorridorCartouche(', 'function drawSteleCloisterCorridor('] as const) {
      const fnStart = themesSrc.indexOf(fnSig);
      expect(fnStart, `src/render/floorThemes.ts must define ${fnSig}`).toBeGreaterThan(-1);
      const fnEnd = themesSrc.indexOf('\n}\n', fnStart + 1);
      expect(fnEnd).toBeGreaterThan(fnStart);
      const fnBody = themesSrc.slice(fnStart, fnEnd + 2);
      expect(fnBody, `${fnSig} must not use template literals`).not.toContain('`');
      expect(fnBody, `${fnSig} must not allocate closures`).not.toContain('=>');
      expect(fnBody, `${fnSig} must not allocate objects with new`).not.toContain('new ');
      expect(fnBody, `${fnSig} must not allocate arrays`).not.toContain('Array(');
      expect(fnBody, `${fnSig} must not call push`).not.toContain('.push(');
      expect(fnBody, `${fnSig} must not call map`).not.toContain('.map(');
      expect(fnBody, `${fnSig} must not call filter`).not.toContain('.filter(');
      expect(fnBody, `${fnSig} must not call setLineDash`).not.toContain('setLineDash');
      expect(fnBody, `${fnSig} must not call Math.random`).not.toContain('Math.random');
      expect(fnBody, `${fnSig} must not use ! non-null assertions`).not.toMatch(/[\w)\]]!\s*[.[,;)]/);
      expect(fnBody, `${fnSig} must not use any`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(fnBody, `${fnSig} must not use @ts-ignore`).not.toContain('@ts-ignore');
      expect(fnBody, `${fnSig} must not use eslint-disable`).not.toContain('eslint-disable');
      expect(fnBody, `${fnSig} must not hardcode raw hex colors`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }
  });

  it('enforces exact IEEE-754 clearances for lichen [10..64], side joints & catchlights [10..64], track rail<groove & catchlight symmetry [8..64], V0 fracture/shoulder [10..64], V1 joints/bevels/registration [16..64], V2 cartouche & epitaphs [16..64], and V0/V1/V2 micro-cracks [16..64]', () => {
    const p2 = FLOOR_THEMES[2].palette;
    const mortarStyle = withAlpha(p2.crackInk, 0.78);
    const railStrongStyle = withAlpha(p2.wallTrimStrong, 0.4);
    const innerFilletStyle = withAlpha(p2.wallTrimSubtle, 0.58);
    const innerGrooveStyle = withAlpha(p2.abyssBg, 0.76);
    const sideCatchStyle = withAlpha(p2.wallTrimSubtle, 0.4);
    const v0HalfWashStyle = withAlpha(p2.floorWash, 0.28);
    const v0FracLightStyle = withAlpha(p2.wallTrimStrong, 0.42);
    const v0FracVeinStyle = withAlpha(p2.accentBright, 0.24);
    const v0FracDarkStyle = withAlpha(p2.abyssBg, 0.8);
    const v0ShoulderStyle = withAlpha(p2.wallTrimSubtle, 0.38);
    const v1MidWashStyle = withAlpha(p2.floorWash, 0.78);
    const v1BevelStyle = withAlpha(p2.wallTrimStrong, 0.2);
    const v1RegLightStyle = withAlpha(p2.wallTrimSubtle, 0.38);
    const v1RegDarkStyle = withAlpha(p2.abyssBg, 0.72);
    const v2RunnerStyle = withAlpha(p2.floorWash, 0.62);
    const v2BevelStyle = withAlpha(p2.wallTrimSubtle, 0.38);
    const v2EpiLightStyle = withAlpha(p2.wallTrimStrong, 0.38);
    const v2InkStyle = withAlpha(p2.abyssBg, 0.78);
    const lichenDarkStyle = withAlpha(p2.accentDark, 0.2);
    const lichenMidStyle = withAlpha(p2.accentMid, 0.12);
    const crackInkStyle = withAlpha(p2.crackInk, 0.66);
    const crackLipStyle = withAlpha(p2.wallTrimSubtle, 0.24);

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      const sideSweepCoords: Array<readonly [number, number]> = [];
      const lichenCoords: Array<readonly [number, number]> = [];
      const v0Coords: Array<readonly [number, number]> = [];
      const v1Coords: Array<readonly [number, number]> = [];
      const v2Coords: Array<readonly [number, number]> = [];
      const v0CrackCoords: Array<readonly [number, number]> = [];
      const v1CrackCoords: Array<readonly [number, number]> = [];
      const v2CrackCoords: Array<readonly [number, number]> = [];
      let foundV2CrackAndLichen = false;

      for (let i = 0; i < 250; i += 1) {
        const gx = horiz ? 4 + i : 3;
        const gy = horiz ? 3 : 4 + i;
        if (sideSweepCoords.length < 32) sideSweepCoords.push([gx, gy]);
        const probe = createExactGeometryRecorder();
        drawThemedFloorSurface(probe.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, 48, axis);
        const hasV0 = probe.styles.includes(v0HalfWashStyle);
        const hasV1 = probe.styles.includes(v1MidWashStyle);
        const hasV2 = probe.styles.includes(v2RunnerStyle);
        const hasLichen = probe.ellipses.some((e) => e.style === lichenDarkStyle || e.style === lichenMidStyle);
        const hasCrack = probe.styles.includes(crackInkStyle);

        if (hasLichen && lichenCoords.length < 10) lichenCoords.push([gx, gy]);
        if (hasV0 && v0Coords.length < 4) v0Coords.push([gx, gy]);
        if (hasV1 && v1Coords.length < 4) v1Coords.push([gx, gy]);
        if (hasV2 && v2Coords.length < 4) v2Coords.push([gx, gy]);
        if (hasCrack) {
          if (hasV0 && v0CrackCoords.length < 4) v0CrackCoords.push([gx, gy]);
          if (hasV1 && v1CrackCoords.length < 4) v1CrackCoords.push([gx, gy]);
          if (hasV2) {
            if (hasLichen && !foundV2CrackAndLichen) {
              v2CrackCoords.push([gx, gy]);
              foundV2CrackAndLichen = true;
            } else if (v2CrackCoords.length < 4) {
              v2CrackCoords.push([gx, gy]);
            }
          }
        }
        if (
          sideSweepCoords.length >= 32 &&
          lichenCoords.length >= 10 &&
          v0Coords.length >= 4 &&
          v1Coords.length >= 4 &&
          v2Coords.length >= 4 &&
          v0CrackCoords.length >= 4 &&
          v1CrackCoords.length >= 4 &&
          v2CrackCoords.length >= 4 &&
          foundV2CrackAndLichen
        ) {
          break;
        }
      }

      expect(sideSweepCoords.length, `2F ${axis} side-sweep samples`).toBeGreaterThanOrEqual(24);
      expect(lichenCoords.length, `2F ${axis} lichen samples`).toBeGreaterThanOrEqual(6);
      expect(v0Coords.length, `2F ${axis} V0 samples`).toBeGreaterThanOrEqual(3);
      expect(v1Coords.length, `2F ${axis} V1 samples`).toBeGreaterThanOrEqual(3);
      expect(v2Coords.length, `2F ${axis} V2 samples`).toBeGreaterThanOrEqual(3);
      expect(v0CrackCoords.length, `2F ${axis} V0 crack samples`).toBeGreaterThanOrEqual(2);
      expect(v1CrackCoords.length, `2F ${axis} V1 crack samples`).toBeGreaterThanOrEqual(2);
      expect(v2CrackCoords.length, `2F ${axis} V2 crack samples`).toBeGreaterThanOrEqual(2);
      expect(foundV2CrackAndLichen, `2F ${axis} guaranteed co-occurring V2 + crack + lichen sample`).toBe(true);

      // 1. Lichen exact clearance sweep across [10, 16, 24, 40, 48, 64].
      for (const [gx, gy] of lichenCoords) {
        let prevSide: 0 | 1 | null = null;
        for (const sz of [10, 16, 24, 40, 48, 64] as const) {
          const rec = createExactGeometryRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, sz, axis);
          const lic = rec.ellipses.filter((e) => e.style === lichenDarkStyle || e.style === lichenMidStyle);
          expect(lic.length, `2F ${axis} (${gx},${gy}) @${sz}px lichen count`).toBeGreaterThanOrEqual(2);

          const borderSeam0 = rec.segs.find(
            (s) =>
              s.style === mortarStyle &&
              (horiz
                ? s.x0 === 0 && s.x1 === sz && Math.abs(s.y0 - sz * 0.17) < 1e-6
                : s.y0 === 0 && s.y1 === sz && Math.abs(s.x0 - sz * 0.17) < 1e-6),
          );
          const rail1 = rec.segs.find(
            (s) =>
              s.style === railStrongStyle &&
              (horiz
                ? s.x0 === 0 && s.x1 === sz && s.y0 > sz * 0.8
                : s.y0 === 0 && s.y1 === sz && s.x0 > sz * 0.8),
          );
          const sideJoints = rec.segs.filter((s) => {
            if (s.style !== mortarStyle) return false;
            const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6;
            if (!isTrans) return false;
            const cMin = horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1);
            const cMax = horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1);
            return cMax <= sz * 0.17 + 1e-6 || cMin >= sz * 0.83 - 1e-6;
          });
          const sideCatch = rec.segs.filter((s) => s.style === sideCatchStyle);
          expect(borderSeam0).toBeDefined();
          expect(rail1).toBeDefined();
          expect(sideJoints.length).toBe(2);
          expect(sideCatch.length).toBe(2);

          for (const e of lic) {
            const a0 = horiz ? e.cx - e.rx : e.cy - e.ry;
            const a1 = horiz ? e.cx + e.rx : e.cy + e.ry;
            const c0 = horiz ? e.cy - e.ry : e.cx - e.rx;
            const c1 = horiz ? e.cy + e.ry : e.cx + e.rx;
            const side: 0 | 1 = (c0 + c1) * 0.5 < sz * 0.5 ? 0 : 1;
            if (prevSide === null) prevSide = side;
            else expect(side, `2F ${axis} (${gx},${gy}) @${sz}px lichen side cross-size invariant`).toBe(prevSide);

            // Strict axial clamp [0.16*size, 0.84*size] (clearing doorway bands [0,0.14] & [0.86,1]).
            expect(a0, `2F ${axis} (${gx},${gy}) @${sz}px lichen a0 >= 0.16*sz`).toBeGreaterThanOrEqual(sz * 0.16 - 1e-6);
            expect(a1, `2F ${axis} (${gx},${gy}) @${sz}px lichen a1 <= 0.84*sz`).toBeLessThanOrEqual(sz * 0.84 + 1e-6);
            expect(c0, `2F ${axis} (${gx},${gy}) @${sz}px lichen clears border 0`).toBeGreaterThan(0.1);
            expect(c1, `2F ${axis} (${gx},${gy}) @${sz}px lichen clears border sz`).toBeLessThan(sz - 0.1);

            if (borderSeam0 !== undefined && rail1 !== undefined) {
              if (side === 0) {
                const seam0Outer = (horiz ? borderSeam0.y0 : borderSeam0.x0) - borderSeam0.lineWidth * 0.5;
                expect(seam0Outer - c1, `2F ${axis} (${gx},${gy}) @${sz}px side-0 lichen clears runner border`).toBeGreaterThan(0.1);
              } else {
                const rail1Outer = (horiz ? rail1.y0 : rail1.x0) + rail1.lineWidth * 0.5;
                expect(c0 - rail1Outer, `2F ${axis} (${gx},${gy}) @${sz}px side-1 lichen clears outer rail lip`).toBeGreaterThan(0.1);
              }
            }

            const sj = sideJoints.find((s) => {
              const cMid = horiz ? (s.y0 + s.y1) * 0.5 : (s.x0 + s.x1) * 0.5;
              return side === 0 ? cMid < sz * 0.5 : cMid > sz * 0.5;
            });
            const sc = sideCatch.find((s) => {
              const cMid = horiz ? (s.y0 + s.y1) * 0.5 : (s.x0 + s.x1) * 0.5;
              return side === 0 ? cMid < sz * 0.5 : cMid > sz * 0.5;
            });
            expect(sj).toBeDefined();
            expect(sc).toBeDefined();
            if (sj !== undefined && sc !== undefined) {
              const jPos = horiz ? sj.x0 : sj.y0;
              const cPos = horiz ? sc.x0 : sc.y0;
              const jLo = Math.min(jPos - sj.lineWidth * 0.5, cPos - sc.lineWidth * 0.5);
              const jHi = Math.max(jPos + sj.lineWidth * 0.5, cPos + sc.lineWidth * 0.5);
              expect(
                Math.max(jLo - a1, a0 - jHi),
                `2F ${axis} (${gx},${gy}) @${sz}px lichen clears side joint+catchlight`,
              ).toBeGreaterThan(0.1);
            }
          }
        }
      }

      // 1b. Side-border joints & catchlights exact clearance from borders, curb seams, outer rail lip & doorway bands across [10..64],
      //     plus continuous track rail0 < groove0 / groove1 < rail1 ordering & symmetric catchlights (0 or 2) across [8..64].
      for (const [gx, gy] of sideSweepCoords) {
        for (const sz of [10, 12, 16, 24, 40, 48, 64] as const) {
          const rec = createExactGeometryRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, sz, axis);
          const borderSeam0 = rec.segs.find(
            (s) =>
              s.style === mortarStyle &&
              (horiz
                ? s.x0 === 0 && s.x1 === sz && Math.abs(s.y0 - sz * 0.17) < 1e-6
                : s.y0 === 0 && s.y1 === sz && Math.abs(s.x0 - sz * 0.17) < 1e-6),
          );
          const rail1 = rec.segs.find(
            (s) =>
              s.style === railStrongStyle &&
              (horiz
                ? s.x0 === 0 && s.x1 === sz && s.y0 > sz * 0.8
                : s.y0 === 0 && s.y1 === sz && s.x0 > sz * 0.8),
          );
          const sideJoints = rec.segs.filter((s) => {
            if (s.style !== mortarStyle) return false;
            const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6;
            if (!isTrans) return false;
            const cMin = horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1);
            const cMax = horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1);
            return cMax <= sz * 0.17 + 1e-6 || cMin >= sz * 0.83 - 1e-6;
          });
          const catchSegs = rec.segs.filter((s) => s.style === sideCatchStyle);
          expect(borderSeam0).toBeDefined();
          expect(rail1).toBeDefined();
          expect(sideJoints.length, `2F ${axis} (${gx},${gy}) @${sz}px 2 side-border joints`).toBe(2);
          expect(catchSegs.length, `2F ${axis} (${gx},${gy}) @${sz}px 2 side-border catchlights`).toBe(2);
          for (const sj of sideJoints) {
            const aPos = horiz ? sj.x0 : sj.y0;
            expect(aPos - sj.lineWidth * 0.5, `2F ${axis} (${gx},${gy}) @${sz}px side joint clears 0.14 doorway`).toBeGreaterThan(sz * 0.14);
            expect(aPos + sj.lineWidth * 0.5, `2F ${axis} (${gx},${gy}) @${sz}px side joint clears 0.86 doorway`).toBeLessThan(sz * 0.86);
          }
          if (borderSeam0 === undefined || rail1 === undefined) continue;
          const seam0Outer = (horiz ? borderSeam0.y0 : borderSeam0.x0) - borderSeam0.lineWidth * 0.5;
          const rail1Outer = (horiz ? rail1.y0 : rail1.x0) + rail1.lineWidth * 0.5;
          for (const cs of catchSegs) {
            const c0 = horiz ? Math.min(cs.y0, cs.y1) : Math.min(cs.x0, cs.x1);
            const c1 = horiz ? Math.max(cs.y0, cs.y1) : Math.max(cs.x0, cs.x1);
            const aPos = horiz ? cs.x0 : cs.y0;
            expect(aPos - cs.lineWidth * 0.5, `2F ${axis} (${gx},${gy}) @${sz}px side catch clears 0.14 doorway`).toBeGreaterThan(sz * 0.14);
            expect(aPos + cs.lineWidth * 0.5, `2F ${axis} (${gx},${gy}) @${sz}px side catch clears 0.86 doorway`).toBeLessThan(sz * 0.86);
            if ((c0 + c1) * 0.5 < sz * 0.5) {
              expect(c0, `2F ${axis} @${sz}px side-0 catch clears border 0`).toBeGreaterThan(0.2);
              expect(seam0Outer - c1, `2F ${axis} @${sz}px side-0 catch clears runner border seam`).toBeGreaterThan(0.2);
            } else {
              expect(c0 - rail1Outer, `2F ${axis} @${sz}px side-1 catch clears outer rail lip`).toBeGreaterThan(0.2);
              expect(sz - c1, `2F ${axis} @${sz}px side-1 catch clears border sz`).toBeGreaterThan(0.2);
            }
          }
        }
      }

      // 1c. Continuous track ordering (rail0 < groove0 & groove1 < rail1) & symmetric catchlight count (0 or 2, never 1 orphan side) across [8..64].
      for (const [gx, gy] of sideSweepCoords.slice(0, 8)) {
        for (const sz of [8, 10, 12, 15, 16, 24, 40, 48, 64] as const) {
          const rec = createExactGeometryRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, sz, axis);
          const rail0 = rec.segs.find(
            (s) =>
              s.style === railStrongStyle &&
              (horiz ? s.x0 === 0 && s.x1 === sz && s.y0 < sz * 0.5 : s.y0 === 0 && s.y1 === sz && s.x0 < sz * 0.5),
          );
          const rail1 = rec.segs.find(
            (s) =>
              s.style === railStrongStyle &&
              (horiz ? s.x0 === 0 && s.x1 === sz && s.y0 > sz * 0.5 : s.y0 === 0 && s.y1 === sz && s.x0 > sz * 0.5),
          );
          const groove0 = rec.segs.find(
            (s) =>
              s.style === innerGrooveStyle &&
              (horiz ? s.x0 === 0 && s.x1 === sz && s.y0 < sz * 0.5 : s.y0 === 0 && s.y1 === sz && s.x0 < sz * 0.5),
          );
          const groove1 = rec.segs.find(
            (s) =>
              s.style === innerGrooveStyle &&
              (horiz ? s.x0 === 0 && s.x1 === sz && s.y0 > sz * 0.5 : s.y0 === 0 && s.y1 === sz && s.x0 > sz * 0.5),
          );
          expect(rail0, `2F ${axis} (${gx},${gy}) @${sz}px rail0`).toBeDefined();
          expect(rail1, `2F ${axis} (${gx},${gy}) @${sz}px rail1`).toBeDefined();
          expect(groove0, `2F ${axis} (${gx},${gy}) @${sz}px groove0`).toBeDefined();
          expect(groove1, `2F ${axis} (${gx},${gy}) @${sz}px groove1`).toBeDefined();
          if (rail0 !== undefined && rail1 !== undefined && groove0 !== undefined && groove1 !== undefined) {
            const rail0C = horiz ? rail0.y0 : rail0.x0;
            const groove0C = horiz ? groove0.y0 : groove0.x0;
            const groove1C = horiz ? groove1.y0 : groove1.x0;
            const rail1C = horiz ? rail1.y0 : rail1.x0;
            expect(rail0C, `2F ${axis} (${gx},${gy}) @${sz}px continuous track rail0 < groove0`).toBeLessThan(groove0C);
            expect(groove1C, `2F ${axis} (${gx},${gy}) @${sz}px continuous track groove1 < rail1`).toBeLessThan(rail1C);
          }
          const catchSegs = rec.segs.filter((s) => s.style === sideCatchStyle);
          expect(
            catchSegs.length === 0 || catchSegs.length === 2,
            `2F ${axis} (${gx},${gy}) @${sz}px symmetric side-border catchlights (0 or 2, got ${catchSegs.length})`,
          ).toBe(true);
        }
      }

      // 1d. Variant 0 cleavage fracture [10..64] & shoulder bevel [16..64] doorway sill clearance (sz*0.14, sz*0.86).
      for (const [gx, gy] of v0Coords) {
        for (const sz of [10, 16, 24, 40, 48, 64] as const) {
          const rec = createExactGeometryRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, sz, axis);
          const fracSegs = rec.segs.filter(
            (s) => s.style === v0FracLightStyle || s.style === v0FracVeinStyle || s.style === v0FracDarkStyle,
          );
          expect(fracSegs.length, `2F ${axis} V0 (${gx},${gy}) @${sz}px 9 cleavage fracture segments`).toBe(9);
          for (const fs of fracSegs) {
            const a0 = (horiz ? Math.min(fs.x0, fs.x1) : Math.min(fs.y0, fs.y1)) - fs.lineWidth * 0.5;
            const a1 = (horiz ? Math.max(fs.x0, fs.x1) : Math.max(fs.y0, fs.y1)) + fs.lineWidth * 0.5;
            expect(a0, `2F ${axis} V0 (${gx},${gy}) @${sz}px cleavage fracture clears 0.14 doorway`).toBeGreaterThan(sz * 0.14);
            expect(a1, `2F ${axis} V0 (${gx},${gy}) @${sz}px cleavage fracture clears 0.86 doorway`).toBeLessThan(sz * 0.86);
          }
          if (sz >= 16) {
            const shoulderSeg = rec.segs.find((s) => s.style === v0ShoulderStyle);
            expect(shoulderSeg, `2F ${axis} V0 (${gx},${gy}) @${sz}px shoulder bevel`).toBeDefined();
            if (shoulderSeg !== undefined) {
              const shA0 = horiz ? Math.min(shoulderSeg.x0, shoulderSeg.x1) : Math.min(shoulderSeg.y0, shoulderSeg.y1);
              const shA1 = horiz ? Math.max(shoulderSeg.x0, shoulderSeg.x1) : Math.max(shoulderSeg.y0, shoulderSeg.y1);
              expect(shA0, `2F ${axis} V0 (${gx},${gy}) @${sz}px shoulder bevel clears 0.14 doorway`).toBeGreaterThan(sz * 0.14);
              expect(shA1, `2F ${axis} V0 (${gx},${gy}) @${sz}px shoulder bevel clears 0.86 doorway`).toBeLessThan(sz * 0.86);
            }
          }
        }
      }

      // 2. Variant 1 transverse mortar joints, bevels & registration groove exact clearance across [16..64].
      for (const [gx, gy] of v1Coords) {
        for (const sz of [16, 24, 40, 48, 64] as const) {
          const rec = createExactGeometryRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, sz, axis);

          const filletA = rec.segs.find(
            (s) =>
              s.style === innerFilletStyle &&
              (horiz
                ? s.x0 === 0 && s.x1 === sz && Math.abs(s.y0 - sz * 0.24) < 1e-6
                : s.y0 === 0 && s.y1 === sz && Math.abs(s.x0 - sz * 0.24) < 1e-6),
          );
          const filletB = rec.segs.find(
            (s) =>
              s.style === innerFilletStyle &&
              (horiz
                ? s.x0 === 0 && s.x1 === sz && Math.abs(s.y0 - sz * 0.76) < 1e-6
                : s.y0 === 0 && s.y1 === sz && Math.abs(s.x0 - sz * 0.76) < 1e-6),
          );
          const v1CourseJoints = rec.segs.filter((s) => {
            if (s.style !== mortarStyle) return false;
            const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6;
            if (!isTrans) return false;
            const cMin = horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1);
            const cMax = horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1);
            return Math.abs(cMin - sz * 0.17) < 1e-6 && Math.abs(cMax - sz * 0.83) < 1e-6;
          });
          const bevels = rec.segs.filter((s) => s.style === v1BevelStyle);
          const regSegs = rec.segs.filter((s) => s.style === v1RegLightStyle || s.style === v1RegDarkStyle);
          expect(filletA).toBeDefined();
          expect(filletB).toBeDefined();
          expect(v1CourseJoints.length, `2F ${axis} V1 (${gx},${gy}) @${sz}px 2 transverse course joints`).toBe(2);
          expect(bevels.length, `2F ${axis} V1 (${gx},${gy}) @${sz}px 2 transverse bevels`).toBe(2);
          expect(regSegs.length, `2F ${axis} V1 (${gx},${gy}) @${sz}px 2 registration groove strokes`).toBe(2);
          for (const cj of v1CourseJoints) {
            const aPos = horiz ? cj.x0 : cj.y0;
            expect(aPos - cj.lineWidth * 0.5, `2F ${axis} V1 @${sz}px course joint clears 0.14 doorway`).toBeGreaterThan(sz * 0.14);
            expect(aPos + cj.lineWidth * 0.5, `2F ${axis} V1 @${sz}px course joint clears 0.86 doorway`).toBeLessThan(sz * 0.86);
          }
          for (const rs of regSegs) {
            const a0 = horiz ? Math.min(rs.x0, rs.x1) : Math.min(rs.y0, rs.y1);
            const a1 = horiz ? Math.max(rs.x0, rs.x1) : Math.max(rs.y0, rs.y1);
            expect(a0, `2F ${axis} V1 @${sz}px registration groove clears 0.14 doorway`).toBeGreaterThan(sz * 0.14);
            expect(a1, `2F ${axis} V1 @${sz}px registration groove clears 0.86 doorway`).toBeLessThan(sz * 0.86);
          }
          if (filletA === undefined || filletB === undefined) continue;

          const innerAEdge = (horiz ? filletA.y0 : filletA.x0) + filletA.lineWidth * 0.5;
          const innerBEdge = (horiz ? filletB.y0 : filletB.x0) - filletB.lineWidth * 0.5;
          for (const bv of bevels) {
            const cMin = horiz ? Math.min(bv.y0, bv.y1) : Math.min(bv.x0, bv.x1);
            const cMax = horiz ? Math.max(bv.y0, bv.y1) : Math.max(bv.x0, bv.x1);
            const aPos = horiz ? bv.x0 : bv.y0;
            expect(cMin - innerAEdge, `2F ${axis} V1 @${sz}px bevel clears innerA fillet > 0.2px`).toBeGreaterThan(0.2);
            expect(innerBEdge - cMax, `2F ${axis} V1 @${sz}px bevel clears innerB fillet > 0.2px`).toBeGreaterThan(0.2);
            expect(aPos - bv.lineWidth * 0.5, `2F ${axis} V1 @${sz}px bevel clears 0.14 doorway`).toBeGreaterThan(sz * 0.14);
            expect(aPos + bv.lineWidth * 0.5, `2F ${axis} V1 @${sz}px bevel clears 0.86 doorway`).toBeLessThan(sz * 0.86);
          }
        }
      }

      // 3. Variant 2 notched-shoulder stele cartouche & 2-3 incised epitaph strokes exact clearance across [16..64].
      for (const [gx, gy] of v2Coords) {
        for (const sz of [16, 24, 40, 48, 64] as const) {
          const rec = createExactGeometryRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, sz, axis);

          const filletA = rec.segs.find(
            (s) =>
              s.style === innerFilletStyle &&
              (horiz
                ? s.x0 === 0 && s.x1 === sz && Math.abs(s.y0 - sz * 0.24) < 1e-6
                : s.y0 === 0 && s.y1 === sz && Math.abs(s.x0 - sz * 0.24) < 1e-6),
          );
          const filletB = rec.segs.find(
            (s) =>
              s.style === innerFilletStyle &&
              (horiz
                ? s.x0 === 0 && s.x1 === sz && Math.abs(s.y0 - sz * 0.76) < 1e-6
                : s.y0 === 0 && s.y1 === sz && Math.abs(s.x0 - sz * 0.76) < 1e-6),
          );
          expect(filletA).toBeDefined();
          expect(filletB).toBeDefined();
          if (filletA === undefined || filletB === undefined) continue;

          const innerAEdge = (horiz ? filletA.y0 : filletA.x0) + filletA.lineWidth * 0.5;
          const innerBEdge = (horiz ? filletB.y0 : filletB.x0) - filletB.lineWidth * 0.5;

          const inkSegs = rec.segs.filter((s) => s.style === v2InkStyle);
          // First 12 segments = notched-shoulder cartouche outline; remaining 2..3 segments = incised epitaph strokes.
          expect(inkSegs.length, `2F ${axis} V2 (${gx},${gy}) @${sz}px 12 outline + 2..3 epitaphs`).toBeGreaterThanOrEqual(14);
          expect(inkSegs.length, `2F ${axis} V2 (${gx},${gy}) @${sz}px <= 15 ink segs`).toBeLessThanOrEqual(15);

          const perimSegs = inkSegs.slice(0, 12);
          const epiDarkSegs = inkSegs.slice(12);
          const epiLightSegs = rec.segs.filter((s) => s.style === v2EpiLightStyle);
          const bevelSegs = rec.segs.filter((s) => s.style === v2BevelStyle);
          expect(epiLightSegs.length, `2F ${axis} V2 @${sz}px matching epitaph catchlights`).toBe(epiDarkSegs.length);
          expect(bevelSegs.length, `2F ${axis} V2 @${sz}px 2 recessed inner shoulder bevels`).toBe(2);

          const perimLW = perimSegs[0]?.lineWidth ?? 0;
          const tabMinA = Math.min(...perimSegs.map((s) => (horiz ? Math.min(s.x0, s.x1) : Math.min(s.y0, s.y1))));
          const tabMaxA = Math.max(...perimSegs.map((s) => (horiz ? Math.max(s.x0, s.x1) : Math.max(s.y0, s.y1))));
          const tabMinC = Math.min(...perimSegs.map((s) => (horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1))));
          const tabMaxC = Math.max(...perimSegs.map((s) => (horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1))));

          // Cartouche strictly inside [0.18..0.82] axial x [0.24..0.76] cross & clears inner rails by >= 0.2px!
          expect(tabMinA - perimLW * 0.5, `2F V2 @${sz}px cartouche clears 0.14 doorway`).toBeGreaterThan(sz * 0.14);
          expect(tabMaxA + perimLW * 0.5, `2F V2 @${sz}px cartouche clears 0.86 doorway`).toBeLessThan(sz * 0.86);
          expect(tabMinA, `2F V2 @${sz}px cartouche >= 0.18*sz`).toBeGreaterThanOrEqual(sz * 0.18 - 1e-6);
          expect(tabMaxA, `2F V2 @${sz}px cartouche <= 0.82*sz`).toBeLessThanOrEqual(sz * 0.82 + 1e-6);
          expect(tabMinC - perimLW * 0.5 - innerAEdge, `2F V2 @${sz}px cartouche clears innerA rail >= 0.2px`).toBeGreaterThanOrEqual(0.2);
          expect(innerBEdge - (tabMaxC + perimLW * 0.5), `2F V2 @${sz}px cartouche clears innerB rail >= 0.2px`).toBeGreaterThanOrEqual(0.2);

          // Inner recessed shoulder bevel clears cartouche outline by >= 0.2px.
          const botBevel = bevelSegs.find((s) => (horiz ? Math.abs(s.y0 - s.y1) < 1e-6 : Math.abs(s.x0 - s.x1) < 1e-6));
          const rightBevel = bevelSegs.find((s) => (horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6));
          expect(botBevel).toBeDefined();
          expect(rightBevel).toBeDefined();
          if (botBevel !== undefined && rightBevel !== undefined) {
            const botC = horiz ? botBevel.y0 : botBevel.x0;
            const rightA = horiz ? rightBevel.x0 : rightBevel.y0;
            expect(tabMaxC - perimLW * 0.5 - (botC + botBevel.lineWidth * 0.5), `2F V2 @${sz}px bot bevel clears outline >= 0.2px`).toBeGreaterThanOrEqual(0.2);
            expect(tabMaxA - perimLW * 0.5 - (rightA + rightBevel.lineWidth * 0.5), `2F V2 @${sz}px right bevel clears outline >= 0.2px`).toBeGreaterThanOrEqual(0.2);

            // Every incised epitaph stroke (both dark & catchlight) clears outline, inner bevel, and rails by >= 0.2px!
            for (const es of [...epiDarkSegs, ...epiLightSegs]) {
              const eA = horiz ? es.x0 : es.y0;
              const eC0 = horiz ? Math.min(es.y0, es.y1) : Math.min(es.x0, es.x1);
              const eC1 = horiz ? Math.max(es.y0, es.y1) : Math.max(es.x0, es.x1);
              expect(eC0 - (tabMinC + perimLW * 0.5), `2F V2 @${sz}px epitaph clears top outline >= 0.2px`).toBeGreaterThanOrEqual(0.2);
              expect(botC - botBevel.lineWidth * 0.5 - eC1, `2F V2 @${sz}px epitaph clears inner bevel >= 0.2px`).toBeGreaterThanOrEqual(0.2);
              expect(eA - es.lineWidth * 0.5 - (tabMinA + perimLW * 0.5), `2F V2 @${sz}px epitaph clears left outline >= 0.2px`).toBeGreaterThanOrEqual(0.2);
              expect(rightA - rightBevel.lineWidth * 0.5 - (eA + es.lineWidth * 0.5), `2F V2 @${sz}px epitaph clears right bevel >= 0.2px`).toBeGreaterThanOrEqual(0.2);
            }
          }
        }
      }

      // 4. V0/V1/V2 hairline limestone micro-cracks exact clearance sweep across [16, 24, 40, 48, 64].
      const allCrackTargets: Array<readonly [0 | 1 | 2, number, number]> = [
        ...v0CrackCoords.map(([gx, gy]) => [0, gx, gy] as const),
        ...v1CrackCoords.map(([gx, gy]) => [1, gx, gy] as const),
        ...v2CrackCoords.map(([gx, gy]) => [2, gx, gy] as const),
      ];
      let v2CrackAndLichenCount = 0;
      for (const [variant, gx, gy] of allCrackTargets) {
        let v2TileSawLichen = false;
        for (const sz of [16, 24, 40, 48, 64] as const) {
          const rec = createExactGeometryRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[2], gx, gy, 0, 0, sz, axis);

          const crackSegs = rec.segs.filter((s) => s.style === crackInkStyle || s.style === crackLipStyle);
          expect(crackSegs.length, `2F ${axis} V${variant} (${gx},${gy}) @${sz}px 6 crack segments`).toBe(6);

          let crackMinA = Number.POSITIVE_INFINITY;
          let crackMaxA = Number.NEGATIVE_INFINITY;
          let crackMinC = Number.POSITIVE_INFINITY;
          let crackMaxC = Number.NEGATIVE_INFINITY;
          for (const cs of crackSegs) {
            const hw = cs.lineWidth * 0.5;
            const isAxialSeg = horiz ? Math.abs(cs.y0 - cs.y1) < 1e-6 : Math.abs(cs.x0 - cs.x1) < 1e-6;
            const segA0 = (horiz ? Math.min(cs.x0, cs.x1) : Math.min(cs.y0, cs.y1)) - (isAxialSeg ? 0 : hw);
            const segA1 = (horiz ? Math.max(cs.x0, cs.x1) : Math.max(cs.y0, cs.y1)) + (isAxialSeg ? 0 : hw);
            const segC0 = (horiz ? Math.min(cs.y0, cs.y1) : Math.min(cs.x0, cs.x1)) - (isAxialSeg ? hw : 0);
            const segC1 = (horiz ? Math.max(cs.y0, cs.y1) : Math.max(cs.x0, cs.x1)) + (isAxialSeg ? hw : 0);
            if (segA0 < crackMinA) crackMinA = segA0;
            if (segA1 > crackMaxA) crackMaxA = segA1;
            if (segC0 < crackMinC) crackMinC = segC0;
            if (segC1 > crackMaxC) crackMaxC = segC1;
          }

          // Strictly clear doorway sill bands [0, 0.14*size] & [0.86*size, size].
          expect(crackMinA, `2F ${axis} V${variant} @${sz}px crack clears 0.14 doorway`).toBeGreaterThan(sz * 0.14);
          expect(crackMaxA, `2F ${axis} V${variant} @${sz}px crack clears 0.86 doorway`).toBeLessThan(sz * 0.86);

          if (variant === 0 || variant === 1) {
            const filletA = rec.segs.find(
              (s) =>
                s.style === innerFilletStyle &&
                (horiz
                  ? s.x0 === 0 && s.x1 === sz && Math.abs(s.y0 - sz * 0.24) < 1e-6
                  : s.y0 === 0 && s.y1 === sz && Math.abs(s.x0 - sz * 0.24) < 1e-6),
            );
            const filletB = rec.segs.find(
              (s) =>
                s.style === innerFilletStyle &&
                (horiz
                  ? s.x0 === 0 && s.x1 === sz && Math.abs(s.y0 - sz * 0.76) < 1e-6
                  : s.y0 === 0 && s.y1 === sz && Math.abs(s.x0 - sz * 0.76) < 1e-6),
            );
            expect(filletA).toBeDefined();
            expect(filletB).toBeDefined();
            if (filletA !== undefined && filletB !== undefined) {
              const innerAEdge = (horiz ? filletA.y0 : filletA.x0) + filletA.lineWidth * 0.5;
              const innerBEdge = (horiz ? filletB.y0 : filletB.x0) - filletB.lineWidth * 0.5;
              expect(crackMinC - innerAEdge, `2F V${variant} @${sz}px crack clears innerA fillet`).toBeGreaterThan(0.1);
              expect(innerBEdge - crackMaxC, `2F V${variant} @${sz}px crack clears innerB fillet`).toBeGreaterThan(0.1);
            }

            if (variant === 0) {
              const fracSegs = rec.segs.filter(
                (s) => s.style === v0FracLightStyle || s.style === v0FracVeinStyle || s.style === v0FracDarkStyle,
              );
              const fracMinA = Math.min(...fracSegs.map((s) => (horiz ? Math.min(s.x0, s.x1) : Math.min(s.y0, s.y1)) - s.lineWidth * 0.5));
              const fracMaxA = Math.max(...fracSegs.map((s) => (horiz ? Math.max(s.x0, s.x1) : Math.max(s.y0, s.y1)) + s.lineWidth * 0.5));
              expect(
                Math.max(fracMinA - crackMaxA, crackMinA - fracMaxA),
                `2F V0 @${sz}px micro-crack clears cleavage fracture`,
              ).toBeGreaterThan(0.1);

              const shoulderSeg = rec.segs.find((s) => s.style === v0ShoulderStyle);
              expect(shoulderSeg).toBeDefined();
              if (shoulderSeg !== undefined) {
                const shMaxC = (horiz ? Math.max(shoulderSeg.y0, shoulderSeg.y1) : Math.max(shoulderSeg.x0, shoulderSeg.x1)) + shoulderSeg.lineWidth * 0.5;
                expect(crackMinC - shMaxC, `2F V0 @${sz}px micro-crack clears V0 shoulder bevel`).toBeGreaterThan(0.1);
              }
            } else {
              // Variant 1: clear transverse course mortar joints (course1 & course2), transverse bevels, AND centered registration groove.
              const v1CourseJoints = rec.segs.filter((s) => {
                if (s.style !== mortarStyle) return false;
                const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6;
                if (!isTrans) return false;
                const cMin = horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1);
                const cMax = horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1);
                return Math.abs(cMin - sz * 0.17) < 1e-6 && Math.abs(cMax - sz * 0.83) < 1e-6;
              });
              expect(v1CourseJoints.length, `2F ${axis} V1 (${gx},${gy}) @${sz}px 2 transverse course mortar joints`).toBe(2);
              for (const cj of v1CourseJoints) {
                const pos = horiz ? cj.x0 : cj.y0;
                const lo = pos - cj.lineWidth * 0.5;
                const hi = pos + cj.lineWidth * 0.5;
                expect(Math.max(lo - crackMaxA, crackMinA - hi), `2F V1 @${sz}px crack clears transverse course mortar joint`).toBeGreaterThan(0.1);
              }
              const v1Bevels = rec.segs.filter((s) => s.style === v1BevelStyle);
              for (const bv of v1Bevels) {
                const pos = horiz ? bv.x0 : bv.y0;
                const lo = pos - bv.lineWidth * 0.5;
                const hi = pos + bv.lineWidth * 0.5;
                expect(Math.max(lo - crackMaxA, crackMinA - hi), `2F V1 @${sz}px crack clears transverse bevel`).toBeGreaterThan(0.1);
              }
              const regSegs = rec.segs.filter((s) => s.style === v1RegLightStyle || s.style === v1RegDarkStyle);
              expect(regSegs.length).toBe(2);
              const regMinC = Math.min(...regSegs.map((s) => (horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1)) - s.lineWidth * 0.5));
              const regMaxC = Math.max(...regSegs.map((s) => (horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1)) + s.lineWidth * 0.5));
              expect(
                Math.max(regMinC - crackMaxC, crackMinC - regMaxC),
                `2F V1 @${sz}px crack clears centered registration groove`,
              ).toBeGreaterThan(0.1);
            }
          } else {
            // Variant 2: crack tucked cleanly on Side-0 flanking stone clearing border, outer runner seam, jointA+catchlight, V2 cartouche & lichen.
            const borderSeam0 = rec.segs.find(
              (s) =>
                s.style === mortarStyle &&
                (horiz
                  ? s.x0 === 0 && s.x1 === sz && Math.abs(s.y0 - sz * 0.17) < 1e-6
                  : s.y0 === 0 && s.y1 === sz && Math.abs(s.x0 - sz * 0.17) < 1e-6),
            );
            expect(borderSeam0).toBeDefined();
            if (borderSeam0 !== undefined) {
              const seam0Outer = (horiz ? borderSeam0.y0 : borderSeam0.x0) - borderSeam0.lineWidth * 0.5;
              expect(crackMinC, `2F V2 @${sz}px crack clears tile border 0`).toBeGreaterThan(0.1);
              expect(seam0Outer - crackMaxC, `2F V2 @${sz}px crack clears runner border seam 0`).toBeGreaterThan(0.1);
            }
            const side0Joint = rec.segs.find(
              (s) =>
                s.style === mortarStyle &&
                (horiz ? Math.abs(s.x0 - s.x1) < 1e-6 && Math.max(s.y0, s.y1) <= sz * 0.17 + 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6 && Math.max(s.x0, s.x1) <= sz * 0.17 + 1e-6),
            );
            const side0Catch = rec.segs.find(
              (s) =>
                s.style === sideCatchStyle &&
                (horiz ? Math.max(s.y0, s.y1) < sz * 0.5 : Math.max(s.x0, s.x1) < sz * 0.5),
            );
            expect(side0Joint).toBeDefined();
            expect(side0Catch).toBeDefined();
            if (side0Joint !== undefined && side0Catch !== undefined) {
              const jHi = Math.max(
                (horiz ? side0Joint.x0 : side0Joint.y0) + side0Joint.lineWidth * 0.5,
                (horiz ? side0Catch.x0 : side0Catch.y0) + side0Catch.lineWidth * 0.5,
              );
              expect(crackMinA - jHi, `2F V2 @${sz}px crack clears side-0 joint+catchlight`).toBeGreaterThan(0.1);
            }
            // Any lichen on the same V2 cracked tile must be on Side 1 (opposite border)!
            const v2Lic = rec.ellipses.filter((e) => e.style === lichenDarkStyle || e.style === lichenMidStyle);
            if (v2Lic.length > 0) v2TileSawLichen = true;
            for (const le of v2Lic) {
              const lc = horiz ? le.cy : le.cx;
              expect(lc, `2F V2 @${sz}px lichen sits on side 1 opposite V2 side-0 crack`).toBeGreaterThan(sz * 0.5);
            }
          }
        }
        if (variant === 2 && v2TileSawLichen) {
          v2CrackAndLichenCount += 1;
        }
      }
      expect(v2CrackAndLichenCount, `2F ${axis} co-occurring V2 + crack + lichen sample count`).toBeGreaterThanOrEqual(1);
    }
  });
});

// =============================================================================
// 19. Audit 6abb5136 Defect #4A [P1]: 1F / 3F / 4F / 5F Corridor Doorway Sill
//     Band Clearance ([0, 0.14*size] & [0.86*size, size]) Across [10..64]px
// =============================================================================

describe('Audit 6abb5136 Defect #4A: 1F/3F/4F/5F corridor doorway sill band clearance', () => {
  interface ExactSeg {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly style: string;
  }

  interface ExactRect {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly style: string;
  }

  interface ExactEllipse {
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly style: string;
  }

  interface ExactPoly {
    readonly points: readonly (readonly [number, number])[];
    readonly style: string;
  }

  interface ExactArc {
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly start: number;
    readonly end: number;
    readonly lineWidth: number;
    readonly style: string;
  }

  function createExactAuditRecorder(): {
    readonly ctx: CanvasRenderingContext2D;
    readonly rects: ExactRect[];
    readonly segs: ExactSeg[];
    readonly ellipses: ExactEllipse[];
    readonly polys: ExactPoly[];
    readonly arcs: ExactArc[];
  } {
    const rects: ExactRect[] = [];
    const segs: ExactSeg[] = [];
    const ellipses: ExactEllipse[] = [];
    const polys: ExactPoly[] = [];
    const arcs: ExactArc[] = [];

    interface Frame {
      fillStyle: string;
      strokeStyle: string;
      lineWidth: number;
      lineCap: CanvasLineCap;
      lineJoin: CanvasLineJoin;
      tx: number;
      ty: number;
      sx: number;
      sy: number;
    }
    const stack: Frame[] = [];
    let fillStyle = '';
    let strokeStyle = '';
    let lineWidth = 1;
    let lineCap: CanvasLineCap = 'butt';
    let lineJoin: CanvasLineJoin = 'miter';
    let tx = 0;
    let ty = 0;
    let sx = 1;
    let sy = 1;

    let cmds: Array<
      | { readonly t: 'M'; readonly x: number; readonly y: number }
      | { readonly t: 'L'; readonly x: number; readonly y: number }
      | { readonly t: 'Z' }
    > = [];
    let pendingArcs: Array<{
      readonly cx: number;
      readonly cy: number;
      readonly rx: number;
      readonly ry: number;
      readonly r: number;
      readonly start: number;
      readonly end: number;
    }> = [];

    const ctx = {
      get fillStyle() {
        return fillStyle;
      },
      set fillStyle(v: unknown) {
        fillStyle = typeof v === 'string' ? v : '';
      },
      get strokeStyle() {
        return strokeStyle;
      },
      set strokeStyle(v: unknown) {
        strokeStyle = typeof v === 'string' ? v : '';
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
      save(): void {
        stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, tx, ty, sx, sy });
      },
      restore(): void {
        const prev = stack.pop();
        if (prev !== undefined) {
          fillStyle = prev.fillStyle;
          strokeStyle = prev.strokeStyle;
          lineWidth = prev.lineWidth;
          lineCap = prev.lineCap;
          lineJoin = prev.lineJoin;
          tx = prev.tx;
          ty = prev.ty;
          sx = prev.sx;
          sy = prev.sy;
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
      beginPath(): void {
        cmds = [];
        pendingArcs = [];
      },
      closePath(): void {
        cmds.push({ t: 'Z' });
      },
      moveTo(px: number, py: number): void {
        cmds.push({ t: 'M', x: px * sx + tx, y: py * sy + ty });
      },
      lineTo(px: number, py: number): void {
        cmds.push({ t: 'L', x: px * sx + tx, y: py * sy + ty });
      },
      rect(rx: number, ry: number, rw: number, rh: number): void {
        const x0 = rx * sx + tx;
        const y0 = ry * sy + ty;
        const x1 = (rx + rw) * sx + tx;
        const y1 = (ry + rh) * sy + ty;
        cmds.push(
          { t: 'M', x: x0, y: y0 },
          { t: 'L', x: x1, y: y0 },
          { t: 'L', x: x1, y: y1 },
          { t: 'L', x: x0, y: y1 },
          { t: 'Z' },
        );
      },
      arc(cx: number, cy: number, r: number, start: number, end: number): void {
        pendingArcs.push({
          cx: cx * sx + tx,
          cy: cy * sy + ty,
          rx: Math.abs(r * sx),
          ry: Math.abs(r * sy),
          r: Math.abs(r),
          start,
          end,
        });
      },
      fillRect(rx: number, ry: number, rw: number, rh: number): void {
        rects.push({ x: rx * sx + tx, y: ry * sy + ty, w: rw * sx, h: rh * sy, style: fillStyle });
      },
      strokeRect(rx: number, ry: number, rw: number, rh: number): void {
        const x0 = rx * sx + tx;
        const y0 = ry * sy + ty;
        const x1 = (rx + rw) * sx + tx;
        const y1 = (ry + rh) * sy + ty;
        segs.push(
          { x0, y0, x1, y1: y0, lineWidth, lineCap, style: strokeStyle },
          { x0: x1, y0, x1, y1, lineWidth, lineCap, style: strokeStyle },
          { x0: x1, y0: y1, x1: x0, y1, lineWidth, lineCap, style: strokeStyle },
          { x0, y0: y1, x1: x0, y1: y0, lineWidth, lineCap, style: strokeStyle },
        );
      },
      fill(): void {
        for (const a of pendingArcs) {
          ellipses.push({ cx: a.cx, cy: a.cy, rx: a.rx, ry: a.ry, style: fillStyle });
        }
        if (pendingArcs.length === 0) {
          let curPoly: Array<readonly [number, number]> = [];
          for (const cmd of cmds) {
            if (cmd.t === 'M') {
              if (curPoly.length >= 3) {
                polys.push({ points: curPoly, style: fillStyle });
              }
              curPoly = [[cmd.x, cmd.y]];
            } else if (cmd.t === 'L') {
              curPoly.push([cmd.x, cmd.y]);
            } else {
              if (curPoly.length >= 3) {
                polys.push({ points: curPoly, style: fillStyle });
              }
              curPoly = [];
            }
          }
          if (curPoly.length >= 3) {
            polys.push({ points: curPoly, style: fillStyle });
          }
        }
      },
      stroke(): void {
        for (const a of pendingArcs) {
          arcs.push({ cx: a.cx, cy: a.cy, r: a.r, start: a.start, end: a.end, lineWidth, style: strokeStyle });
        }
        let mx = 0;
        let my = 0;
        let px = 0;
        let py = 0;
        let hasSub = false;
        for (const cmd of cmds) {
          if (cmd.t === 'M') {
            mx = cmd.x;
            my = cmd.y;
            px = cmd.x;
            py = cmd.y;
            hasSub = true;
          } else if (cmd.t === 'L') {
            if (hasSub) {
              segs.push({ x0: px, y0: py, x1: cmd.x, y1: cmd.y, lineWidth, lineCap, style: strokeStyle });
            }
            px = cmd.x;
            py = cmd.y;
          } else {
            if (hasSub && (Math.abs(px - mx) > 1e-9 || Math.abs(py - my) > 1e-9)) {
              segs.push({ x0: px, y0: py, x1: mx, y1: my, lineWidth, lineCap, style: strokeStyle });
            }
            px = mx;
            py = my;
          }
        }
      },
    } as unknown as CanvasRenderingContext2D;

    return { ctx, rects, segs, ellipses, polys, arcs };
  }

  const AUDIT_SIZES = [10, 12, 16, 24, 40, 48, 64] as const;
  const SWEEP_COUNT = 40;

  it('1F courtyard corridor: every non-continuous ornament clears doorway sill bands (0.14*size, 0.86*size) across 40 H/V coords x [10..64]px', () => {
    const p1 = FLOOR_THEMES[1].palette;
    const gutterStyle = withAlpha(p1.crackInk, 0.46);
    const mortarStyle = withAlpha(p1.crackInk, 0.76);
    const railStrongStyle = withAlpha(p1.wallTrimStrong, 0.32);
    const v1BevelStyle = withAlpha(p1.wallTrimStrong, 0.22);
    const v2BedStyle = withAlpha(p1.crackInk, 0.28);
    const v2LipStyle = withAlpha(p1.wallTrimSubtle, 0.42);
    const drainFillStyle = withAlpha(p1.abyssBg, 0.78);
    const mossDarkStyle = withAlpha(p1.accentDark, 0.18);
    const crackInkStyle = withAlpha(p1.crackInk, 0.64);
    const washRgb = hexToRgb(p1.floorWash);
    const washPrefix = `rgba(${washRgb.r}, ${washRgb.g}, ${washRgb.b},`;

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      let checkedMoss = 0;
      let checkedDrain = 0;
      let checkedCrack = 0;
      let checkedV2 = 0;

      for (const sz of AUDIT_SIZES) {
        const scale = sz / 48;
        const mortarW = Math.min(Math.max(1, 1.5 * scale), sz * 0.28);
        const halfMortar = mortarW * 0.5;
        const lipOff = Math.max(0.8, 0.9 * scale);
        const bevelV1LW = Math.max(0.75, 0.9 * scale);
        const bevelV1Off = Math.max(halfMortar + bevelV1LW * 0.5 + 0.15, lipOff);
        const doorLo = sz * 0.14;
        const doorHi = sz * 0.86;

        for (let i = 0; i < SWEEP_COUNT; i += 1) {
          const gx = horiz ? 4 + i : 3;
          const gy = horiz ? 3 : 4 + i;
          const rec = createExactAuditRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[1], gx, gy, 0, 0, sz, axis);

          for (const r of rec.rects) {
            const a0 = horiz ? r.x : r.y;
            const a1 = horiz ? r.x + r.w : r.y + r.h;
            const isContinuousSubstrate =
              r.style === p1.floorBase ||
              r.style === gutterStyle ||
              (r.style.startsWith(washPrefix) && (a0 <= 1e-6 || a1 >= sz - 1e-6));
            if (isContinuousSubstrate) continue;
            if (r.style === drainFillStyle) checkedDrain += 1;
            if (r.style === v2BedStyle) checkedV2 += 1;
            expect(a0, `1F ${axis} (${gx},${gy}) @${sz}px rect ${r.style} a0=${a0.toFixed(3)} > ${doorLo.toFixed(3)}`).toBeGreaterThan(doorLo);
            expect(a1, `1F ${axis} (${gx},${gy}) @${sz}px rect ${r.style} a1=${a1.toFixed(3)} < ${doorHi.toFixed(3)}`).toBeLessThan(doorHi);
          }

          for (const pl of rec.polys) {
            const axes = pl.points.map(([px, py]) => (horiz ? px : py));
            const aMin = Math.min(...axes);
            const aMax = Math.max(...axes);
            // Skip tile-seam corner half-notches stitched directly onto x=0 / x=sz.
            if (aMin <= 1e-6 || aMax >= sz - 1e-6) continue;
            expect(aMin, `1F ${axis} (${gx},${gy}) @${sz}px poly ${pl.style} aMin=${aMin.toFixed(3)} > ${doorLo.toFixed(3)}`).toBeGreaterThan(doorLo);
            expect(aMax, `1F ${axis} (${gx},${gy}) @${sz}px poly ${pl.style} aMax=${aMax.toFixed(3)} < ${doorHi.toFixed(3)}`).toBeLessThan(doorHi);
          }

          for (const s of rec.segs) {
            const rawMin = horiz ? Math.min(s.x0, s.x1) : Math.min(s.y0, s.y1);
            const rawMax = horiz ? Math.max(s.x0, s.x1) : Math.max(s.y0, s.y1);
            const isFullSpan = rawMin <= 1e-6 && rawMax >= sz - 1e-6;
            if (isFullSpan) continue;
            const isTrans = Math.abs(rawMax - rawMin) < 1e-6;
            // Skip leading tile-seam mortar (halfMortar) and leading tile-seam bevel (halfMortar + lipOff / bevelV1Off).
            const isLeadingTileSeamMortar = isTrans && s.style === mortarStyle && Math.abs(rawMin - halfMortar) < 1e-5;
            const isLeadingTileSeamBevel =
              isTrans &&
              ((s.style === railStrongStyle && Math.abs(rawMin - (halfMortar + lipOff)) < 1e-5) ||
                (s.style === v1BevelStyle && Math.abs(rawMin - (halfMortar + bevelV1Off)) < 1e-5));
            if (isLeadingTileSeamMortar || isLeadingTileSeamBevel) continue;

            if (s.style === crackInkStyle) checkedCrack += 1;
            if (s.style === v2LipStyle) checkedV2 += 1;
            const aMin = rawMin - s.lineWidth * 0.5;
            const aMax = rawMax + s.lineWidth * 0.5;
            expect(aMin, `1F ${axis} (${gx},${gy}) @${sz}px seg ${s.style} aMin=${aMin.toFixed(3)} > ${doorLo.toFixed(3)}`).toBeGreaterThan(doorLo);
            expect(aMax, `1F ${axis} (${gx},${gy}) @${sz}px seg ${s.style} aMax=${aMax.toFixed(3)} < ${doorHi.toFixed(3)}`).toBeLessThan(doorHi);
          }

          for (const e of rec.ellipses) {
            if (e.style === mossDarkStyle) checkedMoss += 1;
            const aMin = horiz ? e.cx - e.rx : e.cy - e.ry;
            const aMax = horiz ? e.cx + e.rx : e.cy + e.ry;
            expect(aMin, `1F ${axis} (${gx},${gy}) @${sz}px ellipse ${e.style} aMin=${aMin.toFixed(3)} > ${doorLo.toFixed(3)}`).toBeGreaterThan(doorLo);
            expect(aMax, `1F ${axis} (${gx},${gy}) @${sz}px ellipse ${e.style} aMax=${aMax.toFixed(3)} < ${doorHi.toFixed(3)}`).toBeLessThan(doorHi);
          }
        }
      }

      expect(checkedMoss, `1F ${axis} verified moss tufts`).toBeGreaterThan(0);
      expect(checkedDrain, `1F ${axis} verified drain notches`).toBeGreaterThan(0);
      expect(checkedCrack, `1F ${axis} verified hairline cracks`).toBeGreaterThan(0);
      expect(checkedV2, `1F ${axis} verified V2 key-stones`).toBeGreaterThan(0);
    }
  });

  it('3F seal court corridor: every non-continuous ornament clears doorway sill bands (0.14*size, 0.86*size) across 40 H/V coords x [10..64]px', () => {
    const p3 = FLOOR_THEMES[3].palette;
    const channelStyle = withAlpha(p3.crackInk, 0.48);
    const trackBedStyle = withAlpha(p3.crackInk, 0.38);
    const mortarStyle = withAlpha(p3.crackInk, 0.74);
    const curbJointStyle = withAlpha(p3.crackInk, 0.6);
    const bracketStyle = withAlpha(p3.wallTrimStrong, 0.26);
    const pinStyle = withAlpha(p3.accentMid, 0.32);
    const patinaDarkStyle = withAlpha(p3.accentDark, 0.4);
    const washRgb = hexToRgb(p3.floorWash);
    const washPrefix = `rgba(${washRgb.r}, ${washRgb.g}, ${washRgb.b},`;

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      let checkedBrackets = 0;
      let checkedPins = 0;
      let checkedCurbJoints = 0;
      let checkedPatina = 0;

      for (const sz of AUDIT_SIZES) {
        const scale = sz / 48;
        const mortarW = Math.max(1, 1.5 * scale);
        const halfMortar = mortarW * 0.5;
        const doorLo = sz * 0.14;
        const doorHi = sz * 0.86;

        for (let i = 0; i < SWEEP_COUNT; i += 1) {
          const gx = horiz ? 6 + i : 3;
          const gy = horiz ? 3 : 6 + i;
          const rec = createExactAuditRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, sz, axis);

          for (const r of rec.rects) {
            const a0 = horiz ? r.x : r.y;
            const a1 = horiz ? r.x + r.w : r.y + r.h;
            const isContinuousSubstrate =
              r.style === p3.floorBase ||
              r.style === channelStyle ||
              r.style === trackBedStyle ||
              (r.style.startsWith(washPrefix) && (a0 <= 1e-6 || a1 >= sz - 1e-6));
            if (isContinuousSubstrate) continue;
            if (r.style === pinStyle) checkedPins += 1;
            expect(a0, `3F ${axis} (${gx},${gy}) @${sz}px rect ${r.style} a0=${a0.toFixed(3)} > ${doorLo.toFixed(3)}`).toBeGreaterThan(doorLo);
            expect(a1, `3F ${axis} (${gx},${gy}) @${sz}px rect ${r.style} a1=${a1.toFixed(3)} < ${doorHi.toFixed(3)}`).toBeLessThan(doorHi);
          }

          for (const s of rec.segs) {
            const rawMin = horiz ? Math.min(s.x0, s.x1) : Math.min(s.y0, s.y1);
            const rawMax = horiz ? Math.max(s.x0, s.x1) : Math.max(s.y0, s.y1);
            if (rawMin <= 1e-6 && rawMax >= sz - 1e-6) continue;
            const isTrans = Math.abs(rawMax - rawMin) < 1e-6;
            if (isTrans && s.style === mortarStyle && Math.abs(rawMin - halfMortar) < 1e-5) continue;

            if (s.style === bracketStyle) checkedBrackets += 1;
            if (s.style === curbJointStyle) checkedCurbJoints += 1;
            const aMin = rawMin - s.lineWidth * 0.5;
            const aMax = rawMax + s.lineWidth * 0.5;
            expect(aMin, `3F ${axis} (${gx},${gy}) @${sz}px seg ${s.style} aMin=${aMin.toFixed(3)} > ${doorLo.toFixed(3)}`).toBeGreaterThan(doorLo);
            expect(aMax, `3F ${axis} (${gx},${gy}) @${sz}px seg ${s.style} aMax=${aMax.toFixed(3)} < ${doorHi.toFixed(3)}`).toBeLessThan(doorHi);
          }

          for (const e of rec.ellipses) {
            if (e.style === patinaDarkStyle) checkedPatina += 1;
            const aMin = horiz ? e.cx - e.rx : e.cy - e.ry;
            const aMax = horiz ? e.cx + e.rx : e.cy + e.ry;
            expect(aMin, `3F ${axis} (${gx},${gy}) @${sz}px ellipse ${e.style} aMin=${aMin.toFixed(3)} > ${doorLo.toFixed(3)}`).toBeGreaterThan(doorLo);
            expect(aMax, `3F ${axis} (${gx},${gy}) @${sz}px ellipse ${e.style} aMax=${aMax.toFixed(3)} < ${doorHi.toFixed(3)}`).toBeLessThan(doorHi);
          }
        }
      }

      expect(checkedBrackets, `3F ${axis} verified corner brackets`).toBeGreaterThan(0);
      expect(checkedPins, `3F ${axis} verified center pins`).toBeGreaterThan(0);
      expect(checkedCurbJoints, `3F ${axis} verified curbstone cross-joints`).toBeGreaterThan(0);
      expect(checkedPatina, `3F ${axis} verified patina flecks`).toBeGreaterThan(0);
    }
  });

  it('4F aqueduct corridor: every non-continuous ornament clears doorway sill bands (0.14*size, 0.86*size) across 40 H/V coords x [10..64]px', () => {
    const p4 = FLOOR_THEMES[4].palette;
    const troughStyle = withAlpha(p4.crackInk, 0.62);
    const mortarStyle = withAlpha(p4.crackInk, 0.78);
    const grateBarStyle = withAlpha(p4.wallTrimSubtle, 0.56);
    const weirWashStyle = withAlpha(p4.floorWash, 0.42);
    const collarWashStyle = withAlpha(p4.floorWash, 0.44);
    const weepFillStyle = withAlpha(p4.abyssBg, 0.82);
    const seepDarkStyle = withAlpha(p4.accentDark, 0.22);
    const crackInkStyle = withAlpha(p4.crackInk, 0.66);
    const catwalkWashStyles = new Set([withAlpha(p4.floorWash, 0.28), withAlpha(p4.floorWash, 0.56)]);

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      let checkedGrate = 0;
      let checkedWeir = 0;
      let checkedCollar = 0;
      let checkedWeep = 0;
      let checkedSeep = 0;
      let checkedCrack = 0;

      for (const sz of AUDIT_SIZES) {
        const scale = sz / 48;
        const mortarW = Math.min(Math.max(1, 1.5 * scale), sz * 0.28);
        const halfMortar = mortarW * 0.5;
        const doorLo = sz * 0.14;
        const doorHi = sz * 0.86;

        for (let i = 0; i < SWEEP_COUNT; i += 1) {
          const gx = horiz ? 6 + i : 3;
          const gy = horiz ? 3 : 6 + i;
          const rec = createExactAuditRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[4], gx, gy, 0, 0, sz, axis);

          for (const r of rec.rects) {
            const a0 = horiz ? r.x : r.y;
            const a1 = horiz ? r.x + r.w : r.y + r.h;
            const isFullFloorBase = r.style === p4.floorBase && a0 <= 1e-6 && a1 >= sz - 1e-6;
            const isContinuousSubstrate =
              isFullFloorBase ||
              r.style === troughStyle ||
              (catwalkWashStyles.has(r.style) && (a0 <= 1e-6 || a1 >= sz - 1e-6));
            if (isContinuousSubstrate) continue;
            if (r.style === weirWashStyle) checkedWeir += 1;
            if (r.style === collarWashStyle) checkedCollar += 1;
            if (r.style === weepFillStyle) checkedWeep += 1;
            expect(a0, `4F ${axis} (${gx},${gy}) @${sz}px rect ${r.style} a0=${a0.toFixed(3)} > ${doorLo.toFixed(3)}`).toBeGreaterThan(doorLo);
            expect(a1, `4F ${axis} (${gx},${gy}) @${sz}px rect ${r.style} a1=${a1.toFixed(3)} < ${doorHi.toFixed(3)}`).toBeLessThan(doorHi);
          }

          for (const s of rec.segs) {
            const rawMin = horiz ? Math.min(s.x0, s.x1) : Math.min(s.y0, s.y1);
            const rawMax = horiz ? Math.max(s.x0, s.x1) : Math.max(s.y0, s.y1);
            if (rawMin <= 1e-6 && rawMax >= sz - 1e-6) continue;
            const isTrans = Math.abs(rawMax - rawMin) < 1e-6;
            if (isTrans && s.style === mortarStyle && Math.abs(rawMin - halfMortar) < 1e-5) continue;

            if (s.style === grateBarStyle) checkedGrate += 1;
            if (s.style === crackInkStyle) checkedCrack += 1;
            const aMin = rawMin - s.lineWidth * 0.5;
            const aMax = rawMax + s.lineWidth * 0.5;
            expect(aMin, `4F ${axis} (${gx},${gy}) @${sz}px seg ${s.style} aMin=${aMin.toFixed(3)} > ${doorLo.toFixed(3)}`).toBeGreaterThan(doorLo);
            expect(aMax, `4F ${axis} (${gx},${gy}) @${sz}px seg ${s.style} aMax=${aMax.toFixed(3)} < ${doorHi.toFixed(3)}`).toBeLessThan(doorHi);
          }

          for (const e of rec.ellipses) {
            if (e.style === seepDarkStyle) checkedSeep += 1;
            const aMin = horiz ? e.cx - e.rx : e.cy - e.ry;
            const aMax = horiz ? e.cx + e.rx : e.cy + e.ry;
            expect(aMin, `4F ${axis} (${gx},${gy}) @${sz}px ellipse ${e.style} aMin=${aMin.toFixed(3)} > ${doorLo.toFixed(3)}`).toBeGreaterThan(doorLo);
            expect(aMax, `4F ${axis} (${gx},${gy}) @${sz}px ellipse ${e.style} aMax=${aMax.toFixed(3)} < ${doorHi.toFixed(3)}`).toBeLessThan(doorHi);
          }
        }
      }

      expect(checkedGrate, `4F ${axis} verified V0 grates`).toBeGreaterThan(0);
      expect(checkedWeir, `4F ${axis} verified V1 weir-baffles`).toBeGreaterThan(0);
      expect(checkedCollar, `4F ${axis} verified V2 collar plates`).toBeGreaterThan(0);
      expect(checkedWeep, `4F ${axis} verified weep-slots`).toBeGreaterThan(0);
      expect(checkedSeep, `4F ${axis} verified seepage`).toBeGreaterThan(0);
      expect(checkedCrack, `4F ${axis} verified hairline cracks`).toBeGreaterThan(0);
    }
  });

  it('5F bell gallery corridor: every non-continuous ornament clears doorway sill bands (0.14*size, 0.86*size) across 40 H/V coords x [10..64]px', () => {
    const p5 = FLOOR_THEMES[5].palette;
    const chamberStyle = withAlpha(p5.crackInk, 0.48);
    const railGrooveStyle = withAlpha(p5.crackInk, 0.72);
    const crackInkStyle = withAlpha(p5.crackInk, 0.54);
    const patinaDarkStyle = withAlpha(p5.crackInk, 0.28);
    const studCollarStyle = withAlpha(p5.crackInk, 0.5);
    const washRgb = hexToRgb(p5.floorWash);
    const washPrefix = `rgba(${washRgb.r}, ${washRgb.g}, ${washRgb.b},`;

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      let checkedBaffles = 0;
      let checkedFractures = 0;
      let checkedPatina = 0;
      let checkedCrescents = 0;
      let checkedStuds = 0;

      for (const sz of AUDIT_SIZES) {
        const doorLo = sz * 0.14;
        const doorHi = sz * 0.86;

        for (let i = 0; i < SWEEP_COUNT; i += 1) {
          const gx = horiz ? 6 + i : 3;
          const gy = horiz ? 3 : 6 + i;
          const rec = createExactAuditRecorder();
          drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[5], gx, gy, 0, 0, sz, axis);

          for (const r of rec.rects) {
            const a0 = horiz ? r.x : r.y;
            const a1 = horiz ? r.x + r.w : r.y + r.h;
            const isContinuousSubstrate =
              r.style === p5.floorBase ||
              r.style === chamberStyle ||
              (r.style.startsWith(washPrefix) && a0 <= 1e-6 && a1 >= sz - 1e-6);
            if (isContinuousSubstrate) continue;
            expect(a0, `5F ${axis} (${gx},${gy}) @${sz}px rect ${r.style} a0=${a0.toFixed(3)} > ${doorLo.toFixed(3)}`).toBeGreaterThan(doorLo);
            expect(a1, `5F ${axis} (${gx},${gy}) @${sz}px rect ${r.style} a1=${a1.toFixed(3)} < ${doorHi.toFixed(3)}`).toBeLessThan(doorHi);
          }

          for (const s of rec.segs) {
            const rawMin = horiz ? Math.min(s.x0, s.x1) : Math.min(s.y0, s.y1);
            const rawMax = horiz ? Math.max(s.x0, s.x1) : Math.max(s.y0, s.y1);
            if (rawMin <= 1e-6 && rawMax >= sz - 1e-6) continue;
            if (s.style === railGrooveStyle) checkedBaffles += 1;
            if (s.style === crackInkStyle) checkedFractures += 1;
            const aMin = rawMin - s.lineWidth * 0.5;
            const aMax = rawMax + s.lineWidth * 0.5;
            expect(aMin, `5F ${axis} (${gx},${gy}) @${sz}px seg ${s.style} aMin=${aMin.toFixed(3)} > ${doorLo.toFixed(3)}`).toBeGreaterThan(doorLo);
            expect(aMax, `5F ${axis} (${gx},${gy}) @${sz}px seg ${s.style} aMax=${aMax.toFixed(3)} < ${doorHi.toFixed(3)}`).toBeLessThan(doorHi);
          }

          for (const a of rec.arcs) {
            const centerAxis = horiz ? a.cx : a.cy;
            // Skip shared tile-edge standing-wave arcs centered at 0 or sz (continuous tile-to-tile acoustic waves).
            if (Math.abs(centerAxis) <= 1e-5 || Math.abs(centerAxis - sz) <= 1e-5) continue;
            checkedCrescents += 1;
            const endA = a.end < a.start ? a.end + Math.PI * 2 : a.end;
            const hw = a.lineWidth * 0.5;
            for (let step = 0; step <= 16; step += 1) {
              const theta = a.start + ((endA - a.start) * step) / 16;
              const coord = horiz ? a.cx + a.r * Math.cos(theta) : a.cy + a.r * Math.sin(theta);
              expect(coord - hw, `5F ${axis} (${gx},${gy}) @${sz}px center arc min > ${doorLo.toFixed(3)}`).toBeGreaterThan(doorLo);
              expect(coord + hw, `5F ${axis} (${gx},${gy}) @${sz}px center arc max < ${doorHi.toFixed(3)}`).toBeLessThan(doorHi);
            }
          }

          for (const pl of rec.polys) {
            if (pl.style === studCollarStyle) checkedStuds += 1;
            const axes = pl.points.map(([px, py]) => (horiz ? px : py));
            const aMin = Math.min(...axes);
            const aMax = Math.max(...axes);
            expect(aMin, `5F ${axis} (${gx},${gy}) @${sz}px poly ${pl.style} aMin=${aMin.toFixed(3)} > ${doorLo.toFixed(3)}`).toBeGreaterThan(doorLo);
            expect(aMax, `5F ${axis} (${gx},${gy}) @${sz}px poly ${pl.style} aMax=${aMax.toFixed(3)} < ${doorHi.toFixed(3)}`).toBeLessThan(doorHi);
          }

          for (const e of rec.ellipses) {
            if (e.style === patinaDarkStyle) checkedPatina += 1;
            const aMin = horiz ? e.cx - e.rx : e.cy - e.ry;
            const aMax = horiz ? e.cx + e.rx : e.cy + e.ry;
            expect(aMin, `5F ${axis} (${gx},${gy}) @${sz}px ellipse ${e.style} aMin=${aMin.toFixed(3)} > ${doorLo.toFixed(3)}`).toBeGreaterThan(doorLo);
            expect(aMax, `5F ${axis} (${gx},${gy}) @${sz}px ellipse ${e.style} aMax=${aMax.toFixed(3)} < ${doorHi.toFixed(3)}`).toBeLessThan(doorHi);
          }
        }
      }

      expect(checkedBaffles, `5F ${axis} verified sound-chamber baffles`).toBeGreaterThan(0);
      expect(checkedFractures, `5F ${axis} verified sound-chamber fractures`).toBeGreaterThan(0);
      expect(checkedPatina, `5F ${axis} verified sound-chamber patina`).toBeGreaterThan(0);
      expect(checkedCrescents, `5F ${axis} verified center crescents`).toBeGreaterThan(0);
      expect(checkedStuds, `5F ${axis} verified center tuning studs`).toBeGreaterThan(0);
    }
  });
});

// =============================================================================
// 20. Round 5.7 (Audit f76f8bf5 Finding #3 [P2]): 3F 镇碑古庭 (Seal Court)
//     Corridor 3-Variant Ceremonial Bronze-Seal Causeway, Upfront RNG,
//     Exact Bounds, Internal & Doorway Clearances, Luminance, CVD & Hygiene
// =============================================================================

describe('Round 5.7: 3F 镇碑古庭 corridor 3-variant ceremonial causeway', () => {
  interface PaintedSeg {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly style: string;
  }

  interface PaintedRect {
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly style: string;
  }

  interface PaintedEllipse {
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly style: string;
  }

  function createExact3FRecorder(): {
    readonly ctx: CanvasRenderingContext2D;
    readonly rects: PaintedRect[];
    readonly segs: PaintedSeg[];
    readonly ellipses: PaintedEllipse[];
    readonly styles: string[];
    readonly getCounts: () => { readonly fill: number; readonly fillRect: number; readonly strokeRect: number };
    readonly getSaveDepth: () => number;
  } {
    const rects: PaintedRect[] = [];
    const segs: PaintedSeg[] = [];
    const ellipses: PaintedEllipse[] = [];
    const styles: string[] = [];
    let fillCount = 0;
    let fillRectCount = 0;
    let strokeRectCount = 0;
    let saveDepth = 0;

    interface ExactFrame {
      fillStyle: string;
      strokeStyle: string;
      lineWidth: number;
      lineCap: CanvasLineCap;
      lineJoin: CanvasLineJoin;
      tx: number;
      ty: number;
      sx: number;
      sy: number;
    }
    const stack: ExactFrame[] = [];
    let fillStyle = '';
    let strokeStyle = '';
    let lineWidth = 1;
    let lineCap: CanvasLineCap = 'butt';
    let lineJoin: CanvasLineJoin = 'miter';
    let tx = 0;
    let ty = 0;
    let sx = 1;
    let sy = 1;

    let cmds: Array<
      | { readonly t: 'M'; readonly x: number; readonly y: number }
      | { readonly t: 'L'; readonly x: number; readonly y: number }
      | { readonly t: 'Z' }
    > = [];
    let pendingArcs: Array<{ readonly cx: number; readonly cy: number; readonly rx: number; readonly ry: number }> = [];

    const ctx = {
      get fillStyle() {
        return fillStyle;
      },
      set fillStyle(v: unknown) {
        fillStyle = typeof v === 'string' ? v : '';
      },
      get strokeStyle() {
        return strokeStyle;
      },
      set strokeStyle(v: unknown) {
        strokeStyle = typeof v === 'string' ? v : '';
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
      save(): void {
        saveDepth += 1;
        stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, tx, ty, sx, sy });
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
          tx = prev.tx;
          ty = prev.ty;
          sx = prev.sx;
          sy = prev.sy;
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
      beginPath(): void {
        cmds = [];
        pendingArcs = [];
      },
      closePath(): void {
        cmds.push({ t: 'Z' });
      },
      moveTo(px: number, py: number): void {
        cmds.push({ t: 'M', x: px * sx + tx, y: py * sy + ty });
      },
      lineTo(px: number, py: number): void {
        cmds.push({ t: 'L', x: px * sx + tx, y: py * sy + ty });
      },
      arc(cx: number, cy: number, r: number): void {
        pendingArcs.push({
          cx: cx * sx + tx,
          cy: cy * sy + ty,
          rx: Math.abs(r * sx),
          ry: Math.abs(r * sy),
        });
      },
      fillRect(rx: number, ry: number, rw: number, rh: number): void {
        fillRectCount += 1;
        styles.push(fillStyle);
        rects.push({ x: rx * sx + tx, y: ry * sy + ty, w: rw * sx, h: rh * sy, style: fillStyle });
      },
      strokeRect(rx: number, ry: number, rw: number, rh: number): void {
        strokeRectCount += 1;
        styles.push(strokeStyle);
        const x0 = rx * sx + tx;
        const y0 = ry * sy + ty;
        const x1 = (rx + rw) * sx + tx;
        const y1 = (ry + rh) * sy + ty;
        segs.push(
          { x0, y0, x1, y1: y0, lineWidth, lineCap, style: strokeStyle },
          { x0: x1, y0, x1, y1, lineWidth, lineCap, style: strokeStyle },
          { x0: x1, y0: y1, x1: x0, y1, lineWidth, lineCap, style: strokeStyle },
          { x0, y0: y1, x1: x0, y1: y0, lineWidth, lineCap, style: strokeStyle },
        );
      },
      fill(): void {
        fillCount += 1;
        styles.push(fillStyle);
        for (const a of pendingArcs) {
          ellipses.push({ cx: a.cx, cy: a.cy, rx: a.rx, ry: a.ry, style: fillStyle });
        }
      },
      stroke(): void {
        styles.push(strokeStyle);
        let mx = 0;
        let my = 0;
        let px = 0;
        let py = 0;
        let hasSub = false;
        for (const cmd of cmds) {
          if (cmd.t === 'M') {
            mx = cmd.x;
            my = cmd.y;
            px = cmd.x;
            py = cmd.y;
            hasSub = true;
          } else if (cmd.t === 'L') {
            if (hasSub) {
              segs.push({ x0: px, y0: py, x1: cmd.x, y1: cmd.y, lineWidth, lineCap, style: strokeStyle });
            }
            px = cmd.x;
            py = cmd.y;
          } else {
            if (hasSub && (Math.abs(px - mx) > 1e-9 || Math.abs(py - my) > 1e-9)) {
              segs.push({ x0: px, y0: py, x1: mx, y1: my, lineWidth, lineCap, style: strokeStyle });
            }
            px = mx;
            py = my;
          }
        }
      },
    } as unknown as CanvasRenderingContext2D;

    return {
      ctx,
      rects,
      segs,
      ellipses,
      styles,
      getCounts: () => ({ fill: fillCount, fillRect: fillRectCount, strokeRect: strokeRectCount }),
      getSaveDepth: () => saveDepth,
    };
  }

  function assertExact3FBounds(
    rec: ReturnType<typeof createExact3FRecorder>,
    ox: number,
    oy: number,
    sz: number,
    label: string,
  ): void {
    const eps = 1e-6;
    for (const r of rec.rects) {
      expect(r.w, `${label} rect w >= 0`).toBeGreaterThanOrEqual(0);
      expect(r.h, `${label} rect h >= 0`).toBeGreaterThanOrEqual(0);
      expect(r.x, `${label} rect x >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
      expect(r.x + r.w, `${label} rect x+w <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
      expect(r.y, `${label} rect y >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
      expect(r.y + r.h, `${label} rect y+h <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
    }
    for (const e of rec.ellipses) {
      expect(e.rx, `${label} ellipse rx >= 0`).toBeGreaterThanOrEqual(0);
      expect(e.ry, `${label} ellipse ry >= 0`).toBeGreaterThanOrEqual(0);
      expect(e.cx - e.rx, `${label} ellipse xMin >= ${ox}`).toBeGreaterThanOrEqual(ox - eps);
      expect(e.cx + e.rx, `${label} ellipse xMax <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + eps);
      expect(e.cy - e.ry, `${label} ellipse yMin >= ${oy}`).toBeGreaterThanOrEqual(oy - eps);
      expect(e.cy + e.ry, `${label} ellipse yMax <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + eps);
    }
    for (const s of rec.segs) {
      const dx = s.x1 - s.x0;
      const dy = s.y1 - s.y0;
      const len = Math.hypot(dx, dy);
      if (len <= 1e-9) continue;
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
        expect(px, `${label} seg ${s.style} px=${px.toFixed(3)} >= ${ox}`).toBeGreaterThanOrEqual(ox - 1e-4);
        expect(px, `${label} seg ${s.style} px=${px.toFixed(3)} <= ${ox + sz}`).toBeLessThanOrEqual(ox + sz + 1e-4);
        expect(py, `${label} seg ${s.style} py=${py.toFixed(3)} >= ${oy}`).toBeGreaterThanOrEqual(oy - 1e-4);
        expect(py, `${label} seg ${s.style} py=${py.toFixed(3)} <= ${oy + sz}`).toBeLessThanOrEqual(oy + sz + 1e-4);
      }
    }
  }

  function extractUniqueRgbaTokens3F(styles: readonly string[]): string[] {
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

  it('breaks period-2 ABAB central walkway (>=5 distinct pure-geometry signatures in 8-tile H&V runs inside [0.15..0.85]), exercises all 3 variants + staggered splits + micro-cracks + H/V RNG independence + zero 3F room regression', () => {
    const p3 = FLOOR_THEMES[3].palette;
    const size = 48;
    const channelStyle = withAlpha(p3.crackInk, 0.48);
    const trackBedStyle = withAlpha(p3.crackInk, 0.38);
    const mortarStyle = withAlpha(p3.crackInk, 0.74);
    const bronzeHiStyle = withAlpha(p3.wallTrimStrong, 0.28);
    const bronzeSubStyle = withAlpha(p3.wallTrimSubtle, 0.42);
    const curbJointStyle = withAlpha(p3.crackInk, 0.6);

    // Variant 0: Staggered twin slabs + inset bronze corner brackets
    const v0BracketStyle = withAlpha(p3.wallTrimStrong, 0.26);
    // Variant 1: 3-course ashlar plinth + quiet chiseled shoulder bevels
    const v1MidWashStyle = withAlpha(p3.floorWash, 0.38);
    const v1BevelStyle = withAlpha(p3.wallTrimSubtle, 0.32);
    // Variant 2: Recessed bronze seal-cartouche collar + bronze corner ticks + central seal stud
    const v2RunnerStyle = withAlpha(p3.floorWash, 0.28);
    const v2BedStyle = withAlpha(p3.crackInk, 0.52);
    const v2OutlineStyle = withAlpha(p3.crackInk, 0.56);
    const v2BevelStyle = withAlpha(p3.wallTrimSubtle, 0.3);
    const v2TickStyle = withAlpha(p3.accentMid, 0.22);
    const v2StudStyle = withAlpha(p3.accentMid, 0.32);
    // Weathering: outer-channel patina + walkway hairline micro-crack
    const patinaDarkStyle = withAlpha(p3.accentDark, 0.4);
    const crackInkStyle = withAlpha(p3.crackInk, 0.54);
    const crackLipStyle = withAlpha(p3.wallTrimSubtle, 0.22);

    const centralBandLo = size * 0.15 - 1e-4;
    const centralBandHi = size * 0.85 + 1e-4;

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      const centralPureSigs8 = new Set<string>();
      const v0SplitRatios24 = new Set<string>();
      let v0Count16 = 0;
      let v1Count16 = 0;
      let v2Count16 = 0;
      let crackCount16 = 0;
      let patinaCount16 = 0;

      for (let i = 0; i < 24; i += 1) {
        const gx = horiz ? 6 + i : 3;
        const gy = horiz ? 3 : 6 + i;
        const rec = createExact3FRecorder();
        const recRepeat = createExact3FRecorder();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, axis);
        drawThemedFloorSurface(recRepeat.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, axis);

        expect(rec.getSaveDepth()).toBe(0);
        expect(rec.ctx.lineCap).toBe('butt');
        expect(rec.ctx.lineJoin).toBe('miter');
        expect(rec.segs).toEqual(recRepeat.segs);
        expect(rec.rects).toEqual(recRepeat.rects);
        expect(rec.ellipses).toEqual(recRepeat.ellipses);
        expect(rec.getCounts().strokeRect, `3F ${axis} (${gx},${gy}) must emit 0 strokeRect`).toBe(0);
        expect(rec.getCounts().fill, `3F ${axis} (${gx},${gy}) fill() must equal patina ellipses`).toBe(rec.ellipses.length);
        assertExact3FBounds(rec, 0, 0, size, `3F ${axis} (${gx},${gy}) @48px`);

        // Strictly orthogonal segments across ALL variants & weathering.
        for (const s of rec.segs) {
          const isOrtho = Math.abs(s.x1 - s.x0) < 1e-6 || Math.abs(s.y1 - s.y0) < 1e-6;
          expect(isOrtho, `3F ${axis} (${gx},${gy}) seg ${s.style} must be strictly axis-aligned`).toBe(true);
        }

        // Continuous structural frame unbroken 0..size on every tile.
        const hasFullSpanSeg = (style: string, crossCoord: number): boolean =>
          rec.segs.some((s) =>
            horiz
              ? s.style === style && s.x0 === 0 && s.x1 === size && Math.abs(s.y0 - crossCoord) <= 0.15 && Math.abs(s.y1 - crossCoord) <= 0.15
              : s.style === style && s.y0 === 0 && s.y1 === size && Math.abs(s.x0 - crossCoord) <= 0.15 && Math.abs(s.x1 - crossCoord) <= 0.15,
          );
        expect(hasFullSpanSeg(mortarStyle, size * 0.15), `3F ${axis} unbroken 0.15 rail`).toBe(true);
        expect(hasFullSpanSeg(mortarStyle, size * 0.85), `3F ${axis} unbroken 0.85 rail`).toBe(true);
        expect(hasFullSpanSeg(mortarStyle, size * 0.42), `3F ${axis} unbroken 0.42 bronze track`).toBe(true);
        expect(hasFullSpanSeg(mortarStyle, size * 0.58), `3F ${axis} unbroken 0.58 bronze track`).toBe(true);
        expect(hasFullSpanSeg(bronzeHiStyle, size * 0.15 + 0.9), `3F ${axis} unbroken outer bronze highlight`).toBe(true);
        expect(hasFullSpanSeg(bronzeSubStyle, size * 0.85 - 0.9), `3F ${axis} unbroken outer bronze subtle`).toBe(true);
        expect(rec.rects.filter((r) => r.style === channelStyle).length, `3F ${axis} 2 outer basalt channels`).toBe(2);
        expect(rec.rects.filter((r) => r.style === trackBedStyle).length, `3F ${axis} 1 continuous track bed`).toBe(1);

        // Central walkway [0.15..0.85] pure-geometry signature (ignores styles & outer channels!)
        if (i < 8) {
          const centralGeomTokens: string[] = [];
          for (const s of rec.segs) {
            const cMin = horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1);
            const cMax = horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1);
            if (cMin >= centralBandLo && cMax <= centralBandHi) {
              centralGeomTokens.push(`S:${s.x0.toFixed(1)},${s.y0.toFixed(1)}-${s.x1.toFixed(1)},${s.y1.toFixed(1)}`);
            }
          }
          for (const r of rec.rects) {
            const c0 = horiz ? r.y : r.x;
            const c1 = horiz ? r.y + r.h : r.x + r.w;
            if (c0 >= centralBandLo && c1 <= centralBandHi) {
              centralGeomTokens.push(`R:${r.x.toFixed(1)},${r.y.toFixed(1)},${r.w.toFixed(1)},${r.h.toFixed(1)}`);
            }
          }
          centralPureSigs8.add(centralGeomTokens.sort().join('|'));
        }

        // Classify strictly 1 of 3 architectural causeway variants.
        const hasV0 = rec.segs.filter((s) => s.style === v0BracketStyle).length === 8;
        const hasV1 =
          rec.rects.some((r) => r.style === v1MidWashStyle) &&
          rec.segs.filter((s) => s.style === v1BevelStyle).length === 4;
        const hasV2 =
          rec.rects.some((r) => r.style === v2RunnerStyle) &&
          rec.rects.filter((r) => r.style === v2BedStyle).length === 3 &&
          rec.segs.filter((s) => s.style === v2OutlineStyle).length === 12 &&
          rec.segs.filter((s) => s.style === v2BevelStyle).length === 1 &&
          rec.segs.filter((s) => s.style === v2TickStyle).length === 4 &&
          rec.rects.filter((r) => r.style === v2StudStyle).length === 1;
        expect(Number(hasV0) + Number(hasV1) + Number(hasV2), `3F ${axis} (${gx},${gy}) must emit strictly 1 variant`).toBe(1);

        if (hasV0) {
          // Verify randomized staggered slab split in [0.36..0.64]*size (NOT hardcoded 0.5*size!).
          const splitSeg = rec.segs.find((s) => {
            if (s.style !== mortarStyle) return false;
            const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6;
            const aPos = horiz ? s.x0 : s.y0;
            const cMin = horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1);
            const cMax = horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1);
            return isTrans && aPos > size * 0.2 && Math.abs(cMin - size * 0.15) < 0.05 && Math.abs(cMax - size * 0.85) < 0.05;
          });
          expect(splitSeg, `3F ${axis} (${gx},${gy}) V0 staggered split joint`).toBeDefined();
          if (splitSeg !== undefined) {
            const ratio = (horiz ? splitSeg.x0 : splitSeg.y0) / size;
            expect(ratio, `3F V0 split ratio in [0.36..0.64]`).toBeGreaterThanOrEqual(0.359);
            expect(ratio, `3F V0 split ratio in [0.36..0.64]`).toBeLessThanOrEqual(0.641);
            v0SplitRatios24.add(ratio.toFixed(3));
          }
          if (i < 16) v0Count16 += 1;
        } else if (hasV1) {
          // Verify 4 transverse ashlar joints across [0.15..0.42] & [0.58..0.85], NEVER cutting central track [0.42..0.58].
          const ashlarJoints = rec.segs.filter((s) => {
            if (s.style !== mortarStyle) return false;
            const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6;
            const aPos = horiz ? s.x0 : s.y0;
            const cMin = horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1);
            const cMax = horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1);
            return isTrans && aPos > size * 0.2 && cMin >= size * 0.15 - 0.05 && cMax <= size * 0.85 + 0.05;
          });
          expect(ashlarJoints.length, `3F ${axis} (${gx},${gy}) V1 must emit 4 split ashlar joints`).toBe(4);
          for (const aj of ashlarJoints) {
            const cMin = horiz ? Math.min(aj.y0, aj.y1) : Math.min(aj.x0, aj.x1);
            const cMax = horiz ? Math.max(aj.y0, aj.y1) : Math.max(aj.x0, aj.x1);
            const inUpper = Math.abs(cMin - size * 0.15) < 0.05 && Math.abs(cMax - size * 0.42) < 0.05;
            const inLower = Math.abs(cMin - size * 0.58) < 0.05 && Math.abs(cMax - size * 0.85) < 0.05;
            expect(inUpper || inLower, `3F V1 ashlar joint must stay clear of central bronze track [0.42..0.58]`).toBe(true);
            const ratio = (horiz ? aj.x0 : aj.y0) / size;
            expect((ratio >= 0.279 && ratio <= 0.361) || (ratio >= 0.639 && ratio <= 0.721), `3F V1 course ratio=${ratio.toFixed(3)}`).toBe(true);
          }
          if (i < 16) v1Count16 += 1;
        } else {
          // Verify V2 recessed seal-cartouche bed (3 strictly disjoint rects), outline, ticks & central stud inside [0.24..0.76] & stud inside [0.42..0.58].
          const bedRects = rec.rects.filter((r) => r.style === v2BedStyle);
          expect(bedRects.length, `3F ${axis} (${gx},${gy}) V2 must emit 3 disjoint bed rects`).toBe(3);
          for (const br of bedRects) {
            expect(br.x).toBeGreaterThanOrEqual(size * 0.24 - 1e-4);
            expect(br.x + br.w).toBeLessThanOrEqual(size * 0.76 + 1e-4);
            expect(br.y).toBeGreaterThanOrEqual(size * 0.24 - 1e-4);
            expect(br.y + br.h).toBeLessThanOrEqual(size * 0.76 + 1e-4);
          }
          for (let p = 0; p < bedRects.length; p++) {
            const a = bedRects[p];
            if (a === undefined) continue;
            for (let q = p + 1; q < bedRects.length; q++) {
              const b = bedRects[q];
              if (b === undefined) continue;
              const overlapX = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
              const overlapY = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
              expect(
                overlapX <= 1e-6 || overlapY <= 1e-6,
                `3F ${axis} (${gx},${gy}) V2 bed rects (${p},${q}) must be strictly disjoint (overlapX=${overlapX}, overlapY=${overlapY})`,
              ).toBe(true);
            }
          }
          const studRect = rec.rects.find((r) => r.style === v2StudStyle);
          expect(studRect).toBeDefined();
          if (studRect !== undefined) {
            expect(studRect.x).toBeGreaterThanOrEqual(size * 0.42);
            expect(studRect.x + studRect.w).toBeLessThanOrEqual(size * 0.58);
            expect(studRect.y).toBeGreaterThanOrEqual(size * 0.42);
            expect(studRect.y + studRect.h).toBeLessThanOrEqual(size * 0.58);
          }
          if (i < 16) v2Count16 += 1;
        }

        // Hairline micro-crack checks (strictly inside [0.16..0.84], paired ink + lip).
        const crackInkSegs = rec.segs.filter((s) => s.style === crackInkStyle);
        const crackLipSegs = rec.segs.filter((s) => s.style === crackLipStyle);
        expect(crackInkSegs.length).toBe(crackLipSegs.length);
        if (crackInkSegs.length > 0) {
          expect(crackInkSegs.length).toBe(3);
          for (const cs of [...crackInkSegs, ...crackLipSegs]) {
            const hw = cs.lineWidth * 0.5;
            expect(Math.min(cs.x0, cs.x1) - hw).toBeGreaterThanOrEqual(size * 0.16 - 1e-4);
            expect(Math.max(cs.x0, cs.x1) + hw).toBeLessThanOrEqual(size * 0.84 + 1e-4);
            expect(Math.min(cs.y0, cs.y1) - hw).toBeGreaterThanOrEqual(size * 0.16 - 1e-4);
            expect(Math.max(cs.y0, cs.y1) + hw).toBeLessThanOrEqual(size * 0.84 + 1e-4);
          }
          if (i < 16) crackCount16 += 1;
        }
        if (i < 16 && rec.ellipses.some((e) => e.style === patinaDarkStyle)) {
          patinaCount16 += 1;
        }
      }

      // Breaks period-2 ABAB in the lit central walkway [0.15..0.85] decisively!
      expect(
        centralPureSigs8.size,
        `3F ${axis} 8-tile central walkway [0.15..0.85] must yield >= 5 distinct pure-geometry signatures (got ${centralPureSigs8.size})`,
      ).toBeGreaterThanOrEqual(5);
      expect(v0SplitRatios24.size, `3F ${axis} V0 staggered slab splits must not be locked to 0.5`).toBeGreaterThanOrEqual(3);
      expect(
        Array.from(v0SplitRatios24).some((r) => Math.abs(Number(r) - 0.5) > 0.02),
        `3F ${axis} V0 split must diverge from 0.5`,
      ).toBe(true);
      expect(v0Count16, `3F ${axis} 16-tile run exercises Variant 0`).toBeGreaterThanOrEqual(2);
      expect(v1Count16, `3F ${axis} 16-tile run exercises Variant 1`).toBeGreaterThanOrEqual(2);
      expect(v2Count16, `3F ${axis} 16-tile run exercises Variant 2`).toBeGreaterThanOrEqual(2);
      expect(crackCount16, `3F ${axis} 16-tile run exercises hairline micro-crack`).toBeGreaterThanOrEqual(2);
      expect(patinaCount16, `3F ${axis} 16-tile run exercises outer-channel patina`).toBeGreaterThanOrEqual(2);
    }

    // H vs V RNG independence at identical (gridX, gridY) coordinates.
    let variantDiffCount = 0;
    let curbJointDiffCount = 0;
    for (let i = 0; i < 16; i += 1) {
      const gx = 6 + i;
      const gy = 3;
      const hRec = createExact3FRecorder();
      const vRec = createExact3FRecorder();
      drawThemedFloorSurface(hRec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, 'horizontal');
      drawThemedFloorSurface(vRec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, 'vertical');

      const tagOf = (styles: readonly string[]): number =>
        styles.includes(v1MidWashStyle) ? 1 : styles.includes(v2RunnerStyle) ? 2 : 0;
      if (tagOf(hRec.styles) !== tagOf(vRec.styles)) variantDiffCount += 1;

      const hCurbA = hRec.segs.find(
        (s) => s.style === curbJointStyle && Math.abs(s.x0 - s.x1) < 1e-6 && Math.max(s.y0, s.y1) <= size * 0.14 + 1e-4,
      );
      const vCurbA = vRec.segs.find(
        (s) => s.style === curbJointStyle && Math.abs(s.y0 - s.y1) < 1e-6 && Math.max(s.x0, s.x1) <= size * 0.14 + 1e-4,
      );
      if (hCurbA !== undefined && vCurbA !== undefined && Math.abs(hCurbA.x0 - vCurbA.y0) > 0.2) {
        curbJointDiffCount += 1;
      }
    }
    expect(variantDiffCount, '3F H vs V independent variant choices at identical (gx,gy)').toBeGreaterThanOrEqual(4);
    expect(curbJointDiffCount, '3F H vs V independent curb-joint positions at identical (gx,gy)').toBeGreaterThanOrEqual(12);

    // Exact H/V transpose symmetry on structural frame & Variant 2 medallion collar geometry.
    let foundHV2: ReturnType<typeof createExact3FRecorder> | null = null;
    let foundVV2: ReturnType<typeof createExact3FRecorder> | null = null;
    for (let i = 0; i < 40 && (foundHV2 === null || foundVV2 === null); i += 1) {
      if (foundHV2 === null) {
        const rec = createExact3FRecorder();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], 6 + i, 3, 0, 0, size, 'horizontal');
        if (rec.styles.includes(v2OutlineStyle)) foundHV2 = rec;
      }
      if (foundVV2 === null) {
        const rec = createExact3FRecorder();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], 3, 6 + i, 0, 0, size, 'vertical');
        if (rec.styles.includes(v2OutlineStyle)) foundVV2 = rec;
      }
    }
    expect(foundHV2).not.toBeNull();
    expect(foundVV2).not.toBeNull();
    if (foundHV2 !== null && foundVV2 !== null) {
      const transposeSegSet = (segs: readonly PaintedSeg[], style: string, swap: boolean): string[] =>
        segs
          .filter((s) => s.style === style)
          .map((s) => {
            const p0x = swap ? s.y0 : s.x0;
            const p0y = swap ? s.x0 : s.y0;
            const p1x = swap ? s.y1 : s.x1;
            const p1y = swap ? s.x1 : s.y1;
            return `${p0x.toFixed(3)},${p0y.toFixed(3)}-${p1x.toFixed(3)},${p1y.toFixed(3)}`;
          })
          .sort();
      expect(transposeSegSet(foundHV2.segs, v2OutlineStyle, false)).toEqual(
        transposeSegSet(foundVV2.segs, v2OutlineStyle, true),
      );
      expect(transposeSegSet(foundHV2.segs, v2TickStyle, false)).toEqual(
        transposeSegSet(foundVV2.segs, v2TickStyle, true),
      );
      expect(transposeSegSet(foundHV2.segs, v2BevelStyle, false)).toEqual(
        transposeSegSet(foundVV2.segs, v2BevelStyle, true),
      );
    }

    // Zero 3F room regression & zero corridor-only style bleed into 3F rooms.
    const corridorOnlyStyles = [channelStyle, trackBedStyle, mortarStyle, bronzeHiStyle, bronzeSubStyle, curbJointStyle] as const;
    for (let gy = 0; gy < 6; gy += 1) {
      for (let gx = 0; gx < 6; gx += 1) {
        const omitted = createRecordingCtx();
        const explicit = createRecordingCtx();
        drawThemedFloorSurface(omitted.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size);
        drawThemedFloorSurface(explicit.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, size, 'none');
        expect(omitted.ops).toEqual(explicit.ops);
        for (const cs of corridorOnlyStyles) {
          expect(explicit.styles.includes(cs), `3F room (${gx},${gy}) must not bleed ${cs}`).toBe(false);
        }
      }
    }
  });

  it('enforces exact bounds across [6,8,10,12,15,16,24,40,48,64] & origins [0,0],[48,96],[-96,-144], clean <16px LOD, upfront cross-size RNG invariance, doorway sill clearance & positive internal stroke clearances', () => {
    const p3 = FLOOR_THEMES[3].palette;
    const mortarStyle = withAlpha(p3.crackInk, 0.74);
    const bronzeHiStyle = withAlpha(p3.wallTrimStrong, 0.28);
    const bronzeSubStyle = withAlpha(p3.wallTrimSubtle, 0.42);
    const channelStyle = withAlpha(p3.crackInk, 0.48);
    const trackBedStyle = withAlpha(p3.crackInk, 0.38);
    const v0BracketStyle = withAlpha(p3.wallTrimStrong, 0.26);
    const v1MidWashStyle = withAlpha(p3.floorWash, 0.38);
    const v1BevelStyle = withAlpha(p3.wallTrimSubtle, 0.32);
    const v2RunnerStyle = withAlpha(p3.floorWash, 0.28);
    const v2BedStyle = withAlpha(p3.crackInk, 0.52);
    const v2OutlineStyle = withAlpha(p3.crackInk, 0.56);
    const v2BevelStyle = withAlpha(p3.wallTrimSubtle, 0.3);
    const v2TickStyle = withAlpha(p3.accentMid, 0.22);
    const v2StudStyle = withAlpha(p3.accentMid, 0.32);
    const patinaDarkStyle = withAlpha(p3.accentDark, 0.4);
    const crackInkStyle = withAlpha(p3.crackInk, 0.54);
    const crackLipStyle = withAlpha(p3.wallTrimSubtle, 0.22);
    const washRgb = hexToRgb(p3.floorWash);
    const washPrefix = `rgba(${washRgb.r}, ${washRgb.g}, ${washRgb.b},`;

    const sub16GatedStyles = [
      v0BracketStyle,
      v1MidWashStyle,
      v1BevelStyle,
      v2RunnerStyle,
      v2BedStyle,
      v2OutlineStyle,
      v2BevelStyle,
      v2StudStyle,
      crackInkStyle,
      crackLipStyle,
    ] as const;

    for (const axis of ['horizontal', 'vertical'] as const) {
      const horiz = axis === 'horizontal';
      const pickedCoords: Array<readonly [number, number]> = [];
      let foundV0Plain = false;
      let foundV0Crack = false;
      let foundV1Crack = false;
      let foundV2Crack = false;
      let foundPatina2 = false;
      let foundPatina3 = false;

      for (let i = 0; i < 80; i += 1) {
        const gx = horiz ? 6 + i : 3;
        const gy = horiz ? 3 : 6 + i;
        const rec = createExact3FRecorder();
        drawThemedFloorSurface(rec.ctx, FLOOR_THEMES[3], gx, gy, 0, 0, 48, axis);
        const isV0 = rec.styles.includes(v0BracketStyle);
        const isV1 = rec.styles.includes(v1MidWashStyle);
        const isV2 = rec.styles.includes(v2RunnerStyle);
        const hasCrack = rec.styles.includes(crackInkStyle);
        const patCnt = rec.ellipses.length;

        const want =
          (!foundV0Plain && isV0 && !hasCrack) ||
          (!foundV0Crack && isV0 && hasCrack) ||
          (!foundV1Crack && isV1 && hasCrack) ||
          (!foundV2Crack && isV2 && hasCrack) ||
          (!foundPatina2 && patCnt === 2) ||
          (!foundPatina3 && patCnt === 3);
        if (want) {
          pickedCoords.push([gx, gy]);
          if (isV0 && !hasCrack) foundV0Plain = true;
          if (isV0 && hasCrack) foundV0Crack = true;
          if (isV1 && hasCrack) foundV1Crack = true;
          if (isV2 && hasCrack) foundV2Crack = true;
          if (patCnt === 2) foundPatina2 = true;
          if (patCnt === 3) foundPatina3 = true;
        }
      }

      expect(
        foundV0Plain && foundV0Crack && foundV1Crack && foundV2Crack && foundPatina2 && foundPatina3,
        `3F ${axis} must cover V0/V1/V2 + cracks + 2/3-fleck patina`,
      ).toBe(true);
      pickedCoords.push([-5, -9]);

      const featureFlagsByCoord = new Map<string, string>();
      const patinaCountByCoord = new Map<string, number>();
      const v0SplitByCoord = new Map<string, number>();

      for (const sz of [6, 8, 10, 12, 15, 16, 24, 40, 48, 64] as const) {
        const scale = sz / 48;
        const mortarW = Math.min(Math.max(1, 1.5 * scale), sz * 0.28);
        const halfMortar = mortarW * 0.5;
        const doorLo = sz * 0.14;
        const doorHi = sz * 0.86;

        for (const [ox, oy] of [
          [0, 0],
          [48, 96],
          [-96, -144],
        ] as const) {
          for (const [gx, gy] of pickedCoords) {
            const recA = createExact3FRecorder();
            const recB = createExact3FRecorder();
            recA.ctx.lineCap = 'round';
            recA.ctx.lineJoin = 'bevel';
            recB.ctx.lineCap = 'square';
            recB.ctx.lineJoin = 'round';
            drawThemedFloorSurface(recA.ctx, FLOOR_THEMES[3], gx, gy, ox, oy, sz, axis);
            drawThemedFloorSurface(recB.ctx, FLOOR_THEMES[3], gx, gy, ox, oy, sz, axis);

            expect(recA.getSaveDepth()).toBe(0);
            expect(recA.ctx.lineCap).toBe('butt');
            expect(recA.ctx.lineJoin).toBe('miter');
            expect(recA.segs, `3F ${axis} @${sz}px (${gx},${gy}) polluted lineCap/lineJoin parity`).toEqual(recB.segs);
            expect(recA.rects).toEqual(recB.rects);
            expect(recA.ellipses).toEqual(recB.ellipses);
            assertExact3FBounds(recA, ox, oy, sz, `3F ${axis} @${sz}px (${gx},${gy})@(${ox},${oy})`);

            if (ox !== 0 || oy !== 0) continue;
            const key = `${gx},${gy}`;

            // Strict <16px LOD gating & upfront cross-size RNG invariance.
            if (sz < 10) {
              expect(recA.ellipses.length, `3F ${axis} @${sz}px omits patina < 10px`).toBe(0);
            } else {
              const prevPat = patinaCountByCoord.get(key);
              if (prevPat === undefined) patinaCountByCoord.set(key, recA.ellipses.length);
              else expect(recA.ellipses.length, `3F ${axis} (${key}) zero cross-size patina RNG drift @${sz}px`).toBe(prevPat);
            }

            if (sz < 16) {
              for (const gs of sub16GatedStyles) {
                expect(recA.styles.includes(gs), `3F ${axis} @${sz}px gates ${gs} at >= 16px`).toBe(false);
              }
              expect(recA.segs.some((s) => s.style === v2TickStyle), `3F ${axis} @${sz}px omits V2 ticks < 16px`).toBe(false);
            } else {
              const sig = [
                recA.styles.includes(v0BracketStyle) ? '0' : '',
                recA.styles.includes(v1MidWashStyle) ? '1' : '',
                recA.styles.includes(v2RunnerStyle) ? '2' : '',
                recA.ellipses.some((e) => e.style === patinaDarkStyle) ? 'P' : '',
                recA.styles.includes(crackInkStyle) ? 'K' : '',
              ].join('');
              const prevSig = featureFlagsByCoord.get(key);
              if (prevSig === undefined) featureFlagsByCoord.set(key, sig);
              else expect(sig, `3F ${axis} (${key}) zero cross-size feature RNG drift @${sz}px`).toBe(prevSig);
            }

            // V0 split ratio invariance across ALL sizes [6..64] (all 10 sizes for V0 tiles, [6..15] fallback for V1/V2).
            const v0SplitSeg = recA.segs.find((s) => {
              if (s.style !== mortarStyle) return false;
              const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6;
              const aPos = horiz ? s.x0 : s.y0;
              const cMin = horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1);
              const cMax = horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1);
              return isTrans && aPos > sz * 0.2 && Math.abs(cMin - sz * 0.15) < 0.05 && Math.abs(cMax - sz * 0.85) < 0.05;
            });
            if (v0SplitSeg !== undefined) {
              const ratio = (horiz ? v0SplitSeg.x0 : v0SplitSeg.y0) / sz;
              const prevRatio = v0SplitByCoord.get(key);
              if (prevRatio === undefined) v0SplitByCoord.set(key, ratio);
              else expect(ratio, `3F ${axis} (${key}) V0 split ratio invariant @${sz}px`).toBeCloseTo(prevRatio, 6);
            }

            // Doorway sill band clearance (0.14*sz, 0.86*sz) across [10, 12, 16, 24, 40, 48, 64]px!
            if (sz >= 10) {
              for (const r of recA.rects) {
                const a0 = horiz ? r.x : r.y;
                const a1 = horiz ? r.x + r.w : r.y + r.h;
                const isContinuous =
                  r.style === p3.floorBase ||
                  r.style === channelStyle ||
                  r.style === trackBedStyle ||
                  (r.style.startsWith(washPrefix) && (a0 <= 1e-6 || a1 >= sz - 1e-6));
                if (isContinuous) continue;
                expect(a0, `3F ${axis} (${key}) @${sz}px rect ${r.style} clears 0.14 doorway`).toBeGreaterThan(doorLo);
                expect(a1, `3F ${axis} (${key}) @${sz}px rect ${r.style} clears 0.86 doorway`).toBeLessThan(doorHi);
              }
              for (const s of recA.segs) {
                const rawMin = horiz ? Math.min(s.x0, s.x1) : Math.min(s.y0, s.y1);
                const rawMax = horiz ? Math.max(s.x0, s.x1) : Math.max(s.y0, s.y1);
                if (rawMin <= 1e-6 && rawMax >= sz - 1e-6) continue;
                const isTrans = Math.abs(rawMax - rawMin) < 1e-6;
                if (isTrans && s.style === mortarStyle && Math.abs(rawMin - halfMortar) < 1e-5) continue;
                expect(rawMin - s.lineWidth * 0.5, `3F ${axis} (${key}) @${sz}px seg ${s.style} clears 0.14 doorway`).toBeGreaterThan(doorLo);
                expect(rawMax + s.lineWidth * 0.5, `3F ${axis} (${key}) @${sz}px seg ${s.style} clears 0.86 doorway`).toBeLessThan(doorHi);
              }
              for (const e of recA.ellipses) {
                const aMin = horiz ? e.cx - e.rx : e.cy - e.ry;
                const aMax = horiz ? e.cx + e.rx : e.cy + e.ry;
                expect(aMin, `3F ${axis} (${key}) @${sz}px patina clears 0.14 doorway`).toBeGreaterThan(doorLo);
                expect(aMax, `3F ${axis} (${key}) @${sz}px patina clears 0.86 doorway`).toBeLessThan(doorHi);
              }
            }

            // Positive internal painted clearances across [16, 24, 40, 48, 64]px (ZERO stroke collisions!).
            if (sz >= 16) {
              const outerHiBevel = recA.segs.find(
                (s) => s.style === bronzeHiStyle && (horiz ? s.y0 < sz * 0.4 : s.x0 < sz * 0.4),
              );
              const trackSubBevel = recA.segs.find(
                (s) => s.style === bronzeSubStyle && (horiz ? s.y0 < sz * 0.5 : s.x0 < sz * 0.5),
              );
              const trackHiBevel = recA.segs.find(
                (s) => s.style === bronzeHiStyle && (horiz ? s.y0 > sz * 0.5 : s.x0 > sz * 0.5),
              );
              const outerSubBevel = recA.segs.find(
                (s) => s.style === bronzeSubStyle && (horiz ? s.y0 > sz * 0.6 : s.x0 > sz * 0.6),
              );
              expect(outerHiBevel).toBeDefined();
              expect(trackSubBevel).toBeDefined();
              expect(trackHiBevel).toBeDefined();
              expect(outerSubBevel).toBeDefined();

              const upLo = (horiz ? outerHiBevel?.y0 ?? 0 : outerHiBevel?.x0 ?? 0) + (outerHiBevel?.lineWidth ?? 0) * 0.5;
              const upHi = (horiz ? trackSubBevel?.y0 ?? 0 : trackSubBevel?.x0 ?? 0) - (trackSubBevel?.lineWidth ?? 0) * 0.5;
              const loLo = (horiz ? trackHiBevel?.y0 ?? 0 : trackHiBevel?.x0 ?? 0) + (trackHiBevel?.lineWidth ?? 0) * 0.5;
              const loHi = (horiz ? outerSubBevel?.y0 ?? 0 : outerSubBevel?.x0 ?? 0) - (outerSubBevel?.lineWidth ?? 0) * 0.5;

              // Variant 0 bracket clearances: clear outer bevel, track bevel & staggered split joint.
              if (recA.styles.includes(v0BracketStyle) && v0SplitSeg !== undefined) {
                const splitA = horiz ? v0SplitSeg.x0 : v0SplitSeg.y0;
                const brackets = recA.segs.filter((s) => s.style === v0BracketStyle);
                expect(brackets.length).toBe(8);
                for (const b of brackets) {
                  const bA0 = horiz ? Math.min(b.x0, b.x1) : Math.min(b.y0, b.y1);
                  const bA1 = horiz ? Math.max(b.x0, b.x1) : Math.max(b.y0, b.y1);
                  const bC0 = horiz ? Math.min(b.y0, b.y1) : Math.min(b.x0, b.x1);
                  const bC1 = horiz ? Math.max(b.y0, b.y1) : Math.max(b.x0, b.x1);
                  const hw = b.lineWidth * 0.5;
                  if (bC0 < sz * 0.5) {
                    expect(bC0 - hw - upLo, `3F V0 @${sz}px bracket clears upper outer bevel`).toBeGreaterThan(0.1);
                    expect(upHi - (bC1 + hw), `3F V0 @${sz}px bracket clears upper track bevel`).toBeGreaterThan(0.1);
                  } else {
                    expect(bC0 - hw - loLo, `3F V0 @${sz}px bracket clears lower track bevel`).toBeGreaterThan(0.1);
                    expect(loHi - (bC1 + hw), `3F V0 @${sz}px bracket clears lower outer bevel`).toBeGreaterThan(0.1);
                  }
                  if (bA1 < splitA) {
                    expect(splitA - halfMortar - (bA1 + hw), `3F V0 @${sz}px left bracket clears splitPos`).toBeGreaterThan(0.2);
                  } else {
                    expect(bA0 - hw - (splitA + halfMortar), `3F V0 @${sz}px right bracket clears splitPos`).toBeGreaterThan(0.2);
                  }
                }
              }

              // Variant 1 chiseled shoulder bevels clear rails, track & course mortar joints by > 0.2px!
              if (recA.styles.includes(v1BevelStyle)) {
                const v1Bevels = recA.segs.filter((s) => s.style === v1BevelStyle);
                expect(v1Bevels.length).toBe(4);
                const courseAxes = Array.from(
                  new Set(
                    recA.segs
                      .filter((s) => {
                        if (s.style !== mortarStyle) return false;
                        const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6;
                        const aPos = horiz ? s.x0 : s.y0;
                        const cMin = horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1);
                        const cMax = horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1);
                        return isTrans && aPos > sz * 0.2 && cMin >= sz * 0.15 - 0.05 && cMax <= sz * 0.85 + 0.05;
                      })
                      .map((s) => (horiz ? s.x0 : s.y0)),
                  ),
                ).sort((a, b) => a - b);
                expect(courseAxes.length).toBe(2);
                for (const bv of v1Bevels) {
                  const bvA = horiz ? bv.x0 : bv.y0;
                  const bvC0 = horiz ? Math.min(bv.y0, bv.y1) : Math.min(bv.x0, bv.x1);
                  const bvC1 = horiz ? Math.max(bv.y0, bv.y1) : Math.max(bv.x0, bv.x1);
                  const hw = bv.lineWidth * 0.5;
                  if (bvC0 < sz * 0.5) {
                    expect(bvC0 - upLo, `3F V1 @${sz}px upper bevel clears outer rail bevel > 0.2px`).toBeGreaterThan(0.2);
                    expect(upHi - bvC1, `3F V1 @${sz}px upper bevel clears inner track bevel > 0.2px`).toBeGreaterThan(0.2);
                  } else {
                    expect(bvC0 - loLo, `3F V1 @${sz}px lower bevel clears inner track bevel > 0.2px`).toBeGreaterThan(0.2);
                    expect(loHi - bvC1, `3F V1 @${sz}px lower bevel clears outer rail bevel > 0.2px`).toBeGreaterThan(0.2);
                  }
                  for (const ca of courseAxes) {
                    expect(Math.abs(bvA - ca) - halfMortar - hw, `3F V1 @${sz}px bevel clears course mortar > 0.2px`).toBeGreaterThan(0.2);
                  }
                }
              }

              // Variant 2 cartouche outline, indent ledges, inner bevel & bronze corner ticks clear outer rails, track & each other > 0.2px!
              if (recA.styles.includes(v2OutlineStyle)) {
                const outlineSegs = recA.segs.filter((s) => s.style === v2OutlineStyle);
                const tickSegs = recA.segs.filter((s) => s.style === v2TickStyle);
                const bevelSeg = recA.segs.find((s) => s.style === v2BevelStyle);
                expect(outlineSegs.length).toBe(12);
                expect(tickSegs.length).toBe(4);
                expect(bevelSeg).toBeDefined();

                let cartC0 = Infinity;
                let cartC1 = -Infinity;
                let cartA0 = Infinity;
                let cartA1 = -Infinity;
                let outHW = 0;
                for (const os of outlineSegs) {
                  const c0 = horiz ? Math.min(os.y0, os.y1) : Math.min(os.x0, os.x1);
                  const c1 = horiz ? Math.max(os.y0, os.y1) : Math.max(os.x0, os.x1);
                  const a0 = horiz ? Math.min(os.x0, os.x1) : Math.min(os.y0, os.y1);
                  const a1 = horiz ? Math.max(os.x0, os.x1) : Math.max(os.y0, os.y1);
                  cartC0 = Math.min(cartC0, c0);
                  cartC1 = Math.max(cartC1, c1);
                  cartA0 = Math.min(cartA0, a0);
                  cartA1 = Math.max(cartA1, a1);
                  outHW = os.lineWidth * 0.5;
                }
                expect(cartC0 - outHW - upLo, `3F V2 @${sz}px cartouche clears upper outer rail > 0.2px`).toBeGreaterThan(0.2);
                expect(loHi - (cartC1 + outHW), `3F V2 @${sz}px cartouche clears lower outer rail > 0.2px`).toBeGreaterThan(0.2);

                // Derive inner step walls (from top outer edge at cartC0) and indent ledges (from outer wings at cartA0).
                const topEdgeSeg = outlineSegs.find((os) => {
                  const c0 = horiz ? os.y0 : os.x0;
                  const c1 = horiz ? os.y1 : os.x1;
                  const aSpan = horiz ? Math.abs(os.x1 - os.x0) : Math.abs(os.y1 - os.y0);
                  return Math.abs(c0 - cartC0) < 1e-4 && Math.abs(c1 - cartC0) < 1e-4 && aSpan > 1e-4;
                });
                const leftWingSeg = outlineSegs.find((os) => {
                  const a0 = horiz ? os.x0 : os.y0;
                  const a1 = horiz ? os.x1 : os.y1;
                  const cSpan = horiz ? Math.abs(os.y1 - os.y0) : Math.abs(os.x1 - os.x0);
                  return Math.abs(a0 - cartA0) < 1e-4 && Math.abs(a1 - cartA0) < 1e-4 && cSpan > 1e-4;
                });
                expect(topEdgeSeg).toBeDefined();
                expect(leftWingSeg).toBeDefined();
                const stepLeftA = topEdgeSeg !== undefined ? (horiz ? Math.min(topEdgeSeg.x0, topEdgeSeg.x1) : Math.min(topEdgeSeg.y0, topEdgeSeg.y1)) : cartA0;
                const stepRightA = topEdgeSeg !== undefined ? (horiz ? Math.max(topEdgeSeg.x0, topEdgeSeg.x1) : Math.max(topEdgeSeg.y0, topEdgeSeg.y1)) : cartA1;
                const ledgeUpC = leftWingSeg !== undefined ? (horiz ? Math.min(leftWingSeg.y0, leftWingSeg.y1) : Math.min(leftWingSeg.x0, leftWingSeg.x1)) : cartC0;
                const ledgeLoC = leftWingSeg !== undefined ? (horiz ? Math.max(leftWingSeg.y0, leftWingSeg.y1) : Math.max(leftWingSeg.x0, leftWingSeg.x1)) : cartC1;

                expect(upHi - (ledgeUpC + outHW), `3F V2 @${sz}px upper indent ledge clears upper track bevel > 0.2px`).toBeGreaterThan(0.2);
                expect((ledgeLoC - outHW) - loLo, `3F V2 @${sz}px lower indent ledge clears lower track bevel > 0.2px`).toBeGreaterThan(0.2);

                let leftLowerTickA1 = -Infinity;
                let rightLowerTickA0 = Infinity;
                for (const tk of tickSegs) {
                  const tkC = horiz ? tk.y0 : tk.x0;
                  const tkA0 = horiz ? Math.min(tk.x0, tk.x1) : Math.min(tk.y0, tk.y1);
                  const tkA1 = horiz ? Math.max(tk.x0, tk.x1) : Math.max(tk.y0, tk.y1);
                  const tkHW = tk.lineWidth * 0.5;
                  expect(tkA0 - (stepLeftA + outHW), `3F V2 @${sz}px tick clears left inner step wall > 0.2px`).toBeGreaterThan(0.2);
                  expect((stepRightA - outHW) - tkA1, `3F V2 @${sz}px tick clears right inner step wall > 0.2px`).toBeGreaterThan(0.2);
                  if (tkC < sz * 0.5) {
                    expect(tkC - tkHW - (cartC0 + outHW), `3F V2 @${sz}px upper tick clears cartouche rim > 0.2px`).toBeGreaterThan(0.2);
                    expect(upHi - (tkC + tkHW), `3F V2 @${sz}px upper tick clears track bevel > 0.2px`).toBeGreaterThan(0.2);
                  } else {
                    expect(tkC - tkHW - loLo, `3F V2 @${sz}px lower tick clears track bevel > 0.2px`).toBeGreaterThan(0.2);
                    expect(cartC1 - outHW - (tkC + tkHW), `3F V2 @${sz}px lower tick clears cartouche rim > 0.2px`).toBeGreaterThan(0.2);
                    if (tkA0 < sz * 0.5) leftLowerTickA1 = Math.max(leftLowerTickA1, tkA1);
                    else rightLowerTickA0 = Math.min(rightLowerTickA0, tkA0);
                  }
                }
                if (bevelSeg !== undefined) {
                  const bvC = horiz ? bevelSeg.y0 : bevelSeg.x0;
                  const bvA0 = horiz ? Math.min(bevelSeg.x0, bevelSeg.x1) : Math.min(bevelSeg.y0, bevelSeg.y1);
                  const bvA1 = horiz ? Math.max(bevelSeg.x0, bevelSeg.x1) : Math.max(bevelSeg.y0, bevelSeg.y1);
                  const bvHW = bevelSeg.lineWidth * 0.5;
                  expect(bvC - bvHW - loLo, `3F V2 @${sz}px inner bevel clears track bevel > 0.2px`).toBeGreaterThan(0.2);
                  expect(cartC1 - outHW - (bvC + bvHW), `3F V2 @${sz}px inner bevel clears cartouche rim > 0.2px`).toBeGreaterThan(0.2);
                  expect(bvA0 - leftLowerTickA1, `3F V2 @${sz}px co-linear inner bevel clears left lower tick > 0.2px`).toBeGreaterThan(0.2);
                  expect(rightLowerTickA0 - bvA1, `3F V2 @${sz}px co-linear inner bevel clears right lower tick > 0.2px`).toBeGreaterThan(0.2);
                }
              }

              // Hairline micro-crack clears rails, track & variant features (both cross-axis AND axial) across ALL 3 variants!
              const crackSegs = recA.segs.filter((s) => s.style === crackInkStyle || s.style === crackLipStyle);
              if (crackSegs.length > 0) {
                let crackMinA = Infinity;
                let crackMaxA = -Infinity;
                for (const cs of crackSegs) {
                  const c0 = horiz ? Math.min(cs.y0, cs.y1) : Math.min(cs.x0, cs.x1);
                  const c1 = horiz ? Math.max(cs.y0, cs.y1) : Math.max(cs.x0, cs.x1);
                  const a0 = horiz ? Math.min(cs.x0, cs.x1) : Math.min(cs.y0, cs.y1);
                  const a1 = horiz ? Math.max(cs.x0, cs.x1) : Math.max(cs.y0, cs.y1);
                  const hw = cs.lineWidth * 0.5;
                  crackMinA = Math.min(crackMinA, a0 - hw);
                  crackMaxA = Math.max(crackMaxA, a1 + hw);
                  if (c0 < sz * 0.5) {
                    expect(c0 - hw - upLo, `3F crack @${sz}px clears upper outer rail bevel > 0.2px`).toBeGreaterThan(0.2);
                    expect(upHi - (c1 + hw), `3F crack @${sz}px clears upper track bevel > 0.2px`).toBeGreaterThan(0.2);
                  } else {
                    expect(c0 - hw - loLo, `3F crack @${sz}px clears lower track bevel > 0.2px`).toBeGreaterThan(0.2);
                    expect(loHi - (c1 + hw), `3F crack @${sz}px clears lower outer rail bevel > 0.2px`).toBeGreaterThan(0.2);
                  }
                }

                if (recA.styles.includes(v0BracketStyle)) {
                  // V0: crack clears all 8 corner brackets and the staggered splitPos mortar by > 0.2px.
                  const brackets = recA.segs.filter((s) => s.style === v0BracketStyle);
                  let maxLeftBrA = -Infinity;
                  let minRightBrA = Infinity;
                  for (const br of brackets) {
                    const brA0 = horiz ? Math.min(br.x0, br.x1) : Math.min(br.y0, br.y1);
                    const brA1 = horiz ? Math.max(br.x0, br.x1) : Math.max(br.y0, br.y1);
                    const brHW = br.lineWidth * 0.5;
                    if (brA0 < sz * 0.5) maxLeftBrA = Math.max(maxLeftBrA, brA1 + brHW);
                    else minRightBrA = Math.min(minRightBrA, brA0 - brHW);
                  }
                  expect(crackMinA - maxLeftBrA, `3F V0 @${sz}px crack clears left brackets > 0.2px`).toBeGreaterThan(0.2);
                  expect(minRightBrA - crackMaxA, `3F V0 @${sz}px crack clears right brackets > 0.2px`).toBeGreaterThan(0.2);
                  expect(v0SplitSeg, `3F V0 @${sz}px split segment present`).toBeDefined();
                  if (v0SplitSeg !== undefined) {
                    const splitA = horiz ? v0SplitSeg.x0 : v0SplitSeg.y0;
                    const splitGap = Math.max(
                      (splitA - halfMortar) - crackMaxA,
                      crackMinA - (splitA + halfMortar),
                    );
                    expect(splitGap, `3F V0 @${sz}px crack clears splitPos mortar > 0.2px`).toBeGreaterThan(0.2);
                  }
                } else if (recA.styles.includes(v1BevelStyle)) {
                  // V1: crack sits in middle ashlar course clearing course1 shoulder bevel AND course2 mortar > 0.2px.
                  const v1Bevels = recA.segs.filter((s) => s.style === v1BevelStyle);
                  const bevAxes = v1Bevels.map((s) => ({
                    a: horiz ? s.x0 : s.y0,
                    hw: s.lineWidth * 0.5,
                  }));
                  const bevA1 = bevAxes.reduce((acc, b) => (b.a < sz * 0.5 ? Math.max(acc, b.a + b.hw) : acc), -Infinity);
                  const course2Axes = recA.segs
                    .filter((s) => {
                      if (s.style !== mortarStyle) return false;
                      const isTrans = horiz ? Math.abs(s.x0 - s.x1) < 1e-6 : Math.abs(s.y0 - s.y1) < 1e-6;
                      const aPos = horiz ? s.x0 : s.y0;
                      const cMin = horiz ? Math.min(s.y0, s.y1) : Math.min(s.x0, s.x1);
                      const cMax = horiz ? Math.max(s.y0, s.y1) : Math.max(s.x0, s.x1);
                      return isTrans && aPos > sz * 0.5 && cMin >= sz * 0.15 - 0.05 && cMax <= sz * 0.85 + 0.05;
                    })
                    .map((s) => (horiz ? s.x0 : s.y0));
                  expect(course2Axes.length).toBeGreaterThan(0);
                  const course2A = Math.min(...course2Axes);
                  expect(crackMinA - bevA1, `3F V1 @${sz}px crack clears course1 bevel > 0.2px`).toBeGreaterThan(0.2);
                  expect((course2A - halfMortar) - crackMaxA, `3F V1 @${sz}px crack clears course2 mortar > 0.2px`).toBeGreaterThan(0.2);
                } else if (recA.styles.includes(v2OutlineStyle)) {
                  // V2: crack clears cartouche outline axial span [cartA0 - outHW, cartA1 + outHW] > 0.2px.
                  const outlineSegs = recA.segs.filter((s) => s.style === v2OutlineStyle);
                  let cA0 = Infinity;
                  let cA1 = -Infinity;
                  let oHW = 0;
                  for (const os of outlineSegs) {
                    const a0 = horiz ? Math.min(os.x0, os.x1) : Math.min(os.y0, os.y1);
                    const a1 = horiz ? Math.max(os.x0, os.x1) : Math.max(os.y0, os.y1);
                    cA0 = Math.min(cA0, a0);
                    cA1 = Math.max(cA1, a1);
                    oHW = os.lineWidth * 0.5;
                  }
                  const cartGap = Math.max(
                    (cA0 - oHW) - crackMaxA,
                    crackMinA - (cA1 + oHW),
                  );
                  expect(cartGap, `3F V2 @${sz}px crack clears cartouche outline > 0.2px`).toBeGreaterThan(0.2);
                }
              }
            }
          }
        }
      }
    }
  });

  it('enforces L <= 0.022 & deltaL <= 0.022 < L(wallCap), Normal + Machado P/D/T CVD >= 4.5:1, bounded WITH_ALPHA_CACHE (<= 24 corridor tokens, 0 churn), and static zero-alloc & upfront-RNG hygiene', () => {
    const p3 = FLOOR_THEMES[3].palette;
    const wallCapLum = relativeLuminance(p3.wallCap);
    const blendOverRgb = (
      fgHex: string,
      bg: { readonly r: number; readonly g: number; readonly b: number },
      a: number,
    ) => {
      const fg = hexToRgb(fgHex);
      return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a) };
    };

    const baseRgb = hexToRgb(p3.floorBase);
    const wash28Rgb = blendHex(p3.floorWash, p3.floorBase, 0.28);
    const wash32Rgb = blendHex(p3.floorWash, p3.floorBase, 0.32);
    const wash38Rgb = blendHex(p3.floorWash, p3.floorBase, 0.38);
    const wash54Rgb = blendHex(p3.floorWash, p3.floorBase, 0.54);
    const channelRgb = blendHex(p3.crackInk, p3.floorBase, 0.48);
    const trackOverWash54 = blendOverRgb(p3.crackInk, wash54Rgb, 0.38);
    const v2BedRgb = blendOverRgb(p3.crackInk, wash28Rgb, 0.52);
    const v2TrackOverBed = blendOverRgb(p3.crackInk, v2BedRgb, 0.38);

    const corridorSubstrates = [
      ['3F floorBase', baseRgb],
      ['3F V2 runner wash@0.28', wash28Rgb],
      ['3F V0/V1 slab wash@0.32', wash32Rgb],
      ['3F V1 mid-course wash@0.38', wash38Rgb],
      ['3F V0/V1 slab wash@0.54', wash54Rgb],
      ['3F outer channel crackInk@0.48', channelRgb],
      ['3F central track over wash@0.54', trackOverWash54],
      ['3F V2 recessed cartouche bed', v2BedRgb],
      ['3F V2 track over recessed bed', v2TrackOverBed],
    ] as const;

    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;
    const allElevenRoomMarkers: Readonly<Record<Exclude<RoomMarker, 'none'>, string>> = {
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
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['foeOchre', PALETTE.foeOchre],
      ['dangerCoral', PALETTE.dangerCoral],
      ['jadeBright', PALETTE.jadeBright],
      ['weaknessViolet', PALETTE.weaknessViolet],
      ...Object.entries(allElevenRoomMarkers).map(([k, v]) => [`marker:${k}`, v] as const),
    ];

    for (const [label, bgRgb] of corridorSubstrates) {
      const bgLum = rgbLuminance(bgRgb.r, bgRgb.g, bgRgb.b);
      expect(bgLum, `${label} luminance L=${bgLum.toFixed(5)} <= 0.022`).toBeLessThanOrEqual(0.022);
      expect(bgLum, `${label} luminance < wallCap`).toBeLessThan(wallCapLum);
      for (const [fgLabel, fgHex] of allTokens) {
        const fgRgb = hexToRgb(fgHex);
        const normalCr = lumContrastRatio(rgbLuminance(fgRgb.r, fgRgb.g, fgRgb.b), bgLum);
        expect(normalCr, `${label} vs ${fgLabel} [Normal]=${normalCr.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        for (const [modeName, matrix] of cvdModes) {
          const cvdCr = lumContrastRatio(
            simulatedLuminanceRgb(fgRgb.r, fgRgb.g, fgRgb.b, matrix),
            simulatedLuminanceRgb(bgRgb.r, bgRgb.g, bgRgb.b, matrix),
          );
          expect(cvdCr, `${label} vs ${fgLabel} [${modeName}]=${cvdCr.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    // Every new Variant 1/2 bevel, tick & crack lip strictly satisfies deltaL <= 0.022 and L < L(wallCap).
    const accentSpecs = [
      ['V1 chiseled shoulder bevel (wallTrimSubtle@0.32)', p3.wallTrimSubtle, 0.32, [baseRgb, wash32Rgb, wash38Rgb, wash54Rgb]],
      ['V2 cartouche inner bevel (wallTrimSubtle@0.30)', p3.wallTrimSubtle, 0.3, [v2BedRgb, wash28Rgb]],
      ['V2 bronze corner ticks (accentMid@0.22)', p3.accentMid, 0.22, [v2BedRgb, wash28Rgb]],
      ['micro-crack lip (wallTrimSubtle@0.22)', p3.wallTrimSubtle, 0.22, [baseRgb, wash28Rgb, wash32Rgb, wash38Rgb, wash54Rgb]],
    ] as const;
    for (const [label, fgHex, alpha, subs] of accentSpecs) {
      for (const subRgb of subs) {
        const subLum = rgbLuminance(subRgb.r, subRgb.g, subRgb.b);
        const comp = blendOverRgb(fgHex, subRgb, alpha);
        const compLum = rgbLuminance(comp.r, comp.g, comp.b);
        expect(Math.abs(compLum - subLum), `${label} deltaL <= 0.022`).toBeLessThanOrEqual(0.022);
        expect(compLum, `${label} L < wallCap`).toBeLessThan(wallCapLum);
      }
    }

    // Bounded WITH_ALPHA_CACHE across two distant 100-tile 3F corridor windows (<= 24 corridor tokens, 0 churn).
    const win1Rgba = new Set<string>();
    const win2Rgba = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      for (const axis of ['horizontal', 'vertical'] as const) {
        const r1 = createExact3FRecorder();
        drawThemedFloorSurface(r1.ctx, FLOOR_THEMES[3], i, 3, 0, 0, 48, axis);
        for (const t of extractUniqueRgbaTokens3F(r1.styles)) win1Rgba.add(t);

        const r2 = createExact3FRecorder();
        drawThemedFloorSurface(r2.ctx, FLOOR_THEMES[3], 240 + i, 180, 0, 0, 48, axis);
        for (const t of extractUniqueRgbaTokens3F(r2.styles)) win2Rgba.add(t);
      }
    }
    expect(win1Rgba.size, `3F corridor finite rgba cache set (got ${win1Rgba.size})`).toBeLessThanOrEqual(24);
    expect(Array.from(win2Rgba).sort()).toEqual(Array.from(win1Rgba).sort());

    // Static zero-allocation, upfront-RNG & red-line hygiene check on drawSealCourtCorridor.
    const themesSrc = fs.readFileSync(path.resolve('src/render/floorThemes.ts'), 'utf8');
    const fnStart = themesSrc.indexOf('function drawSealCourtCorridor(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = themesSrc.indexOf('\n}\n', fnStart + 1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = themesSrc.slice(fnStart, fnEnd + 2);
    expect(fnBody).toContain('SEED_PREFIX_SEAL_COURT_CORRIDOR');
    expect(fnBody).toContain('0x9e3779b9');
    expect(fnBody).toContain('0x85ebca6b');
    // Upfront RNG: last nextTileRng() must occur strictly BEFORE the first `if (size >=` LOD branch!
    const lastRngIdx = fnBody.lastIndexOf('nextTileRng(');
    const firstSizeLodIdx = fnBody.indexOf('if (size >=');
    expect(lastRngIdx, 'drawSealCourtCorridor must call nextTileRng()').toBeGreaterThan(-1);
    expect(firstSizeLodIdx, 'drawSealCourtCorridor must have size LOD branches').toBeGreaterThan(-1);
    expect(lastRngIdx, 'ALL nextTileRng() rolls must be drawn upfront before any size LOD branch').toBeLessThan(firstSizeLodIdx);

    expect(fnBody).not.toContain('`');
    expect(fnBody).not.toContain('=>');
    expect(fnBody).not.toContain('new ');
    expect(fnBody).not.toContain('Array(');
    expect(fnBody).not.toContain('.push(');
    expect(fnBody).not.toContain('.map(');
    expect(fnBody).not.toContain('.filter(');
    expect(fnBody).not.toContain('setLineDash');
    expect(fnBody).not.toContain('Math.random');
    expect(fnBody).not.toContain('accentBright');
    expect(fnBody).not.toContain('amberPrimary');
    expect(fnBody).not.toMatch(/[\w)\]]!\s*[.[,;)]/);
    expect(fnBody).not.toMatch(/:\s*any\b|\bas\s+any\b/);
    expect(fnBody).not.toContain('@ts-ignore');
    expect(fnBody).not.toContain('eslint-disable');
    expect(fnBody).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
