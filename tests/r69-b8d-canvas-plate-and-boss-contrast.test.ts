/**
 * R69-B8D (Push #24 — Live 16781 Visual QA R122 Canvas Polish)
 *
 * Covers:
 * 1. Visual QA Top-5 #1 [P1 · Canvas Readability]:
 *    - `BATTLE_FIXED_ANCHORS.foePrimaryPlate` remains locked at `{ cx: 780, y: 104, width: 268, height: 90 }`
 *      (`x=646..914`, `y=104..194`) so zero VFX/HUD/relic-toast/hostility-split clearances or SHA-256 digests regress.
 *    - Intent strip height bumped `18 -> 20px` (both live intent & defeated `已退场` strip) with
 *      clean inset inside the plate frame and vertical separation from Row 3 (`虚弱` / `敌意`).
 *    - Long Chinese intent copy (e.g. `■ 叠盾 · 敛韵筑壁（自身 +3，+1弱，本回合无直伤）`,
 *      `先手` shield, dual heal+shield, debuff with rider, and long sweep) automatically steps to
 *      concise cached plate tiers when exceeding `maxWidth`, rendering at 1.0x (unsquished)
 *      without breaking `resolveIntentVisual().plateText` backward compatibility or WeakMap caching.
 * 2. Visual QA Top-5 #5 [P3 · Boss HUD Contrast]:
 *    - `drawBossHudBar` lifts `敌意` (`hsT`) from `PALETTE.textMuted` (`#8F9EB8`) to
 *      `PALETTE.textSecondary` (`#B9C4D8`) and lifts `虚弱` (`wkT`) from `PALETTE.weaknessViolet`
 *      (`#B79AE8`) to `#D8C2FA` (matching DOM `.nc-status-badge--weakness`), clearing >= 8.0:1
 *      WCAG AAA + Machado Protanopia / Deuteranopia / Tritanopia contrast on both `PANEL_BG` and
 *      `PALETTE.inkDeep`, while leaving Row-1 status pills and `PALETTE` tokens untouched.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
      public readonly add = { image: () => null };
      public readonly input = { on: () => {}, off: () => {}, keyboard: { on: () => {}, off: () => {} } };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { findForbiddenTerm } from '../src/data/index';
import { drawBossHudBar, type BossStageHudView } from '../src/render/bossStage';
import { BATTLE_FIXED_ANCHORS, BATTLE_STAGE_SLOTS, HUD_BANDS, SPRITE_SIZES } from '../src/render/coords';
import * as paletteModule from '../src/render/palette';
import { PALETTE, hexToRgb } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { EnemyIntentView, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Color & Machado 2009 CVD Contrast Helpers
// =============================================================================

type Rgb = readonly [number, number, number];
type Mat3 = readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];

const CVD_MATRICES: ReadonlyArray<readonly [string, Mat3]> = [
  [
    'Protanopia',
    [
      [0.152286, 1.052583, -0.204868],
      [0.114503, 0.786281, 0.099216],
      [-0.003882, -0.048116, 1.051998],
    ],
  ],
  [
    'Deuteranopia',
    [
      [0.367322, 0.860646, -0.227968],
      [0.280085, 0.672501, 0.047413],
      [-0.01182, 0.04294, 0.968881],
    ],
  ],
  [
    'Tritanopia',
    [
      [1.255528, -0.076749, -0.178779],
      [-0.078411, 0.930809, 0.147602],
      [0.004733, 0.691367, 0.3039],
    ],
  ],
];

function hexToTuple(hex: string): Rgb {
  const { r, g, b } = hexToRgb(hex);
  return [r, g, b];
}

function srgbToLinear(c255: number): number {
  const s = Math.max(0, Math.min(1, c255 / 255));
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  return Math.round((c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055) * 255);
}

function simulateCvd(rgb: Rgb, mat: Mat3): Rgb {
  const rl = srgbToLinear(rgb[0]);
  const gl = srgbToLinear(rgb[1]);
  const bl = srgbToLinear(rgb[2]);
  return [
    linearToSrgb(mat[0][0] * rl + mat[0][1] * gl + mat[0][2] * bl),
    linearToSrgb(mat[1][0] * rl + mat[1][1] * gl + mat[1][2] * bl),
    linearToSrgb(mat[2][0] * rl + mat[2][1] * gl + mat[2][2] * bl),
  ];
}

function luminance(rgb: Rgb): number {
  return 0.2126 * srgbToLinear(rgb[0]) + 0.7152 * srgbToLinear(rgb[1]) + 0.0722 * srgbToLinear(rgb[2]);
}

function rgbContrast(fg: Rgb, bg: Rgb): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function blendOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}

function assertContrastAllModes(fgHex: string, bg: Rgb, minRatio: number, label: string): void {
  const fg = hexToTuple(fgHex);
  expect(rgbContrast(fg, bg), `${label} Normal contrast`).toBeGreaterThanOrEqual(minRatio);
  for (const [mode, mat] of CVD_MATRICES) {
    expect(
      rgbContrast(simulateCvd(fg, mat), simulateCvd(bg, mat)),
      `${label} ${mode} contrast`,
    ).toBeGreaterThanOrEqual(minRatio);
  }
}

// =============================================================================
// Minimal Fake DOM & Recording Canvas2D Harness
// =============================================================================

class FakeEl {
  public readonly tagName: string;
  public className = '';
  public textContent = '';
  public hidden = false;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public readonly attributes = new Map<string, string>();
  public readonly classList = {
    add: (...cls: string[]) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const c of cls) s.add(c);
      this.className = Array.from(s).join(' ');
    },
    remove: (...cls: string[]) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const c of cls) s.delete(c);
      this.className = Array.from(s).join(' ');
    },
    toggle: (cls: string, force?: boolean) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      const next = force ?? !s.has(cls);
      if (next) s.add(cls);
      else s.delete(cls);
      this.className = Array.from(s).join(' ');
      return next;
    },
    contains: (cls: string) => this.className.split(/\s+/).includes(cls),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  appendChild(child: FakeEl): FakeEl {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: FakeEl): FakeEl {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  querySelector(): null {
    return null;
  }
  querySelectorAll(): FakeEl[] {
    return [];
  }
  getBoundingClientRect(): DOMRect {
    return { x: 0, y: 0, left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720, toJSON: () => ({}) };
  }
  focus(): void {}
  blur(): void {}
  getContext(): null {
    return null;
  }
}

interface InstalledEnv {
  readonly host: FakeEl;
  restore(): void;
}

function installFakeDom(): InstalledEnv {
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevStorage = g.localStorage;
  const body = new FakeEl('body');
  const host = new FakeEl('div');
  body.appendChild(host);
  const doc = {
    body,
    documentElement: new FakeEl('html'),
    activeElement: null,
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: () => null,
    querySelector: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    document: doc,
    location: { search: '', href: 'http://localhost/' },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    history: { replaceState: () => {} },
  };
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  };
  g.window = win;
  g.document = doc;
  g.localStorage = storage;
  return {
    host,
    restore: () => {
      if (prevWin === undefined) delete g.window;
      else g.window = prevWin;
      if (prevDoc === undefined) delete g.document;
      else g.document = prevDoc;
      if (prevStorage === undefined) delete g.localStorage;
      else g.localStorage = prevStorage;
    },
  };
}

interface TextDraw {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly maxWidth: number | undefined;
  readonly fillStyle: string;
  readonly font: string;
}

interface RectDraw {
  readonly op: 'fillRect' | 'strokeRect';
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly style: string;
}

interface RecordingCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: TextDraw[];
  readonly rects: RectDraw[];
  readonly colors: string[];
  measureCalls: number;
  fontWrites: number;
  saveDepth: number;
  minSaveDepth: number;
}

function measureMonoWidth(text: string, fontScale = 1): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    // CJK Unified Ideographs + full-width punctuation measure 12px at 12px mono; ASCII measures ~7.2px
    width += (code > 0x2e7f ? 12 : 7.2) * fontScale;
  }
  return width;
}

function createRecordingCanvas(fontScale = 1): RecordingCanvas {
  const texts: TextDraw[] = [];
  const rects: RectDraw[] = [];
  const colors: string[] = [];
  let font = '10px sans-serif';
  let fillStyle = '#0E1422';
  let strokeStyle = '#0E1422';
  const stack: Array<{ font: string; fillStyle: string; strokeStyle: string }> = [];

  const rec: RecordingCanvas = {
    ctx: null as unknown as CanvasRenderingContext2D,
    texts,
    rects,
    colors,
    measureCalls: 0,
    fontWrites: 0,
    saveDepth: 0,
    minSaveDepth: 0,
  };
  const noop = (): void => {};
  const grad = { addColorStop: noop };

  const raw = {
    get font() {
      return font;
    },
    set font(v: string) {
      font = v;
      rec.fontWrites += 1;
    },
    textAlign: 'left',
    textBaseline: 'middle',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    globalAlpha: 1,
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
      if (typeof v === 'string') colors.push(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
      if (typeof v === 'string') colors.push(v);
    },
    save: () => {
      rec.saveDepth += 1;
      stack.push({ font, fillStyle, strokeStyle });
    },
    restore: () => {
      rec.saveDepth -= 1;
      if (rec.saveDepth < rec.minSaveDepth) rec.minSaveDepth = rec.saveDepth;
      const top = stack.pop();
      if (top) {
        font = top.font;
        fillStyle = top.fillStyle;
        strokeStyle = top.strokeStyle;
      }
    },
    translate: noop,
    scale: noop,
    rotate: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    setLineDash: noop,
    strokeText: noop,
    drawImage: noop,
    clearRect: noop,
    setTransform: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    fillRect: (x: number, y: number, w: number, h: number) => {
      rects.push({ op: 'fillRect', x, y, w, h, style: fillStyle });
    },
    strokeRect: (x: number, y: number, w: number, h: number) => {
      rects.push({ op: 'strokeRect', x, y, w, h, style: strokeStyle });
    },
    measureText: (text: string) => {
      rec.measureCalls += 1;
      return { width: measureMonoWidth(text, fontScale) };
    },
    fillText: (text: string, x: number, y: number, maxWidth?: number) => {
      texts.push({ text, x, y, maxWidth, fillStyle, font });
    },
  };
  (rec as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return rec;
}

let activeEnv: InstalledEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// Part 1: Visual QA Top-5 #1 [P1 · Canvas Readability] — foePrimaryPlate
// =============================================================================

describe('R69-B8D #1 [P1 · Canvas Readability]: foePrimaryPlate geometry, 20px intent strip, and unsquished long Chinese intents', () => {
  it('preserves locked foePrimaryPlate (268x90) VFX/HUD anchor clearances while fitting a 20px intent strip inside plate frame', () => {
    const { turnOrderRail, foePrimaryPlate } = BATTLE_FIXED_ANCHORS;
    const plateLeft = foePrimaryPlate.cx - foePrimaryPlate.width * 0.5;
    const plateRight = foePrimaryPlate.cx + foePrimaryPlate.width * 0.5;
    const plateBottom = foePrimaryPlate.y + foePrimaryPlate.height;
    const foeFrontTop = BATTLE_STAGE_SLOTS.foeFront.y - SPRITE_SIZES.portrait * 0.5;

    // Preserves locked 268x90 anchor so VFX callout exclusion & golden SHA-256 parity suffer 0px drift
    expect(foePrimaryPlate.width).toBe(268);
    expect(foePrimaryPlate.height).toBe(90);
    expect(plateLeft).toBe(646);
    expect(plateRight).toBe(914);
    expect(foePrimaryPlate.y - (turnOrderRail.y + 19)).toBeGreaterThanOrEqual(14);
    expect(plateBottom).toBe(194);
    expect(foeFrontTop - plateBottom).toBeGreaterThanOrEqual(48);
    expect(turnOrderRail.y - 19).toBeGreaterThanOrEqual(HUD_BANDS.topBarHeight);
  });

  it('renders long & plain no-rider Chinese intents unsquished (naturalWidth <= maxWidth) inside a 20px strip with clean fallback and malformed-input safety', () => {
    activeEnv = installFakeDom();
    const vm = createPreviewViewModelSource('battle').getSnapshot();
    const baseFoe: UnitView = vm.battle!.foes[0]!;

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      resolveIntentVisual(
        intent: EnemyIntentView,
        isEnraged: boolean,
      ): {
        readonly fill: string;
        readonly border: string;
        readonly textColor: string;
        readonly plateText: string;
        readonly miniText: string;
      };
      drawEnemyStatusPlate(
        ctx: CanvasRenderingContext2D,
        foe: UnitView,
        intent: EnemyIntentView | null,
        enrageStacks: number,
        effectiveHostility: number,
        isSelectedTarget: boolean,
        baseFloorHostility?: number,
      ): void;
    };
    scene.create();

    try {
      const longCases: ReadonlyArray<{
        readonly name: string;
        readonly intent: EnemyIntentView;
        readonly requiredTokens: readonly string[];
      }> = [
        {
          name: 'R122 exact shield intent (full-width parens)',
          intent: {
            actorUid: 'foe_r122_full',
            targetRow: 'front',
            estimatedDamage: 0,
            kind: 'shield',
            skillName: '敛韵筑壁',
            label: '叠盾 · 敛韵筑壁（自身 +3，+1弱，本回合无直伤）',
            shortLabel: '■ 自身盾+3 · 敛韵筑壁 +1弱',
          },
          requiredTokens: ['■', '叠盾', '敛韵筑壁', '+3盾', '+1弱', '无直伤'],
        },
        {
          name: 'R122 exact shield intent (ASCII parens)',
          intent: {
            actorUid: 'foe_r122_ascii',
            targetRow: 'front',
            estimatedDamage: 0,
            kind: 'shield',
            skillName: '敏韵筑壁',
            label: '叠盾 · 敏韵筑壁 (自身 +3, +1弱, 本回合无直伤)',
            shortLabel: '■ 自身盾+3 · 敏韵筑壁 +1弱',
          },
          requiredTokens: ['■', '叠盾', '敏韵筑壁', '+3盾', '+1弱', '无直伤'],
        },
        {
          name: 'First-strike long shield intent',
          intent: {
            actorUid: 'foe_first_shield',
            targetRow: 'all',
            estimatedDamage: 0,
            kind: 'shield',
            skillName: '敛韵筑壁',
            label: '先手 · 叠盾 · 敛韵筑壁（自身 +6，+1弱，本回合无直伤）',
            shortLabel: '■ 自身盾+6 · 敛韵筑壁 +1弱 · 先手',
            actsFirst: true,
          },
          requiredTokens: ['■', '先手', '叠盾', '敛韵筑壁', '+6盾', '+1弱', '无伤'],
        },
        {
          name: 'Dual heal+shield intent with status rider',
          intent: {
            actorUid: 'foe_dual_support',
            targetRow: 'all',
            estimatedDamage: 0,
            kind: 'heal',
            skillName: '苔泉护壁',
            label: '回复叠盾 · 苔泉护壁（全体 回+8/盾+6，+1蚀，本回合无直伤）',
            shortLabel: '+ 全体回8/盾+6 · 苔泉护壁 +1蚀',
          },
          requiredTokens: ['+', '苔泉护壁', '+1蚀', '无伤'],
        },
        {
          name: 'Long debuff intent with rider shield',
          intent: {
            actorUid: 'foe_debuff_rider',
            targetRow: 'front',
            estimatedDamage: 0,
            kind: 'debuff',
            skillName: '颓砖蚀浆',
            label: '削弱 · 颓砖蚀浆（+2蚀/+1弱，自身盾+6，本回合无直伤）',
            shortLabel: '◆ 削弱 · 颓砖蚀浆 +2蚀/+1弱 盾+6',
          },
          requiredTokens: ['◆', '削弱', '颓砖蚀浆', '+2蚀/+1弱', '盾+6', '无伤'],
        },
        {
          name: 'Long first-strike piercing multi-hit sweep',
          intent: {
            actorUid: 'foe_long_sweep',
            targetRow: 'all',
            estimatedDamage: 22,
            kind: 'sweep',
            skillName: '赤潮扫阵',
            label: '先手 · 群攻穿盾 · 预计 22 伤(×2) (后排60%) · +1蚀',
            shortLabel: '▲ 穿盾群攻 22伤×2 +1蚀 · 先手',
            actsFirst: true,
          },
          requiredTokens: ['▲', '先手', '群攻穿盾', '22伤', '后60%', '+1蚀'],
        },
      ];

      const plate = BATTLE_FIXED_ANCHORS.foePrimaryPlate;
      const barW = plate.width - 24;

      for (const tc of longCases) {
        // 1. resolveIntentVisual().plateText preserves full backward-compatible string & WeakMap cache
        const vis1 = scene.resolveIntentVisual(tc.intent, false);
        const vis2 = scene.resolveIntentVisual(tc.intent, false);
        expect(vis2, `${tc.name}: WeakMap memoized ref`).toBe(vis1);
        expect(vis1.plateText).toContain(tc.intent.label);

        // 2. Drawn intent strip is 20px tall, cleanly inside plate frame, and unsquished (naturalW <= maxW)
        const rec = createRecordingCanvas(1.0);
        scene.drawEnemyStatusPlate(rec.ctx, baseFoe, tc.intent, 0, 12, true, 0);
        expect(rec.saveDepth).toBe(0);
        expect(rec.minSaveDepth).toBe(0);

        const stripFill = rec.rects.find(
          (r) => r.op === 'fillRect' && r.w === barW && r.y === plate.y + 68,
        );
        const stripStroke = rec.rects.find(
          (r) => r.op === 'strokeRect' && r.w === barW - 1 && r.y === plate.y + 68.5,
        );
        expect(stripFill, `${tc.name}: missing intent strip fillRect`).toBeDefined();
        expect(stripFill!.h, `${tc.name}: intent strip height must be >= 20px`).toBeGreaterThanOrEqual(20);
        expect(stripFill!.y + stripFill!.h).toBeLessThanOrEqual(plate.y + plate.height - 2);
        expect(stripStroke, `${tc.name}: missing intent strip strokeRect`).toBeDefined();
        expect(stripStroke!.h).toBe(stripFill!.h - 1);

        // Row 3 status text clears strip top cleanly (>= 2px gap for 12px glyphs)
        const weakText = rec.texts.find((t) => t.text.startsWith('虚弱 '));
        expect(weakText).toBeDefined();
        expect(weakText!.y + 6).toBeLessThanOrEqual(stripFill!.y - 2);

        // Intent text sits vertically centered in the 20px strip and fits at 1.0x (ZERO horizontal squishing)
        const intentDraw = rec.texts.find(
          (t) => t.y >= stripFill!.y && t.y <= stripFill!.y + stripFill!.h,
        );
        expect(intentDraw, `${tc.name}: missing intent fillText`).toBeDefined();
        expect(intentDraw!.maxWidth).toBe(barW - 8);
        expect(intentDraw!.y).toBeCloseTo(stripFill!.y + stripFill!.h * 0.5 + 0.5, 1);

        const naturalW = Math.ceil(measureMonoWidth(intentDraw!.text, 1.0));
        expect(
          naturalW,
          `${tc.name}: "${intentDraw!.text}" naturalW=${naturalW}px exceeds maxWidth=${intentDraw!.maxWidth}px (would squish!)`,
        ).toBeLessThanOrEqual(intentDraw!.maxWidth!);

        for (const token of tc.requiredTokens) {
          expect(intentDraw!.text, `${tc.name} missing token "${token}"`).toContain(token);
        }

        // Steady-state frame makes 0 additional measureText calls and <= 3 font writes
        const afterFrame1Measures = rec.measureCalls;
        rec.fontWrites = 0;
        scene.drawEnemyStatusPlate(rec.ctx, baseFoe, tc.intent, 0, 12, true, 0);
        expect(rec.measureCalls, `${tc.name}: steady-state measureText churn`).toBe(afterFrame1Measures);
        expect(rec.fontWrites).toBeLessThanOrEqual(3);
      }

      // 2b. RedTeam P1 regression: plain no-rider shield/heal/buff intents MUST NOT produce garbled "/ 无直伤"
      const plainCases: ReadonlyArray<{ readonly intent: EnemyIntentView; readonly expectedSub: string }> = [
        {
          intent: {
            actorUid: 'plain_shield_self',
            targetRow: 'front',
            estimatedDamage: 0,
            kind: 'shield',
            skillName: '敛韵筑壁',
            label: '叠盾 · 敛韵筑壁（自身 +12，本回合无直伤）',
          },
          expectedSub: '(+12盾, 无直伤)',
        },
        {
          intent: {
            actorUid: 'plain_shield_all',
            targetRow: 'all',
            estimatedDamage: 0,
            kind: 'shield',
            skillName: '石壁',
            label: '叠盾 · 石壁（全体 +8，本回合无直伤）',
          },
          expectedSub: '(全体+8盾, 无直伤)',
        },
        {
          intent: {
            actorUid: 'plain_heal_all',
            targetRow: 'all',
            estimatedDamage: 0,
            kind: 'heal',
            skillName: '抚魂曲',
            label: '回复 · 抚魂曲（全体 +16，本回合无直伤）',
          },
          expectedSub: '(全体+16, 无直伤)',
        },
        {
          intent: {
            actorUid: 'plain_buff_self',
            targetRow: 'front',
            estimatedDamage: 0,
            kind: 'debuff',
            skillName: '怒嚎',
            label: '蓄势 · 怒嚎（自身增益，本回合无直伤）',
          },
          expectedSub: '(增益, 无直伤)',
        },
      ];
      for (const pc of plainCases) {
        const recPlain = createRecordingCanvas(1.0);
        scene.drawEnemyStatusPlate(recPlain.ctx, baseFoe, pc.intent, 0, 10, true, 0);
        const stripPlain = recPlain.rects.find((r) => r.op === 'fillRect' && r.w === barW && r.y === plate.y + 68)!;
        const drawPlain = recPlain.texts.find((t) => t.y >= stripPlain.y && t.y <= stripPlain.y + stripPlain.h)!;
        expect(drawPlain.text, `${pc.intent.actorUid}: stray slash corruption`).not.toContain('/ ');
        expect(drawPlain.text, `${pc.intent.actorUid}: stray slash before 无`).not.toContain('/无');
        expect(drawPlain.text).toContain(pc.expectedSub);
        expect(Math.ceil(measureMonoWidth(drawPlain.text, 1.0))).toBeLessThanOrEqual(drawPlain.maxWidth!);
      }

      // 2c. RedTeam P2 regression: ultraW > maxWidth falls back cleanly to miniText, rejects whitespace shortLabel, and survives null/malformed fields + unbound prototype calls
      const oversizedIntent: EnemyIntentView = {
        actorUid: 'oversized_ultra_fallback',
        targetRow: 'all',
        estimatedDamage: 0,
        kind: 'shield',
        skillName: '镇渊九重铁壁阵',
        label: '先手 · 叠盾 · 镇渊九重铁壁阵（全体 +18，+2弱，+2蚀，本回合无直伤）',
        shortLabel: '■ 全盾+18 · 九重壁',
      };
      const recMini = createRecordingCanvas(1.12);
      scene.drawEnemyStatusPlate(recMini.ctx, baseFoe, oversizedIntent, 0, 10, true, 0);
      const stripMini = recMini.rects.find((r) => r.op === 'fillRect' && r.w === barW && r.y === plate.y + 68)!;
      const drawMini = recMini.texts.find((t) => t.y >= stripMini.y && t.y <= stripMini.y + stripMini.h)!;
      expect(drawMini.text).toBe('■ 全盾+18 · 九重壁');

      const blankShortIntent: EnemyIntentView = {
        ...oversizedIntent,
        actorUid: 'blank_short_label',
        shortLabel: '   ',
      };
      const recBlankShort = createRecordingCanvas(1.12);
      scene.drawEnemyStatusPlate(recBlankShort.ctx, baseFoe, blankShortIntent, 0, 10, true, 0);
      const stripBlank = recBlankShort.rects.find((r) => r.op === 'fillRect' && r.w === barW && r.y === plate.y + 68)!;
      const drawBlank = recBlankShort.texts.find((t) => t.y >= stripBlank.y && t.y <= stripBlank.y + stripBlank.h)!;
      expect(drawBlank.text.trim().length, 'Whitespace shortLabel must never produce blank strip').toBeGreaterThan(0);

      const malformedIntent = {
        actorUid: 'malformed_nulls',
        targetRow: 'front',
        estimatedDamage: 0,
        kind: 'shield',
        label: null,
        skillName: null,
        shortLabel: '   ',
      } as unknown as EnemyIntentView;
      const unboundVis = (ExploreScene.prototype as unknown as {
        resolveIntentVisual(intent: EnemyIntentView, isEnraged: boolean): { plateText: string; miniText: string };
      }).resolveIntentVisual(malformedIntent, false);
      expect(unboundVis.plateText).toBe('■ 叠盾');
      expect(unboundVis.miniText).toBe('■ 叠盾');

      // 3. Short/normal intent preserves exact full unmodified plateText
      const shortAttack: EnemyIntentView = {
        actorUid: 'foe_short_atk',
        targetRow: 'front',
        estimatedDamage: 12,
        kind: 'attack',
        label: '前锋 · 预计 12 伤',
        shortLabel: '▶ 前锋 12伤',
      };
      const shortRec = createRecordingCanvas(1.0);
      scene.drawEnemyStatusPlate(shortRec.ctx, baseFoe, shortAttack, 0, 8, false, 0);
      const shortIntentDraw = shortRec.texts.find((t) => t.text === '▶ 前锋 · 预计 12 伤');
      expect(shortIntentDraw).toBeDefined();
      expect(Math.ceil(measureMonoWidth(shortIntentDraw!.text, 1.0))).toBeLessThanOrEqual(shortIntentDraw!.maxWidth!);

      // 4. Defeated primary foe (hp: 0) renders 已退场 inside matching 20px strip inside plate frame
      const deadFoe: UnitView = { ...baseFoe, hp: 0 };
      const deadRec = createRecordingCanvas(1.0);
      scene.drawEnemyStatusPlate(deadRec.ctx, deadFoe, null, 0, 8, false, 0);
      const deadStrip = deadRec.rects.find(
        (r) => r.op === 'fillRect' && r.w === barW && r.y === plate.y + 68,
      );
      expect(deadStrip?.h).toBeGreaterThanOrEqual(20);
      expect(deadStrip!.y + deadStrip!.h).toBeLessThanOrEqual(plate.y + plate.height - 2);
      const deadLabel = deadRec.texts.find((t) => t.text === '已退场');
      expect(deadLabel).toBeDefined();
      expect(deadLabel!.y).toBeCloseTo(deadStrip!.y + deadStrip!.h * 0.5 + 0.5, 1);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Part 2: Visual QA Top-5 #5 [P3 · Boss HUD Contrast] — bossStage.ts
// =============================================================================

describe('R69-B8D #5 [P3 · Boss HUD Contrast]: bossStage.ts weakness (#D8C2FA) and hostility (textSecondary) contrast', () => {
  function makeBossHudView(overrides: Partial<BossStageHudView> = {}): BossStageHudView {
    return {
      archetypeId: 'f3_abyss',
      bossName: '渊蚀兽',
      bossTitle: '渊蚀守坛',
      clan: 'corrode',
      element: 'water',
      hp: 96,
      maxHp: 140,
      shield: 25,
      phase: 1,
      maxPhases: 2,
      phaseTitle: '渊潮凝盾',
      phaseThresholdsBp: [5000],
      weakness: 2,
      enrageStacks: 0,
      effectiveHostility: 45,
      statuses: [
        { id: 'charge_lock', label: '封能', stacks: 1 },
        { id: 'weakness', label: '虚弱', stacks: 2 },
      ],
      isSelectedTarget: true,
      charge: null,
      intentSummary: '▶ 前锋 18伤',
      ...overrides,
    };
  }

  it('draws Boss HUD 虚弱 2/5 in #D8C2FA and 敌意 45 in PALETTE.textSecondary (#B9C4D8) clearing >= 8.0:1 WCAG AAA + CVD', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      const view = makeBossHudView();
      for (const vw of [1280, 1024] as const) {
        const rec = createRecordingCanvas(1.0);
        drawBossHudBar(rec.ctx, view, 0.5, false, vw);
        expect(rec.saveDepth).toBe(0);
        expect(rec.minSaveDepth).toBe(0);

        const wkDraw = rec.texts.find((t) => t.text === '虚弱 2/5');
        const hsDraw = rec.texts.find((t) => t.text === '敌意 45');
        const shDraw = rec.texts.find((t) => t.text === '盾 +25');
        const hpDraw = rec.texts.find((t) => t.text === '气血 96/140');

        expect(wkDraw, `vw=${vw}: missing 虚弱 2/5`).toBeDefined();
        expect(hsDraw, `vw=${vw}: missing 敌意 45`).toBeDefined();
        expect(shDraw, `vw=${vw}: missing 盾 +25`).toBeDefined();
        expect(hpDraw, `vw=${vw}: missing 气血 96/140`).toBeDefined();

        expect(wkDraw!.fillStyle.toUpperCase()).toBe('#D8C2FA');
        expect(hsDraw!.fillStyle.toUpperCase()).toBe(PALETTE.textSecondary.toUpperCase());
        expect(shDraw!.fillStyle.toUpperCase()).toBe(PALETTE.jadeBright.toUpperCase());
        expect(hpDraw!.fillStyle.toUpperCase()).toBe(PALETTE.textPrimary.toUpperCase());

        // Row-1 status pills retain locked PALETTE.weaknessViolet token (zero regression on m1-boss-stage-hud / r69-b7a)
        expect(rec.texts.find((t) => t.text === '封能×1')?.fillStyle).toBe(PALETTE.weaknessViolet);
        expect(rec.texts.find((t) => t.text === '虚弱×2')?.fillStyle).toBe(PALETTE.weaknessViolet);

        // Zero pure #000000/#FFFFFF colors
        for (const c of rec.colors) {
          const norm = c.trim().toLowerCase();
          expect(['#000000', '#ffffff', 'rgb(0, 0, 0)', 'rgb(255, 255, 255)']).not.toContain(norm);
        }

        // Steady-state frame: 0 additional measureText calls
        const afterFrame1 = rec.measureCalls;
        drawBossHudBar(rec.ctx, view, 0.516, false, vw);
        expect(rec.measureCalls).toBe(afterFrame1);
      }
      expect(withAlphaSpy).toHaveBeenCalledTimes(0);
    } finally {
      withAlphaSpy.mockRestore();
    }

    // WCAG AAA + Machado Protanopia / Deuteranopia / Tritanopia contrast >= 8.0:1
    const panelBgComposited = blendOver(hexToTuple(PALETTE.bgPanel), 0.94, hexToTuple(PALETTE.bgAbyss));
    const inkDeepBg = hexToTuple(PALETTE.inkDeep);
    assertContrastAllModes('#D8C2FA', panelBgComposited, 8.0, 'Boss HUD 虚弱 (#D8C2FA) on PANEL_BG');
    assertContrastAllModes('#D8C2FA', inkDeepBg, 8.0, 'Boss HUD 虚弱 (#D8C2FA) on inkDeep');
    assertContrastAllModes(PALETTE.textSecondary, panelBgComposited, 8.0, 'Boss HUD 敌意 (textSecondary) on PANEL_BG');
    assertContrastAllModes(PALETTE.textSecondary, inkDeepBg, 8.0, 'Boss HUD 敌意 (textSecondary) on inkDeep');

    // Locked PALETTE tokens untouched
    expect(PALETTE.weaknessViolet).toBe('#B79AE8');
    expect(PALETTE.textSecondary).toBe('#B9C4D8');
    expect(PALETTE.textMuted).toBe('#8F9EB8');
  });

  it('upholds source hygiene across touched canvas files (zero forbidden terms, zero pure black/white, zero suppressions)', () => {
    const pureHexRe = /#(?:f{3}|f{6}|0{3}|0{6})\b/i;
    const forbiddenSyntaxRe = /@ts-ignore|@ts-expect-error|eslint-disable|\bas\s+any\b|Math\.random\s*\(/;
    for (const rel of ['src/render/intentPlate.ts', 'src/render/bossStage.ts', 'src/scenes/ExploreScene.ts'] as const) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(findForbiddenTerm(src), `${rel} forbidden term`).toBeNull();
      expect(src, `${rel} forbidden suppression or Math.random`).not.toMatch(forbiddenSyntaxRe);
      const noComments = src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      expect(noComments, `${rel} pure black/white`).not.toMatch(pureHexRe);
    }
  });
});
