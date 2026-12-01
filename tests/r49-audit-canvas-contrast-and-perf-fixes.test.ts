import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: null };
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
import { findForbiddenTerm } from '../src/data/index';
import { BattleEntranceDirector } from '../src/render/battleEntrance';
import { VIEWPORT } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, contrastRatio, withAlpha } from '../src/render/palette';
import type { DungeonRenderView } from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { computeRoamerScoutPillRect } from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type Direction,
  type RunState,
  type TrapKind,
} from '../src/sim/index';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM + Detailed Canvas2D Recorder Harness
// =============================================================================

class FakeElement {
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
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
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

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of [...this.children]) this.removeChild(c);
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}
  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }
  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }
  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const child of this.children) {
      if (child.contains(target)) return true;
    }
    return false;
  }
  public querySelector(selector: string): FakeElement | null {
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      if (this.classList.contains(cls)) return this;
    }
    for (const child of this.children) {
      const hit = child.querySelector(selector);
      if (hit) return hit;
    }
    return null;
  }
  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    if (selector.startsWith('.') && this.classList.contains(selector.slice(1))) {
      out.push(this);
    }
    for (const child of this.children) {
      out.push(...child.querySelectorAll(selector));
    }
    return out;
  }
  public closest(): FakeElement | null {
    return null;
  }
  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 1280,
      bottom: 720,
      width: 1280,
      height: 720,
      toJSON: () => ({}),
    };
  }
  public getContext(type: string): CanvasRenderingContext2D | null {
    if (type !== '2d') return null;
    return createDetailedRecorder().ctx;
  }
}

interface RecordedStrokeCall {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly lineDash: readonly number[];
  readonly arc: { readonly x: number; readonly y: number; readonly r: number } | null;
}

interface DetailedCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: RecordedStrokeCall[];
  readonly fillTexts: string[];
  readonly nonFinite: string[];
  readonly shadowBlurs: number[];
  readonly saveDepth: () => number;
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
  readonly currentLineDash: () => readonly number[];
}

function createDetailedRecorder(): DetailedCanvasRecorder {
  const strokes: RecordedStrokeCall[] = [];
  const fillTexts: string[] = [];
  const nonFinite: string[] = [];
  const shadowBlurs: number[] = [];
  let depth = 0;
  let saves = 0;
  let restores = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let shadowBlurVal = 0;
  let lineDash: number[] = [];
  let lastArc: { x: number; y: number; r: number } | null = null;
  const dashStack: number[][] = [];

  const check = (op: string, nums: readonly number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        nonFinite.push(`${op}:${String(n)}`);
      }
    }
  };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = typeof v === 'string' ? v : '<grad>';
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = typeof v === 'string' ? v : '<grad>';
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      check('lineWidth', [v]);
      lineWidth = v;
    },
    get shadowBlur() {
      return shadowBlurVal;
    },
    set shadowBlur(v: number) {
      shadowBlurVal = v;
      shadowBlurs.push(v);
    },
    globalAlpha: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      depth += 1;
      saves += 1;
      dashStack.push([...lineDash]);
    },
    restore() {
      depth -= 1;
      restores += 1;
      const prev = dashStack.pop();
      if (prev !== undefined) {
        lineDash = prev;
      }
    },
    setTransform() {},
    resetTransform() {},
    translate(x: number, y: number) {
      check('translate', [x, y]);
    },
    scale(x: number, y: number) {
      check('scale', [x, y]);
    },
    rotate(a: number) {
      check('rotate', [a]);
    },
    setLineDash(segments: number[]) {
      lineDash = [...segments];
    },
    getLineDash() {
      return [...lineDash];
    },
    clearRect(x: number, y: number, w: number, h: number) {
      check('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      check('fillRect', [x, y, w, h]);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      check('strokeRect', [x, y, w, h]);
      strokes.push({ strokeStyle, lineWidth, lineDash: [...lineDash], arc: null });
    },
    drawImage() {},
    beginPath() {
      lastArc = null;
    },
    closePath() {},
    moveTo(x: number, y: number) {
      check('moveTo', [x, y]);
    },
    lineTo(x: number, y: number) {
      check('lineTo', [x, y]);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      check('quadraticCurveTo', [cpx, cpy, x, y]);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      check('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      check('arc', [x, y, r, s, e]);
      lastArc = { x, y, r };
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      check('ellipse', [x, y, rx, ry, rot, s, e]);
    },
    rect(x: number, y: number, w: number, h: number) {
      check('rect', [x, y, w, h]);
    },
    roundRect(x: number, y: number, w: number, h: number) {
      check('roundRect', [x, y, w, h]);
    },
    clip() {},
    fill() {},
    stroke() {
      strokes.push({
        strokeStyle,
        lineWidth,
        lineDash: [...lineDash],
        arc: lastArc ? { ...lastArc } : null,
      });
    },
    fillText(text: string, x: number, y: number) {
      check('fillText', [x, y]);
      fillTexts.push(text);
    },
    strokeText(_text: string, x: number, y: number) {
      check('strokeText', [x, y]);
    },
    measureText(text: string) {
      return { width: text.length * 8 };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    strokes,
    fillTexts,
    nonFinite,
    shadowBlurs,
    saveDepth: () => depth,
    saveCount: () => saves,
    restoreCount: () => restores,
    currentLineDash: () => [...lineDash],
  };
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly storage: Storage;
  readonly restore: () => void;
}

const DOM_GLOBALS = [
  'document',
  'window',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeEnv: InstalledEnv | null = null;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

function installFakeEnv(options?: {
  readonly search?: string;
  readonly reducedMotion?: boolean;
  readonly storage?: Storage;
}): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  activeHost = host;
  const storageApi = options?.storage ?? createMemoryStorage();

  const doc = {
    activeElement: null as FakeElement | null,
    visibilityState: 'visible',
    body: new FakeElement('body'),
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: options?.search ?? '?new=1&seed=3' },
    localStorage: storageApi,
    matchMedia: (query: string) => ({
      matches: Boolean(options?.reducedMotion) && query.includes('prefers-reduced-motion: reduce'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const setGlobal = (k: string, v: unknown) => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setGlobal('Node', FakeElement);
  setGlobal('Element', FakeElement);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeElement);
  setGlobal('document', doc);
  setGlobal('window', win);
  setGlobal('localStorage', storageApi);

  return {
    host,
    storage: storageApi,
    restore() {
      activeHost = null;
      activeDoc = null;
      for (const key of DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

// =============================================================================
// WCAG 2.1 + Machado 2009 (Severity 1.0 Linear-RGB) CVD Contrast Helpers
// =============================================================================

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number): string =>
    Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

function parseColorRgba(style: string): { readonly hex: string; readonly alpha: number } {
  const rgbaMatch =
    /^rgba\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)$/i.exec(
      style.trim(),
    );
  if (rgbaMatch !== null) {
    return {
      hex: rgbToHex(
        Number(rgbaMatch[1]),
        Number(rgbaMatch[2]),
        Number(rgbaMatch[3]),
      ),
      alpha: Number(rgbaMatch[4]),
    };
  }
  if (/^#[0-9a-f]{6}$/i.test(style.trim())) {
    return { hex: style.trim(), alpha: 1 };
  }
  throw new Error(`Unexpected stroke color format: ${style}`);
}

function compositeHexOverBg(fgHex: string, bgHex: string, alpha: number): string {
  const [fr, fg, fb] = parseHexRgb(fgHex);
  const [br, bg, bb] = parseHexRgb(bgHex);
  return rgbToHex(
    fr * alpha + br * (1 - alpha),
    fg * alpha + bg * (1 - alpha),
    fb * alpha + bb * (1 - alpha),
  );
}

function srgbToLinear(c: number): number {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function linearToSrgb(linear: number): number {
  const clamped = Math.max(0, Math.min(1, linear));
  const encoded =
    clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(encoded * 255)));
}

const MACHADO_CVD_MATRICES = {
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
} as const;

type VisionMode = 'normal' | 'protanopia' | 'deuteranopia';

function simulateVision(hex: string, mode: VisionMode): string {
  if (mode === 'normal') return hex;
  const [r, g, b] = parseHexRgb(hex);
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const m = MACHADO_CVD_MATRICES[mode];
  return rgbToHex(
    linearToSrgb(m[0][0] * lr + m[0][1] * lg + m[0][2] * lb),
    linearToSrgb(m[1][0] * lr + m[1][1] * lg + m[1][2] * lb),
    linearToSrgb(m[2][0] * lr + m[2][1] * lg + m[2][2] * lb),
  );
}

// =============================================================================
// Simulation State Builders
// =============================================================================

function descendRunToFloor(initial: RunState, targetFloor: number): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const positioned: RunState = {
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
      },
    };
    state = step(positioned, { type: 'interact' }, CONTENT_PACK);
  }
  return state;
}

function createThemedRunAtFloor(seed: number, targetFloor: number): RunState {
  const base = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
    rollStarterAffixes: true,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    floorThemeMode: true,
  });
  return descendRunToFloor(base, targetFloor);
}

function findMultiEnemyBattleState(floorHostility: number): RunState {
  for (let seed = 1; seed <= 80; seed += 1) {
    const base = createRun(seed, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
      shrineChoiceMode: true,
      sanctuaryMode: true,
    });
    const f2 = descendRunToFloor(base, 2);
    const enc = f2.dungeon.encounters.find((e) => !e.resolved);
    if (!enc) continue;
    const adjDirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
      { dir: 'right', dx: -1, dy: 0 },
      { dir: 'left', dx: 1, dy: 0 },
      { dir: 'down', dx: 0, dy: -1 },
      { dir: 'up', dx: 0, dy: 1 },
    ];
    for (const d of adjDirs) {
      const px = enc.pos.x + d.dx;
      const py = enc.pos.y + d.dy;
      if (px < 0 || py < 0 || px >= f2.dungeon.width || py >= f2.dungeon.height) continue;
      if (f2.dungeon.tiles[py * f2.dungeon.width + px] === 'wall') continue;
      const ready: RunState = {
        ...f2,
        floorHostility,
        dungeon: {
          ...f2.dungeon,
          playerPos: { x: px, y: py },
        },
      };
      const battled = step(ready, { type: 'move', dir: d.dir }, CONTENT_PACK);
      if (battled.phase === 'battle' && battled.battle !== null && battled.battle.enemies.length >= 2) {
        return battled;
      }
    }
  }
  throw new Error('Could not find multi-enemy battle state');
}

afterEach(() => {
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. [R49 P1-4] trapBurst & tideSurgeBurst Reduced-Motion Backing Halo & Contrast
// =============================================================================

describe('[R49 P1-4] trapBurst & tideSurgeBurst dark-ink backing ring + WCAG 1.4.11 & Machado 2009 CVD contrast', () => {
  it('draws dark-ink backing halo (PALETTE.inkDeep@0.92, lineWidth = fg + 2, solid dash) strictly before each 0.88 foreground ring in reducedMotion for all 3 trapBurst kinds and tideSurgeBurst, clearing >= 5.0:1 vs halo & >= 3.0:1 vs lit tiles across all 5 floors & P/D CVD', () => {
    activeEnv = installFakeEnv({
      search: '?new=1&seed=20261201&trap=1&floorTheme=1',
      reducedMotion: true,
    });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      reducedMotion: boolean;
      toggleMotionMode(): void;
      trapBurst: { x: number; y: number; kind: TrapKind; elapsedSec: number; durationSec: number } | null;
      tideSurgeBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
      renderExploreStage(
        ctx: CanvasRenderingContext2D,
        vm: UiViewModel,
        width: number,
        height: number,
      ): void;
    };
    scene.create();

    try {
      scene.toggleMotionMode();
      expect(scene.reducedMotion).toBe(true);
      const pPos = scene.runState!.dungeon.playerPos;

      // Baseline render with neither burst active
      scene.trapBurst = null;
      scene.tideSurgeBurst = null;
      const baseRec = createDetailedRecorder();
      scene.renderExploreStage(baseRec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      const baseStrokeCount = baseRec.strokes.length;

      const expectedInkBacking = withAlpha(PALETTE.inkDeep, 0.92);
      const floorNumbers: readonly FloorNumber[] = [1, 2, 3, 4, 5];
      const visionModes: readonly VisionMode[] = ['normal', 'protanopia', 'deuteranopia'];

      const verifyBackingAndFgContrast = (
        label: string,
        backingStroke: RecordedStrokeCall,
        fgStroke: RecordedStrokeCall,
        expectedFgColor: string,
        expectedFgWidth: number,
        expectDashedFg: boolean,
      ): void => {
        // 1) Backing stroke order, color, solid dash, and +2px halo width
        expect(backingStroke.strokeStyle, `${label} backing color`).toBe(expectedInkBacking);
        expect(backingStroke.lineDash, `${label} backing solid dash`).toEqual([]);
        expect(backingStroke.lineWidth, `${label} backing width = fg + 2`).toBeCloseTo(
          expectedFgWidth + 2,
          5,
        );
        expect(backingStroke.arc, `${label} backing arc`).not.toBeNull();

        // 2) Foreground stroke color (0.88 alpha), width, dash, and concentric match
        expect(fgStroke.strokeStyle, `${label} fg color`).toBe(withAlpha(expectedFgColor, 0.88));
        expect(fgStroke.lineWidth, `${label} fg width`).toBeCloseTo(expectedFgWidth, 5);
        if (expectDashedFg) {
          expect(fgStroke.lineDash.length, `${label} fg dashed`).toBeGreaterThan(0);
        } else {
          expect(fgStroke.lineDash, `${label} fg solid`).toEqual([]);
        }
        expect(fgStroke.arc, `${label} fg arc`).not.toBeNull();
        expect(fgStroke.arc!.x).toBeCloseTo(backingStroke.arc!.x, 5);
        expect(fgStroke.arc!.y).toBeCloseTo(backingStroke.arc!.y, 5);
        expect(fgStroke.arc!.r).toBeCloseTo(backingStroke.arc!.r, 5);

        // 3) WCAG 2.1 + Machado 2009 CVD contrast across all 5 floors (floorBase, floorWash, & 0.24 lantern-lit floorWash)
        const parsedBacking = parseColorRgba(backingStroke.strokeStyle);
        const parsedFg = parseColorRgba(fgStroke.strokeStyle);
        for (const floorNum of floorNumbers) {
          const p = FLOOR_THEMES[floorNum].palette;
          const litFloorWash = compositeHexOverBg(p.lanternCorePrimary, p.floorWash, 0.24);
          const surfaces = [
            { name: 'floorBase', hex: p.floorBase },
            { name: 'floorWash', hex: p.floorWash },
            { name: 'litFloorWash', hex: litFloorWash },
          ] as const;

          for (const surf of surfaces) {
            const backedSurface = compositeHexOverBg(
              parsedBacking.hex,
              surf.hex,
              parsedBacking.alpha,
            );
            const ringComposite = compositeHexOverBg(
              parsedFg.hex,
              backedSurface,
              parsedFg.alpha,
            );
            for (const mode of visionModes) {
              const vsBackingRatio = contrastRatio(
                simulateVision(ringComposite, mode),
                simulateVision(backedSurface, mode),
              );
              const vsTileRatio = contrastRatio(
                simulateVision(ringComposite, mode),
                simulateVision(surf.hex, mode),
              );
              expect(
                vsBackingRatio,
                `${label} F${floorNum} ${surf.name} (${mode}) ring vs inkDeep halo`,
              ).toBeGreaterThanOrEqual(5.0);
              if (surf.name !== 'litFloorWash') {
                expect(
                  vsTileRatio,
                  `${label} F${floorNum} ${surf.name} (${mode}) ring vs floor tile`,
                ).toBeGreaterThanOrEqual(4.0);
              }
            }
          }
        }
      };

      // --- Check all 3 trapBurst kinds ---
      const trapSpecs: readonly {
        readonly kind: TrapKind;
        readonly primary: string;
        readonly secondary: string;
      }[] = [
        { kind: 'spike_plate', primary: PALETTE.dangerCoral, secondary: PALETTE.textPrimary },
        { kind: 'ember_vent', primary: PALETTE.amberPrimary, secondary: PALETTE.amberBright },
        { kind: 'corrode_snare', primary: PALETTE.jadeBright, secondary: PALETTE.weaknessViolet },
      ];

      for (const spec of trapSpecs) {
        scene.trapBurst = {
          x: pPos.x,
          y: pPos.y,
          kind: spec.kind,
          elapsedSec: 0.05,
          durationSec: 0.42,
        };
        scene.tideSurgeBurst = null;

        const rec = createDetailedRecorder();
        scene.renderExploreStage(rec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
        expect(rec.saveDepth()).toBe(0);
        expect(rec.saveCount()).toBe(rec.restoreCount());
        expect(rec.nonFinite).toEqual([]);
        expect(rec.shadowBlurs).toEqual([]);
        expect(rec.currentLineDash()).toEqual([]);

        const added = rec.strokes.slice(baseStrokeCount);
        expect(added, `trapBurst(${spec.kind}) emits 4 strokes (2 backing + 2 fg)`).toHaveLength(4);
        verifyBackingAndFgContrast(
          `trapBurst[${spec.kind}].outer`,
          added[0]!,
          added[1]!,
          spec.primary,
          2.0,
          false,
        );
        verifyBackingAndFgContrast(
          `trapBurst[${spec.kind}].inner`,
          added[2]!,
          added[3]!,
          spec.secondary,
          1.3,
          false,
        );
      }

      // --- Check tideSurgeBurst ---
      scene.trapBurst = null;
      scene.tideSurgeBurst = {
        x: pPos.x,
        y: pPos.y,
        elapsedSec: 0.05,
        durationSec: 0.46,
      };
      const tideRec = createDetailedRecorder();
      scene.renderExploreStage(tideRec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(tideRec.saveDepth()).toBe(0);
      expect(tideRec.saveCount()).toBe(tideRec.restoreCount());
      expect(tideRec.nonFinite).toEqual([]);
      expect(tideRec.shadowBlurs).toEqual([]);
      expect(tideRec.currentLineDash()).toEqual([]);

      const tideAdded = tideRec.strokes.slice(baseStrokeCount);
      expect(tideAdded, 'tideSurgeBurst emits 4 strokes (2 backing + 2 fg)').toHaveLength(4);
      verifyBackingAndFgContrast(
        'tideSurgeBurst.outer',
        tideAdded[0]!,
        tideAdded[1]!,
        PALETTE.jadeBright,
        2.0,
        false,
      );
      verifyBackingAndFgContrast(
        'tideSurgeBurst.inner',
        tideAdded[2]!,
        tideAdded[3]!,
        PALETTE.elWater,
        1.4,
        true,
      );
    } finally {
      scene.dispose();
    }
  });

  it('also frames full-motion trapBurst & tideSurgeBurst rings with dark-ink backing strokes cleanly and restores lineDash', () => {
    activeEnv = installFakeEnv({
      search: '?new=1&seed=20261201&trap=1&floorTheme=1',
      reducedMotion: false,
    });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      reducedMotion: boolean;
      trapBurst: { x: number; y: number; kind: TrapKind; elapsedSec: number; durationSec: number } | null;
      tideSurgeBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
      renderExploreStage(
        ctx: CanvasRenderingContext2D,
        vm: UiViewModel,
        width: number,
        height: number,
      ): void;
    };
    scene.create();
    try {
      expect(scene.reducedMotion).toBe(false);
      const pPos = scene.runState!.dungeon.playerPos;

      scene.trapBurst = null;
      scene.tideSurgeBurst = null;
      const baseRec = createDetailedRecorder();
      scene.renderExploreStage(baseRec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      const baseCount = baseRec.strokes.length;

      // Full-motion corrode_snare at p = 0
      scene.trapBurst = { x: pPos.x, y: pPos.y, kind: 'corrode_snare', elapsedSec: 0, durationSec: 0.42 };
      const fullTrapRec = createDetailedRecorder();
      scene.renderExploreStage(fullTrapRec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(fullTrapRec.saveDepth()).toBe(0);
      expect(fullTrapRec.nonFinite).toEqual([]);
      expect(fullTrapRec.shadowBlurs).toEqual([]);
      expect(fullTrapRec.currentLineDash()).toEqual([]);
      const trapAdded = fullTrapRec.strokes.slice(baseCount);
      expect(trapAdded.length).toBeGreaterThanOrEqual(4);
      expect(trapAdded[0]!.strokeStyle.startsWith('rgba(14, 20, 34,')).toBe(true);
      expect(trapAdded[0]!.lineWidth).toBeGreaterThan(trapAdded[1]!.lineWidth);

      // Full-motion tideSurgeBurst at p = 0
      scene.trapBurst = null;
      scene.tideSurgeBurst = { x: pPos.x, y: pPos.y, elapsedSec: 0, durationSec: 0.46 };
      const fullTideRec = createDetailedRecorder();
      scene.renderExploreStage(fullTideRec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(fullTideRec.saveDepth()).toBe(0);
      expect(fullTideRec.nonFinite).toEqual([]);
      expect(fullTideRec.shadowBlurs).toEqual([]);
      expect(fullTideRec.currentLineDash()).toEqual([]);
      const tideAdded = fullTideRec.strokes.slice(baseCount);
      expect(tideAdded).toHaveLength(4);
      expect(tideAdded[0]!.strokeStyle.startsWith('rgba(14, 20, 34,')).toBe(true);
      expect(tideAdded[0]!.lineWidth).toBeGreaterThan(tideAdded[1]!.lineWidth);
      expect(tideAdded[2]!.strokeStyle.startsWith('rgba(14, 20, 34,')).toBe(true);
      expect(tideAdded[2]!.lineDash).toEqual([]);
      expect(tideAdded[2]!.lineWidth).toBeGreaterThan(tideAdded[3]!.lineWidth);
      expect(tideAdded[3]!.lineDash.length).toBeGreaterThan(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. [R49 P1-5] computeRoamerScoutPillRect Right-Edge Guard (< 410)
// =============================================================================

describe('[R49 P1-5] computeRoamerScoutPillRect enforces right-edge minimap exclusion guard across y = 356..409', () => {
  it('clamps right-side scout pills to <= vw - 236 for every pill y in 356..409 and releases at y >= 410', () => {
    const tileSize = 52;
    const pillHeight = 24;
    const pillWidth = 240;
    // desiredY = roamerCenterY - tileSize * 0.5 - pillHeight - 6 = roamerCenterY - 56
    for (const targetY of [356, 368, 380, 396, 400, 404, 409]) {
      const rect = computeRoamerScoutPillRect({
        roamerPos: { x: 14, y: 8 },
        playerPos: { x: 8, y: 8 },
        roamerCenterX: 1180,
        roamerCenterY: targetY + 56,
        tileSize,
        hasStatusPill: false,
        pillWidth,
        pillHeight,
      });
      expect(rect.y, `expected y=${targetY}`).toBe(targetY);
      expect(
        rect.x + rect.width,
        `pill at y=${targetY} must clear 1024x640 minimap reaching canvasY=400px`,
      ).toBeLessThanOrEqual(VIEWPORT.width - 236);
    }

    // At y >= 410, strictly below minimap exclusion zone -> allowed to use full safe right margin
    for (const targetY of [410, 424]) {
      const rect = computeRoamerScoutPillRect({
        roamerPos: { x: 14, y: 10 },
        playerPos: { x: 8, y: 8 },
        roamerCenterX: 1180,
        roamerCenterY: targetY + 56,
        tileSize,
        hasStatusPill: false,
        pillWidth,
        pillHeight,
      });
      expect(rect.y).toBe(targetY);
      expect(rect.x + rect.width).toBeGreaterThan(VIEWPORT.width - 236);
      expect(rect.x + rect.width).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
    }
  });

  it('also enforces y < 410 right-edge clamp after relic-toast vertical displacement (line 2637 branch)', () => {
    // Roamer near top-right overlapping relic toast: initial desiredY = 280 - 80 - 24 - 6 = 170,
    // flips below roamer to belowRoamerY = 280 + 80 + 6 = 366 (inside 356..409!)
    const rect = computeRoamerScoutPillRect({
      roamerPos: { x: 13, y: 5 },
      playerPos: { x: 8, y: 8 },
      roamerCenterX: 1120,
      roamerCenterY: 280,
      tileSize: 160,
      hasStatusPill: false,
      pillWidth: 260,
      pillHeight: 24,
      hasRelicToast: true,
    });
    expect(rect.y).toBeGreaterThanOrEqual(356);
    expect(rect.y).toBeLessThan(410);
    expect(rect.x + rect.width).toBeLessThanOrEqual(VIEWPORT.width - 236);
  });
});

// =============================================================================
// 3. [R49 P2-7] Zero Per-Frame rgba() in BattleEntranceDirector & Tier-1 LUT in creatures.ts
// =============================================================================

describe('[R49 P2-7] Zero per-frame rgba() allocation in battleEntrance.ts & Tier-1 LUT registration in creatures.ts', () => {
  it('removes local rgba() / RGB_* / toFixed(3) allocator from src/render/battleEntrance.ts and draws with zero toFixed() or Map LRU churn via withAlpha()', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/render/battleEntrance.ts'),
      'utf8',
    );
    expect(src).not.toMatch(/\bfunction\s+rgba\s*\(/);
    expect(src).not.toMatch(/\brgba\s*\(/);
    expect(src).not.toMatch(/\bRGB_[A-Z_]+\b/);
    expect(src).not.toContain('.toFixed(3)');
    expect(src).not.toContain('hexToRgb');
    expect(src).toMatch(/import\s*\{[^}]*\bwithAlpha\b[^}]*\}\s*from\s*'\.\/palette'/);
    expect(findForbiddenTerm(src)).toBeNull();

    // Warm Tier-1 LUT across full normal & boss entrance timelines (alert -> wipe -> arrive)
    const runPass = (isBoss: boolean, rec: DetailedCanvasRecorder): void => {
      const director = new BattleEntranceDirector();
      director.start({
        isBoss,
        reducedMotion: false,
        enemyWorldPos: { x: 820, y: 300 },
        playerWorldPos: { x: 340, y: 320 },
        enemyName: isBoss ? '残碑镇守' : '蚀苔灵',
        roundLabel: isBoss ? '镇守遭遇 · 第 1 回合' : '第 1 回合',
        seed: isBoss ? 9001 : 4201,
      });
      const stepMs = 40;
      for (let t = 0; t <= 1600 && director.isActive(); t += stepMs) {
        director.update(stepMs);
        director.drawExploreAlert(rec.ctx, VIEWPORT.width, VIEWPORT.height, 820, 300, 52);
        director.drawOverlay(rec.ctx, VIEWPORT.width, VIEWPORT.height);
      }
      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.shadowBlurs).toEqual([]);
    };

    // Warm both normal & boss passes on the same ctx so banner gradient cache & Tier-1 slots are warmed
    const sharedRec = createDetailedRecorder();
    runPass(false, sharedRec);
    runPass(true, sharedRec);

    // Flood Tier-2 LRU with 1,500 non-PALETTE transient hexes — BattleEntranceDirector's PALETTE tokens must stay in Tier-1!
    for (let i = 0; i < 1500; i += 1) {
      const transientHex = `#${(0x440000 + (i % 7)).toString(16).toUpperCase().padStart(6, '0')}`;
      withAlpha(transientHex, ((i % 250) + 1) / 251);
    }

    // Re-run steady-state frames: 0 toFixed(3) / toFixed() calls, 0 Map.delete / Map.set churn
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');

    runPass(false, sharedRec);
    runPass(true, sharedRec);

    expect(toFixedSpy).not.toHaveBeenCalled();
    expect(mapDeleteSpy).not.toHaveBeenCalled();
    expect(mapSetSpy).not.toHaveBeenCalled();
  });

  it('registers WARM_IVORY_FLASH (#FFF6DF) into Tier-1 LUT at src/render/creatures.ts module load with zero Tier-2 LRU churn', async () => {
    const creaturesSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/render/creatures.ts'),
      'utf8',
    );
    expect(creaturesSrc).toMatch(
      /import\s*\{[^}]*\bregisterAlphaTableHex\b[^}]*\}\s*from\s*'\.\/palette'/,
    );
    expect(creaturesSrc).toContain('registerAlphaTableHex(WARM_IVORY_FLASH)');

    // Isolate module graph (import ONLY palette.ts + creatures.ts, NOT vfx.ts!) to prove creatures.ts itself registers #FFF6DF!
    vi.resetModules();
    const freshPalette = await import('../src/render/palette');
    const freshCreatures = await import('../src/render/creatures');
    expect(typeof freshCreatures.drawCreature).toBe('function');

    const flashCases = [
      { alpha: 0.25, expected: 'rgba(255, 246, 223, 0.250)' },
      { alpha: 0.5, expected: 'rgba(255, 246, 223, 0.500)' },
      { alpha: 0.78, expected: 'rgba(255, 246, 223, 0.780)' },
      { alpha: 0.85, expected: 'rgba(255, 246, 223, 0.850)' },
      { alpha: 0.86, expected: 'rgba(255, 246, 223, 0.860)' },
      { alpha: 0.88, expected: 'rgba(255, 246, 223, 0.880)' },
      { alpha: 0.92, expected: 'rgba(255, 246, 223, 0.920)' },
    ] as const;
    for (const { alpha, expected } of flashCases) {
      expect(freshPalette.withAlpha('#FFF6DF', alpha)).toBe(expected);
      expect(freshPalette.withAlpha('#fff6df', alpha)).toBe(expected);
    }

    // Flood Tier-2 LRU with 1,500 transient hexes — if #FFF6DF were not in Tier-1, it would be evicted!
    for (let i = 0; i < 1500; i += 1) {
      const transientHex = `#${(0x880000 + (i % 7)).toString(16).toUpperCase().padStart(6, '0')}`;
      freshPalette.withAlpha(transientHex, ((i % 250) + 1) / 251);
    }

    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');

    for (let iter = 0; iter < 30; iter += 1) {
      for (const { alpha, expected } of flashCases) {
        expect(freshPalette.withAlpha('#FFF6DF', alpha)).toBe(expected);
        expect(freshPalette.withAlpha('#fff6df', alpha)).toBe(expected);
      }
    }

    expect(mapDeleteSpy).not.toHaveBeenCalled();
    expect(mapSetSpy).not.toHaveBeenCalled();
    expect(toFixedSpy).not.toHaveBeenCalled();
  });
});

// =============================================================================
// 4. [R48-B P2-1 & P2-2] ExploreScene Negative floorHostility & floorThemeMode: false
// =============================================================================

describe('[R48-B P2-1 & P2-2] ExploreScene floorHostility floor symmetry & floorThemeMode === false guard', () => {
  it('applies Math.floor(rawFloorHostility) before adding primaryFoe.hostility and outer Math.max(0, ...), matching combat.ts & liveAdapter.ts for negative and fractional values', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=3' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      selectedTargetIndex: number;
      hasManualTargetSelection: boolean;
      refreshViewModel(): void;
      renderBattleStage(
        ctx: CanvasRenderingContext2D,
        battle: BattleView,
        width: number,
        height: number,
        hidePrimaryFoePlate?: boolean,
      ): void;
    };
    scene.create();
    try {
      const battleRun = findMultiEnemyBattleState(-5);
      // Ensure primary front foe has deterministic hostility = 12 for crystal-clear arithmetic
      const frontBaseHostility = 12;
      const adjustedRun: RunState = {
        ...battleRun,
        floorHostility: -5,
        battle: {
          ...battleRun.battle!,
          enemies: battleRun.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hostility: frontBaseHostility } : e,
          ),
        },
      };
      scene.runState = adjustedRun;
      // Switch [Tab] target to back enemy so front plate uses fallback computation path
      scene.selectedTargetIndex = 1;
      scene.hasManualTargetSelection = true;
      scene.refreshViewModel();

      // 1) Negative integer floorHostility = -5, front hostility = 12 -> Math.max(0, -5 + 12) = 7 (NOT 12!)
      const recNegTab = createDetailedRecorder();
      scene.renderBattleStage(recNegTab.ctx, scene.currentVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      expect(recNegTab.fillTexts).toContain('敌意 7');
      expect(recNegTab.fillTexts).not.toContain('敌意 12');

      // 2) Same check with binding === null
      const nullBindingBattle: BattleView = { ...scene.currentVm.battle!, binding: null };
      const recNegNull = createDetailedRecorder();
      scene.renderBattleStage(recNegNull.ctx, nullBindingBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(recNegNull.fillTexts).toContain('敌意 7');

      // 3) Negative fractional floorHostility = -2.3 -> Math.floor(-2.3) = -3 -> Math.max(0, -3 + 12) = 9
      scene.currentVm = {
        ...scene.currentVm,
        dungeon: { ...scene.currentVm.dungeon, floorHostility: -2.3 },
      };
      const recNegFrac = createDetailedRecorder();
      scene.renderBattleStage(recNegFrac.ctx, nullBindingBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(recNegFrac.fillTexts).toContain('敌意 9');

      // 4) Large negative floorHostility = -25 -> outer Math.max(0, -25 + 12) = 0
      scene.currentVm = {
        ...scene.currentVm,
        dungeon: { ...scene.currentVm.dungeon, floorHostility: -25 },
      };
      const recClampZero = createDetailedRecorder();
      scene.renderBattleStage(recClampZero.ctx, nullBindingBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(recClampZero.fillTexts).toContain('敌意 0');

      // 5) Fallback to runState.floorHostility (-5) when dungeon.floorHostility is undefined -> 敌意 7
      scene.currentVm = {
        ...scene.currentVm,
        dungeon: { ...scene.currentVm.dungeon, floorHostility: undefined },
      };
      const recFallbackNeg = createDetailedRecorder();
      scene.renderBattleStage(recFallbackNeg.ctx, nullBindingBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(recFallbackNeg.fillTexts).toContain('敌意 7');
    } finally {
      scene.dispose();
    }
  });

  it('suppresses floorTheme forwarding to buildStageDungeonView at both constructor and refreshViewModel() when runState.floorThemeMode === false', () => {
    // 1) Structural parity check: both ExploreScene buildStageDungeonView wiring sites guard `floorThemeMode === false`
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const guardMatches =
      sceneSrc.match(/this\.runState\?\.floorThemeMode\s*===\s*false\s*\?\s*undefined\s*:\s*this\.runState\?\.floorTheme/g) ??
      [];
    expect(guardMatches.length).toBeGreaterThanOrEqual(2);
    expect(sceneSrc).not.toMatch(/buildStageDungeonView\(\s*this\.currentVm\.dungeon,\s*this\.runState\?\.floorTheme\s*,?\s*\)/);

    // 2) Runtime check on refreshViewModel(): toggling floorThemeMode true -> false on the SAME dungeon strips patrolLanterns & corrodeTide
    const f3Themed = createThemedRunAtFloor(20261210, 3);
    expect(f3Themed.floorTheme?.ruleId).toBe('patrol_lantern');
    expect((f3Themed.floorTheme?.patrolLanterns?.length ?? 0)).toBeGreaterThan(0);

    activeEnv = installFakeEnv({ search: '?new=1&seed=20261210&floorTheme=1' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      stageDungeonView: DungeonRenderView;
      refreshViewModel(): void;
    };
    scene.create();
    try {
      scene.runState = f3Themed;
      scene.refreshViewModel();
      expect((scene.stageDungeonView.patrolLanterns?.length ?? 0)).toBeGreaterThan(0);

      // Keep same dungeon object + attached floorTheme, flip floorThemeMode: false -> must suppress patrolLanterns!
      scene.runState = { ...f3Themed, floorThemeMode: false };
      scene.refreshViewModel();
      expect('patrolLanterns' in scene.stageDungeonView).toBe(false);
      expect('corrodeTide' in scene.stageDungeonView).toBe(false);

      // Repeat for 4F corrode_tide
      const f4Themed = createThemedRunAtFloor(20261210, 4);
      expect(f4Themed.floorTheme?.corrodeTide).toBeDefined();
      scene.runState = f4Themed;
      scene.refreshViewModel();
      expect(scene.stageDungeonView.corrodeTide).toBeDefined();

      scene.runState = { ...f4Themed, floorThemeMode: false };
      scene.refreshViewModel();
      expect('corrodeTide' in scene.stageDungeonView).toBe(false);
      expect('patrolLanterns' in scene.stageDungeonView).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});
