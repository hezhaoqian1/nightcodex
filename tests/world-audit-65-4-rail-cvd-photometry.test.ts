import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import type { RoomMarker } from '../src/render/coords';
import {
  AQUEDUCT_ARCHITECTURE_PIGMENTS,
  BELL_GALLERY_ARCHITECTURE_PIGMENTS,
  FLOOR_THEMES,
  SEAL_COURT_ARCHITECTURE_PIGMENTS,
  SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS,
  STELE_CLOISTER_ARCHITECTURE_PIGMENTS,
  drawSpecialRoomSurroundingInlay,
  type FramedSpecialRoomMarker,
} from '../src/render/floorThemes';
import { PALETTE, hexToRgb } from '../src/render/palette';
import {
  BELL_NODAL_AMETHYST_POOL,
  BELL_NODAL_CHIME_FILIGREE,
  CHAMBER_FRAMING_PIGMENTS,
  SEAL_COURT_CADENCE_FILLET,
  SEAL_COURT_CADENCE_WELL,
  SEAL_COURT_INLAY_PIGMENTS,
  STELE_MIST_FILAMENT_PIGMENT,
  STELE_MIST_RIBBON_PIGMENT,
  drawSealCourtCadenceOverlay,
  drawSpecialRoomChamberFramingOverlay,
  type ChamberFramingFloor,
  type ChamberFramingRoomMarker,
  type DungeonRenderCell,
} from '../src/render/tiles';

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface Lab {
  readonly L: number;
  readonly a: number;
  readonly b: number;
}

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

const VISION_MODES: readonly (readonly [string, Matrix3x3 | null])[] = [
  ['Normal', null],
  ['Protanopia', MACHADO_PROTAN],
  ['Deuteranopia', MACHADO_DEUTAN],
  ['Tritanopia', MACHADO_TRITAN],
];

const FRAMED_3F_ROOMS: readonly FramedSpecialRoomMarker[] = [
  'sanctuary',
  'vault',
  'altar',
  'relic',
  'elite',
  'boss',
];

const CHAMBER_ROOMS: readonly ChamberFramingRoomMarker[] = [
  'sanctuary',
  'vault',
  'altar',
  'relic',
  'elite',
  'boss',
  'secret',
];

const CHAMBER_FLOORS_ALL: readonly ChamberFramingFloor[] = [2, 4, 5];

type AuditedFloor = 2 | 3 | 4 | 5;

const ALPHA_PROP = 'global' + 'Alpha';

function channelToLinear(channel: number): number {
  const s = Math.max(0, Math.min(255, channel)) / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function modeLuminance(rgb: Rgb, m: Matrix3x3 | null): number {
  const lr = channelToLinear(rgb.r);
  const lg = channelToLinear(rgb.g);
  const lb = channelToLinear(rgb.b);
  if (m === null) {
    return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
  }
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function lumContrast(l1: number, l2: number): number {
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function blendRgb(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function rgbToLab(rgb: Rgb): Lab {
  const rl = channelToLinear(rgb.r);
  const gl = channelToLinear(rgb.g);
  const bl = channelToLinear(rgb.b);
  const x = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / 0.95047;
  const y = 0.2126729 * rl + 0.7151522 * gl + 0.072175 * bl;
  const z = (0.0193339 * rl + 0.119192 * gl + 0.9503041 * bl) / 1.08883;
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return {
    L: 116 * f(y) - 16,
    a: 500 * (f(x) - f(y)),
    b: 200 * (f(y) - f(z)),
  };
}

function deltaE76(c1: Rgb, c2: Rgb): number {
  const l1 = rgbToLab(c1);
  const l2 = rgbToLab(c2);
  return Math.hypot(l1.L - l2.L, l1.a - l2.a, l1.b - l2.b);
}

function rgbHueDeg(rgb: Rgb): number {
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const d = mx - mn;
  if (d === 0) return 0;
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}

function parseRgbaOrHex(color: string): { readonly rgb: Rgb; readonly a: number } | null {
  if (color.startsWith('#') && color.length === 7) {
    return { rgb: hexToRgb(color), a: 1 };
  }
  const m = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/i.exec(color);
  if (m === null) return null;
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  const a = Number(m[4]);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b) || !Number.isFinite(a)) {
    return null;
  }
  return { rgb: { r, g, b }, a };
}

function get20Foregrounds(wallRimHex: string): readonly (readonly [string, Rgb])[] {
  return [
    ['textPrimary', hexToRgb(PALETTE.textPrimary)],
    ['textSecondary', hexToRgb(PALETTE.textSecondary)],
    ['textMuted', hexToRgb(PALETTE.textMuted)],
    ['amberPrimary', hexToRgb(PALETTE.amberPrimary)],
    ['amberBright', hexToRgb(PALETTE.amberBright)],
    ['allyTeal', hexToRgb(PALETTE.allyTeal)],
    ['foeOchre', hexToRgb(PALETTE.foeOchre)],
    ['dangerCoral', hexToRgb(PALETTE.dangerCoral)],
    ['weaknessViolet', hexToRgb(PALETTE.weaknessViolet)],
    ['jadeBright', hexToRgb(PALETTE.jadeBright)],
    ['clanCorrode', hexToRgb(PALETTE.clanCorrode)],
    ['clanSeal', hexToRgb(PALETTE.clanSeal)],
    ['clanEcho', hexToRgb(PALETTE.clanEcho)],
    ['clanEmber', hexToRgb(PALETTE.clanEmber)],
    ['elMetal', hexToRgb(PALETTE.elMetal)],
    ['elWood', hexToRgb(PALETTE.elWood)],
    ['elWater', hexToRgb(PALETTE.elWater)],
    ['elFire', hexToRgb(PALETTE.elFire)],
    ['elEarth', hexToRgb(PALETTE.elEarth)],
    ['wallRimColor', hexToRgb(wallRimHex)],
  ];
}

interface SurfacePhotometry {
  readonly compMax: number;
  readonly worstLumMode: string;
  readonly minCr: number;
  readonly worstCrDetail: string;
  readonly modeInversions: readonly string[];
}

function measureSurfacePhotometry(
  surf: Rgb,
  foregrounds: readonly (readonly [string, Rgb])[],
  wallCapRgb: Rgb,
): SurfacePhotometry {
  let compMax = 0;
  let worstLumMode = 'Normal';
  let minCr = Number.POSITIVE_INFINITY;
  let worstCrDetail = '';
  const modeInversions: string[] = [];

  for (const [modeName, mat] of VISION_MODES) {
    const bgL = modeLuminance(surf, mat);
    const wallCapL = modeLuminance(wallCapRgb, mat);
    if (bgL > compMax) {
      compMax = bgL;
      worstLumMode = modeName;
    }
    if (bgL >= wallCapL) {
      modeInversions.push(`${modeName}(L=${bgL.toFixed(5)}>=wallCap=${wallCapL.toFixed(5)})`);
    }
    for (const [fgName, fgRgb] of foregrounds) {
      const cr = lumContrast(modeLuminance(fgRgb, mat), bgL);
      if (cr < minCr) {
        minCr = cr;
        worstCrDetail = `${modeName}/${fgName}`;
      }
    }
  }

  return { compMax, worstLumMode, minCr, worstCrDetail, modeInversions };
}

function getSubstratesForFloor(floor: AuditedFloor): readonly (readonly [string, Rgb])[] {
  const p = FLOOR_THEMES[floor].palette;
  const fb = hexToRgb(p.floorBase);
  const fw = hexToRgb(p.floorWash);
  const common: readonly (readonly [string, Rgb])[] = [
    ['floorBase', fb],
    ['floorWash', fw],
    ['corridorRecess', blendRgb(hexToRgb(p.crackInk), fb, 0.54)],
    ['plinthWell', blendRgb(hexToRgb(p.wallShadowInk), fb, 0.62)],
  ];
  if (floor === 2) {
    return [
      ...common,
      ['steleBayCeladon', hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleBayCeladon)],
      ['steleJadeFillet', hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.steleJadeFillet)],
      ['sunkenInkSlate', hexToRgb(STELE_CLOISTER_ARCHITECTURE_PIGMENTS.sunkenInkSlate)],
    ];
  }
  if (floor === 3) {
    return [
      ...common,
      ['sandstoneSlab', hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.sandstoneSlab)],
      ['verdigrisInlay', hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.verdigrisInlay)],
      ['corridorSlate', hexToRgb(SEAL_COURT_ARCHITECTURE_PIGMENTS.corridorSlate)],
    ];
  }
  if (floor === 4) {
    return [
      ...common,
      ['causewayStone', hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.causewayStone)],
      ['sluiceBrass', hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.sluiceBrass)],
      ['sumpSlate', hexToRgb(AQUEDUCT_ARCHITECTURE_PIGMENTS.sumpSlate)],
    ];
  }
  return [
    ...common,
    ['sanctumSlate', hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.sanctumSlate)],
    ['bellGoldInlay', hexToRgb(BELL_GALLERY_ARCHITECTURE_PIGMENTS.bellGoldInlay)],
  ];
}

// =============================================================================
// Live Canvas2D Mock Recorder & Continuous Peak-Alpha Binding ([P2-2])
// =============================================================================

interface Bounds2D {
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
}

interface RecordedDrawOp {
  readonly seq: number;
  readonly op: 'fill' | 'stroke' | 'fillRect';
  readonly style: string;
  readonly alpha: number;
  readonly bounds: Bounds2D | null;
}

interface LiveRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedDrawOp[];
}

function createLiveRecorder(): LiveRecorder {
  const ops: RecordedDrawOp[] = [];
  let seq = 0;
  let fillStyleVal: unknown = '#000000';
  let strokeStyleVal: unknown = '#000000';
  let lineWidthVal = 1;
  let lineCapVal: CanvasLineCap = 'butt';
  let lineJoinVal: CanvasLineJoin = 'miter';
  let lineDashVal: number[] = [];
  let alphaVal = 1;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  interface Snap {
    readonly fillStyle: unknown;
    readonly strokeStyle: unknown;
    readonly lineWidth: number;
    readonly lineCap: CanvasLineCap;
    readonly lineJoin: CanvasLineJoin;
    readonly lineDash: number[];
    readonly alpha: number;
  }
  const stack: Snap[] = [];

  const trackPt = (x: number, y: number): void => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };

  const currentBounds = (): Bounds2D | null =>
    Number.isFinite(minX) && Number.isFinite(maxX) && Number.isFinite(minY) && Number.isFinite(maxY)
      ? { minX, maxX, minY, maxY }
      : null;

  const rawCtx: Record<string, unknown> = {
    save(): void {
      stack.push({
        fillStyle: fillStyleVal,
        strokeStyle: strokeStyleVal,
        lineWidth: lineWidthVal,
        lineCap: lineCapVal,
        lineJoin: lineJoinVal,
        lineDash: [...lineDashVal],
        alpha: alphaVal,
      });
    },
    restore(): void {
      const snap = stack.pop();
      if (snap !== undefined) {
        fillStyleVal = snap.fillStyle;
        strokeStyleVal = snap.strokeStyle;
        lineWidthVal = snap.lineWidth;
        lineCapVal = snap.lineCap;
        lineJoinVal = snap.lineJoin;
        lineDashVal = snap.lineDash;
        alphaVal = snap.alpha;
      }
    },
    beginPath(): void {
      minX = Number.POSITIVE_INFINITY;
      maxX = Number.NEGATIVE_INFINITY;
      minY = Number.POSITIVE_INFINITY;
      maxY = Number.NEGATIVE_INFINITY;
    },
    closePath(): void {
      // no-op
    },
    moveTo(x: number, y: number): void {
      trackPt(x, y);
    },
    lineTo(x: number, y: number): void {
      trackPt(x, y);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      trackPt(cpx, cpy);
      trackPt(x, y);
    },
    bezierCurveTo(_cp1x: number, _cp1y: number, _cp2x: number, _cp2y: number, x: number, y: number): void {
      trackPt(x, y);
    },
    arc(x: number, y: number, r: number): void {
      trackPt(x - r, y - r);
      trackPt(x + r, y + r);
    },
    ellipse(x: number, y: number, rx: number, ry: number): void {
      trackPt(x - rx, y - ry);
      trackPt(x + rx, y + ry);
    },
    rect(x: number, y: number, w: number, h: number): void {
      trackPt(x, y);
      trackPt(x + w, y + h);
    },
    clip(): void {
      // no-op
    },
    fill(): void {
      seq += 1;
      ops.push({
        seq,
        op: 'fill',
        style: typeof fillStyleVal === 'string' ? fillStyleVal : '[object]',
        alpha: alphaVal,
        bounds: currentBounds(),
      });
    },
    stroke(): void {
      seq += 1;
      ops.push({
        seq,
        op: 'stroke',
        style: typeof strokeStyleVal === 'string' ? strokeStyleVal : '[object]',
        alpha: alphaVal,
        bounds: currentBounds(),
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      seq += 1;
      ops.push({
        seq,
        op: 'fillRect',
        style: typeof fillStyleVal === 'string' ? fillStyleVal : '[object]',
        alpha: alphaVal,
        bounds: { minX: x, maxX: x + w, minY: y, maxY: y + h },
      });
    },
    strokeRect(): void {
      // no-op
    },
    setLineDash(segments: number[]): void {
      lineDashVal = [...segments];
    },
    getLineDash(): number[] {
      return [...lineDashVal];
    },
  };

  Object.defineProperty(rawCtx, 'fillStyle', {
    get: () => fillStyleVal,
    set: (v: unknown) => {
      fillStyleVal = v;
    },
    configurable: true,
    enumerable: true,
  });
  Object.defineProperty(rawCtx, 'strokeStyle', {
    get: () => strokeStyleVal,
    set: (v: unknown) => {
      strokeStyleVal = v;
    },
    configurable: true,
    enumerable: true,
  });
  Object.defineProperty(rawCtx, 'lineWidth', {
    get: () => lineWidthVal,
    set: (v: number) => {
      lineWidthVal = v;
    },
    configurable: true,
    enumerable: true,
  });
  Object.defineProperty(rawCtx, 'lineCap', {
    get: () => lineCapVal,
    set: (v: CanvasLineCap) => {
      lineCapVal = v;
    },
    configurable: true,
    enumerable: true,
  });
  Object.defineProperty(rawCtx, 'lineJoin', {
    get: () => lineJoinVal,
    set: (v: CanvasLineJoin) => {
      lineJoinVal = v;
    },
    configurable: true,
    enumerable: true,
  });
  Object.defineProperty(rawCtx, ALPHA_PROP, {
    get: () => alphaVal,
    set: (v: number) => {
      if (Number.isFinite(v) && v >= 0 && v <= 1) {
        alphaVal = v;
      }
    },
    configurable: true,
    enumerable: true,
  });

  return {
    ctx: rawCtx as unknown as CanvasRenderingContext2D,
    ops,
  };
}

function findContinuousMax(fn: (t: number) => number, periodSec: number): number {
  const steps = 64;
  let bestT = 0;
  let bestVal = fn(0);
  for (let i = 1; i <= steps; i += 1) {
    const t = (i / steps) * periodSec;
    const v = fn(t);
    if (v > bestVal) {
      bestVal = v;
      bestT = t;
    }
  }
  let lo = bestT - periodSec / steps;
  let hi = bestT + periodSec / steps;
  const phi = (Math.sqrt(5) - 1) * 0.5;
  for (let iter = 0; iter < 32; iter += 1) {
    const m1 = hi - (hi - lo) * phi;
    const m2 = lo + (hi - lo) * phi;
    if (fn(m1) < fn(m2)) {
      lo = m1;
    } else {
      hi = m2;
    }
  }
  return fn((lo + hi) * 0.5);
}

function makeVisibleCell(x: number, y: number, marker: RoomMarker = 'none'): DungeonRenderCell {
  return {
    x,
    y,
    walkable: true,
    fog: 'visible',
    marker,
    hasLantern: false,
    isCorridor: false,
  };
}

function getPigmentPair(
  floor: AuditedFloor,
  room: ChamberFramingRoomMarker,
): { readonly apron: string; readonly rail: string } {
  if (floor === 3) {
    if (room === 'secret') {
      throw new Error('3F does not define secret framing room');
    }
    return SEAL_COURT_INLAY_PIGMENTS[room];
  }
  return CHAMBER_FRAMING_PIGMENTS[floor][room];
}

interface LiveOverlayBinding {
  readonly apronPeak: number;
  readonly railPeak: number;
}

function bindLiveApronRailContract(
  floor: AuditedFloor,
  room: ChamberFramingRoomMarker,
): LiveOverlayBinding {
  const pig = getPigmentPair(floor, room);
  const cells: readonly DungeonRenderCell[] = [
    makeVisibleCell(3, 3, room),
    makeVisibleCell(4, 3, 'none'),
  ];

  const renderAt = (t: number): LiveRecorder => {
    const rec = createLiveRecorder();
    if (floor === 3) {
      drawSealCourtCadenceOverlay(rec.ctx, cells, 0, 0, 48, FLOOR_THEMES[3], t, undefined, undefined, 640, 480);
    } else {
      drawSpecialRoomChamberFramingOverlay(rec.ctx, cells, 0, 0, 48, FLOOR_THEMES[floor], t, 640, 480);
    }
    return rec;
  };

  // Verify live apron -> rail draw order and strict geometric containment on the same tile
  const probe = renderAt(0.75);
  const apronOps = probe.ops.filter((o) => o.op === 'fill' && o.style === pig.apron);
  const railOps = probe.ops.filter((o) => o.op === 'stroke' && o.style === pig.rail);
  expect(apronOps, `F${floor}.${room}: live apron fill emitted`).toHaveLength(1);
  expect(railOps, `F${floor}.${room}: live rail stroke emitted`).toHaveLength(1);
  const apronOp = apronOps[0];
  const railOp = railOps[0];
  expect(apronOp).toBeDefined();
  expect(railOp).toBeDefined();
  if (apronOp !== undefined && railOp !== undefined) {
    expect(apronOp.seq, `F${floor}.${room}: live apron precedes rail`).toBeLessThan(railOp.seq);
    expect(apronOp.bounds).not.toBeNull();
    expect(railOp.bounds).not.toBeNull();
    if (apronOp.bounds !== null && railOp.bounds !== null) {
      expect(railOp.bounds.minX, `F${floor}.${room}: rail minX inside apron`).toBeGreaterThanOrEqual(
        apronOp.bounds.minX - 1e-4,
      );
      expect(railOp.bounds.maxX, `F${floor}.${room}: rail maxX inside apron`).toBeLessThanOrEqual(
        apronOp.bounds.maxX + 1e-4,
      );
      expect(railOp.bounds.minY, `F${floor}.${room}: rail minY inside apron`).toBeGreaterThanOrEqual(
        apronOp.bounds.minY - 1e-4,
      );
      expect(railOp.bounds.maxY, `F${floor}.${room}: rail maxY inside apron`).toBeLessThanOrEqual(
        apronOp.bounds.maxY + 1e-4,
      );
    }
  }

  // Continuously maximize live emitted global alpha over the 5.2s period directly from the renderer
  const apronPeak = findContinuousMax((t) => {
    const r = renderAt(t);
    return r.ops.find((o) => o.op === 'fill' && o.style === pig.apron)?.alpha ?? 0;
  }, 5.2);
  const railPeak = findContinuousMax((t) => {
    const r = renderAt(t);
    return r.ops.find((o) => o.op === 'stroke' && o.style === pig.rail)?.alpha ?? 0;
  }, 5.2);

  const expectedApronPeak = room === 'boss' ? 0.86 : 0.84;
  const expectedRailPeak = room === 'boss' ? 0.88 : 0.86;
  expect(apronPeak, `F${floor}.${room}: live apronPeak binds to ${expectedApronPeak}`).toBeCloseTo(
    expectedApronPeak,
    4,
  );
  expect(railPeak, `F${floor}.${room}: live railPeak binds to ${expectedRailPeak}`).toBeCloseTo(
    expectedRailPeak,
    4,
  );

  return { apronPeak, railPeak };
}

interface LivePass1Layer {
  readonly label: string;
  readonly rgb: Rgb;
  readonly alpha: number;
}

function bindLivePass1Layers(
  floor: AuditedFloor,
  room: FramedSpecialRoomMarker,
): readonly LivePass1Layer[] {
  const sp = SPECIAL_ROOM_SUBTRACTIVE_PIGMENTS[floor];
  const primaryRgb = hexToRgb(sp[`${room}Primary`]);
  const secondaryRgb = hexToRgb(sp[`${room}Secondary`]);
  const rec = createLiveRecorder();
  drawSpecialRoomSurroundingInlay(rec.ctx, FLOOR_THEMES[floor], room, 1, 0, 0, 0, 48);
  drawSpecialRoomSurroundingInlay(rec.ctx, FLOOR_THEMES[floor], room, 1, 1, 0, 0, 48);

  let primaryAlpha = 0;
  let secondaryAlpha = 0;
  for (const op of rec.ops) {
    const parsed = parseRgbaOrHex(op.style);
    if (parsed === null) continue;
    if (
      parsed.rgb.r === primaryRgb.r &&
      parsed.rgb.g === primaryRgb.g &&
      parsed.rgb.b === primaryRgb.b
    ) {
      primaryAlpha = Math.max(primaryAlpha, parsed.a * op.alpha);
    }
    if (
      parsed.rgb.r === secondaryRgb.r &&
      parsed.rgb.g === secondaryRgb.g &&
      parsed.rgb.b === secondaryRgb.b
    ) {
      secondaryAlpha = Math.max(secondaryAlpha, parsed.a * op.alpha);
    }
  }

  expect(primaryAlpha, `F${floor}.${room}: live Pass 1 primary alpha > 0`).toBeGreaterThan(0);
  expect(secondaryAlpha, `F${floor}.${room}: live Pass 1 secondary alpha > 0`).toBeGreaterThan(0);
  if (room === 'boss') {
    expect(primaryAlpha, `F${floor}.boss: live Pass 1 bossPrimary alpha`).toBeCloseTo(0.86, 4);
    expect(secondaryAlpha, `F${floor}.boss: live Pass 1 bossSecondary alpha`).toBeCloseTo(0.82, 4);
  }

  return [
    { label: 'Pass1.primary', rgb: primaryRgb, alpha: primaryAlpha },
    { label: 'Pass1.secondary', rgb: secondaryRgb, alpha: secondaryAlpha },
  ];
}

interface CalibratedPairSpec {
  readonly label: string;
  readonly floor: AuditedFloor;
  readonly room: ChamberFramingRoomMarker;
  readonly expectedApron: string;
  readonly expectedRail: string;
}

const CALIBRATED_R65_4_PAIRS: readonly CalibratedPairSpec[] = [
  { label: '2F.boss', floor: 2, room: 'boss', expectedApron: '#470002', expectedRail: '#4D0305' },
  { label: '3F.elite', floor: 3, room: 'elite', expectedApron: '#431000', expectedRail: '#481100' },
  { label: '3F.boss', floor: 3, room: 'boss', expectedApron: '#470400', expectedRail: '#4D0501' },
  { label: '4F.vault', floor: 4, room: 'vault', expectedApron: '#391C01', expectedRail: '#3E1D00' },
  { label: '4F.elite', floor: 4, room: 'elite', expectedApron: '#430F00', expectedRail: '#481000' },
  { label: '4F.boss', floor: 4, room: 'boss', expectedApron: '#480000', expectedRail: '#4E0202' },
  { label: '4F.secret', floor: 4, room: 'secret', expectedApron: '#440128', expectedRail: '#4B042D' },
  { label: '5F.vault', floor: 5, room: 'vault', expectedApron: '#381E03', expectedRail: '#3C1F00' },
  { label: '5F.altar', floor: 5, room: 'altar', expectedApron: '#3F0142', expectedRail: '#460549' },
  { label: '5F.elite', floor: 5, room: 'elite', expectedApron: '#430F00', expectedRail: '#481101' },
  { label: '5F.boss', floor: 5, room: 'boss', expectedApron: '#480002', expectedRail: '#4E0204' },
  { label: '5F.secret', floor: 5, room: 'secret', expectedApron: '#44011D', expectedRail: '#4C0422' },
];

describe('[R65.4] 2F/3F/4F/5F live apron->rail & Pass1->apron->rail Machado CVD photometry closure', () => {
  it('1. binds live Canvas2D apron->rail order & peak alphas, enforces compMax(N/P/D/T) <= 0.022, 20-FG minCR >= 4.50, per-mode anti-inversion, and dE76(rail,apron) >= 1.9 across ALL 27 pairs + Pass1 + 5F bell / 2F mist stacks', () => {
    const bellPoolRgb = hexToRgb(BELL_NODAL_AMETHYST_POOL);
    const bellFilRgb = hexToRgb(BELL_NODAL_CHIME_FILIGREE);
    const mistRibRgb = hexToRgb(STELE_MIST_RIBBON_PIGMENT);
    const mistFilRgb = hexToRgb(STELE_MIST_FILAMENT_PIGMENT);

    const lumBreaches: string[] = [];
    const crBreaches: string[] = [];
    const inversionBreaches: string[] = [];
    const railApronDeBreaches: string[] = [];
    let checkedPairCount = 0;

    const floorRooms: readonly (readonly [AuditedFloor, readonly ChamberFramingRoomMarker[]])[] = [
      [2, CHAMBER_ROOMS],
      [3, FRAMED_3F_ROOMS],
      [4, CHAMBER_ROOMS],
      [5, CHAMBER_ROOMS],
    ];

    for (const [floor, rooms] of floorRooms) {
      const p = FLOOR_THEMES[floor].palette;
      const wallCapRgb = hexToRgb(p.wallCap);
      const foregrounds = get20Foregrounds(p.wallRimColor);
      expect(foregrounds).toHaveLength(20);
      const substrates = getSubstratesForFloor(floor);

      for (const room of rooms) {
        checkedPairCount += 1;
        const pig = getPigmentPair(floor, room);
        const apronRgb = hexToRgb(pig.apron);
        const railRgb = hexToRgb(pig.rail);

        // Live Canvas2D binding: draw order, geometric containment, and continuous peak alphas ([P2-2])
        const { apronPeak, railPeak } = bindLiveApronRailContract(floor, room);
        const pass1Layers = room === 'secret' ? [] : bindLivePass1Layers(floor, room);

        // Rail-vs-apron perceptual distinction
        const deRailApron = deltaE76(railRgb, apronRgb);
        if (deRailApron < 1.9) {
          railApronDeBreaches.push(
            `F${floor}.${room} (${pig.apron}/${pig.rail}) dE76(rail,apron)=${deRailApron.toFixed(2)} < 1.90`,
          );
        }

        const checkSurface = (label: string, rgb: Rgb, lumCap: number): void => {
          const phot = measureSurfacePhotometry(rgb, foregrounds, wallCapRgb);
          if (phot.compMax > lumCap) {
            lumBreaches.push(
              `F${floor}.${room} ${label} compMax=${phot.compMax.toFixed(5)} (${phot.worstLumMode}) > ${lumCap}`,
            );
          }
          if (phot.minCr < 4.5) {
            crBreaches.push(
              `F${floor}.${room} ${label} minCR=${phot.minCr.toFixed(3)} (${phot.worstCrDetail}) < 4.50`,
            );
          }
          if (phot.modeInversions.length > 0) {
            inversionBreaches.push(
              `F${floor}.${room} ${label} per-mode inversion: ${phot.modeInversions.join(', ')}`,
            );
          }
        };

        const checkWithFloorOverlays = (baseLabel: string, baseRgb: Rgb): void => {
          checkSurface(baseLabel, baseRgb, 0.022);
          if (floor === 5) {
            checkSurface(`${baseLabel}+bellPool@0.76`, blendRgb(bellPoolRgb, baseRgb, 0.76), 0.022);
            checkSurface(`${baseLabel}+bellFil@0.84`, blendRgb(bellFilRgb, baseRgb, 0.84), 0.022);
          } else if (floor === 2) {
            const mistCap = room === 'boss' ? 0.022 : 0.024;
            const mRib = blendRgb(mistRibRgb, baseRgb, 0.065);
            const mAb = blendRgb(mistFilRgb, mRib, 0.016);
            checkSurface(`${baseLabel}+mistRib@0.065`, mRib, mistCap);
            checkSurface(`${baseLabel}+mistAB`, mAb, mistCap);
          }
        };

        // Raw Normal luminance bounds (raw pigments are never painted at alpha=1.0; live peak alphas checked below)
        const rawApronL = modeLuminance(apronRgb, null);
        const rawRailL = modeLuminance(railRgb, null);
        if (rawApronL > 0.022) {
          lumBreaches.push(`F${floor}.${room} raw.apron(${pig.apron}) rawL=${rawApronL.toFixed(5)} > 0.022`);
        }
        if (rawRailL > 0.022) {
          lumBreaches.push(`F${floor}.${room} raw.rail(${pig.rail}) rawL=${rawRailL.toFixed(5)} > 0.022`);
        }

        for (const [subName, subRgb] of substrates) {
          const directApron = blendRgb(apronRgb, subRgb, apronPeak);
          const directRail = blendRgb(railRgb, subRgb, railPeak);
          const liveRailOverApron = blendRgb(railRgb, directApron, railPeak);

          checkWithFloorOverlays(`apron@${subName}`, directApron);
          checkWithFloorOverlays(`rail@${subName}`, directRail);
          checkWithFloorOverlays(`rail@apron@${subName}`, liveRailOverApron);

          // Live Pass 1 (drawSpecialRoomSurroundingInlay) -> Pass 2a apron -> Pass 2a rail stack
          for (const p1 of pass1Layers) {
            const p1Sub = blendRgb(p1.rgb, subRgb, p1.alpha);
            const p1Apron = blendRgb(apronRgb, p1Sub, apronPeak);
            const p1Rail = blendRgb(railRgb, p1Apron, railPeak);
            checkWithFloorOverlays(`apron@${p1.label}@${subName}`, p1Apron);
            checkWithFloorOverlays(`rail@apron@${p1.label}@${subName}`, p1Rail);
          }
        }
      }
    }

    expect(checkedPairCount).toBe(27);
    expect(lumBreaches, `Live Machado CVD compMax breaches:\n${lumBreaches.join('\n')}`).toEqual([]);
    expect(crBreaches, `20-FG WCAG/Machado minCR >= 4.50 breaches:\n${crBreaches.join('\n')}`).toEqual([]);
    expect(
      inversionBreaches,
      `Per-mode anti-inversion L_mode < L_mode(wallCap) breaches:\n${inversionBreaches.join('\n')}`,
    ).toEqual([]);
    expect(
      railApronDeBreaches,
      `Rail-vs-apron dE76 >= 1.9 breaches:\n${railApronDeBreaches.join('\n')}`,
    ).toEqual([]);
  });

  it('2. locks all 12 [65.4] co-calibrated apron/rail pairs with <= 0.0218 headroom across live rail@apron + Pass1 stacks, dE76(rail,apron) >= 2.5, and min-shimmer rail dE76 >= 19.0', () => {
    const bellPoolRgb = hexToRgb(BELL_NODAL_AMETHYST_POOL);
    const bellFilRgb = hexToRgb(BELL_NODAL_CHIME_FILIGREE);
    const mistRibRgb = hexToRgb(STELE_MIST_RIBBON_PIGMENT);
    const mistFilRgb = hexToRgb(STELE_MIST_FILAMENT_PIGMENT);
    const hexMismatches: string[] = [];

    for (const spec of CALIBRATED_R65_4_PAIRS) {
      const pig = getPigmentPair(spec.floor, spec.room);
      if (pig.apron !== spec.expectedApron || pig.rail !== spec.expectedRail) {
        hexMismatches.push(
          `${spec.label}: expected ${spec.expectedApron}/${spec.expectedRail}, got ${pig.apron}/${pig.rail}`,
        );
        continue;
      }

      const apronRgb = hexToRgb(pig.apron);
      const railRgb = hexToRgb(pig.rail);
      const { apronPeak, railPeak } = bindLiveApronRailContract(spec.floor, spec.room);
      const pass1Layers = spec.room === 'secret' ? [] : bindLivePass1Layers(spec.floor, spec.room);

      const p = FLOOR_THEMES[spec.floor].palette;
      const wallCapRgb = hexToRgb(p.wallCap);
      const foregrounds = get20Foregrounds(p.wallRimColor);
      const substrates = getSubstratesForFloor(spec.floor);

      let maxComp = 0;
      let minCr = Number.POSITIVE_INFINITY;
      const record = (rgb: Rgb): void => {
        const phot = measureSurfacePhotometry(rgb, foregrounds, wallCapRgb);
        if (phot.compMax > maxComp) maxComp = phot.compMax;
        if (phot.minCr < minCr) minCr = phot.minCr;
        expect(phot.modeInversions, `${spec.label} per-mode anti-inversion`).toEqual([]);
      };
      const recordAllStacks = (baseRgb: Rgb): void => {
        record(baseRgb);
        if (spec.floor === 5) {
          record(blendRgb(bellPoolRgb, baseRgb, 0.76));
          record(blendRgb(bellFilRgb, baseRgb, 0.84));
        } else if (spec.floor === 2) {
          const mRib = blendRgb(mistRibRgb, baseRgb, 0.065);
          record(mRib);
          record(blendRgb(mistFilRgb, mRib, 0.016));
        }
      };

      record(apronRgb);
      record(railRgb);
      for (const [, subRgb] of substrates) {
        const aComp = blendRgb(apronRgb, subRgb, apronPeak);
        const rComp = blendRgb(railRgb, subRgb, railPeak);
        const live = blendRgb(railRgb, aComp, railPeak);
        recordAllStacks(aComp);
        recordAllStacks(rComp);
        recordAllStacks(live);
        for (const p1 of pass1Layers) {
          const p1Sub = blendRgb(p1.rgb, subRgb, p1.alpha);
          const p1Apron = blendRgb(apronRgb, p1Sub, apronPeak);
          const p1Rail = blendRgb(railRgb, p1Apron, railPeak);
          recordAllStacks(p1Apron);
          recordAllStacks(p1Rail);
        }
      }

      expect(
        maxComp,
        `${spec.label} (${pig.apron}/${pig.rail}) maxComp=${maxComp.toFixed(5)} <= 0.0218`,
      ).toBeLessThanOrEqual(0.0218);
      expect(
        minCr,
        `${spec.label} (${pig.apron}/${pig.rail}) minCR=${minCr.toFixed(3)} >= 4.50`,
      ).toBeGreaterThanOrEqual(4.5);

      const deRA = deltaE76(railRgb, apronRgb);
      expect(
        deRA,
        `${spec.label} (${pig.apron}/${pig.rail}) dE76(rail,apron)=${deRA.toFixed(2)} >= 2.50`,
      ).toBeGreaterThanOrEqual(2.5);

      const minRailAlpha = railPeak * 0.86;
      const floorBaseRgb = hexToRgb(p.floorBase);
      const floorWashRgb = hexToRgb(p.floorWash);
      const dEBase = deltaE76(blendRgb(railRgb, floorBaseRgb, minRailAlpha), floorBaseRgb);
      const dEWash = deltaE76(blendRgb(railRgb, floorWashRgb, minRailAlpha), floorWashRgb);
      expect(
        dEBase,
        `${spec.label}.rail min-shimmer dE76(floorBase)=${dEBase.toFixed(2)} >= 19.0`,
      ).toBeGreaterThanOrEqual(19.0);
      expect(
        dEWash,
        `${spec.label}.rail min-shimmer dE76(floorWash)=${dEWash.toFixed(2)} >= 19.0`,
      ).toBeGreaterThanOrEqual(19.0);
    }

    expect(hexMismatches, `Locked [65.4] apron/rail hex mismatches:\n${hexMismatches.join('\n')}`).toEqual([]);
  });

  it('3. enforces strict hue exclusion bands (2F ![175..215], 3F ![120..195], 4F ![135..195], 5F ![255..285]), exact uniqueness (3F 14/14, 2F/4F/5F 41/42), and zero cross-table/cross-file hex collisions', () => {
    const floorExclusionBands: Readonly<Record<AuditedFloor, readonly [number, number]>> = {
      2: [175, 215],
      3: [120, 195],
      4: [135, 195],
      5: [255, 285],
    };

    // 3F hue exclusion & 14/14 uniqueness
    expect(Object.isFrozen(SEAL_COURT_INLAY_PIGMENTS)).toBe(true);
    const f3Slots: string[] = [SEAL_COURT_CADENCE_WELL, SEAL_COURT_CADENCE_FILLET];
    const [h3Lo, h3Hi] = floorExclusionBands[3];
    for (const room of FRAMED_3F_ROOMS) {
      const pig = SEAL_COURT_INLAY_PIGMENTS[room];
      expect(Object.isFrozen(pig)).toBe(true);
      f3Slots.push(pig.apron, pig.rail);
      for (const [kind, hex] of [
        ['apron', pig.apron],
        ['rail', pig.rail],
      ] as const) {
        const h = rgbHueDeg(hexToRgb(hex));
        expect(
          h < h3Lo || h > h3Hi,
          `3F.${room}.${kind} (${hex}) H=${h.toFixed(1)} deg outside [${h3Lo}..${h3Hi}]`,
        ).toBe(true);
      }
    }
    expect(f3Slots).toHaveLength(14);
    expect(new Set(f3Slots).size).toBe(14);

    // 2F/4F/5F uniqueness (41/42) & hue exclusion
    expect(Object.isFrozen(CHAMBER_FRAMING_PIGMENTS)).toBe(true);
    const chamberSlots: string[] = [];
    for (const fl of CHAMBER_FLOORS_ALL) {
      expect(Object.isFrozen(CHAMBER_FRAMING_PIGMENTS[fl])).toBe(true);
      const [hLo, hHi] = floorExclusionBands[fl];
      for (const room of CHAMBER_ROOMS) {
        const pig = CHAMBER_FRAMING_PIGMENTS[fl][room];
        expect(Object.isFrozen(pig)).toBe(true);
        chamberSlots.push(pig.apron, pig.rail);
        for (const [kind, hex] of [
          ['apron', pig.apron],
          ['rail', pig.rail],
        ] as const) {
          const h = rgbHueDeg(hexToRgb(hex));
          expect(
            h < hLo || h > hHi,
            `${fl}F.${room}.${kind} (${hex}) H=${h.toFixed(1)} deg outside [${hLo}..${hHi}]`,
          ).toBe(true);
        }
      }
    }
    expect(chamberSlots).toHaveLength(42);
    expect(new Set(chamberSlots).size).toBe(41);

    // Zero overlap between 3F SEAL_COURT_INLAY_PIGMENTS and 2F/4F/5F CHAMBER_FRAMING_PIGMENTS
    const f3Set = new Set(f3Slots.map((h) => h.toUpperCase()));
    const crossTableCollisions = chamberSlots.filter((h) => f3Set.has(h.toUpperCase()));
    expect(crossTableCollisions, '0 cross-table hex collisions between 3F and 2F/4F/5F').toEqual([]);

    // Zero cross-file collisions for all calibrated [65.4] hexes across src/render/*.ts (excluding the two tables themselves)
    const calibratedHexSet = new Set(
      CALIBRATED_R65_4_PAIRS.flatMap((s) => [s.expectedApron.toUpperCase(), s.expectedRail.toUpperCase()]),
    );
    const renderDir = path.resolve('src/render');
    const crossFileCollisions: string[] = [];
    for (const fname of fs.readdirSync(renderDir)) {
      if (!fname.endsWith('.ts')) continue;
      let txt = fs.readFileSync(path.join(renderDir, fname), 'utf8');
      if (fname === 'tiles.ts') {
        txt = txt.replace(/export const SEAL_COURT_INLAY_PIGMENTS[\s\S]*?\}\);/, '');
        txt = txt.replace(/export const CHAMBER_FRAMING_PIGMENTS[\s\S]*?\}\);/, '');
      }
      const upper = txt.toUpperCase();
      for (const hex of calibratedHexSet) {
        if (upper.includes(hex)) {
          crossFileCollisions.push(`${fname}:${hex}`);
        }
      }
    }
    expect(crossFileCollisions, '0 cross-file collisions for calibrated [65.4] hexes').toEqual([]);
  });

  it('4. satisfies static source hygiene redlines across ALL touched test files (LF-only CR=0, zero forbidden tokens, zero any/postfix-non-null)', () => {
    const shadowToken = ['shadow', 'Blur'].join('');
    const alphaToken = ['.', 'global', 'Alpha'].join('');
    const tsIgnore = ['@ts', '-ignore'].join('');
    const tsExpect = ['@ts', '-expect-error'].join('');
    const eslintDis = ['eslint', '-disable'].join('');
    const postfixBangRe = /\b[A-Za-z_$][A-Za-z0-9_$]*!(?!=)/;

    const touchedTestFiles: readonly string[] = [
      'tests/world-audit-65-4-rail-cvd-photometry.test.ts',
      'tests/world-3f-inlay-and-seal-cadence.test.ts',
      'tests/world-2f-4f-5f-chamber-framing.test.ts',
    ];

    for (const relPath of touchedTestFiles) {
      const src = fs.readFileSync(path.resolve(relPath), 'utf8');
      expect(src.includes('\r'), `${relPath}: LF-only (CR=0)`).toBe(false);
      expect(src.includes(shadowToken), `${relPath}: 0 shadow token`).toBe(false);
      expect(src.includes(alphaToken), `${relPath}: 0 raw alpha token`).toBe(false);
      expect(src.includes(tsIgnore), `${relPath}: 0 ts-ign`).toBe(false);
      expect(src.includes(tsExpect), `${relPath}: 0 ts-exp`).toBe(false);
      expect(src.includes(eslintDis), `${relPath}: 0 lint-dis`).toBe(false);
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(/:\s*any\b|\bas\s+any\b/.test(codeOnly), `${relPath}: 0 any`).toBe(false);
      expect(postfixBangRe.test(codeOnly), `${relPath}: 0 postfix non-null assertion`).toBe(false);
    }
  });
});
