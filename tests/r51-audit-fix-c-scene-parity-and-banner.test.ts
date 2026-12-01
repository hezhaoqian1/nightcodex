import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserTexturesState = {
  exists: false,
  nextCtx: null as CanvasRenderingContext2D | null,
};

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => phaserTexturesState.exists,
        remove: () => {
          phaserTexturesState.exists = false;
        },
        createCanvas: () => {
          phaserTexturesState.exists = true;
          return {
            getContext: () => phaserTexturesState.nextCtx,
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
        once: () => {},
        off: () => {},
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
import type { BattleEntranceDirector } from '../src/render/battleEntrance';
import { resolveBossHudLayout } from '../src/render/bossStage';
import {
  BATTLE_FIXED_ANCHORS,
  BATTLE_STAGE_SLOTS,
  SPRITE_SIZES,
  VIEWPORT,
} from '../src/render/coords';
import { PALETTE, contrastRatio, withAlpha } from '../src/render/palette';
import * as ExploreSceneModule from '../src/scenes/ExploreScene';
import {
  ExploreScene,
  computeBattleArriveBannerLayout,
} from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type CodexSnapshot,
  type Direction,
  type EncounterTier,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type { ShrineOfferView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM + Recording Canvas2D Harness
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public title = '';
  public hidden = false;
  public disabled = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  private _className = '';
  private _textContent = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) if (t) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) if (t) this.classList.toggle(t, false);
    },
    contains: (token: string): boolean =>
      this._className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this._className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) tokens.push(token);
      if (!want && has) tokens.splice(tokens.indexOf(token), 1);
      this._className = tokens.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this._className = val;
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
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public closest(): FakeElement | null {
    return null;
  }

  public querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const match = (el: FakeElement): boolean => {
      if (selector === '[role="dialog"]') return el.getAttribute('role') === 'dialog';
      if (selector.startsWith('.')) return el.classList.contains(selector.slice(1));
      return false;
    };
    const walk = (el: FakeElement): void => {
      for (const c of el.children) {
        if (match(c)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) out.push(...c.findAll(pred));
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || kind !== '2d') return null;
    return createRecordingCanvas().ctx;
  }
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly r: number;
}

interface RecordedStroke {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly arc: RecordedArc | null;
}

interface RecordedText {
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly screenX: number;
  readonly screenY: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly font: string;
}

interface RecordedFillRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly globalAlpha: number;
}

interface RecordedCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: RecordedStroke[];
  readonly texts: RecordedText[];
  readonly fillRects: RecordedFillRect[];
  readonly pathPoints: Array<{ readonly x: number; readonly y: number }>;
  readonly nonFinite: string[];
  readonly shadowBlurs: number[];
  readonly saveDepth: () => number;
  reset(): void;
}

function createRecordingCanvas(): RecordedCanvas {
  interface TransformState {
    tx: number;
    ty: number;
    sx: number;
    sy: number;
    alpha: number;
  }

  const strokes: RecordedStroke[] = [];
  const texts: RecordedText[] = [];
  const fillRects: RecordedFillRect[] = [];
  const pathPoints: Array<{ readonly x: number; readonly y: number }> = [];
  const nonFinite: string[] = [];
  const shadowBlurs: number[] = [];

  let depth = 0;
  let state: TransformState = { tx: 0, ty: 0, sx: 1, sy: 1, alpha: 1 };
  const stack: TransformState[] = [];
  let font = '12px sans-serif';
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 1;
  let shadowBlurVal = 0;
  let lastArc: RecordedArc | null = null;

  const check = (op: string, vals: readonly number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${op}:${String(v)}`);
    }
  };

  const toScreen = (x: number, y: number): { readonly x: number; readonly y: number } => ({
    x: state.tx + x * state.sx,
    y: state.ty + y * state.sy,
  });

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
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    get font() {
      return font;
    },
    set font(v: string) {
      font = String(v);
    },
    get globalAlpha() {
      return state.alpha;
    },
    set globalAlpha(v: number) {
      check('globalAlpha', [v]);
      state.alpha = v;
    },
    get shadowBlur() {
      return shadowBlurVal;
    },
    set shadowBlur(v: number) {
      shadowBlurVal = v;
      shadowBlurs.push(v);
    },
    save() {
      depth += 1;
      stack.push({ ...state });
    },
    restore() {
      depth -= 1;
      const prev = stack.pop();
      if (prev) state = prev;
    },
    setTransform(a: number, _b: number, _c: number, d: number, e: number, f: number) {
      check('setTransform', [a, d, e, f]);
      state.sx = a;
      state.sy = d;
      state.tx = e;
      state.ty = f;
    },
    translate(x: number, y: number) {
      check('translate', [x, y]);
      state.tx += x * state.sx;
      state.ty += y * state.sy;
    },
    scale(x: number, y: number) {
      check('scale', [x, y]);
      state.sx *= x;
      state.sy *= y;
    },
    rotate(a: number) {
      check('rotate', [a]);
    },
    setLineDash() {},
    getLineDash: () => [],
    clearRect(x: number, y: number, w: number, h: number) {
      check('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      check('fillRect', [x, y, w, h]);
      const p0 = toScreen(x, y);
      fillRects.push({
        x: p0.x,
        y: p0.y,
        w: w * state.sx,
        h: h * state.sy,
        globalAlpha: state.alpha,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      check('strokeRect', [x, y, w, h]);
    },
    drawImage() {},
    beginPath() {
      lastArc = null;
    },
    closePath() {},
    moveTo(x: number, y: number) {
      check('moveTo', [x, y]);
      pathPoints.push(toScreen(x, y));
    },
    lineTo(x: number, y: number) {
      check('lineTo', [x, y]);
      pathPoints.push(toScreen(x, y));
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
    clip() {},
    fill() {},
    stroke() {
      strokes.push({
        strokeStyle,
        lineWidth,
        arc: lastArc ? { ...lastArc } : null,
      });
    },
    fillText(text: string, x: number, y: number) {
      check('fillText', [x, y]);
      const p = toScreen(x, y);
      texts.push({
        op: 'fillText',
        text: String(text),
        screenX: p.x,
        screenY: p.y,
        scaleX: state.sx,
        scaleY: state.sy,
        font,
      });
    },
    strokeText(text: string, x: number, y: number) {
      check('strokeText', [x, y]);
      const p = toScreen(x, y);
      texts.push({
        op: 'strokeText',
        text: String(text),
        screenX: p.x,
        screenY: p.y,
        scaleX: state.sx,
        scaleY: state.sy,
        font,
      });
    },
    measureText(text: string) {
      const m = /(\d+)px/.exec(font);
      const px = m ? Number(m[1]) : 14;
      return { width: text.length * px * 0.86 };
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    strokes,
    texts,
    fillRects,
    pathPoints,
    nonFinite,
    shadowBlurs,
    saveDepth: () => depth,
    reset() {
      strokes.length = 0;
      texts.length = 0;
      fillRects.length = 0;
      pathPoints.length = 0;
      nonFinite.length = 0;
      shadowBlurs.length = 0;
      depth = 0;
      stack.length = 0;
      state = { tx: 0, ty: 0, sx: 1, sy: 1, alpha: 1 };
      lastArc = null;
    },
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

function installFakeEnv(search = '?new=1&seed=3'): InstalledEnv {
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
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  activeDoc = doc;
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search },
    localStorage: storageApi,
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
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
      phaserTexturesState.exists = false;
      phaserTexturesState.nextCtx = null;
      for (const key of DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

// =============================================================================
// WCAG 2.1 + Machado 2009 Protanopia/Deuteranopia Contrast Helpers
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
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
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

function simulateVision(hex: string, mode: 'normal' | 'protanopia' | 'deuteranopia'): string {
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

function rectsOverlap(
  a: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number },
  b: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number },
): boolean {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

function makeCodexWithSpecies(speciesIds: readonly string[]): CodexSnapshot {
  const entries: Record<
    string,
    {
      readonly speciesId: string;
      readonly seenCount: number;
      readonly pactedCount: number;
      readonly discoveredAffixes: readonly string[];
    }
  > = {};
  for (const id of speciesIds) {
    entries[id] = { speciesId: id, seenCount: 2, pactedCount: 1, discoveredAffixes: [] };
  }
  const total = CONTENT_PACK.species.length;
  return {
    entries,
    pactedSpeciesCount: speciesIds.length,
    totalSpeciesCount: total,
    globalBonusBp: Math.min(1000, Math.floor((speciesIds.length * 1000) / total)),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// Task 1: [Audit Finding 3.2 | P1] projectFallbackBattleRewardOffer Parity
// =============================================================================

describe('R51-Fix-C Task 1: projectFallbackBattleRewardOffer source & shrineId parity with liveAdapter', () => {
  it('exports projectFallbackBattleRewardOffer returning source: elite|boss and shrineId: battle_reward:<encounterId>, matching liveAdapter and shrineOfferModal headers', () => {
    const projectFallback = (
      ExploreSceneModule as {
        projectFallbackBattleRewardOffer?: (state: RunState | null) => ShrineOfferView | null;
      }
    ).projectFallbackBattleRewardOffer;
    expect(typeof projectFallback).toBe('function');

    const baseRun = createRun(20261202, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
      battleRewardMode: true,
    });
    const relicIds = CONTENT_PACK.relics.slice(0, 2).map((r) => r.id);

    // 1. Elite battle reward fallback
    const eliteRun: RunState = {
      ...baseRun,
      phase: 'explore',
      pendingBattleReward: {
        encounterId: 'enc_f1_elite_01',
        source: 'elite',
        relicIds: [relicIds[0]!, relicIds[1]!, relicIds[0]!],
      },
    };
    const eliteFallback = projectFallback!(eliteRun);
    const eliteLive = projectRunStateToViewModel(eliteRun, { content: CONTENT_PACK }).shrineOffer;
    expect(eliteFallback).not.toBeNull();
    expect(eliteFallback!.shrineId).toBe('battle_reward:enc_f1_elite_01');
    expect(eliteFallback!.source).toBe('elite');
    expect(eliteFallback!.options).toHaveLength(2);
    expect(eliteFallback!.shrineId).toBe(eliteLive!.shrineId);
    expect(eliteFallback!.source).toBe(eliteLive!.source);

    // 2. Boss battle reward fallback
    const bossRun: RunState = {
      ...baseRun,
      phase: 'explore',
      pendingBattleReward: {
        encounterId: 'enc_f5_boss_stele',
        source: 'boss',
        relicIds,
      },
    };
    const bossFallback = projectFallback!(bossRun);
    const bossLive = projectRunStateToViewModel(bossRun, { content: CONTENT_PACK }).shrineOffer;
    expect(bossFallback).not.toBeNull();
    expect(bossFallback!.shrineId).toBe('battle_reward:enc_f5_boss_stele');
    expect(bossFallback!.source).toBe('boss');
    expect(bossFallback!.options).toHaveLength(2);
    expect(bossFallback!.shrineId).toBe(bossLive!.shrineId);
    expect(bossFallback!.source).toBe(bossLive!.source);

    // 3. Guard invalid/non-explore inputs cleanly
    expect(projectFallback!(null)).toBeNull();
    expect(projectFallback!({ ...eliteRun, phase: 'battle' })).toBeNull();
    expect(
      projectFallback!({
        ...eliteRun,
        pendingBattleReward: { encounterId: '   ', source: 'elite', relicIds },
      }),
    ).toBeNull();

    // 4. Mount ShrineOfferModal and feed fallback offers directly -> MUST display 精锐战利 / 镇守战利, NEVER 祭坛启封!
    activeEnv = installFakeEnv();
    const modal = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    try {
      modal.update(eliteFallback);
      const dialog = activeEnv.host.findByClass('nc-shrine-modal')!;
      const badge = activeEnv.host.findByClass('nc-shrine-badge')!;
      const title = activeEnv.host.findByClass('nc-shrine-title')!;
      expect(dialog.dataset.offerSource).toBe('elite');
      expect(badge.textContent).toContain('精锐战利');
      expect(title.textContent).toContain('精锐战利');
      expect(badge.textContent).not.toContain('祭坛启封');
      expect(title.textContent).not.toContain('古坛择遗');

      modal.update(bossFallback);
      expect(dialog.dataset.offerSource).toBe('boss');
      expect(badge.textContent).toContain('镇守战利');
      expect(title.textContent).toContain('镇守秘藏');
      expect(badge.textContent).not.toContain('祭坛启封');
      expect(title.textContent).not.toContain('古坛择遗');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// Task 2: [Audit Finding 3.3 | P1] Run-1 Settlement Bullet 已结契 Preservation
// =============================================================================

describe('R51-Fix-C Task 2: Run-1 settlement carryoverBullets[0] override preserves explicit 已结契 wording', () => {
  it('preserves explicit 已结契 wording (and starter count / victory vs defeat phrasing) on positive-delta and zero-delta Run-1 settlement overrides', () => {
    activeEnv = installFakeEnv('');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      lastRunPrevCodexCount: number | null;
      persistProgressAfterStep(prev: RunState, next: RunState, input: { type: string }): void;
      refreshViewModel(): void;
    };
    scene.create();

    try {
      const totalSpecies = CONTENT_PACK.species.length;
      const startRun = scene.runState!;
      expect(startRun.codex.pactedSpeciesCount).toBe(3);

      // 1. Run-1 Defeat with positive delta (0 -> 5: 3 starters + 2 wild pacts)
      const defeatRun1: RunState = {
        ...startRun,
        phase: 'gameover',
        floor: 2,
        codex: makeCodexWithSpecies([
          'echo_eave',
          'corrode_moss',
          'ember_candle',
          'echo_bamboo',
          'echo_string',
        ]),
        stats: {
          ...startRun.stats,
          maxFloorReached: 2,
          battlesWon: 4,
          pactsSucceeded: 2,
          newlyPactedSpeciesIds: ['echo_bamboo', 'echo_string'],
          deathFloor: 2,
          deathCause: 'party_defeated',
        },
      };
      scene.runState = defeatRun1;
      scene.persistProgressAfterStep(startRun, defeatRun1, { type: 'use_skill' });
      scene.refreshViewModel();

      const defeatSettlement = scene.currentVm.settlement!;
      expect(defeatSettlement.previousCodexBoundCount).toBe(0);
      expect(defeatSettlement.codexBoundCount).toBe(5);
      const defeatBullet0 = defeatSettlement.carryoverBullets?.[0] ?? '';
      expect(defeatBullet0).toContain(`已结契 0/${totalSpecies} → 5/${totalSpecies}`);
      expect(defeatBullet0).toContain('本局新增 +5 种');
      expect(defeatBullet0).toContain('含首发首次入谱 3 种');
      expect(defeatBullet0).toContain('战败不重置');
      expect(findForbiddenTerm(defeatBullet0)).toBeNull();

      // 2. Run-1 Victory with positive delta (0 -> 4: 3 starters + 1 wild pact)
      const victoryRun1: RunState = {
        ...startRun,
        phase: 'victory',
        floor: 5,
        codex: makeCodexWithSpecies(['echo_eave', 'corrode_moss', 'ember_candle', 'echo_bamboo']),
        stats: {
          ...startRun.stats,
          maxFloorReached: 5,
          battlesWon: 10,
          pactsSucceeded: 1,
          newlyPactedSpeciesIds: ['echo_bamboo'],
        },
      };
      scene.lastRunPrevCodexCount = 0;
      scene.runState = victoryRun1;
      scene.refreshViewModel();

      const victoryBullet0 = scene.currentVm.settlement?.carryoverBullets?.[0] ?? '';
      expect(victoryBullet0).toContain(`已结契 0/${totalSpecies} → 4/${totalSpecies}`);
      expect(victoryBullet0).toContain('本局新增 +4 种');
      expect(victoryBullet0).toContain('含首发首次入谱 3 种');
      expect(victoryBullet0).toContain('跨局永久留存');
      expect(victoryBullet0).not.toContain('战败不重置');
      expect(findForbiddenTerm(victoryBullet0)).toBeNull();

      // 3. Zero-delta synced override (e.g. liveAdapter derived prev=2, syncedPrev=3, boundCount=3)
      const zeroDeltaRun: RunState = {
        ...startRun,
        phase: 'gameover',
        floor: 2,
        codex: makeCodexWithSpecies(['echo_eave', 'corrode_moss', 'ember_candle']),
        stats: {
          ...startRun.stats,
          maxFloorReached: 2,
          newlyPactedSpeciesIds: ['echo_eave'],
        },
      };
      scene.lastRunPrevCodexCount = 3;
      scene.runState = zeroDeltaRun;
      scene.refreshViewModel();

      const zeroBullet0 = scene.currentVm.settlement?.carryoverBullets?.[0] ?? '';
      expect(zeroBullet0).toContain(`已结契 3/${totalSpecies}`);
      expect(zeroBullet0).not.toContain('当前 3/');
      expect(findForbiddenTerm(zeroBullet0)).toBeNull();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Task 3: [Audit Pillar 2 CVD Margin] Elite Floor Ring Dark-Ink Backing Stroke
// =============================================================================

describe('R51-Fix-C Task 3: Explore-map elite & boss floor ring dark-ink backing stroke & CVD contrast', () => {
  it('draws cached inkDeep@0.82 backing (lineWidth=2.8) strictly BEFORE foeOchre@0.74 (lineWidth=1.5), raising 1F Protanopia contrast from <3.0:1 to >3.5:1 with zero per-frame allocations', () => {
    activeEnv = installFakeEnv('?new=1&seed=3');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      drawEncounterFloorRing(
        ctx: CanvasRenderingContext2D,
        cx: number,
        cy: number,
        tileSize: number,
        tier: EncounterTier,
        chasing: boolean,
      ): void;
    };
    scene.create();

    try {
      const rec = createRecordingCanvas();
      const tileSize = 48;
      const expectedRadius = tileSize * 0.42;
      const expectedBackingStyle = withAlpha(PALETTE.inkDeep, 0.82);
      const expectedEliteStyle = withAlpha(PALETTE.foeOchre, 0.74);
      const expectedBossStyle = withAlpha(PALETTE.amberBright, 0.74);

      // 1. Elite non-chasing floor ring
      scene.drawEncounterFloorRing(rec.ctx, 240, 192, tileSize, 'elite', false);
      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.shadowBlurs).toEqual([]);

      const backingIdx = rec.strokes.findIndex(
        (s) =>
          s.strokeStyle === expectedBackingStyle &&
          s.lineWidth === 2.8 &&
          s.arc !== null &&
          Math.abs(s.arc.r - expectedRadius) < 0.01,
      );
      const fgIdx = rec.strokes.findIndex(
        (s) =>
          s.strokeStyle === expectedEliteStyle &&
          s.lineWidth === 1.5 &&
          s.arc !== null &&
          Math.abs(s.arc.r - expectedRadius) < 0.01,
      );
      expect(backingIdx, 'Expected dark-ink backing stroke (inkDeep@0.82, lineWidth=2.8)').toBeGreaterThanOrEqual(0);
      expect(fgIdx, 'Expected elite foeOchre@0.74 foreground ring stroke').toBeGreaterThan(backingIdx);

      // Verify Protanopia & Normal WCAG 1.4.11 contrast improvement over lantern-lit 1F tile #2A2C3B
      const tile1fLit = '#2A2C3B';
      const unbackedFg = compositeHexOverBg(PALETTE.foeOchre, tile1fLit, 0.74);
      const unbackedProtan = contrastRatio(
        simulateVision(unbackedFg, 'protanopia'),
        simulateVision(tile1fLit, 'protanopia'),
      );
      expect(unbackedProtan).toBeLessThan(3.0);

      const backingOverTile = compositeHexOverBg(PALETTE.inkDeep, tile1fLit, 0.82);
      const backedFg = compositeHexOverBg(PALETTE.foeOchre, backingOverTile, 0.74);
      const backedNormal = contrastRatio(backedFg, backingOverTile);
      const backedProtan = contrastRatio(
        simulateVision(backedFg, 'protanopia'),
        simulateVision(backingOverTile, 'protanopia'),
      );
      const backedDeutan = contrastRatio(
        simulateVision(backedFg, 'deuteranopia'),
        simulateVision(backingOverTile, 'deuteranopia'),
      );
      expect(backedNormal).toBeGreaterThanOrEqual(4.0);
      expect(backedProtan).toBeGreaterThanOrEqual(3.5);
      expect(backedDeutan).toBeGreaterThanOrEqual(3.8);

      // 2. Boss non-chasing floor ring also gets the dark-ink backing strictly before amberBright@0.74
      rec.reset();
      scene.drawEncounterFloorRing(rec.ctx, 240, 192, tileSize, 'boss', false);
      const bossBackingIdx = rec.strokes.findIndex(
        (s) => s.strokeStyle === expectedBackingStyle && s.lineWidth === 2.8,
      );
      const bossFgIdx = rec.strokes.findIndex(
        (s) => s.strokeStyle === expectedBossStyle && s.lineWidth === 1.5,
      );
      expect(bossBackingIdx).toBeGreaterThanOrEqual(0);
      expect(bossFgIdx).toBeGreaterThan(bossBackingIdx);

      // 3. Zero per-frame rgba() string allocations (pre-cached constant in ExploreScene.ts)
      const sceneSrc = fs.readFileSync(
        path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
        'utf8',
      );
      const ringFnStart = sceneSrc.indexOf('private drawEncounterFloorRing(');
      const ringFnEnd = sceneSrc.indexOf('private drawEncounterStatusPill(', ringFnStart);
      const ringFnBody = sceneSrc.slice(ringFnStart, ringFnEnd);
      expect(ringFnBody).not.toContain('rgba(');
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Task 4: [Live 16781 Visual Catch #1] Round-1 Arrive Banner 5-Zone Clearance
// =============================================================================

describe('R51-Fix-C Task 4: Round-1 & Boss arrive banner positioned in open upper-left sky clear of all 5 zones', () => {
  it('caches frozen DEFAULT_BATTLE_ARRIVE_BANNER_LAYOUT with zero per-frame allocs and clears whisperBar, turnOrderRail, [2] back-ally head, allyFront floater column [385..465], foePrimaryPlate, and viewport safePadding', () => {
    const layoutA = computeBattleArriveBannerLayout(VIEWPORT.width, VIEWPORT.height);
    const layoutB = computeBattleArriveBannerLayout(VIEWPORT.width, VIEWPORT.height);
    expect(layoutA).toBe(layoutB);
    expect(Object.isFrozen(layoutA)).toBe(true);

    // Box stays strictly within [safePadding=16 .. 380] — clear of allyFront floater column [385..465]
    expect(layoutA.boxLeft).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
    expect(layoutA.boxLeft + layoutA.boxWidth).toBeLessThanOrEqual(380);
    expect(layoutA.centerX).toBeLessThan(385);

    // Non-default & degenerate viewports stay finite and safe
    const compact = computeBattleArriveBannerLayout(1024, 640);
    expect(Number.isFinite(compact.centerX)).toBe(true);
    expect(Number.isFinite(compact.centerY)).toBe(true);
    const bad = computeBattleArriveBannerLayout(Number.NaN, -10);
    expect(Number.isFinite(bad.centerX)).toBe(true);
    expect(Number.isFinite(bad.centerY)).toBe(true);

    // Render live Normal & Boss banners via ExploreScene.redrawStage() across peak pop-in & settled frames
    activeEnv = installFakeEnv('?new=1&seed=3');
    const rec = createRecordingCanvas();
    phaserTexturesState.nextCtx = rec.ctx;

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      battleEntrance: BattleEntranceDirector;
      refreshViewModel(): void;
      redrawStage(): void;
    };
    scene.create();

    try {
      const baseRun = createRun(9105, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const enc = baseRun.dungeon.encounters.find((e) => !e.resolved)!;
      const adjDirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] =
        [
          { dir: 'right', dx: -1, dy: 0 },
          { dir: 'left', dx: 1, dy: 0 },
          { dir: 'down', dx: 0, dy: -1 },
          { dir: 'up', dx: 0, dy: 1 },
        ];
      let battleRun: RunState | null = null;
      for (const d of adjDirs) {
        const px = enc.pos.x + d.dx;
        const py = enc.pos.y + d.dy;
        if (px < 0 || py < 0 || px >= baseRun.dungeon.width || py >= baseRun.dungeon.height) {
          continue;
        }
        if (baseRun.dungeon.tiles[py * baseRun.dungeon.width + px] === 'wall') {
          continue;
        }
        const candidate = step(
          {
            ...baseRun,
            dungeon: { ...baseRun.dungeon, playerPos: { x: px, y: py } },
          },
          { type: 'move', dir: d.dir },
          CONTENT_PACK,
        );
        if (candidate.phase === 'battle' && candidate.battle !== null) {
          battleRun = candidate;
          break;
        }
      }
      expect(battleRun).not.toBeNull();
      scene.runState = battleRun;
      scene.refreshViewModel();

      // Define all 5 exclusion zones at 1280x720
      const whisperBarRect = { x0: 0, y0: 0, x1: VIEWPORT.width, y1: 84 };
      const turnOrderRailRect = {
        x0: BATTLE_FIXED_ANCHORS.turnOrderRail.x - 270,
        y0: BATTLE_FIXED_ANCHORS.turnOrderRail.y - 19,
        x1: BATTLE_FIXED_ANCHORS.turnOrderRail.x + 270,
        y1: BATTLE_FIXED_ANCHORS.turnOrderRail.y + 19,
      };
      const allyFrontFloaterRect = { x0: 385, y0: 100, x1: 465, y1: 210 };
      const backAlly2HeadRect = {
        x0: BATTLE_STAGE_SLOTS.allyBack.x - 42,
        y0: 190,
        x1: BATTLE_STAGE_SLOTS.allyBack.x + 42,
        y1: BATTLE_STAGE_SLOTS.allyBack.y + 42,
      };
      const plate = BATTLE_FIXED_ANCHORS.foePrimaryPlate;
      const foePlateRect = {
        x0: plate.cx - plate.width * 0.5,
        y0: plate.y,
        x1: plate.cx + plate.width * 0.5,
        y1: plate.y + plate.height,
      };
      const halfPortrait = SPRITE_SIZES.portrait * 0.5;
      const allyFrontSpriteRect = {
        x0: BATTLE_STAGE_SLOTS.allyFront.x - halfPortrait,
        y0: BATTLE_STAGE_SLOTS.allyFront.y - halfPortrait,
        x1: BATTLE_STAGE_SLOTS.allyFront.x + halfPortrait,
        y1: BATTLE_STAGE_SLOTS.allyFront.y + halfPortrait,
      };

      for (const cfg of [
        { isBoss: false, advanceSec: 0.562, expectedTitle: '第 1 回合', enemyName: '苔蚀兽' },
        { isBoss: false, advanceSec: 0.57, expectedTitle: '第 1 回合', enemyName: '苔蚀兽' },
        { isBoss: false, advanceSec: 0.72, expectedTitle: '第 1 回合', enemyName: '苔蚀兽' },
        {
          isBoss: true,
          advanceSec: 0.882,
          expectedTitle: '镇守遭遇 · 第 1 回合',
          enemyName: '镇碑兽尊',
        },
        {
          isBoss: true,
          advanceSec: 0.89,
          expectedTitle: '镇守遭遇 · 第 1 回合',
          enemyName: '镇碑兽尊',
        },
        {
          isBoss: true,
          advanceSec: 1.08,
          expectedTitle: '镇守遭遇 · 第 1 回合',
          enemyName: '镇碑兽尊',
        },
      ]) {
        scene.battleEntrance.start({
          isBoss: cfg.isBoss,
          reducedMotion: false,
          enemyWorldPos: { x: 6, y: 5 },
          playerWorldPos: { x: 5, y: 5 },
          enemyName: cfg.enemyName,
          seed: 42,
        });
        scene.battleEntrance.update(cfg.advanceSec);
        expect(scene.battleEntrance.getSnapshot().phase).toBe('arrive');
        expect(scene.battleEntrance.getSnapshot().bannerAlpha).toBeGreaterThan(0.01);

        // 1. Full redrawStage check
        rec.reset();
        scene.redrawStage();
        expect(rec.saveDepth()).toBe(0);
        expect(rec.nonFinite).toEqual([]);
        expect(rec.shadowBlurs).toEqual([]);

        const titleDraw = rec.texts.find((t) => {
          if (t.op !== 'fillText' || t.text !== cfg.expectedTitle) return false;
          const m = /(\d+)px/.exec(t.font);
          return m !== null && Number(m[1]) >= 22;
        });
        expect(titleDraw, `Expected banner title "${cfg.expectedTitle}"`).toBeDefined();

        // Effective subtitle font size must remain >= VIEWPORT.minFontPx (12px) even when settled
        expect(14 * titleDraw!.scaleY).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);

        const bannerCenterY = titleDraw!.screenY + 13 * titleDraw!.scaleY;
        const halfH = 42 * titleDraw!.scaleY;
        const bannerTop = bannerCenterY - halfH;
        const bannerBottom = bannerCenterY + halfH;

        expect(bannerTop).toBeGreaterThanOrEqual(90);
        expect(bannerTop).toBeGreaterThan(96);
        expect(bannerBottom).toBeLessThanOrEqual(186);

        // 2. Measure EXACT drawn banner + ornament + stud geometry by isolating the banner draw transform
        const isolatedRec = createRecordingCanvas();
        const layout = computeBattleArriveBannerLayout(VIEWPORT.width, VIEWPORT.height) as {
          readonly boxLeft: number;
          readonly boxWidth: number;
          readonly directorWidth?: number;
          readonly scale?: number;
          readonly translateX: number;
          readonly translateY: number;
        };
        isolatedRec.ctx.save();
        isolatedRec.ctx.translate(layout.translateX, layout.translateY);
        const layoutScale = layout.scale ?? 1;
        if (layoutScale !== 1) {
          isolatedRec.ctx.scale(layoutScale, layoutScale);
        }
        scene.battleEntrance.drawOverlay(
          isolatedRec.ctx,
          layout.directorWidth ?? layout.boxWidth,
          VIEWPORT.height,
        );
        isolatedRec.ctx.restore();

        expect(isolatedRec.pathPoints.length).toBeGreaterThan(0);
        let minX = Number.POSITIVE_INFINITY;
        let maxX = Number.NEGATIVE_INFINITY;
        for (const pt of isolatedRec.pathPoints) {
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
        }

        // Including side ornament lines & seal studs: strictly within [safePadding=16 .. 380]
        expect(minX).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
        expect(maxX).toBeLessThanOrEqual(380);

        const exactBannerRect = {
          x0: minX,
          y0: bannerTop,
          x1: maxX,
          y1: bannerBottom,
        };
        expect(rectsOverlap(exactBannerRect, whisperBarRect)).toBe(false);
        expect(rectsOverlap(exactBannerRect, turnOrderRailRect)).toBe(false);
        expect(rectsOverlap(exactBannerRect, allyFrontFloaterRect)).toBe(false);
        expect(rectsOverlap(exactBannerRect, backAlly2HeadRect)).toBe(false);
        expect(rectsOverlap(exactBannerRect, foePlateRect)).toBe(false);
        expect(rectsOverlap(exactBannerRect, allyFrontSpriteRect)).toBe(false);
      }

      // 3. Theoretical peak 1.18x pop-in mathematical check (exact BANNER_START_SCALE = 1.18)
      const layoutWithScale = computeBattleArriveBannerLayout(VIEWPORT.width, VIEWPORT.height) as {
        readonly centerY: number;
        readonly scale?: number;
      };
      const peakHalfH = 42 * 1.18 * (layoutWithScale.scale ?? 1);
      expect(layoutWithScale.centerY - peakHalfH).toBeGreaterThanOrEqual(90);
      expect(layoutWithScale.centerY + peakHalfH).toBeLessThanOrEqual(186);

      // 4. Wipe midpoint MUST remain full-viewport 1280x720 untranslated & unscaled
      scene.battleEntrance.start({
        isBoss: false,
        reducedMotion: false,
        enemyWorldPos: { x: 6, y: 5 },
        playerWorldPos: { x: 5, y: 5 },
        enemyName: '苔蚀兽',
        seed: 42,
      });
      scene.battleEntrance.update(0.38);
      rec.reset();
      scene.redrawStage();
      expect(rec.saveDepth()).toBe(0);
      expect(
        rec.fillRects.some(
          (r) =>
            r.x <= 0 &&
            r.y <= 0 &&
            r.w >= VIEWPORT.width &&
            r.h >= VIEWPORT.height &&
            r.globalAlpha === 1,
        ),
      ).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('[R51-ReAudit P1-1] keeps Floor-3 bossStage arrive banner centered clear of drawBossHudBar and paired above drawBossEntranceWarning', () => {
    activeEnv = installFakeEnv('?preview=battle');
    const rec = createRecordingCanvas();
    phaserTexturesState.nextCtx = rec.ctx;

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      redrawStage(): void;
      battleEntrance: BattleEntranceDirector;
      currentVm: UiViewModel;
    };
    scene.create();
    try {
      const baseSnap = scene.currentVm;
      scene.currentVm = {
        ...baseSnap,
        battle: {
          ...baseSnap.battle!,
          bossStage: {
            archetypeId: 'f3_abyss',
            bossName: '渊蚀兽',
            bossTitle: '渊蚀守坛',
            clan: 'corrode',
            element: 'water',
            hp: 180,
            maxHp: 180,
            shield: 18,
            phase: 1,
            maxPhases: 2,
            phaseTitle: '深渊初潮',
            phaseThresholdsBp: [5000],
            weakness: 0,
            enrageStacks: 0,
            effectiveHostility: 24,
            charge: null,
            intentSummary: null,
          },
        },
      };

      scene.battleEntrance.start({
        isBoss: true,
        reducedMotion: false,
        enemyWorldPos: { x: 6, y: 5 },
        playerWorldPos: { x: 5, y: 5 },
        enemyName: '渊蚀兽',
        seed: 42,
      });
      scene.battleEntrance.update(1.08);
      expect(scene.battleEntrance.getSnapshot().phase).toBe('arrive');
      expect(scene.battleEntrance.getSnapshot().bannerAlpha).toBeGreaterThan(0.5);

      rec.reset();
      scene.redrawStage();
      expect(rec.saveDepth()).toBe(0);

      const titleDraw = rec.texts.find((t) => {
        if (t.op !== 'fillText' || t.text !== '镇守遭遇 · 第 1 回合') return false;
        const m = /(\d+)px/.exec(t.font);
        return m !== null && Number(m[1]) >= 22;
      });
      expect(titleDraw, 'Expected centered bossStage arrive banner title').toBeDefined();

      const bannerCenterY = titleDraw!.screenY + 13 * titleDraw!.scaleY;
      const halfH = 42 * titleDraw!.scaleY;
      const bannerTop = bannerCenterY - halfH;
      const bannerBottom = bannerCenterY + halfH;

      const bossHud1280 = resolveBossHudLayout(VIEWPORT.width);
      const bossHudBottomWithCharge = bossHud1280.y + bossHud1280.totalHeightWithCharge;
      expect(bannerTop).toBeGreaterThan(bossHudBottomWithCharge + 40);
      expect(bannerBottom).toBeLessThanOrEqual(354);
      expect(titleDraw!.screenX).toBeCloseTo(VIEWPORT.width * 0.5, 0);
    } finally {
      scene.dispose();
    }
  });

  it('[R51-ReAudit P2-1] guards malformed non-Set triggeredOnceKeys in computeRelicPreviewBonus without throwing', () => {
    const baseRelic = CONTENT_PACK.relics[0]!;
    const syntheticPack = {
      ...CONTENT_PACK,
      relics: [
        ...CONTENT_PACK.relics,
        {
          ...baseRelic,
          id: 'test_once_per_battle_relic',
          effects: [
            {
              hook: 'on_hit' as const,
              oncePerBattle: true,
              op: { op: 'add_damage_bp' as const, value: 1500 },
            },
          ],
        },
      ],
    };
    const baseRun = createRun(7, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: syntheticPack,
    });
    const enc = baseRun.dungeon.encounters.find((e) => !e.resolved)!;
    const adjDirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] =
      [
        { dir: 'right', dx: -1, dy: 0 },
        { dir: 'left', dx: 1, dy: 0 },
        { dir: 'down', dx: 0, dy: -1 },
        { dir: 'up', dx: 0, dy: 1 },
      ];
    let run: RunState | null = null;
    for (const d of adjDirs) {
      const px = enc.pos.x + d.dx;
      const py = enc.pos.y + d.dy;
      if (px < 0 || py < 0 || px >= baseRun.dungeon.width || py >= baseRun.dungeon.height) continue;
      if (baseRun.dungeon.tiles[py * baseRun.dungeon.width + px] === 'wall') continue;
      const cand = step(
        { ...baseRun, dungeon: { ...baseRun.dungeon, playerPos: { x: px, y: py } } },
        { type: 'move', dir: d.dir },
        syntheticPack,
      );
      if (cand.phase === 'battle') {
        run = cand;
        break;
      }
    }
    expect(run?.phase).toBe('battle');

    const malformed: RunState = {
      ...run!,
      relics: [
        ...run!.relics,
        {
          id: 'test_once_per_battle_relic',
          charges: 0,
          maxCharges: 0,
          triggeredCount: 0,
          active: true,
        },
      ],
      battle: {
        ...run!.battle!,
        triggeredOnceKeys: { corrupted: true } as unknown as string[],
      },
    };
    expect(() => projectRunStateToViewModel(malformed, { content: syntheticPack })).not.toThrow();
  });
});
