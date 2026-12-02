import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserInputEvents: Array<{ readonly event: string; readonly fn: unknown }> = [];
const phaserSceneEvents: Array<{ readonly event: string; readonly fn: unknown }> = [];
const phaserTexturesState = {
  exists: false,
  nextCtx: null as CanvasRenderingContext2D | null,
  refreshCount: 0,
  destroyedImages: 0,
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
            refresh: () => {
              phaserTexturesState.refreshCount += 1;
            },
          };
        },
      };
      public readonly add = {
        image: () => ({
          destroy: () => {
            phaserTexturesState.destroyedImages += 1;
          },
        }),
      };
      public readonly input = {
        on: (event: string, fn: unknown) => {
          phaserInputEvents.push({ event, fn });
        },
        off: (event: string, fn: unknown) => {
          const idx = phaserInputEvents.findIndex((e) => e.event === event && e.fn === fn);
          if (idx >= 0) phaserInputEvents.splice(idx, 1);
        },
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        once: (event: string, fn: unknown) => {
          phaserSceneEvents.push({ event, fn });
        },
        off: (event: string, fn: unknown) => {
          for (let i = phaserSceneEvents.length - 1; i >= 0; i -= 1) {
            if (phaserSceneEvents[i]?.event === event && phaserSceneEvents[i]?.fn === fn) {
              phaserSceneEvents.splice(i, 1);
            }
          }
        },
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
import { BATTLE_FIXED_ANCHORS, BATTLE_STAGE_SLOTS, SPRITE_SIZES, VIEWPORT } from '../src/render/coords';
import type { DungeonRenderView } from '../src/render/tiles';
import * as ExploreSceneModule from '../src/scenes/ExploreScene';
import { buildStageDungeonView, ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal';
import type { DungeonView, MinimapCellView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM + Recording Canvas2D Harness (Zero External Deps)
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
  public tabIndex = -1;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public title = '';
  public hidden = false;
  public disabled = false;
  private _className = '';
  private _textContent = '';
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerRecord[] = [];
  private readonly docState: DocState;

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

  constructor(tagName: string, docState: DocState) {
    super();
    this.tagName = tagName.toUpperCase();
    this.docState = docState;
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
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

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode instanceof FakeElement) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.isConnected = false;
      if (this.docState.activeElement !== null && child.contains(this.docState.activeElement)) {
        this.docState.activeElement = null;
      }
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
      if (this.docState.activeElement !== null && c.contains(this.docState.activeElement)) {
        this.docState.activeElement = null;
      }
    }
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
    this.isConnected = false;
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

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  public focus(): void {
    this.docState.activeElement = this;
  }

  public blur(): void {
    if (this.docState.activeElement === this) {
      this.docState.activeElement = null;
    }
  }

  public addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public click(): void {
    if (this.disabled) return;
    let cur: FakeElement | null = this;
    const event = {
      type: 'click',
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
    };
    while (cur !== null) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === 'click') {
          entry.listener(event);
        }
      }
      cur = cur.parentElement;
    }
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (matchesSimpleSelector(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (matchesSimpleSelector(child, selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (el: FakeElement): void => {
      if (pred(el)) out.push(el);
      for (const child of el.children) walk(child);
    };
    walk(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 100, height: 40, right: 100, bottom: 40 };
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || kind !== '2d') return null;
    return createRecordingCanvas().ctx;
  }
}

class FakeButtonElement extends FakeElement {
  constructor(docState: DocState) {
    super('button', docState);
    this.tabIndex = 0;
  }
}

function matchesSimpleSelector(el: FakeElement, sel: string): boolean {
  if (sel === '[role="dialog"]') return el.getAttribute('role') === 'dialog';
  if (sel === '[hidden]') return el.hidden;
  if (sel === 'button[data-slot-index]') {
    return el.tagName === 'BUTTON' && el.dataset.slotIndex !== undefined;
  }
  if (sel === 'button:not([disabled])') return el.tagName === 'BUTTON' && !el.disabled;
  if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
  return false;
}

interface RecordedTextDraw {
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
  readonly texts: RecordedTextDraw[];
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

  const texts: RecordedTextDraw[] = [];
  const fillRects: RecordedFillRect[] = [];
  const pathPoints: Array<{ readonly x: number; readonly y: number }> = [];
  const nonFinite: string[] = [];
  const shadowBlurs: number[] = [];

  let depth = 0;
  let state: TransformState = { tx: 0, ty: 0, sx: 1, sy: 1, alpha: 1 };
  const stack: TransformState[] = [];
  let font = '12px sans-serif';
  let shadowBlurVal = 0;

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
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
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
    beginPath() {},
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
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      check('ellipse', [x, y, rx, ry, rot, s, e]);
    },
    rect(x: number, y: number, w: number, h: number) {
      check('rect', [x, y, w, h]);
    },
    clip() {},
    fill() {},
    stroke() {},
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
    texts,
    fillRects,
    pathPoints,
    nonFinite,
    shadowBlurs,
    saveDepth: () => depth,
    reset() {
      texts.length = 0;
      fillRects.length = 0;
      pathPoints.length = 0;
      nonFinite.length = 0;
      shadowBlurs.length = 0;
      depth = 0;
      stack.length = 0;
      state = { tx: 0, ty: 0, sx: 1, sy: 1, alpha: 1 };
    },
  };
}

interface KeyDispatchResult {
  readonly defaultPrevented: boolean;
  readonly propagationStopped: boolean;
  readonly immediatePropagationStopped: boolean;
}

interface EnvHarness {
  readonly host: FakeElement;
  readonly docState: DocState;
  readonly windowListeners: ListenerRecord[];
  readonly docListeners: ListenerRecord[];
  readonly mqlListeners: Array<{ readonly type: string; readonly listener: unknown }>;
  readonly storage: Map<string, string>;
  dispatchWindowKeyDown(overrides: {
    readonly key: string;
    readonly code?: string;
    readonly repeat?: boolean;
    readonly shiftKey?: boolean;
    readonly defaultPrevented?: boolean;
    readonly target?: FakeElement | null;
  }): KeyDispatchResult;
  restore(): void;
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

let activeEnv: EnvHarness | null = null;

function installEnv(options?: { readonly search?: string }): EnvHarness {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  phaserInputEvents.length = 0;
  phaserSceneEvents.length = 0;
  phaserTexturesState.exists = false;
  phaserTexturesState.nextCtx = null;
  phaserTexturesState.refreshCount = 0;
  phaserTexturesState.destroyedImages = 0;

  const docState: DocState = { activeElement: null };
  const host = new FakeElement('div', docState);
  const storage = new Map<string, string>();
  const storageApi = {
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
  };
  const windowListeners: ListenerRecord[] = [];
  const docListeners: ListenerRecord[] = [];
  const mqlListeners: Array<{ readonly type: string; readonly listener: unknown }> = [];

  const doc = {
    get activeElement() {
      return docState.activeElement;
    },
    visibilityState: 'visible',
    body: host,
    createElement(tag: string) {
      const lower = tag.toLowerCase();
      if (lower === 'button') return new FakeButtonElement(docState);
      return new FakeElement(lower, docState);
    },
    getElementById: () => null,
    addEventListener(type: string, listener: (ev: unknown) => void, capture = false) {
      docListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture = false) {
      const idx = docListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: options?.search ?? '?new=1&seed=3' },
    localStorage: storageApi,
    matchMedia: (query: string) => ({
      matches: false,
      media: query,
      addEventListener(type: string, listener: unknown) {
        mqlListeners.push({ type, listener });
      },
      removeEventListener(type: string, listener: unknown) {
        const idx = mqlListeners.findIndex((e) => e.type === type && e.listener === listener);
        if (idx >= 0) mqlListeners.splice(idx, 1);
      },
    }),
    addEventListener(type: string, listener: (ev: unknown) => void, capture = false) {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture = false) {
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  const setGlobal = (k: string, v: unknown) => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setGlobal('Node', FakeNode);
  setGlobal('Element', FakeElement);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeButtonElement);
  setGlobal('document', doc);
  setGlobal('window', win);
  setGlobal('localStorage', storageApi);

  return {
    host,
    docState,
    windowListeners,
    docListeners,
    mqlListeners,
    storage,
    dispatchWindowKeyDown(overrides): KeyDispatchResult {
      let defaultPrevented = overrides.defaultPrevented ?? false;
      let propagationStopped = false;
      let immediatePropagationStopped = false;
      const ev = {
        key: overrides.key,
        code: overrides.code ?? overrides.key,
        repeat: overrides.repeat ?? false,
        shiftKey: overrides.shiftKey ?? false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        isComposing: false,
        target: overrides.target !== undefined ? overrides.target : (docState.activeElement ?? host),
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          propagationStopped = true;
        },
        stopImmediatePropagation() {
          immediatePropagationStopped = true;
        },
      };
      const ordered = [
        ...windowListeners.filter((l) => l.type === 'keydown' && l.capture),
        ...windowListeners.filter((l) => l.type === 'keydown' && !l.capture),
      ];
      for (const entry of ordered) {
        if (immediatePropagationStopped) break;
        entry.listener(ev);
      }
      return { defaultPrevented, propagationStopped, immediatePropagationStopped };
    },
    restore() {
      for (const key of DOM_GLOBALS) {
        const prev = saved.get(key);
        if (prev === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, prev);
        }
      }
    },
  };
}

function makeUnit(overrides: Partial<UnitView> & { readonly speciesId: string; readonly name: string }): UnitView {
  return {
    instanceId: overrides.instanceId ?? `uid_${overrides.speciesId}`,
    speciesId: overrides.speciesId,
    name: overrides.name,
    clan: overrides.clan ?? 'echo',
    element: overrides.element ?? 'water',
    side: overrides.side ?? 'ally',
    row: overrides.row ?? 'front',
    isActive: overrides.isActive ?? false,
    isBoss: overrides.isBoss ?? false,
    hp: overrides.hp ?? 44,
    maxHp: overrides.maxHp ?? 60,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 1,
    maxCharge: overrides.maxCharge ?? 4,
    affixes: overrides.affixes ?? [],
  };
}

function buildSamplePactRequest(): PactReplaceRequest {
  return {
    targetIndex: 0,
    targetName: '篆印灵',
    targetSpeciesId: 'seal_script',
    targetClan: 'seal',
    targetElement: 'metal',
    chancePct: 86,
    recommendedSlotIndex: 2,
    slots: [
      {
        slotIndex: 0,
        unit: makeUnit({ speciesId: 'echo_eave', name: '檐鸣兽', isActive: true, hp: 48, maxHp: 56 }),
        isLivingActive: true,
        isRecommended: false,
      },
      {
        slotIndex: 1,
        unit: makeUnit({
          speciesId: 'corrode_moss',
          name: '苔蚀兽',
          clan: 'corrode',
          element: 'wood',
          row: 'back',
          hp: 40,
          maxHp: 60,
        }),
        isLivingActive: false,
        isRecommended: false,
      },
      {
        slotIndex: 2,
        unit: makeUnit({
          speciesId: 'ember_candle',
          name: '残烛灵',
          clan: 'ember',
          element: 'fire',
          row: 'back',
          hp: 18,
          maxHp: 56,
        }),
        isLivingActive: false,
        isRecommended: true,
      },
    ],
  };
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function stepIntoEncounter(
  state: RunState,
  encounter: EncounterNode,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const occupied = new Set(
    encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
  );
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || occupied.has(`${px},${py}`)) continue;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  throw new Error(`Could not step into encounter ${encounter.id}`);
}

function findSeedWithEliteOnFloor1(startSeed = 1000): { readonly seed: number; readonly run: RunState; readonly elite: EncounterNode } {
  for (let seed = startSeed; seed < startSeed + 400; seed += 1) {
    const run = createRun(seed, {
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
      battleRewardMode: true,
    });
    const elite = run.dungeon.encounters.find((e) => !e.resolved && e.tier === 'elite');
    if (elite !== undefined) {
      return { seed, run, elite };
    }
  }
  throw new Error('Could not find seed with floor 1 elite');
}

function makeOneHitKillBattleState(battleState: RunState): RunState {
  return {
    ...battleState,
    party: {
      ...battleState.party,
      members: battleState.party.members.map((m, idx) =>
        idx === battleState.party.activeIndex
          ? { ...m, hp: m.maxHp, atk: Math.max(m.atk, 500), spd: 999, charge: m.maxCharge }
          : m,
      ),
    },
    battle: {
      ...battleState.battle!,
      enemies: battleState.battle!.enemies.map((e, idx) =>
        idx === 0 ? { ...e, hp: 1, shield: 0, spd: 1 } : { ...e, hp: 0, shield: 0 },
      ),
    },
  };
}

function buildGuaranteedPactFullPartyBattle(seed: number, targetSpeciesId = 'seal_script'): RunState {
  const base = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
    shrineChoiceMode: true,
    sanctuaryMode: true,
  });
  const enc = base.dungeon.encounters.find((e) => !e.resolved)!;
  const entered = stepIntoEncounter(base, enc, CONTENT_PACK);
  const targetDef = CONTENT_PACK.species.find((s) => s.id === targetSpeciesId)!;
  const origEnemy = entered.battle!.enemies[0]!;
  const readyEnemy: CreatureInstance = {
    ...origEnemy,
    speciesId: targetDef.id,
    element: targetDef.element,
    clan: targetDef.clan,
    hp: 1,
    maxHp: targetDef.baseStats.maxHp,
    shield: 0,
    weakness: 5,
    hostility: 0,
    spd: 1,
  };
  return {
    ...entered,
    floorHostility: 0,
    party: {
      ...entered.party,
      activeIndex: 0,
      members: entered.party.members.map((m) => ({ ...m, hp: m.maxHp, shield: 0, spd: 40 })),
    },
    battle: {
      ...entered.battle!,
      enemies: [readyEnemy],
      enemyShieldBroken: true,
      brokenEnemyUids: [readyEnemy.uid],
      enemyAdvantageHits: 2,
      enemyAdvantageHitsByUid: { [readyEnemy.uid]: 2 },
      pactTargetUid: readyEnemy.uid,
      pactFactors: {
        weakness: 5,
        sameClanCount: 0,
        hostility: 0,
        chanceBp: 9500,
        breakdown: {
          baseBp: targetDef.basePactBp ?? 2500,
          weaknessBp: 4000,
          sameClanBp: 0,
          hostilityPenaltyBp: 0,
        },
        bondCondition: targetDef.bondCondition ?? null,
        conditionMet: true,
      },
    },
  };
}

function rectsOverlap(
  a: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number },
  b: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number },
): boolean {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

afterEach(() => {
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// Task 1: Full-Party (3/3) Codex-Only Pact [0] (pactReplaceModal + ExploreScene)
// =============================================================================

describe('R51-A Task 1: Full-Party (3/3) Codex-Only Pact [0] 仅结契入谱（保留当前三兽）', () => {
  it('renders [0] footer button with exact classes/dataset/copy, handles click/Digit0/Numpad0/0/Enter/Space/Tab/repeat/defaultPrevented, and has zero forbidden terms', () => {
    activeEnv = installEnv();
    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();
    const onUiSound = vi.fn();
    const modal = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
      onUiSound,
    });
    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy);

    const request = buildSamplePactRequest();
    modal.open(request);

    // 1. Button DOM attributes, classes, dataset, copy, a11y & forbidden terms
    const codexBtn = activeEnv.host.findByClass('nc-pact-replace-codex-btn');
    expect(codexBtn).not.toBeNull();
    expect(codexBtn!.tagName).toBe('BUTTON');
    expect(codexBtn!.type).toBe('button');
    expect(codexBtn!.classList.contains('nc-btn')).toBe(true);
    expect(codexBtn!.classList.contains('nc-pact-replace-codex-btn')).toBe(true);
    expect(codexBtn!.parentElement?.classList.contains('nc-pact-replace-actions')).toBe(true);
    expect(codexBtn!.textContent).toBe('[0] 仅结契入谱（保留当前三兽）');
    expect(codexBtn!.dataset.slotIndex).toBe('-1');
    expect(codexBtn!.dataset.action).toBe('codex-only');
    expect(codexBtn!.title.trim().length).toBeGreaterThan(0);
    expect((codexBtn!.getAttribute('aria-label') ?? '').trim().length).toBeGreaterThan(0);

    const subtitle = activeEnv.host.findByClass('nc-pact-replace-subtitle');
    const hint = activeEnv.host.findByClass('nc-pact-replace-hint');
    expect(subtitle?.textContent).toContain('[0] 仅入谱不换阵');
    expect(findForbiddenTerm(codexBtn!.textContent)).toBeNull();
    expect(findForbiddenTerm(codexBtn!.title)).toBeNull();
    expect(findForbiddenTerm(codexBtn!.getAttribute('aria-label') ?? '')).toBeNull();
    expect(findForbiddenTerm(subtitle?.textContent ?? '')).toBeNull();
    expect(findForbiddenTerm(hint?.textContent ?? '')).toBeNull();

    // 2. Click invokes onSelectSlot(targetIndex, -1) and closes cleanly
    codexBtn!.click();
    expect(onSelectSlot).toHaveBeenCalledTimes(1);
    expect(onSelectSlot).toHaveBeenLastCalledWith(0, -1);
    expect(onUiSound).toHaveBeenLastCalledWith('confirm');
    expect(modal.isOpen()).toBe(false);

    // 3. Digit0, Numpad0, and key === '0' shortcuts respect defaultPrevented and repeat
    modal.open(request);
    for (const ignoredEv of [
      { code: 'Digit0', key: '0', defaultPrevented: true },
      { code: 'Numpad0', key: '0', defaultPrevented: true },
    ]) {
      const res = activeEnv.dispatchWindowKeyDown(ignoredEv);
      expect(res.propagationStopped).toBe(false);
      expect(res.immediatePropagationStopped).toBe(false);
    }
    expect(onSelectSlot).toHaveBeenCalledTimes(1);
    expect(modal.isOpen()).toBe(true);

    for (const repeatEv of [
      { code: 'Digit0', key: '0', repeat: true },
      { code: 'Numpad0', key: '0', repeat: true },
    ]) {
      downstreamSpy.mockClear();
      const res = activeEnv.dispatchWindowKeyDown(repeatEv);
      expect(res).toEqual({
        defaultPrevented: true,
        propagationStopped: true,
        immediatePropagationStopped: true,
      });
      expect(downstreamSpy).not.toHaveBeenCalled();
    }
    expect(onSelectSlot).toHaveBeenCalledTimes(1);
    expect(modal.isOpen()).toBe(true);

    // Non-repeat Digit0
    downstreamSpy.mockClear();
    const d0 = activeEnv.dispatchWindowKeyDown({ code: 'Digit0', key: '0' });
    expect(d0).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(downstreamSpy).not.toHaveBeenCalled();
    expect(onSelectSlot).toHaveBeenCalledTimes(2);
    expect(onSelectSlot).toHaveBeenLastCalledWith(0, -1);
    expect(modal.isOpen()).toBe(false);

    // Non-repeat Numpad0
    modal.open(request);
    const np0 = activeEnv.dispatchWindowKeyDown({ code: 'Numpad0', key: '0' });
    expect(np0).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(onSelectSlot).toHaveBeenCalledTimes(3);
    expect(onSelectSlot).toHaveBeenLastCalledWith(0, -1);
    expect(modal.isOpen()).toBe(false);

    // key === '0' fallback when code is custom
    modal.open(request);
    const key0 = activeEnv.dispatchWindowKeyDown({ code: '', key: '0' });
    expect(key0).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(onSelectSlot).toHaveBeenCalledTimes(4);
    expect(onSelectSlot).toHaveBeenLastCalledWith(0, -1);
    expect(modal.isOpen()).toBe(false);

    // 4. Tab / Shift+Tab / Enter / Space traversal includes [0] button cleanly
    modal.open(request);
    const slotButtons = activeEnv.host.findAll((el) => el.classList.contains('nc-pact-replace-slot'));
    const cancelBtn = activeEnv.host.findByClass('nc-pact-replace-cancel')!;

    // Non-wrapping Tab from slot 2 -> codexOnlyBtn (no preventDefault, stops propagation)
    slotButtons[2]!.focus();
    const tabToCodex = activeEnv.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab' });
    expect(tabToCodex.defaultPrevented).toBe(false);
    expect(tabToCodex.propagationStopped).toBe(true);
    expect(tabToCodex.immediatePropagationStopped).toBe(true);

    // Non-wrapping Tab & Shift+Tab while focused on codexOnlyBtn
    codexBtn!.focus();
    const tabFromCodex = activeEnv.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab' });
    expect(tabFromCodex.defaultPrevented).toBe(false);
    expect(tabFromCodex.propagationStopped).toBe(true);
    expect(tabFromCodex.immediatePropagationStopped).toBe(true);

    const shiftTabFromCodex = activeEnv.dispatchWindowKeyDown({
      code: 'Tab',
      key: 'Tab',
      shiftKey: true,
    });
    expect(shiftTabFromCodex.defaultPrevented).toBe(false);
    expect(shiftTabFromCodex.propagationStopped).toBe(true);
    expect(shiftTabFromCodex.immediatePropagationStopped).toBe(true);

    // ArrowRight from slot 2 lands on codexOnlyBtn; next ArrowRight lands on cancelBtn
    slotButtons[2]!.focus();
    activeEnv.dispatchWindowKeyDown({ code: 'ArrowRight', key: 'ArrowRight' });
    expect(activeEnv.docState.activeElement).toBe(codexBtn);
    activeEnv.dispatchWindowKeyDown({ code: 'ArrowRight', key: 'ArrowRight' });
    expect(activeEnv.docState.activeElement).toBe(cancelBtn);

    // Spacebar on focused codexOnlyBtn preserves native button click (defaultPrevented === false)
    codexBtn!.focus();
    const spaceRes = activeEnv.dispatchWindowKeyDown({ code: 'Space', key: ' ' });
    expect(spaceRes.defaultPrevented).toBe(false);

    // Enter while focused on codexOnlyBtn confirms slotIndex -1 (NOT recommended slot 2!)
    const enterRes = activeEnv.dispatchWindowKeyDown({ code: 'Enter', key: 'Enter' });
    expect(enterRes).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(onSelectSlot).toHaveBeenCalledTimes(5);
    expect(onSelectSlot).toHaveBeenLastCalledWith(0, -1);
    expect(modal.isOpen()).toBe(false);

    modal.destroy();
    // Clicking after destroy does nothing
    codexBtn!.click();
    expect(onSelectSlot).toHaveBeenCalledTimes(5);
  });

  it('ExploreScene dispatches { type: attempt_pact, targetIndex, replaceSlotIndex: -1 } via [0], keeps all 3 squad members intact, binds into Codex, and blocks Digit0/Numpad0 stage leaks', () => {
    activeEnv = installEnv({ search: '?new=1&seed=9105' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      pactReplaceModal: { isOpen(): boolean } | null;
      refreshViewModel(): void;
      onKeyDown(ev: KeyboardEvent): void;
    };
    scene.create();

    try {
      // Find a deterministic seed where attempt_pact succeeds cleanly
      let chosenState: RunState | null = null;
      for (let seed = 9101; seed < 9160; seed += 1) {
        const candidate = buildGuaranteedPactFullPartyBattle(seed, 'seal_script');
        const probe = step(
          candidate,
          { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
          CONTENT_PACK,
        );
        if (probe.lastEvents.some((ev) => ev.type === 'pact_resolved' && ev.succeeded)) {
          chosenState = candidate;
          break;
        }
      }
      expect(chosenState).not.toBeNull();
      const beforeParty = chosenState!.party.members;
      const beforeBoundCount = chosenState!.codex.pactedSpeciesCount;

      scene.runState = chosenState;
      scene.refreshViewModel();

      // Open PactReplaceModal via [P]
      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'p' });
      expect(scene.pactReplaceModal?.isOpen()).toBe(true);

      // Direct stage onKeyDown guard while modal is open must swallow Digit0/Numpad0 cleanly
      const directPrevent = vi.fn();
      scene.onKeyDown({
        code: 'Digit0',
        key: '0',
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        defaultPrevented: false,
        target: null,
        preventDefault: directPrevent,
      } as unknown as KeyboardEvent);
      expect(directPrevent).toHaveBeenCalledTimes(1);
      expect(scene.runState?.tick).toBe(chosenState!.tick);

      // Press Digit0 through window capture -> triggers Codex-only bind!
      const res = activeEnv.dispatchWindowKeyDown({ code: 'Digit0', key: '0' });
      expect(res.defaultPrevented).toBe(true);
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      expect(scene.runState!.party.members).toEqual(beforeParty);
      expect(scene.runState!.codex.entries['seal_script']?.pactedCount).toBeGreaterThanOrEqual(1);
      expect(scene.runState!.codex.pactedSpeciesCount).toBe(beforeBoundCount + 1);
      expect(scene.runState!.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
      expect(scene.runState!.stats.newlyPactedSpeciesIds).toContain('seal_script');
      expect(scene.currentVm.latestEventLine ?? '').not.toContain('已替换');
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Task 2: ?battleReward=1 Opt-In & pendingBattleReward Wiring
// =============================================================================

describe('R51-A Task 2: parseBattleRewardModeQuery, ?battleReward=1 Opt-In & pendingBattleReward Symmetry', () => {
  it('parses battleReward query flag case-insensitively, defaults false, and ignores hash fragments', () => {
    const parseBattleRewardModeQuery = (
      ExploreSceneModule as { parseBattleRewardModeQuery?: (search: string) => boolean }
    ).parseBattleRewardModeQuery;
    expect(typeof parseBattleRewardModeQuery).toBe('function');

    expect(parseBattleRewardModeQuery!('')).toBe(false);
    expect(parseBattleRewardModeQuery!('?seed=3')).toBe(false);
    expect(parseBattleRewardModeQuery!('?new=1&seed=3')).toBe(false);
    expect(parseBattleRewardModeQuery!('?battleReward=0')).toBe(false);
    expect(parseBattleRewardModeQuery!('?battleReward=false')).toBe(false);
    expect(parseBattleRewardModeQuery!('?battleReward=yes')).toBe(false);
    expect(parseBattleRewardModeQuery!('?seed=3#battleReward=1')).toBe(false);

    expect(parseBattleRewardModeQuery!('?battleReward=1')).toBe(true);
    expect(parseBattleRewardModeQuery!('?battleReward=true')).toBe(true);
    expect(parseBattleRewardModeQuery!('?battlereward=1')).toBe(true);
    expect(parseBattleRewardModeQuery!('?BATTLEREWARD=TRUE')).toBe(true);
    expect(parseBattleRewardModeQuery!('?new=1&seed=3&battleReward=1#anchor')).toBe(true);
    expect(parseBattleRewardModeQuery!('battleReward=true#hash')).toBe(true);
  });

  it('enables battleRewardMode on default browser URL (7-mode default), disables on ?legacy=1 & ?battleReward=0 with 0 drift, disables in preview mode, and preserves across restarts', () => {
    // Director-mandated browser 7-mode default after R51 post-battle reward modal merge:
    // default browser entry now enables all 7 mature opt-in modes (including battleRewardMode),
    // while ?legacy=1 restores the pure 0-mode baseline and ?battleReward=0 explicitly opts out.
    // 1a. Default URL -> enables battleRewardMode: true alongside the other 6 mature modes (0 drift vs 7-mode createRun)
    activeEnv = installEnv({ search: '?new=1&seed=3' });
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
      expect(defaultScene.runState!.battleRewardMode).toBe(true);
      const expectedDefault7Mode = createRun(3, {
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
      expect(stateHash(defaultScene.runState!)).toBe(stateHash(expectedDefault7Mode));

      defaultScene.launchHubRun({ seedOverride: 7777 });
      expect(defaultScene.runState!.battleRewardMode).toBe(true);
    } finally {
      defaultScene.dispose();
    }
    activeEnv.restore();

    // 1b. ?legacy=1 -> battleRewardMode & all other mature modes strictly omitted (0 drift vs pure createRun),
    // while restarting from a resumed save carrying battleRewardMode: true still preserves it
    activeEnv = installEnv({ search: '?legacy=1&new=1&seed=3' });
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
      expect('battleRewardMode' in legacyScene.runState!).toBe(false);
      const expectedPureBaseline = createRun(3, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: legacyScene.runState!.maxFloors,
        content: CONTENT_PACK,
        rollStarterAffixes: true,
      });
      expect(stateHash(legacyScene.runState!)).toBe(stateHash(expectedPureBaseline));

      legacyScene.runState = { ...legacyScene.runState!, battleRewardMode: true };
      legacyScene.launchHubRun({ seedOverride: 7778 });
      expect(legacyScene.runState!.battleRewardMode).toBe(true);
    } finally {
      legacyScene.dispose();
    }
    activeEnv.restore();

    // 1c. Explicit ?battleReward=0 -> omits battleRewardMode (0 drift vs 6-mode createRun),
    // and keeps it OFF even when restarting from a state with battleRewardMode: true
    activeEnv = installEnv({ search: '?new=1&seed=3&battleReward=0' });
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
      expect('battleRewardMode' in optOutScene.runState!).toBe(false);
      const expected6Mode = createRun(3, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: optOutScene.runState!.maxFloors,
        content: CONTENT_PACK,
        rollStarterAffixes: true,
        shrineChoiceMode: true,
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        floorThemeMode: true,
        dedupeFloorEncounters: true,
        relicSynergyMode: true,
        eliteTrialMode: true,
        altarMode: true,
        secretRoomMode: true,
      });
      expect(stateHash(optOutScene.runState!)).toBe(stateHash(expected6Mode));

      optOutScene.runState = { ...optOutScene.runState!, battleRewardMode: true };
      optOutScene.launchHubRun({ seedOverride: 7779 });
      expect('battleRewardMode' in optOutScene.runState!).toBe(false);
    } finally {
      optOutScene.dispose();
    }
    activeEnv.restore();

    // 2. Preview mode ignores ?battleReward=1
    activeEnv = installEnv({ search: '?preview=dungeon&battleReward=1' });
    const previewScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      battleRewardModeEnabled?: boolean;
      dispose(): void;
    };
    try {
      expect(previewScene.battleRewardModeEnabled).toBe(false);
    } finally {
      previewScene.dispose();
    }
    activeEnv.restore();

    // 3. Live ?legacy=1&battleReward=1 enables battleRewardMode and preserves across restarts
    activeEnv = installEnv({ search: '?legacy=1&new=1&seed=20261202&battleReward=1' });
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
      expect(liveScene.runState?.battleRewardMode).toBe(true);
      liveScene.launchHubRun({ seedOverride: 20261203 });
      expect(liveScene.runState?.battleRewardMode).toBe(true);
      expect(liveScene.runState?.seed).toBe(20261203);
    } finally {
      liveScene.dispose();
    }
  });

  it('opens shrineOfferModal on pendingBattleReward, blocks explore movement/wait/interact/lead-swap until choose_reward resolves, and plays existing audio cues on claim & skip', () => {
    const { seed, run, elite } = findSeedWithEliteOnFloor1();
    const eliteBattle = makeOneHitKillBattleState(stepIntoEncounter(run, elite, CONTENT_PACK));

    activeEnv = installEnv({ search: `?new=1&seed=${seed}&battleReward=1` });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      shrineOfferModal: { isOpen(): boolean } | null;
      audio: { playCue(cue: string, opts?: unknown): unknown };
      refreshViewModel(): void;
      dispatch(input: unknown): void;
      onKeyDown(ev: KeyboardEvent): void;
    };
    scene.create();

    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      scene.runState = eliteBattle;
      scene.refreshViewModel();

      // Win elite battle -> opens pendingBattleReward & shrineOfferModal
      scene.dispatch({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });
      expect(scene.runState?.phase).toBe('explore');
      expect(scene.runState?.pendingBattleReward).toBeDefined();
      expect(scene.runState?.pendingBattleReward?.source).toBe('elite');
      expect(scene.runState?.pendingBattleReward?.relicIds).toHaveLength(2);
      expect(scene.shrineOfferModal?.isOpen()).toBe(true);

      const cards = activeEnv.host.findAll((el) => el.classList.contains('nc-shrine-card'));
      expect(cards).toHaveLength(2);

      // Explore movement, wait, interact, and lead swap MUST be blocked while pendingBattleReward is open
      const pendingTick = scene.runState!.tick;
      const pendingPos = { ...scene.runState!.dungeon.playerPos };
      const pendingActive = scene.runState!.party.activeIndex;
      for (const blocked of [
        { code: 'ArrowRight', key: 'ArrowRight' },
        { code: 'KeyD', key: 'd' },
        { code: 'Space', key: ' ' },
        { code: 'KeyE', key: 'e' },
      ]) {
        activeEnv.dispatchWindowKeyDown(blocked);
      }
      expect(scene.runState!.tick).toBe(pendingTick);
      expect(scene.runState!.dungeon.playerPos).toEqual(pendingPos);
      expect(scene.runState!.party.activeIndex).toBe(pendingActive);

      // Save pending snapshot for both claim & skip branches
      const pendingSnapshot = scene.runState!;

      // Branch A: Claim option 0 via [1] -> resolves battle_reward_claimed, plays unlock-chime, omits redundant relicToast, closes modal, unblocks explore
      cueSpy.mockClear();
      activeEnv.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
      expect(scene.runState!.pendingBattleReward).toBeUndefined();
      expect(scene.shrineOfferModal?.isOpen()).toBe(false);
      expect(scene.runState!.relics.map((r) => r.id)).toContain(
        pendingSnapshot.pendingBattleReward!.relicIds[0],
      );
      expect(scene.currentVm.relicToast ?? null).toBeNull();
      expect((scene as unknown as { relicToast: unknown }).relicToast).toBeNull();
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');

      // Explore wait works again once resolved
      const stepsBefore = scene.runState!.stats.stepsTaken;
      activeEnv.dispatchWindowKeyDown({ code: 'Space', key: ' ' });
      expect(scene.runState!.stats.stepsTaken).toBe(stepsBefore + 1);

      // Branch B: Skip via [0] -> resolves battle_reward_skipped, plays ui-click focus cue, grants 0 relics, unblocks explore
      scene.runState = pendingSnapshot;
      scene.refreshViewModel();
      expect(scene.shrineOfferModal?.isOpen()).toBe(true);
      cueSpy.mockClear();
      activeEnv.dispatchWindowKeyDown({ code: 'Digit0', key: '0' });
      expect(scene.runState!.pendingBattleReward).toBeUndefined();
      expect(scene.shrineOfferModal?.isOpen()).toBe(false);
      expect(scene.runState!.relics).toEqual(pendingSnapshot.relics);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      const stepsBeforeAfterSkip = scene.runState!.stats.stepsTaken;
      activeEnv.dispatchWindowKeyDown({ code: 'Space', key: ' ' });
      expect(scene.runState!.stats.stepsTaken).toBe(stepsBeforeAfterSkip + 1);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Task 3: buildStageDungeonView isCorridor Bridge
// =============================================================================

describe('R51-A Task 3: buildStageDungeonView forwards MinimapCellView.isCorridor cleanly', () => {
  it('forwards isCorridor true/false and omits the key when undefined, matching liveAdapter corridor tiles end-to-end', () => {
    const cells: MinimapCellView[] = [
      { x: 0, y: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, isCorridor: true },
      { x: 1, y: 0, walkable: true, fog: 'visible', marker: 'relic', hasLantern: true, isCorridor: false },
      { x: 2, y: 0, walkable: false, fog: 'explored', marker: 'none', hasLantern: false },
    ];
    const syntheticDungeon: DungeonView = {
      floor: 2,
      maxFloor: 5,
      floorTitle: '第 2 层',
      width: 3,
      height: 1,
      playerX: 1,
      playerY: 0,
      turn: 1,
      cells,
    };

    const view: DungeonRenderView = buildStageDungeonView(syntheticDungeon);
    expect(view.cells[0]?.isCorridor).toBe(true);
    expect(view.cells[1]?.isCorridor).toBe(false);
    expect('isCorridor' in view.cells[2]!).toBe(false);
    expect(view.cells[2]?.isCorridor).toBeUndefined();

    // End-to-end check on real createRun -> projectRunStateToViewModel -> buildStageDungeonView
    const run = createRun(20261201, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const stageView = buildStageDungeonView(vm.dungeon);
    const corridorCount = stageView.cells.filter((c) => c.isCorridor === true).length;
    const roomCount = stageView.cells.filter((c) => c.walkable && c.isCorridor === false).length;
    expect(corridorCount).toBeGreaterThan(0);
    expect(roomCount).toBeGreaterThan(0);
    for (let i = 0; i < stageView.cells.length; i += 1) {
      const tile = run.dungeon.tiles[i];
      expect(stageView.cells[i]?.isCorridor).toBe(tile === 'corridor');
    }
  });
});

// =============================================================================
// Task 4: ExploreScene create() Re-entry & launchHubRun() Cache Cleanup
// =============================================================================

describe('R51-A Task 4: ExploreScene create() Re-entry Cleanup & launchHubRun() Battle Cache Reset', () => {
  it('tears down prior DOM overlays and window/document/input/mql listeners when create() is re-entered without SHUTDOWN', () => {
    activeEnv = installEnv({ search: '?new=1&seed=3' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      handleSceneShutdown: () => void;
    };

    scene.create();
    const domChildCountAfterFirst = activeEnv.host.children.length;
    const winListenerCountAfterFirst = activeEnv.windowListeners.length;
    const docListenerCountAfterFirst = activeEnv.docListeners.length;
    const mqlListenerCountAfterFirst = activeEnv.mqlListeners.length;
    const inputListenerCountAfterFirst = phaserInputEvents.length;
    const containerListenerCountAfterFirst = activeEnv.host.listeners.length;

    expect(domChildCountAfterFirst).toBeGreaterThanOrEqual(7);
    expect(winListenerCountAfterFirst).toBeGreaterThan(0);
    expect(inputListenerCountAfterFirst).toBe(4);

    // Re-enter create() directly WITHOUT firing SHUTDOWN first
    scene.create();
    try {
      expect(activeEnv.host.children.length).toBe(domChildCountAfterFirst);
      expect(activeEnv.windowListeners.length).toBe(winListenerCountAfterFirst);
      expect(activeEnv.docListeners.length).toBe(docListenerCountAfterFirst);
      expect(activeEnv.mqlListeners.length).toBe(mqlListenerCountAfterFirst);
      expect(phaserInputEvents.length).toBe(inputListenerCountAfterFirst);
      expect(activeEnv.host.listeners.length).toBe(containerListenerCountAfterFirst);
      expect(phaserTexturesState.destroyedImages).toBeGreaterThanOrEqual(1);
    } finally {
      scene.dispose();
    }

    expect(activeEnv.host.children.length).toBe(0);
    expect(activeEnv.windowListeners.length).toBe(0);
    expect(activeEnv.docListeners.length).toBe(0);
    expect(activeEnv.mqlListeners.length).toBe(0);
    expect(phaserInputEvents.length).toBe(0);
    expect(activeEnv.host.listeners.length).toBe(0);
  });

  it('clears module-level lastResolvedBattleRef / lastResolvedBattleUnits inside launchHubRun()', () => {
    activeEnv = installEnv({ search: '?new=1&seed=3' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      refreshViewModel(): void;
      redrawStage(): void;
      launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
    };
    const rec = createRecordingCanvas();
    phaserTexturesState.nextCtx = rec.ctx;
    scene.create();

    try {
      const battleRun = buildGuaranteedPactFullPartyBattle(9105, 'seal_script');
      scene.runState = battleRun;
      scene.refreshViewModel();
      scene.redrawStage();

      const oldBattleRef = scene.currentVm.battle;
      expect(oldBattleRef).not.toBeNull();

      // Restarting via launchHubRun must clear module-level lastResolvedBattleRef/lastResolvedBattleUnits
      scene.launchHubRun({ seedOverride: 9106 });
      expect(scene.runState?.phase).toBe('explore');
      expect(scene.runState?.seed).toBe(9106);

      // Verify source contract + zero stale retention
      const debugGetter = (
        ExploreSceneModule as {
          getResolvedBattleCacheRefForTest?: () => unknown;
        }
      ).getResolvedBattleCacheRefForTest;
      if (typeof debugGetter === 'function') {
        expect(debugGetter()).toBeNull();
      } else {
        // Also verify statically that launchHubRun explicitly clears both module-level refs
        const fs = require('node:fs') as typeof import('node:fs');
        const path = require('node:path') as typeof import('node:path');
        const src = fs.readFileSync(
          path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
          'utf8',
        );
        const launchIdx = src.indexOf('private launchHubRun(');
        const launchEnd = src.indexOf('private toggleCodex(', launchIdx);
        const launchBody = src.slice(launchIdx, launchEnd);
        expect(launchBody).toContain('lastResolvedBattleRef = null');
        expect(launchBody).toContain('lastResolvedBattleUnits = null');
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Task 5: Lift Round-1 / Boss-Entry Banner Clear of Front Sprites
// =============================================================================

describe('R51-A Task 5: Round-1 / Boss-Entry Banner Lifted Clear of Front Sprites & Plates', () => {
  it('draws Round-1 and Boss-Entry banners strictly below turnOrderRail (Y=68..96), above front-row ally/foe heads (Y=248), and non-overlapping with foePrimaryPlate (X=646..914, Y=104..194)', () => {
    const computeLayout = (
      ExploreSceneModule as {
        computeBattleArriveBannerLayout?: (
          w: number,
          h: number,
        ) => {
          readonly boxLeft: number;
          readonly boxWidth: number;
          readonly centerX: number;
          readonly centerY: number;
          readonly translateX: number;
          readonly translateY: number;
        };
      }
    ).computeBattleArriveBannerLayout;
    expect(typeof computeLayout).toBe('function');

    activeEnv = installEnv({ search: '?new=1&seed=3' });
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
      const battleRun = buildGuaranteedPactFullPartyBattle(9105, 'seal_stele');
      scene.runState = battleRun;
      scene.refreshViewModel();

      const plate = BATTLE_FIXED_ANCHORS.foePrimaryPlate;
      const plateRect = {
        x0: plate.cx - plate.width * 0.5,
        y0: plate.y,
        x1: plate.cx + plate.width * 0.5,
        y1: plate.y + plate.height,
      };
      const halfPortrait = SPRITE_SIZES.portrait * 0.5;
      const allyFrontRect = {
        x0: BATTLE_STAGE_SLOTS.allyFront.x - halfPortrait,
        y0: BATTLE_STAGE_SLOTS.allyFront.y - halfPortrait,
        x1: BATTLE_STAGE_SLOTS.allyFront.x + halfPortrait,
        y1: BATTLE_STAGE_SLOTS.allyFront.y + halfPortrait,
      };
      const foeFrontRect = {
        x0: BATTLE_STAGE_SLOTS.foeFront.x - halfPortrait,
        y0: BATTLE_STAGE_SLOTS.foeFront.y - halfPortrait,
        x1: BATTLE_STAGE_SLOTS.foeFront.x + halfPortrait,
        y1: BATTLE_STAGE_SLOTS.foeFront.y + halfPortrait,
      };

      // Check both Normal ('第 1 回合') and Boss ('镇守遭遇 · 第 1 回合') at peak pop-in scale & settled scale
      for (const cfg of [
        { isBoss: false, advanceSec: 0.57, expectedTitle: '第 1 回合', enemyName: '苔蚀兽' },
        { isBoss: false, advanceSec: 0.72, expectedTitle: '第 1 回合', enemyName: '苔蚀兽' },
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
        expect(scene.battleEntrance.getSnapshot().bannerAlpha).toBeGreaterThan(0.05);

        rec.reset();
        scene.redrawStage();

        expect(rec.saveDepth()).toBe(0);
        expect(rec.nonFinite).toEqual([]);
        expect(rec.shadowBlurs).toEqual([]);

        // Match the ceremonial >= 22px serif arrive banner title (distinct from 12px turn-order rail label)
        const titleDraw = rec.texts.find((t) => {
          if (t.op !== 'fillText' || t.text !== cfg.expectedTitle) return false;
          const m = /(\d+)px/.exec(t.font);
          return m !== null && Number(m[1]) >= 22;
        });
        expect(titleDraw, `Expected >=22px banner title "${cfg.expectedTitle}"`).toBeDefined();

        // Banner center Y (title is at local y = -13 when subtitle is present)
        const bannerCenterY = titleDraw!.screenY + 13 * titleDraw!.scaleY;
        const halfH = 42 * titleDraw!.scaleY;
        const bannerTop = bannerCenterY - halfH;
        const bannerBottom = bannerCenterY + halfH;
        const layout = computeLayout!(VIEWPORT.width, VIEWPORT.height);
        const bannerBoxRect = {
          x0: layout.boxLeft,
          y0: bannerTop,
          x1: layout.boxLeft + layout.boxWidth,
          y1: bannerBottom,
        };

        // 1. Strictly below Fixed Anchor #1 turn-order rail (Y = 68..96px)
        expect(bannerTop).toBeGreaterThan(96);
        // 2. Strictly above front-row ally & foe sprite heads (Y = 248px)
        expect(bannerBottom).toBeLessThan(allyFrontRect.y0);
        expect(bannerBottom).toBeLessThan(foeFrontRect.y0);
        // 3. Zero collision with drawEnemyStatusPlate (X = 646..914, Y = 104..194)
        expect(rectsOverlap(bannerBoxRect, plateRect)).toBe(false);
        expect(rectsOverlap(bannerBoxRect, allyFrontRect)).toBe(false);
        expect(rectsOverlap(bannerBoxRect, foeFrontRect)).toBe(false);
      }

      // Wipe phase (renderScene === 'battle' at wp >= 0.5) MUST remain full-viewport 1280x720 untranslated!
      scene.battleEntrance.start({
        isBoss: false,
        reducedMotion: false,
        enemyWorldPos: { x: 6, y: 5 },
        playerWorldPos: { x: 5, y: 5 },
        enemyName: '苔蚀兽',
        seed: 42,
      });
      scene.battleEntrance.update(0.38); // exact wipe midpoint (wp === 0.5, renderScene === 'battle')
      expect(scene.battleEntrance.getSnapshot().phase).toBe('wipe');
      expect(scene.battleEntrance.getSnapshot().renderScene).toBe('battle');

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
});
