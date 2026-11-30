import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  getFloorMinimapPalette,
  type FloorNumber,
} from '../src/render/floorThemes';
import { PALETTE, contrastRatio, hexToRgb, withAlpha } from '../src/render/palette';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  DungeonView,
  MinimapCellView,
  RelicView,
  RoomMarker,
  SanctuaryPromptView,
  ShrineOfferView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM & Canvas Spy Harness for R45-B TDD Suite
// =============================================================================

interface RecordedFillRect {
  readonly fillStyle: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface RecordedStroke {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly segmentCount: number;
}

interface RecordedFillPath {
  readonly fillStyle: string;
}

interface CanvasSpy {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillRects: RecordedFillRect[];
  readonly fillPaths: RecordedFillPath[];
  readonly strokes: RecordedStroke[];
  readonly transforms: Array<readonly [number, number, number, number, number, number]>;
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
  readonly maxShadowBlur: () => number;
  readonly whiteOrBlackStyleCount: () => number;
  readonly nonFiniteCount: () => number;
  reset(): void;
}

function isPureWhiteOrBlack(style: string): boolean {
  const s = style.trim().toLowerCase();
  return (
    s === '#fff' ||
    s === '#ffffff' ||
    s === '#000' ||
    s === '#000000' ||
    s === 'rgb(255, 255, 255)' ||
    s === 'rgb(0, 0, 0)'
  );
}

function createCanvasSpy(): CanvasSpy {
  let strokeStyle = '';
  let fillStyle = '';
  let lineWidth = 1;
  let shadowBlur = 0;
  let maxShadowBlurVal = 0;
  let saveCalls = 0;
  let restoreCalls = 0;
  let whiteBlackHits = 0;
  let nonFiniteHits = 0;
  let currentPathSegments = 0;

  const fillRects: RecordedFillRect[] = [];
  const fillPaths: RecordedFillPath[] = [];
  const strokes: RecordedStroke[] = [];
  const transforms: Array<readonly [number, number, number, number, number, number]> = [];

  const checkFinite = (...nums: number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        nonFiniteHits += 1;
      }
    }
  };

  const ctx = {
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
      if (isPureWhiteOrBlack(strokeStyle)) whiteBlackHits += 1;
    },
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
      if (isPureWhiteOrBlack(fillStyle)) whiteBlackHits += 1;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = Number(v);
      checkFinite(lineWidth);
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = Number(v);
      if (shadowBlur > maxShadowBlurVal) maxShadowBlurVal = shadowBlur;
    },
    globalAlpha: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    setLineDash() {},
    getLineDash: () => [],
    save() {
      saveCalls += 1;
    },
    restore() {
      restoreCalls += 1;
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
      checkFinite(a, b, c, d, e, f);
      transforms.push([a, b, c, d, e, f]);
    },
    translate(x: number, y: number) {
      checkFinite(x, y);
    },
    scale(x: number, y: number) {
      checkFinite(x, y);
    },
    rotate(a: number) {
      checkFinite(a);
    },
    clearRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
      fillRects.push({ fillStyle, x, y, w, h });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
      strokes.push({ strokeStyle, lineWidth, segmentCount: 4 });
    },
    beginPath() {
      currentPathSegments = 0;
    },
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite(x, y);
    },
    lineTo(x: number, y: number) {
      checkFinite(x, y);
      currentPathSegments += 1;
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkFinite(x, y, r, s, e);
      currentPathSegments += 1;
    },
    ellipse(x: number, y: number, rx: number, ry: number) {
      checkFinite(x, y, rx, ry);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      checkFinite(cpx, cpy, x, y);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      checkFinite(cp1x, cp1y, cp2x, cp2y, x, y);
    },
    roundRect() {},
    rect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    clip() {},
    fill() {
      fillPaths.push({ fillStyle });
    },
    stroke() {
      strokes.push({ strokeStyle, lineWidth, segmentCount: currentPathSegments });
    },
    fillText() {},
    strokeText() {},
    measureText: () => ({ width: 20 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    fillRects,
    fillPaths,
    strokes,
    transforms,
    saveCount: () => saveCalls,
    restoreCount: () => restoreCalls,
    maxShadowBlur: () => maxShadowBlurVal,
    whiteOrBlackStyleCount: () => whiteBlackHits,
    nonFiniteCount: () => nonFiniteHits,
    reset() {
      fillRects.length = 0;
      fillPaths.length = 0;
      strokes.length = 0;
      transforms.length = 0;
      saveCalls = 0;
      restoreCalls = 0;
      maxShadowBlurVal = 0;
      whiteBlackHits = 0;
      nonFiniteHits = 0;
      currentPathSegments = 0;
    },
  };
}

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
  public tabIndex = 0;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerRecord[] = [];
  public canvasSpy: CanvasSpy | null = null;

  public writeCount = 0;
  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _title = '';
  private _textContent = '';
  public readonly style: Record<string, string>;
  private readonly docState: DocState;

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this._className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) {
        tokens.push(token);
        this.className = tokens.join(' ');
      } else if (!want && has) {
        tokens.splice(tokens.indexOf(token), 1);
        this.className = tokens.join(' ');
      }
      return want;
    },
    contains: (token: string): boolean => this._className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tagName: string, docState: DocState) {
    super();
    this.tagName = tagName.toUpperCase();
    this.docState = docState;
    const rawStyle: Record<string, string> = {};
    this.style = new Proxy(rawStyle, {
      set: (target, prop, val) => {
        this.writeCount += 1;
        target[String(prop)] = String(val);
        return true;
      },
    });
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this.writeCount += 1;
    this._className = val;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this.writeCount += 1;
    this._hidden = val;
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public set disabled(val: boolean) {
    this.writeCount += 1;
    this._disabled = val;
  }

  public get title(): string {
    return this._title;
  }

  public set title(val: string) {
    this.writeCount += 1;
    this._title = val;
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.writeCount += 1;
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
  }

  public resetSubtreeWrites(): void {
    this.writeCount = 0;
    for (const child of this.children) {
      child.resetSubtreeWrites();
    }
  }

  public getSubtreeWrites(): number {
    let total = this.writeCount;
    for (const child of this.children) {
      total += child.getSubtreeWrites();
    }
    return total;
  }

  public appendChild(child: FakeElement): FakeElement {
    this.writeCount += 1;
    child.parentNode = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    this.isConnected = false;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.writeCount += 1;
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public setAttribute(name: string, value: string): void {
    this.writeCount += 1;
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.writeCount += 1;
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
      (entry) => entry.type === type && entry.listener === listener && entry.capture === Boolean(capture),
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public dispatch(type: string, payload: Record<string, unknown> = {}): void {
    const event = {
      type,
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
      ...payload,
    };
    for (const entry of [...this.listeners]) {
      if (entry.type === type) {
        entry.listener(event);
      }
    }
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (matchesSimpleSelector(cur, selector)) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (matchesSimpleSelector(child, selector)) {
          out.push(child);
        }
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

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || kind !== '2d') {
      return null;
    }
    if (this.canvasSpy === null) {
      this.canvasSpy = createCanvasSpy();
    }
    return this.canvasSpy.ctx;
  }
}

class FakeButtonElement extends FakeElement {
  constructor(docState: DocState) {
    super('button', docState);
  }
}

function matchesSimpleSelector(el: FakeElement, sel: string): boolean {
  if (sel === '[role="dialog"]') return el.getAttribute('role') === 'dialog';
  if (sel === '[hidden]') return el.hidden;
  if (sel === 'button[data-relic-id]') return el.tagName === 'BUTTON' && el.dataset.relicId !== undefined;
  if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
  return false;
}

interface KeyDispatchResult {
  readonly defaultPrevented: boolean;
  readonly propagationStopped: boolean;
  readonly immediatePropagationStopped: boolean;
}

interface TestDomHarness {
  readonly host: FakeElement;
  readonly docState: DocState;
  readonly windowObj: {
    innerWidth: number;
    innerHeight: number;
    devicePixelRatio: number;
  };
  readonly windowListeners: ListenerRecord[];
  dispatchWindowResize(): void;
  dispatchWindowKeyDown(overrides: {
    readonly key: string;
    readonly code?: string;
    readonly shiftKey?: boolean;
    readonly repeat?: boolean;
    readonly defaultPrevented?: boolean;
  }): KeyDispatchResult;
  restore(): void;
}

function installTestDom(initialDpr = 1): TestDomHarness {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevElement = (globalThis as Record<string, unknown>).Element;
  const prevHtmlElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevHtmlButtonElement = (globalThis as Record<string, unknown>).HTMLButtonElement;

  const docState: DocState = { activeElement: null };
  const docListeners: ListenerRecord[] = [];
  const windowListeners: ListenerRecord[] = [];

  const documentMock = {
    get activeElement() {
      return docState.activeElement;
    },
    createElement(tag: string) {
      const lower = tag.toLowerCase();
      if (lower === 'button') return new FakeButtonElement(docState);
      return new FakeElement(tag, docState);
    },
    addEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      docListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      const idx = docListeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === Boolean(capture),
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: initialDpr,
    matchMedia: () => ({ matches: false }),
    addEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (e: unknown) => void, capture = false) {
      const idx = windowListeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === Boolean(capture),
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  (globalThis as Record<string, unknown>).Node = FakeNode;
  (globalThis as Record<string, unknown>).Element = FakeElement;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).HTMLButtonElement = FakeButtonElement;
  (globalThis as Record<string, unknown>).document = documentMock;
  (globalThis as Record<string, unknown>).window = windowObj;

  const host = new FakeElement('div', docState);

  return {
    host,
    docState,
    windowObj,
    windowListeners,
    dispatchWindowResize(): void {
      const listeners = [...windowListeners].filter((l) => l.type === 'resize');
      for (const entry of listeners) {
        entry.listener({ type: 'resize' });
      }
    },
    dispatchWindowKeyDown(overrides): KeyDispatchResult {
      let defaultPrevented = Boolean(overrides.defaultPrevented);
      let propagationStopped = false;
      let immediatePropagationStopped = false;
      const ev = {
        key: overrides.key,
        code: overrides.code ?? overrides.key,
        shiftKey: Boolean(overrides.shiftKey),
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: Boolean(overrides.repeat),
        target: docState.activeElement,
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
        entry.listener(ev);
        if (immediatePropagationStopped) {
          break;
        }
      }
      return { defaultPrevented, propagationStopped, immediatePropagationStopped };
    },
    restore() {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      (globalThis as Record<string, unknown>).Node = prevNode;
      (globalThis as Record<string, unknown>).Element = prevElement;
      (globalThis as Record<string, unknown>).HTMLElement = prevHtmlElement;
      (globalThis as Record<string, unknown>).HTMLButtonElement = prevHtmlButtonElement;
    },
  };
}

let activeDom: TestDomHarness | null = null;

afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// Colorblind Vision Mode Simulation (WCAG AA contrast >= 4.5:1 across 4 modes)
// =============================================================================

type VisionMode = 'normal' | 'protanopia' | 'deuteranopia' | 'tritanopia';

const CVD_MATRICES: Readonly<Record<Exclude<VisionMode, 'normal'>, readonly number[]>> = {
  protanopia: [0.567, 0.433, 0, 0.558, 0.442, 0, 0, 0.242, 0.758],
  deuteranopia: [0.625, 0.375, 0, 0.7, 0.3, 0, 0, 0.3, 0.7],
  tritanopia: [0.95, 0.05, 0, 0, 0.433, 0.567, 0, 0.475, 0.525],
};

function simulateVisionHex(hex: string, mode: VisionMode): string {
  if (mode === 'normal') return hex;
  const { r, g, b } = hexToRgb(hex);
  const m = CVD_MATRICES[mode];
  const clampByte = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));
  const nr = clampByte(r * m[0]! + g * m[1]! + b * m[2]!);
  const ng = clampByte(r * m[3]! + g * m[4]! + b * m[5]!);
  const nb = clampByte(r * m[6]! + g * m[7]! + b * m[8]!);
  return `#${nr.toString(16).padStart(2, '0')}${ng.toString(16).padStart(2, '0')}${nb.toString(16).padStart(2, '0')}`;
}

function buildFloorTestDungeon(
  floor: number,
  options?: {
    readonly vaultPos?: { readonly x: number; readonly y: number; readonly fog: 'visible' | 'explored' | 'hidden' };
    readonly lanternPos?: { readonly x: number; readonly y: number };
  },
): DungeonView {
  const width = 16;
  const height = 16;
  const cells: MinimapCellView[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inVisRoom = x >= 2 && x <= 5 && y >= 2 && y <= 4;
      const inExpRoom = x >= 9 && x <= 12 && y >= 8 && y <= 10;
      const isVisWall = x === 1 && y === 2;
      const isExpWall = x === 8 && y === 8;

      let fog: MinimapCellView['fog'] = 'hidden';
      let walkable = false;
      if (inVisRoom) {
        fog = 'visible';
        walkable = true;
      } else if (inExpRoom) {
        fog = 'explored';
        walkable = true;
      } else if (isVisWall) {
        fog = 'visible';
        walkable = false;
      } else if (isExpWall) {
        fog = 'explored';
        walkable = false;
      }

      let marker: RoomMarker = 'none';
      if (options?.vaultPos && x === options.vaultPos.x && y === options.vaultPos.y) {
        walkable = true;
        fog = options.vaultPos.fog;
        marker = 'vault' as unknown as RoomMarker;
      }

      const hasLantern = Boolean(
        options?.lanternPos && x === options.lanternPos.x && y === options.lanternPos.y,
      );

      cells.push({ x, y, walkable, fog, marker, hasLantern });
    }
  }

  return {
    floor,
    maxFloor: 5,
    floorTitle: `第${floor}层`,
    width,
    height,
    playerX: 3,
    playerY: 3,
    turn: 1,
    exploredPct: 30,
    cells,
  };
}

function makeTestUnit(overrides: Partial<UnitView> = {}): UnitView {
  return {
    instanceId: 'ally_r45_0',
    speciesId: 'ember_candle',
    name: '烛烬兽',
    clan: 'ember',
    element: 'fire',
    side: 'ally',
    row: 'front',
    isActive: true,
    isBoss: false,
    hp: 48,
    maxHp: 64,
    shield: 12,
    weakness: 0,
    hostility: 0,
    charge: 2,
    maxCharge: 4,
    affixes: [],
    ...overrides,
  };
}

// =============================================================================
// 1. Five-Floor Themed Minimap (FloorMinimapPalette) & Vault Marker / Legend
// =============================================================================

describe('R45-B Item 1: Five-Floor Themed Minimap & Vault Marker/Legend', () => {
  it('preserves Floor 1 contrast tokens while painting Floors 2..5 directly from getFloorMinimapPalette(floor) with <= 2 batched wall strokes and 0 Uint8Array allocations', () => {
    activeDom = installTestDom(1);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;

    // Floor 1 must keep exact verified baseline colors so r42/r44 Floor-1 parity holds 100%
    const d1 = buildFloorTestDungeon(1, { lanternPos: { x: 4, y: 3 } });
    hud.update({ ...baseVm, dungeon: d1 }, { isPreview: false });
    const spy = minimapCanvas.canvasSpy!;
    expect(spy).not.toBeNull();

    const f1Fills = new Set(spy.fillRects.map((r) => r.fillStyle));
    expect(f1Fills.has(PALETTE.bgAbyss)).toBe(true);
    expect(f1Fills.has(PALETTE.bgElevated)).toBe(true);
    expect(f1Fills.has(PALETTE.bgPanel)).toBe(true);
    expect(f1Fills.has(PALETTE.inkWash)).toBe(true);
    expect(f1Fills.has(PALETTE.inkMid)).toBe(true);
    expect(f1Fills.has(withAlpha(PALETTE.amberPrimary, 0.22))).toBe(true);
    expect(spy.strokes.filter((s) => s.strokeStyle === PALETTE.textMuted)).toHaveLength(1);
    expect(spy.strokes.filter((s) => s.strokeStyle === withAlpha(PALETTE.borderStrong, 0.92))).toHaveLength(1);
    expect(spy.saveCount()).toBe(spy.restoreCount());
    expect(spy.maxShadowBlur()).toBe(0);
    expect(spy.whiteOrBlackStyleCount()).toBe(0);

    // Floors 2..5 must each use their distinct FloorMinimapPalette tokens with 0 Uint8Array churn
    const OriginalUint8Array = globalThis.Uint8Array;
    let allocCount = 0;
    const WrappedUint8Array = new Proxy(OriginalUint8Array, {
      construct(target, args, newTarget) {
        allocCount += 1;
        return Reflect.construct(target, args, newTarget);
      },
    });
    Object.defineProperty(globalThis, 'Uint8Array', {
      value: WrappedUint8Array,
      configurable: true,
      writable: true,
    });

    try {
      const floors: readonly FloorNumber[] = [2, 3, 4, 5];
      for (const floor of floors) {
        spy.reset();
        const mm = getFloorMinimapPalette(floor);
        const df = buildFloorTestDungeon(floor, { lanternPos: { x: 4, y: 3 } });
        hud.update({ ...baseVm, dungeon: df }, { isPreview: false });

        const fills = new Set(spy.fillRects.map((r) => r.fillStyle));
        expect(fills.has(mm.bg), `Floor ${floor} must fill backdrop/hidden with mm.bg (${mm.bg})`).toBe(true);
        expect(fills.has(mm.wallVisible), `Floor ${floor} must fill visible walls with mm.wallVisible`).toBe(true);
        expect(fills.has(mm.wallExplored), `Floor ${floor} must fill explored walls with mm.wallExplored`).toBe(true);
        expect(fills.has(mm.floorVisible), `Floor ${floor} must fill visible floor with mm.floorVisible`).toBe(true);
        expect(fills.has(mm.floorExplored), `Floor ${floor} must fill explored floor with mm.floorExplored`).toBe(true);
        expect(fills.has(mm.floorLantern), `Floor ${floor} must tint lit floor with mm.floorLantern`).toBe(true);

        // Batched <= 2 wall perimeter strokes using mm.wallRim & mm.wallRimExplored
        const visRimStrokes = spy.strokes.filter((s) => s.strokeStyle === mm.wallRim);
        const expRimStrokes = spy.strokes.filter((s) => s.strokeStyle === mm.wallRimExplored);
        expect(visRimStrokes, `Floor ${floor} visible wall rim must batch into 1 stroke`).toHaveLength(1);
        expect(expRimStrokes, `Floor ${floor} explored wall rim must batch into 1 stroke`).toHaveLength(1);

        expect(spy.saveCount()).toBe(spy.restoreCount());
        expect(spy.maxShadowBlur()).toBe(0);
        expect(spy.whiteOrBlackStyleCount()).toBe(0);
        expect(spy.nonFiniteCount()).toBe(0);
      }
      expect(allocCount, 'Switching floors 2..5 at <= high-water grid size must allocate 0 Uint8Arrays').toBe(0);
    } finally {
      Object.defineProperty(globalThis, 'Uint8Array', {
        value: OriginalUint8Array,
        configurable: true,
        writable: true,
      });
    }

    hud.destroy();
  });

  it('renders crisp bronze-amber + jade-core vault coffer glyph on minimap, respects fog, invalidates hash when opened, and conditionally toggles the 宝库 legend item', () => {
    activeDom = installTestDom(1);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    // 1. Normal 1F floor without vault keeps compact 6-item legend unchanged (宝库 hidden)
    const normalDungeon = buildFloorTestDungeon(1);
    hud.update({ ...baseVm, dungeon: normalDungeon }, { isPreview: false });

    const allLegendItems = activeDom.host.findAll((el) => el.classList.contains('nc-legend-item'));
    const visibleLegendItems = allLegendItems.filter((el) => !el.hidden);
    expect(visibleLegendItems).toHaveLength(6);
    expect(visibleLegendItems.map((el) => el.textContent)).toEqual([
      '我方',
      '遭遇',
      '遗物',
      '憩息',
      '出口',
      '首领',
    ]);

    const vaultLegendItem = allLegendItems.find((el) => el.textContent.includes('宝库'));
    expect(vaultLegendItem, 'vault legend item must exist in legend DOM').toBeDefined();
    expect(vaultLegendItem!.hidden).toBe(true);

    // 2. Vault floor with visible vault cell shows 宝库 legend item and draws bronze-amber + jade-core glyph
    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
    const spy = minimapCanvas.canvasSpy!;
    spy.reset();

    const vaultDungeon = buildFloorTestDungeon(3, {
      vaultPos: { x: 5, y: 4, fog: 'visible' },
    });
    hud.update({ ...baseVm, dungeon: vaultDungeon }, { isPreview: false });

    expect(vaultLegendItem!.hidden).toBe(false);
    const visibleWithVault = allLegendItems.filter((el) => !el.hidden);
    expect(visibleWithVault).toHaveLength(7);
    expect(visibleWithVault.map((el) => el.textContent)).toContain('宝库');

    // Vault marker drawn on minimap canvas uses amberBright coffer fill + jadeBright inner core + inkDeep recess
    expect(spy.fillPaths.some((p) => p.fillStyle === PALETTE.amberBright)).toBe(true);
    expect(spy.fillPaths.some((p) => p.fillStyle === PALETTE.jadeBright)).toBe(true);
    expect(spy.strokes.some((s) => s.strokeStyle === PALETTE.jadeBright)).toBe(true);
    expect(spy.saveCount()).toBe(spy.restoreCount());
    expect(spy.maxShadowBlur()).toBe(0);
    expect(spy.whiteOrBlackStyleCount()).toBe(0);
    expect(spy.nonFiniteCount()).toBe(0);

    // Vault legend canvas itself also draws bronze-amber + jade-core glyph cleanly
    const vaultLegendCanvas = vaultLegendItem!.findByClass('nc-legend-canvas')!;
    expect(vaultLegendCanvas.canvasSpy).not.toBeNull();
    expect(vaultLegendCanvas.canvasSpy!.fillPaths.some((p) => p.fillStyle === PALETTE.amberBright)).toBe(true);
    expect(vaultLegendCanvas.canvasSpy!.fillPaths.some((p) => p.fillStyle === PALETTE.jadeBright)).toBe(true);
    expect(vaultLegendCanvas.canvasSpy!.saveCount()).toBe(vaultLegendCanvas.canvasSpy!.restoreCount());

    // 3. Hidden vault cell (fog === 'hidden') must NOT paint the vault glyph onto the minimap canvas
    spy.reset();
    const hiddenVaultDungeon = buildFloorTestDungeon(3, {
      vaultPos: { x: 14, y: 14, fog: 'hidden' },
    });
    hud.update({ ...baseVm, dungeon: hiddenVaultDungeon }, { isPreview: false });
    expect(spy.fillPaths.some((p) => p.fillStyle === PALETTE.jadeBright)).toBe(false);

    // 4. Opening the vault (marker: 'vault' -> 'none' at same position & floor) must invalidate hash, repaint, and hide 宝库 legend
    spy.reset();
    hud.update({ ...baseVm, dungeon: vaultDungeon }, { isPreview: false });
    expect(spy.fillPaths.some((p) => p.fillStyle === PALETTE.jadeBright)).toBe(true);
    expect(vaultLegendItem!.hidden).toBe(false);

    spy.reset();
    const openedVaultDungeon: DungeonView = {
      ...vaultDungeon,
      cells: vaultDungeon.cells.map((c) =>
        c.x === 5 && c.y === 4 ? { ...c, marker: 'none' } : c,
      ),
    };
    hud.update({ ...baseVm, dungeon: openedVaultDungeon }, { isPreview: false });
    expect(spy.fillRects.length, 'opening vault must invalidate minimap cell hash and repaint').toBeGreaterThan(0);
    expect(spy.fillPaths.some((p) => p.fillStyle === PALETTE.jadeBright)).toBe(false);
    expect(vaultLegendItem!.hidden).toBe(true);

    // 5. Contrast check: amberBright coffer vs all 5 floor minimap surfaces AND jadeBright core vs inkDeep lock recess >= 4.5:1 across all 4 vision modes
    const visionModes: readonly VisionMode[] = ['normal', 'protanopia', 'deuteranopia', 'tritanopia'];
    const surfaces: string[] = [PALETTE.bgPanel, PALETTE.bgElevated];
    for (const floor of [2, 3, 4, 5] as const) {
      const mm = getFloorMinimapPalette(floor);
      surfaces.push(mm.floorExplored, mm.floorVisible);
    }
    for (const mode of visionModes) {
      const amberSim = simulateVisionHex(PALETTE.amberBright, mode);
      const jadeSim = simulateVisionHex(PALETTE.jadeBright, mode);
      const inkSim = simulateVisionHex(PALETTE.inkDeep, mode);
      for (const bg of surfaces) {
        const bgSim = simulateVisionHex(bg, mode);
        expect(
          contrastRatio(amberSim, bgSim),
          `vault amberBright vs ${bg} under ${mode} must be >= 4.5:1`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      expect(
        contrastRatio(jadeSim, inkSim),
        `vault jadeBright core vs inkDeep recess under ${mode} must be >= 4.5:1`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    hud.destroy();
  });
});

// =============================================================================
// 2. HiDPI `dpr` Cache Key in `src/ui/hud.ts` (P2-6)
// =============================================================================

describe('R45-B Item 2: HiDPI dpr Cache Key & Static/Relic/Party Canvas Redraw', () => {
  it('invalidates party slot signatures on DPR change, redraws party/legend/relic canvases at new DPR on update & resize, keeps 0 writes when unchanged, and cleans up resize listener on destroy', () => {
    activeDom = installTestDom(1);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    const sampleRelics: readonly RelicView[] = [
      {
        id: 'rel_hidpi_1',
        name: '旧灯铜盏',
        category: 'dungeon',
        upside: '视野 +1',
        downside: '最大气血 -4',
        charges: null,
        active: true,
      },
    ];

    const unit0 = makeTestUnit();
    const vm: UiViewModel = {
      ...baseVm,
      dungeon: buildFloorTestDungeon(2),
      party: [unit0],
      relics: sampleRelics,
    };

    hud.update(vm, { isPreview: false });

    const slots = activeDom.host.findAll((el) => el.classList.contains('nc-party-slot'));
    const slot0 = slots[0]!;
    const slot0Canvases = slot0.findAll((el) => el.tagName === 'CANVAS');
    // Portrait(32), element(16), clan(16), shield(12), weakness(0 - hidden), charge(13)
    const portraitCanvas = slot0Canvases[0]!;
    const elementCanvas = slot0Canvases[1]!;
    const clanCanvas = slot0Canvases[2]!;
    const shieldCanvas = slot0Canvases[3]!;
    const chargeCanvas = slot0Canvases[5]!;
    const legendCanvases = activeDom.host.findAll((el) => el.classList.contains('nc-legend-canvas'));
    const relicCanvasesAt1x = activeDom.host.findAll((el) => el.classList.contains('nc-relic-canvas'));
    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
    const bindingFactorCanvases = activeDom.host
      .findByClass('nc-binding-factors')!
      .findAll((el) => el.tagName === 'CANVAS');

    expect(portraitCanvas.width).toBe(32);
    expect(elementCanvas.width).toBe(16);
    expect(clanCanvas.width).toBe(16);
    expect(shieldCanvas.width).toBe(12);
    expect(chargeCanvas.width).toBe(13);
    expect(legendCanvases[0]!.width).toBe(12);
    expect(relicCanvasesAt1x[0]!.width).toBe(16);
    expect(minimapCanvas.width).toBe(164);
    expect(bindingFactorCanvases.map((c) => c.width)).toEqual([13, 13]);

    // 1. Switch DPR 1 -> 2 and call hud.update() with IDENTICAL vm data -> ALL canvases must upgrade to 2x!
    activeDom.windowObj.devicePixelRatio = 2;
    hud.update(vm, { isPreview: false });

    expect(portraitCanvas.width, 'portraitCanvas must redraw to 64px at dpr=2').toBe(64);
    expect(elementCanvas.width, 'elementCanvas must redraw to 32px at dpr=2').toBe(32);
    expect(clanCanvas.width, 'clanCanvas must redraw to 32px at dpr=2').toBe(32);
    expect(shieldCanvas.width, 'shieldCanvas must redraw to 24px at dpr=2').toBe(24);
    expect(chargeCanvas.width, 'chargeCanvas must redraw to 26px at dpr=2').toBe(26);
    for (const lc of legendCanvases) {
      expect(lc.width, 'all static minimap legend canvases must redraw to 24px at dpr=2').toBe(24);
    }
    const relicCanvasesAt2x = activeDom.host.findAll((el) => el.classList.contains('nc-relic-canvas'));
    expect(relicCanvasesAt2x[0]!.width, 'relic bar canvas must redraw to 32px at dpr=2').toBe(32);
    expect(minimapCanvas.width, 'minimapCanvas must redraw to 328px at dpr=2').toBe(328);
    expect(bindingFactorCanvases.map((c) => c.width)).toEqual([26, 26]);

    // 2. Subsequent hud.update() at the SAME dpr=2 with unchanged party must still do 0 DOM writes on party slots
    slot0.resetSubtreeWrites();
    hud.update(
      { ...vm, dungeon: { ...vm.dungeon, turn: vm.dungeon.turn + 1 } },
      { isPreview: false },
    );
    expect(slot0.getSubtreeWrites()).toBe(0);

    // 3. Switch DPR 2 -> 1 and fire ONLY window resize (no hud.update) -> legend, relic, party & minimap canvases redraw to 1x!
    activeDom.windowObj.devicePixelRatio = 1;
    activeDom.dispatchWindowResize();

    expect(portraitCanvas.width, 'resize on DPR 2->1 must redraw portraitCanvas to 32px').toBe(32);
    expect(elementCanvas.width, 'resize on DPR 2->1 must redraw elementCanvas to 16px').toBe(16);
    expect(clanCanvas.width, 'resize on DPR 2->1 must redraw clanCanvas to 16px').toBe(16);
    expect(shieldCanvas.width, 'resize on DPR 2->1 must redraw shieldCanvas to 12px').toBe(12);
    expect(chargeCanvas.width, 'resize on DPR 2->1 must redraw chargeCanvas to 13px').toBe(13);
    for (const lc of legendCanvases) {
      expect(lc.width, 'resize on DPR 2->1 must redraw legend canvases to 12px').toBe(12);
    }
    const relicCanvasesBackAt1x = activeDom.host.findAll((el) => el.classList.contains('nc-relic-canvas'));
    expect(relicCanvasesBackAt1x[0]!.width, 'resize on DPR 2->1 must redraw relic canvas to 16px').toBe(16);
    expect(minimapCanvas.width, 'resize on DPR 2->1 must redraw minimapCanvas to 164px').toBe(164);
    expect(bindingFactorCanvases.map((c) => c.width)).toEqual([13, 13]);

    // 4. destroy() cleanly removes the resize listener
    const resizeListenersBefore = activeDom.windowListeners.filter((l) => l.type === 'resize').length;
    expect(resizeListenersBefore).toBeGreaterThan(0);
    hud.destroy();
    const resizeListenersAfter = activeDom.windowListeners.filter((l) => l.type === 'resize').length;
    expect(resizeListenersAfter).toBe(0);
  });
});

// =============================================================================
// 3. Copy & Non-Wrapping Tab Keyboard Polish (HUD, Shrine, Sanctuary)
// =============================================================================

describe('R45-B Item 3: 行夜遗物 Copy, Unified 古坛择遗 Title, and Non-Wrapping Tab StopPropagation', () => {
  it('uses 行夜遗物 (never 地牢遗物) across HUD relic popover/toast/aria and Shrine offer cards, and unifies 2-option shrine title to 古坛择遗', () => {
    activeDom = installTestDom(1);

    // 1. HUD relic bar & popover & toast
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const dungeonRelic: RelicView = {
      id: 'rel_night_lantern',
      name: '旧灯铜盏',
      category: 'dungeon',
      upside: '探索视野 +1',
      downside: '敌意 +2',
      charges: null,
      active: true,
    };
    hud.update(
      {
        ...baseVm,
        relics: [dungeonRelic],
        relicToast: {
          id: dungeonRelic.id,
          name: dungeonRelic.name,
          category: 'dungeon',
          upside: dungeonRelic.upside,
          downside: dungeonRelic.downside,
          totalRelics: 1,
        },
      },
      { isPreview: false },
    );

    const relicBtn = activeDom.host.findByClass('nc-relic-slot')!;
    expect(relicBtn.getAttribute('aria-label')).toContain('行夜遗物');
    expect(relicBtn.getAttribute('aria-label')).not.toContain('地牢遗物');

    const relicList = activeDom.host.findByClass('nc-relic-list')!;
    relicList.dispatch('click', { target: relicBtn });
    const popCat = activeDom.host.findByClass('nc-relic-pop-cat')!;
    expect(popCat.textContent).toBe('行夜遗物');

    const toastTag = activeDom.host.findByClass('nc-relic-toast-tag')!;
    expect(toastTag.textContent).toContain('行夜遗物');
    expect(toastTag.textContent).not.toContain('地牢遗物');
    hud.destroy();

    // 2. Shrine offer modal: 2-option title = 古坛择遗, dungeon category = 行夜遗物
    const shrineModal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    const combatRelic: RelicView = {
      id: 'rel_combat_1',
      name: '青铜镇尺',
      category: 'combat',
      upside: '首回合护盾 +8',
      downside: '速度 -1',
      charges: null,
      active: true,
    };

    const twoOptionOffer: ShrineOfferView = {
      shrineId: 'shrine-2opt',
      options: [combatRelic, dungeonRelic],
    };
    shrineModal.update(twoOptionOffer);
    const shrineTitle = activeDom.host.findByClass('nc-shrine-title')!;
    expect(shrineTitle.textContent).toBe('古坛择遗');
    expect(shrineTitle.textContent).not.toBe('古坛遗物择取');

    const cards = activeDom.host.findAll((el) => el.classList.contains('nc-shrine-card'));
    expect(cards).toHaveLength(2);
    expect(cards[1]!.textContent).toContain('行夜遗物');
    expect(cards[1]!.textContent).not.toContain('地牢遗物');

    // 1-option offer also uses 古坛择遗
    shrineModal.update({ shrineId: 'shrine-1opt', options: [dungeonRelic] });
    expect(shrineTitle.textContent).toBe('古坛择遗');
    shrineModal.destroy();
  });

  it('calls stopPropagation and stopImmediatePropagation (without preventDefault) on non-wrapping Tab / Shift+Tab in shrineOfferModal and sanctuaryModal', () => {
    activeDom = installTestDom(1);
    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy);

    // 1. shrineOfferModal non-wrapping Tab & Shift+Tab
    const shrineModal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    const offer: ShrineOfferView = {
      shrineId: 'shrine-tab',
      options: CONTENT_PACK.relics.slice(0, 3).map((r) => ({
        id: r.id,
        name: r.name,
        category: r.category,
        upside: r.upsideSummary,
        downside: r.downsideSummary,
        charges: null,
        active: true,
      })),
    };
    shrineModal.update(offer);
    const shrineCards = activeDom.host.findAll((el) => el.classList.contains('nc-shrine-card'));
    const shrineSkip = activeDom.host.findByClass('nc-shrine-skip-btn')!;

    // Focus on first card, press forward Tab (non-wrapping -> moves natively inside modal, MUST stop propagation!)
    shrineCards[0]!.focus();
    const shrineInnerFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
    expect(shrineInnerFwd).toEqual({
      defaultPrevented: false,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(downstreamSpy).not.toHaveBeenCalled();

    // Focus on skip button (last), press Shift+Tab (non-wrapping -> moves natively backward inside modal, MUST stop propagation!)
    shrineSkip.focus();
    const shrineInnerBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
    expect(shrineInnerBack).toEqual({
      defaultPrevented: false,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(downstreamSpy).not.toHaveBeenCalled();
    shrineModal.destroy();

    // 2. sanctuaryModal non-wrapping Tab & Shift+Tab
    const sanctuaryModal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const prompt: SanctuaryPromptView = {
      sanctuaryId: 'sanc-tab',
      floor: 2,
      floorHostility: 10,
      livingCount: 3,
      faintedCount: 0,
      partyCount: 3,
      kindleLivingHealPct: 45,
      kindleRevivePct: 35,
      kindleHostilityDelta: 8,
      kindleTotalHeal: 40,
      meditateHostilityRelief: 10,
      meditateActualHostilityDelta: -10,
      meditateLivingHealPct: 15,
      meditateTotalHeal: 12,
      meditateChargeGain: 1,
    };
    sanctuaryModal.update(prompt);
    const sancCards = activeDom.host.findAll((el) => el.classList.contains('nc-sanctuary-card'));
    const sancLeave = activeDom.host.findByClass('nc-sanctuary-leave-btn')!;

    // Focus on first card, press forward Tab (non-wrapping)
    sancCards[0]!.focus();
    const sancInnerFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
    expect(sancInnerFwd).toEqual({
      defaultPrevented: false,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(downstreamSpy).not.toHaveBeenCalled();

    // Focus on leaveBtn (last), press Shift+Tab (non-wrapping)
    sancLeave.focus();
    const sancInnerBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
    expect(sancInnerBack).toEqual({
      defaultPrevented: false,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(downstreamSpy).not.toHaveBeenCalled();

    window.removeEventListener('keydown', downstreamSpy);
    sanctuaryModal.destroy();
  });

  it('keeps owned UI files free of #FFFFFF/#000000, Math.random, shadowBlur, forbidden terms, 地牢遗物, and 古坛遗物择取', () => {
    const ownedFiles = [
      'src/ui/hud.ts',
      'src/ui/shrineOfferModal.ts',
      'src/ui/sanctuaryModal.ts',
    ];
    for (const rel of ownedFiles) {
      const content = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(content.toUpperCase(), `${rel} must not contain #FFFFFF`).not.toContain('#FFFFFF');
      expect(content.toUpperCase(), `${rel} must not contain #000000`).not.toContain('#000000');
      expect(content, `${rel} must not call Math.random`).not.toContain('Math.random');
      expect(content, `${rel} must not use shadowBlur`).not.toContain('shadowBlur');
      expect(content, `${rel} must not use 地牢遗物`).not.toContain('地牢遗物');
      expect(content, `${rel} must not use 古坛遗物择取`).not.toContain('古坛遗物择取');
      expect(content, `${rel} must not contain ★`).not.toContain('★');
      expect(findForbiddenTerm(content), `${rel} originality check`).toBeNull();
    }
  });
});
