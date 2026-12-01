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
import { VIEWPORT, type Point2D } from '../src/render/coords';
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { PALETTE, contrastRatio, withAlpha } from '../src/render/palette';
import { ExploreScene, resolveBackRowSnipeKeys } from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type Direction,
  type DungeonFloor,
  type Point,
  type RunState,
} from '../src/sim/index';
import type {
  BattleView,
  EnemyIntentView,
  SkillSlotView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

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

interface RecordedSegment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

interface RecordedStrokeCall {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly lineDash: readonly number[];
  readonly arc: RecordedArc | null;
  readonly segment: RecordedSegment | null;
}

interface RecordedFillCall {
  readonly fillStyle: string;
  readonly arc: RecordedArc | null;
}

interface DetailedCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: RecordedStrokeCall[];
  readonly fills: RecordedFillCall[];
  readonly fillTexts: string[];
  readonly nonFinite: string[];
  readonly shadowBlurs: number[];
  readonly saveDepth: () => number;
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
  readonly currentLineDash: () => readonly number[];
}

function createDetailedRecorder(options?: {
  readonly throwOnStrokeIndex?: number;
}): DetailedCanvasRecorder {
  const strokes: RecordedStrokeCall[] = [];
  const fills: RecordedFillCall[] = [];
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
  let lastArc: RecordedArc | null = null;
  let lastMove: { x: number; y: number } | null = null;
  let lastSegment: RecordedSegment | null = null;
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
      strokes.push({
        strokeStyle,
        lineWidth,
        lineDash: [...lineDash],
        arc: null,
        segment: null,
      });
    },
    drawImage() {},
    beginPath() {
      lastArc = null;
      lastMove = null;
      lastSegment = null;
    },
    closePath() {},
    moveTo(x: number, y: number) {
      check('moveTo', [x, y]);
      lastMove = { x, y };
    },
    lineTo(x: number, y: number) {
      check('lineTo', [x, y]);
      if (lastMove !== null) {
        lastSegment = { x0: lastMove.x, y0: lastMove.y, x1: x, y1: y };
      }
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
    fill() {
      fills.push({
        fillStyle,
        arc: lastArc ? { ...lastArc } : null,
      });
    },
    stroke() {
      if (options?.throwOnStrokeIndex !== undefined && strokes.length === options.throwOnStrokeIndex) {
        throw new Error('Synthetic stroke failure');
      }
      strokes.push({
        strokeStyle,
        lineWidth,
        lineDash: [...lineDash],
        arc: lastArc ? { ...lastArc } : null,
        segment: lastSegment ? { ...lastSegment } : null,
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
    fills,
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
}): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  activeHost = host;
  const storageApi = createMemoryStorage();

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
      hex: rgbToHex(Number(rgbaMatch[1]), Number(rgbaMatch[2]), Number(rgbaMatch[3])),
      alpha: Number(rgbaMatch[4]),
    };
  }
  if (/^#[0-9a-f]{6}$/i.test(style.trim())) {
    return { hex: style.trim(), alpha: 1 };
  }
  throw new Error(`Unexpected color format: ${style}`);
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

const ALL_FLOORS: readonly FloorNumber[] = [1, 2, 3, 4, 5];
const ALL_VISION_MODES: readonly VisionMode[] = ['normal', 'protanopia', 'deuteranopia'];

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

function findMultiEnemyBattleState(): RunState {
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
// 1. [R50-Audit Finding 3 | P1] Chasing Beast Trails Backing + Contrast
// =============================================================================

describe('[R50-Audit Finding 3 | P1] Explore stage chasing beast trails dark-ink backing & WCAG 1.4.11 / Machado 2009 CVD contrast', () => {
  it('draws dark-ink backing strokes (PALETTE.inkDeep@0.88, lineWidth = fg + 2, solid dash) strictly before every trail segment and footprint ring, clearing >= 4.5:1 vs backing and >= 3.4:1 vs floor tiles across 1F–5F Normal/Protanopia/Deuteranopia (including oldest t = 0.20)', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261201&floorTheme=1' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      chasingTrails: Map<string, Point[]>;
      drawChasingTrails(
        ctx: CanvasRenderingContext2D,
        dungeon: DungeonFloor,
        metrics: { readonly tileSize: number; readonly originX: number; readonly originY: number },
      ): void;
    };
    scene.create();

    try {
      const baseRun = createRun(20261201, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const w = baseRun.dungeon.width;
      const h = baseRun.dungeon.height;
      const visible = new Array<boolean>(w * h).fill(true);
      const explored = new Array<boolean>(w * h).fill(true);

      // 6 trail points => 5 segments => oldest segment has t = 1/5 = 0.20
      const trailPoints: Point[] = [
        { x: 1, y: 2 },
        { x: 2, y: 2 },
        { x: 3, y: 2 },
        { x: 4, y: 2 },
        { x: 5, y: 2 },
        { x: 6, y: 2 },
      ];
      const encId = 'enc_chaser_r50';
      scene.chasingTrails.set(encId, trailPoints);

      const mockDungeon: DungeonFloor = {
        ...baseRun.dungeon,
        visible,
        explored,
        encounters: [
          {
            ...baseRun.dungeon.encounters[0]!,
            id: encId,
            resolved: false,
            aiState: 'chasing',
            pos: { x: 6, y: 2 },
          },
        ],
      };

      const rec = createDetailedRecorder();
      scene.drawChasingTrails(rec.ctx, mockDungeon, { tileSize: 52, originX: 40, originY: 40 });

      expect(rec.saveDepth()).toBe(0);
      expect(rec.saveCount()).toBe(rec.restoreCount());
      expect(rec.nonFinite).toEqual([]);
      expect(rec.shadowBlurs).toEqual([]);
      expect(rec.currentLineDash()).toEqual([]);

      const expectedBacking = withAlpha(PALETTE.inkDeep, 0.88);

      // 5 trail segments (each: backing + fg = 10 strokes) + 5 footprint rings (each: backing + fg = 10 strokes) = 20 strokes
      expect(rec.strokes).toHaveLength(20);

      const segmentStrokes = rec.strokes.slice(0, 10);
      const ringStrokes = rec.strokes.slice(10, 20);

      for (let i = 0; i < 5; i += 1) {
        const backing = segmentStrokes[i * 2]!;
        const fg = segmentStrokes[i * 2 + 1]!;
        expect(backing.strokeStyle, `segment[${i}] backing color`).toBe(expectedBacking);
        expect(backing.lineDash, `segment[${i}] backing solid dash`).toEqual([]);
        expect(backing.lineWidth, `segment[${i}] backing width = fg + 2`).toBeCloseTo(
          fg.lineWidth + 2,
          5,
        );
        expect(fg.lineDash.length, `segment[${i}] fg dashed`).toBeGreaterThan(0);
        expect(backing.segment).not.toBeNull();
        expect(fg.segment).toEqual(backing.segment);

        const parsedBk = parseColorRgba(backing.strokeStyle);
        const parsedFg = parseColorRgba(fg.strokeStyle);
        expect(parsedFg.hex.toLowerCase()).toBe(PALETTE.foeOchre.toLowerCase());

        for (const floorNum of ALL_FLOORS) {
          const p = FLOOR_THEMES[floorNum].palette;
          const litFloorWash = compositeHexOverBg(p.lanternCorePrimary, p.floorWash, 0.24);
          const surfaces = [
            { name: 'floorBase', hex: p.floorBase, isLit: false },
            { name: 'floorWash', hex: p.floorWash, isLit: false },
            { name: 'litFloorWash', hex: litFloorWash, isLit: true },
          ] as const;

          for (const surf of surfaces) {
            const backed = compositeHexOverBg(parsedBk.hex, surf.hex, parsedBk.alpha);
            const fgComp = compositeHexOverBg(parsedFg.hex, backed, parsedFg.alpha);
            for (const mode of ALL_VISION_MODES) {
              const vsBacking = contrastRatio(
                simulateVision(fgComp, mode),
                simulateVision(backed, mode),
              );
              expect(
                vsBacking,
                `segment[${i}] F${floorNum} ${surf.name} (${mode}) vs inkDeep backing`,
              ).toBeGreaterThanOrEqual(4.5);
              if (!surf.isLit) {
                const vsTile = contrastRatio(
                  simulateVision(fgComp, mode),
                  simulateVision(surf.hex, mode),
                );
                expect(
                  vsTile,
                  `segment[${i}] F${floorNum} ${surf.name} (${mode}) vs floor tile`,
                ).toBeGreaterThanOrEqual(3.4);
              }
            }
          }
        }
      }

      for (let i = 0; i < 5; i += 1) {
        const backing = ringStrokes[i * 2]!;
        const fg = ringStrokes[i * 2 + 1]!;
        expect(backing.strokeStyle, `ring[${i}] backing color`).toBe(expectedBacking);
        expect(backing.lineDash, `ring[${i}] backing solid dash`).toEqual([]);
        expect(backing.lineWidth, `ring[${i}] backing width = fg + 2`).toBeCloseTo(
          fg.lineWidth + 2,
          5,
        );
        expect(fg.lineDash, `ring[${i}] fg solid dash`).toEqual([]);
        expect(backing.arc).not.toBeNull();
        expect(fg.arc).toEqual(backing.arc);

        const parsedBk = parseColorRgba(backing.strokeStyle);
        const parsedFg = parseColorRgba(fg.strokeStyle);
        expect(parsedFg.hex.toLowerCase()).toBe(PALETTE.amberPrimary.toLowerCase());

        for (const floorNum of ALL_FLOORS) {
          const p = FLOOR_THEMES[floorNum].palette;
          const litFloorWash = compositeHexOverBg(p.lanternCorePrimary, p.floorWash, 0.24);
          const surfaces = [
            { name: 'floorBase', hex: p.floorBase, isLit: false },
            { name: 'floorWash', hex: p.floorWash, isLit: false },
            { name: 'litFloorWash', hex: litFloorWash, isLit: true },
          ] as const;

          for (const surf of surfaces) {
            const backed = compositeHexOverBg(parsedBk.hex, surf.hex, parsedBk.alpha);
            const fgComp = compositeHexOverBg(parsedFg.hex, backed, parsedFg.alpha);
            for (const mode of ALL_VISION_MODES) {
              const vsBacking = contrastRatio(
                simulateVision(fgComp, mode),
                simulateVision(backed, mode),
              );
              expect(
                vsBacking,
                `ring[${i}] F${floorNum} ${surf.name} (${mode}) vs inkDeep backing`,
              ).toBeGreaterThanOrEqual(4.5);
              if (!surf.isLit) {
                const vsTile = contrastRatio(
                  simulateVision(fgComp, mode),
                  simulateVision(surf.hex, mode),
                );
                expect(
                  vsTile,
                  `ring[${i}] F${floorNum} ${surf.name} (${mode}) vs floor tile`,
                ).toBeGreaterThanOrEqual(3.4);
              }
            }
          }
        }
      }

      // Midpoint pips + footprint inner dots (each paired with inkDeep@0.88 backing)
      const nonBackingFills = rec.fills.filter((f) => f.fillStyle !== expectedBacking);
      expect(nonBackingFills).toHaveLength(10); // 5 midpoint pips + 5 footprint center dots
      for (const fill of nonBackingFills) {
        const parsedFg = parseColorRgba(fill.fillStyle);
        for (const floorNum of ALL_FLOORS) {
          const p = FLOOR_THEMES[floorNum].palette;
          for (const bg of [p.floorBase, p.floorWash]) {
            const backed = compositeHexOverBg(PALETTE.inkDeep, bg, 0.88);
            const fgComp = compositeHexOverBg(parsedFg.hex, backed, parsedFg.alpha);
            for (const mode of ALL_VISION_MODES) {
              expect(
                contrastRatio(simulateVision(fgComp, mode), simulateVision(backed, mode)),
              ).toBeGreaterThanOrEqual(4.5);
              expect(
                contrastRatio(simulateVision(fgComp, mode), simulateVision(bg, mode)),
              ).toBeGreaterThanOrEqual(3.4);
            }
          }
        }
      }

      // Exception safety: try...finally always resets lineDash and restores ctx stack
      const throwRec = createDetailedRecorder({ throwOnStrokeIndex: 1 });
      expect(() =>
        scene.drawChasingTrails(throwRec.ctx, mockDungeon, {
          tileSize: 52,
          originX: 40,
          originY: 40,
        }),
      ).toThrow('Synthetic stroke failure');
      expect(throwRec.saveDepth()).toBe(0);
      expect(throwRec.currentLineDash()).toEqual([]);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. [R50-Audit Finding 3 | P1] Spent Sanctuary Center Pip & Explored Defeated Remnant Cross
// =============================================================================

describe('[R50-Audit Finding 3 | P1] Spent sanctuary center pip & explored defeated remnant cross WCAG 1.4.11 + Machado 2009 CVD contrast', () => {
  it('lifts spent sanctuary center pip to textMuted@0.88 (visible) / 0.78 (explored) clearing >= 3.8:1 across 1F–5F Normal/Protanopia/Deuteranopia while preserving R44 ash ring stroke', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261201&floorTheme=1' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      drawSanctuaryHearths(
        ctx: CanvasRenderingContext2D,
        dungeon: DungeonFloor,
        metrics: { readonly tileSize: number; readonly originX: number; readonly originY: number },
        animTime: number,
      ): void;
    };
    scene.create();

    try {
      const baseRun = createRun(20261201, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const w = baseRun.dungeon.width;
      const h = baseRun.dungeon.height;
      const visible = new Array<boolean>(w * h).fill(false);
      const explored = new Array<boolean>(w * h).fill(true);
      visible[2 * w + 2] = true; // (2,2) visible spent sanctuary
      // (4,2) explored-only spent sanctuary

      const mockDungeon: DungeonFloor = {
        ...baseRun.dungeon,
        visible,
        explored,
        sanctuaries: [
          { id: 'sanc_spent_vis', pos: { x: 2, y: 2 }, used: true },
          { id: 'sanc_spent_exp', pos: { x: 4, y: 2 }, used: true },
        ],
      };

      const rec = createDetailedRecorder();
      scene.drawSanctuaryHearths(rec.ctx, mockDungeon, { tileSize: 52, originX: 40, originY: 40 }, 0.5);

      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.shadowBlurs).toEqual([]);
      expect(rec.currentLineDash()).toEqual([]);

      // R44 outer ash ring strokes stay intact
      expect(rec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.textMuted, 0.72))).toBe(true);
      expect(rec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.textMuted, 0.62))).toBe(true);

      // Center pip fills lifted to textMuted@0.88 (visible) and textMuted@0.78 (explored), no legacy borderStrong pip
      const expectedVisPip = withAlpha(PALETTE.textMuted, 0.88);
      const expectedExpPip = withAlpha(PALETTE.textMuted, 0.78);
      expect(rec.fills.some((f) => f.fillStyle === expectedVisPip)).toBe(true);
      expect(rec.fills.some((f) => f.fillStyle === expectedExpPip)).toBe(true);
      expect(rec.fills.some((f) => f.fillStyle.startsWith('rgba(101, 123, 168,'))).toBe(false);

      for (const [label, style, ashBackingAlpha] of [
        ['visible', expectedVisPip, 0.88],
        ['explored', expectedExpPip, 0.62 * 0.6],
      ] as const) {
        const parsed = parseColorRgba(style);
        for (const floorNum of ALL_FLOORS) {
          const p = FLOOR_THEMES[floorNum].palette;
          for (const bg of [p.floorBase, p.floorWash]) {
            const directComp = compositeHexOverBg(parsed.hex, bg, parsed.alpha);
            const backedBg = compositeHexOverBg(PALETTE.inkDeep, bg, ashBackingAlpha);
            const backedComp = compositeHexOverBg(parsed.hex, backedBg, parsed.alpha);
            for (const mode of ALL_VISION_MODES) {
              expect(
                contrastRatio(simulateVision(directComp, mode), simulateVision(bg, mode)),
                `spent sanctuary pip (${label}) F${floorNum} direct (${mode})`,
              ).toBeGreaterThanOrEqual(3.8);
              expect(
                contrastRatio(simulateVision(backedComp, mode), simulateVision(backedBg, mode)),
                `spent sanctuary pip (${label}) F${floorNum} over backing (${mode})`,
              ).toBeGreaterThanOrEqual(3.8);
            }
          }
        }
      }
    } finally {
      scene.dispose();
    }
  });

  it('raises explored defeated remnant cross textMuted alpha from 0.58 to 0.76 (and visible >= 0.76), clearing >= 3.8:1 across 1F–5F Normal/Protanopia/Deuteranopia', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261201&floorTheme=1' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      drawResolvedRemnants(
        ctx: CanvasRenderingContext2D,
        dungeon: DungeonFloor,
        metrics: { readonly tileSize: number; readonly originX: number; readonly originY: number },
      ): void;
    };
    scene.create();

    try {
      const baseRun = createRun(20261201, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const w = baseRun.dungeon.width;
      const h = baseRun.dungeon.height;
      const visible = new Array<boolean>(w * h).fill(false);
      const explored = new Array<boolean>(w * h).fill(true);
      visible[2 * w + 2] = true; // (2,2) visible defeated remnant
      // (4,2) explored-only defeated remnant

      const mockDungeon: DungeonFloor = {
        ...baseRun.dungeon,
        visible,
        explored,
        encounters: [
          {
            ...baseRun.dungeon.encounters[0]!,
            id: 'enc_defeated_vis',
            resolved: true,
            pos: { x: 2, y: 2 },
          },
          {
            ...baseRun.dungeon.encounters[0]!,
            id: 'enc_defeated_exp',
            resolved: true,
            pos: { x: 4, y: 2 },
          },
        ],
      };

      const rec = createDetailedRecorder();
      scene.drawResolvedRemnants(rec.ctx, mockDungeon, { tileSize: 52, originX: 40, originY: 40 });

      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.shadowBlurs).toEqual([]);
      expect(rec.strokes).toHaveLength(2);

      // Explored defeated remnant MUST be textMuted@0.76 (never 0.58)
      const visStroke = rec.strokes[0]!;
      const expStroke = rec.strokes[1]!;
      expect(expStroke.strokeStyle).toBe(withAlpha(PALETTE.textMuted, 0.76));
      expect(expStroke.strokeStyle).not.toBe(withAlpha(PALETTE.textMuted, 0.58));

      const parsedVis = parseColorRgba(visStroke.strokeStyle);
      const parsedExp = parseColorRgba(expStroke.strokeStyle);
      expect(parsedVis.hex.toLowerCase()).toBe(PALETTE.textMuted.toLowerCase());
      expect(parsedVis.alpha).toBeGreaterThanOrEqual(0.76);
      expect(parsedExp.alpha).toBeCloseTo(0.76, 3);

      for (const [label, parsed] of [
        ['visible', parsedVis],
        ['explored', parsedExp],
      ] as const) {
        for (const floorNum of ALL_FLOORS) {
          const p = FLOOR_THEMES[floorNum].palette;
          for (const bg of [p.floorBase, p.floorWash]) {
            const comp = compositeHexOverBg(parsed.hex, bg, parsed.alpha);
            for (const mode of ALL_VISION_MODES) {
              expect(
                contrastRatio(simulateVision(comp, mode), simulateVision(bg, mode)),
                `defeated remnant (${label}) F${floorNum} (${mode})`,
              ).toBeGreaterThanOrEqual(3.8);
            }
          }
        }
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. [R50-Audit Finding 5 | P2] Hot-Path Memoization & Zero-GC Stability
// =============================================================================

describe('[R50-Audit Finding 5 | P2] ExploreScene hot-path memoization & zero-GC stability', () => {
  it('memoizes resolveBackRowSnipeKeys by activeSkills reference (0 array allocs on repeated calls)', () => {
    const emptyA = resolveBackRowSnipeKeys(undefined);
    const emptyB = resolveBackRowSnipeKeys([]);
    expect(emptyA).toEqual([]);
    expect(emptyA).toBe(emptyB);

    const noSnipeSkills: readonly SkillSlotView[] = [
      { id: 's0', name: '前锋斩', keyHint: 'J', skillIndex: 0, rowTarget: 'front' },
      { id: 's1', name: '铁壁守', keyHint: 'K', skillIndex: 1 },
    ];
    const noSnipeA = resolveBackRowSnipeKeys(noSnipeSkills);
    const noSnipeB = resolveBackRowSnipeKeys(noSnipeSkills);
    expect(noSnipeA).toEqual([]);
    expect(noSnipeA).toBe(emptyA);
    expect(noSnipeB).toBe(noSnipeA);

    const snipeSkillsA: readonly SkillSlotView[] = [
      { id: 's0', name: '竹笛疾奏', keyHint: 'J', skillIndex: 0, rowTarget: 'front' },
      { id: 's1', name: '青竹截脉', keyHint: 'K', skillIndex: 1, rowTarget: 'back' },
      { id: 's2', name: '穿影·后', keyHint: 'L', skillIndex: 2 },
    ];
    const snipeSkillsB: readonly SkillSlotView[] = [
      { id: 's0', name: '檐铃震', keyHint: 'J', skillIndex: 0, rowTarget: 'back' },
    ];

    const resA1 = resolveBackRowSnipeKeys(snipeSkillsA);
    const resA2 = resolveBackRowSnipeKeys(snipeSkillsA);
    expect(resA1).toEqual(['K', 'L']);
    expect(resA2).toBe(resA1);

    const resB1 = resolveBackRowSnipeKeys(snipeSkillsB);
    const resB2 = resolveBackRowSnipeKeys(snipeSkillsB);
    expect(resB1).toEqual(['J']);
    expect(resB2).toBe(resB1);
    expect(resB1).not.toBe(resA1);

    // Alternating back to skillsA still returns the memoized ref
    expect(resolveBackRowSnipeKeys(snipeSkillsA)).toBe(resA1);
  });

  it('memoizes resolveIntentVisual via WeakMap keyed by (intent, isEnraged) across all 6 intent kinds', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=3' });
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
    };
    scene.create();

    try {
      const sampleIntents: readonly EnemyIntentView[] = [
        {
          actorUid: 'f0',
          targetRow: 'front',
          estimatedDamage: 12,
          kind: 'attack',
          label: '前锋 · 预计 12 伤',
          shortLabel: '▶ 前锋 12伤',
        },
        {
          actorUid: 'f1',
          targetRow: 'back',
          estimatedDamage: 15,
          kind: 'snipe',
          label: '袭后排 · 预计 15 伤',
          shortLabel: '▲ 袭后 15伤',
        },
        {
          actorUid: 'f2',
          targetRow: 'all',
          estimatedDamage: 10,
          kind: 'sweep',
          label: '群攻 · 预计 10 伤',
          shortLabel: '▲ 群攻 10伤',
        },
        {
          actorUid: 'f3',
          targetRow: 'front',
          estimatedDamage: 0,
          kind: 'shield',
          skillName: '石甲',
          label: '叠盾',
        },
        {
          actorUid: 'f4',
          targetRow: 'front',
          estimatedDamage: 0,
          kind: 'heal',
          skillName: '苔息',
          label: '回复',
        },
        {
          actorUid: 'f5',
          targetRow: 'front',
          estimatedDamage: 0,
          kind: 'debuff',
          skillName: '蚀雾',
          label: '削弱',
        },
      ];

      for (const intent of sampleIntents) {
        const normal1 = scene.resolveIntentVisual(intent, false);
        const normal2 = scene.resolveIntentVisual(intent, false);
        expect(normal2, `${intent.kind} normal cached ref`).toBe(normal1);

        const enraged1 = scene.resolveIntentVisual(intent, true);
        const enraged2 = scene.resolveIntentVisual(intent, true);
        expect(enraged2, `${intent.kind} enraged cached ref`).toBe(enraged1);

        if (intent.kind === 'attack' || intent.kind === 'snipe') {
          expect(enraged1, `${intent.kind} distinct normal vs enraged`).not.toBe(normal1);
          expect(enraged1.border).toBe(PALETTE.dangerCoral);
        }
      }
    } finally {
      scene.dispose();
    }
  });

  it('bypasses backFoeMiniLayoutCache string-key lookup on unchanged battle frames via reference-equality fast path and renders battle & explore stages identically across repeated frames', () => {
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
      backFoeMiniLayoutCache: Map<string, unknown>;
      refreshViewModel(): void;
      resolveCachedNearbyRoamerScout(vm: UiViewModel): unknown;
      collectVisibleEncounterSprites(vm: UiViewModel): readonly unknown[];
      drawBackFoeMiniPlate(
        ctx: CanvasRenderingContext2D,
        foe: UnitView,
        pos: Point2D,
        intent: EnemyIntentView | null,
        isSelectedTarget: boolean,
        isFrontCleared?: boolean,
        backSnipe?: boolean | readonly string[],
      ): void;
      renderExploreStage(
        ctx: CanvasRenderingContext2D,
        vm: UiViewModel,
        width: number,
        height: number,
      ): void;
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
      // 1) Explore stage repeated frames + integer player-tile cache keys & invalidation on tile shift
      const exploreVm = scene.currentVm;
      const sprites1 = scene.collectVisibleEncounterSprites(exploreVm);
      const sprites2 = scene.collectVisibleEncounterSprites(exploreVm);
      expect(sprites2).toBe(sprites1);

      const scout1 = scene.resolveCachedNearbyRoamerScout(exploreVm);
      const scout2 = scene.resolveCachedNearbyRoamerScout(exploreVm);
      expect(scout2).toBe(scout1);

      // Mutating playerX/playerY on a shifted VM cleanly invalidates the integer-keyed sprite cache
      const shiftedVm: UiViewModel = {
        ...exploreVm,
        dungeon: {
          ...exploreVm.dungeon,
          playerX: exploreVm.dungeon.playerX + 1,
        },
      };
      const spritesShifted = scene.collectVisibleEncounterSprites(shiftedVm);
      expect(spritesShifted).not.toBe(sprites1);
      expect(scene.collectVisibleEncounterSprites(shiftedVm)).toBe(spritesShifted);

      const expRec1 = createDetailedRecorder();
      const expRec2 = createDetailedRecorder();
      scene.renderExploreStage(expRec1.ctx, exploreVm, VIEWPORT.width, VIEWPORT.height);
      scene.renderExploreStage(expRec2.ctx, exploreVm, VIEWPORT.width, VIEWPORT.height);
      expect(expRec1.saveDepth()).toBe(0);
      expect(expRec2.saveDepth()).toBe(0);
      expect(expRec1.nonFinite).toEqual([]);
      expect(expRec2.nonFinite).toEqual([]);
      expect(expRec1.shadowBlurs).toEqual([]);
      expect(expRec2.shadowBlurs).toEqual([]);
      expect(expRec1.currentLineDash()).toEqual([]);
      expect(expRec2.currentLineDash()).toEqual([]);
      expect(expRec2.fillTexts).toEqual(expRec1.fillTexts);
      expect(expRec2.strokes.length).toBe(expRec1.strokes.length);

      // 2) Battle stage repeated frames + drawBackFoeMiniPlate fast-path check
      const battleRun = findMultiEnemyBattleState();
      scene.runState = battleRun;
      scene.refreshViewModel();
      const battle = scene.currentVm.battle!;
      expect(battle.foes.length).toBeGreaterThanOrEqual(2);

      const sharedRec = createDetailedRecorder();
      // Frame 1: warms caches
      scene.renderBattleStage(sharedRec.ctx, battle, VIEWPORT.width, VIEWPORT.height);
      expect(sharedRec.saveDepth()).toBe(0);
      expect(sharedRec.nonFinite).toEqual([]);
      expect(sharedRec.shadowBlurs).toEqual([]);
      const frame1StrokeCount = sharedRec.strokes.length;
      const frame1TextCount = sharedRec.fillTexts.length;

      // Frame 2 on the same ctx: fast-path MUST skip backFoeMiniLayoutCache.get()!
      const layoutGetSpy = vi.spyOn(scene.backFoeMiniLayoutCache, 'get');
      scene.renderBattleStage(sharedRec.ctx, battle, VIEWPORT.width, VIEWPORT.height);
      expect(sharedRec.saveDepth()).toBe(0);
      expect(sharedRec.nonFinite).toEqual([]);
      expect(sharedRec.shadowBlurs).toEqual([]);
      expect(layoutGetSpy).not.toHaveBeenCalled();

      // Frame 2 emitted exact same stroke count and fillText sequence as Frame 1
      expect(sharedRec.strokes.length - frame1StrokeCount).toBe(frame1StrokeCount);
      expect(sharedRec.fillTexts.slice(frame1TextCount)).toEqual(
        sharedRec.fillTexts.slice(0, frame1TextCount),
      );

      // Changing target selection invalidates the fast-path cleanly and updates drawn header with '◎ '
      const backFoe = battle.foes.find((f) => f.row === 'back' && f.hp > 0) ?? battle.foes[1]!;
      const backPos: Point2D = { x: 1050, y: 240 };
      const backIntent = battle.enemyIntents?.find((it) => it.actorUid === backFoe.instanceId) ?? null;
      const snipeKeys = resolveBackRowSnipeKeys(battle.activeSkills);

      const plateRec = createDetailedRecorder();
      scene.drawBackFoeMiniPlate(plateRec.ctx, backFoe, backPos, backIntent, false, false, snipeKeys);
      const textsUnselected = [...plateRec.fillTexts];
      expect(textsUnselected.some((t) => t.startsWith('◎ '))).toBe(false);

      const plateRecSelStart = plateRec.fillTexts.length;
      scene.drawBackFoeMiniPlate(plateRec.ctx, backFoe, backPos, backIntent, true, false, snipeKeys);
      const textsSelected = plateRec.fillTexts.slice(plateRecSelStart);
      expect(textsSelected.some((t) => t.startsWith('◎ '))).toBe(true);

      // Fainted back foe mini-plate caches deadLabel & renders identically across repeated frames
      const deadFoe: UnitView = { ...backFoe, hp: 0 };
      const deadStart1 = plateRec.fillTexts.length;
      scene.drawBackFoeMiniPlate(plateRec.ctx, deadFoe, backPos, null, false, false, snipeKeys);
      const deadTexts1 = plateRec.fillTexts.slice(deadStart1);
      const deadStart2 = plateRec.fillTexts.length;
      scene.drawBackFoeMiniPlate(plateRec.ctx, deadFoe, backPos, null, false, false, snipeKeys);
      const deadTexts2 = plateRec.fillTexts.slice(deadStart2);
      expect(deadTexts1).toEqual([`${deadFoe.name} · 已退场`]);
      expect(deadTexts2).toEqual(deadTexts1);

      expect(plateRec.saveDepth()).toBe(0);
      expect(plateRec.nonFinite).toEqual([]);
      expect(plateRec.shadowBlurs).toEqual([]);
    } finally {
      scene.dispose();
    }
  });

  it('static hygiene: removes playerTileKey string templates, keeps zero shadowBlur / Math.random / forbidden terms, and preserves mon-core BootSaveNotice strings untouched', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(src).not.toContain('playerTileKey');
    expect(src).not.toContain('cachedRoamerScoutTileKey');
    expect(src).not.toContain('cachedEncounterSpritesTileKey');
    expect(src).toContain('SCRATCH_CREATURE_SPEC');
    expect(src).toContain('INTENT_VISUAL_CACHE');
    expect(src).not.toContain('shadowBlur');
    expect(src).not.toContain('Math.random');
    expect(findForbiddenTerm(src)).toBeNull();
    // mon-core pinned strings remain intact
    expect(src).toContain("'⚠ 存储异常'");
    expect(src).toContain("'⚠ 存档异常'");
  });
});
