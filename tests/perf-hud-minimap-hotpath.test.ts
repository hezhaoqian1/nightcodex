import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  getFloorMinimapPalette,
  resolveFloorNumber,
  type FloorNumber,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb, withAlpha } from '../src/render/palette';
import { createRun, step } from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { DungeonView, MinimapCellView, RoomMarker } from '../src/ui/viewModel';

// =============================================================================
// Virtual Pixel Rasterizer & Canvas Command Recorder
// =============================================================================

interface RgbaColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

interface RecordedFillRect {
  readonly fillStyle: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly globalAlpha: number;
}

interface RecordedStrokeRect {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly globalAlpha: number;
}

interface RecordedLineSegment {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly globalAlpha: number;
}

type RasterOp =
  | { readonly kind: 'fillRect'; readonly rect: RecordedFillRect }
  | { readonly kind: 'strokeRect'; readonly rect: RecordedStrokeRect }
  | { readonly kind: 'segment'; readonly seg: RecordedLineSegment };

interface CanvasSpy {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillRects: RecordedFillRect[];
  readonly strokeRects: RecordedStrokeRect[];
  readonly segments: RecordedLineSegment[];
  readonly rasterOps: RasterOp[];
  readonly fillStyleWrites: () => number;
  readonly strokeStyleWrites: () => number;
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
  readonly maxShadowBlur: () => number;
  readonly nonFiniteCount: () => number;
  readonly whiteOrBlackStyleCount: () => number;
  reset(): void;
}

function parseCssColor(style: string): RgbaColor {
  const trimmed = style.trim().toLowerCase();
  if (trimmed.startsWith('#')) {
    const rgb = hexToRgb(trimmed);
    return { r: rgb.r, g: rgb.g, b: rgb.b, a: 1 };
  }
  const rgbaMatch = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/.exec(
    trimmed,
  );
  if (rgbaMatch) {
    return {
      r: Number(rgbaMatch[1]),
      g: Number(rgbaMatch[2]),
      b: Number(rgbaMatch[3]),
      a: rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1,
    };
  }
  throw new Error(`Unsupported color in virtual rasterizer: "${style}"`);
}

function isPureWhiteOrBlack(style: string): boolean {
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  const white3 = `#${'fff'}`;
  const white6 = `#${'ffffff'}`;
  const black3 = `#${'000'}`;
  const black6 = `#${'000000'}`;
  return (
    s === white3 ||
    s === white6 ||
    s === black3 ||
    s === black6 ||
    s === 'rgb(255,255,255)' ||
    s === 'rgb(0,0,0)'
  );
}

function createCanvasSpy(): CanvasSpy {
  interface CtxState {
    strokeStyle: string;
    fillStyle: string;
    lineWidth: number;
    globalAlpha: number;
    shadowBlur: number;
    lineCap: string;
    lineJoin: string;
  }

  let state: CtxState = {
    strokeStyle: PALETTE.inkDeep,
    fillStyle: PALETTE.inkDeep,
    lineWidth: 1,
    globalAlpha: 1,
    shadowBlur: 0,
    lineCap: 'butt',
    lineJoin: 'miter',
  };
  const stack: CtxState[] = [];
  let fillStyleSetCount = 0;
  let strokeStyleSetCount = 0;
  let saveCalls = 0;
  let restoreCalls = 0;
  let maxShadowBlurVal = 0;
  let nonFiniteHits = 0;
  let whiteBlackHits = 0;

  let curX = 0;
  let curY = 0;
  let pendingSegments: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];

  const fillRects: RecordedFillRect[] = [];
  const strokeRects: RecordedStrokeRect[] = [];
  const segments: RecordedLineSegment[] = [];
  const rasterOps: RasterOp[] = [];

  const checkFinite = (...nums: number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        nonFiniteHits += 1;
      }
    }
  };

  const ctx = {
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyleSetCount += 1;
      state.strokeStyle = String(v);
      if (isPureWhiteOrBlack(state.strokeStyle)) whiteBlackHits += 1;
    },
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v: string) {
      fillStyleSetCount += 1;
      state.fillStyle = String(v);
      if (isPureWhiteOrBlack(state.fillStyle)) whiteBlackHits += 1;
    },
    get lineWidth() {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite(v);
      state.lineWidth = Number(v);
    },
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite(v);
      state.globalAlpha = Number(v);
    },
    get shadowBlur() {
      return state.shadowBlur;
    },
    set shadowBlur(v: number) {
      checkFinite(v);
      state.shadowBlur = Number(v);
      if (state.shadowBlur > maxShadowBlurVal) maxShadowBlurVal = state.shadowBlur;
    },
    get lineCap() {
      return state.lineCap;
    },
    set lineCap(v: string) {
      state.lineCap = String(v);
    },
    get lineJoin() {
      return state.lineJoin;
    },
    set lineJoin(v: string) {
      state.lineJoin = String(v);
    },
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    setLineDash() {},
    getLineDash: () => [],
    save() {
      saveCalls += 1;
      stack.push({ ...state });
    },
    restore() {
      restoreCalls += 1;
      const prev = stack.pop();
      if (prev) state = prev;
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
      checkFinite(a, b, c, d, e, f);
    },
    translate(x: number, y: number) {
      checkFinite(x, y);
    },
    scale(x: number, y: number) {
      checkFinite(x, y);
    },
    rotate(a: number) {
      checkFinite(a);
    },
    clearRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
      const rect: RecordedFillRect = {
        fillStyle: state.fillStyle,
        x,
        y,
        w,
        h,
        globalAlpha: state.globalAlpha,
      };
      fillRects.push(rect);
      rasterOps.push({ kind: 'fillRect', rect });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
      const rect: RecordedStrokeRect = {
        strokeStyle: state.strokeStyle,
        lineWidth: state.lineWidth,
        x,
        y,
        w,
        h,
        globalAlpha: state.globalAlpha,
      };
      strokeRects.push(rect);
      rasterOps.push({ kind: 'strokeRect', rect });
    },
    beginPath() {
      pendingSegments = [];
    },
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite(x, y);
      curX = x;
      curY = y;
    },
    lineTo(x: number, y: number) {
      checkFinite(x, y);
      pendingSegments.push({ x0: curX, y0: curY, x1: x, y1: y });
      curX = x;
      curY = y;
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkFinite(x, y, r, s, e);
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, sa: number, ea: number) {
      checkFinite(x, y, rx, ry, rot, sa, ea);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      checkFinite(cpx, cpy, x, y);
      curX = x;
      curY = y;
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      checkFinite(cp1x, cp1y, cp2x, cp2y, x, y);
      curX = x;
      curY = y;
    },
    roundRect() {},
    rect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    clip() {},
    fill() {},
    stroke() {
      for (const p of pendingSegments) {
        const seg: RecordedLineSegment = {
          strokeStyle: state.strokeStyle,
          lineWidth: state.lineWidth,
          x0: p.x0,
          y0: p.y0,
          x1: p.x1,
          y1: p.y1,
          globalAlpha: state.globalAlpha,
        };
        segments.push(seg);
        rasterOps.push({ kind: 'segment', seg });
      }
    },
    fillText() {},
    strokeText() {},
    measureText: () => ({ width: 20 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    fillRects,
    strokeRects,
    segments,
    rasterOps,
    fillStyleWrites: () => fillStyleSetCount,
    strokeStyleWrites: () => strokeStyleSetCount,
    saveCount: () => saveCalls,
    restoreCount: () => restoreCalls,
    maxShadowBlur: () => maxShadowBlurVal,
    nonFiniteCount: () => nonFiniteHits,
    whiteOrBlackStyleCount: () => whiteBlackHits,
    reset() {
      fillRects.length = 0;
      strokeRects.length = 0;
      segments.length = 0;
      rasterOps.length = 0;
      fillStyleSetCount = 0;
      strokeStyleSetCount = 0;
      saveCalls = 0;
      restoreCalls = 0;
      maxShadowBlurVal = 0;
      nonFiniteHits = 0;
      whiteBlackHits = 0;
      stack.length = 0;
      pendingSegments = [];
      state = {
        strokeStyle: PALETTE.inkDeep,
        fillStyle: PALETTE.inkDeep,
        lineWidth: 1,
        globalAlpha: 1,
        shadowBlur: 0,
        lineCap: 'butt',
        lineJoin: 'miter',
      };
    },
  };
}

/**
 * Exact virtual RGBA pixel buffer over [0..width-1] x [0..height-1].
 * Samples each integer pixel center (px + 0.5, py + 0.5) using half-open [x, x+w) x [y, y+h)
 * geometry with standard source-over alpha blending.
 */
function rasterizeOpsToBuffer(
  width: number,
  height: number,
  ops: readonly RasterOp[],
): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  const EPS = 1e-9;

  const blendPixel = (px: number, py: number, color: RgbaColor, globalAlpha: number): void => {
    if (px < 0 || px >= width || py < 0 || py >= height) return;
    const srcA = Math.max(0, Math.min(1, color.a * globalAlpha));
    if (srcA <= 0) return;
    const idx = (py * width + px) * 4;
    if (srcA >= 0.9999) {
      buf[idx] = Math.round(color.r);
      buf[idx + 1] = Math.round(color.g);
      buf[idx + 2] = Math.round(color.b);
      buf[idx + 3] = 255;
      return;
    }
    const dstR = buf[idx]!;
    const dstG = buf[idx + 1]!;
    const dstB = buf[idx + 2]!;
    const invA = 1 - srcA;
    buf[idx] = Math.round(color.r * srcA + dstR * invA);
    buf[idx + 1] = Math.round(color.g * srcA + dstG * invA);
    buf[idx + 2] = Math.round(color.b * srcA + dstB * invA);
    buf[idx + 3] = 255;
  };

  const paintRect = (
    x: number,
    y: number,
    w: number,
    h: number,
    style: string,
    globalAlpha: number,
  ): void => {
    if (w <= 0 || h <= 0) return;
    const color = parseCssColor(style);
    const x0 = x;
    const x1 = x + w;
    const y0 = y;
    const y1 = y + h;
    const startPx = Math.max(0, Math.floor(x0 - 0.5));
    const endPx = Math.min(width - 1, Math.ceil(x1));
    const startPy = Math.max(0, Math.floor(y0 - 0.5));
    const endPy = Math.min(height - 1, Math.ceil(y1));
    for (let py = startPy; py <= endPy; py += 1) {
      const cy = py + 0.5;
      if (cy < y0 - EPS || cy >= y1 - EPS) continue;
      for (let px = startPx; px <= endPx; px += 1) {
        const cx = px + 0.5;
        if (cx < x0 - EPS || cx >= x1 - EPS) continue;
        blendPixel(px, py, color, globalAlpha);
      }
    }
  };

  const paintAxisSegment = (seg: RecordedLineSegment): void => {
    const halfW = Math.max(0.5, seg.lineWidth / 2);
    const minX = Math.min(seg.x0, seg.x1);
    const maxX = Math.max(seg.x0, seg.x1);
    const minY = Math.min(seg.y0, seg.y1);
    const maxY = Math.max(seg.y0, seg.y1);
    if (Math.abs(seg.y0 - seg.y1) < 1e-6) {
      paintRect(minX, seg.y0 - halfW, maxX - minX, seg.lineWidth, seg.strokeStyle, seg.globalAlpha);
    } else if (Math.abs(seg.x0 - seg.x1) < 1e-6) {
      paintRect(seg.x0 - halfW, minY, seg.lineWidth, maxY - minY, seg.strokeStyle, seg.globalAlpha);
    }
  };

  for (const op of ops) {
    if (op.kind === 'fillRect') {
      paintRect(
        op.rect.x,
        op.rect.y,
        op.rect.w,
        op.rect.h,
        op.rect.fillStyle,
        op.rect.globalAlpha,
      );
    } else if (op.kind === 'strokeRect') {
      const r = op.rect;
      paintAxisSegment({
        strokeStyle: r.strokeStyle,
        lineWidth: r.lineWidth,
        x0: r.x,
        y0: r.y,
        x1: r.x + r.w,
        y1: r.y,
        globalAlpha: r.globalAlpha,
      });
      paintAxisSegment({
        strokeStyle: r.strokeStyle,
        lineWidth: r.lineWidth,
        x0: r.x,
        y0: r.y + r.h,
        x1: r.x + r.w,
        y1: r.y + r.h,
        globalAlpha: r.globalAlpha,
      });
      paintAxisSegment({
        strokeStyle: r.strokeStyle,
        lineWidth: r.lineWidth,
        x0: r.x,
        y0: r.y,
        x1: r.x,
        y1: r.y + r.h,
        globalAlpha: r.globalAlpha,
      });
      paintAxisSegment({
        strokeStyle: r.strokeStyle,
        lineWidth: r.lineWidth,
        x0: r.x + r.w,
        y0: r.y,
        x1: r.x + r.w,
        y1: r.y + r.h,
        globalAlpha: r.globalAlpha,
      });
    } else {
      paintAxisSegment(op.seg);
    }
  }
  return buf;
}

/**
 * Verbatim reference per-cell renderer matching the original pre-optimization
 * `renderMinimap()` Pass 1 (backdrop + per-cell fills + lanterns) and batched wall-rim strokes.
 */
function renderReferenceMinimapTerrainAndRims(
  minimapW: number,
  minimapH: number,
  dungeon: DungeonView,
): { readonly buffer: Uint8ClampedArray; readonly rimSegments: readonly string[] } {
  const spy = createCanvasSpy();
  const ctx = spy.ctx;

  const resolvedFloor = resolveFloorNumber(dungeon.floor);
  const mm = getFloorMinimapPalette(resolvedFloor);
  const isFloorOne = resolvedFloor === 1;
  const bgFill = mm.bg;
  const wallVisibleFill = mm.wallVisible;
  const wallExploredFill = mm.wallExplored;
  const floorVisibleFill = isFloorOne ? PALETTE.bgElevated : mm.floorVisible;
  const floorExploredFill = isFloorOne ? PALETTE.bgPanel : mm.floorExplored;
  const wallVisibleStroke = isFloorOne ? PALETTE.textMuted : mm.wallRim;
  const wallExploredStroke = isFloorOne ? withAlpha(PALETTE.borderStrong, 1) : mm.wallRimExplored;
  const lanternTintFill = isFloorOne ? withAlpha(PALETTE.amberPrimary, 0.06) : mm.floorLantern;

  ctx.fillStyle = bgFill;
  ctx.fillRect(0, 0, minimapW, minimapH);

  const cols = Number.isFinite(dungeon.width) ? Math.max(1, Math.round(dungeon.width)) : 1;
  const rows = Number.isFinite(dungeon.height) ? Math.max(1, Math.round(dungeon.height)) : 1;
  const pad = 6;
  const rawCellSize = Math.min((minimapW - pad * 2) / cols, (minimapH - pad * 2) / rows);
  const cellSize = rawCellSize >= 4 ? Math.floor(rawCellSize) : Math.max(1, rawCellSize);
  const gridW = cols * cellSize;
  const gridH = rows * cellSize;
  const offsetX = Math.floor((minimapW - gridW) / 2);
  const offsetY = Math.floor((minimapH - gridH) / 2);

  const walkableGrid = new Uint8Array(cols * rows);
  for (const cell of dungeon.cells) {
    if (
      !Number.isFinite(cell.x) ||
      !Number.isFinite(cell.y) ||
      cell.x < 0 ||
      cell.x >= cols ||
      cell.y < 0 ||
      cell.y >= rows
    ) {
      continue;
    }
    if (cell.fog !== 'hidden' && cell.walkable) {
      walkableGrid[cell.y * cols + cell.x] = cell.fog === 'visible' ? 2 : 1;
    }
  }

  for (const cell of dungeon.cells) {
    if (
      !Number.isFinite(cell.x) ||
      !Number.isFinite(cell.y) ||
      cell.x < 0 ||
      cell.x >= cols ||
      cell.y < 0 ||
      cell.y >= rows
    ) {
      continue;
    }
    const px = offsetX + cell.x * cellSize;
    const py = offsetY + cell.y * cellSize;

    if (cell.fog === 'hidden') {
      ctx.fillStyle = bgFill;
      ctx.fillRect(px, py, cellSize, cellSize);
      continue;
    }
    if (!cell.walkable) {
      ctx.fillStyle = cell.fog === 'visible' ? wallVisibleFill : wallExploredFill;
      ctx.fillRect(px, py, cellSize, cellSize);
      continue;
    }
    ctx.fillStyle = cell.fog === 'visible' ? floorVisibleFill : floorExploredFill;
    ctx.fillRect(px, py, cellSize, cellSize);
    if (cell.fog === 'visible' && cell.hasLantern) {
      ctx.fillStyle = lanternTintFill;
      ctx.fillRect(px, py, cellSize, cellSize);
    }
  }

  const strokeWallFogLayer = (targetFog: 1 | 2, strokeStyle: string): void => {
    let started = false;
    for (let y = 0; y < rows; y += 1) {
      const rowOffset = y * cols;
      const py = offsetY + y * cellSize;
      for (let x = 0; x < cols; x += 1) {
        if (walkableGrid[rowOffset + x] !== targetFog) continue;
        const nWalk = y > 0 && walkableGrid[rowOffset - cols + x] !== 0;
        const sWalk = y + 1 < rows && walkableGrid[rowOffset + cols + x] !== 0;
        const wWalk = x > 0 && walkableGrid[rowOffset + x - 1] !== 0;
        const eWalk = x + 1 < cols && walkableGrid[rowOffset + x + 1] !== 0;
        if (nWalk && sWalk && wWalk && eWalk) continue;
        if (!started) {
          started = true;
          ctx.strokeStyle = strokeStyle;
          ctx.lineWidth = 1;
          ctx.beginPath();
        }
        const px = offsetX + x * cellSize;
        if (!nWalk) {
          ctx.moveTo(px, py + 0.5);
          ctx.lineTo(px + cellSize, py + 0.5);
        }
        if (!sWalk) {
          ctx.moveTo(px, py + cellSize - 0.5);
          ctx.lineTo(px + cellSize, py + cellSize - 0.5);
        }
        if (!wWalk) {
          ctx.moveTo(px + 0.5, py);
          ctx.lineTo(px + 0.5, py + cellSize);
        }
        if (!eWalk) {
          ctx.moveTo(px + cellSize - 0.5, py);
          ctx.lineTo(px + cellSize - 0.5, py + cellSize);
        }
      }
    }
    if (started) ctx.stroke();
  };
  strokeWallFogLayer(1, wallExploredStroke);
  strokeWallFogLayer(2, wallVisibleStroke);

  const rimSegments = spy.segments.map(
    (s) => `${s.strokeStyle}|${s.x0.toFixed(4)},${s.y0.toFixed(4)}->${s.x1.toFixed(4)},${s.y1.toFixed(4)}`,
  );

  return {
    buffer: rasterizeOpsToBuffer(minimapW, minimapH, spy.rasterOps),
    rimSegments,
  };
}

/**
 * Extracts only the terrain fillRects + wall-rim stroke segments from the live HUD
 * minimap spy (filtering out survey frame & Pass 2/3 marker/player stroke lines)
 * so we compare exact terrain + rim pixel output against the reference renderer.
 */
function extractHudTerrainAndRimOps(
  spy: CanvasSpy,
  floor: number,
): { readonly ops: readonly RasterOp[]; readonly rimSegments: readonly string[] } {
  const resolvedFloor = resolveFloorNumber(floor);
  const mm = getFloorMinimapPalette(resolvedFloor);
  const isFloorOne = resolvedFloor === 1;
  const wallVisibleStroke = isFloorOne ? PALETTE.textMuted : mm.wallRim;
  const wallExploredStroke = isFloorOne ? withAlpha(PALETTE.borderStrong, 1) : mm.wallRimExplored;

  const ops: RasterOp[] = [];
  const rimSegments: string[] = [];
  for (const op of spy.rasterOps) {
    if (op.kind === 'fillRect') {
      ops.push(op);
    } else if (
      op.kind === 'segment' &&
      (op.seg.strokeStyle === wallVisibleStroke || op.seg.strokeStyle === wallExploredStroke)
    ) {
      ops.push(op);
      const s = op.seg;
      rimSegments.push(
        `${s.strokeStyle}|${s.x0.toFixed(4)},${s.y0.toFixed(4)}->${s.x1.toFixed(4)},${s.y1.toFixed(4)}`,
      );
    }
  }
  return { ops, rimSegments };
}

function countMismatchedPixels(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let mismatches = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (
      a[i] !== b[i] ||
      a[i + 1] !== b[i + 1] ||
      a[i + 2] !== b[i + 2] ||
      a[i + 3] !== b[i + 3]
    ) {
      mismatches += 1;
    }
  }
  return mismatches;
}

// =============================================================================
// Lightweight Headless DOM Harness (tracks DOM writes per element)
// =============================================================================

interface ListenerRecord {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

interface DocState {
  activeElement: FakeElement | null;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public isConnected = true;
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = 0;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public readonly dataset: Record<string, string | undefined>;
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerRecord[] = [];
  public canvasSpy: CanvasSpy | null = null;

  public writeCount = 0;
  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _title = '';
  private _textContent = '';
  public readonly style: Record<string, string>;
  private readonly docState: DocState;

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this._className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) {
        tokens.push(token);
        this.className = tokens.join(' ');
      } else if (!want && has) {
        tokens.splice(tokens.indexOf(token), 1);
        this.className = tokens.join(' ');
      }
      return want;
    },
    contains: (token: string): boolean => this._className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tagName: string, docState: DocState) {
    super();
    this.tagName = tagName.toUpperCase();
    this.docState = docState;
    const rawStyle: Record<string, string> = {};
    this.style = new Proxy(rawStyle, {
      set: (target, prop, val) => {
        this.writeCount += 1;
        target[String(prop)] = String(val);
        return true;
      },
    });
    const rawDataset: Record<string, string | undefined> = {};
    this.dataset = new Proxy(rawDataset, {
      set: (target, prop, val) => {
        this.writeCount += 1;
        target[String(prop)] = val === undefined ? undefined : String(val);
        return true;
      },
      deleteProperty: (target, prop) => {
        this.writeCount += 1;
        delete target[String(prop)];
        return true;
      },
    });
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this.writeCount += 1;
    this._className = val;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this.writeCount += 1;
    this._hidden = val;
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public set disabled(val: boolean) {
    this.writeCount += 1;
    this._disabled = val;
  }

  public get title(): string {
    return this._title;
  }

  public set title(val: string) {
    this.writeCount += 1;
    this._title = val;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.writeCount += 1;
    this._textContent = val;
  }

  public get lastElementChild(): FakeElement | null {
    return this.children.length > 0 ? this.children[this.children.length - 1]! : null;
  }

  public setAttribute(name: string, value: string): void {
    this.writeCount += 1;
    this.attributes.set(name, String(value));
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.writeCount += 1;
    this.attributes.delete(name);
  }

  public appendChild(child: FakeElement): FakeElement {
    if (child.parentNode instanceof FakeElement) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.writeCount += 1;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
  }

  public focus(): void {
    this.docState.activeElement = this;
  }

  public contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : '';
    let cur: FakeElement | null = this;
    while (cur) {
      if (cls && cur.classList.contains(cls)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public addEventListener(type: string, listener: (e: unknown) => void, capture = false): void {
    this.listeners.push({ type, listener, capture });
  }

  public removeEventListener(type: string, listener: (e: unknown) => void, capture = false): void {
    const idx = this.listeners.findIndex(
      (r) => r.type === type && r.listener === listener && r.capture === capture,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || kind !== '2d') return null;
    if (!this.canvasSpy) {
      this.canvasSpy = createCanvasSpy();
    }
    return this.canvasSpy.ctx;
  }

  public findAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.findAll(pred, out);
    return out;
  }

  public findByClass(cls: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(cls))[0] ?? null;
  }

  public subtreeWriteCount(): number {
    let total = this.writeCount;
    for (const c of this.children) total += c.subtreeWriteCount();
    return total;
  }

  public resetSubtreeWriteCount(): void {
    this.writeCount = 0;
    for (const c of this.children) c.resetSubtreeWriteCount();
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  setViewport(w: number, h: number, dpr?: number): void;
  dispatchResize(): void;
  restore(): void;
}

function installTestDom(opts?: { innerWidth?: number; innerHeight?: number; dpr?: number }): InstalledDom {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevNode = (globalThis as Record<string, unknown>).Node;

  const docState: DocState = { activeElement: null };
  const host = new FakeElement('div', docState);
  const windowListeners: ListenerRecord[] = [];
  const docListeners: ListenerRecord[] = [];

  const fakeWin: Record<string, unknown> = {
    innerWidth: opts?.innerWidth ?? 1280,
    innerHeight: opts?.innerHeight ?? 720,
    devicePixelRatio: opts?.dpr ?? 1,
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    addEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      windowListeners.push({ type, listener, capture });
    },
    removeEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      const idx = windowListeners.findIndex(
        (r) => r.type === type && r.listener === listener && r.capture === capture,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  const fakeDoc: Record<string, unknown> = {
    get activeElement() {
      return docState.activeElement;
    },
    createElement(tag: string) {
      return new FakeElement(tag, docState);
    },
    addEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      docListeners.push({ type, listener, capture });
    },
    removeEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      const idx = docListeners.findIndex(
        (r) => r.type === type && r.listener === listener && r.capture === capture,
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };

  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).Node = FakeNode;

  return {
    host,
    setViewport(w: number, h: number, dpr?: number) {
      fakeWin.innerWidth = w;
      fakeWin.innerHeight = h;
      if (dpr !== undefined) {
        fakeWin.devicePixelRatio = dpr;
      }
    },
    dispatchResize() {
      for (const rec of [...windowListeners]) {
        if (rec.type === 'resize') {
          rec.listener({});
        }
      }
    },
    restore() {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
      (globalThis as Record<string, unknown>).Node = prevNode;
    },
  };
}

let activeDom: InstalledDom | null = null;
afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

function buildLiveExploredRun(seed: number, walkSteps = 12) {
  let state = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
  });
  const dirs = ['right', 'down', 'left', 'up'] as const;
  for (let i = 0; i < walkSteps; i += 1) {
    if (state.phase !== 'explore') break;
    let moved = false;
    for (let d = 0; d < 4; d += 1) {
      const dir = dirs[(i + d) % 4]!;
      const next = step(state, { type: 'move', dir }, CONTENT_PACK);
      if (
        next.phase === 'explore' &&
        (next.dungeon.playerPos.x !== state.dungeon.playerPos.x ||
          next.dungeon.playerPos.y !== state.dungeon.playerPos.y)
      ) {
        state = next;
        moved = true;
        break;
      }
    }
    if (!moved) break;
  }
  return state;
}

// =============================================================================
// 1. 100% Pixel-Exact Parity Across Floors 1-5, Viewports & Edge Cases
// =============================================================================

describe('HUD Minimap Hot-Path Optimization: 100% Pixel-Exact Visual Parity', () => {
  it('matches reference per-cell renderer at EVERY (px, py) across Floors 1-5 on real 44x28 floors and all 3 viewport sizes', () => {
    const viewports: readonly { readonly name: string; readonly w: number; readonly h: number; readonly mmW: number; readonly mmH: number }[] = [
      { name: 'Desktop (164x126, fractional cellSize)', w: 1280, h: 720, mmW: 164, mmH: 126 },
      { name: 'FHD (208x160, integer cellSize=4)', w: 1920, h: 1080, mmW: 208, mmH: 160 },
      { name: 'Compact (152x112, fractional cellSize)', w: 1024, h: 640, mmW: 152, mmH: 112 },
    ];

    const exploredRun = buildLiveExploredRun(2025, 16);
    const liveVm = projectRunStateToViewModel(exploredRun, { content: CONTENT_PACK });
    expect(liveVm.dungeon.width).toBe(44);
    expect(liveVm.dungeon.height).toBe(28);
    expect(liveVm.dungeon.cells.length).toBe(1232);

    // Enrich a couple visible walkable cells with lanterns + markers so every fill bucket is exercised
    const enrichedCells: MinimapCellView[] = liveVm.dungeon.cells.map((c, idx) => {
      if (c.fog === 'visible' && c.walkable && idx % 5 === 0) {
        return { ...c, hasLantern: true };
      }
      return c;
    });

    for (const vp of viewports) {
      activeDom = installTestDom({ innerWidth: vp.w, innerHeight: vp.h, dpr: 1 });
      const hud = mountHud(activeDom.host as unknown as HTMLElement);
      const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;

      const floors: readonly FloorNumber[] = [1, 2, 3, 4, 5];
      for (const floor of floors) {
        const floorDungeon: DungeonView = {
          ...liveVm.dungeon,
          floor,
          cells: enrichedCells,
        };
        minimapCanvas.canvasSpy?.reset();
        hud.update({ ...liveVm, phase: 'explore', battle: null, dungeon: floorDungeon }, { isPreview: false });

        const spy = minimapCanvas.canvasSpy!;
        expect(spy.saveCount()).toBe(spy.restoreCount());
        expect(spy.nonFiniteCount()).toBe(0);
        expect(spy.whiteOrBlackStyleCount()).toBe(0);
        expect(spy.maxShadowBlur()).toBe(0);

        const actualExtracted = extractHudTerrainAndRimOps(spy, floor);
        const actualBuf = rasterizeOpsToBuffer(vp.mmW, vp.mmH, actualExtracted.ops);
        const ref = renderReferenceMinimapTerrainAndRims(vp.mmW, vp.mmH, floorDungeon);

        const mismatched = countMismatchedPixels(actualBuf, ref.buffer);
        expect(
          mismatched,
          `${vp.name} Floor ${floor} must have 0 mismatched pixels vs reference per-cell renderer`,
        ).toBe(0);
        expect(
          actualExtracted.rimSegments,
          `${vp.name} Floor ${floor} wall-rim segments must match reference verbatim`,
        ).toEqual(ref.rimSegments);
      }

      hud.destroy();
      activeDom.restore();
      activeDom = null;
    }
  });

  it('preserves exact last-wins pixel parity for duplicate (x, y) cells (hidden overwriting visible+lantern), adjacent lanterns, and tiny vs large grids', () => {
    activeDom = installTestDom({ innerWidth: 1920, innerHeight: 1080, dpr: 1 });
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;

    // Large 12x10 (>= 64 cells -> span-merged path) with every bucket, adjacent lanterns, and duplicate-coord overwrites
    const buildComplexCells = (w: number, h: number): MinimapCellView[] => {
      const cells: MinimapCellView[] = [];
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          if (x === 0 || y === 0 || x === w - 1 || y === h - 1) {
            cells.push({ x, y, walkable: false, fog: 'hidden', marker: 'none', hasLantern: false });
          } else if (y === 1) {
            cells.push({ x, y, walkable: false, fog: x % 2 === 0 ? 'visible' : 'explored', marker: 'none', hasLantern: false });
          } else if (y === 2) {
            cells.push({
              x,
              y,
              walkable: true,
              fog: 'visible',
              marker: x === 2 ? 'encounter' : x === 3 ? 'vault' : 'none',
              hasLantern: x >= 2 && x <= 4,
              ...(x === 2 ? { chasing: true } : {}),
            });
          } else if (y === 3) {
            cells.push({
              x,
              y,
              walkable: true,
              fog: 'explored',
              marker: x === 2 ? 'trap' : x === 3 ? 'altar' : 'none',
              hasLantern: false,
            });
          } else {
            cells.push({
              x,
              y,
              walkable: true,
              fog: x < 3 ? 'visible' : 'hidden',
              marker: (x === 1 && y === 4
                ? 'secret_room'
                : x === 2 && y === 4
                  ? 'elite_trial'
                  : 'none') as unknown as RoomMarker,
              hasLantern: x === 1 && y === 4,
            });
          }
        }
      }
      // Duplicate (x, y) edge cases:
      // 1) Hidden overwrites visible walkable+lantern at (3, 2) -> must end up bgFill with NO lantern tint!
      cells.push({ x: 3, y: 2, walkable: false, fog: 'hidden', marker: 'none', hasLantern: false });
      // 2) Explored floor overwrites visible wall at (2, 1)
      cells.push({ x: 2, y: 1, walkable: true, fog: 'explored', marker: 'none', hasLantern: false });
      // 3) Visible floor + lantern overwrites hidden at (4, 4)
      cells.push({ x: 4, y: 4, walkable: true, fog: 'visible', marker: 'none', hasLantern: true });
      return cells;
    };

    const configs = [
      { label: 'Large 12x10 (merged spans)', width: 12, height: 10 },
      { label: 'Small 6x6 (direct per-cell)', width: 6, height: 6 },
    ] as const;

    for (const cfg of configs) {
      for (const floor of [1, 3, 5] as const) {
        const dungeon: DungeonView = {
          ...baseVm.dungeon,
          floor,
          width: cfg.width,
          height: cfg.height,
          playerX: 1,
          playerY: 2,
          cells: buildComplexCells(cfg.width, cfg.height),
        };
        minimapCanvas.canvasSpy?.reset();
        hud.update({ ...baseVm, phase: 'explore', battle: null, dungeon }, { isPreview: false });

        const spy = minimapCanvas.canvasSpy!;
        const actualExtracted = extractHudTerrainAndRimOps(spy, floor);
        const actualBuf = rasterizeOpsToBuffer(208, 160, actualExtracted.ops);
        const ref = renderReferenceMinimapTerrainAndRims(208, 160, dungeon);

        expect(
          countMismatchedPixels(actualBuf, ref.buffer),
          `${cfg.label} Floor ${floor} duplicate-coord pixel parity`,
        ).toBe(0);
        expect(actualExtracted.rimSegments).toEqual(ref.rimSegments);
      }
    }

    hud.destroy();
  });
});

// =============================================================================
// 2. RED-BEFORE -> GREEN-AFTER Hot-Path Performance Budgets
// =============================================================================

describe('HUD Minimap & hud.update() Hot-Path Reductions (RED-BEFORE -> GREEN-AFTER)', () => {
  it('cuts real 44x28 (1,232-cell) minimap fillRect calls from ~1,235 to <= 180 (>85% reduction) and fillStyle writes to <= 30', () => {
    activeDom = installTestDom({ innerWidth: 1280, innerHeight: 720, dpr: 1 });
    const hud = mountHud(activeDom.host as unknown as HTMLElement);

    // Turn 1 real 44x28 floor from createRun(2025)
    const runStart = createRun(2025, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const vmStart = projectRunStateToViewModel(runStart, { content: CONTENT_PACK });
    expect(vmStart.dungeon.width).toBe(44);
    expect(vmStart.dungeon.height).toBe(28);
    expect(vmStart.dungeon.cells.length).toBe(1232);

    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
    hud.update(vmStart, { isPreview: false });

    const spy = minimapCanvas.canvasSpy!;
    const turn1FillRects = spy.fillRects.length;
    const turn1FillStyles = spy.fillStyleWrites();

    // RED-BEFORE: ~1,233 fillRects & ~1,238 fillStyle writes!
    // GREEN-AFTER: <= 180 fillRects (>85% reduction) & <= 30 fillStyle writes!
    expect(
      turn1FillRects,
      `Turn-1 44x28 fillRect count (${turn1FillRects}) must be <= 180 (>85% below ~1,235 baseline)`,
    ).toBeLessThanOrEqual(180);
    expect(
      turn1FillStyles,
      `Turn-1 44x28 fillStyle writes (${turn1FillStyles}) must be <= 30`,
    ).toBeLessThanOrEqual(30);

    // Also verify after exploring 14 steps (more visible + explored corridors & rooms)
    const runExplored = buildLiveExploredRun(2025, 14);
    const vmExplored = projectRunStateToViewModel(runExplored, { content: CONTENT_PACK });
    spy.reset();
    hud.update(vmExplored, { isPreview: false });

    const exploredFillRects = spy.fillRects.length;
    const exploredFillStyles = spy.fillStyleWrites();
    expect(
      exploredFillRects,
      `Explored 44x28 fillRect count (${exploredFillRects}) must be <= 180`,
    ).toBeLessThanOrEqual(180);
    expect(
      exploredFillStyles,
      `Explored 44x28 fillStyle writes (${exploredFillStyles}) must be <= 35`,
    ).toBeLessThanOrEqual(35);

    hud.destroy();
  });

  it('scans dungeon.cells in <= 2 passes total during hud.update() (1x combined hash+legend scan, 1x renderMinimap) instead of 8 passes', () => {
    activeDom = installTestDom({ innerWidth: 1280, innerHeight: 720, dpr: 1 });
    const hud = mountHud(activeDom.host as unknown as HTMLElement);

    const run = createRun(2025, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });

    let elementReads = 0;
    const trackedCells = new Proxy(vm.dungeon.cells, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          elementReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    hud.update({ ...vm, dungeon: { ...vm.dungeon, cells: trackedCells } }, { isPreview: false });

    // RED-BEFORE: 5x dungeonHas* + 1x hashMinimapCells + 2x renderMinimap = ~9,856 reads!
    // GREEN-AFTER: 1x combined hash+legend scan + 1x renderMinimap index pass = 2,464 reads (<= 2,600)!
    expect(
      elementReads,
      `dungeon.cells element reads (${elementReads}) must be <= 2,600 (<= 2 passes over 1,232 cells)`,
    ).toBeLessThanOrEqual(2600);

    // Steady identical snapshot (new dungeon object, same cells) hits hash cache and scans ONLY 1 pass!
    elementReads = 0;
    hud.update({ ...vm, dungeon: { ...vm.dungeon, cells: trackedCells } }, { isPreview: false });
    expect(
      elementReads,
      `Cache-hit dungeon.cells element reads (${elementReads}) must be <= 1,300 (1 single scan)`,
    ).toBeLessThanOrEqual(1300);

    hud.destroy();
  });

  it('isolates dungeon.turn updates in the top bar so explore steps incur <= 2 top-bar DOM writes instead of ~25', () => {
    activeDom = installTestDom({ innerWidth: 1280, innerHeight: 720, dpr: 1 });
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const run = createRun(2025, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const vm1 = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    hud.update(vm1, { isPreview: false });

    const topBar = activeDom.host.findByClass('nc-topbar')!;
    expect(topBar).not.toBeNull();
    topBar.resetSubtreeWriteCount();

    // Advance only turn (+1) while floor, codex, save, audio, motion are unchanged
    const vm2 = {
      ...vm1,
      dungeon: {
        ...vm1.dungeon,
        turn: vm1.dungeon.turn + 1,
      },
    };
    hud.update(vm2, { isPreview: false });

    const topBarWrites = topBar.subtreeWriteCount();
    // RED-BEFORE: ~22-25 DOM writes across every pill/button in nc-topbar!
    // GREEN-AFTER: exactly 1 DOM write (turnValue.textContent)!
    expect(
      topBarWrites,
      `Steady-turn explore step top-bar DOM writes (${topBarWrites}) must be <= 2`,
    ).toBeLessThanOrEqual(2);
    expect(topBar.textContent).toContain(String(vm2.dungeon.turn));

    hud.destroy();
  });
});

// =============================================================================
// 3. Boundary Safety, 5-Legend Toggles, Resize/DPR & Static Redlines
// =============================================================================

describe('HUD Minimap Boundary Safety, Conditional Legend, Resize/DPR & Redlines', () => {
  it('handles empty cells, out-of-bounds/NaN coords safely without throwing or emitting non-finite canvas args', () => {
    activeDom = installTestDom({ innerWidth: 1280, innerHeight: 720, dpr: 1 });
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;

    // Empty cells
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: { ...baseVm.dungeon, width: 10, height: 10, cells: [] },
      },
      { isPreview: false },
    );
    const spy = minimapCanvas.canvasSpy!;
    expect(spy.nonFiniteCount()).toBe(0);
    expect(spy.saveCount()).toBe(spy.restoreCount());
    expect(spy.fillRects.length).toBe(1); // backdrop only

    // Out-of-bounds, NaN/Infinity & fractional coords (B1: fractional coords must never poison min/max row/col bounds!)
    for (const gridDim of [11, 10]) {
      const validCells: MinimapCellView[] = [
        { x: 2, y: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
        { x: 3, y: 2, walkable: false, fog: 'explored', marker: 'none', hasLantern: false },
      ];
      spy.reset();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: {
            ...baseVm.dungeon,
            width: gridDim,
            height: gridDim,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: validCells,
          },
        },
        { isPreview: false },
      );
      const expectedFillRects = spy.fillRects.map((r) => ({ ...r }));
      const expectedSegments = spy.segments.map((s) => ({ ...s }));
      expect(expectedFillRects.length).toBe(4); // backdrop + wallExplored + floorVisible + lanternTint
      expect(expectedSegments.length).toBeGreaterThanOrEqual(4); // survey ticks + 4 wall-rim segments

      spy.reset();
      const malformedCells: MinimapCellView[] = [
        { x: -1, y: 2, walkable: true, fog: 'visible', marker: 'encounter', hasLantern: true },
        { x: 99, y: 2, walkable: true, fog: 'visible', marker: 'vault', hasLantern: false },
        { x: Number.NaN, y: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 2, y: Number.POSITIVE_INFINITY, walkable: false, fog: 'explored', marker: 'none', hasLantern: false },
        { x: 0.5, y: 1.5, walkable: true, fog: 'visible', marker: 'none', hasLantern: true },
        ...validCells,
      ];
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: {
            ...baseVm.dungeon,
            width: gridDim,
            height: gridDim,
            playerX: Number.NaN,
            playerY: Number.NaN,
            cells: malformedCells,
          },
        },
        { isPreview: false },
      );
      expect(spy.nonFiniteCount()).toBe(0);
      expect(spy.saveCount()).toBe(spy.restoreCount());
      expect(
        spy.fillRects,
        `grid ${gridDim}x${gridDim}: fractional coords must not wipe or shift valid integer terrain/lantern fills`,
      ).toEqual(expectedFillRects);
      expect(
        spy.segments,
        `grid ${gridDim}x${gridDim}: fractional coords must not wipe wall perimeter rims`,
      ).toEqual(expectedSegments);
    }

    hud.destroy();
  });

  it('toggles all 5 conditional legend items accurately via single-pass scan (vault, trap, altar, elite/elite_trial, secret/secret_room)', () => {
    activeDom = installTestDom({ innerWidth: 1280, innerHeight: 720, dpr: 1 });
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    const legendChecks: readonly { readonly marker: RoomMarker; readonly label: string }[] = [
      { marker: 'vault', label: '宝库' },
      { marker: 'trap', label: '机关' },
      { marker: 'altar', label: '血契' },
      { marker: 'elite', label: '试炼' },
      { marker: 'elite_trial' as unknown as RoomMarker, label: '试炼' },
      { marker: 'secret', label: '暗室' },
      { marker: 'secret_room' as unknown as RoomMarker, label: '暗室' },
    ];

    for (const item of legendChecks) {
      // Hidden cell must NOT reveal conditional legend item
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: {
            ...baseVm.dungeon,
            width: 8,
            height: 8,
            cells: [{ x: 2, y: 2, walkable: true, fog: 'hidden', marker: item.marker, hasLantern: false }],
          },
        },
        { isPreview: false },
      );
      const legendEls = activeDom.host.findAll((el) => el.classList.contains('nc-legend-item'));
      const targetEl = legendEls.find((el) => el.textContent.includes(item.label))!;
      expect(targetEl.hidden, `hidden '${item.marker}' must keep '${item.label}' legend hidden`).toBe(true);

      // Explored/visible cell MUST reveal conditional legend item
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: {
            ...baseVm.dungeon,
            width: 8,
            height: 8,
            cells: [{ x: 2, y: 2, walkable: true, fog: 'explored', marker: item.marker, hasLantern: false }],
          },
        },
        { isPreview: false },
      );
      expect(targetEl.hidden, `explored '${item.marker}' must show '${item.label}' legend`).toBe(false);
    }

    hud.destroy();
  });

  it('repaints cleanly on viewport resize and DPR changes while skipping steady frames with 0 Uint8Array allocations', () => {
    activeDom = installTestDom({ innerWidth: 1280, innerHeight: 720, dpr: 1 });
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const run = createRun(2025, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;

    hud.update(vm, { isPreview: false });
    const spy = minimapCanvas.canvasSpy!;
    expect(minimapCanvas.width).toBe(164);
    expect(minimapCanvas.height).toBe(126);

    // Steady frame -> 0 repaints
    spy.reset();
    hud.update(vm, { isPreview: false });
    expect(spy.fillRects.length).toBe(0);

    // Resize to FHD + DPR=2 -> repaints with 416x320 backing store and 0 Uint8Array allocations
    const OriginalUint8Array = globalThis.Uint8Array;
    let allocCount = 0;
    const WrappedUint8Array = new Proxy(OriginalUint8Array, {
      construct(target, args, newTarget) {
        allocCount += 1;
        return Reflect.construct(target, args, newTarget);
      },
    });
    Object.defineProperty(globalThis, 'Uint8Array', {
      value: WrappedUint8Array,
      configurable: true,
      writable: true,
    });
    try {
      spy.reset();
      activeDom.setViewport(1920, 1080, 2);
      activeDom.dispatchResize();
      expect(minimapCanvas.width).toBe(416);
      expect(minimapCanvas.height).toBe(320);
      expect(spy.fillRects.length).toBeGreaterThan(0);
      expect(spy.fillRects.length).toBeLessThanOrEqual(180);

      // Resize down to Compact + DPR=1 -> repaints with 152x112
      spy.reset();
      activeDom.setViewport(1024, 640, 1);
      activeDom.dispatchResize();
      expect(minimapCanvas.width).toBe(152);
      expect(minimapCanvas.height).toBe(112);
      expect(spy.fillRects.length).toBeGreaterThan(0);
      expect(spy.fillRects.length).toBeLessThanOrEqual(180);

      expect(allocCount, 'Resize/DPR repaints at <= high-water grid size must allocate 0 Uint8Arrays').toBe(0);
    } finally {
      Object.defineProperty(globalThis, 'Uint8Array', {
        value: OriginalUint8Array,
        configurable: true,
        writable: true,
      });
    }

    hud.destroy();
  });

  it('[Audit-E4] guards renderMinimap against extreme or overflowing cols*rows dimensions without RangeError or giant Uint8Array allocations', () => {
    activeDom = installTestDom({ innerWidth: 1280, innerHeight: 720, dpr: 1 });
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const run = createRun(2025, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const baseVm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;

    const OriginalUint8Array = globalThis.Uint8Array;
    const allocatedLengths: number[] = [];
    const WrappedUint8Array = new Proxy(OriginalUint8Array, {
      construct(target, args, newTarget) {
        if (typeof args[0] === 'number') {
          allocatedLengths.push(args[0]);
        }
        return Reflect.construct(target, args, newTarget);
      },
    });
    Object.defineProperty(globalThis, 'Uint8Array', {
      value: WrappedUint8Array,
      configurable: true,
      writable: true,
    });

    try {
      // 1. 100_000 x 100_000 (cols*rows = 1e10) with empty cells must not throw RangeError or OOM
      const giantEmptyVm = {
        ...baseVm,
        dungeon: {
          ...baseVm.dungeon,
          width: 100_000,
          height: 100_000,
          playerX: 0,
          playerY: 0,
          cells: [],
        },
      };
      expect(() => hud.update(giantEmptyVm, { isPreview: false })).not.toThrow();
      const spy = minimapCanvas.canvasSpy!;
      expect(spy.fillRects.length).toBeGreaterThan(0);
      expect(spy.nonFiniteCount()).toBe(0);

      // 2. Overflowing finite product (1e200 x 1e200 -> Infinity) & Infinity width must not throw
      spy.reset();
      const overflowVm = {
        ...baseVm,
        dungeon: {
          ...baseVm.dungeon,
          width: 1e200,
          height: 1e200,
          playerX: 0,
          playerY: 0,
          cells: [],
        },
      };
      expect(() => hud.update(overflowVm, { isPreview: false })).not.toThrow();
      expect(spy.nonFiniteCount()).toBe(0);

      spy.reset();
      const infVm = {
        ...baseVm,
        dungeon: {
          ...baseVm.dungeon,
          width: Number.POSITIVE_INFINITY,
          height: 10,
          playerX: 0,
          playerY: 0,
          cells: [],
        },
      };
      expect(() => hud.update(infVm, { isPreview: false })).not.toThrow();
      expect(spy.nonFiniteCount()).toBe(0);

      // 3. Sparse giant map with valid visible walkable/wall/marker cells still renders cleanly without giant TypedArray
      spy.reset();
      const sparseGiantVm = {
        ...baseVm,
        dungeon: {
          ...baseVm.dungeon,
          width: 100_000,
          height: 100_000,
          playerX: 50_000,
          playerY: 50_000,
          cells: [
            { x: 50_000, y: 50_000, walkable: true, fog: 'visible' as const, marker: 'none' as const, hasLantern: true },
            { x: 50_001, y: 50_000, walkable: false, fog: 'visible' as const, marker: 'none' as const, hasLantern: false },
            { x: 50_000, y: 50_001, walkable: true, fog: 'visible' as const, marker: 'altar' as const, hasLantern: false },
          ],
        },
      };
      expect(() => hud.update(sparseGiantVm, { isPreview: false })).not.toThrow();
      // Background fillRect + 3 terrain cells + 1 lantern tint fillRect = at least 5 fillRects
      expect(spy.fillRects.length).toBeGreaterThanOrEqual(5);
      expect(spy.nonFiniteCount()).toBe(0);

      // Module scratch Uint8Array must NEVER exceed bounded 65536-cell cap
      for (const len of allocatedLengths) {
        expect(len).toBeLessThanOrEqual(65_536);
      }
    } finally {
      Object.defineProperty(globalThis, 'Uint8Array', {
        value: OriginalUint8Array,
        configurable: true,
        writable: true,
      });
      hud.destroy();
    }
  });

  it('enforces all static redlines across src/ui/hud.ts and tests/perf-hud-minimap-hotpath.test.ts', () => {
    const files = ['src/ui/hud.ts', 'tests/perf-hud-minimap-hotpath.test.ts'] as const;
    const anyWord = ['a', 'ny'].join('');
    const anyTypePattern = new RegExp(`:\\s*${anyWord}\\b|\\bas\\s+${anyWord}\\b|<${anyWord}>`);
    const pureWhitePattern = new RegExp(`['"]#${'f'.repeat(3)}(?:${'f'.repeat(3)})?['"]`, 'i');
    const pureBlackPattern = new RegExp(`['"]#${'0'.repeat(3)}(?:${'0'.repeat(3)})?['"]`, 'i');
    const tsIgnoreToken = ['@ts', 'ignore'].join('-');
    const tsExpectToken = ['@ts', 'expect-error'].join('-');
    const eslintDisableToken = ['eslint', 'disable'].join('-');
    const mathRandomToken = ['Math', 'random'].join('.');

    for (const relPath of files) {
      const src = fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
      expect(anyTypePattern.test(src), `${relPath} must not contain banned type escape`).toBe(false);
      expect(src.includes(tsIgnoreToken), `${relPath} must not contain ${tsIgnoreToken}`).toBe(false);
      expect(src.includes(tsExpectToken), `${relPath} must not contain ${tsExpectToken}`).toBe(false);
      expect(src.includes(eslintDisableToken), `${relPath} must not contain ${eslintDisableToken}`).toBe(false);
      expect(pureWhitePattern.test(src), `${relPath} must not contain pure white hex`).toBe(false);
      expect(pureBlackPattern.test(src), `${relPath} must not contain pure black hex`).toBe(false);
      expect(src.includes(mathRandomToken), `${relPath} must not contain ${mathRandomToken}`).toBe(false);
      expect(findForbiddenTerm(src), `${relPath} must not contain forbidden terms`).toBeNull();
    }

    const hudSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/hud.ts'), 'utf8');
    expect(hudSrc.includes('shadowBlur'), 'src/ui/hud.ts must not use shadowBlur').toBe(false);
  });
});
