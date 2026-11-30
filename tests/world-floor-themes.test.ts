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
  resolveFloorNumber,
  type CorridorAxis,
  type FloorNumber,
} from '../src/render/floorThemes';
import { PALETTE, contrastRatio, hexToRgb, relativeLuminance, withAlpha } from '../src/render/palette';
import {
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  type CorrodeTideRenderState,
  type DungeonRenderCell,
  type DungeonRenderView,
  type PatrolLanternRenderItem,
  type TileRenderInput,
} from '../src/render/tiles';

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
    globalAlpha: number;
    globalCompositeOperation: string;
    tx: number;
    ty: number;
  }
  const stack: StackFrame[] = [];
  let fillStyle: unknown = '';
  let strokeStyle: unknown = '';
  let lineWidth = 1;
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
      ...(op === 'stroke' || op === 'strokeRect' ? { lineWidth } : {}),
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
    lineCap: 'butt',
    lineJoin: 'miter',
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
      stack.push({ fillStyle, strokeStyle, lineWidth, globalAlpha, globalCompositeOperation, tx, ty });
      ops.push({ op: 'save', geometry: 'save' });
    },
    restore(): void {
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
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
    const dampDarkStyle = withAlpha(p4.accentDark, 0.4);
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
    const rOuterKey = (size * 0.56).toFixed(1);
    const rInnerKey = (size * 0.32).toFixed(1);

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

    // Check every even shared vertex (vx, vy) across an 8x8 patch: all 4 incident tiles
    // must form complete 360-degree outer AND inner rings with identical inner-ring color.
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

        const outerArcs = vertexArcs.filter((a) => a.r === rOuterKey);
        const innerArcs = vertexArcs.filter((a) => a.r === rInnerKey);

        expect(
          outerArcs.map((a) => `${a.start}..${a.end}`).sort(),
          `5F vertex (${vx},${vy}) outer ring quadrants`,
        ).toEqual([...expectedQuadrants].sort());

        expect(
          innerArcs.map((a) => `${a.start}..${a.end}`).sort(),
          `5F vertex (${vx},${vy}) inner ring quadrants`,
        ).toEqual([...expectedQuadrants].sort());

        const innerStyleSet = new Set(innerArcs.map((a) => a.style));
        expect(
          innerStyleSet.size,
          `5F vertex (${vx},${vy}) all 4 inner quadrants must share 1 consistent vein style`,
        ).toBe(1);

        observedInnerStyles.add(innerArcs[0]!.style);
      }
    }

    // Confirm shared-vertex hash exercises all 3 acoustic vein variants (amethyst, echo blue, ember brass).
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
