import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserTexturesState = {
  exists: false,
  nextCtx: null as CanvasRenderingContext2D | null,
};

interface MockInputListener {
  readonly event: string;
  readonly fn: (...args: unknown[]) => void;
}

const mockInputListeners: MockInputListener[] = [];
const mockCanvasStyle: { cursor: string } = { cursor: '' };
const mockCanvasObj = {
  style: mockCanvasStyle,
  parentElement: null as unknown,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 }),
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
        on: (event: string, fn: (...args: unknown[]) => void) => {
          mockInputListeners.push({ event, fn });
        },
        off: (event: string, fn: (...args: unknown[]) => void) => {
          for (let i = mockInputListeners.length - 1; i >= 0; i -= 1) {
            const entry = mockInputListeners[i];
            if (entry && entry.event === event && entry.fn === fn) {
              mockInputListeners.splice(i, 1);
            }
          }
        },
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: mockCanvasObj };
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
import { VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import {
  disposeTileCaches,
  drawDungeonViewport,
  type DungeonRenderView,
} from '../src/render/tiles';
import {
  createDefaultMetaProgress,
  loadRunSave,
  saveMetaProgress,
  saveRunState,
} from '../src/save/storage';
import * as ExploreSceneModule from '../src/scenes/ExploreScene';
import { buildStageDungeonView, ExploreScene } from '../src/scenes/ExploreScene';
import { updateFloorVisibility } from '../src/sim/dungeon';
import {
  createRun,
  stateHash,
  type DungeonFloor,
  type Point,
  type RelicInstance,
  type Room,
  type RunState,
  type SecretRoomKind,
  type SecretRoomNode,
  type SimEvent,
  type TileKind,
} from '../src/sim/index';
import { evaluateRelicSynergies } from '../src/sim/battle/relicSynergy';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { DungeonView, RelicToastView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Geometry-Aware Canvas2D Recording Spy & Headless DOM Harness
// =============================================================================

interface SpyCommand {
  readonly op: string;
  readonly detail: string;
}

interface GeometrySpyHandle {
  readonly ctx: CanvasRenderingContext2D;
  readonly commands: SpyCommand[];
  readonly translates: Array<{ readonly x: number; readonly y: number }>;
  readonly styles: string[];
  readonly texts: string[];
  readonly nonFinite: string[];
  readonly counts: {
    stroke: number;
    fill: number;
    fillRect: number;
    strokeRect: number;
    clearRect: number;
    drawImage: number;
  };
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function createGeometrySpyCtx(): GeometrySpyHandle {
  const commands: SpyCommand[] = [];
  const translates: Array<{ readonly x: number; readonly y: number }> = [];
  const styles: string[] = [];
  const texts: string[] = [];
  const nonFinite: string[] = [];
  const counts = {
    stroke: 0,
    fill: 0,
    fillRect: 0,
    strokeRect: 0,
    clearRect: 0,
    drawImage: 0,
  };

  interface Frame {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    globalAlpha: number;
    tx: number;
    ty: number;
    sx: number;
    sy: number;
  }

  const stack: Frame[] = [];
  let saveDepth = 0;
  let fillStyle: unknown = '#000000';
  let strokeStyle: unknown = '#000000';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let miterLimit = 10;
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let lineDash: number[] = [];
  let tx = 0;
  let ty = 0;
  let sx = 1;
  let sy = 1;

  const check = (op: string, vals: readonly number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${op}:${String(v)}`);
    }
  };
  const fmtStyle = (s: unknown): string => {
    if (typeof s === 'string') return s;
    if (s !== null && typeof s === 'object' && '__gradKey' in s) {
      return String((s as { readonly __gradKey: string }).__gradKey);
    }
    return 'obj';
  };

  const ctx = {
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
      check('lineWidth', [v]);
      lineWidth = v;
    },
    get lineCap(): CanvasLineCap {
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
    get miterLimit(): number {
      return miterLimit;
    },
    set miterLimit(v: number) {
      miterLimit = v;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      check('globalAlpha', [v]);
      globalAlpha = v;
    },
    get globalCompositeOperation(): string {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save(): void {
      saveDepth += 1;
      stack.push({
        fillStyle,
        strokeStyle,
        lineWidth,
        lineCap,
        lineJoin,
        globalAlpha,
        tx,
        ty,
        sx,
        sy,
      });
      commands.push({ op: 'save', detail: '' });
    },
    restore(): void {
      saveDepth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        globalAlpha = prev.globalAlpha;
        tx = prev.tx;
        ty = prev.ty;
        sx = prev.sx;
        sy = prev.sy;
      }
      commands.push({ op: 'restore', detail: '' });
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
      check('setTransform', [a, b, c, d, e, f]);
      sx = a;
      sy = d;
      tx = e;
      ty = f;
    },
    translate(x: number, y: number): void {
      check('translate', [x, y]);
      tx += x * sx;
      ty += y * sy;
      translates.push({ x, y });
      commands.push({ op: 'translate', detail: `${Math.round(x * 100)},${Math.round(y * 100)}` });
    },
    scale(x: number, y: number): void {
      check('scale', [x, y]);
      sx *= x;
      sy *= y;
      commands.push({ op: 'scale', detail: `${Math.round(x * 1000)},${Math.round(y * 1000)}` });
    },
    rotate(a: number): void {
      check('rotate', [a]);
    },
    setLineDash(segments: number[]): void {
      lineDash = Array.isArray(segments) ? [...segments] : [];
    },
    getLineDash(): number[] {
      return [...lineDash];
    },
    beginPath(): void {
      commands.push({ op: 'beginPath', detail: '' });
    },
    closePath(): void {
      commands.push({ op: 'closePath', detail: '' });
    },
    moveTo(x: number, y: number): void {
      check('moveTo', [x, y]);
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      commands.push({ op: 'moveTo', detail: `${Math.round(wx * 100)},${Math.round(wy * 100)}` });
    },
    lineTo(x: number, y: number): void {
      check('lineTo', [x, y]);
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      commands.push({ op: 'lineTo', detail: `${Math.round(wx * 100)},${Math.round(wy * 100)}` });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      check('qCurve', [cpx, cpy, x, y]);
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      commands.push({ op: 'qCurve', detail: `${Math.round(wx * 100)},${Math.round(wy * 100)}` });
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number): void {
      check('bCurve', [cp1x, cp1y, cp2x, cp2y, x, y]);
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      commands.push({ op: 'bCurve', detail: `${Math.round(wx * 100)},${Math.round(wy * 100)}` });
    },
    rect(x: number, y: number, w: number, h: number): void {
      check('rect', [x, y, w, h]);
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      commands.push({
        op: 'rect',
        detail: `${Math.round(wx * 100)},${Math.round(wy * 100)},${Math.round(w * sx * 100)},${Math.round(h * sy * 100)}`,
      });
    },
    arc(x: number, y: number, r: number, s: number, e: number): void {
      check('arc', [x, y, r, s, e]);
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      commands.push({
        op: 'arc',
        detail: `${Math.round(wx * 100)},${Math.round(wy * 100)},${Math.round(r * sx * 100)}`,
      });
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number): void {
      check('ellipse', [x, y, rx, ry, rot, s, e]);
    },
    clip(): void {
      commands.push({ op: 'clip', detail: '' });
    },
    fill(): void {
      counts.fill += 1;
      const st = fmtStyle(fillStyle);
      styles.push(st);
      commands.push({ op: 'fill', detail: `${st}:${Math.round(globalAlpha * 1000)}` });
    },
    stroke(): void {
      counts.stroke += 1;
      const st = fmtStyle(strokeStyle);
      styles.push(st);
      commands.push({
        op: 'stroke',
        detail: `${st}:${Math.round(lineWidth * 100)}:${lineCap}:${lineJoin}:${Math.round(globalAlpha * 1000)}`,
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      check('fillRect', [x, y, w, h]);
      counts.fillRect += 1;
      const st = fmtStyle(fillStyle);
      styles.push(st);
      const wx = tx + x * sx;
      const wy = ty + y * sy;
      commands.push({
        op: 'fillRect',
        detail: `${Math.round(wx * 100)},${Math.round(wy * 100)},${Math.round(w * sx * 100)},${Math.round(h * sy * 100)}:${st}:${Math.round(globalAlpha * 1000)}`,
      });
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      check('strokeRect', [x, y, w, h]);
      counts.strokeRect += 1;
      const st = fmtStyle(strokeStyle);
      styles.push(st);
      commands.push({ op: 'strokeRect', detail: `${st}:${Math.round(lineWidth * 100)}` });
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      check('clearRect', [x, y, w, h]);
      counts.clearRect += 1;
      commands.push({
        op: 'clearRect',
        detail: `${Math.round(x * 100)},${Math.round(y * 100)},${Math.round(w * 100)},${Math.round(h * 100)}`,
      });
    },
    drawImage(...args: unknown[]): void {
      counts.drawImage += 1;
      const nums = args.slice(1).filter((v): v is number => typeof v === 'number');
      check('drawImage', nums);
      commands.push({ op: 'drawImage', detail: nums.map((n) => Math.round(n * 100)).join(',') });
    },
    fillText(t: string, x: number, y: number): void {
      check('fillText', [x, y]);
      texts.push(String(t));
    },
    strokeText(t: string, x: number, y: number): void {
      check('strokeText', [x, y]);
      texts.push(String(t));
    },
    measureText(t: string): { width: number } {
      return { width: t.length * 8 };
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      check('linearGrad', [x0, y0, x1, y1]);
      const stops: string[] = [];
      return {
        get __gradKey() {
          return `lg(${Math.round(x0)},${Math.round(y0)},${Math.round(x1)},${Math.round(y1)}|${stops.join(',')})`;
        },
        addColorStop(offset: number, color: string) {
          stops.push(`${Math.round(offset * 100)}:${color}`);
        },
      };
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      check('radialGrad', [x0, y0, r0, x1, y1, r1]);
      const stops: string[] = [];
      return {
        get __gradKey() {
          return `rg(${Math.round(r0)},${Math.round(r1)}|${stops.join(',')})`;
        },
        addColorStop(offset: number, color: string) {
          stops.push(`${Math.round(offset * 100)}:${color}`);
        },
      };
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    commands,
    translates,
    styles,
    texts,
    nonFinite,
    counts,
    getSaveDepth: () => saveDepth,
    reset() {
      commands.length = 0;
      translates.length = 0;
      styles.length = 0;
      texts.length = 0;
      nonFinite.length = 0;
      counts.stroke = 0;
      counts.fill = 0;
      counts.fillRect = 0;
      counts.strokeRect = 0;
      counts.clearRect = 0;
      counts.drawImage = 0;
    },
  };
}

function extractTileClipBlock(
  commands: readonly SpyCommand[],
  tx: number,
  ty: number,
  size: number,
): string[] {
  // Match drawDungeonTile's clip block for (tx, ty, size), skipping tryIncrementalStaticPatch's
  // outer dirty-region wrapper (which immediately follows clip with clearRect).
  const targetRect = `${Math.round(tx * 100)},${Math.round(ty * 100)},${Math.round(size * 100)},${Math.round(size * 100)}`;
  let startIdx = -1;
  for (let i = 0; i < commands.length - 1; i += 1) {
    if (
      commands[i]?.op === 'rect' &&
      commands[i]?.detail === targetRect &&
      commands[i + 1]?.op === 'clip' &&
      commands[i + 2]?.op !== 'clearRect'
    ) {
      startIdx = i;
      break;
    }
  }
  if (startIdx < 0) return [];
  const out: string[] = [];
  let depth = 0;
  for (let i = Math.max(0, startIdx - 2); i < commands.length; i += 1) {
    const cmd = commands[i]!;
    if (cmd.op === 'save') depth += 1;
    out.push(`${cmd.op}:${cmd.detail}`);
    if (cmd.op === 'restore') {
      depth -= 1;
      if (depth <= 0 && i > startIdx) break;
    }
  }
  return out;
}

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
  public canvasSpy: GeometrySpyHandle | null = null;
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
    if (this.canvasSpy === null) {
      this.canvasSpy = createGeometrySpyCtx();
    }
    return this.canvasSpy.ctx;
  }
}

interface InstalledEnv {
  readonly host: FakeElement;
  readonly storage: Map<string, string>;
  readonly storageApi: Storage;
  readonly windowListeners: ListenerEntry[];
  readonly documentListeners: ListenerEntry[];
  readonly createdCanvases: FakeElement[];
  readonly findStaticDungeonCanvas: () => FakeElement | undefined;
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
  mockInputListeners.length = 0;
  mockCanvasStyle.cursor = '';

  const host = new FakeElement('div');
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
  const documentListeners: ListenerEntry[] = [];
  const createdCanvases: FakeElement[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    visibilityState: 'visible',
    body: host,
    createElement: (tag: string) => {
      const el = new FakeElement(tag);
      if (tag.toLowerCase() === 'canvas') {
        createdCanvases.push(el);
      }
      return el;
    },
    getElementById: () => null,
    addEventListener: (type: string, listener: (ev: unknown) => void, capture = false) => {
      documentListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener: (type: string, listener: (ev: unknown) => void, capture = false) => {
      const idx = documentListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) documentListeners.splice(idx, 1);
    },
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
    documentListeners,
    createdCanvases,
    findStaticDungeonCanvas() {
      return createdCanvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height);
    },
    restore() {
      activeDoc = null;
      phaserTexturesState.exists = false;
      phaserTexturesState.nextCtx = null;
      mockInputListeners.length = 0;
      mockCanvasStyle.cursor = '';
      for (const key of DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

// =============================================================================
// Controlled Secret Room Fixture Builders
// =============================================================================

/**
 * 10x9 floor with an isolated 2x3 secret chamber behind crackedWallPos (4, 2)
 * and interior reward anchor pos (6, 2).
 */
function buildControlledSecretFloor(options?: {
  readonly kind?: SecretRoomKind;
  readonly playerPos?: Point;
  readonly revealed?: boolean;
  readonly claimed?: boolean;
  readonly floorIndex?: number;
  readonly extraSecretRooms?: readonly SecretRoomNode[];
}): DungeonFloor {
  const revealed = options?.revealed === true;
  const rows = [
    '##########',
    '#...#..###',
    revealed ? '#......###' : '#...#..###',
    '#...#..###',
    '##,#######',
    '#...######',
    '#...######',
    '#..>######',
    '##########',
  ];
  const height = rows.length;
  const width = rows[0]!.length;
  const tiles: TileKind[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const ch = rows[y]![x];
      if (ch === '#') tiles.push('wall');
      else if (ch === ',') tiles.push('corridor');
      else if (ch === '>') tiles.push('stairs_down');
      else tiles.push('floor');
    }
  }
  const rooms: readonly Room[] = [
    { id: 0, x: 1, y: 1, width: 3, height: 3, center: { x: 2, y: 2 }, kind: 'spawn' },
    { id: 1, x: 1, y: 5, width: 3, height: 3, center: { x: 2, y: 6 }, kind: 'stairs' },
  ];
  const mainSecret: SecretRoomNode = {
    id: 'secret_f1_01',
    crackedWallPos: { x: 4, y: 2 },
    pos: { x: 6, y: 2 },
    chamberTiles: [
      { x: 5, y: 1 },
      { x: 6, y: 1 },
      { x: 5, y: 2 },
      { x: 6, y: 2 },
      { x: 5, y: 3 },
      { x: 6, y: 3 },
    ],
    kind: options?.kind ?? 'relic_cache',
    revealed,
    claimed: options?.claimed === true,
  };
  const total = width * height;
  return updateFloorVisibility({
    width,
    height,
    floorIndex: options?.floorIndex ?? 1,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms,
    playerPos: options?.playerPos ?? { x: 3, y: 2 },
    stairsPos: { x: 3, y: 7 },
    encounters: [],
    shrines: [],
    secretRooms:
      options?.extraSecretRooms !== undefined
        ? [mainSecret, ...options.extraSecretRooms]
        : [mainSecret],
    visionRadius: 7,
    visible: new Array<boolean>(total).fill(false),
    explored: new Array<boolean>(total).fill(false),
  });
}

function buildControlledSecretRunState(options?: {
  readonly seed?: number;
  readonly kind?: SecretRoomKind;
  readonly playerPos?: Point;
  readonly revealed?: boolean;
  readonly claimed?: boolean;
  readonly floorHostility?: number;
  readonly damageParty?: boolean;
  readonly relics?: readonly RelicInstance[];
  readonly relicSynergyMode?: boolean;
  readonly secretRoomMode?: boolean;
}): RunState {
  const base = createRun(options?.seed ?? 20261201, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    ...(options?.secretRoomMode !== undefined
      ? options.secretRoomMode
        ? { secretRoomMode: true }
        : {}
      : { secretRoomMode: true }),
    ...(options?.relicSynergyMode ? { relicSynergyMode: true } : {}),
  });
  const dungeon = buildControlledSecretFloor({
    kind: options?.kind,
    playerPos: options?.playerPos,
    revealed: options?.revealed,
    claimed: options?.claimed,
  });
  const members = options?.damageParty
    ? base.party.members.map((m) => ({ ...m, hp: Math.max(1, Math.floor(m.maxHp * 0.5)), charge: 0 }))
    : base.party.members;
  return {
    ...base,
    floorHostility: options?.floorHostility ?? base.floorHostility,
    dungeon,
    party: { ...base.party, members },
    relics: options?.relics ?? base.relics,
  };
}

function computeTileCenterInViewport(
  dungeon: { readonly width: number; readonly height: number; readonly playerX: number; readonly playerY: number },
  tileX: number,
  tileY: number,
): { readonly x: number; readonly y: number; readonly tileSize: number; readonly originX: number; readonly originY: number } {
  const rawTileSize = Math.floor(
    Math.min((VIEWPORT.width * 0.72) / dungeon.width, (VIEWPORT.height * 0.76) / dungeon.height),
  );
  const tileSize = Math.max(48, Math.min(64, rawTileSize));
  const originX = Math.round(VIEWPORT.width * 0.5 - (dungeon.playerX + 0.5) * tileSize);
  const originY = Math.round(VIEWPORT.height * 0.5 - (dungeon.playerY + 0.5) * tileSize);
  return {
    x: originX + (tileX + 0.5) * tileSize,
    y: originY + (tileY + 0.5) * tileSize,
    tileSize,
    originX,
    originY,
  };
}

function findWhisperBar(host: FakeElement): FakeElement | undefined {
  return host.findAll((el) => el.classList.contains('nc-whisper-bar'))[0];
}

function findSynergyCompatEl(host: FakeElement): FakeElement | undefined {
  return host.findAll((el) => el.classList.contains('nc-relic-synergy-hud'))[0];
}

afterEach(() => {
  vi.restoreAllMocks();
  disposeTileCaches();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. Query Flag Parser & ExploreScene Lifecycle Wiring (Zero Default Drift)
// =============================================================================

describe('SecretRoom Scene Wiring: parseSecretRoomModeQuery & Lifecycle', () => {
  it('exports parseSecretRoomModeQuery accepting secret / secretRoom / secretRoomMode case-insensitively, rejecting non-1/true, ignoring hash & non-string', () => {
    const parseSecretRoomModeQuery = (
      ExploreSceneModule as { parseSecretRoomModeQuery?: (search: unknown) => boolean }
    ).parseSecretRoomModeQuery;
    expect(typeof parseSecretRoomModeQuery).toBe('function');

    // Falsy / default / malformed / hash-only inputs
    expect(parseSecretRoomModeQuery!('')).toBe(false);
    expect(parseSecretRoomModeQuery!('?seed=3')).toBe(false);
    expect(parseSecretRoomModeQuery!('?new=1&seed=3')).toBe(false);
    expect(parseSecretRoomModeQuery!('?secret=0')).toBe(false);
    expect(parseSecretRoomModeQuery!('?secret=false')).toBe(false);
    expect(parseSecretRoomModeQuery!('?secret=yes')).toBe(false);
    expect(parseSecretRoomModeQuery!('?secretRoom=0')).toBe(false);
    expect(parseSecretRoomModeQuery!('?secretRoom=false')).toBe(false);
    expect(parseSecretRoomModeQuery!('?secretRoomMode=0')).toBe(false);
    expect(parseSecretRoomModeQuery!('?secretRoomMode=false')).toBe(false);
    expect(parseSecretRoomModeQuery!('?seed=3#secret=1')).toBe(false);
    expect(parseSecretRoomModeQuery!('?seed=3#secretRoom=true')).toBe(false);
    expect(parseSecretRoomModeQuery!('?seed=3#secretRoomMode=1')).toBe(false);
    expect(parseSecretRoomModeQuery!(null)).toBe(false);
    expect(parseSecretRoomModeQuery!(undefined)).toBe(false);
    expect(parseSecretRoomModeQuery!(123)).toBe(false);
    expect(parseSecretRoomModeQuery!({})).toBe(false);

    // Truthy aliases (case-insensitive)
    expect(parseSecretRoomModeQuery!('?secret=1')).toBe(true);
    expect(parseSecretRoomModeQuery!('?secret=true')).toBe(true);
    expect(parseSecretRoomModeQuery!('?SECRET=1')).toBe(true);
    expect(parseSecretRoomModeQuery!('?SECRET=TRUE')).toBe(true);
    expect(parseSecretRoomModeQuery!('?secretRoom=1')).toBe(true);
    expect(parseSecretRoomModeQuery!('?secretroom=true')).toBe(true);
    expect(parseSecretRoomModeQuery!('?SECRETROOM=TRUE')).toBe(true);
    expect(parseSecretRoomModeQuery!('?secretRoomMode=1')).toBe(true);
    expect(parseSecretRoomModeQuery!('?secretroommode=true')).toBe(true);
    expect(parseSecretRoomModeQuery!('?SECRETROOMMODE=1')).toBe(true);
    expect(parseSecretRoomModeQuery!('?new=1&seed=7&secretRoom=1#anchor')).toBe(true);
    expect(parseSecretRoomModeQuery!('secretRoomMode=true#hash')).toBe(true);
  });

  it('enables secretRoomMode on default 11-mode URL, omits on ?legacy=1 & ?secretRoom=0 (incl. restarts), disables in preview mode, and works on ?secretRoom=1 (direct + hub loadout)', () => {
    // 1. Default bare URL -> enables all 11 mature modes including secretRoomMode: true
    activeEnv = installFakeEnv({ search: '?new=1&seed=3' });
    const defaultScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      secretRoomModeEnabled?: boolean;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    defaultScene.create();
    try {
      expect(defaultScene.secretRoomModeEnabled).toBe(true);
      expect(defaultScene.runState?.secretRoomMode).toBe(true);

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

      // Restart from default URL keeps secretRoomMode: true
      defaultScene.launchHubRun({ ensureMeta: false, seedOverride: 99 });
      expect(defaultScene.runState?.secretRoomMode).toBe(true);
    } finally {
      defaultScene.dispose();
    }
    activeEnv.restore();

    // 1b. ?legacy=1 -> secretRoomMode strictly omitted on boot & restart, but preserves resumed secretRoomMode: true
    activeEnv = installFakeEnv({ search: '?legacy=1&new=1&seed=3' });
    const legacyScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      secretRoomModeEnabled?: boolean;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    legacyScene.create();
    try {
      expect(legacyScene.secretRoomModeEnabled).toBe(false);
      expect('secretRoomMode' in legacyScene.runState!).toBe(false);
      expect('secretRooms' in legacyScene.runState!.dungeon).toBe(false);

      legacyScene.launchHubRun({ ensureMeta: false, seedOverride: 99 });
      expect('secretRoomMode' in legacyScene.runState!).toBe(false);
      expect('secretRooms' in legacyScene.runState!.dungeon).toBe(false);

      // Resumed run that had secretRoomMode: true preserves it across launchHubRun restart under ?legacy=1
      legacyScene.runState = { ...legacyScene.runState!, secretRoomMode: true };
      legacyScene.launchHubRun({ ensureMeta: false, seedOverride: 101 });
      expect(legacyScene.runState!.secretRoomMode).toBe(true);
    } finally {
      legacyScene.dispose();
    }
    activeEnv.restore();

    // 1c. Explicit ?secretRoom=0 disables secretRoomMode on boot AND even on restart from a resumed run that had it ON
    activeEnv = installFakeEnv({ search: '?new=1&seed=3&secretRoom=0' });
    const optOutScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      secretRoomModeEnabled?: boolean;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    optOutScene.create();
    try {
      expect(optOutScene.secretRoomModeEnabled).toBe(false);
      expect('secretRoomMode' in optOutScene.runState!).toBe(false);
      expect('secretRooms' in optOutScene.runState!.dungeon).toBe(false);

      optOutScene.runState = { ...optOutScene.runState!, secretRoomMode: true };
      optOutScene.launchHubRun({ ensureMeta: false, seedOverride: 102 });
      expect('secretRoomMode' in optOutScene.runState!).toBe(false);
      expect('secretRooms' in optOutScene.runState!.dungeon).toBe(false);
    } finally {
      optOutScene.dispose();
    }
    activeEnv.restore();

    // 2. Preview mode strictly disables secretRoomMode even when ?secretRoom=1 is present
    activeEnv = installFakeEnv({ search: '?preview=dungeon&secretRoom=1&secret=1' });
    const previewScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      secretRoomModeEnabled?: boolean;
      dispose(): void;
    };
    try {
      expect(previewScene.secretRoomModeEnabled).toBe(false);
    } finally {
      previewScene.dispose();
    }
    activeEnv.restore();

    // 3. Direct ?secretRoom=1 boot enables secretRoomMode, passes strict save/load, and preserves across restarts
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261201&secretRoom=1' });
    const liveScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      secretRoomModeEnabled?: boolean;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    liveScene.create();
    try {
      expect(liveScene.secretRoomModeEnabled).toBe(true);
      expect(liveScene.runState?.secretRoomMode).toBe(true);

      const saveRes = saveRunState(liveScene.runState!, activeEnv.storageApi);
      expect(saveRes.ok).toBe(true);
      const loadRes = loadRunSave(activeEnv.storageApi);
      expect(loadRes.status).toBe('ok');
      if (loadRes.status === 'ok') {
        expect(stateHash(loadRes.data.state)).toBe(stateHash(liveScene.runState!));
        expect(loadRes.data.state.secretRoomMode).toBe(true);
      }

      liveScene.launchHubRun({ ensureMeta: false, seedOverride: 20261202 });
      expect(liveScene.runState?.secretRoomMode).toBe(true);
      expect(liveScene.runState?.seed).toBe(20261202);
    } finally {
      liveScene.dispose();
    }
    activeEnv.restore();

    // 4. Hub loadout boot path (pre-existing MetaProgress) forwards secretRoomMode: true on ?secret=1
    const seededMap = new Map<string, string>();
    const tempEnv = installFakeEnv({ search: '?secret=1', initialStorage: seededMap });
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
      expect(hubScene.runState?.secretRoomMode).toBe(true);
    } finally {
      hubScene.dispose();
    }
  });
});

// =============================================================================
// 2. 2.5D Cracked Wall & Floor Emblem Cell Mapping + Malformed Resilience
// =============================================================================

describe('SecretRoom Scene Wiring: buildStageDungeonView cell mapping & robustness', () => {
  it('maps unrevealed crackedWallPos -> {walkable:false, marker:secret}, revealed unclaimed pos -> {walkable:true, marker:secret}, claimed -> plain floor, and survives malformed inputs', () => {
    const unrevealedRun = buildControlledSecretRunState({ revealed: false, claimed: false });
    const unrevealedVm = projectRunStateToViewModel(unrevealedRun, { content: CONTENT_PACK });
    const unrevealedStage = (
      buildStageDungeonView as (
        d: DungeonView,
        ft?: RunState['floorTheme'],
        sr?: readonly SecretRoomNode[],
      ) => DungeonRenderView
    )(unrevealedVm.dungeon, undefined, unrevealedRun.dungeon.secretRooms);

    const wallCell = unrevealedStage.cells.find((c) => c.x === 4 && c.y === 2);
    const interiorPosCell = unrevealedStage.cells.find((c) => c.x === 6 && c.y === 2);
    expect(wallCell).toMatchObject({ walkable: false, marker: 'secret', fog: 'visible' });
    expect(interiorPosCell).toMatchObject({ walkable: true, marker: 'none', fog: 'hidden' });

    // Revealed & unclaimed: crackedWallPos is now normal floor, pos gets floor 'secret' marker
    const revealedRun = buildControlledSecretRunState({ revealed: true, claimed: false });
    const revealedVm = projectRunStateToViewModel(revealedRun, { content: CONTENT_PACK });
    const revealedStage = (
      buildStageDungeonView as (
        d: DungeonView,
        ft?: RunState['floorTheme'],
        sr?: readonly SecretRoomNode[],
      ) => DungeonRenderView
    )(revealedVm.dungeon, undefined, revealedRun.dungeon.secretRooms);

    const openDoorCell = revealedStage.cells.find((c) => c.x === 4 && c.y === 2);
    const revealedPosCell = revealedStage.cells.find((c) => c.x === 6 && c.y === 2);
    expect(openDoorCell).toMatchObject({ walkable: true, marker: 'none', fog: 'visible' });
    expect(revealedPosCell).toMatchObject({ walkable: true, marker: 'secret', fog: 'visible' });

    // Claimed: neither crackedWallPos nor pos has 'secret' marker
    const claimedRun = buildControlledSecretRunState({ revealed: true, claimed: true });
    const claimedVm = projectRunStateToViewModel(claimedRun, { content: CONTENT_PACK });
    const claimedStage = (
      buildStageDungeonView as (
        d: DungeonView,
        ft?: RunState['floorTheme'],
        sr?: readonly SecretRoomNode[],
      ) => DungeonRenderView
    )(claimedVm.dungeon, undefined, claimedRun.dungeon.secretRooms);

    expect(claimedStage.cells.find((c) => c.x === 4 && c.y === 2)?.marker).toBe('none');
    expect(claimedStage.cells.find((c) => c.x === 6 && c.y === 2)?.marker).toBe('none');

    // Malformed secretRooms (null, non-array, missing fields, out-of-bounds, NaN, non-boolean flags, prototype keys) never throw
    const protoPollutedEntry = Object.create(null) as Record<string, unknown>;
    protoPollutedEntry['id'] = '__proto__';
    protoPollutedEntry['crackedWallPos'] = { x: 4, y: 2 };
    protoPollutedEntry['pos'] = { x: 6, y: 2 };
    protoPollutedEntry['revealed'] = false;
    protoPollutedEntry['claimed'] = false;

    const malformedInputs: unknown[] = [
      null,
      undefined,
      'not-an-array',
      42,
      {},
      [
        null,
        undefined,
        123,
        {},
        protoPollutedEntry,
        {
          id: 'constructor',
          revealed: false,
          claimed: false,
          crackedWallPos: { x: 4, y: 2 },
          pos: { x: 6, y: 2 },
        },
        {
          id: 'toString',
          revealed: true,
          claimed: false,
          crackedWallPos: { x: 4, y: 2 },
          pos: { x: 6, y: 2 },
        },
        { id: 'bad1', revealed: false, claimed: false, crackedWallPos: null, pos: null },
        {
          id: 'bad2',
          revealed: false,
          claimed: false,
          crackedWallPos: { x: -1, y: 999 },
          pos: { x: Number.NaN, y: 2 },
        },
        {
          id: 'bad3',
          revealed: 'yes',
          claimed: 0,
          crackedWallPos: { x: 4, y: 2 },
          pos: { x: 6, y: 2 },
        },
        {
          id: 'bad4',
          revealed: true,
          claimed: false,
          crackedWallPos: { x: 4, y: 2 },
          pos: { x: 2.5, y: 2 },
        },
      ],
    ];
    for (const bad of malformedInputs) {
      expect(() => {
        const res = (
          buildStageDungeonView as (
            d: DungeonView,
            ft?: RunState['floorTheme'],
            sr?: unknown,
          ) => DungeonRenderView
        )(unrevealedVm.dungeon, undefined, bad);
        expect(res.cells.length).toBe(unrevealedVm.dungeon.cells.length);
      }).not.toThrow();
    }
    expect(({} as Record<string, unknown>)['secret']).toBeUndefined();
  });

  it('[P1-1] enforces strict FOV anti-spoiler on hidden cells, never mutates cell.walkable on mismatched terrain, and never overwrites existing landmarks', () => {
    const syntheticDungeon: DungeonView = {
      floor: 1,
      maxFloor: 5,
      floorTitle: '残灯外庭',
      width: 6,
      height: 2,
      playerX: 0,
      playerY: 0,
      turn: 1,
      cells: [
        // (0,0) hidden unrevealed cracked wall -> MUST NOT get 'secret' marker!
        { x: 0, y: 0, walkable: false, fog: 'hidden', marker: 'none', hasLantern: false },
        // (1,0) hidden revealed secret pos -> MUST NOT get 'secret' marker!
        { x: 1, y: 0, walkable: true, fog: 'hidden', marker: 'none', hasLantern: false },
        // (2,0) visible floor mistakenly pointed to by unrevealed crackedWallPos -> MUST stay walkable:true & marker:'none'!
        { x: 2, y: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        // (3,0) visible wall mistakenly pointed to by revealed sr.pos -> MUST stay walkable:false & marker:'none'!
        { x: 3, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        // (4,0) visible floor with existing 'exit' landmark pointed to by revealed sr.pos -> MUST preserve 'exit'!
        { x: 4, y: 0, walkable: true, fog: 'visible', marker: 'exit', hasLantern: false },
        // (5,0) visible floor with existing 'sanctuary' landmark pointed to by revealed sr.pos -> MUST preserve 'sanctuary'!
        { x: 5, y: 0, walkable: true, fog: 'visible', marker: 'sanctuary', hasLantern: false },
        // (0,1) visible floor with existing 'altar' landmark -> MUST preserve 'altar'!
        { x: 0, y: 1, walkable: true, fog: 'visible', marker: 'altar', hasLantern: false },
        // (1,1) visible floor with existing 'elite' landmark -> MUST preserve 'elite'!
        { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'elite', hasLantern: false },
        // (2,1) explored wall legitimately pointed to by unrevealed crackedWallPos -> valid wall seal!
        { x: 2, y: 1, walkable: false, fog: 'explored', marker: 'none', hasLantern: false },
        // (3,1) visible floor legitimately pointed to by revealed unclaimed sr.pos -> valid floor seal!
        { x: 3, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        // (4,1) hidden cell that already carried a stale 'secret' marker -> MUST be stripped to 'none'!
        { x: 4, y: 1, walkable: false, fog: 'hidden', marker: 'secret', hasLantern: false },
        // (5,1) normal floor
        { x: 5, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      ],
    };

    const secretRooms: readonly SecretRoomNode[] = [
      {
        id: 'sr_hidden_wall',
        crackedWallPos: { x: 0, y: 0 },
        pos: { x: 5, y: 1 },
        chamberTiles: [{ x: 5, y: 1 }],
        kind: 'relic_cache',
        revealed: false,
        claimed: false,
      },
      {
        id: 'sr_hidden_pos',
        crackedWallPos: { x: 0, y: 0 },
        pos: { x: 1, y: 0 },
        chamberTiles: [{ x: 1, y: 0 }],
        kind: 'shrine_alcove',
        revealed: true,
        claimed: false,
      },
      {
        id: 'sr_bad_wall_on_floor',
        crackedWallPos: { x: 2, y: 0 },
        pos: { x: 5, y: 1 },
        chamberTiles: [{ x: 5, y: 1 }],
        kind: 'relic_cache',
        revealed: false,
        claimed: false,
      },
      {
        id: 'sr_bad_pos_on_wall',
        crackedWallPos: { x: 0, y: 0 },
        pos: { x: 3, y: 0 },
        chamberTiles: [{ x: 3, y: 0 }],
        kind: 'lore_vault',
        revealed: true,
        claimed: false,
      },
      {
        id: 'sr_overlap_exit',
        crackedWallPos: { x: 0, y: 0 },
        pos: { x: 4, y: 0 },
        chamberTiles: [{ x: 4, y: 0 }],
        kind: 'relic_cache',
        revealed: true,
        claimed: false,
      },
      {
        id: 'sr_overlap_sanctuary',
        crackedWallPos: { x: 0, y: 0 },
        pos: { x: 5, y: 0 },
        chamberTiles: [{ x: 5, y: 0 }],
        kind: 'shrine_alcove',
        revealed: true,
        claimed: false,
      },
      {
        id: 'sr_overlap_altar',
        crackedWallPos: { x: 0, y: 0 },
        pos: { x: 0, y: 1 },
        chamberTiles: [{ x: 0, y: 1 }],
        kind: 'lore_vault',
        revealed: true,
        claimed: false,
      },
      {
        id: 'sr_overlap_elite',
        crackedWallPos: { x: 0, y: 0 },
        pos: { x: 1, y: 1 },
        chamberTiles: [{ x: 1, y: 1 }],
        kind: 'relic_cache',
        revealed: true,
        claimed: false,
      },
      {
        id: 'sr_valid_explored_wall',
        crackedWallPos: { x: 2, y: 1 },
        pos: { x: 5, y: 1 },
        chamberTiles: [{ x: 5, y: 1 }],
        kind: 'relic_cache',
        revealed: false,
        claimed: false,
      },
      {
        id: 'sr_valid_visible_pos',
        crackedWallPos: { x: 0, y: 0 },
        pos: { x: 3, y: 1 },
        chamberTiles: [{ x: 3, y: 1 }],
        kind: 'lore_vault',
        revealed: true,
        claimed: false,
      },
    ];

    const stage = buildStageDungeonView(syntheticDungeon, undefined, secretRooms);
    const cellAt = (x: number, y: number) => stage.cells.find((c) => c.x === x && c.y === y);

    expect(cellAt(0, 0)).toMatchObject({ walkable: false, fog: 'hidden', marker: 'none' });
    expect(cellAt(1, 0)).toMatchObject({ walkable: true, fog: 'hidden', marker: 'none' });
    expect(cellAt(2, 0)).toMatchObject({ walkable: true, fog: 'visible', marker: 'none' });
    expect(cellAt(3, 0)).toMatchObject({ walkable: false, fog: 'visible', marker: 'none' });
    expect(cellAt(4, 0)).toMatchObject({ walkable: true, fog: 'visible', marker: 'exit' });
    expect(cellAt(5, 0)).toMatchObject({ walkable: true, fog: 'visible', marker: 'sanctuary' });
    expect(cellAt(0, 1)).toMatchObject({ walkable: true, fog: 'visible', marker: 'altar' });
    expect(cellAt(1, 1)).toMatchObject({ walkable: true, fog: 'visible', marker: 'elite' });
    expect(cellAt(2, 1)).toMatchObject({ walkable: false, fog: 'explored', marker: 'secret' });
    expect(cellAt(3, 1)).toMatchObject({ walkable: true, fog: 'visible', marker: 'secret' });
    expect(cellAt(4, 1)).toMatchObject({ walkable: false, fog: 'hidden', marker: 'none' });
  });
});

// =============================================================================
// 3. StaticDungeonCache Incremental Parity (Cold vs Incremental on Reveal & Claim)
// =============================================================================

describe('SecretRoom Scene Wiring: StaticDungeonCache incremental parity & steady-frame zero rebuild', () => {
  it('matches cold full redraw 100% bit-for-bit on secret_room_revealed (wall -> floor + cardinal neighbors + chamber + emblem) and secret_room_claimed, with 0 rebuild on unchanged frames', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261201&secretRoom=1' });
    const stageSpy = createGeometrySpyCtx();
    phaserTexturesState.nextCtx = stageSpy.ctx;

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      stageDungeonView: DungeonRenderView;
      battleBackdropKey: string;
      refreshViewModel(): void;
      redrawStage(): void;
      dispatch(input: { type: 'move'; dir: 'up' | 'down' | 'left' | 'right' } | { type: 'interact' }): void;
      getBackdropDungeonKey(w: number, h: number): string;
    };

    scene.create();
    try {
      // Load controlled unrevealed secret room state and do clean cold render
      disposeTileCaches();
      activeEnv.createdCanvases.length = 0;
      scene.runState = buildControlledSecretRunState({
        kind: 'relic_cache',
        playerPos: { x: 3, y: 2 },
        revealed: false,
        claimed: false,
      });
      scene.refreshViewModel();

      // Verify stageDungeonView has cracked wall seal & hidden interior
      expect(scene.stageDungeonView.cells.find((c) => c.x === 4 && c.y === 2)).toMatchObject({
        walkable: false,
        marker: 'secret',
        fog: 'visible',
      });
      expect(scene.stageDungeonView.cells.find((c) => c.x === 6 && c.y === 2)).toMatchObject({
        walkable: true,
        marker: 'none',
        fog: 'hidden',
      });

      const backdropKeyBeforeReveal = scene.getBackdropDungeonKey(VIEWPORT.width, VIEWPORT.height);

      stageSpy.reset();
      scene.redrawStage();
      expect(stageSpy.getSaveDepth()).toBe(0);
      expect(stageSpy.nonFinite).toEqual([]);

      const staticCanvas = activeEnv.findStaticDungeonCanvas();
      expect(staticCanvas).toBeDefined();
      const staticSpy = staticCanvas!.canvasSpy!;
      const coldStrokes = staticSpy.counts.stroke;
      expect(coldStrokes).toBeGreaterThan(20);
      // Unrevealed cracked wall seal emits jadeBright (#7AD4B4 -> rgb(122, 212, 180)) emblem stroke on static canvas
      expect(
        staticSpy.styles.some(
          (s) =>
            s.toLowerCase().includes(PALETTE.jadeBright.toLowerCase()) || s.includes('122, 212'),
        ),
      ).toBe(true);

      // Steady unchanged frame -> 0 clearRect, 0 static strokes!
      staticSpy.reset();
      stageSpy.reset();
      scene.redrawStage();
      expect(staticSpy.counts.clearRect, 'steady frame before reveal must not patch static cache').toBe(0);
      expect(staticSpy.counts.stroke, 'steady frame before reveal must not redraw static cache').toBe(0);

      // Trigger secret_room_revealed via move right into crackedWallPos (4, 2)
      staticSpy.reset();
      stageSpy.reset();
      scene.dispatch({ type: 'move', dir: 'right' });

      expect(scene.runState?.dungeon.secretRooms?.[0]?.revealed).toBe(true);
      expect(scene.runState?.dungeon.secretRooms?.[0]?.claimed).toBe(false);
      expect(scene.stageDungeonView.cells.find((c) => c.x === 4 && c.y === 2)).toMatchObject({
        walkable: true,
        marker: 'none',
        fog: 'visible',
      });
      expect(scene.stageDungeonView.cells.find((c) => c.x === 6 && c.y === 2)).toMatchObject({
        walkable: true,
        marker: 'secret',
        fog: 'visible',
      });
      expect(scene.getBackdropDungeonKey(VIEWPORT.width, VIEWPORT.height)).not.toBe(
        backdropKeyBeforeReveal,
      );

      // Must take incremental dirty-patch path on static canvas (NOT full rebuild!)
      expect(staticSpy.counts.clearRect, 'reveal must use incremental clearRect').toBe(1);
      expect(
        staticSpy.counts.stroke,
        'reveal incremental patch must draw fewer strokes than cold full rebuild',
      ).toBeLessThan(coldStrokes * 0.75);

      const incRevealStaticCmds = staticSpy.commands.slice();
      const revealedViewSnapshot = scene.stageDungeonView;
      const metricsAfterReveal = computeTileCenterInViewport(revealedViewSnapshot, 4, 2);
      const pad = metricsAfterReveal.tileSize * 2;
      const drawOriginX = metricsAfterReveal.originX + pad;
      const drawOriginY = metricsAfterReveal.originY + pad;

      // Steady frame after reveal -> 0 rebuild / 0 patch!
      staticSpy.reset();
      scene.redrawStage();
      expect(staticSpy.counts.clearRect, 'steady frame after reveal must do 0 clearRect').toBe(0);
      expect(staticSpy.counts.stroke, 'steady frame after reveal must do 0 strokes').toBe(0);

      // Compare incremental static patch for crackedWallPos + 4 cardinal neighbors + sr.pos against a cold full redraw!
      disposeTileCaches();
      const coldRevealMain = createGeometrySpyCtx();
      activeEnv.createdCanvases.length = 0;
      drawDungeonViewport(coldRevealMain.ctx, revealedViewSnapshot, VIEWPORT.width, VIEWPORT.height, 0, {
        skipPlayerToken: true,
      });
      const coldRevealStatic = activeEnv.findStaticDungeonCanvas()!.canvasSpy!;

      const tilesToCompareAfterReveal: readonly Point[] = [
        { x: 4, y: 2 }, // newly opened doorway (was cracked wall)
        { x: 4, y: 1 }, // north wall neighbor
        { x: 4, y: 3 }, // south wall neighbor
        { x: 3, y: 2 }, // west floor neighbor
        { x: 5, y: 2 }, // east chamber neighbor
        { x: 6, y: 2 }, // secret room floor reward emblem
      ];
      for (const pt of tilesToCompareAfterReveal) {
        const tx = drawOriginX + pt.x * metricsAfterReveal.tileSize;
        const ty = drawOriginY + pt.y * metricsAfterReveal.tileSize;
        const incOps = extractTileClipBlock(incRevealStaticCmds, tx, ty, metricsAfterReveal.tileSize);
        const refOps = extractTileClipBlock(coldRevealStatic.commands, tx, ty, metricsAfterReveal.tileSize);
        expect(incOps.length, `reveal incremental clip block for (${pt.x},${pt.y})`).toBeGreaterThan(0);
        expect(incOps, `reveal incremental parity for (${pt.x},${pt.y})`).toEqual(refOps);
      }

      // Pass 2 (drawCorridorDepthPass) neighbor rim & shadow parity on newly opened doorway (4,2) & cardinal neighbors:
      // - North wall (4,1) must draw a south moonlit rim along y = (1+1)*tileSize - rimW/2
      // - South wall (4,3) must draw a north moonlit rim along y = 3*tileSize + rimW/2
      // - Doorway floor (4,2) must receive a north cast wall shadow from (4,1)
      // - East chamber floor (5,2) must have ZERO west cast wall shadow from (4,2) now that (4,2) is walkable!
      const extractPass2Tail = (cmds: readonly SpyCommand[]): readonly SpyCommand[] => {
        let lastClipIdx = -1;
        for (let i = 0; i < cmds.length; i += 1) {
          if (cmds[i]?.op === 'clip') lastClipIdx = i;
        }
        return lastClipIdx >= 0 ? cmds.slice(lastClipIdx + 1) : [];
      };
      const incPass2 = extractPass2Tail(incRevealStaticCmds);
      const refPass2 = extractPass2Tail(coldRevealStatic.commands);
      const ts = metricsAfterReveal.tileSize;
      const wall41X = Math.round((drawOriginX + 4 * ts) * 100);
      const wall41EndX = Math.round((drawOriginX + 5 * ts) * 100);
      const door42X = Math.round((drawOriginX + 4 * ts) * 100);
      const door42Y = Math.round((drawOriginY + 2 * ts) * 100);
      const east52X = Math.round((drawOriginX + 5 * ts) * 100);
      const east52Y = Math.round((drawOriginY + 2 * ts) * 100);

      // Both incremental & cold Pass 2 draw horizontal rim segments across x = [wall41X, wall41EndX]
      const hasDoorwayRimSpan = (pass2: readonly SpyCommand[]): boolean =>
        pass2.some(
          (c, idx) =>
            c.op === 'moveTo' &&
            c.detail.startsWith(`${wall41X},`) &&
            pass2[idx + 1]?.op === 'lineTo' &&
            pass2[idx + 1]?.detail.startsWith(`${wall41EndX},`),
        );
      expect(hasDoorwayRimSpan(incPass2), 'incremental Pass 2 must redraw north/south wall rims bordering opened (4,2)').toBe(true);
      expect(hasDoorwayRimSpan(refPass2), 'cold Pass 2 must draw north/south wall rims bordering opened (4,2)').toBe(true);

      // Both incremental & cold Pass 2 cast a north shadow gradient on doorway (4,2)
      const hasNorthShadowAt = (pass2: readonly SpyCommand[], px100: number, py100: number): boolean =>
        pass2.some(
          (c) =>
            c.op === 'fillRect' &&
            c.detail.startsWith(`${px100},${py100},${Math.round(ts * 100)},`) &&
            c.detail.includes(':lg('),
        );
      expect(hasNorthShadowAt(incPass2, door42X, door42Y), 'incremental Pass 2 must cast north shadow on opened (4,2)').toBe(true);
      expect(hasNorthShadowAt(refPass2, door42X, door42Y), 'cold Pass 2 must cast north shadow on opened (4,2)').toBe(true);

      // Neither incremental nor cold Pass 2 may cast a residual west wall shadow onto (5,2) from opened (4,2)!
      const westShadowW100 = Math.round(ts * 0.1 * 100);
      const hasWestShadowAt = (pass2: readonly SpyCommand[], px100: number, py100: number): boolean =>
        pass2.some(
          (c) =>
            c.op === 'fillRect' &&
            c.detail.startsWith(`${px100},${py100},${westShadowW100},${Math.round(ts * 100)}:lg(`),
        );
      expect(hasWestShadowAt(incPass2, east52X, east52Y), 'incremental Pass 2 must clear west wall shadow on (5,2)').toBe(false);
      expect(hasWestShadowAt(refPass2, east52X, east52Y), 'cold Pass 2 must have no west wall shadow on (5,2)').toBe(false);

      // Now verify secret_room_claimed incremental parity (in-place claim via interact on sr.pos)
      disposeTileCaches();
      activeEnv.createdCanvases.length = 0;
      scene.runState = buildControlledSecretRunState({
        kind: 'relic_cache',
        playerPos: { x: 6, y: 2 },
        revealed: true,
        claimed: false,
      });
      scene.refreshViewModel();
      scene.redrawStage();

      const claimStaticCanvas = activeEnv.findStaticDungeonCanvas()!;
      const claimStaticSpy = claimStaticCanvas.canvasSpy!;
      const claimColdStrokes = claimStaticSpy.counts.stroke;
      const backdropKeyBeforeClaim = scene.getBackdropDungeonKey(VIEWPORT.width, VIEWPORT.height);

      claimStaticSpy.reset();
      scene.dispatch({ type: 'interact' });
      expect(scene.runState?.dungeon.secretRooms?.[0]?.claimed).toBe(true);
      expect(scene.stageDungeonView.cells.find((c) => c.x === 6 && c.y === 2)).toMatchObject({
        walkable: true,
        marker: 'none',
        fog: 'visible',
      });
      expect(scene.getBackdropDungeonKey(VIEWPORT.width, VIEWPORT.height)).not.toBe(
        backdropKeyBeforeClaim,
      );

      // Incremental patch must clear ONLY sr.pos (far fewer strokes than full floor)
      expect(claimStaticSpy.counts.clearRect, 'claim must take incremental clearRect').toBe(1);
      expect(claimStaticSpy.counts.stroke).toBeLessThan(claimColdStrokes * 0.25);
      const incClaimStaticCmds = claimStaticSpy.commands.slice();
      const claimedViewSnapshot = scene.stageDungeonView;

      // Steady frame after claim -> 0 rebuild / 0 patch!
      claimStaticSpy.reset();
      scene.redrawStage();
      expect(claimStaticSpy.counts.clearRect, 'steady frame after claim must do 0 clearRect').toBe(0);
      expect(claimStaticSpy.counts.stroke, 'steady frame after claim must do 0 strokes').toBe(0);

      // Cold reference for claimed state -> bit-for-bit identical at sr.pos (6, 2)!
      disposeTileCaches();
      activeEnv.createdCanvases.length = 0;
      const coldClaimMain = createGeometrySpyCtx();
      drawDungeonViewport(coldClaimMain.ctx, claimedViewSnapshot, VIEWPORT.width, VIEWPORT.height, 0, {
        skipPlayerToken: true,
      });
      const coldClaimStatic = activeEnv.findStaticDungeonCanvas()!.canvasSpy!;
      const claimMetrics = computeTileCenterInViewport(claimedViewSnapshot, 6, 2);
      const claimPad = claimMetrics.tileSize * 2;
      const claimTx = claimMetrics.originX + claimPad + 6 * claimMetrics.tileSize;
      const claimTy = claimMetrics.originY + claimPad + 2 * claimMetrics.tileSize;
      const incClaimOps = extractTileClipBlock(incClaimStaticCmds, claimTx, claimTy, claimMetrics.tileSize);
      const refClaimOps = extractTileClipBlock(coldClaimStatic.commands, claimTx, claimTy, claimMetrics.tileSize);
      expect(incClaimOps.length).toBeGreaterThan(0);
      expect(incClaimOps, 'claim incremental parity at sr.pos (6,2)').toEqual(refClaimOps);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 4. Explore Mouse Click Interaction on Adjacent Cracked Wall (With Strict Guards)
// =============================================================================

describe('SecretRoom Scene Wiring: Explore mouse click on cracked wall', () => {
  it('breaks adjacent visible crackedWallPos on left-click, shows pointer hover cursor, and rejects non-adjacent, diagonal, hidden, normal walls, right-click, overlay target & modal states', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261201&secretRoom=1' });
    const stageSpy = createGeometrySpyCtx();
    phaserTexturesState.nextCtx = stageSpy.ctx;

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      stageDungeonView: DungeonRenderView;
      codexModal: { open(c: UiViewModel['codex']): void; close(): void } | null;
      chronicleModal: { open(summary: unknown, opts?: unknown): void; close(): void } | null;
      shrineOfferModal: { isOpen(): boolean } | null;
      sanctuaryModal: { isOpen(): boolean } | null;
      vaultOfferModal: { isOpen(): boolean } | null;
      altarOfferModal: { isOpen(): boolean } | null;
      eliteTrialModal: { isOpen(): boolean } | null;
      baseCampOpen: boolean;
      getCurrentChronicleSummary(): unknown;
      refreshViewModel(): void;
      handleStagePointerMove(pointer: { x: number; y: number; event?: { target?: unknown } }): void;
      handleStagePointerDown(pointer: {
        x: number;
        y: number;
        button?: number;
        rightButtonDown?: () => boolean;
        event?: { target?: unknown };
      }): void;
    };

    scene.create();
    try {
      // A. Non-adjacent (distance 2) & diagonal cracked wall clicks MUST be ignored (no wall-breach!)
      scene.runState = buildControlledSecretRunState({
        playerPos: { x: 2, y: 2 }, // distance 2 from crackedWallPos (4, 2)
        revealed: false,
        claimed: false,
      });
      scene.refreshViewModel();
      const nonAdjCenter = computeTileCenterInViewport(scene.stageDungeonView, 4, 2);
      scene.handleStagePointerMove({ x: nonAdjCenter.x, y: nonAdjCenter.y });
      expect(mockCanvasStyle.cursor).toBe('');
      scene.handleStagePointerDown({
        x: nonAdjCenter.x,
        y: nonAdjCenter.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.secretRooms?.[0]?.revealed).toBe(false);
      expect(scene.runState?.dungeon.playerPos).toEqual({ x: 2, y: 2 });

      // Diagonal (3, 1) -> crackedWallPos (4, 2) is distance 2 -> ignored!
      scene.runState = buildControlledSecretRunState({
        playerPos: { x: 3, y: 1 },
        revealed: false,
        claimed: false,
      });
      scene.refreshViewModel();
      const diagCenter = computeTileCenterInViewport(scene.stageDungeonView, 4, 2);
      scene.handleStagePointerDown({
        x: diagCenter.x,
        y: diagCenter.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.secretRooms?.[0]?.revealed).toBe(false);

      // B. Adjacent (3, 2) next to crackedWallPos (4, 2):
      scene.runState = buildControlledSecretRunState({
        playerPos: { x: 3, y: 2 },
        revealed: false,
        claimed: false,
      });
      scene.refreshViewModel();
      const adjWallCenter = computeTileCenterInViewport(scene.stageDungeonView, 4, 2);
      const normalWallCenter = computeTileCenterInViewport(scene.stageDungeonView, 3, 0);
      const adjNormalWallCenter = computeTileCenterInViewport(scene.stageDungeonView, 4, 1);

      // Normal wall click does nothing
      scene.handleStagePointerDown({
        x: normalWallCenter.x,
        y: normalWallCenter.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      scene.handleStagePointerDown({
        x: adjNormalWallCenter.x,
        y: adjNormalWallCenter.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.secretRooms?.[0]?.revealed).toBe(false);

      // Right-click & DOM overlay click-through on cracked wall MUST be ignored
      scene.handleStagePointerDown({
        x: adjWallCenter.x,
        y: adjWallCenter.y,
        button: 2,
        rightButtonDown: () => true,
        event: { target: mockCanvasObj },
      });
      scene.handleStagePointerDown({
        x: adjWallCenter.x,
        y: adjWallCenter.y,
        button: 0,
        event: { target: new FakeElement('button') },
      });
      expect(scene.runState?.dungeon.secretRooms?.[0]?.revealed).toBe(false);

      // Modal open (codex / chronicle / baseCamp / all pending choice offers) blocks click & hover
      scene.codexModal?.open(scene.currentVm.codex);
      scene.handleStagePointerDown({
        x: adjWallCenter.x,
        y: adjWallCenter.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.secretRooms?.[0]?.revealed).toBe(false);
      scene.codexModal?.close();

      scene.chronicleModal?.open(scene.getCurrentChronicleSummary());
      scene.handleStagePointerMove({
        x: adjWallCenter.x,
        y: adjWallCenter.y,
        event: { target: mockCanvasObj },
      });
      expect(mockCanvasStyle.cursor).toBe('');
      scene.handleStagePointerDown({
        x: adjWallCenter.x,
        y: adjWallCenter.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.secretRooms?.[0]?.revealed).toBe(false);
      scene.chronicleModal?.close();

      // Base camp overlay open blocks click
      scene.baseCampOpen = true;
      scene.handleStagePointerDown({
        x: adjWallCenter.x,
        y: adjWallCenter.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.secretRooms?.[0]?.revealed).toBe(false);
      scene.baseCampOpen = false;

      // Pending choice modals/states (shrine / sanctuary / vault / altar / elite trial) block click
      const baseAdjState = scene.runState!;
      const pendingChoiceStates: readonly RunState[] = [
        {
          ...baseAdjState,
          pendingShrineOffer: {
            shrineId: 'shrine_block',
            relicIds: [CONTENT_PACK.relics[0]!.id],
          },
        },
        { ...baseAdjState, sanctuaryMode: true, pendingSanctuaryId: 'sanctuary_block' },
        { ...baseAdjState, vaultMode: true, pendingVaultId: 'vault_block' },
        { ...baseAdjState, altarMode: true, pendingAltarId: 'altar_block' },
        { ...baseAdjState, eliteTrialMode: true, pendingEliteTrialId: 'trial_block' },
      ];
      for (const blockedState of pendingChoiceStates) {
        scene.runState = blockedState;
        scene.refreshViewModel();
        scene.handleStagePointerMove({
          x: adjWallCenter.x,
          y: adjWallCenter.y,
          event: { target: mockCanvasObj },
        });
        expect(mockCanvasStyle.cursor).toBe('');
        scene.handleStagePointerDown({
          x: adjWallCenter.x,
          y: adjWallCenter.y,
          button: 0,
          event: { target: mockCanvasObj },
        });
        expect(scene.runState?.dungeon.secretRooms?.[0]?.revealed).toBe(false);
      }

      // Battle phase blocks cracked-wall click & hover
      const encBattleState = buildControlledSecretRunState({
        playerPos: { x: 3, y: 2 },
        revealed: false,
        claimed: false,
      });
      const encPos = { x: 2, y: 2 };
      scene.runState = {
        ...encBattleState,
        phase: 'battle',
        battle: {
          encounterId: 'enc_block',
          isBoss: false,
          turn: 1,
          phase: 'player_input',
          enemy: {
            instanceId: 'foe_1',
            speciesId: CONTENT_PACK.species[0]!.id,
            name: 'test',
            element: 'wood',
            level: 1,
            hp: 20,
            maxHp: 20,
            atk: 5,
            def: 3,
            spd: 4,
            charge: 0,
            maxCharge: 3,
            shield: 1,
            maxShield: 1,
            weaknesses: ['fire'],
            row: 'front',
            statuses: [],
            skills: ['basic_strike'],
            broken: false,
          },
          enemies: [],
          selectedTargetIndex: 0,
          fleeAttempts: 0,
          log: [],
        } as unknown as RunState['battle'],
        dungeon: {
          ...encBattleState.dungeon,
          encounters: [
            {
              id: 'enc_block',
              speciesId: CONTENT_PACK.species[0]!.id,
              pos: encPos,
              tier: 'common',
              aiState: 'idle',
              aggroRadius: 0,
              resolved: false,
            },
          ],
        },
      };
      scene.refreshViewModel();
      scene.handleStagePointerDown({
        x: adjWallCenter.x,
        y: adjWallCenter.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.secretRooms?.[0]?.revealed).toBe(false);

      // Restore clean explore state
      scene.runState = baseAdjState;
      scene.refreshViewModel();

      // Hidden cracked wall (visible[4,2] = false) MUST NOT trigger click or hover cursor
      const blindedVis = [...scene.runState!.dungeon.visible];
      blindedVis[2 * scene.runState!.dungeon.width + 4] = false;
      scene.runState = {
        ...scene.runState!,
        dungeon: { ...scene.runState!.dungeon, visible: blindedVis },
      };
      scene.refreshViewModel();
      scene.handleStagePointerMove({ x: adjWallCenter.x, y: adjWallCenter.y });
      expect(mockCanvasStyle.cursor).toBe('');
      scene.handleStagePointerDown({
        x: adjWallCenter.x,
        y: adjWallCenter.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.secretRooms?.[0]?.revealed).toBe(false);

      // Restore visibility -> hover on canvas sets pointer cursor; [P1-2] hover over DOM overlay resets cursor to ''
      scene.runState = buildControlledSecretRunState({
        playerPos: { x: 3, y: 2 },
        revealed: false,
        claimed: false,
      });
      scene.refreshViewModel();
      scene.handleStagePointerMove({
        x: adjWallCenter.x,
        y: adjWallCenter.y,
        event: { target: mockCanvasObj },
      });
      expect(mockCanvasStyle.cursor).toBe('pointer');

      // Moving pointer over a DOM overlay button above the cracked wall MUST clear cursor to ''
      scene.handleStagePointerMove({
        x: adjWallCenter.x,
        y: adjWallCenter.y,
        event: { target: new FakeElement('button') },
      });
      expect(mockCanvasStyle.cursor).toBe('');

      // Hover back on canvas -> pointer cursor restored, left-click breaks open the cracked wall!
      scene.handleStagePointerMove({
        x: adjWallCenter.x,
        y: adjWallCenter.y,
        event: { target: mockCanvasObj },
      });
      expect(mockCanvasStyle.cursor).toBe('pointer');

      scene.handleStagePointerDown({
        x: adjWallCenter.x,
        y: adjWallCenter.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState?.dungeon.secretRooms?.[0]?.revealed).toBe(true);
      expect(scene.runState?.dungeon.tiles[2 * scene.runState!.dungeon.width + 4]).toBe('floor');
      expect(mockCanvasStyle.cursor).toBe('');

      // Already-revealed cracked wall (now floor at (4,2)): hover stays '' and re-clicking MUST NOT move or re-reveal
      const tickAfterReveal = scene.runState!.tick;
      const posAfterReveal = { ...scene.runState!.dungeon.playerPos };
      scene.handleStagePointerMove({
        x: adjWallCenter.x,
        y: adjWallCenter.y,
        event: { target: mockCanvasObj },
      });
      expect(mockCanvasStyle.cursor).toBe('');
      scene.handleStagePointerDown({
        x: adjWallCenter.x,
        y: adjWallCenter.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(scene.runState!.tick).toBe(tickAfterReveal);
      expect(scene.runState!.dungeon.playerPos).toEqual(posAfterReveal);
    } finally {
      scene.dispose();
    }

    // Preview mode (?preview=dungeon&secretRoom=1) MUST reject cracked-wall hover & clicks
    activeEnv.restore();
    activeEnv = installFakeEnv({ search: '?preview=dungeon&secretRoom=1' });
    phaserTexturesState.nextCtx = createGeometrySpyCtx().ctx;
    const previewScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      stageDungeonView: DungeonRenderView;
      handleStagePointerMove(pointer: { x: number; y: number; event?: { target?: unknown } }): void;
      handleStagePointerDown(pointer: {
        x: number;
        y: number;
        button?: number;
        event?: { target?: unknown };
      }): void;
    };
    previewScene.create();
    try {
      const targetPt = computeTileCenterInViewport(
        previewScene.stageDungeonView,
        previewScene.stageDungeonView.playerX + 1,
        previewScene.stageDungeonView.playerY,
      );
      previewScene.handleStagePointerMove({
        x: targetPt.x,
        y: targetPt.y,
        event: { target: mockCanvasObj },
      });
      expect(mockCanvasStyle.cursor).toBe('');
      previewScene.handleStagePointerDown({
        x: targetPt.x,
        y: targetPt.y,
        button: 0,
        event: { target: mockCanvasObj },
      });
      expect(mockCanvasStyle.cursor).toBe('');
    } finally {
      previewScene.dispose();
    }
  });
});

// =============================================================================
// 5. Whispers, SFX, Micro-Shake, Motion/Mute Guards & HUD/Synergy Sync
// =============================================================================

describe('SecretRoom Scene Wiring: Whispers, SFX/VFX Guards, Relic Toast & HUD/Synergy Sync', () => {
  it('formats original Chinese whispers for reveal and all 3 secret room claim kinds (relic_cache, shrine_alcove, lore_vault + fallbacks)', () => {
    const formatSecretRoomWhisper = (
      ExploreSceneModule as {
        formatSecretRoomWhisper?: (events: readonly SimEvent[] | undefined, tick?: number) => string | null;
      }
    ).formatSecretRoomWhisper;
    expect(typeof formatSecretRoomWhisper).toBe('function');

    const revealLine = formatSecretRoomWhisper!(
      [
        {
          type: 'secret_room_revealed',
          secretRoomId: 'sr_1',
          kind: 'relic_cache',
          crackedWallPos: { x: 4, y: 2 },
          pos: { x: 6, y: 2 },
        },
      ],
      12,
    );
    expect(revealLine).toContain('#12');
    expect(revealLine).toContain('暗室');
    expect(findForbiddenTerm(revealLine ?? '')).toBeNull();

    const sampleRelic = CONTENT_PACK.relics[0]!;
    const cacheLine = formatSecretRoomWhisper!(
      [
        {
          type: 'secret_room_claimed',
          secretRoomId: 'sr_1',
          kind: 'relic_cache',
          pos: { x: 6, y: 2 },
          relicId: sampleRelic.id,
        },
      ],
      15,
    );
    expect(cacheLine).toContain(sampleRelic.name);
    expect(findForbiddenTerm(cacheLine ?? '')).toBeNull();

    const shrineLine = formatSecretRoomWhisper!(
      [
        {
          type: 'secret_room_claimed',
          secretRoomId: 'sr_2',
          kind: 'shrine_alcove',
          pos: { x: 6, y: 2 },
          healAmount: 42,
          hostilityDelta: -15,
        },
      ],
      18,
    );
    expect(shrineLine).toContain('42');
    expect(shrineLine).toContain('-15');
    expect(findForbiddenTerm(shrineLine ?? '')).toBeNull();

    const loreLine = formatSecretRoomWhisper!(
      [
        {
          type: 'secret_room_claimed',
          secretRoomId: 'sr_3',
          kind: 'lore_vault',
          pos: { x: 6, y: 2 },
          relicId: sampleRelic.id,
          hostilityDelta: -10,
        },
      ],
      20,
    );
    expect(loreLine).toContain(sampleRelic.name);
    expect(loreLine).toContain('-10');
    expect(findForbiddenTerm(loreLine ?? '')).toBeNull();

    // Non-secret events & malformed arrays return null cleanly
    expect(formatSecretRoomWhisper!(undefined, 1)).toBeNull();
    expect(formatSecretRoomWhisper!([], 1)).toBeNull();
    expect(formatSecretRoomWhisper!([{ type: 'waited', tick: 2 }], 2)).toBeNull();

    // Prototype pollution relicId keys must not crash, leak Object.prototype properties, or mutate prototypes
    for (const protoKey of ['__proto__', 'constructor', 'toString']) {
      const protoLine = formatSecretRoomWhisper!(
        [
          {
            type: 'secret_room_claimed',
            secretRoomId: `sr_proto_${protoKey}`,
            kind: 'relic_cache',
            pos: { x: 6, y: 2 },
            relicId: protoKey,
          },
        ],
        21,
      );
      expect(protoLine).toContain(protoKey);
      expect(protoLine).not.toContain('function ');
      expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
    }
  });

  it('triggers HUD whisper, SFX, micro-shake & burst on reveal, honors muted & reducedMotion/reducedStimulus guards, and syncs HUD relics/HP/hostility/relicSynergyMode on claim', () => {
    // 1. Full motion, unmuted: reveal emits whisper, dedicated playSecretRevealSfx(), secretRevealBurst, and bounded micro-shake
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261201&secretRoom=1&relicSynergy=1' });
    const stageSpy = createGeometrySpyCtx();
    phaserTexturesState.nextCtx = stageSpy.ctx;

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      update(time: number, delta: number): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      audio: {
        playCue(cue: string, opts?: unknown): unknown;
        playSecretRevealSfx(opts?: { readonly delaySec?: number }): boolean;
        toggleMuted(): boolean;
        isMuted(): boolean;
      };
      relicToast: RelicToastView | null;
      secretRevealBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
      shrineBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
      reducedMotion: boolean;
      reducedStimulus: boolean;
      refreshViewModel(): void;
      redrawStage(): void;
      triggerFeedbackForStep(
        state: RunState,
        vm: UiViewModel,
        prevBattle: UiViewModel['battle'],
      ): void;
      dispatch(input: { type: 'move'; dir: 'up' | 'down' | 'left' | 'right' } | { type: 'interact' }): void;
    };

    scene.create();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const secretRevealSfxSpy = vi.spyOn(scene.audio, 'playSecretRevealSfx');
      scene.runState = buildControlledSecretRunState({
        kind: 'relic_cache',
        playerPos: { x: 3, y: 2 },
        revealed: false,
        claimed: false,
        relicSynergyMode: true,
      });
      scene.refreshViewModel();

      // Strict opt-in SFX guard: secret_room_revealed with secretRoomMode === false or undefined MUST NOT call playSecretRevealSfx()
      const offRevealEv: SimEvent = {
        type: 'secret_room_revealed',
        secretRoomId: 'secret_f1_01',
        kind: 'relic_cache',
        crackedWallPos: { x: 4, y: 2 },
        pos: { x: 6, y: 2 },
      };
      scene.triggerFeedbackForStep(
        { ...scene.runState, secretRoomMode: false, lastEvents: [offRevealEv] },
        scene.currentVm,
        null,
      );
      const { secretRoomMode: _omittedMode, ...stateNoModeFlag } = scene.runState;
      scene.triggerFeedbackForStep(
        { ...stateNoModeFlag, lastEvents: [offRevealEv] },
        scene.currentVm,
        null,
      );
      expect(secretRevealSfxSpy).not.toHaveBeenCalled();
      expect(cueSpy).not.toHaveBeenCalled();

      stageSpy.reset();
      scene.dispatch({ type: 'move', dir: 'right' });

      const whisperBar = findWhisperBar(activeEnv.host);
      expect(whisperBar?.hidden).toBe(false);
      expect(whisperBar?.textContent).toContain('暗室');
      expect(scene.currentVm.latestEventLine).toContain('暗室');
      expect(secretRevealSfxSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).not.toHaveBeenCalledWith('shield-break', { element: 'earth' });
      expect(scene.secretRevealBurst).not.toBeNull();
      expect(scene.secretRevealBurst?.x).toBe(4);
      expect(scene.secretRevealBurst?.y).toBe(2);

      // Advance 1 frame during shake window -> bounded micro-shake translate <= 2.5px, saveDepth === 0
      stageSpy.reset();
      scene.update(16, 40);
      scene.redrawStage();
      expect(stageSpy.getSaveDepth()).toBe(0);
      expect(stageSpy.nonFinite).toEqual([]);
      const shakeTranslates = stageSpy.translates.filter(
        (tr) => Math.abs(tr.x) > 0.001 && Math.abs(tr.x) <= 2.6,
      );
      expect(shakeTranslates.length).toBeGreaterThan(0);

      // Burst expires cleanly after duration
      for (let i = 0; i < 12; i += 1) {
        scene.update(100 + i * 50, 50);
      }
      expect(scene.secretRevealBurst).toBeNull();

      // 2. Claim relic_cache with a pre-owned synergy partner -> HUD relics, relicToast & relicSynergyMode active bar transition empty -> active!
      const taggedRareRelics = CONTENT_PACK.relics.filter(
        (r) => r.rarity === 'rare' && Array.isArray(r.synergyTags) && r.synergyTags.length > 0,
      );
      let synPartnerId: string | undefined;
      let synTargetId: string | undefined;
      for (const a of taggedRareRelics) {
        for (const b of taggedRareRelics) {
          if (a.id !== b.id && a.synergyTags?.some((t) => b.synergyTags?.includes(t))) {
            synPartnerId = a.id;
            synTargetId = b.id;
            break;
          }
        }
        if (synPartnerId && synTargetId) break;
      }
      expect(synPartnerId).toBeDefined();
      expect(synTargetId).toBeDefined();

      let synSeed = 20261201;
      for (let s = 20261201; s < 20261500; s += 1) {
        const candidateState: RunState = {
          ...buildControlledSecretRunState({
            seed: s,
            kind: 'relic_cache',
            playerPos: { x: 5, y: 2 },
            revealed: true,
            claimed: false,
            relicSynergyMode: true,
          }),
          relics: [
            { id: synPartnerId!, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          ],
        };
        scene.runState = candidateState;
        scene.refreshViewModel();
        scene.dispatch({ type: 'move', dir: 'right' });
        const afterEval = evaluateRelicSynergies(scene.runState!.relics, CONTENT_PACK);
        if (afterEval.activeTiers.length > 0) {
          synSeed = s;
          break;
        }
      }

      const testState: RunState = {
        ...buildControlledSecretRunState({
          seed: synSeed,
          kind: 'relic_cache',
          playerPos: { x: 5, y: 2 },
          revealed: true,
          claimed: false,
          relicSynergyMode: true,
        }),
        relics: [
          { id: synPartnerId!, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
      };
      const evalBefore = evaluateRelicSynergies(testState.relics, CONTENT_PACK);
      expect(evalBefore.activeTiers.length).toBe(0);

      scene.runState = testState;
      scene.refreshViewModel();
      const synCompat = findSynergyCompatEl(activeEnv.host);
      const synStrip = activeEnv.host.findAll((el) => el.classList.contains('nc-synergy-strip'))[0];
      expect(synCompat?.getAttribute('data-relic-synergy-hud')).toBe('empty');
      expect(synStrip?.hidden).toBe(true);
      cueSpy.mockClear();

      scene.dispatch({ type: 'move', dir: 'right' }); // step onto (6, 2) -> secret_room_claimed!
      const claimedEv = scene.runState?.lastEvents.find((e) => e.type === 'secret_room_claimed');
      expect(claimedEv?.type).toBe('secret_room_claimed');
      expect(claimedEv?.type === 'secret_room_claimed' ? claimedEv.relicId : undefined).toBeTruthy();
      if (claimedEv?.type === 'secret_room_claimed' && claimedEv.relicId) {
        const relicDef = CONTENT_PACK.relics.find((r) => r.id === claimedEv.relicId);
        expect(scene.currentVm.latestEventLine).toContain(relicDef?.name ?? claimedEv.relicId);
        expect(scene.relicToast?.id).toBe(claimedEv.relicId);
        expect(scene.currentVm.relics.some((r) => r.id === claimedEv.relicId)).toBe(true);
        expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
        expect(scene.shrineBurst).not.toBeNull();

        const evalAfter = evaluateRelicSynergies(scene.runState!.relics, CONTENT_PACK);
        expect(evalAfter.activeTiers.length).toBeGreaterThan(0);
        expect(
          scene.currentVm.relicSynergies?.some((s) => s.tier === 1 || s.tier === 2),
        ).toBe(true);
        expect(synCompat?.getAttribute('data-relic-synergy-hud')).toBe('active');
        expect(synStrip?.hidden).toBe(false);
        expect((synStrip?.children.length ?? 0)).toBeGreaterThan(0);
      }

      // 3. Claim shrine_alcove -> heals damaged party, lowers hostility, updates HUD & plays 'heal' cue
      scene.runState = buildControlledSecretRunState({
        kind: 'shrine_alcove',
        playerPos: { x: 5, y: 2 },
        revealed: true,
        claimed: false,
        floorHostility: 30,
        damageParty: true,
      });
      const prevHpSum = scene.runState.party.members.reduce((sum, m) => sum + m.hp, 0);
      scene.refreshViewModel();
      cueSpy.mockClear();

      scene.dispatch({ type: 'move', dir: 'right' });
      const nextHpSum = scene.runState!.party.members.reduce((sum, m) => sum + m.hp, 0);
      expect(nextHpSum).toBeGreaterThan(prevHpSum);
      expect(scene.runState!.floorHostility).toBe(15);
      expect(scene.currentVm.dungeon.floorHostility).toBe(15);
      expect(scene.currentVm.party.reduce((s, m) => s + m.hp, 0)).toBe(nextHpSum);
      expect(scene.currentVm.latestEventLine).toContain('圣泉');
      expect(scene.currentVm.latestEventLine).toContain('-15');
      expect(cueSpy).toHaveBeenCalledWith('heal');

      // 4. Muted guard: reveal & claim secret room MUST NOT invoke secret SFX cues and every cue is silenced
      scene.audio.toggleMuted();
      expect(scene.audio.isMuted()).toBe(true);
      scene.runState = buildControlledSecretRunState({
        kind: 'lore_vault',
        playerPos: { x: 3, y: 2 },
        revealed: false,
        claimed: false,
        floorHostility: 25,
      });
      scene.refreshViewModel();
      cueSpy.mockClear();
      secretRevealSfxSpy.mockClear();
      scene.dispatch({ type: 'move', dir: 'right' });
      expect(secretRevealSfxSpy).not.toHaveBeenCalled();
      expect(cueSpy).not.toHaveBeenCalled();

      // Step into lore_vault while muted -> whisper still shows, hostility drops, 0 secret-claim audio calls & all audio suppressed
      scene.dispatch({ type: 'move', dir: 'right' });
      scene.dispatch({ type: 'move', dir: 'right' });
      scene.dispatch({ type: 'move', dir: 'right' });
      expect(scene.runState?.dungeon.secretRooms?.[0]?.claimed).toBe(true);
      expect(scene.runState?.floorHostility).toBe(15);
      expect(scene.currentVm.latestEventLine).toContain('暗阁');
      expect(secretRevealSfxSpy).not.toHaveBeenCalled();
      expect(cueSpy).not.toHaveBeenCalledWith('unlock-chime');
      expect(cueSpy).not.toHaveBeenCalledWith('heal');
      expect(cueSpy).not.toHaveBeenCalledWith('shield-break', { element: 'earth' });
      expect(cueSpy.mock.results.every((r) => r.value === false)).toBe(true);

      // 5. reducedStimulus (non-reducedMotion) guard: calm shorter burst, ZERO screen micro-shake translate
      scene.reducedStimulus = true;
      scene.runState = buildControlledSecretRunState({
        playerPos: { x: 3, y: 2 },
        revealed: false,
        claimed: false,
      });
      scene.refreshViewModel();
      stageSpy.reset();
      scene.dispatch({ type: 'move', dir: 'right' });
      expect(scene.secretRevealBurst).not.toBeNull();
      expect(scene.secretRevealBurst!.durationSec).toBeLessThanOrEqual(0.25);
      stageSpy.reset();
      scene.update(200, 40);
      scene.redrawStage();
      expect(
        stageSpy.translates.filter((tr) => Math.abs(tr.x) > 0.001 && Math.abs(tr.x) <= 2.6),
      ).toEqual([]);
    } finally {
      scene.dispose();
    }
    activeEnv.restore();

    // 5. OS prefers-reduced-motion (reducedStimulus) + explicit toggleMotionMode (reducedMotion) guards
    activeEnv = installFakeEnv({
      search: '?new=1&seed=20261201&secretRoom=1',
      reducedMotion: true,
    });
    const rmSpy = createGeometrySpyCtx();
    phaserTexturesState.nextCtx = rmSpy.ctx;
    const rmScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      update(time: number, delta: number): void;
      runState: RunState | null;
      reducedMotion: boolean;
      reducedStimulus: boolean;
      secretRevealBurst: { durationSec: number } | null;
      shrineBurst: unknown;
      toggleMotionMode(): void;
      refreshViewModel(): void;
      redrawStage(): void;
      dispatch(input: { type: 'move'; dir: 'right' }): void;
    };
    rmScene.create();
    try {
      // 5a. OS prefers-reduced-motion -> reducedStimulus active, zero micro-shake, calm short burst
      expect(rmScene.reducedStimulus).toBe(true);
      expect(rmScene.reducedMotion).toBe(false);
      rmScene.runState = buildControlledSecretRunState({
        playerPos: { x: 3, y: 2 },
        revealed: false,
        claimed: false,
      });
      rmScene.refreshViewModel();
      rmSpy.reset();
      rmScene.dispatch({ type: 'move', dir: 'right' });
      expect(rmScene.secretRevealBurst).not.toBeNull();
      expect(rmScene.secretRevealBurst!.durationSec).toBeLessThanOrEqual(0.25);
      rmSpy.reset();
      rmScene.update(16, 40);
      rmScene.redrawStage();
      expect(
        rmSpy.translates.filter((tr) => Math.abs(tr.x) > 0.001 && Math.abs(tr.x) <= 2.6),
      ).toEqual([]);

      // 5b. Explicit reducedMotion via toggleMotionMode() -> clears active burst & suppresses new bursts + shake
      rmScene.toggleMotionMode();
      expect(rmScene.reducedMotion).toBe(true);
      expect(rmScene.secretRevealBurst).toBeNull();

      rmScene.runState = buildControlledSecretRunState({
        playerPos: { x: 3, y: 2 },
        revealed: false,
        claimed: false,
      });
      rmScene.refreshViewModel();
      rmSpy.reset();
      rmScene.dispatch({ type: 'move', dir: 'right' });
      expect(rmScene.secretRevealBurst).toBeNull();
      expect(
        rmSpy.translates.filter((tr) => Math.abs(tr.x) > 0.001 && Math.abs(tr.x) <= 2.6),
      ).toEqual([]);
      // Stepping onto secret room claim tile under reducedMotion suppresses shrineBurst too
      rmScene.dispatch({ type: 'move', dir: 'right' });
      rmScene.dispatch({ type: 'move', dir: 'right' });
      rmScene.dispatch({ type: 'move', dir: 'right' });
      expect(rmScene.runState?.dungeon.secretRooms?.[0]?.claimed).toBe(true);
      expect(rmScene.shrineBurst).toBeNull();
    } finally {
      rmScene.dispose();
    }
  });
});

// =============================================================================
// 6. Lifecycle Cleanup / Leak Safety & Originality Hygiene
// =============================================================================

describe('SecretRoom Scene Wiring: Listener/Cache Leak Safety & Originality Hygiene', () => {
  it('enforces strict secretRoomMode === true opt-in (isolating both false & undefined), guards syncEliteTrialOverlay non-array/null entries, clears burst & cursor on real explore->battle transition and modal switches, cleans up all listeners & refs on dispose, and has zero forbidden terms', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261201&secretRoom=1' });
    const stageSpy = createGeometrySpyCtx();
    phaserTexturesState.nextCtx = stageSpy.ctx;

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      stageDungeonView: DungeonRenderView;
      codexModal: { open(c: UiViewModel['codex']): void; close(): void } | null;
      secretRevealBurst: unknown;
      lastSecretRoomsSource: unknown;
      refreshViewModel(): void;
      redrawStage(): void;
      syncEliteTrialOverlay(): void;
      getBackdropDungeonKey(width: number, height: number): string;
      handleStagePointerMove(pointer: { x: number; y: number; event?: { target?: unknown } }): void;
      handleStagePointerDown(pointer: {
        x: number;
        y: number;
        button?: number;
        event?: { target?: unknown };
      }): void;
      dispatch(input: { type: 'move'; dir: 'left' | 'right' }): void;
    };
    scene.create();
    const baseState = buildControlledSecretRunState({
      playerPos: { x: 3, y: 2 },
      revealed: false,
      claimed: false,
      relicSynergyMode: true,
    });
    scene.runState = baseState;
    scene.refreshViewModel();
    expect(scene.stageDungeonView.cells.find((c) => c.x === 4 && c.y === 2)?.marker).toBe('secret');
    expect(scene.getBackdropDungeonKey(VIEWPORT.width, VIEWPORT.height)).toContain('|sr:');

    // Toggling secretRoomMode -> false on same dungeon strips secret markers, backdrop key & whispers
    scene.runState = { ...baseState, secretRoomMode: false };
    scene.refreshViewModel();
    expect(scene.stageDungeonView.cells.find((c) => c.x === 4 && c.y === 2)?.marker).toBe('none');
    expect(scene.getBackdropDungeonKey(VIEWPORT.width, VIEWPORT.height)).not.toContain('|sr:');

    // [P1-3] Omitting secretRoomMode (secretRoomMode === undefined) MUST ALSO isolate all secret-room rendering, backdrop key, whispers & clicks!
    const { secretRoomMode: _omittedFlag, ...stateWithoutFlag } = baseState;
    const undefinedModeState: RunState = {
      ...stateWithoutFlag,
      lastEvents: [
        {
          type: 'secret_room_revealed',
          secretRoomId: 'secret_f1_01',
          kind: 'relic_cache',
          crackedWallPos: { x: 4, y: 2 },
          pos: { x: 6, y: 2 },
        },
      ],
    };
    expect('secretRoomMode' in undefinedModeState).toBe(false);
    scene.runState = undefinedModeState;
    scene.refreshViewModel();
    scene.redrawStage();
    expect(scene.stageDungeonView.cells.find((c) => c.x === 4 && c.y === 2)?.marker).toBe('none');
    expect(scene.lastSecretRoomsSource).toBeUndefined();
    expect(scene.getBackdropDungeonKey(VIEWPORT.width, VIEWPORT.height)).not.toContain('|sr:');
    expect(scene.currentVm.latestEventLine ?? '').not.toContain('暗室');
    const wallPtWhileUndefined = computeTileCenterInViewport(scene.stageDungeonView, 4, 2);
    scene.handleStagePointerMove({
      x: wallPtWhileUndefined.x,
      y: wallPtWhileUndefined.y,
      event: { target: mockCanvasObj },
    });
    expect(mockCanvasStyle.cursor).toBe('');
    scene.handleStagePointerDown({
      x: wallPtWhileUndefined.x,
      y: wallPtWhileUndefined.y,
      button: 0,
      event: { target: mockCanvasObj },
    });
    expect(scene.runState?.dungeon.secretRooms?.[0]?.revealed).toBe(false);

    // Re-enable with an unresolved encounter at (2, 2) so we can verify modal cursor reset AND real explore->battle transition!
    const stateWithEncounter: RunState = {
      ...baseState,
      secretRoomMode: true,
      dungeon: {
        ...baseState.dungeon,
        encounters: [
          {
            id: 'enc_battle_transition',
            speciesId: CONTENT_PACK.species[0]!.id,
            pos: { x: 2, y: 2 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 0,
            resolved: false,
          },
        ],
      },
    };
    scene.runState = stateWithEncounter;
    scene.refreshViewModel();
    const adjWallCenter = computeTileCenterInViewport(scene.stageDungeonView, 4, 2);
    scene.handleStagePointerMove({
      x: adjWallCenter.x,
      y: adjWallCenter.y,
      event: { target: mockCanvasObj },
    });
    expect(mockCanvasStyle.cursor).toBe('pointer');
    scene.codexModal?.open(scene.currentVm.codex);
    scene.refreshViewModel();
    expect(mockCanvasStyle.cursor).toBe('');
    scene.codexModal?.close();
    scene.refreshViewModel();

    // [P2-2] Reveal secret wall -> burst activates -> REAL explore->battle transition (step left into encounter at (2,2)) -> burst & cursor cleared!
    scene.dispatch({ type: 'move', dir: 'right' });
    expect(scene.runState?.phase).toBe('explore');
    expect(scene.runState?.dungeon.secretRooms?.[0]?.revealed).toBe(true);
    expect(scene.secretRevealBurst).not.toBeNull();

    scene.dispatch({ type: 'move', dir: 'left' });
    expect(scene.runState?.phase).toBe('battle');
    expect(scene.runState?.battle).not.toBeNull();
    expect(scene.secretRevealBurst).toBeNull();
    expect(mockCanvasStyle.cursor).toBe('');

    const listenersBeforeDispose = {
      win: activeEnv.windowListeners.length,
      doc: activeEnv.documentListeners.length,
      input: mockInputListeners.length,
    };
    expect(listenersBeforeDispose.win).toBeGreaterThan(0);
    expect(listenersBeforeDispose.input).toBeGreaterThan(0);

    scene.dispose();
    expect(scene.secretRevealBurst).toBeNull();
    expect(scene.lastSecretRoomsSource).toBeUndefined();
    expect(activeEnv.windowListeners.length).toBe(0);
    expect(activeEnv.documentListeners.length).toBe(0);
    expect(mockInputListeners.length).toBe(0);
    expect(mockCanvasStyle.cursor).toBe('');

    // [P1-3] Constructor path & source parity: opt-out boot (?secretRoom=0 -> secretRoomMode === undefined) leaves lastSecretRoomsSource undefined,
    // and ExploreScene.ts uses strict `secretRoomMode === true` opt-in everywhere (no loose `=== false` fallthrough)
    activeEnv.restore();
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261201&secretRoom=0' });
    phaserTexturesState.nextCtx = createGeometrySpyCtx().ctx;
    const bootScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      dispose(): void;
      runState: RunState | null;
      stageDungeonView: DungeonRenderView;
      lastSecretRoomsSource: unknown;
    };
    try {
      expect(bootScene.runState?.secretRoomMode).toBeUndefined();
      expect(bootScene.lastSecretRoomsSource).toBeUndefined();
      expect(bootScene.stageDungeonView.cells.some((c) => c.marker === 'secret')).toBe(false);
    } finally {
      bootScene.dispose();
    }

    // Strict opt-in & originality hygiene check on both touched files
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const exploreSrc = fs.readFileSync(path.join(repoRoot, 'src/scenes/ExploreScene.ts'), 'utf8');
    expect(exploreSrc).not.toContain('secretRoomMode === false');
    for (const rel of ['src/scenes/ExploreScene.ts', 'tests/secret-room-scene-wiring.test.ts']) {
      const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term found in ${rel}`).toBeNull();
    }
  });

  it('[P2-1] guards syncEliteTrialOverlay against non-array and null/undefined relicSynergies entries', () => {
    activeEnv = installFakeEnv({ search: '?new=1&seed=20261201&secretRoom=1&relicSynergy=1' });
    phaserTexturesState.nextCtx = createGeometrySpyCtx().ctx;

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      refreshViewModel(): void;
      syncEliteTrialOverlay(): void;
    };
    scene.create();
    try {
      const synCompat = findSynergyCompatEl(activeEnv.host);
      expect(synCompat).toBeDefined();
      scene.runState = buildControlledSecretRunState({
        playerPos: { x: 3, y: 2 },
        revealed: false,
        claimed: false,
        relicSynergyMode: true,
      });
      scene.refreshViewModel();

      for (const malformedSynergies of [
        null,
        'invalid',
        { tier: 1 },
        [null, undefined, { tier: 0 }],
      ]) {
        scene.currentVm = {
          ...scene.currentVm,
          relicSynergies: malformedSynergies as unknown as UiViewModel['relicSynergies'],
        };
        expect(() => scene.syncEliteTrialOverlay()).not.toThrow();
        expect(synCompat?.getAttribute('data-relic-synergy-hud')).toBe('empty');
      }

      scene.currentVm = {
        ...scene.currentVm,
        relicSynergies: [null, { tier: 1 }] as unknown as UiViewModel['relicSynergies'],
      };
      expect(() => scene.syncEliteTrialOverlay()).not.toThrow();
      expect(synCompat?.getAttribute('data-relic-synergy-hud')).toBe('active');
    } finally {
      scene.dispose();
    }
  });
});
