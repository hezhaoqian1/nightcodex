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
  type FloorNumber,
} from '../src/render/floorThemes';
import { PALETTE, contrastRatio, hexToRgb, relativeLuminance, withAlpha } from '../src/render/palette';
import {
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
  type TileRenderInput,
} from '../src/render/tiles';

// =============================================================================
// Headless Recording & Spy DOM Canvas Harness
// =============================================================================

interface RecordedOp {
  readonly op: string;
  readonly geometry: string;
  readonly style?: string;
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
    tx: number;
    ty: number;
  }
  const stack: StackFrame[] = [];
  let fillStyle: unknown = '';
  let strokeStyle: unknown = '';
  let lineWidth = 1;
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
    ops.push({ op, geometry: geom, style: s });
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
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save(): void {
      saveDepth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, tx, ty });
      ops.push({ op: 'save', geometry: 'save' });
    },
    restore(): void {
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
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
    drawImage(_img: unknown, dx: number, dy: number): void {
      counts.drawImage += 1;
      ops.push({ op: 'drawImage', geometry: `drawImage(${dx.toFixed(1)},${dy.toFixed(1)})` });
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

      expect(m.wallRimExplored).toBe(withAlpha(p.wallRimColor, floor === 1 ? 0.88 : 0.56));
      expect(m.floorLantern).toBe(withAlpha(p.lanternCorePrimary, 0.24));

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
    const expectedF2Vignette = `R(0:${withAlpha(p2.abyssBg, 0)},0.58:${withAlpha(p2.wallFace, 0.14)},0.82:${withAlpha(p2.abyssBg, 0.44)},1:${withAlpha(p2.abyssBg, 0.7)})`;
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
    for (const rel of ['docs/WORLD.md', 'src/render/floorThemes.ts']) {
      const text = fs.readFileSync(path.resolve(rel), 'utf8').toLowerCase();
      for (const word of forbidden) {
        expect(text.includes(word), `${rel} must not contain forbidden term`).toBe(false);
      }
    }
  });
});
