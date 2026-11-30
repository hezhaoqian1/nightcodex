import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { VIEWPORT, type FogState, type RoomMarker } from '../src/render/coords';
import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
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

function simulatedLuminance(hex: string, m: Matrix3x3): number {
  const { r, g, b } = hexToRgb(hex);
  const lr = channelToLinear(r);
  const lg = channelToLinear(g);
  const lb = channelToLinear(b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function cvdContrastRatio(hexA: string, hexB: string, m: Matrix3x3): number {
  const la = simulatedLuminance(hexA, m);
  const lb = simulatedLuminance(hexB, m);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// =============================================================================
// 1. WCAG 2.1 AA Contrast & Colorblind Safety Guards Across All 5 Floors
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

  it('meets WCAG 2.1 AA (>= 4.5:1 text / >= 3.0:1 structural) on all dark surfaces across all 5 floors and on wallCap for Floors 2-5', () => {
    for (const floor of allFloors) {
      const theme = FLOOR_THEMES[floor];
      const p = theme.palette;

      // Every floor's walkable/void/wallFace dark surfaces must clear >= 4.5:1 against all 9 foreground tokens
      // and >= 3.0:1 against both PALETTE.borderStrong and floor-specific wallTrimStrong.
      const darkGrounds = [
        ['abyssBg', p.abyssBg],
        ['floorBase', p.floorBase],
        ['floorWash', p.floorWash],
        ['wallFace', p.wallFace],
      ] as const;

      for (const [surfaceName, bgHex] of darkGrounds) {
        expect(relativeLuminance(bgHex), `${floor}F ${surfaceName} luminance`).toBeLessThan(0.025);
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

      // Floors 2-5 keep even wallCap dark enough (L < 0.035) that ALL 9 foregrounds clear >= 4.5:1
      // and both borderStrong & wallTrimStrong clear >= 3.0:1.
      if (floor >= 2) {
        expect(relativeLuminance(p.wallCap), `${floor}F wallCap luminance`).toBeLessThan(0.035);
        for (const [fgName, fgHex] of requiredForegrounds) {
          const ratio = contrastRatio(fgHex, p.wallCap);
          expect(
            ratio,
            `${floor}F wallCap (${p.wallCap}) vs ${fgName} (${fgHex}) = ${ratio.toFixed(2)}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
        expect(
          contrastRatio(PALETTE.borderStrong, p.wallCap),
          `${floor}F wallCap vs borderStrong`,
        ).toBeGreaterThanOrEqual(3.0);
        expect(
          contrastRatio(p.wallTrimStrong, p.wallCap),
          `${floor}F wallCap vs wallTrimStrong`,
        ).toBeGreaterThanOrEqual(3.0);
      } else {
        // Floor 1 locks wallCap strictly to PALETTE.inkWash (#2B3A5C) for 100% baseline parity;
        // corridor-wall boundary contrast relies on wallRimColor = PALETTE.textMuted (>= 4.1:1).
        expect(p.wallCap).toBe(PALETTE.inkWash);
        for (const [fgName, fgHex] of requiredForegrounds) {
          const minRequired = fgName === 'textMuted' || fgName === 'foeOchre' ? 4.0 : 4.5;
          expect(
            contrastRatio(fgHex, p.wallCap),
            `1F wallCap vs ${fgName}`,
          ).toBeGreaterThanOrEqual(minRequired);
        }
      }

      // Corridor-wall boundary rim must always exceed WCAG 1.4.11 (>= 3.0:1) on both wallCap and floorBase.
      expect(contrastRatio(p.wallRimColor, p.wallCap), `${floor}F wallRim vs wallCap`).toBeGreaterThanOrEqual(4.0);
      expect(contrastRatio(p.wallRimColor, p.floorBase), `${floor}F wallRim vs floorBase`).toBeGreaterThanOrEqual(6.0);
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

  it('meets Machado 2009 Protanopia (P) / Deuteranopia (D) / Tritanopia (T) contrast thresholds across Floors 2-5 (including wallCap) and all dark grounds', () => {
    expect(FLOOR_THEMES[2].palette.wallCap).toBe('#1D323B');
    expect(FLOOR_THEMES[4].palette.wallCap).toBe('#19322F');

    const cvdModes = [
      ['Protanopia', MACHADO_PROTAN],
      ['Deuteranopia', MACHADO_DEUTAN],
      ['Tritanopia', MACHADO_TRITAN],
    ] as const;

    const textAndDangerForegrounds = [
      ['textPrimary', PALETTE.textPrimary],
      ['textSecondary', PALETTE.textSecondary],
      ['textMuted', PALETTE.textMuted],
      ['amberPrimary', PALETTE.amberPrimary],
      ['amberBright', PALETTE.amberBright],
      ['allyTeal', PALETTE.allyTeal],
      ['dangerCoral', PALETTE.dangerCoral],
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

        if (floor >= 2) {
          expect(relativeLuminance(p.wallCap), `${floor}F wallCap luminance`).toBeLessThan(0.03);
          for (const [fgName, fgHex] of textAndDangerForegrounds) {
            const ratio = cvdContrastRatio(fgHex, p.wallCap, matrix);
            expect(
              ratio,
              `${floor}F wallCap (${p.wallCap}) vs ${fgName} [${modeName}] = ${ratio.toFixed(2)}`,
            ).toBeGreaterThanOrEqual(4.5);
          }
          // Non-text graphical encounter marker color foeOchre easily clears WCAG 1.4.11 (>= 3.0:1, >= 4.0:1 actual)
          expect(
            cvdContrastRatio(PALETTE.foeOchre, p.wallCap, matrix),
            `${floor}F wallCap (${p.wallCap}) vs foeOchre [${modeName}]`,
          ).toBeGreaterThanOrEqual(4.0);
          expect(
            cvdContrastRatio(PALETTE.borderStrong, p.wallCap, matrix),
            `${floor}F wallCap (${p.wallCap}) vs borderStrong [${modeName}]`,
          ).toBeGreaterThanOrEqual(3.0);
          expect(
            cvdContrastRatio(p.wallTrimStrong, p.wallCap, matrix),
            `${floor}F wallCap (${p.wallCap}) vs wallTrimStrong [${modeName}]`,
          ).toBeGreaterThanOrEqual(3.0);
          expect(
            cvdContrastRatio(p.wallRimColor, p.wallCap, matrix),
            `${floor}F wallCap (${p.wallCap}) vs wallRimColor [${modeName}]`,
          ).toBeGreaterThanOrEqual(4.0);
        }
      }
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
    expect(f2Styles.some((s) => s === f2Palette.abyssBg)).toBe(true);
    expect(f2Styles.some((s) => s === f2Palette.floorBase)).toBe(true);
    expect(f2Styles.some((s) => s === f2Palette.wallCap)).toBe(true);
    expect(f2Styles.some((s) => s.includes('rgba(9, 17, 23'))).toBe(true);

    // Floor 1 exclusive hexes and Floor 1 abyss/wall gradient RGBs must NOT appear in Floor 2 static buffer
    expect(f2Styles.some((s) => s === f1Palette.abyssBg)).toBe(false);
    expect(f2Styles.some((s) => s === f1Palette.floorBase)).toBe(false);
    expect(f2Styles.some((s) => s === f1Palette.wallFace)).toBe(false);
    expect(f2Styles.some((s) => s === f1Palette.wallCap)).toBe(false);
    expect(f2Styles.some((s) => s.includes('rgba(11, 15, 26'))).toBe(false);

    // Vignette offscreen canvas must also update to Floor 2 abyssBg (rgb 9, 17, 23)
    // WITHOUT reallocating its backing store (width/height setters stay at initial 1 call).
    expect(vignetteCanvas!.getWidthSetCount()).toBe(1);
    expect(vignetteCanvas!.getHeightSetCount()).toBe(1);
    expect(vignetteCanvas!.ctxHandle.counts.clearRect).toBe(1);
    expect(vignetteCanvas!.ctxHandle.styles.some((s) => s.includes('9, 17, 23'))).toBe(true);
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
