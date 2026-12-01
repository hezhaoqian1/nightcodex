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
import { FLOOR_THEMES, type FloorNumber } from '../src/render/floorThemes';
import { contrastRatio, PALETTE, withAlpha } from '../src/render/palette';
import {
  createDefaultMetaProgress,
  loadRunSave,
  saveMetaProgress,
  saveRunState,
} from '../src/save/storage';
import * as ExploreSceneModule from '../src/scenes/ExploreScene';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  stateHash,
  step,
  type AltarChoice,
  type AltarKind,
  type AltarNode,
  type Direction,
  type DungeonFloor,
  type RunState,
} from '../src/sim/index';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM + Recording Canvas2D Harness (Zero External Deps)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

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
  public readonly listeners: ListenerEntry[] = [];
  private _textContent = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) {
        if (t) this.classList.toggle(t, true);
      }
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) {
        if (t) this.classList.toggle(t, false);
      }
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
    capture?: boolean,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture?: boolean,
  ): void {
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public click(): void {
    if (this.disabled) return;
    const ev = {
      type: 'click',
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') entry.listener(ev);
    }
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) {
      activeDoc.activeElement = null;
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  }

  public getContext(): CanvasRenderingContext2D {
    return createRecordingCanvas().ctx;
  }
}

interface RecordedStroke {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly lineDash: readonly number[];
  readonly arc: { readonly x: number; readonly y: number; readonly r: number } | null;
}

interface CanvasRecord {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillStyles: string[];
  readonly strokeStyles: string[];
  readonly strokes: RecordedStroke[];
  readonly texts: string[];
  readonly nonFinite: string[];
  readonly shadowBlurs: number[];
  readonly saveDepth: () => number;
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
  readonly drawCalls: () => number;
}

function createRecordingCanvas(): CanvasRecord {
  let depth = 0;
  let saves = 0;
  let restores = 0;
  let draws = 0;
  let fillStyle = '';
  let strokeStyle = '';
  let lineWidth = 1;
  let lineDash: number[] = [];
  let shadowBlurVal = 0;
  let lastArc: { readonly x: number; readonly y: number; readonly r: number } | null = null;
  const fillStyles: string[] = [];
  const strokeStyles: string[] = [];
  const strokes: RecordedStroke[] = [];
  const texts: string[] = [];
  const nonFinite: string[] = [];
  const shadowBlurs: number[] = [];

  const check = (op: string, vals: readonly number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${op}:${String(v)}`);
    }
  };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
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
    },
    restore() {
      depth -= 1;
      restores += 1;
    },
    setTransform() {},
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
      lineDash = Array.isArray(segments) ? [...segments] : [];
    },
    getLineDash() {
      return [...lineDash];
    },
    clearRect(x: number, y: number, w: number, h: number) {
      check('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      check('fillRect', [x, y, w, h]);
      draws += 1;
      fillStyles.push(fillStyle);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      check('strokeRect', [x, y, w, h]);
      draws += 1;
      strokeStyles.push(strokeStyle);
    },
    drawImage() {
      draws += 1;
    },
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
    clip() {},
    fill() {
      draws += 1;
      fillStyles.push(fillStyle);
    },
    stroke() {
      draws += 1;
      strokeStyles.push(strokeStyle);
      strokes.push({
        strokeStyle,
        lineWidth,
        lineDash: [...lineDash],
        arc: lastArc ? { ...lastArc } : null,
      });
    },
    fillText(t: string, x: number, y: number) {
      check('fillText', [x, y]);
      draws += 1;
      fillStyles.push(fillStyle);
      texts.push(String(t));
    },
    strokeText(t: string, x: number, y: number) {
      check('strokeText', [x, y]);
      draws += 1;
      strokeStyles.push(strokeStyle);
      texts.push(String(t));
    },
    measureText(t: string) {
      return { width: t.length * 8 };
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
    fillStyles,
    strokeStyles,
    strokes,
    texts,
    nonFinite,
    shadowBlurs,
    saveDepth: () => depth,
    saveCount: () => saves,
    restoreCount: () => restores,
    drawCalls: () => draws,
  };
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly storage: Map<string, string>;
  readonly storageApi: Storage;
  readonly windowListeners: ListenerEntry[];
  readonly dispatchWindowKeyDown: (partial: {
    readonly code: string;
    readonly key?: string;
    readonly repeat?: boolean;
  }) => { readonly defaultPrevented: boolean };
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

function installFakeEnv(options?: {
  readonly search?: string;
  readonly reducedMotion?: boolean;
  readonly initialStorage?: Map<string, string>;
}): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  phaserTexturesState.exists = false;
  phaserTexturesState.nextCtx = null;

  const host = new FakeElement('div');
  activeHost = host;
  const storage = options?.initialStorage ?? new Map<string, string>();
  const storageApi = {
    get length() {
      return storage.size;
    },
    key(i: number) {
      return [...storage.keys()][i] ?? null;
    },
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

  const windowListeners: ListenerEntry[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    visibilityState: 'visible',
    body: host,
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
    location: { search: options?.search ?? '?new=1&seed=3' },
    localStorage: storageApi,
    matchMedia: (query: string) => ({
      matches: Boolean(options?.reducedMotion) && query.includes('prefers-reduced-motion: reduce'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: (type: string, listener: (ev: unknown) => void, capture = false) => {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener: (type: string, listener: (ev: unknown) => void, capture = false) => {
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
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
    storage,
    storageApi,
    windowListeners,
    dispatchWindowKeyDown(partial) {
      let defaultPrevented = false;
      const ev = {
        code: partial.code,
        key: partial.key ?? partial.code,
        repeat: partial.repeat ?? false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        isComposing: false,
        target: null,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') entry.listener(ev);
      }
      return { defaultPrevented };
    },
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

const DIR_TO_KEY: Readonly<Record<Direction, string>> = {
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
};

function makeKey(code: string, repeat = false): KeyboardEvent {
  return {
    code,
    key: code,
    repeat,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {},
  } as unknown as KeyboardEvent;
}

function findRunWithAltarKind(
  targetKind: AltarKind,
  startSeed = 3000,
): { readonly seed: number; readonly state: RunState; readonly altar: AltarNode } {
  for (let seed = startSeed; seed < startSeed + 600; seed += 1) {
    const run = createRun(seed, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
      altarMode: true,
    });
    const altar = run.dungeon.altars?.find((a) => !a.used && a.kind === targetKind);
    if (altar !== undefined) {
      return { seed, state: run, altar };
    }
  }
  throw new Error(`No seed found with altar kind ${targetKind}`);
}

function positionAdjacentToAltar(
  state: RunState,
  altar: AltarNode,
): { readonly positioned: RunState; readonly dir: Direction } {
  const offsets: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  const { width, height, tiles } = state.dungeon;
  for (const cand of offsets) {
    const px = altar.pos.x + cand.dx;
    const py = altar.pos.y + cand.dy;
    if (px < 0 || px >= width || py < 0 || py >= height) continue;
    const tile = tiles[py * width + px];
    if (tile === undefined || tile === 'wall') continue;
    const vis = [...state.dungeon.visible];
    const exp = [...state.dungeon.explored];
    vis[py * width + px] = true;
    exp[py * width + px] = true;
    vis[altar.pos.y * width + altar.pos.x] = true;
    exp[altar.pos.y * width + altar.pos.x] = true;
    return {
      positioned: {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: { x: px, y: py },
          visible: vis,
          explored: exp,
          encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          shrines: state.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
        },
      },
      dir: cand.dir,
    };
  }
  throw new Error(`No walkable tile adjacent to altar (${altar.pos.x}, ${altar.pos.y})`);
}

// Machado (2009) CVD simulation helpers
function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}
function rgbToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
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
const CVD_MATRICES = {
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
function simulateCvdHex(hex: string, mode: 'protanopia' | 'deuteranopia'): string {
  const [r, g, b] = parseHexRgb(hex);
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const m = CVD_MATRICES[mode];
  return rgbToHex(
    linearToSrgb(m[0][0] * lr + m[0][1] * lg + m[0][2] * lb),
    linearToSrgb(m[1][0] * lr + m[1][1] * lg + m[1][2] * lb),
    linearToSrgb(m[2][0] * lr + m[2][1] * lg + m[2][2] * lb),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// Task 1: parseAltarModeQuery & ?altar=1 Opt-In Run Lifecycle Wiring
// =============================================================================

describe('R52-C Task 1: parseAltarModeQuery & ?altar=1 Opt-In Run Lifecycle', () => {
  it('exports parseAltarModeQuery parsing altar / altarmode case-insensitively, defaulting false & ignoring hash fragments', () => {
    const parseAltarModeQuery = (
      ExploreSceneModule as { parseAltarModeQuery?: (search: string) => boolean }
    ).parseAltarModeQuery;
    expect(typeof parseAltarModeQuery).toBe('function');

    expect(parseAltarModeQuery!('')).toBe(false);
    expect(parseAltarModeQuery!('?seed=3')).toBe(false);
    expect(parseAltarModeQuery!('?new=1&seed=3')).toBe(false);
    expect(parseAltarModeQuery!('?altar=0')).toBe(false);
    expect(parseAltarModeQuery!('?altar=false')).toBe(false);
    expect(parseAltarModeQuery!('?altar=yes')).toBe(false);
    expect(parseAltarModeQuery!('?altarMode=0')).toBe(false);
    expect(parseAltarModeQuery!('?altarMode=false')).toBe(false);
    expect(parseAltarModeQuery!('?seed=3#altar=1')).toBe(false);
    expect(parseAltarModeQuery!('?seed=3#altarMode=true')).toBe(false);

    expect(parseAltarModeQuery!('?altar=1')).toBe(true);
    expect(parseAltarModeQuery!('?altar=true')).toBe(true);
    expect(parseAltarModeQuery!('?ALTAR=1')).toBe(true);
    expect(parseAltarModeQuery!('?ALTAR=TRUE')).toBe(true);
    expect(parseAltarModeQuery!('?altarMode=1')).toBe(true);
    expect(parseAltarModeQuery!('?altarmode=true')).toBe(true);
    expect(parseAltarModeQuery!('?ALTARMODE=TRUE')).toBe(true);
    expect(parseAltarModeQuery!('?new=1&seed=3&altar=1#anchor')).toBe(true);
    expect(parseAltarModeQuery!('altar=true#hash')).toBe(true);
  });

  it('enables altarMode on default 11-mode URL, omits on ?legacy=1 & ?altar=0 (incl. restarts), disables in preview mode, and works on ?altar=1 (direct + hub loadout)', () => {
    // 1. Default URL -> enables all 11 mature modes including altarMode: true & secretRoomMode: true
    activeEnv = installFakeEnv({ search: '?new=1&seed=3' });
    const defaultScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    defaultScene.create();
    try {
      expect(defaultScene.runState?.altarMode).toBe(true);
      expect(defaultScene.runState?.secretRoomMode).toBe(true);
      expect(Array.isArray(defaultScene.runState?.dungeon.altars)).toBe(true);
      const expectedDefault = createRun(3, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: defaultScene.runState!.maxFloors,
        content: CONTENT_PACK,
        rollStarterAffixes: true,
        shrineChoiceMode: true,
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        floorThemeMode: true,
        dedupeFloorEncounters: true,
        battleRewardMode: true,
        relicSynergyMode: true,
        eliteTrialMode: true,
        altarMode: true,
        secretRoomMode: true,
      });
      expect(stateHash(defaultScene.runState!)).toBe(stateHash(expectedDefault));

      // Restart from default URL keeps altarMode: true & secretRoomMode: true
      defaultScene.launchHubRun({ ensureMeta: false, seedOverride: 99 });
      expect(defaultScene.runState?.altarMode).toBe(true);
      expect(defaultScene.runState?.secretRoomMode).toBe(true);
      expect(Array.isArray(defaultScene.runState?.dungeon.altars)).toBe(true);
    } finally {
      defaultScene.dispose();
    }
    activeEnv.restore();

    // 1b. ?legacy=1 -> altarMode strictly omitted on boot & restart, but preserves resumed altarMode: true
    activeEnv = installFakeEnv({ search: '?legacy=1&new=1&seed=3' });
    const legacyScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    legacyScene.create();
    try {
      expect('altarMode' in legacyScene.runState!).toBe(false);
      expect('altars' in legacyScene.runState!.dungeon).toBe(false);

      legacyScene.launchHubRun({ ensureMeta: false, seedOverride: 99 });
      expect('altarMode' in legacyScene.runState!).toBe(false);
      expect('altars' in legacyScene.runState!.dungeon).toBe(false);

      // Resumed run that had altarMode: true preserves altarMode: true on launchHubRun restart under ?legacy=1
      legacyScene.runState = { ...legacyScene.runState!, altarMode: true };
      legacyScene.launchHubRun({ ensureMeta: false, seedOverride: 101 });
      expect(legacyScene.runState!.altarMode).toBe(true);
      expect(Array.isArray(legacyScene.runState!.dungeon.altars)).toBe(true);
    } finally {
      legacyScene.dispose();
    }
    activeEnv.restore();

    // 1c. Explicit ?altar=0 disables altarMode on boot AND even on restart from a resumed run that had it ON
    activeEnv = installFakeEnv({ search: '?new=1&seed=3&altar=0' });
    const optOutScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    optOutScene.create();
    try {
      expect('altarMode' in optOutScene.runState!).toBe(false);
      expect('altars' in optOutScene.runState!.dungeon).toBe(false);

      optOutScene.runState = { ...optOutScene.runState!, altarMode: true };
      optOutScene.launchHubRun({ ensureMeta: false, seedOverride: 102 });
      expect('altarMode' in optOutScene.runState!).toBe(false);
      expect('altars' in optOutScene.runState!.dungeon).toBe(false);
    } finally {
      optOutScene.dispose();
    }
    activeEnv.restore();

    // 2. Preview mode ignores ?altar=1
    activeEnv = installFakeEnv({ search: '?preview=dungeon&altar=1' });
    const previewScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      altarModeEnabled?: boolean;
      dispose(): void;
    };
    try {
      expect(previewScene.altarModeEnabled).toBe(false);
    } finally {
      previewScene.dispose();
    }
    activeEnv.restore();

    // 3. Live ?altar=1 enables altarMode, saves/reloads cleanly with strict storage validation, and preserves across restarts
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261201&altar=1' });
    const liveScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    liveScene.create();
    try {
      expect(liveScene.runState?.altarMode).toBe(true);
      expect(Array.isArray(liveScene.runState?.dungeon.altars)).toBe(true);

      const saveRes = saveRunState(liveScene.runState!, activeEnv.storageApi);
      expect(saveRes.ok).toBe(true);
      const loadRes = loadRunSave(activeEnv.storageApi);
      expect(loadRes.status).toBe('ok');
      if (loadRes.status === 'ok') {
        expect(stateHash(loadRes.data.state)).toBe(stateHash(liveScene.runState!));
      }

      liveScene.launchHubRun({ ensureMeta: false, seedOverride: 20261202 });
      expect(liveScene.runState?.altarMode).toBe(true);
      expect(liveScene.runState?.seed).toBe(20261202);
      expect(Array.isArray(liveScene.runState?.dungeon.altars)).toBe(true);
    } finally {
      liveScene.dispose();
    }
    activeEnv.restore();

    // 4. Hub loadout boot path (pre-existing MetaProgress) forwards altarMode: true on ?altarMode=true
    const seededMap = new Map<string, string>();
    const tempEnv = installFakeEnv({ search: '?altarMode=true', initialStorage: seededMap });
    const meta = createDefaultMetaProgress(CONTENT_PACK);
    saveMetaProgress(meta, tempEnv.storageApi, undefined, { content: CONTENT_PACK });
    activeEnv = tempEnv;

    const hubScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
    };
    hubScene.create();
    try {
      expect(hubScene.runState?.altarMode).toBe(true);
      expect(Array.isArray(hubScene.runState?.dungeon.altars)).toBe(true);
    } finally {
      hubScene.dispose();
    }
  });
});

// =============================================================================
// Task 2: pendingAltarId Explore Input Gates, handleAltarOfferChoice, Relic Toast & Audio Cues
// =============================================================================

describe('R52-C Task 2: pendingAltarId Input Gates, handleAltarOfferChoice, Relic Toast & Audio Cues', () => {
  it('opens pendingAltarId on entry, plays ui-click focus cue, blocks all explore/codex/party/held-key inputs, and resolves cleanly via handleAltarOfferChoice', () => {
    const { seed, state, altar } = findRunWithAltarKind('vitality_pact', 3100);
    const { positioned, dir } = positionAdjacentToAltar(state, altar);

    activeEnv = installFakeEnv({ search: `?new=1&seed=${seed}&altar=1` });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      audio: { playCue(cue: string, opts?: unknown): unknown };
      codexModal: { isOpen(): boolean } | null;
      heldMoveDirs: Array<{ readonly code: string; readonly dir: Direction }>;
      altarBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
      hasPendingAltarOffer(): boolean;
      isAnyModalOrPendingChoiceOpen(): boolean;
      handleAltarOfferChoice(choice: AltarChoice): void;
      toggleCodex(): void;
      refreshViewModel(): void;
      onKeyDown(ev: KeyboardEvent): void;
      onKeyUp(ev: KeyboardEvent): void;
      update(time: number, delta: number): void;
    };
    scene.create();

    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      scene.runState = positioned;
      scene.refreshViewModel();

      expect(scene.hasPendingAltarOffer()).toBe(false);
      expect(scene.isAnyModalOrPendingChoiceOpen()).toBe(false);

      // Step onto unused altar -> opens pendingAltarId, clears held movement, plays ui-click focus
      scene.onKeyDown(makeKey(DIR_TO_KEY[dir]));
      expect(scene.runState?.pendingAltarId).toBe(altar.id);
      expect(scene.hasPendingAltarOffer()).toBe(true);
      expect(scene.isAnyModalOrPendingChoiceOpen()).toBe(true);
      expect(scene.heldMoveDirs.length).toBe(0);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      // Every explore keyboard input + codex + party lead swap + held-key tick MUST be blocked
      const lockedTick = scene.runState!.tick;
      const lockedPos = { ...scene.runState!.dungeon.playerPos };
      const lockedActive = scene.runState!.party.activeIndex;

      for (const code of [
        'ArrowUp',
        'ArrowDown',
        'ArrowLeft',
        'ArrowRight',
        'KeyW',
        'KeyA',
        'KeyS',
        'KeyD',
        'Space',
        'KeyE',
        'Enter',
        'Digit1',
        'Digit2',
        'Digit3',
        'KeyC',
      ]) {
        scene.onKeyDown(makeKey(code));
      }
      scene.toggleCodex();
      expect(scene.codexModal?.isOpen()).toBe(false);

      // HUD party slot click & codex click blocked while pendingAltarId is open
      const partyCards = activeEnv.host.findAll((el) => el.classList.contains('nc-party-card'));
      for (const card of partyCards) {
        card.click();
      }
      const codexBtns = activeEnv.host.findAll((el) => el.classList.contains('nc-codex-btn'));
      for (const btn of codexBtns) {
        btn.click();
      }
      expect(scene.codexModal?.isOpen()).toBe(false);

      // Held movement pushed manually must be cleared by update() without dispatching a step
      scene.heldMoveDirs.push({ code: 'ArrowRight', dir: 'right' });
      scene.update(1000, 50);
      scene.update(1200, 50);
      expect(scene.heldMoveDirs.length).toBe(0);
      expect(scene.runState!.tick).toBe(lockedTick);
      expect(scene.runState!.dungeon.playerPos).toEqual(lockedPos);
      expect(scene.runState!.party.activeIndex).toBe(lockedActive);

      // 1. Choose 'leave' via handleAltarOfferChoice -> plays ui-click focus, no burst, no toast, unblocks explore
      cueSpy.mockClear();
      scene.handleAltarOfferChoice('leave');
      expect(scene.runState?.pendingAltarId).toBeUndefined();
      expect(scene.hasPendingAltarOffer()).toBe(false);
      expect(scene.isAnyModalOrPendingChoiceOpen()).toBe(false);
      expect(scene.altarBurst).toBeNull();
      expect(scene.currentVm.relicToast).toBeUndefined();
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
      expect(cueSpy).not.toHaveBeenCalledWith('unlock-chime');

      // Standing on unused altar after 'leave' renders the contextual bottom altar prompt pill
      const promptRec = createRecordingCanvas();
      (
        scene as unknown as {
          renderExploreStage(
            ctx: CanvasRenderingContext2D,
            vm: UiViewModel,
            w: number,
            h: number,
          ): void;
        }
      ).renderExploreStage(promptRec.ctx, scene.currentVm, 1280, 720);
      expect(promptRec.texts.some((t) => t.includes('血契古坛'))).toBe(true);

      // Now standing on the unused altar: KeyE reopens pendingAltarId cleanly
      cueSpy.mockClear();
      scene.onKeyDown(makeKey('KeyE'));
      expect(scene.runState?.pendingAltarId).toBe(altar.id);
      expect(scene.hasPendingAltarOffer()).toBe(true);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      // Invalid choice value is safely ignored without closing pendingAltarId
      cueSpy.mockClear();
      scene.handleAltarOfferChoice('bogus' as AltarChoice);
      expect(scene.runState?.pendingAltarId).toBe(altar.id);
      expect(cueSpy).not.toHaveBeenCalled();

      // 2. Choose 'offer' on vitality_pact -> plays unlock-chime, triggers altarBurst, no relicToast, marks altar used
      cueSpy.mockClear();
      scene.handleAltarOfferChoice('offer');
      expect(scene.runState?.pendingAltarId).toBeUndefined();
      expect(scene.hasPendingAltarOffer()).toBe(false);
      expect(scene.runState?.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(true);
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
      expect(scene.altarBurst).not.toBeNull();
      expect(scene.altarBurst?.x).toBe(altar.pos.x);
      expect(scene.altarBurst?.y).toBe(altar.pos.y);
      expect(scene.currentVm.relicToast).toBeUndefined();

      // hasPendingAltarOffer() returns false when altarMode !== true, empty string, or non-explore phase
      const usedSnapshot = scene.runState!;
      scene.runState = { ...usedSnapshot, altarMode: false, pendingAltarId: altar.id };
      expect(scene.hasPendingAltarOffer()).toBe(false);
      scene.runState = { ...usedSnapshot, altarMode: true, pendingAltarId: '' };
      expect(scene.hasPendingAltarOffer()).toBe(false);
      scene.runState = { ...usedSnapshot, phase: 'gameover', altarMode: true, pendingAltarId: altar.id };
      expect(scene.hasPendingAltarOffer()).toBe(false);
      scene.runState = usedSnapshot;

      // Safe no-op when called without a pending altar or when runState is null
      const afterOfferTick = scene.runState!.tick;
      cueSpy.mockClear();
      scene.handleAltarOfferChoice('offer');
      expect(scene.runState!.tick).toBe(afterOfferTick);
      expect(cueSpy).not.toHaveBeenCalled();
      scene.runState = null;
      expect(() => scene.handleAltarOfferChoice('offer')).not.toThrow();
      scene.runState = usedSnapshot;

      // Explore wait works again once resolved
      const stepsBefore = scene.runState!.stats.stepsTaken;
      scene.onKeyDown(makeKey('Space'));
      expect(scene.runState!.stats.stepsTaken).toBe(stepsBefore + 1);
    } finally {
      scene.dispose();
    }
  });

  it('pops relicToast and plays unlock-chime + altarBurst on charge_pact (charge_and_relic), omits toast on charge_and_atk & sight_reveal', () => {
    const chargeFound = findRunWithAltarKind('charge_pact', 5000);
    const chargeAdj = positionAdjacentToAltar(chargeFound.state, chargeFound.altar);

    activeEnv = installFakeEnv({ search: `?new=1&seed=${chargeFound.seed}&altar=1` });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      audio: { playCue(cue: string, opts?: unknown): unknown };
      altarBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
      handleAltarOfferChoice(choice: AltarChoice): void;
      refreshViewModel(): void;
      onKeyDown(ev: KeyboardEvent): void;
    };
    scene.create();

    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');

      // Case A: charge_pact -> charge_and_relic -> pops relicToast!
      scene.runState = chargeAdj.positioned;
      scene.refreshViewModel();
      scene.onKeyDown(makeKey(DIR_TO_KEY[chargeAdj.dir]));
      expect(scene.runState?.pendingAltarId).toBe(chargeFound.altar.id);

      const pendingChargeState = scene.runState!;
      cueSpy.mockClear();
      scene.handleAltarOfferChoice('offer');
      const resolvedEv = scene.runState!.lastEvents.find((e) => e.type === 'altar_resolved');
      expect(resolvedEv?.type).toBe('altar_resolved');
      if (resolvedEv?.type === 'altar_resolved') {
        expect(resolvedEv.effect).toBe('charge_and_relic');
        expect(scene.currentVm.relicToast?.id).toBe(resolvedEv.relicId);
      }
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
      expect(scene.altarBurst).not.toBeNull();

      // Case B: charge_pact fallback (all relics already owned -> charge_and_atk) -> unlock-chime + burst, NO new relicToast
      scene.runState = {
        ...pendingChargeState,
        relics: CONTENT_PACK.relics.map((r) => ({
          id: r.id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        })),
      };
      (scene as unknown as { relicToast: unknown }).relicToast = null;
      scene.altarBurst = null;
      scene.refreshViewModel();
      cueSpy.mockClear();
      scene.handleAltarOfferChoice('offer');
      const atkEv = scene.runState!.lastEvents.find((e) => e.type === 'altar_resolved');
      expect(atkEv?.type === 'altar_resolved' && atkEv.effect === 'charge_and_atk').toBe(true);
      expect(scene.currentVm.relicToast).toBeUndefined();
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
      expect(scene.altarBurst).not.toBeNull();

      // Case C: sight_pact -> sight_reveal -> unlock-chime + burst, NO relicToast
      const sightFound = findRunWithAltarKind('sight_pact', 6000);
      const sightAdj = positionAdjacentToAltar(sightFound.state, sightFound.altar);
      scene.runState = sightAdj.positioned;
      scene.altarBurst = null;
      scene.refreshViewModel();
      scene.onKeyDown(makeKey(DIR_TO_KEY[sightAdj.dir]));
      expect(scene.runState?.pendingAltarId).toBe(sightFound.altar.id);

      cueSpy.mockClear();
      scene.handleAltarOfferChoice('offer');
      const sightEv = scene.runState!.lastEvents.find((e) => e.type === 'altar_resolved');
      expect(sightEv?.type === 'altar_resolved' && sightEv.effect === 'sight_reveal').toBe(true);
      expect(scene.currentVm.relicToast).toBeUndefined();
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
      expect(scene.altarBurst).not.toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('immediately persists run state on altar_entered and altar_resolved (critical run transition)', () => {
    const { state, altar } = findRunWithAltarKind('vitality_pact', 3300);
    const { positioned, dir } = positionAdjacentToAltar(state, altar);

    // Non-isolated boot (?altar=1 without explicit seed) enables persistRun
    activeEnv = installFakeEnv({ search: '?altar=1' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      handleAltarOfferChoice(choice: AltarChoice): void;
      refreshViewModel(): void;
      onKeyDown(ev: KeyboardEvent): void;
    };
    scene.create();
    try {
      scene.runState = positioned;
      scene.refreshViewModel();
      activeEnv.storage.clear();

      // Entering altar must persist immediately
      scene.onKeyDown(makeKey(DIR_TO_KEY[dir]));
      expect(scene.runState?.pendingAltarId).toBe(altar.id);
      const afterEnterLoad = loadRunSave(activeEnv.storageApi);
      expect(afterEnterLoad.status).toBe('ok');
      if (afterEnterLoad.status === 'ok') {
        expect(afterEnterLoad.data.state.pendingAltarId).toBe(altar.id);
      }

      // Resolving altar must persist immediately
      activeEnv.storage.clear();
      scene.handleAltarOfferChoice('offer');
      const afterOfferLoad = loadRunSave(activeEnv.storageApi);
      expect(afterOfferLoad.status).toBe('ok');
      if (afterOfferLoad.status === 'ok') {
        expect(afterOfferLoad.data.state.pendingAltarId).toBeUndefined();
        expect(afterOfferLoad.data.state.dungeon.altars?.find((a) => a.id === altar.id)?.used).toBe(
          true,
        );
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Task 3: Stage Blood-Pact Altar Landmark Ring, Spent State, Pass-C Layering & altarBurst
// =============================================================================

describe('R52-C Task 3: Stage Blood-Pact Altar Landmark, Spent Plinth, altarBurst & 1F-5F CVD Contrast', () => {
  it('draws unused pulsing violet/amber ring with inkDeep@0.82 backing, static reducedMotion ring, quiet spent plinth, fog gating, and player Pass-C layering', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261201&altar=1' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      playerGlideFrom: unknown;
      playerGlideTo: unknown;
      playerWallBump: unknown;
      shrineBurst: unknown;
      trapBurst: unknown;
      altarBurst: unknown;
      toggleMotionMode(): void;
      refreshViewModel(): void;
      drawAltarLandmark(
        ctx: CanvasRenderingContext2D,
        dungeon: DungeonFloor,
        metrics: { tileSize: number; originX: number; originY: number },
        animTime: number,
      ): void;
      renderExploreStage(
        ctx: CanvasRenderingContext2D,
        vm: UiViewModel,
        width: number,
        height: number,
      ): void;
    };
    scene.create();

    try {
      const baseDungeon = scene.runState!.dungeon;
      const metrics = { tileSize: 48, originX: 0, originY: 0 };
      const mkFloor = (altars: readonly AltarNode[], visible: boolean, explored: boolean): DungeonFloor => {
        const vis = new Array<boolean>(baseDungeon.width * baseDungeon.height).fill(false);
        const exp = new Array<boolean>(baseDungeon.width * baseDungeon.height).fill(false);
        for (const a of altars) {
          const idx = a.pos.y * baseDungeon.width + a.pos.x;
          vis[idx] = visible;
          exp[idx] = explored;
        }
        return { ...baseDungeon, visible: vis, explored: exp, altars };
      };

      const unusedAltar: AltarNode = {
        id: 'altar_f1_0',
        pos: { x: 2, y: 2 },
        kind: 'vitality_pact',
        used: false,
        hpCostPct: 20,
      };
      const usedAltar: AltarNode = {
        id: 'altar_f1_1',
        pos: { x: 3, y: 2 },
        kind: 'charge_pact',
        used: true,
        hpCostPct: 25,
      };

      // 1. Hidden (!visible && !explored) draws 0 calls
      const hiddenRec = createRecordingCanvas();
      scene.drawAltarLandmark(hiddenRec.ctx, mkFloor([unusedAltar], false, false), metrics, 0.5);
      expect(hiddenRec.drawCalls()).toBe(0);
      expect(hiddenRec.saveDepth()).toBe(0);

      // 2. Visible unused altar draws inkDeep@0.82 backing + weaknessViolet outer ring + amber inner ring
      const inkBacking = withAlpha(PALETTE.inkDeep, 0.82);
      const visUnusedT0 = createRecordingCanvas();
      const visUnusedT1 = createRecordingCanvas();
      scene.drawAltarLandmark(visUnusedT0.ctx, mkFloor([unusedAltar], true, true), metrics, 0.0);
      scene.drawAltarLandmark(visUnusedT1.ctx, mkFloor([unusedAltar], true, true), metrics, 0.6);

      expect(visUnusedT0.drawCalls()).toBeGreaterThanOrEqual(4);
      expect(visUnusedT0.saveDepth()).toBe(0);
      expect(visUnusedT0.saveCount()).toBe(visUnusedT0.restoreCount());
      expect(visUnusedT0.nonFinite).toEqual([]);
      expect(visUnusedT0.shadowBlurs).toEqual([]);
      expect(visUnusedT0.strokeStyles).toContain(inkBacking);
      // Verify pulsing violet outer ring changes across time in full motion
      expect(visUnusedT0.strokeStyles).not.toEqual(visUnusedT1.strokeStyles);
      expect(
        visUnusedT0.strokeStyles.some((s) => s.startsWith('rgba(183, 154, 232,')),
      ).toBe(true);
      expect(
        visUnusedT0.strokeStyles.some(
          (s) => s.startsWith('rgba(242, 197, 124,') || s.startsWith('rgba(226, 164, 79,'),
        ),
      ).toBe(true);

      // 3. Explored-in-fog unused altar draws cleanly with inkDeep@0.82 backing
      const expUnused = createRecordingCanvas();
      scene.drawAltarLandmark(expUnused.ctx, mkFloor([unusedAltar], false, true), metrics, 0.4);
      expect(expUnused.drawCalls()).toBeGreaterThanOrEqual(2);
      expect(expUnused.saveDepth()).toBe(0);
      expect(expUnused.nonFinite).toEqual([]);
      expect(expUnused.strokeStyles).toContain(inkBacking);

      // 4. Reduced motion keeps unused altar ring completely static across animTime
      scene.toggleMotionMode();
      const redT0 = createRecordingCanvas();
      const redT1 = createRecordingCanvas();
      scene.drawAltarLandmark(redT0.ctx, mkFloor([unusedAltar], true, true), metrics, 0.0);
      scene.drawAltarLandmark(redT1.ctx, mkFloor([unusedAltar], true, true), metrics, 0.6);
      expect(redT0.strokeStyles).toEqual(redT1.strokeStyles);
      expect(redT0.fillStyles).toEqual(redT1.fillStyles);
      expect(redT0.strokes.map((s) => s.arc?.r)).toEqual(redT1.strokes.map((s) => s.arc?.r));
      scene.toggleMotionMode(); // restore full motion

      // 5. Used (spent) altar draws quiet dimmed spent plinth indicator (distinct from unused violet ring)
      const visUsed = createRecordingCanvas();
      scene.drawAltarLandmark(visUsed.ctx, mkFloor([usedAltar], true, true), metrics, 0.5);
      expect(visUsed.drawCalls()).toBeGreaterThanOrEqual(4);
      expect(visUsed.saveDepth()).toBe(0);
      expect(visUsed.nonFinite).toEqual([]);
      expect(visUsed.shadowBlurs).toEqual([]);
      expect(visUsed.strokeStyles.some((s) => s.startsWith('rgba(143, 158, 184,'))).toBe(true);
      expect(visUsed.strokeStyles.some((s) => s.startsWith('rgba(183, 154, 232,'))).toBe(false);

      const expUsed = createRecordingCanvas();
      scene.drawAltarLandmark(expUsed.ctx, mkFloor([usedAltar], false, true), metrics, 0.5);
      expect(expUsed.drawCalls()).toBeGreaterThanOrEqual(4);
      expect(expUsed.saveDepth()).toBe(0);
      expect(expUsed.nonFinite).toEqual([]);

      // 5b. Malformed/null/out-of-bounds altar nodes never throw and keep balanced save/restore
      const malformedRec = createRecordingCanvas();
      const malformedFloor = {
        ...baseDungeon,
        altars: [
          null,
          undefined,
          { id: 'bad', pos: null },
          { id: 'oob', pos: { x: -1, y: 999 }, kind: 'vitality_pact', used: false, hpCostPct: 20 },
        ],
      } as unknown as DungeonFloor;
      expect(() =>
        scene.drawAltarLandmark(malformedRec.ctx, malformedFloor, metrics, 0.5),
      ).not.toThrow();
      expect(malformedRec.drawCalls()).toBe(0);
      expect(malformedRec.saveDepth()).toBe(0);

      // 6. Player token resting on an altar tile is deferred to Pass C (drawn strictly AFTER drawAltarLandmark)
      const baseState = scene.runState!;
      const pPos = baseState.dungeon.playerPos;
      const pIdx = pPos.y * baseState.dungeon.width + pPos.x;
      const vis = [...baseState.dungeon.visible];
      const exp = [...baseState.dungeon.explored];
      vis[pIdx] = true;
      exp[pIdx] = true;
      scene.runState = {
        ...baseState,
        dungeon: {
          ...baseState.dungeon,
          visible: vis,
          explored: exp,
          encounters: [],
          shrines: [],
          sanctuaries: [],
          vaults: [],
          traps: [],
          altars: [
            {
              id: 'altar_under_player',
              pos: { x: pPos.x, y: pPos.y },
              kind: 'vitality_pact',
              used: true,
              hpCostPct: 20,
            },
          ],
        },
      };
      scene.playerGlideFrom = null;
      scene.playerGlideTo = null;
      scene.playerWallBump = null;
      scene.shrineBurst = null;
      scene.trapBurst = null;
      scene.altarBurst = null;
      scene.refreshViewModel();

      const stageRec = createRecordingCanvas();
      let drawsAtAltarEnd = -1;
      const origDrawAltar = scene.drawAltarLandmark.bind(scene);
      scene.drawAltarLandmark = (ctx, dungeon, m, t) => {
        origDrawAltar(ctx, dungeon, m, t);
        drawsAtAltarEnd = stageRec.drawCalls();
      };
      scene.renderExploreStage(stageRec.ctx, scene.currentVm, 1280, 720);
      expect(drawsAtAltarEnd).toBeGreaterThan(0);
      expect(stageRec.drawCalls()).toBeGreaterThan(drawsAtAltarEnd);
      expect(stageRec.saveDepth()).toBe(0);
      expect(stageRec.nonFinite).toEqual([]);
    } finally {
      scene.dispose();
    }
  });

  it('renders altarBurst with inkDeep@0.92 halo backing, decays in update(), suppresses in reducedMotion, and resets on launchHubRun() & shutdown/dispose()', () => {
    const { seed, state, altar } = findRunWithAltarKind('vitality_pact', 3200);
    const { positioned, dir } = positionAdjacentToAltar(state, altar);

    activeEnv = installFakeEnv({ search: `?new=1&seed=${seed}&altar=1` });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      altarBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
      handleAltarOfferChoice(choice: AltarChoice): void;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
      toggleMotionMode(): void;
      refreshViewModel(): void;
      onKeyDown(ev: KeyboardEvent): void;
      update(time: number, delta: number): void;
      renderExploreStage(
        ctx: CanvasRenderingContext2D,
        vm: UiViewModel,
        width: number,
        height: number,
      ): void;
    };
    scene.create();

    try {
      // 1. Trigger altarBurst via real offer resolution in full motion
      scene.runState = positioned;
      scene.refreshViewModel();
      scene.onKeyDown(makeKey(DIR_TO_KEY[dir]));
      scene.handleAltarOfferChoice('offer');

      expect(scene.altarBurst).not.toBeNull();
      expect(scene.altarBurst?.elapsedSec).toBe(0);

      // Render frame at elapsedSec = 0 -> must draw inkDeep@0.92 halo backing + violet/amber burst rings
      const burstRec = createRecordingCanvas();
      scene.renderExploreStage(burstRec.ctx, scene.currentVm, 1280, 720);
      expect(burstRec.saveDepth()).toBe(0);
      expect(burstRec.nonFinite).toEqual([]);
      expect(burstRec.shadowBlurs).toEqual([]);
      expect(burstRec.strokeStyles).toContain(withAlpha(PALETTE.inkDeep, 0.92));

      // Decays cleanly in update() until null
      for (let i = 0; i < 25; i += 1) {
        scene.update(1000 + i * 30, 30);
      }
      expect(scene.altarBurst).toBeNull();

      // 2. Suppressed cleanly under reducedMotion (toggling clears active burst & offering does not spawn one)
      scene.altarBurst = { x: altar.pos.x, y: altar.pos.y, elapsedSec: 0.05, durationSec: 0.5 };
      scene.toggleMotionMode();
      expect(scene.altarBurst).toBeNull();

      scene.runState = positioned;
      scene.refreshViewModel();
      scene.onKeyDown(makeKey(DIR_TO_KEY[dir]));
      scene.handleAltarOfferChoice('offer');
      expect(scene.altarBurst).toBeNull();

      // 3. Reset cleanly on floor descent & launchHubRun()
      scene.toggleMotionMode(); // back to full motion
      scene.altarBurst = { x: 2, y: 2, elapsedSec: 0.1, durationSec: 0.5 };
      scene.runState = {
        ...scene.runState!,
        dungeon: {
          ...scene.runState!.dungeon,
          playerPos: { ...scene.runState!.dungeon.stairsPos },
          stairsUnlocked: true,
        },
      };
      scene.onKeyDown(makeKey('KeyE'));
      expect(scene.runState?.floor).toBe(2);
      expect(scene.altarBurst).toBeNull();

      scene.altarBurst = { x: 2, y: 2, elapsedSec: 0.1, durationSec: 0.5 };
      scene.launchHubRun({ ensureMeta: false, seedOverride: seed + 1 });
      expect(scene.altarBurst).toBeNull();

      // 4. Reset cleanly on dispose() / handleSceneShutdown()
      scene.altarBurst = { x: 2, y: 2, elapsedSec: 0.1, durationSec: 0.5 };
      expect(scene.altarBurst).not.toBeNull();
    } finally {
      scene.dispose();
    }
    expect(scene.altarBurst).toBeNull();
  });

  it('meets WCAG AA CVD contrast (>= 3.5:1 active violet/amber over inkDeep@0.82, >= 3.8:1 spent plinth) across Normal, Protanopia & Deuteranopia on ALL 1F-5F floors', () => {
    const floorNumbers: readonly FloorNumber[] = [1, 2, 3, 4, 5];

    for (const floorNum of floorNumbers) {
      const palette = FLOOR_THEMES[floorNum].palette;
      const surfaces = [palette.floorBase, palette.floorWash] as const;

      for (const bg of surfaces) {
        const inkBackdrop = compositeHexOverBg(PALETTE.inkDeep, bg, 0.82);

        // Active altar rings (weaknessViolet & amberBright/amberPrimary) over inkDeep@0.82 >= 3.5:1
        for (const [fg, alpha] of [
          [PALETTE.weaknessViolet, 0.78],
          [PALETTE.weaknessViolet, 0.98],
          [PALETTE.amberBright, 0.84],
          [PALETTE.amberPrimary, 0.78],
        ] as const) {
          const comp = compositeHexOverBg(fg, inkBackdrop, alpha);
          expect(contrastRatio(comp, inkBackdrop), `Normal F${floorNum} ${fg}@${alpha}`).toBeGreaterThanOrEqual(3.5);
          expect(
            contrastRatio(simulateCvdHex(comp, 'protanopia'), simulateCvdHex(inkBackdrop, 'protanopia')),
            `Protanopia F${floorNum} ${fg}@${alpha}`,
          ).toBeGreaterThanOrEqual(3.5);
          expect(
            contrastRatio(simulateCvdHex(comp, 'deuteranopia'), simulateCvdHex(inkBackdrop, 'deuteranopia')),
            `Deuteranopia F${floorNum} ${fg}@${alpha}`,
          ).toBeGreaterThanOrEqual(3.5);
        }

        // Spent altar plinth rings & pips (textMuted@0.84/0.76/0.88/0.80 over inkDeep@0.82/0.88) >= 3.8:1
        for (const [alpha, backingAlpha] of [
          [0.84, 0.82],
          [0.76, 0.82],
          [0.88, 0.88],
          [0.8, 0.88],
        ] as const) {
          const spentBackdrop = compositeHexOverBg(PALETTE.inkDeep, bg, backingAlpha);
          const comp = compositeHexOverBg(PALETTE.textMuted, spentBackdrop, alpha);
          expect(
            contrastRatio(comp, spentBackdrop),
            `Normal F${floorNum} spent textMuted@${alpha}`,
          ).toBeGreaterThanOrEqual(3.8);
          expect(
            contrastRatio(simulateCvdHex(comp, 'protanopia'), simulateCvdHex(spentBackdrop, 'protanopia')),
            `Protanopia F${floorNum} spent textMuted@${alpha}`,
          ).toBeGreaterThanOrEqual(3.8);
          expect(
            contrastRatio(simulateCvdHex(comp, 'deuteranopia'), simulateCvdHex(spentBackdrop, 'deuteranopia')),
            `Deuteranopia F${floorNum} spent textMuted@${alpha}`,
          ).toBeGreaterThanOrEqual(3.8);
        }
      }
    }
  });

  it('enforces zero per-frame rgba() template allocs in altar stage rendering, mounts altarOfferModal end-to-end, and passes all redlines', () => {
    const scenePath = path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts');
    const sceneSrc = fs.readFileSync(scenePath, 'utf8');
    const testSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/r52-altar-scene-optin-and-stage.test.ts'),
      'utf8',
    );

    // R52-Integration: ExploreScene mounts altarOfferModal directly
    expect(sceneSrc).toMatch(/from\s+['"]\.\.\/ui\/altarOfferModal['"]/);
    expect(sceneSrc).toContain('mountAltarOfferModal');

    // Zero per-frame rgba() template allocations inside drawAltarLandmark & Pass C5 altarBurst
    const altarDrawStart = sceneSrc.indexOf('private drawAltarLandmark(');
    expect(altarDrawStart).toBeGreaterThan(-1);
    const altarDrawEnd = sceneSrc.indexOf('\n  private ', altarDrawStart + 1);
    const altarDrawBody = sceneSrc.slice(altarDrawStart, altarDrawEnd);
    expect(altarDrawBody).not.toMatch(/rgba\(/);

    const altarBurstStart = sceneSrc.indexOf('if (!this.reducedMotion && this.altarBurst !== null)');
    expect(altarBurstStart).toBeGreaterThan(-1);
    const altarBurstEnd = sceneSrc.indexOf('// Pass D:', altarBurstStart);
    const altarBurstBody = sceneSrc.slice(altarBurstStart, altarBurstEnd);
    expect(altarBurstBody).not.toMatch(/rgba\(/);

    // Standard static redlines on ExploreScene.ts + forbidden-term check on test file
    expect(findForbiddenTerm(sceneSrc), 'Forbidden term in src/scenes/ExploreScene.ts').toBeNull();
    expect(
      findForbiddenTerm(testSrc),
      'Forbidden term in tests/r52-altar-scene-optin-and-stage.test.ts',
    ).toBeNull();
    expect(sceneSrc, 'non-deterministic rng in ExploreScene.ts').not.toContain('Math.' + 'random');
    expect(sceneSrc, 'pure white/black hex in ExploreScene.ts').not.toMatch(
      /#(?:fff|ffffff|000|000000)\b/i,
    );
    expect(sceneSrc, 'forbidden canvas blur in ExploreScene.ts').not.toContain('shadow' + 'Blur');
    expect(sceneSrc, 'western star glyph in ExploreScene.ts').not.toContain('\u2605');

    // R52-Audit P2 #4 & #5: consistent ❖ 血契古坛 prompt copy and .trim() guards on pendingAltarId
    expect(sceneSrc).toContain('❖ 已立于血契古坛旁 · 按 [E] 或 [Enter] 启坛立契');
    expect(sceneSrc).not.toContain('◆ 已立于血契祭坛旁');
    expect(sceneSrc).toContain('this.runState.pendingAltarId.trim().length > 0');
    expect(sceneSrc).toContain('nextState.pendingAltarId.trim().length > 0');
  });
});
