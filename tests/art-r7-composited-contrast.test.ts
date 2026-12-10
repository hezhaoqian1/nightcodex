import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserHoverState = {
  exists: false,
  nextCtx: null as CanvasRenderingContext2D | null,
};

const mockHoverCanvasStyle: { cursor: string } = { cursor: '' };
const mockHoverCanvasObj = {
  style: mockHoverCanvasStyle,
  parentElement: null as unknown,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 }),
};

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => phaserHoverState.exists,
        remove: () => {
          phaserHoverState.exists = false;
        },
        createCanvas: () => {
          phaserHoverState.exists = true;
          return {
            getContext: () => phaserHoverState.nextCtx,
            refresh: () => {},
          };
        },
      };
      public readonly add = {
        image: () => ({ destroy: () => {} }),
      };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: mockHoverCanvasObj };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  drawBossHudBar,
  resolveBossHudLayout,
  type BossStageHudView,
} from '../src/render/bossStage';
import { VIEWPORT, type RoomMarker } from '../src/render/coords';
import { drawRoomMarker } from '../src/render/emblems';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import * as paletteModule from '../src/render/palette';
import { PALETTE, hexToRgb } from '../src/render/palette';
import {
  drawUnitStatusAuras,
  type UnitStatusAuraInput,
} from '../src/render/statusAura';
import {
  EXPLORED_FLOOR_FOG_ALPHA,
  EXPLORED_WALL_FOG_ALPHA,
  disposeTileCaches,
  drawDungeonTile,
  type DungeonRenderView,
} from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  type DungeonFloor,
  type Point,
  type Room,
  type RunState,
  type TileKind,
  type TrapNode,
} from '../src/sim/index';

// =============================================================================
// 1. Exact WCAG 2.1 Relative Luminance + Machado (2009) P/D/T CVD Math
// =============================================================================

interface RgbFloat {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

interface RgbaColor extends RgbFloat {
  readonly a: number;
}

type Matrix3x3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

type VisionMode = 'normal' | 'protanopia' | 'deuteranopia' | 'tritanopia';

const VISION_MATRICES: Readonly<Record<VisionMode, Matrix3x3>> = {
  normal: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  // Machado, Oliveira & Fernandes (2009) severity 1.0 linear-sRGB matrices
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

const ALL_VISION_MODES: readonly VisionMode[] = [
  'normal',
  'protanopia',
  'deuteranopia',
  'tritanopia',
];

const CVD_MODES: readonly VisionMode[] = [
  'protanopia',
  'deuteranopia',
  'tritanopia',
];

function srgbToLinear(channel255: number): number {
  const c = Math.max(0, Math.min(255, channel255)) / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function parseCanvasColor(style: string): RgbaColor {
  const s = style.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) {
    const { r, g, b } = hexToRgb(s);
    return { r, g, b, a: 1 };
  }
  const rgbaMatch =
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(s);
  if (rgbaMatch) {
    return {
      r: Number(rgbaMatch[1]),
      g: Number(rgbaMatch[2]),
      b: Number(rgbaMatch[3]),
      a: rgbaMatch[4] !== undefined ? Number(rgbaMatch[4]) : 1,
    };
  }
  throw new Error(`Unsupported Canvas2D color string: ${style}`);
}

function rgbFromHex(hex: string): RgbFloat {
  const { r, g, b } = hexToRgb(hex);
  return { r, g, b };
}

function compositeOver(fg: RgbFloat, bg: RgbFloat, alpha: number): RgbFloat {
  const a = Math.max(0, Math.min(1, alpha));
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
  };
}

function compositeLighter(bg: RgbFloat, light: RgbFloat, alpha: number): RgbFloat {
  const a = Math.max(0, Math.min(1, alpha));
  return {
    r: Math.min(255, bg.r + light.r * a),
    g: Math.min(255, bg.g + light.g * a),
    b: Math.min(255, bg.b + light.b * a),
  };
}

function relativeLuminanceRgb(rgb: RgbFloat, mode: VisionMode = 'normal'): number {
  const m = VISION_MATRICES[mode];
  const lr = srgbToLinear(rgb.r);
  const lg = srgbToLinear(rgb.g);
  const lb = srgbToLinear(rgb.b);
  const nr = Math.max(0, Math.min(1, m[0][0] * lr + m[0][1] * lg + m[0][2] * lb));
  const ng = Math.max(0, Math.min(1, m[1][0] * lr + m[1][1] * lg + m[1][2] * lb));
  const nb = Math.max(0, Math.min(1, m[2][0] * lr + m[2][1] * lg + m[2][2] * lb));
  return 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
}

function wcagContrastRatio(a: RgbFloat, b: RgbFloat, mode: VisionMode = 'normal'): number {
  const la = relativeLuminanceRgb(a, mode);
  const lb = relativeLuminanceRgb(b, mode);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

function matchesHexRgb(style: string, hex: string): boolean {
  const parsed = parseCanvasColor(style);
  const target = hexToRgb(hex);
  return (
    Math.round(parsed.r) === target.r &&
    Math.round(parsed.g) === target.g &&
    Math.round(parsed.b) === target.b
  );
}

// =============================================================================
// 2. Real Canvas2D Draw-Op Recording Mock (Zero Silent Coercion)
// =============================================================================

interface RecordedRectOp {
  readonly seq: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly style: string;
  readonly globalAlpha: number;
}

interface RecordedTextOp {
  readonly seq: number;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly maxW: number | undefined;
  readonly style: string;
  readonly globalAlpha: number;
  readonly font: string;
  readonly align: CanvasTextAlign;
}

interface RecordedPathPaintOp {
  readonly seq: number;
  readonly kind: 'fill' | 'stroke';
  readonly style: string;
  readonly globalAlpha: number;
  readonly lineWidth: number;
  readonly lineDash: readonly number[];
  readonly pointCount: number;
  readonly closed: boolean;
  readonly ellipseCount: number;
  readonly arcCount: number;
  readonly lastArcCx: number;
  readonly lastArcCy: number;
  readonly lastArcRadius: number;
}

interface CanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillRects: RecordedRectOp[];
  readonly texts: RecordedTextOp[];
  readonly pathPaints: RecordedPathPaintOp[];
  readonly getSaveDepth: () => number;
  readonly getMinSaveDepth: () => number;
  readonly reset: () => void;
}

function createCanvasRecorder(initialGlobalAlpha = 1): CanvasRecorder {
  const fillRects: RecordedRectOp[] = [];
  const texts: RecordedTextOp[] = [];
  const pathPaints: RecordedPathPaintOp[] = [];

  let seq = 0;
  let saveDepth = 0;
  let minSaveDepth = 0;
  let tx = 0;
  let ty = 0;
  let font = '12px sans-serif';
  let textAlign: CanvasTextAlign = 'left';
  let textBaseline: CanvasTextBaseline = 'middle';
  let fillStyle: unknown = PALETTE.inkDeep;
  let strokeStyle: unknown = PALETTE.inkDeep;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = initialGlobalAlpha;
  let globalCompositeOperation = 'source-over';
  let lineDash: number[] = [];
  let lineDashOffset = 0;

  let curPoints = 0;
  let curClosed = false;
  let curEllipses = 0;
  let curArcs = 0;
  let curLastArcCx = Number.NaN;
  let curLastArcCy = Number.NaN;
  let curLastArcRadius = Number.NaN;

  const stack: Array<{
    tx: number;
    ty: number;
    font: string;
    textAlign: CanvasTextAlign;
    textBaseline: CanvasTextBaseline;
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    miterLimit: number;
    globalAlpha: number;
    lineDash: number[];
    lineDashOffset: number;
  }> = [];

  const grad = { addColorStop: (): void => {} };

  const raw = {
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get textAlign() {
      return textAlign;
    },
    set textAlign(v: CanvasTextAlign) {
      textAlign = v;
    },
    get textBaseline() {
      return textBaseline;
    },
    set textBaseline(v: CanvasTextBaseline) {
      textBaseline = v;
    },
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
    get lineDashOffset() {
      return lineDashOffset;
    },
    set lineDashOffset(v: number) {
      lineDashOffset = v;
    },
    save(): void {
      saveDepth += 1;
      stack.push({
        tx,
        ty,
        font,
        textAlign,
        textBaseline,
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        globalAlpha,
        lineDash: [...lineDash],
        lineDashOffset,
      });
    },
    restore(): void {
      saveDepth -= 1;
      if (saveDepth < minSaveDepth) minSaveDepth = saveDepth;
      const top = stack.pop();
      if (top) {
        tx = top.tx;
        ty = top.ty;
        font = top.font;
        textAlign = top.textAlign;
        textBaseline = top.textBaseline;
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
        lineWidth = top.lineWidth;
        lineCap = top.lineCap;
        lineJoin = top.lineJoin;
        miterLimit = top.miterLimit;
        globalAlpha = top.globalAlpha;
        lineDash = top.lineDash;
        lineDashOffset = top.lineDashOffset;
      }
    },
    translate(dx: number, dy: number): void {
      tx += dx;
      ty += dy;
    },
    scale(): void {},
    rotate(): void {},
    clip(): void {},
    setLineDash(segs: number[]): void {
      lineDash = Array.isArray(segs) ? [...segs] : [];
    },
    getLineDash(): number[] {
      return [...lineDash];
    },
    beginPath(): void {
      curPoints = 0;
      curClosed = false;
      curEllipses = 0;
      curArcs = 0;
      curLastArcCx = Number.NaN;
      curLastArcCy = Number.NaN;
      curLastArcRadius = Number.NaN;
    },
    closePath(): void {
      curClosed = true;
    },
    moveTo(): void {
      curPoints += 1;
    },
    lineTo(): void {
      curPoints += 1;
    },
    bezierCurveTo(): void {
      curPoints += 1;
    },
    quadraticCurveTo(): void {
      curPoints += 1;
    },
    rect(): void {
      curPoints += 4;
      curClosed = true;
    },
    roundRect(): void {
      curPoints += 4;
      curClosed = true;
    },
    arc(x: number, y: number, r: number): void {
      curArcs += 1;
      curLastArcCx = x + tx;
      curLastArcCy = y + ty;
      curLastArcRadius = r;
    },
    ellipse(): void {
      curEllipses += 1;
    },
    fill(): void {
      if (typeof fillStyle === 'string') {
        pathPaints.push({
          seq: ++seq,
          kind: 'fill',
          style: fillStyle,
          globalAlpha,
          lineWidth,
          lineDash: [...lineDash],
          pointCount: curPoints,
          closed: curClosed,
          ellipseCount: curEllipses,
          arcCount: curArcs,
          lastArcCx: curLastArcCx,
          lastArcCy: curLastArcCy,
          lastArcRadius: curLastArcRadius,
        });
      }
    },
    stroke(): void {
      if (typeof strokeStyle === 'string') {
        pathPaints.push({
          seq: ++seq,
          kind: 'stroke',
          style: strokeStyle,
          globalAlpha,
          lineWidth,
          lineDash: [...lineDash],
          pointCount: curPoints,
          closed: curClosed,
          ellipseCount: curEllipses,
          arcCount: curArcs,
          lastArcCx: curLastArcCx,
          lastArcCy: curLastArcCy,
          lastArcRadius: curLastArcRadius,
        });
      }
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      if (typeof fillStyle === 'string') {
        fillRects.push({
          seq: ++seq,
          x: x + tx,
          y: y + ty,
          w,
          h,
          style: fillStyle,
          globalAlpha,
        });
      }
    },
    strokeRect(): void {
      ++seq;
    },
    fillText(text: string, x: number, y: number, maxW?: number): void {
      if (typeof fillStyle === 'string') {
        texts.push({
          seq: ++seq,
          text,
          x: x + tx,
          y: y + ty,
          maxW,
          style: fillStyle,
          globalAlpha,
          font,
          align: textAlign,
        });
      }
    },
    strokeText(): void {
      ++seq;
    },
    measureText(text: string): { readonly width: number } {
      let width = 0;
      for (let i = 0; i < text.length; i += 1) {
        width += text.charCodeAt(i) > 0x2e7f ? 12 : 7.2;
      }
      return { width };
    },
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    drawImage(): void {},
    clearRect(): void {},
    setTransform(): void {},
  };

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    fillRects,
    texts,
    pathPaints,
    getSaveDepth: () => saveDepth,
    getMinSaveDepth: () => minSaveDepth,
    reset: () => {
      fillRects.length = 0;
      texts.length = 0;
      pathPaints.length = 0;
      seq = 0;
      saveDepth = 0;
      minSaveDepth = 0;
      tx = 0;
      ty = 0;
      globalAlpha = initialGlobalAlpha;
      globalCompositeOperation = 'source-over';
      lineDash = [];
      stack.length = 0;
    },
  };
}

// =============================================================================
// 3. Boss HP Threshold Pill Contrast (WCAG AAA >= 7.0:1 Normal, >= 4.5:1 P/D/T)
// =============================================================================

function makeBossHudView(overrides: Partial<BossStageHudView> = {}): BossStageHudView {
  return {
    archetypeId: 'f3_abyss',
    bossName: '渊蚀兽',
    bossTitle: '渊蚀守坛',
    clan: 'corrode',
    element: 'water',
    hp: 120,
    maxHp: 140,
    shield: 0,
    phase: 1,
    maxPhases: 2,
    phaseTitle: '渊潮凝盾',
    phaseThresholdsBp: [5000],
    weakness: 0,
    enrageStacks: 0,
    effectiveHostility: 15,
    intentSummary: null,
    charge: null,
    ...overrides,
  };
}

describe('Stage 5 R7 Part A — 1. Boss HP-bar phase threshold pills (bossStage.ts)', () => {
  it('paints a dark inkDeep (alpha >= 0.85) backing pill covering pctText BEFORE fillText across Phase 1/2/3 HP fills & shield, clearing >= 7.0:1 (AAA) Normal and >= 4.5:1 Machado P/D/T', () => {
    const cases: readonly {
      readonly label: string;
      readonly view: BossStageHudView;
      readonly expectedPct: readonly string[];
      readonly hpFillHex: string;
      readonly viewportWidth: number;
    }[] = [
      {
        label: 'f3_abyss Phase 1 (50% over foeOchre @ 1280)',
        view: makeBossHudView({ hp: 130, maxHp: 140, phase: 1, maxPhases: 2, phaseThresholdsBp: [5000] }),
        expectedPct: ['50%'],
        hpFillHex: PALETTE.foeOchre,
        viewportWidth: 1280,
      },
      {
        label: 'f5_warden_brazier Phase 1 (65% & 30% over foeOchre @ 1280)',
        view: makeBossHudView({
          archetypeId: 'f5_warden_brazier',
          bossName: '炉烬兽',
          bossTitle: '镇渊古炉 · 炉烬兽',
          clan: 'ember',
          element: 'metal',
          hp: 190,
          maxHp: 200,
          phase: 1,
          maxPhases: 3,
          phaseTitle: '铸铜镇殿',
          phaseThresholdsBp: [6500, 3000],
        }),
        expectedPct: ['65%', '30%'],
        hpFillHex: PALETTE.foeOchre,
        viewportWidth: 1280,
      },
      {
        label: 'f5_warden_brazier Phase 1 (65% & 30% over foeOchre @ 1024)',
        view: makeBossHudView({
          archetypeId: 'f5_warden_brazier',
          bossName: '炉烬兽',
          bossTitle: '镇渊古炉 · 炉烬兽',
          clan: 'ember',
          element: 'metal',
          hp: 190,
          maxHp: 200,
          phase: 1,
          maxPhases: 3,
          phaseTitle: '铸铜镇殿',
          phaseThresholdsBp: [6500, 3000],
        }),
        expectedPct: ['65%', '30%'],
        hpFillHex: PALETTE.foeOchre,
        viewportWidth: 1024,
      },
      {
        label: 'f5_warden_brazier Phase 2 (30% over foeOchre @ 1280)',
        view: makeBossHudView({
          archetypeId: 'f5_warden_brazier',
          bossName: '炉烬兽',
          bossTitle: '镇渊古炉 · 炉烬兽',
          clan: 'ember',
          element: 'fire',
          hp: 110,
          maxHp: 200,
          phase: 2,
          maxPhases: 3,
          phaseTitle: '赤炉焚渊',
          phaseThresholdsBp: [6500, 3000],
        }),
        expectedPct: ['30%'],
        hpFillHex: PALETTE.foeOchre,
        viewportWidth: 1280,
      },
      {
        label: 'Phase 3 climax dangerCoral fill (25% uncrossed over dangerCoral @ 1280)',
        view: makeBossHudView({
          archetypeId: 'f5_warden_brazier',
          bossName: '炉烬兽',
          bossTitle: '镇渊古炉 · 炉烬兽',
          clan: 'ember',
          element: 'earth',
          hp: 55,
          maxHp: 100,
          phase: 3,
          maxPhases: 3,
          phaseTitle: '终夜融炉',
          phaseThresholdsBp: [7500, 5000, 2500],
        }),
        expectedPct: ['25%'],
        hpFillHex: PALETTE.dangerCoral,
        viewportWidth: 1280,
      },
      {
        label: 'High-shield bar (50% over jadeBright shield segment @ 1280)',
        view: makeBossHudView({
          hp: 76,
          maxHp: 140,
          shield: 50,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
        }),
        expectedPct: ['50%'],
        hpFillHex: PALETTE.jadeBright,
        viewportWidth: 1280,
      },
      {
        label: 'Near-right threshold flips cleanly left inside bar clamp (95% @ 1280)',
        view: makeBossHudView({
          hp: 140,
          maxHp: 140,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [9500],
        }),
        expectedPct: ['95%'],
        hpFillHex: PALETTE.foeOchre,
        viewportWidth: 1280,
      },
    ];

    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      for (const tc of cases) {
        const rec = createCanvasRecorder();
        drawBossHudBar(rec.ctx, tc.view, 0.5, false, tc.viewportWidth);
        expect(rec.getSaveDepth(), `${tc.label}: balanced save/restore`).toBe(0);
        expect(rec.getMinSaveDepth(), `${tc.label}: no negative saveDepth`).toBe(0);

        const layout = resolveBossHudLayout(tc.viewportWidth);
        const barY = layout.y + 33;
        const barH = 14;
        const barX = layout.x + 56;
        // Identify the HP bar track rect (`PALETTE.inkDeep` at `(barX, barY)` with height `barH`)
        const barTrack = rec.fillRects.find(
          (r) =>
            r.x === barX &&
            r.y === barY &&
            r.h === barH &&
            r.w >= 140 &&
            matchesHexRgb(r.style, PALETTE.inkDeep),
        );
        expect(barTrack, `${tc.label}: HP bar track rect must exist`).toBeDefined();
        const barW = barTrack!.w;

        const pillSpans: Array<{ readonly text: string; readonly x: number; readonly r: number }> = [];

        for (const pct of tc.expectedPct) {
          const textOp = rec.texts.find((t) => t.text === pct);
          expect(textOp, `${tc.label}: threshold text "${pct}" must render`).toBeDefined();
          const textW = textOp!.maxW ?? Math.ceil(rec.ctx.measureText(pct).width);

          // Find a tight dark inkDeep backing pill drawn AFTER the HP bar fill/border and BEFORE fillText(pct)
          const coveringPills = rec.fillRects.filter((r) => {
            if (r.seq <= barTrack!.seq || r.seq >= textOp!.seq) return false;
            if (!matchesHexRgb(r.style, PALETTE.inkDeep)) return false;
            // Exclude narrow 4px notch backing (w === 4) and full bar track (w >= 140)
            if (r.w < textW || r.w >= barW) return false;
            return (
              r.x <= textOp!.x &&
              r.x + r.w >= textOp!.x + textW &&
              r.y >= barY &&
              r.y + r.h <= barY + barH &&
              r.h >= 8 &&
              r.y <= textOp!.y - 4 &&
              r.y + r.h >= textOp!.y + 4
            );
          });

          expect(
            coveringPills.length,
            `${tc.label}: dark inkDeep backing pill must cover "${pct}" before fillText`,
          ).toBeGreaterThanOrEqual(1);

          const pill = coveringPills[coveringPills.length - 1]!;
          const pillColor = parseCanvasColor(pill.style);
          const pillAlpha = pillColor.a * pill.globalAlpha;
          expect(pillAlpha, `${tc.label} "${pct}" pill alpha >= 0.85`).toBeGreaterThanOrEqual(0.85);

          // Strict bar-bounds clamp check: pill stays inside [barX + 2, barX + barW - 4]
          expect(pill.x, `${tc.label} "${pct}" pill left clamp`).toBeGreaterThanOrEqual(barX + 2);
          expect(pill.x + pill.w, `${tc.label} "${pct}" pill right clamp`).toBeLessThanOrEqual(
            barX + barW - 4,
          );
          pillSpans.push({ text: pct, x: pill.x, r: pill.x + pill.w });

          // Real composited contrast: amberBright over (pill over HP fill)
          const fgColor = parseCanvasColor(textOp!.style);
          expect(matchesHexRgb(textOp!.style, PALETTE.amberBright)).toBe(true);
          const hpFillRgb = rgbFromHex(tc.hpFillHex);
          const compositedBg = compositeOver(pillColor, hpFillRgb, pillAlpha);
          const compositedFg = compositeOver(fgColor, compositedBg, fgColor.a * textOp!.globalAlpha);

          const normalCr = wcagContrastRatio(compositedFg, compositedBg, 'normal');
          expect(
            normalCr,
            `${tc.label} "${pct}" Normal CR=${normalCr.toFixed(2)} must clear WCAG AAA >= 7.0:1`,
          ).toBeGreaterThanOrEqual(7.0);

          for (const mode of CVD_MODES) {
            const cvdCr = wcagContrastRatio(compositedFg, compositedBg, mode);
            expect(
              cvdCr,
              `${tc.label} "${pct}" [${mode}] CR=${cvdCr.toFixed(2)} must clear >= 4.5:1`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }

        // Verify neighboring threshold pills never collide
        for (let a = 0; a < pillSpans.length; a += 1) {
          for (let b = a + 1; b < pillSpans.length; b += 1) {
            const pa = pillSpans[a]!;
            const pb = pillSpans[b]!;
            const separated = pa.r + 4 <= pb.x || pb.r + 4 <= pa.x;
            expect(
              separated,
              `${tc.label}: pills "${pa.text}" [${pa.x}, ${pa.r}] and "${pb.text}" [${pb.x}, ${pb.r}] must not collide`,
            ).toBe(true);
          }
        }
      }
      expect(withAlphaSpy, 'Zero per-frame withAlpha() churn in drawBossHudBar').toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });
});

// =============================================================================
// 4. Low-HP Crisis Aura Trough & Dense Contrast (statusAura.ts)
// =============================================================================

function makeAuraInput(overrides: Partial<UnitStatusAuraInput> = {}): UnitStatusAuraInput {
  return {
    x: 430,
    y: 312,
    plinthX: 430,
    plinthY: 312 + 128 * 0.37,
    size: 128,
    isFront: true,
    shield: 0,
    hp: 15,
    maxHp: 100,
    weakness: 0,
    statuses: [],
    animTimeSec: 0,
    reducedMotion: false,
    reducedStimulus: false,
    ...overrides,
  };
}

describe('Stage 5 R7 Part A — 2. Low-HP Crisis Aura worst-case trough CVD contrast (statusAura.ts)', () => {
  it('lifts breathAlpha trough >= 0.86, ink backing >= 0.78, dense coral >= 0.80 (while keeping calmDense <= 0.80) and clears >= 3.0:1 across Normal + Machado P/D/T over battle floor & plinth', () => {
    // Exact worst-case animation trough where Math.sin(t * 2.2) === -1
    const troughTime = (1.5 * Math.PI) / 2.2;
    expect(Math.sin(troughTime * 2.2)).toBeCloseTo(-1, 10);

    // Dense stack (activeCount = 3: shield + weakness + vulnerable) + Low-HP Crisis
    const denseCrisisInput = makeAuraInput({
      hp: 15,
      maxHp: 100,
      shield: 30,
      weakness: 2,
      statuses: [{ id: 'vulnerable', shortLabel: '易伤', stacks: 1, duration: 2, tone: 'debuff' }],
      animTimeSec: troughTime,
      reducedMotion: false,
      reducedStimulus: false,
    });

    const underRec = createCanvasRecorder();
    const overRec = createCanvasRecorder();
    drawUnitStatusAuras(underRec.ctx, { ...denseCrisisInput, layer: 'underlay' });
    drawUnitStatusAuras(overRec.ctx, { ...denseCrisisInput, layer: 'overlay' });
    expect(underRec.getSaveDepth()).toBe(0);
    expect(overRec.getSaveDepth()).toBe(0);

    // Underlay crisis broken plinth ellipses: 2 inkDeep backing strokes + 2 dangerCoral strokes
    const crisisUnderInk = underRec.pathPaints.filter(
      (p) =>
        p.kind === 'stroke' &&
        p.ellipseCount === 1 &&
        p.lineDash.length > 0 &&
        matchesHexRgb(p.style, PALETTE.inkDeep),
    );
    const crisisUnderCoral = underRec.pathPaints.filter(
      (p) =>
        p.kind === 'stroke' &&
        p.ellipseCount === 1 &&
        p.lineDash.length > 0 &&
        matchesHexRgb(p.style, PALETTE.dangerCoral),
    );
    expect(crisisUnderInk).toHaveLength(2);
    expect(crisisUnderCoral).toHaveLength(2);

    const underInkOp = crisisUnderInk[0]!;
    const underCoralOp = crisisUnderCoral[0]!;
    const underInkColor = parseCanvasColor(underInkOp.style);
    const underCoralColor = parseCanvasColor(underCoralOp.style);

    // Direct style & breathAlpha floor assertions (RED before fix: 0.74 / 0.72 / 0.76 -> GREEN: 0.86 / 0.78 / 0.80)
    expect(underInkOp.globalAlpha, 'underlay trough globalAlpha >= 0.86').toBeGreaterThanOrEqual(0.86 - 1e-6);
    expect(underCoralOp.globalAlpha, 'underlay coral trough globalAlpha >= 0.86').toBeGreaterThanOrEqual(0.86 - 1e-6);
    expect(underInkColor.a, 'CRISIS_INK_BACKING_STYLE alpha >= 0.78').toBeGreaterThanOrEqual(0.78 - 1e-6);
    expect(underInkColor.a, 'CRISIS_INK_BACKING_STYLE alpha <= 0.80').toBeLessThanOrEqual(0.80 + 1e-6);
    expect(underCoralColor.a, 'CRISIS_RING_CORAL_DENSE_STYLE alpha >= 0.80').toBeGreaterThanOrEqual(0.80 - 1e-6);
    expect(underCoralColor.a, 'CRISIS_RING_CORAL_DENSE_STYLE alpha <= 0.80').toBeLessThanOrEqual(0.80 + 1e-6);

    // Overlay crisis shoulder chevrons: 2 inkDeep + 2 dangerCoral (open 3-point strokes)
    const crisisOverInk = overRec.pathPaints.filter(
      (p) =>
        p.kind === 'stroke' &&
        !p.closed &&
        p.pointCount === 3 &&
        matchesHexRgb(p.style, PALETTE.inkDeep),
    );
    const crisisOverCoral = overRec.pathPaints.filter(
      (p) =>
        p.kind === 'stroke' &&
        !p.closed &&
        p.pointCount === 3 &&
        matchesHexRgb(p.style, PALETTE.dangerCoral),
    );
    expect(crisisOverInk).toHaveLength(2);
    expect(crisisOverCoral).toHaveLength(2);

    const overInkOp = crisisOverInk[0]!;
    const overCoralOp = crisisOverCoral[0]!;
    expect(overInkOp.globalAlpha, 'overlay trough globalAlpha >= 0.86').toBeGreaterThanOrEqual(0.86 - 1e-6);
    expect(overCoralOp.globalAlpha, 'overlay coral trough globalAlpha >= 0.86').toBeGreaterThanOrEqual(0.86 - 1e-6);

    // Composited WCAG 2.1 + Machado P/D/T CVD contrast >= 3.0:1 over battle stage floor & plinth
    const underSurfaces: readonly [string, string][] = [
      ['bgIndigo (battle stage floor)', PALETTE.bgIndigo],
      ['bgPanel (battle plinth face)', PALETTE.bgPanel],
    ];
    for (const [surfaceName, bgHex] of underSurfaces) {
      const bgRgb = rgbFromHex(bgHex);
      const backedBg = compositeOver(underInkColor, bgRgb, underInkColor.a * underInkOp.globalAlpha);
      const coralOverBacked = compositeOver(
        underCoralColor,
        backedBg,
        underCoralColor.a * underCoralOp.globalAlpha,
      );
      for (const mode of ALL_VISION_MODES) {
        const crVsBg = wcagContrastRatio(coralOverBacked, bgRgb, mode);
        const crVsInk = wcagContrastRatio(coralOverBacked, backedBg, mode);
        expect(
          crVsBg,
          `Crisis underlay trough on ${surfaceName} [${mode}] vs floor CR=${crVsBg.toFixed(2)} >= 3.0:1`,
        ).toBeGreaterThanOrEqual(3.0);
        expect(
          crVsInk,
          `Crisis underlay trough on ${surfaceName} [${mode}] vs ink backing CR=${crVsInk.toFixed(2)} >= 3.0:1`,
        ).toBeGreaterThanOrEqual(3.0);
      }
    }

    // Overlay chevrons clear >= 3.0:1 across Normal + P/D/T even over bgElevated
    const overInkColor = parseCanvasColor(overInkOp.style);
    const overCoralColor = parseCanvasColor(overCoralOp.style);
    for (const [surfaceName, bgHex] of [
      ['bgIndigo', PALETTE.bgIndigo],
      ['bgPanel', PALETTE.bgPanel],
      ['bgElevated', PALETTE.bgElevated],
    ] as const) {
      const bgRgb = rgbFromHex(bgHex);
      const backedBg = compositeOver(overInkColor, bgRgb, overInkColor.a * overInkOp.globalAlpha);
      const chevronFg = compositeOver(
        overCoralColor,
        backedBg,
        overCoralColor.a * overCoralOp.globalAlpha,
      );
      for (const mode of ALL_VISION_MODES) {
        const cr = wcagContrastRatio(chevronFg, bgRgb, mode);
        expect(
          cr,
          `Crisis overlay trough on ${surfaceName} [${mode}] CR=${cr.toFixed(2)} >= 3.0:1`,
        ).toBeGreaterThanOrEqual(3.0);
      }
    }

    // calmDense overlay chevrons (reducedMotion & reducedStimulus with dense stack) stay <= 0.80 and clear >= 3.0:1 across Normal + P/D/T
    for (const calmMode of [
      { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
      { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
    ] as const) {
      const calmOverRec = createCanvasRecorder();
      drawUnitStatusAuras(calmOverRec.ctx, {
        ...denseCrisisInput,
        reducedMotion: calmMode.reducedMotion,
        reducedStimulus: calmMode.reducedStimulus,
        layer: 'overlay',
      });
      expect(calmOverRec.getSaveDepth()).toBe(0);

      const calmOverInk = calmOverRec.pathPaints.filter(
        (p) =>
          p.kind === 'stroke' &&
          !p.closed &&
          p.pointCount === 3 &&
          matchesHexRgb(p.style, PALETTE.inkDeep),
      );
      const calmOverCoral = calmOverRec.pathPaints.filter(
        (p) =>
          p.kind === 'stroke' &&
          !p.closed &&
          p.pointCount === 3 &&
          matchesHexRgb(p.style, PALETTE.dangerCoral),
      );
      expect(calmOverInk).toHaveLength(2);
      expect(calmOverCoral).toHaveLength(2);

      const calmInkOp = calmOverInk[0]!;
      const calmCoralOp = calmOverCoral[0]!;
      const calmInkColor = parseCanvasColor(calmInkOp.style);
      const calmCoralColor = parseCanvasColor(calmCoralOp.style);
      expect(calmInkColor.a * calmInkOp.globalAlpha).toBeLessThanOrEqual(0.80 + 1e-6);
      expect(calmCoralColor.a * calmCoralOp.globalAlpha).toBeLessThanOrEqual(0.80 + 1e-6);

      for (const [surfaceName, bgHex] of [
        ['bgIndigo', PALETTE.bgIndigo],
        ['bgPanel', PALETTE.bgPanel],
        ['bgElevated', PALETTE.bgElevated],
      ] as const) {
        const bgRgb = rgbFromHex(bgHex);
        const backedBg = compositeOver(
          calmInkColor,
          bgRgb,
          calmInkColor.a * calmInkOp.globalAlpha,
        );
        const chevronFg = compositeOver(
          calmCoralColor,
          backedBg,
          calmCoralColor.a * calmCoralOp.globalAlpha,
        );
        for (const mode of ALL_VISION_MODES) {
          const crVsBg = wcagContrastRatio(chevronFg, bgRgb, mode);
          const crVsInk = wcagContrastRatio(chevronFg, backedBg, mode);
          expect(
            crVsBg,
            `Crisis calmDense (${calmMode.label}) overlay chevron on ${surfaceName} [${mode}] vs bg CR=${crVsBg.toFixed(2)} >= 3.0:1`,
          ).toBeGreaterThanOrEqual(3.0);
          expect(
            crVsInk,
            `Crisis calmDense (${calmMode.label}) overlay chevron on ${surfaceName} [${mode}] vs ink CR=${crVsInk.toFixed(2)} >= 3.0:1`,
          ).toBeGreaterThanOrEqual(3.0);
        }
      }
    }
  });
});

// =============================================================================
// 5. calmDense Shield Underlay Contrast (statusAura.ts)
// =============================================================================

describe('Stage 5 R7 Part A — 3. calmDense Shield Underlay CVD contrast (statusAura.ts)', () => {
  it('lifts calmDense outer hex stroke alpha into [0.70, 0.80] for strength=0.2 & 1.0, stays <= 0.80 and dimmer than solo calm, and clears >= 3.0:1 across Normal + Machado P/D/T', () => {
    const strengthCases = [
      { label: 'low shield (strength=0.2)', shield: 1, maxHp: 100 },
      { label: 'full shield (strength=1.0)', shield: 60, maxHp: 100 },
    ] as const;

    const calmModes = [
      { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
      { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
    ] as const;

    for (const sc of strengthCases) {
      for (const cm of calmModes) {
        // Dense stack (activeCount = 3: shield + weakness + vulnerable)
        const calmDenseRec = createCanvasRecorder();
        drawUnitStatusAuras(
          calmDenseRec.ctx,
          makeAuraInput({
            hp: 90,
            maxHp: sc.maxHp,
            shield: sc.shield,
            weakness: 2,
            statuses: [{ id: 'vulnerable', shortLabel: '易伤', stacks: 1, duration: 2, tone: 'debuff' }],
            reducedMotion: cm.reducedMotion,
            reducedStimulus: cm.reducedStimulus,
            layer: 'underlay',
          }),
        );
        expect(calmDenseRec.getSaveDepth()).toBe(0);

        const hexFill = calmDenseRec.pathPaints.find(
          (p) =>
            p.kind === 'fill' &&
            p.closed &&
            p.pointCount === 6 &&
            matchesHexRgb(p.style, PALETTE.elWater),
        );
        const outerHexStroke = calmDenseRec.pathPaints.find(
          (p) =>
            p.kind === 'stroke' &&
            p.closed &&
            p.pointCount === 6 &&
            p.lineDash.length === 0 &&
            matchesHexRgb(p.style, PALETTE.elWater),
        );
        expect(hexFill, `${sc.label} ${cm.label}: elWater hex fill`).toBeDefined();
        expect(outerHexStroke, `${sc.label} ${cm.label}: elWater solid outer hex stroke`).toBeDefined();

        const fillColor = parseCanvasColor(hexFill!.style);
        const strokeColor = parseCanvasColor(outerHexStroke!.style);
        const fillAlpha = fillColor.a * hexFill!.globalAlpha;
        const strokeAlpha = strokeColor.a * outerHexStroke!.globalAlpha;

        // Exact alpha range contract: [0.70, 0.80] (RED before fix: 0.60 at strength=0.2 -> GREEN: 0.704..0.800)
        expect(
          strokeAlpha,
          `${sc.label} ${cm.label}: outer hex stroke alpha ${strokeAlpha.toFixed(3)} >= 0.70`,
        ).toBeGreaterThanOrEqual(0.70 - 1e-6);
        expect(
          strokeAlpha,
          `${sc.label} ${cm.label}: outer hex stroke alpha ${strokeAlpha.toFixed(3)} <= 0.80 ceiling`,
        ).toBeLessThanOrEqual(0.80 + 1e-6);

        // Must remain strictly dimmer than solo calm (non-dense) shield stroke
        const soloCalmRec = createCanvasRecorder();
        drawUnitStatusAuras(
          soloCalmRec.ctx,
          makeAuraInput({
            hp: 90,
            maxHp: sc.maxHp,
            shield: sc.shield,
            weakness: 0,
            statuses: [],
            reducedMotion: cm.reducedMotion,
            reducedStimulus: cm.reducedStimulus,
            layer: 'underlay',
          }),
        );
        const soloStroke = soloCalmRec.pathPaints.find(
          (p) =>
            p.kind === 'stroke' &&
            p.closed &&
            p.pointCount === 6 &&
            p.lineDash.length === 0 &&
            matchesHexRgb(p.style, PALETTE.elWater),
        );
        expect(soloStroke).toBeDefined();
        const soloAlpha = parseCanvasColor(soloStroke!.style).a * soloStroke!.globalAlpha;
        expect(
          strokeAlpha,
          `${sc.label} ${cm.label}: calmDense (${strokeAlpha.toFixed(3)}) < solo calm (${soloAlpha.toFixed(3)})`,
        ).toBeLessThan(soloAlpha);

        // Composited contrast >= 3.0:1 across Normal + Machado P/D/T over battle grounds (both vs backdrop and vs translucent hex interior)
        for (const [surfaceName, bgHex] of [
          ['bgIndigo', PALETTE.bgIndigo],
          ['bgPanel', PALETTE.bgPanel],
          ['bgElevated', PALETTE.bgElevated],
        ] as const) {
          const bgRgb = rgbFromHex(bgHex);
          const hexInteriorBg = compositeOver(fillColor, bgRgb, fillAlpha);
          const strokeOverBg = compositeOver(strokeColor, bgRgb, strokeAlpha);
          const strokeOverHex = compositeOver(strokeColor, hexInteriorBg, strokeAlpha);

          for (const mode of ALL_VISION_MODES) {
            const crVsBg = wcagContrastRatio(strokeOverBg, bgRgb, mode);
            const crVsHex = wcagContrastRatio(strokeOverHex, hexInteriorBg, mode);
            expect(
              crVsBg,
              `Shield calmDense ${sc.label} ${cm.label} on ${surfaceName} [${mode}] vs backdrop CR=${crVsBg.toFixed(2)} >= 3.0:1`,
            ).toBeGreaterThanOrEqual(3.0);
            expect(
              crVsHex,
              `Shield calmDense ${sc.label} ${cm.label} on ${surfaceName} [${mode}] vs hex fill CR=${crVsHex.toFixed(2)} >= 3.0:1`,
            ).toBeGreaterThanOrEqual(3.0);
          }
        }
      }
    }
  });
});

// =============================================================================
// 6. Room Marker Read-Only Baseline Lock (All 11 Active RoomMarkers x 1F-5F)
// =============================================================================

const ALL_ACTIVE_ROOM_MARKERS: readonly Exclude<RoomMarker, 'none'>[] = [
  'entrance',
  'encounter',
  'relic',
  'sanctuary',
  'exit',
  'boss',
  'vault',
  'trap',
  'altar',
  'elite',
  'secret',
];

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];

describe('Stage 5 R7 Part A — 4. All 11 room markers read-only contrast baseline lock (emblems.ts / tiles.ts)', () => {
  it('maintains composited contrast >= 3.0:1 for all 11 active RoomMarkers across 1F–5F visible/explored floor & wall backgrounds under Normal + Machado P/D/T CVD', () => {
    expect(ALL_ACTIVE_ROOM_MARKERS).toHaveLength(11);

    for (const marker of ALL_ACTIVE_ROOM_MARKERS) {
      // Extract real opaque foreground glyph colors from drawRoomMarker (bypassing offscreen cache)
      const rec = createCanvasRecorder();
      drawRoomMarker(rec.ctx, marker, 24, 24, 24, { bypassCache: true });
      expect(rec.getSaveDepth()).toBe(0);

      const opaqueGlyphColors = new Map<string, RgbaColor>();
      for (const p of rec.pathPaints) {
        const parsed = parseCanvasColor(p.style);
        // Ignore translucent ambient halos (< 0.5 alpha, e.g. relic inner dot aura @ 0.28)
        if (parsed.a * p.globalAlpha >= 0.99) {
          opaqueGlyphColors.set(p.style, parsed);
        }
      }
      expect(
        opaqueGlyphColors.size,
        `${marker}: must emit >= 1 opaque foreground glyph color`,
      ).toBeGreaterThan(0);

      for (const floor of ALL_FLOORS) {
        // Also smoke-verify drawDungeonTile renders every marker cleanly on visible/explored floor & wall
        for (const walkable of [true, false] as const) {
          for (const fog of ['visible', 'explored'] as const) {
            const tileRec = createCanvasRecorder();
            drawDungeonTile(
              tileRec.ctx,
              { floor, gridX: 2, gridY: 3, walkable, fog, marker, hasLantern: false },
              0,
              0,
              48,
              0.5,
            );
            expect(tileRec.getSaveDepth(), `${floor}F ${marker} ${fog} saveDepth`).toBe(0);
          }
        }

        const p = FLOOR_THEMES[floor].palette;
        const abyssRgb = rgbFromHex(p.abyssBg);
        const floorBaseRgb = rgbFromHex(p.floorBase);
        const floorWashRgb = rgbFromHex(p.floorWash);
        const wallCapRgb = rgbFromHex(p.wallCap);

        // Exact composited substrates matching drawDungeonTileInternal / drawFloorRoomSeal / drawWallRoomSeal:
        // - Visible floor medallion: abyssBg @ 0.34 over floorBase / floorWash; glyph @ 1.0
        // - Explored floor medallion: abyssBg @ 0.50 fog veil -> abyssBg @ (0.34 * 0.78) well; glyph @ 0.78
        // - Visible wall socket: abyssBg @ 0.56 over wallCap; glyph @ 1.0
        // - Explored wall socket: abyssBg @ 0.30 fog veil -> abyssBg @ (0.56 * 0.78) socket; glyph @ 0.78
        // - Plus raw floorWash & raw wallCap unbacked worst-case substrates
        const substrates: readonly {
          readonly name: string;
          readonly bg: RgbFloat;
          readonly glyphAlpha: number;
        }[] = [
          { name: 'visFloorBase', bg: compositeOver(abyssRgb, floorBaseRgb, 0.34), glyphAlpha: 1.0 },
          { name: 'visFloorWash', bg: compositeOver(abyssRgb, floorWashRgb, 0.34), glyphAlpha: 1.0 },
          {
            name: 'expFloorBase',
            bg: compositeOver(
              abyssRgb,
              compositeOver(abyssRgb, floorBaseRgb, EXPLORED_FLOOR_FOG_ALPHA),
              0.34 * 0.78,
            ),
            glyphAlpha: 0.78,
          },
          {
            name: 'expFloorWash',
            bg: compositeOver(
              abyssRgb,
              compositeOver(abyssRgb, floorWashRgb, EXPLORED_FLOOR_FOG_ALPHA),
              0.34 * 0.78,
            ),
            glyphAlpha: 0.78,
          },
          { name: 'visWallCap', bg: compositeOver(abyssRgb, wallCapRgb, 0.56), glyphAlpha: 1.0 },
          {
            name: 'expWallCap',
            bg: compositeOver(
              abyssRgb,
              compositeOver(abyssRgb, wallCapRgb, EXPLORED_WALL_FOG_ALPHA),
              0.56 * 0.78,
            ),
            glyphAlpha: 0.78,
          },
          { name: 'rawFloorWash', bg: floorWashRgb, glyphAlpha: 1.0 },
          { name: 'rawWallCap', bg: wallCapRgb, glyphAlpha: 1.0 },
        ];

        for (const [styleStr, fgRgb] of opaqueGlyphColors) {
          for (const sub of substrates) {
            const compFg = compositeOver(fgRgb, sub.bg, sub.glyphAlpha);
            for (const mode of ALL_VISION_MODES) {
              const cr = wcagContrastRatio(compFg, sub.bg, mode);
              expect(
                cr,
                `RoomMarker "${marker}" (${styleStr}) on ${floor}F ${sub.name} [${mode}] CR=${cr.toFixed(2)} >= 3.0:1`,
              ).toBeGreaterThanOrEqual(3.0);
            }
          }
        }
      }
    }
  });
});

// =============================================================================
// 7. Stage 5 R7 Part B — Explore Hover Pathfinding Dots & Reticles Contrast
// =============================================================================

class MinimalFakeDomElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public parentNode: MinimalFakeDomElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: MinimalFakeDomElement[] = [];
  private canvasRec: CanvasRecorder | null = null;
  private _textContent = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) if (t) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) if (t) this.classList.toggle(t, false);
    },
    contains: (token: string): boolean =>
      this.className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this.className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) tokens.push(token);
      if (!want && has) tokens.splice(tokens.indexOf(token), 1);
      this.className = tokens.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends MinimalFakeDomElement>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: MinimalFakeDomElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: MinimalFakeDomElement[]): void {
    for (const c of [...this.children]) this.removeChild(c);
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}
  public focus(): void {}
  public blur(): void {}
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  }

  public getContext(): CanvasRenderingContext2D {
    if (this.canvasRec === null) {
      this.canvasRec = createCanvasRecorder();
    }
    return this.canvasRec.ctx;
  }
}

const HOVER_DOM_GLOBALS = [
  'document',
  'window',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeHoverRestore: (() => void) | null = null;

afterEach(() => {
  if (activeHoverRestore !== null) {
    activeHoverRestore();
    activeHoverRestore = null;
  }
});

interface HeadlessHoverScene {
  runState: RunState | null;
  stageDungeonView: DungeonRenderView;
  stageDirty: boolean;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  exploreHoverKind: 'none' | 'safe' | 'interact' | 'hazard';
  exploreHoverPathLen: number;
  exploreHoverStepX: Int16Array;
  exploreHoverStepY: Int16Array;
  create(): void;
  dispose(): void;
  refreshViewModel(): void;
  redrawStage(): void;
  clearExploreHoverPreview(markDirty?: boolean, clearCursor?: boolean): void;
  handleStagePointerMove(pointer: {
    x: number;
    y: number;
    event?: { target?: unknown };
  } | null): void;
}

function mountHeadlessHoverScene(): {
  readonly scene: HeadlessHoverScene;
  readonly rec: CanvasRecorder;
} {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of HOVER_DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  phaserHoverState.exists = false;
  phaserHoverState.nextCtx = null;
  mockHoverCanvasStyle.cursor = '';

  const host = new MinimalFakeDomElement('div');
  const storage = new Map<string, string>();
  const storageApi = {
    get length() {
      return storage.size;
    },
    key: (i: number) => [...storage.keys()][i] ?? null,
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, String(v));
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
    clear: () => {
      storage.clear();
    },
  } as Storage;

  const doc = {
    activeElement: null as MinimalFakeDomElement | null,
    visibilityState: 'visible',
    body: host,
    createElement: (tag: string) => new MinimalFakeDomElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: '?new=1&seed=7301&trap=1' },
    localStorage: storageApi,
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const setGlobal = (k: string, v: unknown) => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setGlobal('Node', MinimalFakeDomElement);
  setGlobal('Element', MinimalFakeDomElement);
  setGlobal('HTMLElement', MinimalFakeDomElement);
  setGlobal('HTMLButtonElement', MinimalFakeDomElement);
  setGlobal('document', doc);
  setGlobal('window', win);
  setGlobal('localStorage', storageApi);

  const rec = createCanvasRecorder();
  phaserHoverState.nextCtx = rec.ctx;
  const scene = new ExploreScene({
    uiContainer: host as unknown as HTMLElement,
  }) as unknown as HeadlessHoverScene;
  scene.create();

  activeHoverRestore = () => {
    try {
      scene.dispose();
    } finally {
      phaserHoverState.exists = false;
      phaserHoverState.nextCtx = null;
      mockHoverCanvasStyle.cursor = '';
      disposeTileCaches();
      for (const key of HOVER_DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    }
  };

  return { scene, rec };
}

function buildHoverTestRunState(): RunState {
  const base = createRun(7301, {
    content: CONTENT_PACK,
    starterParty: [{ speciesId: CONTENT_PACK.species[0]!.id }],
    shrineChoiceMode: true,
    trapMode: true,
  });
  const width = 11;
  const height = 7;
  const tiles: TileKind[] = new Array(width * height).fill('wall');
  for (let y = 1; y <= height - 2; y += 1) {
    for (let x = 1; x <= width - 2; x += 1) {
      tiles[y * width + x] = 'floor';
    }
  }
  const stairsPos: Point = { x: width - 2, y: height - 2 };
  tiles[stairsPos.y * width + stairsPos.x] = 'stairs_down';
  const playerPos: Point = { x: 1, y: 3 };
  const room: Room = {
    id: 0,
    x: 1,
    y: 1,
    width: width - 2,
    height: height - 2,
    center: { x: 5, y: 3 },
    kind: 'spawn',
  };
  const trap: TrapNode = {
    id: 'trap_r7_hover',
    kind: 'spike_plate',
    pos: { x: 5, y: 4 },
    triggered: false,
    disarmed: false,
    visible: true,
  };
  const floor: DungeonFloor = {
    width,
    height,
    floorIndex: 1,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms: [room],
    playerPos,
    stairsPos,
    encounters: [],
    shrines: [{ id: 'shrine_r7_hover', pos: { x: 5, y: 2 }, claimed: false }],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: [trap],
    secretRooms: [],
    visionRadius: 12,
    explored: new Array<boolean>(width * height).fill(true),
    visible: new Array<boolean>(width * height).fill(true),
  };
  return {
    ...base,
    phase: 'explore',
    battle: null,
    dungeon: floor,
  };
}

function resolveHoverTileMetrics(view: DungeonRenderView, tileX: number, tileY: number) {
  const rawTileSize = Math.floor(
    Math.min((VIEWPORT.width * 0.72) / view.width, (VIEWPORT.height * 0.76) / view.height),
  );
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const originX = Math.round(VIEWPORT.width * 0.5 - (view.playerX + 0.5) * tileSize);
  const originY = Math.round(VIEWPORT.height * 0.5 - (view.playerY + 0.5) * tileSize);
  return {
    x: originX + (tileX + 0.5) * tileSize,
    y: originY + (tileY + 0.5) * tileSize,
    tileSize,
    originX,
    originY,
  };
}

describe('Stage 5 R7 Part B — 5. Explore Hover Pathfinding Dots & Reticles Contrast (ExploreScene.ts)', () => {
  it('captures real Pass A1.5b Canvas2D ops for safe/interact/hazard in full & calm modes, verifies upgraded alphas/radii/strokes + zero withAlpha churn, and clears WCAG 2.1 AA + Machado P/D/T CVD across 1F–5F dark explored & brightest lit floor tiles', () => {
    const { scene, rec } = mountHeadlessHoverScene();
    scene.runState = buildHoverTestRunState();
    scene.refreshViewModel();

    const kindCases = [
      { kind: 'safe' as const, tileX: 6, tileY: 3, expectedHex: PALETTE.amberPrimary },
      { kind: 'interact' as const, tileX: 5, tileY: 2, expectedHex: PALETTE.amberBright },
      { kind: 'hazard' as const, tileX: 5, tileY: 4, expectedHex: PALETTE.dangerCoral },
    ] as const;

    const motionCases = [
      { label: 'full', reducedMotion: false, reducedStimulus: false, calm: false },
      { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false, calm: true },
      { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true, calm: true },
    ] as const;

    const capturedFullAlphas = new Map<
      string,
      { readonly dotInk: number; readonly dotFg: number; readonly retInk: number; readonly retFg: number }
    >();

    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      for (const mc of motionCases) {
        scene.reducedMotion = mc.reducedMotion;
        scene.reducedStimulus = mc.reducedStimulus;
        scene.clearExploreHoverPreview();

        // Warm static viewport cache first, then capture cleared baseline ops & withAlpha count
        scene.redrawStage();
        rec.reset();
        withAlphaSpy.mockClear();
        scene.redrawStage();
        expect(rec.getSaveDepth()).toBe(0);
        const baseWithAlphaCalls = withAlphaSpy.mock.calls.length;
        const baseTwelvePointStrokes = rec.pathPaints.filter(
          (p) => p.kind === 'stroke' && !p.closed && p.pointCount === 12 && p.arcCount === 0,
        ).length;

        for (const kc of kindCases) {
          const target = resolveHoverTileMetrics(scene.stageDungeonView, kc.tileX, kc.tileY);
          scene.handleStagePointerMove({
            x: target.x,
            y: target.y,
            event: { target: mockHoverCanvasObj },
          });
          expect(scene.exploreHoverKind, `${mc.label} ${kc.kind}: hover kind`).toBe(kc.kind);
          expect(scene.exploreHoverPathLen, `${mc.label} ${kc.kind}: path length`).toBe(5);

          rec.reset();
          withAlphaSpy.mockClear();
          scene.redrawStage();
          expect(rec.getSaveDepth(), `${mc.label} ${kc.kind}: balanced save/restore`).toBe(0);
          expect(rec.getMinSaveDepth(), `${mc.label} ${kc.kind}: no negative saveDepth`).toBe(0);

          // Zero per-frame WITH_ALPHA_CACHE / withAlpha churn in Pass A1.5b
          expect(
            withAlphaSpy.mock.calls.length,
            `${mc.label} ${kc.kind}: Pass A1.5b must add 0 withAlpha() calls`,
          ).toBe(baseWithAlphaCalls);

          // Extract Pass A1.5b intermediate path dots centered at step 0 (tx, ty)
          const step0X = scene.exploreHoverStepX[0]!;
          const step0Y = scene.exploreHoverStepY[0]!;
          const step0Cx = target.originX + (step0X + 0.5) * target.tileSize;
          const step0Cy = target.originY + (step0Y + 0.5) * target.tileSize;
          const step0ArcFills = rec.pathPaints.filter(
            (p) =>
              p.kind === 'fill' &&
              p.arcCount === 1 &&
              Math.abs(p.lastArcCx - step0Cx) < 0.01 &&
              Math.abs(p.lastArcCy - step0Cy) < 0.01,
          );
          expect(
            step0ArcFills,
            `${mc.label} ${kc.kind}: expected ${mc.calm ? 2 : 3} dot arc fills at step 0`,
          ).toHaveLength(mc.calm ? 2 : 3);

          const haloOp = mc.calm ? null : step0ArcFills[0]!;
          const dotInkOp = mc.calm ? step0ArcFills[0]! : step0ArcFills[1]!;
          const dotFgOp = mc.calm ? step0ArcFills[1]! : step0ArcFills[2]!;

          expect(matchesHexRgb(dotInkOp.style, PALETTE.inkDeep)).toBe(true);
          expect(matchesHexRgb(dotFgOp.style, kc.expectedHex)).toBe(true);

          // Upgraded dot geometry & high-contrast alpha floor checks
          expect(
            dotFgOp.lastArcRadius / target.tileSize,
            `${mc.label} ${kc.kind}: dotR / tileSize >= 0.05`,
          ).toBeGreaterThanOrEqual(0.05 - 1e-6);
          expect(
            dotInkOp.lastArcRadius / target.tileSize,
            `${mc.label} ${kc.kind}: inkR / tileSize >= 0.074`,
          ).toBeGreaterThanOrEqual(0.074 - 1e-6);
          expect(dotInkOp.lastArcRadius).toBeGreaterThan(dotFgOp.lastArcRadius);

          const dotInkColor = parseCanvasColor(dotInkOp.style);
          const dotFgColor = parseCanvasColor(dotFgOp.style);
          const dotHaloColor = haloOp !== null ? parseCanvasColor(haloOp.style) : null;
          const dotInkAlpha = dotInkColor.a * dotInkOp.globalAlpha;
          const dotFgAlpha = dotFgColor.a * dotFgOp.globalAlpha;
          const dotHaloAlpha = dotHaloColor !== null && haloOp !== null ? dotHaloColor.a * haloOp.globalAlpha : 0;

          expect(dotInkAlpha, `${mc.label} ${kc.kind}: dot ink alpha >= 0.88`).toBeGreaterThanOrEqual(0.88 - 1e-6);
          expect(dotFgAlpha, `${mc.label} ${kc.kind}: dot fg alpha >= 0.82`).toBeGreaterThanOrEqual(0.82 - 1e-6);

          // Extract Pass A1.5b destination corner bracket strokes (12-point open path: ink backing + foreground)
          const reticleStrokes = rec.pathPaints
            .filter((p) => p.kind === 'stroke' && !p.closed && p.pointCount === 12 && p.arcCount === 0)
            .slice(baseTwelvePointStrokes);
          expect(reticleStrokes, `${mc.label} ${kc.kind}: expected 2 reticle bracket strokes`).toHaveLength(2);

          const retInkOp = reticleStrokes[0]!;
          const retFgOp = reticleStrokes[1]!;
          expect(matchesHexRgb(retInkOp.style, PALETTE.inkDeep)).toBe(true);
          expect(matchesHexRgb(retFgOp.style, kc.expectedHex)).toBe(true);
          expect(retInkOp.lineWidth, `${mc.label} ${kc.kind}: reticle ink lineWidth >= 3.0`).toBeGreaterThanOrEqual(3.0);
          expect(retFgOp.lineWidth, `${mc.label} ${kc.kind}: reticle fg lineWidth >= 1.5`).toBeGreaterThanOrEqual(1.5);
          expect(retInkOp.lineWidth).toBeGreaterThan(retFgOp.lineWidth);

          const retInkColor = parseCanvasColor(retInkOp.style);
          const retFgColor = parseCanvasColor(retFgOp.style);
          const retInkAlpha = retInkColor.a * retInkOp.globalAlpha;
          const retFgAlpha = retFgColor.a * retFgOp.globalAlpha;

          expect(retInkAlpha, `${mc.label} ${kc.kind}: reticle ink alpha >= 0.88`).toBeGreaterThanOrEqual(0.88 - 1e-6);
          expect(retFgAlpha, `${mc.label} ${kc.kind}: reticle fg alpha >= 0.82`).toBeGreaterThanOrEqual(0.82 - 1e-6);

          // Reticle interior wash (present in full mode, absent in calm mode)
          const fx = target.originX + kc.tileX * target.tileSize;
          const fy = target.originY + kc.tileY * target.tileSize;
          const inset = target.tileSize * 0.14;
          const washSize = target.tileSize - inset * 2;
          const reticleWashOps = rec.fillRects.filter(
            (r) =>
              Math.abs(r.x - (fx + inset)) < 0.01 &&
              Math.abs(r.y - (fy + inset)) < 0.01 &&
              Math.abs(r.w - washSize) < 0.01 &&
              Math.abs(r.h - washSize) < 0.01 &&
              matchesHexRgb(r.style, kc.expectedHex),
          );
          if (mc.calm) {
            expect(reticleWashOps, `${mc.label} ${kc.kind}: calm mode omits reticle wash`).toHaveLength(0);
          } else {
            expect(reticleWashOps, `${mc.label} ${kc.kind}: full mode paints reticle wash`).toHaveLength(1);
          }
          const retWashOp = reticleWashOps[0] ?? null;
          const retWashColor = retWashOp !== null ? parseCanvasColor(retWashOp.style) : null;
          const retWashAlpha = retWashColor !== null && retWashOp !== null ? retWashColor.a * retWashOp.globalAlpha : 0;

          if (!mc.calm) {
            capturedFullAlphas.set(kc.kind, {
              dotInk: dotInkAlpha,
              dotFg: dotFgAlpha,
              retInk: retInkAlpha,
              retFg: retFgAlpha,
            });
          } else {
            const full = capturedFullAlphas.get(kc.kind)!;
            expect(dotFgAlpha, `${mc.label} ${kc.kind}: calm dot alpha < full`).toBeLessThan(full.dotFg);
            expect(retFgAlpha, `${mc.label} ${kc.kind}: calm reticle alpha < full`).toBeLessThan(full.retFg);
            expect(dotInkAlpha, `${mc.label} ${kc.kind}: calm dot ink alpha < full`).toBeLessThan(full.dotInk);
            expect(retInkAlpha, `${mc.label} ${kc.kind}: calm reticle ink alpha < full`).toBeLessThan(full.retInk);
          }

          // Exact WCAG 2.1 + Machado P/D/T composited contrast across ALL 5 floors (1F–5F)
          const amberPrimaryRgb = rgbFromHex(PALETTE.amberPrimary);
          const amberBrightRgb = rgbFromHex(PALETTE.amberBright);
          for (const floor of ALL_FLOORS) {
            const fp = FLOOR_THEMES[floor].palette;
            const darkExplored = compositeOver(
              rgbFromHex(fp.abyssBg),
              rgbFromHex(fp.floorBase),
              EXPLORED_FLOOR_FOG_ALPHA,
            );
            const floorWash = rgbFromHex(fp.floorWash);
            const litFloorPrimary = compositeLighter(floorWash, amberPrimaryRgb, 0.209);
            const litFloorBright = compositeLighter(floorWash, amberBrightRgb, 0.209);

            const floorSubstrates = [
              { name: 'darkExplored', bg: darkExplored, isDark: true, checkTileDirect3: true },
              { name: 'floorWash', bg: floorWash, isDark: false, checkTileDirect3: true },
              { name: 'litFloorPrimary', bg: litFloorPrimary, isDark: false, checkTileDirect3: true },
              { name: 'litFloorBright', bg: litFloorBright, isDark: false, checkTileDirect3: false },
            ] as const;

            for (const sub of floorSubstrates) {
              const elements = [
                {
                  part: 'dot',
                  underColor: dotHaloColor,
                  underAlpha: dotHaloAlpha,
                  inkColor: dotInkColor,
                  inkAlpha: dotInkAlpha,
                  fgColor: dotFgColor,
                  fgAlpha: dotFgAlpha,
                },
                {
                  part: 'reticle',
                  underColor: retWashColor,
                  underAlpha: retWashAlpha,
                  inkColor: retInkColor,
                  inkAlpha: retInkAlpha,
                  fgColor: retFgColor,
                  fgAlpha: retFgAlpha,
                },
              ] as const;

              for (const el of elements) {
                const afterUnder =
                  el.underColor !== null && el.underAlpha > 0
                    ? compositeOver(el.underColor, sub.bg, el.underAlpha)
                    : sub.bg;
                const inkBacking = compositeOver(el.inkColor, afterUnder, el.inkAlpha);
                const fgComposited = compositeOver(el.fgColor, inkBacking, el.fgAlpha);

                // Adjacent ink-backed edge contrast (Normal >= 4.5:1 AA, full dark >= 7.0:1 AAA; all P/D/T >= 4.5:1)
                const normalVsInk = wcagContrastRatio(fgComposited, inkBacking, 'normal');
                const minNormalVsInk = !mc.calm && sub.isDark ? 7.0 : 4.5;
                expect(
                  normalVsInk,
                  `${mc.label} ${kc.kind} ${el.part} on ${floor}F ${sub.name} [normal] vsInk CR=${normalVsInk.toFixed(2)} >= ${minNormalVsInk}`,
                ).toBeGreaterThanOrEqual(minNormalVsInk);

                for (const mode of CVD_MODES) {
                  const cvdVsInk = wcagContrastRatio(fgComposited, inkBacking, mode);
                  expect(
                    cvdVsInk,
                    `${mc.label} ${kc.kind} ${el.part} on ${floor}F ${sub.name} [${mode}] vsInk CR=${cvdVsInk.toFixed(2)} >= 4.5:1`,
                  ).toBeGreaterThanOrEqual(4.5);
                }

                // Direct foreground vs surrounding floor tile contrast (ignoring ink moat)
                if (sub.checkTileDirect3) {
                  for (const mode of ALL_VISION_MODES) {
                    const crVsTile = wcagContrastRatio(fgComposited, sub.bg, mode);
                    const minVsTile = sub.name === 'litFloorPrimary' ? 3.0 : !mc.calm && sub.isDark && mode === 'normal' ? 7.0 : 4.5;
                    expect(
                      crVsTile,
                      `${mc.label} ${kc.kind} ${el.part} on ${floor}F ${sub.name} [${mode}] vsTile CR=${crVsTile.toFixed(2)} >= ${minVsTile}`,
                    ).toBeGreaterThanOrEqual(minVsTile);
                  }
                }
              }
            }
          }
        }
      }
    } finally {
      withAlphaSpy.mockRestore();
    }
  });
});
