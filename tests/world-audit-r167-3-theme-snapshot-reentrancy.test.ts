import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
  FLOOR_THEMES,
  drawThemedFloorSurface,
  drawThemedWallCapRelief,
  type CorridorAxis,
  type FloorNumber,
  type FloorSurfaceMotif,
  type FloorThemePalette,
  type FloorThemeSpec,
} from '../src/render/floorThemes';

// =============================================================================
// Distinct Synthetic Custom Theme Factory (Zero Palette Overlap With A/B/C/D
// Or Canonical FLOOR_THEMES[1..5] / Architecture Pigments)
// =============================================================================

type PaletteTag = 'A' | 'B' | 'C' | 'D';

const HASH_PREFIX = String.fromCharCode(35);
const SET_DASH_PROP = ['set', 'LineDash'].join('');

function byteToHex(value: number): string {
  const clamped = Math.max(0, Math.min(255, Math.floor(value)));
  const hex = clamped.toString(16).toUpperCase();
  return hex.length === 1 ? '0' + hex : hex;
}

function makeHex(r: number, g: number, b: number): string {
  return HASH_PREFIX + byteToHex(r) + byteToHex(g) + byteToHex(b);
}

function createDistinctPalette(r: number, gBase: number, b: number): FloorThemePalette {
  return {
    abyssBg: makeHex(r, gBase + 0, b),
    abyssGlint: makeHex(r, gBase + 1, b),
    floorBase: makeHex(r, gBase + 2, b),
    floorWash: makeHex(r, gBase + 3, b),
    wallFace: makeHex(r, gBase + 4, b),
    wallCap: makeHex(r, gBase + 5, b),
    wallShadowInk: makeHex(r, gBase + 6, b),
    wallTrimSubtle: makeHex(r, gBase + 7, b),
    wallTrimStrong: makeHex(r, gBase + 8, b),
    wallRimColor: makeHex(r, gBase + 9, b),
    accentDark: makeHex(r, gBase + 10, b),
    accentMid: makeHex(r, gBase + 11, b),
    accentBright: makeHex(r, gBase + 12, b),
    crackInk: makeHex(r, gBase + 13, b),
    lanternCorePrimary: makeHex(r, gBase + 14, b),
    lanternCoreBright: makeHex(r, gBase + 15, b),
    lanternCoreMuted: makeHex(r, gBase + 16, b),
  };
}

function createCustomTheme(motif: FloorSurfaceMotif, tag: PaletteTag): FloorThemeSpec {
  const palette =
    tag === 'A'
      ? createDistinctPalette(0x11, 0x01, 0x41)
      : tag === 'B'
        ? createDistinctPalette(0x22, 0x21, 0x82)
        : tag === 'C'
          ? createDistinctPalette(0x33, 0x41, 0xc3)
          : createDistinctPalette(0x44, 0x61, 0xd4);
  return {
    floor: 1,
    id: 'courtyard',
    title: 'custom-' + tag,
    englishTitle: 'Custom ' + tag,
    motif,
    palette,
  };
}

function detectPaletteTag(style: string): PaletteTag | null {
  const upper = style.toUpperCase();
  if (upper.startsWith(HASH_PREFIX + '11') && upper.endsWith('41')) return 'A';
  if (upper.startsWith(HASH_PREFIX + '22') && upper.endsWith('82')) return 'B';
  if (upper.startsWith(HASH_PREFIX + '33') && upper.endsWith('C3')) return 'C';
  if (upper.startsWith(HASH_PREFIX + '44') && upper.endsWith('D4')) return 'D';
  if (style.startsWith('rgba(17, ') && style.indexOf(', 65, ') > 0) return 'A';
  if (style.startsWith('rgba(34, ') && style.indexOf(', 130, ') > 0) return 'B';
  if (style.startsWith('rgba(51, ') && style.indexOf(', 195, ') > 0) return 'C';
  if (style.startsWith('rgba(68, ') && style.indexOf(', 212, ') > 0) return 'D';
  return null;
}

// =============================================================================
// Re-Entrancy-Capable Canvas2D Recording Harness
// =============================================================================

interface RecordedPaint {
  readonly kind: 'fillRect' | 'strokeRect' | 'fill' | 'stroke';
  readonly style: string;
  readonly lineWidth: number;
  readonly lineCap: CanvasLineCap;
  readonly lineJoin: CanvasLineJoin;
}

interface CtxHooks {
  onFillRect?(callIndex: number, ctx: CanvasRenderingContext2D): void;
  onStroke?(callIndex: number, ctx: CanvasRenderingContext2D): void;
  onFill?(callIndex: number, ctx: CanvasRenderingContext2D): void;
  onGetLineDash?(callIndex: number, ctx: CanvasRenderingContext2D): void;
  readonly throwOnGetLineDash?: boolean;
  readonly throwOnLineCapGet?: boolean;
  readonly throwOnFillRect?: boolean;
  readonly throwOnStroke?: boolean;
  readonly initialDash?: readonly number[];
  readonly initialLineCap?: CanvasLineCap;
  readonly initialLineJoin?: CanvasLineJoin;
  readonly initialLineWidth?: number;
  readonly initialStrokeStyle?: string;
}

interface RecordingCtxHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly paints: RecordedPaint[];
  readonly ops: string[];
  getSaveDepth(): number;
  getDash(): readonly number[];
  getPaintCount(): number;
}

function copyNumbers(values: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i];
    if (v !== undefined) {
      out[out.length] = v;
    }
  }
  return out;
}

function createRecordingCtx(hooks?: CtxHooks): RecordingCtxHandle {
  const paints: RecordedPaint[] = [];
  const ops: string[] = [];

  let saveDepth = 0;
  let fillStyle: unknown = HASH_PREFIX + '000000';
  let strokeStyle: unknown =
    hooks !== undefined && hooks.initialStrokeStyle !== undefined
      ? hooks.initialStrokeStyle
      : HASH_PREFIX + '000000';
  let lineWidth =
    hooks !== undefined && hooks.initialLineWidth !== undefined ? hooks.initialLineWidth : 1;
  let lineCap: CanvasLineCap =
    hooks !== undefined && hooks.initialLineCap !== undefined ? hooks.initialLineCap : 'butt';
  let lineJoin: CanvasLineJoin =
    hooks !== undefined && hooks.initialLineJoin !== undefined ? hooks.initialLineJoin : 'miter';
  let activeDash: number[] =
    hooks !== undefined && hooks.initialDash !== undefined ? copyNumbers(hooks.initialDash) : [];

  let fillRectCalls = 0;
  let strokeCalls = 0;
  let fillCalls = 0;
  let getLineDashCalls = 0;

  interface SavedState {
    readonly fillStyle: unknown;
    readonly strokeStyle: unknown;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly activeDash: number[];
  }
  const stack: SavedState[] = [];

  function pushOp(entry: string): void {
    ops[ops.length] = entry;
  }

  function pushPaint(entry: RecordedPaint): void {
    paints[paints.length] = entry;
  }

  function styleToString(val: unknown): string {
    return typeof val === 'string' ? val : 'non-string';
  }

  const raw: Record<string, unknown> = {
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
      if (hooks !== undefined && hooks.throwOnLineCapGet === true) {
        throw Error('injected-lineCap-getter-boom');
      }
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
    save(): void {
      saveDepth += 1;
      stack[stack.length] = {
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        activeDash: copyNumbers(activeDash),
      };
      pushOp('save');
    },
    restore(): void {
      saveDepth -= 1;
      const snap = stack.pop();
      if (snap !== undefined) {
        fillStyle = snap.fillStyle;
        strokeStyle = snap.strokeStyle;
        lineWidth = snap.lineWidth;
        lineCap = snap.lineCap;
        lineJoin = snap.lineJoin;
        activeDash = snap.activeDash;
      }
      pushOp('restore');
    },
    beginPath(): void {
      pushOp('beginPath');
    },
    closePath(): void {
      pushOp('closePath');
    },
    moveTo(x: number, y: number): void {
      pushOp('M(' + x.toFixed(2) + ',' + y.toFixed(2) + ')');
    },
    lineTo(x: number, y: number): void {
      pushOp('L(' + x.toFixed(2) + ',' + y.toFixed(2) + ')');
    },
    rect(x: number, y: number, w: number, h: number): void {
      pushOp('R(' + x.toFixed(2) + ',' + y.toFixed(2) + ',' + w.toFixed(2) + ',' + h.toFixed(2) + ')');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      pushOp(
        'A(' + x.toFixed(2) + ',' + y.toFixed(2) + ',' + r.toFixed(2) + ',' + sa.toFixed(2) + ',' + ea.toFixed(2) + ')',
      );
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, sa: number, ea: number): void {
      pushOp(
        'E(' +
          x.toFixed(2) +
          ',' +
          y.toFixed(2) +
          ',' +
          rx.toFixed(2) +
          ',' +
          ry.toFixed(2) +
          ',' +
          rot.toFixed(2) +
          ',' +
          sa.toFixed(2) +
          ',' +
          ea.toFixed(2) +
          ')',
      );
    },
    translate(dx: number, dy: number): void {
      pushOp('T(' + dx.toFixed(2) + ',' + dy.toFixed(2) + ')');
    },
    scale(kx: number, ky: number): void {
      pushOp('S(' + kx.toFixed(2) + ',' + ky.toFixed(2) + ')');
    },
    rotate(angle: number): void {
      pushOp('ROT(' + angle.toFixed(3) + ')');
    },
    getLineDash(): number[] {
      getLineDashCalls += 1;
      if (hooks !== undefined && hooks.throwOnGetLineDash === true) {
        throw Error('injected-getLineDash-boom');
      }
      if (hooks !== undefined && hooks.onGetLineDash !== undefined) {
        hooks.onGetLineDash(getLineDashCalls, raw as unknown as CanvasRenderingContext2D);
      }
      return copyNumbers(activeDash);
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      fillRectCalls += 1;
      if (hooks !== undefined && hooks.throwOnFillRect === true) {
        throw Error('injected-fillRect-boom');
      }
      const st = styleToString(fillStyle);
      pushPaint({ kind: 'fillRect', style: st, lineWidth, lineCap, lineJoin });
      pushOp('fillRect(' + x.toFixed(2) + ',' + y.toFixed(2) + ',' + w.toFixed(2) + ',' + h.toFixed(2) + ',' + st + ')');
      if (hooks !== undefined && hooks.onFillRect !== undefined) {
        hooks.onFillRect(fillRectCalls, raw as unknown as CanvasRenderingContext2D);
      }
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      const st = styleToString(strokeStyle);
      pushPaint({ kind: 'strokeRect', style: st, lineWidth, lineCap, lineJoin });
      pushOp(
        'strokeRect(' + x.toFixed(2) + ',' + y.toFixed(2) + ',' + w.toFixed(2) + ',' + h.toFixed(2) + ',' + st + ')',
      );
    },
    fill(): void {
      fillCalls += 1;
      const st = styleToString(fillStyle);
      pushPaint({ kind: 'fill', style: st, lineWidth, lineCap, lineJoin });
      pushOp('fill(' + st + ')');
      if (hooks !== undefined && hooks.onFill !== undefined) {
        hooks.onFill(fillCalls, raw as unknown as CanvasRenderingContext2D);
      }
    },
    stroke(): void {
      strokeCalls += 1;
      if (hooks !== undefined && hooks.throwOnStroke === true) {
        throw Error('injected-stroke-boom');
      }
      const st = styleToString(strokeStyle);
      pushPaint({ kind: 'stroke', style: st, lineWidth, lineCap, lineJoin });
      pushOp('stroke(' + st + ',lw=' + lineWidth.toFixed(2) + ',cap=' + lineCap + ',join=' + lineJoin + ')');
      if (hooks !== undefined && hooks.onStroke !== undefined) {
        hooks.onStroke(strokeCalls, raw as unknown as CanvasRenderingContext2D);
      }
    },
  };

  raw[SET_DASH_PROP] = function setDashImpl(segments: readonly number[]): void {
    activeDash = copyNumbers(segments);
    pushOp('dash(' + activeDash.join(',') + ')');
  };

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    paints,
    ops,
    getSaveDepth: function getSaveDepthImpl(): number {
      return saveDepth;
    },
    getDash: function getDashImpl(): readonly number[] {
      return copyNumbers(activeDash);
    },
    getPaintCount: function getPaintCountImpl(): number {
      return paints.length;
    },
  };
}

function countTagInPaints(
  paints: readonly RecordedPaint[],
  startIndex: number,
  targetTag: PaletteTag,
): number {
  let count = 0;
  for (let i = startIndex; i < paints.length; i += 1) {
    const paint = paints[i];
    if (paint !== undefined && detectPaletteTag(paint.style) === targetTag) {
      count += 1;
    }
  }
  return count;
}

const ALL_MOTIFS: readonly FloorSurfaceMotif[] = [
  'flagstone',
  'stele_slab',
  'seal_grid',
  'aqueduct_grate',
  'bell_arc',
];

const ALL_AXES: readonly CorridorAxis[] = ['none', 'horizontal', 'vertical'];
const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];

describe('[R167-3][P1]: resolveSafeFloorThemeSnapshot re-entrancy isolation & zero-alloc scratch lifecycle', function () {
  it('1. isolates drawThemedFloorSurface outer custom theme A when ctx.fillRect or ctx.stroke re-entrantly draws custom theme B across all 5 motifs & corridor axes', function () {
    for (let mIdx = 0; mIdx < ALL_MOTIFS.length; mIdx += 1) {
      const motifA = ALL_MOTIFS[mIdx];
      const motifB = ALL_MOTIFS[(mIdx + 2) % ALL_MOTIFS.length];
      if (motifA === undefined || motifB === undefined) continue;
      const themeA = createCustomTheme(motifA, 'A');
      const themeB = createCustomTheme(motifB, 'B');

      for (let aIdx = 0; aIdx < ALL_AXES.length; aIdx += 1) {
        const axis = ALL_AXES[aIdx];
        if (axis === undefined) continue;

        const refA = createRecordingCtx({ initialDash: [4, 2] });
        drawThemedFloorSurface(refA.ctx, themeA, 2, 3, 0, 0, 48, axis);
        expect(refA.paints.length).toBeGreaterThan(2);

        const refB = createRecordingCtx({ initialDash: [6, 3] });
        drawThemedFloorSurface(refB.ctx, themeB, 4, 5, 48, 48, 48, axis);
        expect(refB.paints.length).toBeGreaterThan(2);

        // Trigger re-entrancy on 1st fillRect
        const innerRec = createRecordingCtx({ initialDash: [6, 3] });
        let reenteredAt = -1;
        const outerRec = createRecordingCtx({
          initialDash: [4, 2],
          onFillRect: function onFillRectHook(callIndex: number): void {
            if (callIndex === 1) {
              reenteredAt = outerRec.getPaintCount();
              drawThemedFloorSurface(innerRec.ctx, themeB, 4, 5, 48, 48, 48, axis);
            }
          },
        });
        drawThemedFloorSurface(outerRec.ctx, themeA, 2, 3, 0, 0, 48, axis);

        expect(reenteredAt, 'fillRect hook fired for ' + motifA + '/' + axis).toBeGreaterThan(0);
        expect(innerRec.ops, 'inner B matches refB for ' + motifA + '->' + motifB + '/' + axis).toEqual(refB.ops);
        expect(outerRec.ops, 'outer A matches refA after fillRect re-entry for ' + motifA + '/' + axis).toEqual(
          refA.ops,
        );
        expect(
          countTagInPaints(outerRec.paints, reenteredAt, 'A'),
          'outer A post-reentry paints still emit Theme A tokens (' + motifA + '/' + axis + ')',
        ).toBeGreaterThan(0);
        expect(
          countTagInPaints(outerRec.paints, reenteredAt, 'B'),
          'outer A post-reentry paints emit ZERO Theme B tokens (' + motifA + '/' + axis + ')',
        ).toBe(0);
        expect(outerRec.getSaveDepth()).toBe(0);
        expect(innerRec.getSaveDepth()).toBe(0);
        expect(outerRec.getDash()).toEqual([4, 2]);
        expect(innerRec.getDash()).toEqual([6, 3]);
      }
    }

    // Also verify re-entrancy triggered mid-draw inside ctx.stroke()
    const strokeThemeA = createCustomTheme('seal_grid', 'A');
    const strokeThemeB = createCustomTheme('bell_arc', 'B');
    const strokeRefA = createRecordingCtx();
    drawThemedFloorSurface(strokeRefA.ctx, strokeThemeA, 2, 3, 0, 0, 48, 'none');
    const strokeRefB = createRecordingCtx();
    drawThemedFloorSurface(strokeRefB.ctx, strokeThemeB, 1, 4, 0, 0, 48, 'horizontal');

    const innerStrokeRec = createRecordingCtx();
    let strokeReenteredAt = -1;
    const outerStrokeRec = createRecordingCtx({
      onStroke: function onStrokeHook(callIndex: number): void {
        if (callIndex === 1) {
          strokeReenteredAt = outerStrokeRec.getPaintCount();
          drawThemedFloorSurface(innerStrokeRec.ctx, strokeThemeB, 1, 4, 0, 0, 48, 'horizontal');
        }
      },
    });
    drawThemedFloorSurface(outerStrokeRec.ctx, strokeThemeA, 2, 3, 0, 0, 48, 'none');

    expect(strokeReenteredAt).toBeGreaterThan(0);
    expect(innerStrokeRec.ops).toEqual(strokeRefB.ops);
    expect(outerStrokeRec.ops).toEqual(strokeRefA.ops);
    expect(countTagInPaints(outerStrokeRec.paints, strokeReenteredAt, 'A')).toBeGreaterThan(0);
    expect(countTagInPaints(outerStrokeRec.paints, strokeReenteredAt, 'B')).toBe(0);
  });

  it('2. isolates drawThemedWallCapRelief outer custom theme A across all 5 motifs x variants 0/1 (including stroke, fill, and getLineDash re-entry)', function () {
    for (let mIdx = 0; mIdx < ALL_MOTIFS.length; mIdx += 1) {
      const motifA = ALL_MOTIFS[mIdx];
      const motifB = ALL_MOTIFS[(mIdx + 1) % ALL_MOTIFS.length];
      if (motifA === undefined || motifB === undefined) continue;
      const themeA = createCustomTheme(motifA, 'A');
      const themeB = createCustomTheme(motifB, 'B');

      for (const variant of [0, 1] as const) {
        const refA = createRecordingCtx({
          initialDash: [5, 3],
          initialLineCap: 'round',
          initialLineJoin: 'bevel',
          initialLineWidth: 3,
          initialStrokeStyle: HASH_PREFIX + '555555',
        });
        drawThemedWallCapRelief(refA.ctx, themeA, 0, 0, 48, 32, 1, variant);
        expect(refA.paints.length).toBeGreaterThanOrEqual(2);

        const refB = createRecordingCtx({
          initialDash: [2, 2],
          initialLineCap: 'butt',
          initialLineJoin: 'miter',
          initialLineWidth: 2,
          initialStrokeStyle: HASH_PREFIX + '666666',
        });
        drawThemedWallCapRelief(refB.ctx, themeB, 12, 8, 48, 32, 1, variant);
        expect(refB.paints.length).toBeGreaterThanOrEqual(2);

        // Re-enter on the very first paint (stroke, fill, or fillRect depending on motif/variant)
        const innerRec = createRecordingCtx({
          initialDash: [2, 2],
          initialLineCap: 'butt',
          initialLineJoin: 'miter',
          initialLineWidth: 2,
          initialStrokeStyle: HASH_PREFIX + '666666',
        });
        let reenteredAt = -1;
        function triggerOnce(): void {
          if (reenteredAt === -1) {
            reenteredAt = outerRec.getPaintCount();
            drawThemedWallCapRelief(innerRec.ctx, themeB, 12, 8, 48, 32, 1, variant);
          }
        }
        const outerRec = createRecordingCtx({
          initialDash: [5, 3],
          initialLineCap: 'round',
          initialLineJoin: 'bevel',
          initialLineWidth: 3,
          initialStrokeStyle: HASH_PREFIX + '555555',
          onStroke: triggerOnce,
          onFill: triggerOnce,
          onFillRect: triggerOnce,
        });
        drawThemedWallCapRelief(outerRec.ctx, themeA, 0, 0, 48, 32, 1, variant);

        expect(reenteredAt, 'wallCap hook fired for ' + motifA + ' v' + String(variant)).toBeGreaterThan(0);
        expect(innerRec.ops, 'inner wallCap B matches refB (' + motifA + ' v' + String(variant) + ')').toEqual(
          refB.ops,
        );
        expect(outerRec.ops, 'outer wallCap A matches refA (' + motifA + ' v' + String(variant) + ')').toEqual(
          refA.ops,
        );
        expect(
          countTagInPaints(outerRec.paints, reenteredAt, 'A'),
          'outer wallCap A post-reentry paints still use Theme A (' + motifA + ' v' + String(variant) + ')',
        ).toBeGreaterThan(0);
        expect(
          countTagInPaints(outerRec.paints, reenteredAt, 'B'),
          'outer wallCap A post-reentry paints have ZERO Theme B (' + motifA + ' v' + String(variant) + ')',
        ).toBe(0);
        expect(outerRec.ctx.lineCap).toBe('round');
        expect(outerRec.ctx.lineJoin).toBe('bevel');
        expect(outerRec.ctx.lineWidth).toBe(3);
        expect(outerRec.ctx.strokeStyle).toBe(HASH_PREFIX + '555555');
        expect(outerRec.getDash()).toEqual([5, 3]);
        expect(innerRec.getDash()).toEqual([2, 2]);
      }
    }

    // Re-entrancy inside ctx.getLineDash() (during clearActiveStrokeDash before first stroke)
    const dashThemeA = createCustomTheme('bell_arc', 'A');
    const dashThemeB = createCustomTheme('aqueduct_grate', 'B');
    const dashRefA = createRecordingCtx({ initialDash: [3, 1] });
    drawThemedWallCapRelief(dashRefA.ctx, dashThemeA, 0, 0, 48, 32, 1, 0);
    const dashRefB = createRecordingCtx();
    drawThemedWallCapRelief(dashRefB.ctx, dashThemeB, 0, 0, 48, 32, 1, 0);

    const innerDashRec = createRecordingCtx();
    let getDashFired = false;
    const outerDashRec = createRecordingCtx({
      initialDash: [3, 1],
      onGetLineDash: function onGetLineDashHook(): void {
        if (!getDashFired) {
          getDashFired = true;
          drawThemedWallCapRelief(innerDashRec.ctx, dashThemeB, 0, 0, 48, 32, 1, 0);
        }
      },
    });
    drawThemedWallCapRelief(outerDashRec.ctx, dashThemeA, 0, 0, 48, 32, 1, 0);

    expect(getDashFired).toBe(true);
    expect(innerDashRec.ops).toEqual(dashRefB.ops);
    expect(outerDashRec.ops).toEqual(dashRefA.ops);
    expect(countTagInPaints(outerDashRec.paints, 0, 'A')).toBeGreaterThan(0);
    expect(countTagInPaints(outerDashRec.paints, 0, 'B')).toBe(0);
    expect(outerDashRec.getDash()).toEqual([3, 1]);
  });

  it('3. isolates cross-caller re-entrancy (floor <-> wallCap) and depth-3 nested re-entrancy (A -> B -> C)', function () {
    const themeA = createCustomTheme('flagstone', 'A');
    const themeB = createCustomTheme('seal_grid', 'B');
    const themeC = createCustomTheme('bell_arc', 'C');

    // 3a. drawThemedFloorSurface(A) -> drawThemedWallCapRelief(B)
    const refFloorA = createRecordingCtx();
    drawThemedFloorSurface(refFloorA.ctx, themeA, 2, 3, 0, 0, 48, 'none');
    const refWallB0 = createRecordingCtx();
    drawThemedWallCapRelief(refWallB0.ctx, themeB, 0, 0, 48, 32, 1, 0);

    const innerWallB = createRecordingCtx();
    let cross1At = -1;
    const outerFloorA = createRecordingCtx({
      onFillRect: function onOuterFloorFillRect(callIndex: number): void {
        if (callIndex === 1) {
          cross1At = outerFloorA.getPaintCount();
          drawThemedWallCapRelief(innerWallB.ctx, themeB, 0, 0, 48, 32, 1, 0);
        }
      },
    });
    drawThemedFloorSurface(outerFloorA.ctx, themeA, 2, 3, 0, 0, 48, 'none');
    expect(cross1At).toBeGreaterThan(0);
    expect(innerWallB.ops).toEqual(refWallB0.ops);
    expect(outerFloorA.ops).toEqual(refFloorA.ops);
    expect(countTagInPaints(outerFloorA.paints, cross1At, 'A')).toBeGreaterThan(0);
    expect(countTagInPaints(outerFloorA.paints, cross1At, 'B')).toBe(0);

    // 3b. drawThemedWallCapRelief(A, v0 & v1) -> drawThemedFloorSurface(B)
    const refFloorB = createRecordingCtx();
    drawThemedFloorSurface(refFloorB.ctx, themeB, 3, 2, 0, 0, 48, 'vertical');

    for (const variant of [0, 1] as const) {
      const refWallA = createRecordingCtx();
      drawThemedWallCapRelief(refWallA.ctx, themeA, 0, 0, 48, 32, 1, variant);

      const innerFloorB = createRecordingCtx();
      let cross2At = -1;
      function triggerFloorB(): void {
        if (cross2At === -1) {
          cross2At = outerWallA.getPaintCount();
          drawThemedFloorSurface(innerFloorB.ctx, themeB, 3, 2, 0, 0, 48, 'vertical');
        }
      }
      const outerWallA = createRecordingCtx({
        onStroke: triggerFloorB,
        onFill: triggerFloorB,
        onFillRect: triggerFloorB,
      });
      drawThemedWallCapRelief(outerWallA.ctx, themeA, 0, 0, 48, 32, 1, variant);
      expect(cross2At).toBeGreaterThan(0);
      expect(innerFloorB.ops).toEqual(refFloorB.ops);
      expect(outerWallA.ops).toEqual(refWallA.ops);
      expect(countTagInPaints(outerWallA.paints, cross2At, 'A')).toBeGreaterThan(0);
      expect(countTagInPaints(outerWallA.paints, cross2At, 'B')).toBe(0);
    }

    // 3c. Depth-3 nested re-entrancy: Floor(A) -> Floor(B) -> Floor(C)
    const refFloorC = createRecordingCtx();
    drawThemedFloorSurface(refFloorC.ctx, themeC, 5, 1, 0, 0, 48, 'horizontal');

    const recC = createRecordingCtx();
    let depthBAt = -1;
    const recB = createRecordingCtx({
      onFillRect: function onBFillRect(callIndex: number): void {
        if (callIndex === 1) {
          depthBAt = recB.getPaintCount();
          drawThemedFloorSurface(recC.ctx, themeC, 5, 1, 0, 0, 48, 'horizontal');
        }
      },
    });
    let depthAAt = -1;
    const recA = createRecordingCtx({
      onFillRect: function onAFillRect(callIndex: number): void {
        if (callIndex === 1) {
          depthAAt = recA.getPaintCount();
          drawThemedFloorSurface(recB.ctx, themeB, 3, 2, 0, 0, 48, 'vertical');
        }
      },
    });
    drawThemedFloorSurface(recA.ctx, themeA, 2, 3, 0, 0, 48, 'none');

    expect(depthAAt).toBeGreaterThan(0);
    expect(depthBAt).toBeGreaterThan(0);
    expect(recC.ops).toEqual(refFloorC.ops);
    expect(recB.ops).toEqual(refFloorB.ops);
    expect(recA.ops).toEqual(refFloorA.ops);
    expect(countTagInPaints(recB.paints, depthBAt, 'B')).toBeGreaterThan(0);
    expect(countTagInPaints(recB.paints, depthBAt, 'C')).toBe(0);
    expect(countTagInPaints(recB.paints, depthBAt, 'A')).toBe(0);
    expect(countTagInPaints(recA.paints, depthAAt, 'A')).toBeGreaterThan(0);
    expect(countTagInPaints(recA.paints, depthAAt, 'B')).toBe(0);
    expect(countTagInPaints(recA.paints, depthAAt, 'C')).toBe(0);

    // 3d. Depth-3 mixed re-entrancy: WallCap(A, v0) -> WallCap(B, v0) -> WallCap(C, v0)
    const refWallA0 = createRecordingCtx();
    drawThemedWallCapRelief(refWallA0.ctx, themeA, 0, 0, 48, 32, 1, 0);
    const refWallC0 = createRecordingCtx();
    drawThemedWallCapRelief(refWallC0.ctx, themeC, 0, 0, 48, 32, 1, 0);

    const wallC = createRecordingCtx();
    let wallBAt = -1;
    const wallB = createRecordingCtx({
      onStroke: function onWallBStroke(callIndex: number): void {
        if (callIndex === 1) {
          wallBAt = wallB.getPaintCount();
          drawThemedWallCapRelief(wallC.ctx, themeC, 0, 0, 48, 32, 1, 0);
        }
      },
    });
    let wallAAt = -1;
    const wallA = createRecordingCtx({
      onStroke: function onWallAStroke(callIndex: number): void {
        if (callIndex === 1) {
          wallAAt = wallA.getPaintCount();
          drawThemedWallCapRelief(wallB.ctx, themeB, 0, 0, 48, 32, 1, 0);
        }
      },
    });
    drawThemedWallCapRelief(wallA.ctx, themeA, 0, 0, 48, 32, 1, 0);

    expect(wallAAt).toBeGreaterThan(0);
    expect(wallBAt).toBeGreaterThan(0);
    expect(wallC.ops).toEqual(refWallC0.ops);
    expect(wallB.ops).toEqual(refWallB0.ops);
    expect(wallA.ops).toEqual(refWallA0.ops);
    expect(countTagInPaints(wallB.paints, wallBAt, 'B')).toBeGreaterThan(0);
    expect(countTagInPaints(wallB.paints, wallBAt, 'C')).toBe(0);
    expect(countTagInPaints(wallA.paints, wallAAt, 'A')).toBeGreaterThan(0);
    expect(countTagInPaints(wallA.paints, wallAAt, 'B')).toBe(0);
    expect(countTagInPaints(wallA.paints, wallAAt, 'C')).toBe(0);
  });

  it('4. handles throwing and re-entrant theme.palette.* getters during snapshot extraction without corrupting outer draws or leaking scratch state', function () {
    const themeA = createCustomTheme('stele_slab', 'A');
    const themeB = createCustomTheme('aqueduct_grate', 'B');
    const themeC = createCustomTheme('seal_grid', 'C');
    const themeD = createCustomTheme('bell_arc', 'D');

    const refFloorA = createRecordingCtx();
    drawThemedFloorSurface(refFloorA.ctx, themeA, 2, 3, 0, 0, 48, 'none');
    const refFloorB = createRecordingCtx();
    drawThemedFloorSurface(refFloorB.ctx, themeB, 1, 2, 0, 0, 48, 'horizontal');
    const refWallC = createRecordingCtx();
    drawThemedWallCapRelief(refWallC.ctx, themeC, 0, 0, 48, 32, 1, 0);
    const refFloorD = createRecordingCtx();
    drawThemedFloorSurface(refFloorD.ctx, themeD, 3, 1, 0, 0, 48, 'none');

    // 4a. Outer A calls inner theme whose LAST palette getter (lanternCoreMuted) throws after earlier getters succeed
    const throwingLastPalette: Record<string, unknown> = {
      abyssBg: themeB.palette.abyssBg,
      abyssGlint: themeB.palette.abyssGlint,
      floorBase: themeB.palette.floorBase,
      floorWash: themeB.palette.floorWash,
      wallFace: themeB.palette.wallFace,
      wallCap: themeB.palette.wallCap,
      wallShadowInk: themeB.palette.wallShadowInk,
      wallTrimSubtle: themeB.palette.wallTrimSubtle,
      wallTrimStrong: themeB.palette.wallTrimStrong,
      wallRimColor: themeB.palette.wallRimColor,
      accentDark: themeB.palette.accentDark,
      accentMid: themeB.palette.accentMid,
      accentBright: themeB.palette.accentBright,
      crackInk: themeB.palette.crackInk,
      lanternCorePrimary: themeB.palette.lanternCorePrimary,
      lanternCoreBright: themeB.palette.lanternCoreBright,
    };
    Object.defineProperty(throwingLastPalette, 'lanternCoreMuted', {
      enumerable: true,
      configurable: true,
      get: function getThrowingMuted(): string {
        throw Error('last-getter-boom');
      },
    });
    const throwingInnerTheme = {
      floor: 1,
      id: 'courtyard',
      title: 'bad',
      englishTitle: 'Bad',
      motif: 'aqueduct_grate',
      palette: throwingLastPalette,
    } as unknown as FloorThemeSpec;

    const badInnerFloorRec = createRecordingCtx();
    const badInnerWallRec = createRecordingCtx();
    let throwingReentryAt = -1;
    const outerA = createRecordingCtx({
      onFillRect: function onOuterA(callIndex: number): void {
        if (callIndex === 1) {
          throwingReentryAt = outerA.getPaintCount();
          drawThemedFloorSurface(badInnerFloorRec.ctx, throwingInnerTheme, 1, 1, 0, 0, 48, 'none');
          drawThemedWallCapRelief(badInnerWallRec.ctx, throwingInnerTheme, 0, 0, 48, 32, 1, 0);
        }
      },
    });
    expect(function runOuterWithThrowingInner(): void {
      drawThemedFloorSurface(outerA.ctx, themeA, 2, 3, 0, 0, 48, 'none');
    }).not.toThrow();
    expect(throwingReentryAt).toBeGreaterThan(0);
    expect(badInnerFloorRec.ops).toHaveLength(0);
    expect(badInnerWallRec.ops).toHaveLength(0);
    expect(outerA.ops).toEqual(refFloorA.ops);
    expect(countTagInPaints(outerA.paints, throwingReentryAt, 'A')).toBeGreaterThan(0);
    expect(countTagInPaints(outerA.paints, throwingReentryAt, 'B')).toBe(0);

    // 4b. Re-entrant getter on themeA.palette.wallTrimStrong invokes BOTH drawThemedFloorSurface(B) and drawThemedWallCapRelief(C) during extraction
    const getterInnerFloorB = createRecordingCtx();
    const getterInnerWallC = createRecordingCtx();
    let getterReads = 0;
    const reentrantPaletteA: Record<string, unknown> = {
      abyssBg: themeA.palette.abyssBg,
      abyssGlint: themeA.palette.abyssGlint,
      floorBase: themeA.palette.floorBase,
      floorWash: themeA.palette.floorWash,
      wallFace: themeA.palette.wallFace,
      wallCap: themeA.palette.wallCap,
      wallShadowInk: themeA.palette.wallShadowInk,
      wallTrimSubtle: themeA.palette.wallTrimSubtle,
      wallRimColor: themeA.palette.wallRimColor,
      accentDark: themeA.palette.accentDark,
      accentMid: themeA.palette.accentMid,
      accentBright: themeA.palette.accentBright,
      crackInk: themeA.palette.crackInk,
      lanternCorePrimary: themeA.palette.lanternCorePrimary,
      lanternCoreBright: themeA.palette.lanternCoreBright,
      lanternCoreMuted: themeA.palette.lanternCoreMuted,
    };
    Object.defineProperty(reentrantPaletteA, 'wallTrimStrong', {
      enumerable: true,
      configurable: true,
      get: function getReentrantTrim(): string {
        getterReads += 1;
        drawThemedFloorSurface(getterInnerFloorB.ctx, themeB, 1, 2, 0, 0, 48, 'horizontal');
        drawThemedWallCapRelief(getterInnerWallC.ctx, themeC, 0, 0, 48, 32, 1, 0);
        return themeA.palette.wallTrimStrong;
      },
    });
    const reentrantThemeA = {
      floor: 1,
      id: 'courtyard',
      title: 'reentrant-A',
      englishTitle: 'Reentrant A',
      motif: 'stele_slab',
      palette: reentrantPaletteA,
    } as unknown as FloorThemeSpec;

    const outerGetterRec = createRecordingCtx();
    drawThemedFloorSurface(outerGetterRec.ctx, reentrantThemeA, 2, 3, 0, 0, 48, 'none');
    expect(getterReads).toBe(1);
    expect(getterInnerFloorB.ops).toEqual(refFloorB.ops);
    expect(getterInnerWallC.ops).toEqual(refWallC.ops);
    expect(outerGetterRec.ops).toEqual(refFloorA.ops);
    expect(countTagInPaints(outerGetterRec.paints, 0, 'B')).toBe(0);
    expect(countTagInPaints(outerGetterRec.paints, 0, 'C')).toBe(0);

    // 4c. Non-reentrant throwing getter during snapshot extraction (when scratch is idle) must not leak scratch state
    const badDirectFloor = createRecordingCtx();
    expect(function runDirectThrowingFloor(): void {
      drawThemedFloorSurface(badDirectFloor.ctx, throwingInnerTheme, 2, 3, 0, 0, 48, 'none');
    }).not.toThrow();
    expect(badDirectFloor.ops).toHaveLength(0);

    const badDirectWall = createRecordingCtx();
    expect(function runDirectThrowingWall(): void {
      drawThemedWallCapRelief(badDirectWall.ctx, throwingInnerTheme, 0, 0, 48, 32, 1, 0);
    }).not.toThrow();
    expect(badDirectWall.ops).toHaveLength(0);

    // Subsequent non-reentrant custom draw D remains 100% intact
    const afterThrowRec = createRecordingCtx();
    drawThemedFloorSurface(afterThrowRec.ctx, themeD, 3, 1, 0, 0, 48, 'none');
    expect(afterThrowRec.ops).toEqual(refFloorD.ops);
  });

  it('5. early-return arithmetic/dimension guards and throwing ctx methods never leak customFloorThemeScratchInUse, preserving zero-alloc scratch reuse', function () {
    const themeA = createCustomTheme('flagstone', 'A');
    const themeB = createCustomTheme('bell_arc', 'B');

    // 5a. Early-return guards on drawThemedFloorSurface (NaN, Infinity, size <= 0, 1e308 overflow)
    const badFloorInputs: readonly (readonly [number, number, number, number, number])[] = [
      [2, 2, Number.NaN, 0, 48],
      [2, 2, 0, Number.POSITIVE_INFINITY, 48],
      [2, 2, 0, 0, 0],
      [2, 2, 0, 0, -12],
      [Number.NaN, 2, 0, 0, 48],
      [2, 2, 1e308, 0, 48],
      [2, 2, 0, 0, 1e308],
      [2, 2, 6e307, 6e307, 6e307],
    ];
    for (let i = 0; i < badFloorInputs.length; i += 1) {
      const tuple = badFloorInputs[i];
      if (tuple === undefined) continue;
      const rec = createRecordingCtx();
      drawThemedFloorSurface(rec.ctx, themeA, tuple[0], tuple[1], tuple[2], tuple[3], tuple[4], 'none');
      expect(rec.ops).toHaveLength(0);
    }

    // 5b. Early-return guards on drawThemedWallCapRelief (NaN, Infinity, scale=1e308, rw < 6, rh < 4)
    const badWallInputs: readonly (readonly [number, number, number, number, number])[] = [
      [Number.NaN, 0, 48, 32, 1],
      [0, Number.NEGATIVE_INFINITY, 48, 32, 1],
      [0, 0, 48, 32, Number.POSITIVE_INFINITY],
      [0, 0, 48, 32, 1e308],
      [0, 0, 8, 32, 1], // rw = 8 * 0.68 = 5.44 < 6
      [0, 0, 48, 6, 1], // rh = 6 * 0.56 = 3.36 < 4
    ];
    for (let i = 0; i < badWallInputs.length; i += 1) {
      const tuple = badWallInputs[i];
      if (tuple === undefined) continue;
      const rec = createRecordingCtx();
      drawThemedWallCapRelief(rec.ctx, themeA, tuple[0], tuple[1], tuple[2], tuple[3], tuple[4], 0);
      expect(rec.ops).toHaveLength(0);
    }

    // 5c. Throwing ctx.getLineDash (fail-closed, does not throw), throwing ctx.fillRect, throwing ctx.stroke, throwing ctx.lineCap getter
    const throwDashFloor = createRecordingCtx({ throwOnGetLineDash: true });
    expect(function runThrowDashFloor(): void {
      drawThemedFloorSurface(throwDashFloor.ctx, themeA, 2, 2, 0, 0, 48, 'none');
    }).not.toThrow();
    expect(throwDashFloor.paints.length).toBeGreaterThan(0);

    const throwDashWall = createRecordingCtx({ throwOnGetLineDash: true });
    expect(function runThrowDashWall(): void {
      drawThemedWallCapRelief(throwDashWall.ctx, themeA, 0, 0, 48, 32, 1, 0);
    }).not.toThrow();
    expect(throwDashWall.paints.length).toBeGreaterThan(0);

    const throwFillRectFloor = createRecordingCtx({ throwOnFillRect: true });
    expect(function runThrowFillRectFloor(): void {
      drawThemedFloorSurface(throwFillRectFloor.ctx, themeA, 2, 2, 0, 0, 48, 'none');
    }).toThrow('injected-fillRect-boom');

    const throwStrokeWall = createRecordingCtx({ throwOnStroke: true });
    expect(function runThrowStrokeWall(): void {
      drawThemedWallCapRelief(throwStrokeWall.ctx, themeA, 0, 0, 48, 32, 1, 0);
    }).toThrow('injected-stroke-boom');

    const throwLineCapWall = createRecordingCtx({ throwOnLineCapGet: true });
    expect(function runThrowLineCapWall(): void {
      drawThemedWallCapRelief(throwLineCapWall.ctx, themeA, 0, 0, 48, 32, 1, 0);
    }).toThrow('injected-lineCap-getter-boom');

    // 5d. Subsequent non-reentrant and re-entrant custom calls execute cleanly with exact parity
    const refA = createRecordingCtx();
    drawThemedFloorSurface(refA.ctx, themeA, 2, 2, 0, 0, 48, 'none');
    const refB = createRecordingCtx();
    drawThemedWallCapRelief(refB.ctx, themeB, 0, 0, 48, 32, 1, 1);

    const afterFloorA = createRecordingCtx();
    drawThemedFloorSurface(afterFloorA.ctx, themeA, 2, 2, 0, 0, 48, 'none');
    expect(afterFloorA.ops).toEqual(refA.ops);

    const afterWallB = createRecordingCtx();
    drawThemedWallCapRelief(afterWallB.ctx, themeB, 0, 0, 48, 32, 1, 1);
    expect(afterWallB.ops).toEqual(refB.ops);

    // 5e. Structural lifecycle invariant on src/render/floorThemes.ts proving zero-leak scratch reuse:
    // - customFloorThemeScratchInUse boolean lock beside SCRATCH_CUSTOM_FLOOR_THEME
    // - resolveSafeFloorThemeSnapshot extracts & validates all 18 fields BEFORE setting customFloorThemeScratchInUse,
    //   and returns SCRATCH_CUSTOM_FLOOR_THEME (0-alloc) when !customFloorThemeScratchInUse
    // - Both callers run arithmetic/overflow/dimension guards BEFORE resolveSafeFloorThemeSnapshot(theme)
    // - Both callers wrap clearActiveStrokeDash(ctx) + full draw body in try/finally releasing customFloorThemeScratchInUse
    const src = readFileSync(resolve(process.cwd(), 'src/render/floorThemes.ts'), 'utf8');
    expect(src).toContain('let customFloorThemeScratchInUse = false;');

    const snapStart = src.indexOf('function resolveSafeFloorThemeSnapshot(');
    const snapEnd = src.indexOf('const EMPTY_SURFACE_LINE_DASH', snapStart);
    expect(snapStart).toBeGreaterThan(-1);
    expect(snapEnd).toBeGreaterThan(snapStart);
    const snapBody = src.slice(snapStart, snapEnd);
    const validateIdx = snapBody.indexOf('lanternCoreMuted.length === 0');
    const lockCheckIdx = snapBody.indexOf('if (!customFloorThemeScratchInUse)');
    const lockSetIdx = snapBody.indexOf('customFloorThemeScratchInUse = true;');
    const scratchReturnIdx = snapBody.indexOf('return SCRATCH_CUSTOM_FLOOR_THEME;');
    expect(validateIdx).toBeGreaterThan(-1);
    expect(lockCheckIdx).toBeGreaterThan(validateIdx);
    expect(lockSetIdx).toBeGreaterThan(lockCheckIdx);
    expect(scratchReturnIdx).toBeGreaterThan(lockSetIdx);

    const floorStart = src.indexOf('export function drawThemedFloorSurface(');
    const floorEnd = src.indexOf('function traceThemedWallCapReliefPath(', floorStart);
    expect(floorStart).toBeGreaterThan(-1);
    expect(floorEnd).toBeGreaterThan(floorStart);
    const floorBody = src.slice(floorStart, floorEnd);
    const floorArithIdx = floorBody.indexOf('!Number.isFinite(scale * 2)');
    const floorSnapIdx = floorBody.indexOf('resolveSafeFloorThemeSnapshot(theme)');
    const floorTryIdx = floorBody.indexOf('try {', floorSnapIdx);
    const floorDashIdx = floorBody.indexOf('clearActiveStrokeDash(ctx)', floorSnapIdx);
    const floorReleaseIdx = floorBody.indexOf('if (safeTheme === SCRATCH_CUSTOM_FLOOR_THEME)', floorSnapIdx);
    expect(floorArithIdx).toBeGreaterThan(-1);
    expect(floorSnapIdx).toBeGreaterThan(floorArithIdx);
    expect(floorTryIdx).toBeGreaterThan(floorSnapIdx);
    expect(floorDashIdx).toBeGreaterThan(floorTryIdx);
    expect(floorReleaseIdx).toBeGreaterThan(floorDashIdx);
    expect(floorBody.slice(floorReleaseIdx)).toContain('customFloorThemeScratchInUse = false;');

    const wallStart = src.indexOf('export function drawThemedWallCapRelief(');
    const wallEnd = src.indexOf('export type FramedSpecialRoomMarker', wallStart);
    expect(wallStart).toBeGreaterThan(-1);
    expect(wallEnd).toBeGreaterThan(wallStart);
    const wallBody = src.slice(wallStart, wallEnd);
    const wallDimIdx = wallBody.indexOf('if (rw < 6 || rh < 4)');
    const wallSnapIdx = wallBody.indexOf('resolveSafeFloorThemeSnapshot(theme)');
    const wallTryIdx = wallBody.indexOf('try {', wallSnapIdx);
    const wallCapReadIdx = wallBody.indexOf('const prevLineCap = ctx.lineCap;', wallSnapIdx);
    const wallDashIdx = wallBody.indexOf('clearActiveStrokeDash(ctx)', wallSnapIdx);
    const wallReleaseIdx = wallBody.indexOf('if (safeTheme === SCRATCH_CUSTOM_FLOOR_THEME)', wallSnapIdx);
    expect(wallDimIdx).toBeGreaterThan(-1);
    expect(wallSnapIdx).toBeGreaterThan(wallDimIdx);
    expect(wallTryIdx).toBeGreaterThan(wallSnapIdx);
    expect(wallCapReadIdx).toBeGreaterThan(wallTryIdx);
    expect(wallDashIdx).toBeGreaterThan(wallTryIdx);
    expect(wallReleaseIdx).toBeGreaterThan(wallDashIdx);
    expect(wallBody.slice(wallReleaseIdx)).toContain('customFloorThemeScratchInUse = false;');
  });

  it('6. keeps canonical FLOOR_THEMES[1..5] fast path zero-alloc and completely isolated under re-entrancy with custom themes', function () {
    const customA = createCustomTheme('flagstone', 'A');
    const customB = createCustomTheme('bell_arc', 'B');

    // Warm canonical withAlpha caches first
    for (let i = 0; i < ALL_FLOORS.length; i += 1) {
      const fl = ALL_FLOORS[i];
      if (fl === undefined) continue;
      const warm = createRecordingCtx();
      drawThemedFloorSurface(warm.ctx, FLOOR_THEMES[fl], 2, 3, 0, 0, 48, 'none');
      drawThemedWallCapRelief(warm.ctx, FLOOR_THEMES[fl], 0, 0, 48, 32, 1, 0);
      drawThemedWallCapRelief(warm.ctx, FLOOR_THEMES[fl], 0, 0, 48, 32, 1, 1);
    }

    // 6a. Outer canonical FLOOR_THEMES[1..5] -> inner custom B -> outer canonical matches reference bit-for-bit
    for (let i = 0; i < ALL_FLOORS.length; i += 1) {
      const fl = ALL_FLOORS[i];
      if (fl === undefined) continue;
      const canonical = FLOOR_THEMES[fl];

      const refCanonFloor = createRecordingCtx();
      drawThemedFloorSurface(refCanonFloor.ctx, canonical, 2, 3, 0, 0, 48, 'none');
      const refCanonWall = createRecordingCtx();
      drawThemedWallCapRelief(refCanonWall.ctx, canonical, 0, 0, 48, 32, 1, 0);

      const innerFloorB = createRecordingCtx();
      const outerCanonFloor = createRecordingCtx({
        onFillRect: function onCanonFillRect(callIndex: number): void {
          if (callIndex === 1) {
            drawThemedFloorSurface(innerFloorB.ctx, customB, 1, 1, 0, 0, 48, 'horizontal');
          }
        },
      });
      drawThemedFloorSurface(outerCanonFloor.ctx, canonical, 2, 3, 0, 0, 48, 'none');
      expect(outerCanonFloor.ops, 'canonical F' + String(fl) + ' floor unaffected by inner custom B').toEqual(
        refCanonFloor.ops,
      );
      expect(countTagInPaints(outerCanonFloor.paints, 0, 'B')).toBe(0);

      const innerWallB = createRecordingCtx();
      const outerCanonWall = createRecordingCtx({
        onStroke: function onCanonStroke(callIndex: number): void {
          if (callIndex === 1) {
            drawThemedWallCapRelief(innerWallB.ctx, customB, 0, 0, 48, 32, 1, 0);
          }
        },
      });
      drawThemedWallCapRelief(outerCanonWall.ctx, canonical, 0, 0, 48, 32, 1, 0);
      expect(outerCanonWall.ops, 'canonical F' + String(fl) + ' wallCap unaffected by inner custom B').toEqual(
        refCanonWall.ops,
      );
      expect(countTagInPaints(outerCanonWall.paints, 0, 'B')).toBe(0);

      // 6b. Outer custom A -> inner canonical FLOOR_THEMES[fl] -> outer custom A unaffected!
      const refCustomFloorA = createRecordingCtx();
      drawThemedFloorSurface(refCustomFloorA.ctx, customA, 2, 3, 0, 0, 48, 'none');
      const innerCanonRec = createRecordingCtx();
      let atIdx = -1;
      const outerCustomA = createRecordingCtx({
        onFillRect: function onCustomAFillRect(callIndex: number): void {
          if (callIndex === 1) {
            atIdx = outerCustomA.getPaintCount();
            drawThemedFloorSurface(innerCanonRec.ctx, canonical, 2, 3, 0, 0, 48, 'none');
          }
        },
      });
      drawThemedFloorSurface(outerCustomA.ctx, customA, 2, 3, 0, 0, 48, 'none');
      expect(innerCanonRec.ops).toEqual(refCanonFloor.ops);
      expect(outerCustomA.ops).toEqual(refCustomFloorA.ops);
      expect(countTagInPaints(outerCustomA.paints, atIdx, 'A')).toBeGreaterThan(0);
    }

    // 6c. Zero Map.prototype.set churn on canonical fast path (direct + canonical-in-canonical re-entrancy)
    const setSpy = vi.spyOn(Map.prototype, 'set');
    try {
      for (let i = 0; i < ALL_FLOORS.length; i += 1) {
        const fl = ALL_FLOORS[i];
        const nextFl = ALL_FLOORS[(i + 1) % ALL_FLOORS.length];
        if (fl === undefined || nextFl === undefined) continue;
        const innerRec = createRecordingCtx();
        const outerRec = createRecordingCtx({
          onFillRect: function onCanonReentrant(callIndex: number): void {
            if (callIndex === 1) {
              drawThemedFloorSurface(innerRec.ctx, FLOOR_THEMES[nextFl], 2, 3, 0, 0, 48, 'none');
              drawThemedWallCapRelief(innerRec.ctx, FLOOR_THEMES[nextFl], 0, 0, 48, 32, 1, 1);
            }
          },
        });
        drawThemedFloorSurface(outerRec.ctx, FLOOR_THEMES[fl], 2, 3, 0, 0, 48, 'none');
        drawThemedWallCapRelief(outerRec.ctx, FLOOR_THEMES[fl], 0, 0, 48, 32, 1, 0);
      }
      expect(setSpy).not.toHaveBeenCalled();
    } finally {
      setSpy.mockRestore();
    }
  });

  it('7. enforces strict static hygiene (LF-only, zero forbidden tokens, zero per-frame allocations) in floorThemes.ts and this test file', function () {
    const themesSrc = readFileSync(resolve(process.cwd(), 'src/render/floorThemes.ts'), 'utf8');
    const testSrc = readFileSync(
      resolve(process.cwd(), 'tests/world-audit-r167-3-theme-snapshot-reentrancy.test.ts'),
      'utf8',
    );

    const FORBIDDEN_BLUR = ['shadow', 'Blur'].join('');
    const BARE_ALPHA_RE = RegExp('\\.' + 'global' + 'Alpha\\b');
    const TS_IGNORE = ['@ts', '-ignore'].join('');
    const TS_EXPECT = ['@ts', '-expect-error'].join('');
    const ESLINT_DIS = ['eslint', '-disable'].join('');
    const POSTFIX_BANG_RE = RegExp('[\\w)\\]]' + '!\\s*[.[,;)]');
    const ANY_RE = /:\s*any\b|\bas\s+any\b/;
    const HEX_LITERAL_RE = RegExp(HASH_PREFIX + '[0-9a-fA-F]{3,8}\\b');

    function stripComments(src: string): string {
      return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    }

    function extractRange(src: string, startAnchor: string, endAnchor: string): string {
      const start = src.indexOf(startAnchor);
      expect(start, 'locate ' + startAnchor).toBeGreaterThan(-1);
      const end = src.indexOf(endAnchor, start + startAnchor.length);
      expect(end, 'locate ' + endAnchor).toBeGreaterThan(start);
      return src.slice(start, end);
    }

    // Whole-file LF-only & core redlines
    const filesToCheck: readonly (readonly [string, string])[] = [
      ['src/render/floorThemes.ts', themesSrc],
      ['tests/world-audit-r167-3-theme-snapshot-reentrancy.test.ts', testSrc],
    ];
    for (let i = 0; i < filesToCheck.length; i += 1) {
      const pair = filesToCheck[i];
      if (pair === undefined) continue;
      const label = pair[0];
      const content = pair[1];
      const codeOnly = stripComments(content);
      expect(content.includes('\r'), label + ': LF-only (CR=0)').toBe(false);
      expect(content.includes(FORBIDDEN_BLUR), label + ': 0 shadow blur').toBe(false);
      expect(BARE_ALPHA_RE.test(codeOnly), label + ': 0 bare alpha').toBe(false);
      expect(ANY_RE.test(codeOnly), label + ': 0 any').toBe(false);
      expect(content.includes(TS_IGNORE), label + ': 0 ts-ign').toBe(false);
      expect(content.includes(TS_EXPECT), label + ': 0 ts-exp').toBe(false);
      expect(content.includes(ESLINT_DIS), label + ': 0 lint-dis').toBe(false);
      expect(POSTFIX_BANG_RE.test(codeOnly), label + ': 0 postfix bang').toBe(false);
    }

    // Touched regions in src/render/floorThemes.ts
    const floorSection = stripComments(
      extractRange(themesSrc, 'function hasBasicWallCapCanvasCtx(', 'function traceThemedWallCapReliefPath('),
    );
    const wallSection = stripComments(
      extractRange(themesSrc, 'export function drawThemedWallCapRelief(', 'export type FramedSpecialRoomMarker'),
    );
    for (const [label, block] of [
      ['resolveSafeFloorThemeSnapshot + drawThemedFloorSurface', floorSection],
      ['drawThemedWallCapRelief', wallSection],
    ] as const) {
      expect(block, label + ': 0 per-frame collection allocs').not.toMatch(
        RegExp('\\b' + 'new\\s+(?:Map|Set|Array)\\b'),
      );
      expect(block, label + ': 0 theme spread').not.toMatch(/\{\s*\.\.\.\s*theme\b/);
    }

    // Strict drawThemedWallCapRelief static contract
    const wallFnStart = themesSrc.indexOf('export function drawThemedWallCapRelief(');
    const wallFnEnd = themesSrc.indexOf('\n}\n', wallFnStart + 1);
    const wallFnBody = themesSrc.slice(wallFnStart, wallFnEnd > wallFnStart ? wallFnEnd + 2 : themesSrc.length);
    expect(wallFnBody).not.toContain(String.fromCharCode(96));
    expect(wallFnBody).not.toContain(['=', '>'].join(''));
    expect(wallFnBody).not.toContain(['n', 'ew '].join(''));
    expect(wallFnBody).not.toContain(['Arr', 'ay('].join(''));
    expect(wallFnBody).not.toContain(['.pu', 'sh('].join(''));
    expect(wallFnBody).not.toContain(['.m', 'ap('].join(''));
    expect(wallFnBody).not.toContain(['.fil', 'ter('].join(''));
    expect(wallFnBody).not.toContain(SET_DASH_PROP);
    expect(wallFnBody).not.toContain(['Math.', 'random'].join(''));
    expect(wallFnBody).not.toMatch(HEX_LITERAL_RE);
  });
});
