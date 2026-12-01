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
import { VIEWPORT } from '../src/render/coords';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type Direction, type EliteTrialNode, type RunState } from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  RelicSynergyBadgeView,
  ShrineOfferOptionView,
  UiViewModel,
} from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM + Recording Canvas Harness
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

  public dispatch(type: string, eventInit: Record<string, unknown> = {}): void {
    const event: Record<string, unknown> = {
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault(): void {
        this.defaultPrevented = true;
      },
      stopPropagation(): void {},
      ...eventInit,
    };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === type) {
          event.currentTarget = cur;
          entry.listener(event);
        }
      }
      cur = cur.parentNode;
    }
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

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (matchesSimpleSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public findByClass(className: string): FakeElement | null {
    if (this.classList.contains(className)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(className);
      if (hit !== null) return hit;
    }
    return null;
  }

  public findAllByClass(className: string, out: FakeElement[] = []): FakeElement[] {
    if (this.classList.contains(className)) out.push(this);
    for (const c of this.children) c.findAllByClass(className, out);
    return out;
  }

  public querySelector(sel: string): FakeElement | null {
    const all = this.querySelectorAll(sel);
    return all[0] ?? null;
  }

  public querySelectorAll(sel: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (el: FakeElement): void => {
      if (matchesSimpleSelector(el, sel)) out.push(el);
      for (const c of el.children) visit(c);
    };
    for (const c of this.children) visit(c);
    return out;
  }

  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || kind !== '2d') return null;
    return createRecordingCanvas().ctx;
  }
}

function matchesSimpleSelector(el: FakeElement, sel: string): boolean {
  const s = sel.trim();
  if (s === 'button[data-relic-id]') {
    return el.tagName === 'BUTTON' && el.dataset.relicId !== undefined;
  }
  if (s === 'button[data-synergy-tag]') {
    return el.tagName === 'BUTTON' && el.dataset.synergyTag !== undefined;
  }
  if (s === 'button:not([disabled])') {
    return el.tagName === 'BUTTON' && !el.disabled;
  }
  if (s.startsWith('.')) {
    return el.classList.contains(s.slice(1));
  }
  return el.tagName === s.toUpperCase();
}

interface RecordedCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: string[];
  readonly saveDepth: () => number;
}

function createRecordingCanvas(): RecordedCanvas {
  const texts: string[] = [];
  let depth = 0;
  const noop = (): void => {};
  const grad = { addColorStop: noop };
  const ctx: Record<string, unknown> = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    fillStyle: '#111622',
    strokeStyle: '#657BA8',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '12px monospace',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowBlur: 0,
    save: () => {
      depth += 1;
    },
    restore: () => {
      depth -= 1;
    },
    scale: noop,
    translate: noop,
    rotate: noop,
    setTransform: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    setLineDash: noop,
    drawImage: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (t: string) => ({ width: String(t).length * 7 }),
    fillText: (t: string) => {
      texts.push(String(t));
    },
    strokeText: (t: string) => {
      texts.push(String(t));
    },
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    texts,
    saveDepth: () => depth,
  };
}

let activeHost: FakeElement | null = null;
let activeDoc: {
  activeElement: FakeElement | null;
  listeners: ListenerEntry[];
} | null = null;
let restoreEnv: (() => void) | null = null;

function installFakeEnv(search = '?new=1&seed=42') {
  const keys = [
    'window',
    'document',
    'localStorage',
    'HTMLElement',
    'HTMLButtonElement',
    'Element',
    'Node',
    'requestAnimationFrame',
    'cancelAnimationFrame',
  ];
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of keys) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));

  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  };
  const body = new FakeElement('body');
  const host = new FakeElement('div');
  body.appendChild(host);
  activeHost = host;

  const docListeners: ListenerEntry[] = [];
  const winListeners: ListenerEntry[] = [];
  const fakeDoc = {
    body,
    activeElement: null as FakeElement | null,
    visibilityState: 'visible',
    listeners: docListeners,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: (type: string, listener: (ev: unknown) => void, capture = false) => {
      docListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener: (type: string, listener: (ev: unknown) => void, capture = false) => {
      const idx = docListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };
  activeDoc = fakeDoc;

  const fakeWin = {
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    devicePixelRatio: 1,
    location: { search, href: `http://127.0.0.1:16781/${search}`, pathname: '/' },
    localStorage: storage,
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: (type: string, listener: (ev: unknown) => void, capture = false) => {
      winListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener: (type: string, listener: (ev: unknown) => void, capture = false) => {
      const idx = winListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };

  const setG = (k: string, v: unknown) =>
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  setG('window', fakeWin);
  setG('document', fakeDoc);
  setG('localStorage', storage);
  setG('Node', FakeElement);
  setG('Element', FakeElement);
  setG('HTMLElement', FakeElement);
  setG('HTMLButtonElement', FakeElement);
  setG('requestAnimationFrame', fakeWin.requestAnimationFrame);
  setG('cancelAnimationFrame', fakeWin.cancelAnimationFrame);

  restoreEnv = () => {
    activeHost = null;
    activeDoc = null;
    for (const k of keys) {
      const desc = saved.get(k);
      if (desc === undefined) Reflect.deleteProperty(globalThis, k);
      else Object.defineProperty(globalThis, k, desc);
    }
  };

  return {
    host,
    fakeDoc,
    fakeWin,
    dispatchWinKey(key: string): void {
      const ev = {
        key,
        code: key === 'Escape' ? 'Escape' : key,
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: body,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      for (const entry of [...winListeners]) {
        if (entry.type === 'keydown') entry.listener(ev);
      }
    },
  };
}

function findRunWithEliteTrial(startSeed = 500): {
  readonly seed: number;
  readonly state: RunState;
  readonly trial: EliteTrialNode;
} {
  for (let seed = startSeed; seed < startSeed + 400; seed += 1) {
    const st = createRun(seed, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      eliteTrialMode: true,
      relicSynergyMode: true,
    });
    const trial = (st.dungeon.eliteTrials ?? []).find((t) => !t.resolved);
    if (trial !== undefined) {
      return { seed, state: st, trial };
    }
  }
  throw new Error('Could not find seed with elite trial');
}

function positionAdjacentTo(
  state: RunState,
  target: { readonly x: number; readonly y: number },
): { readonly positioned: RunState; readonly dir: Direction } {
  const dirs: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
    { dir: 'right', dx: -1, dy: 0 },
    { dir: 'left', dx: 1, dy: 0 },
    { dir: 'down', dx: 0, dy: -1 },
    { dir: 'up', dx: 0, dy: 1 },
  ];
  const { width, height, tiles } = state.dungeon;
  for (const d of dirs) {
    const px = target.x + d.dx;
    const py = target.y + d.dy;
    if (px >= 0 && py >= 0 && px < width && py < height && tiles[py * width + px] !== 'wall') {
      return {
        positioned: {
          ...state,
          dungeon: {
            ...state.dungeon,
            playerPos: { x: px, y: py },
            encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          },
        },
        dir: d.dir,
      };
    }
  }
  throw new Error('No walkable neighbor around elite trial');
}

function linearizeChannel(c255: number): number {
  const s = Math.max(0, Math.min(255, c255)) / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(rgb: readonly [number, number, number]): number {
  return (
    0.2126 * linearizeChannel(rgb[0]) +
    0.7152 * linearizeChannel(rgb[1]) +
    0.0722 * linearizeChannel(rgb[2])
  );
}

function contrastRatio(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function simulateVienotProtan(rgb: readonly [number, number, number]): [number, number, number] {
  const r = linearizeChannel(rgb[0]);
  const g = linearizeChannel(rgb[1]);
  const b = linearizeChannel(rgb[2]);
  const toSrgb = (v: number): number => {
    const clamped = Math.max(0, Math.min(1, v));
    return Math.round(
      (clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055) * 255,
    );
  };
  return [
    toSrgb(0.152286 * r + 1.052583 * g - 0.204868 * b),
    toSrgb(0.114503 * r + 0.786281 * g + 0.099216 * b),
    toSrgb(-0.003882 * r - 0.048116 * g + 1.051998 * b),
  ];
}

function simulateVienotDeutan(rgb: readonly [number, number, number]): [number, number, number] {
  const r = linearizeChannel(rgb[0]);
  const g = linearizeChannel(rgb[1]);
  const b = linearizeChannel(rgb[2]);
  const toSrgb = (v: number): number => {
    const clamped = Math.max(0, Math.min(1, v));
    return Math.round(
      (clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055) * 255,
    );
  };
  return [
    toSrgb(0.367322 * r + 0.860646 * g - 0.227968 * b),
    toSrgb(0.280085 * r + 0.672501 * g + 0.047413 * b),
    toSrgb(-0.01182 * r + 0.04294 * g + 0.968881 * b),
  ];
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function blendRgbaOver(
  fg: readonly [number, number, number],
  alpha: number,
  bg: readonly [number, number, number],
): [number, number, number] {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}

afterEach(() => {
  vi.restoreAllMocks();
  restoreEnv?.();
  restoreEnv = null;
});

describe('R55 Quality Audit Fixes (8cdf7f70 RED->GREEN Repro Suite)', () => {
  // ---------------------------------------------------------------------------
  // Audit Finding #1 [P1]: BattleView.isEliteTrial + HUD Elite Trial Flee Copy
  // ---------------------------------------------------------------------------
  it('[Audit #1][P1] projects battle.isEliteTrial=true and labels HUD disabled flee button as Elite Trial (never Boss)', () => {
    const env = installFakeEnv();
    const { state, trial } = findRunWithEliteTrial(500);
    const { positioned, dir } = positionAdjacentTo(state, trial.pos);
    const offered = step(positioned, { type: 'move', dir }, CONTENT_PACK);
    expect(offered.pendingEliteTrialId).toBe(trial.id);
    const inTrial = step(offered, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
    expect(inTrial.phase).toBe('battle');

    const vm = projectRunStateToViewModel(inTrial, { content: CONTENT_PACK });
    expect(vm.battle).not.toBeNull();
    expect(vm.battle!.canFlee).toBe(false);
    expect(vm.battle!.isBoss).toBe(false);
    expect(vm.battle!.isEliteTrial).toBe(true);

    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
      onCycleTarget: () => {},
    });
    try {
      hud.update(vm);
      const fleeBtn = env.host.findByClass('nc-battle-action-btn--flee')!;
      expect(fleeBtn.disabled).toBe(true);
      expect(fleeBtn.title).toBe('精锐试炼不可撤退');
      expect(fleeBtn.title).not.toContain('镇守');
      expect(fleeBtn.textContent).not.toContain('镇守');

      // Single-foe remaining during Elite Trial must show '试炼不可撤退', NOT '镇守不可撤退'
      const singleFoeVm: UiViewModel = {
        ...vm,
        battle: {
          ...vm.battle!,
          livingFoeCount: 1,
          foes: vm.battle!.foes.slice(0, 1),
        },
      };
      hud.update(singleFoeVm);
      expect(fleeBtn.textContent).toBe('试炼不可撤退');
      expect(fleeBtn.title).toBe('精锐试炼不可撤退');
    } finally {
      hud.destroy();
    }

    // Non-interactive HUD hint fallback also labels Elite Trial accurately
    const hintHud = mountHud(env.host as unknown as HTMLElement);
    try {
      hintHud.update(vm);
      const hintEl = env.host.findByClass('nc-battle-hint-pill')!;
      expect(hintEl.textContent).toBe('试炼不可撤退 · [R] 重开');
    } finally {
      hintHud.destroy();
    }
  });

  // ---------------------------------------------------------------------------
  // Audit Finding #3 [P1]: ExploreScene synergyHudCompatEl activeTier -> tier
  // ---------------------------------------------------------------------------
  it('[Audit #3][P1] marks data-relic-synergy-hud="empty" when holding only 1 relic (tier 0) and "active" at tier 1/2', () => {
    const env = installFakeEnv('?new=1&seed=42');
    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      refreshViewModel(): void;
    };
    scene.create();
    try {
      const corrodeRelics = CONTENT_PACK.relics
        .filter((r) => r.synergyTags.includes('corrode'))
        .slice(0, 2);
      expect(corrodeRelics.length).toBe(2);

      // 1 relic only -> approaching tier=0, ZERO active synergies -> MUST be 'empty'
      scene.runState = {
        ...scene.runState!,
        relicSynergyMode: true,
        relics: [
          { id: corrodeRelics[0]!.id, charges: 0, maxCharges: null, active: true, triggeredCount: 0 },
        ],
      };
      scene.refreshViewModel();

      const synCompat = env.host.children.find((c) => c.className === 'nc-relic-synergy-hud');
      expect(synCompat).toBeDefined();
      expect(synCompat!.getAttribute('data-relic-synergy-hud')).toBe('empty');

      // 2 corrode relics -> tier=1 active synergy -> MUST be 'active'
      scene.runState = {
        ...scene.runState!,
        relicSynergyMode: true,
        relics: corrodeRelics.map((r) => ({
          id: r.id,
          charges: 0,
          maxCharges: null,
          active: true,
          triggeredCount: 0,
        })),
      };
      scene.refreshViewModel();
      expect(synCompat!.getAttribute('data-relic-synergy-hud')).toBe('active');
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // Audit Findings #4 & #5 [P1]: Keyboard-focusable HUD synergy pills + Popover + 720p Cap
  // ---------------------------------------------------------------------------
  it('[Audit #4 & #5][P1] renders keyboard-focusable synergy buttons with popover inspection and toggles .nc-relic-panel--has-synergies', () => {
    const env = installFakeEnv();
    const baseRun = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      relicSynergyMode: true,
    });
    const corrodeRelics = CONTENT_PACK.relics
      .filter((r) => r.synergyTags.includes('corrode'))
      .slice(0, 2);
    const activeRun: RunState = {
      ...baseRun,
      relics: corrodeRelics.map((r) => ({
        id: r.id,
        charges: 0,
        maxCharges: null,
        active: true,
        triggeredCount: 0,
      })),
    };
    const vmActive = projectRunStateToViewModel(activeRun, { content: CONTENT_PACK });
    const vmEmpty = projectRunStateToViewModel(baseRun, { content: CONTENT_PACK });

    const hud = mountHud(env.host as unknown as HTMLElement);
    try {
      hud.update(vmEmpty);
      const relicPanel = env.host.findByClass('nc-relic-panel')!;
      expect(relicPanel.classList.contains('nc-relic-panel--has-synergies')).toBe(false);

      hud.update(vmActive);
      expect(relicPanel.classList.contains('nc-relic-panel--has-synergies')).toBe(true);

      const pills = env.host.findAllByClass('nc-synergy-pill');
      expect(pills.length).toBeGreaterThan(0);
      const firstPill = pills[0]!;
      expect(firstPill.tagName).toBe('BUTTON');
      expect(firstPill.type).toBe('button');

      // Keyboard focus opens anchored .nc-relic-popover with concrete bonus text
      const popover = env.host.findByClass('nc-relic-popover')!;
      expect(popover.hidden).toBe(true);
      firstPill.dispatch('focusin');
      expect(popover.hidden).toBe(false);
      expect(popover.textContent).toContain('引爆');
      expect(firstPill.getAttribute('aria-expanded')).toBe('true');

      // Escape dismisses synergy popover cleanly
      env.dispatchWinKey('Escape');
      expect(popover.hidden).toBe(true);
      expect(firstPill.getAttribute('aria-expanded')).toBe('false');

      // Click pins synergy popover, second click unpins
      firstPill.dispatch('click');
      expect(popover.hidden).toBe(false);
      firstPill.dispatch('click');
      expect(popover.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  // ---------------------------------------------------------------------------
  // Audit Findings #4 & #6 [P1]: Shrine Offer Modal 6-tag chip cap & card aria-label
  // ---------------------------------------------------------------------------
  it('[Audit #4 & #6][P1] caps 6-tag relic synergy chips to top 3 + compact overflow chip and exposes activating bonuses in card aria-label', () => {
    const env = installFakeEnv();
    const modal = mountShrineOfferModal(env.host as unknown as HTMLElement, {
      onPick: () => {},
      onSkip: () => {},
    });
    try {
      const sixTagOption: ShrineOfferOptionView = {
        id: 'relic_six_tags',
        name: '六脉古镜',
        category: 'combat',
        upside: '全队强效共鸣测试增益',
        downside: '测试代价说明',
        charges: null,
        active: true,
        synergyPreviews: [
          {
            tag: 'corrode',
            tagLabel: '蚀渊',
            currentCount: 2,
            nextCount: 3,
            currentTier: 1,
            nextTier: 2,
            willActivateTier: 2,
            threshold: 3,
            chipLabel: '蚀渊 2→3 · 升格极鸣',
            bonusSummary: '引爆伤 +15% · 全队攻 +4%',
          },
          {
            tag: 'bond',
            tagLabel: '灵契',
            currentCount: 1,
            nextCount: 2,
            currentTier: 0,
            nextTier: 1,
            willActivateTier: 1,
            threshold: 2,
            chipLabel: '灵契 1→2 · 激活共鸣',
            bonusSummary: '结契率 +7%',
          },
          {
            tag: 'ember',
            tagLabel: '残薪',
            currentCount: 0,
            nextCount: 1,
            currentTier: 0,
            nextTier: 0,
            willActivateTier: null,
            threshold: 2,
            chipLabel: '残薪 0→1（差1共鸣）',
            bonusSummary: '全队攻 +6% · 燃血 -15%',
          },
          {
            tag: 'echo',
            tagLabel: '幽鸣',
            currentCount: 0,
            nextCount: 1,
            currentTier: 0,
            nextTier: 0,
            willActivateTier: null,
            threshold: 2,
            chipLabel: '幽鸣 0→1（差1共鸣）',
            bonusSummary: '回响伤 +8%',
          },
          {
            tag: 'seal',
            tagLabel: '刻印',
            currentCount: 0,
            nextCount: 1,
            currentTier: 0,
            nextTier: 0,
            willActivateTier: null,
            threshold: 2,
            chipLabel: '刻印 0→1（差1共鸣）',
            bonusSummary: '开战盾 +5',
          },
          {
            tag: 'breaker',
            tagLabel: '破盾',
            currentCount: 0,
            nextCount: 1,
            currentTier: 0,
            nextTier: 0,
            willActivateTier: null,
            threshold: 2,
            chipLabel: '破盾 0→1（差1共鸣）',
            bonusSummary: '破盾 +1虚弱',
          },
        ],
      };

      modal.update({
        shrineId: 'shrine-6tag',
        source: 'shrine',
        options: [sixTagOption],
      });

      const cards = env.host.findAllByClass('nc-shrine-card');
      expect(cards).toHaveLength(1);
      const card = cards[0]!;
      const chips = card.findAllByClass('nc-shrine-synergy-chip');
      // 3 visible priority chips + 1 compact '+3 共鸣词条' overflow chip = 4 total (never 6 rows!)
      expect(chips.length).toBeLessThanOrEqual(4);
      const moreChip = card.findByClass('nc-shrine-synergy-chip--more');
      expect(moreChip).not.toBeNull();
      expect(moreChip!.textContent).toContain('+3');
      expect(moreChip!.title).toContain('幽鸣');
      expect(moreChip!.title).toContain('刻印');
      expect(moreChip!.title).toContain('破盾');

      // Card aria-label exposes activating synergy bonuses for keyboard/screen-reader users
      const aria = card.getAttribute('aria-label') ?? '';
      expect(aria).toContain('引爆伤 +15%');
      expect(aria).toContain('结契率 +7%');
    } finally {
      modal.destroy();
    }
  });

  // ---------------------------------------------------------------------------
  // Audit Finding #7c [P2]: ExploreScene Pass D [E] Elite Trial Return Prompt Pill
  // ---------------------------------------------------------------------------
  it('[Audit #7c][P2] renders Pass D [E] prompt pill when standing on a deferred unresolved Elite Trial tile and hides it once resolved', () => {
    const env = installFakeEnv('?new=1&seed=500');
    const { state, trial } = findRunWithEliteTrial(500);
    const { positioned, dir } = positionAdjacentTo(state, trial.pos);
    const offered = step(positioned, { type: 'move', dir }, CONTENT_PACK);
    const deferred = step(offered, { type: 'choose_elite_trial', choice: 'leave' }, CONTENT_PACK);
    expect(deferred.pendingEliteTrialId ?? null).toBeNull();
    expect(deferred.dungeon.playerPos).toEqual(trial.pos);

    const scene = new ExploreScene({
      uiContainer: env.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      currentVm: UiViewModel;
      refreshViewModel(): void;
      renderExploreStage(
        ctx: CanvasRenderingContext2D,
        vm: UiViewModel,
        width: number,
        height: number,
      ): void;
    };
    scene.create();
    try {
      scene.runState = deferred;
      scene.refreshViewModel();
      const rec = createRecordingCanvas();
      scene.renderExploreStage(rec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(rec.saveDepth()).toBe(0);
      expect(rec.texts.some((t) => t.includes('精锐试炼坛') && t.includes('[E]'))).toBe(true);

      // Once resolved, prompt pill must NOT render
      scene.runState = {
        ...deferred,
        dungeon: {
          ...deferred.dungeon,
          eliteTrials: (deferred.dungeon.eliteTrials ?? []).map((t) =>
            t.id === trial.id ? { ...t, resolved: true } : t,
          ),
        },
      };
      scene.refreshViewModel();
      const resolvedRec = createRecordingCanvas();
      scene.renderExploreStage(resolvedRec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(resolvedRec.saveDepth()).toBe(0);
      expect(resolvedRec.texts.some((t) => t.includes('精锐试炼坛') && t.includes('[E]'))).toBe(
        false,
      );
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // Audit Findings #5, #6, #8 [P1/P2] + Hygiene: CSS caps, CVD contrast >= 3.0:1, try/finally
  // ---------------------------------------------------------------------------
  it('[Audit #5/#6/#8] enforces 720p synergy/shrine caps, Elite Trial >= 3.0:1 CVD borders, drawBackFoeMiniPlate try/finally, and redlines', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/styles.css'), 'utf8');
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );

    // #5: Single-row non-wrapping .nc-synergy-strip + 720p & 640p .nc-relic-panel--has-synergies caps
    const synStripMatch = css.match(/\.nc-synergy-strip\s*\{([^}]*)\}/);
    expect(synStripMatch).not.toBeNull();
    expect(synStripMatch![1]).toMatch(/flex-wrap:\s*nowrap/);
    expect(synStripMatch![1]).toMatch(/overflow-x:\s*auto/);
    expect(synStripMatch![1]).toMatch(/max-height:\s*26px/);

    const idx780 = css.lastIndexOf('@media (max-height: 780px)');
    const idx660 = css.indexOf('@media (max-height: 660px)');
    expect(idx780).toBeGreaterThan(-1);
    expect(idx660).toBeGreaterThan(idx780);
    const block780 = css.slice(idx780, idx660);
    expect(block780).toMatch(/\.nc-relic-panel--has-synergies\s*\{[^}]*max-height:\s*116px/);
    expect(block780).toMatch(
      /\.nc-relic-panel--has-synergies\s+\.nc-relic-list\s*\{[^}]*max-height:\s*46px/,
    );

    // #6: 720p Shrine modal compaction rules inside @media (max-height: 780px)
    expect(block780).toMatch(/\.nc-shrine-backdrop\s*\{/);
    expect(block780).toMatch(/\.nc-shrine-modal\s*\{/);
    expect(block780).toMatch(/\.nc-shrine-card\s*\{/);

    // #8: Elite Trial enemy-strip & leave-note borders upgraded to --nc-border-strong (#657BA8 -> >= 3.77:1 CVD)
    const enemyStripMatch = css.match(/\.nc-elite-trial-enemy-strip\s*\{([^}]*)\}/);
    const leaveNoteMatch = css.match(/\.nc-elite-trial-leave-note\s*\{([^}]*)\}/);
    const trialCardMatch = css.match(/\.nc-elite-trial-card\s*\{([^}]*)\}/);
    expect(enemyStripMatch).not.toBeNull();
    expect(leaveNoteMatch).not.toBeNull();
    expect(trialCardMatch).not.toBeNull();
    expect(enemyStripMatch![1]).toContain('var(--nc-border-strong)');
    expect(leaveNoteMatch![1]).toContain('var(--nc-border-strong)');

    // Verify exact sRGB + Vienot Protanopia + Deuteranopia >= 3.0:1 for --nc-border-strong (#657BA8) over downside panels
    const borderStrong = hexToRgb('#657BA8');
    const acceptDownsideBg = blendRgbaOver([52, 24, 26], 0.84, [16, 10, 14]);
    const leaveDownsideBg = blendRgbaOver([18, 25, 43], 0.72, [25, 34, 56]);
    for (const bg of [acceptDownsideBg, leaveDownsideBg]) {
      expect(contrastRatio(borderStrong, bg)).toBeGreaterThanOrEqual(3.0);
      expect(contrastRatio(simulateVienotProtan(borderStrong), simulateVienotProtan(bg))).toBeGreaterThanOrEqual(3.0);
      expect(contrastRatio(simulateVienotDeutan(borderStrong), simulateVienotDeutan(bg))).toBeGreaterThanOrEqual(3.0);
    }

    // Verify .nc-elite-trial-card inset accent alpha >= 0.50 (giving >= 3.0:1 Normal/Protan/Deutan over accept header)
    const insetMatch = trialCardMatch![1]!.match(/inset\s+0\s+0\s+0\s+1px\s+rgba\(\s*226\s*,\s*164\s*,\s*79\s*,\s*([0-9.]+)\s*\)/);
    expect(insetMatch).not.toBeNull();
    const insetAlpha = Number.parseFloat(insetMatch![1]!);
    const cardBg = blendRgbaOver([52, 24, 26], 0.97, [16, 10, 14]);
    const insetRgb = blendRgbaOver([226, 164, 79], insetAlpha, cardBg);
    expect(contrastRatio(insetRgb, cardBg)).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(simulateVienotProtan(insetRgb), simulateVienotProtan(cardBg))).toBeGreaterThanOrEqual(3.0);
    expect(contrastRatio(simulateVienotDeutan(insetRgb), simulateVienotDeutan(cardBg))).toBeGreaterThanOrEqual(3.0);

    // Hygiene: drawBackFoeMiniPlate uses try/finally around ctx.save()/ctx.restore()
    const plateStart = sceneSrc.indexOf('private drawBackFoeMiniPlate(');
    const plateEnd = sceneSrc.indexOf('private drawFixedTurnOrderRail(', plateStart);
    expect(plateStart).toBeGreaterThan(-1);
    expect(plateEnd).toBeGreaterThan(plateStart);
    const plateBody = sceneSrc.slice(plateStart, plateEnd);
    expect(plateBody).toContain('try {');
    expect(plateBody).toContain('} finally {');

    // Originality & redlines
    expect(findForbiddenTerm(css)).toBeNull();
    expect(css).not.toMatch(/backdrop-filter:\s*blur\(/);
    expect(css).not.toMatch(/#(?:ffffff|fff|000000|000)\b/i);
  });
});
