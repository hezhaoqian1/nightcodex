import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { PALETTE, withAlpha } from '../src/render/palette';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  DungeonView,
  MinimapCellView,
  SanctuaryPromptView,
  ShrineOfferView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM & Canvas Spy Harness for R42 TDD Suite
// =============================================================================

interface RecordedSegment {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

interface CanvasSpy {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: Array<{
    readonly strokeStyle: string;
    readonly lineWidth: number;
    readonly segments: readonly RecordedSegment[];
  }>;
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
  reset(): void;
}

function createCanvasSpy(): CanvasSpy {
  let strokeStyle = '';
  let fillStyle = '';
  let lineWidth = 1;
  let saveCalls = 0;
  let restoreCalls = 0;
  let penX = 0;
  let penY = 0;
  let pathSegments: RecordedSegment[] = [];
  const strokes: Array<{
    readonly strokeStyle: string;
    readonly lineWidth: number;
    readonly segments: readonly RecordedSegment[];
  }> = [];

  const ctx = {
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
    },
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = Number(v);
    },
    globalAlpha: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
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
    setTransform() {},
    translate() {},
    scale() {},
    rotate() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {
      strokes.push({ strokeStyle, lineWidth, segments: [] });
    },
    beginPath() {
      pathSegments = [];
    },
    closePath() {},
    moveTo(x: number, y: number) {
      penX = x;
      penY = y;
    },
    lineTo(x: number, y: number) {
      pathSegments.push({
        strokeStyle,
        lineWidth,
        x1: penX,
        y1: penY,
        x2: x,
        y2: y,
      });
      penX = x;
      penY = y;
    },
    arc() {},
    ellipse() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    roundRect() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {
      strokes.push({
        strokeStyle,
        lineWidth,
        segments: [...pathSegments],
      });
    },
    fillText() {},
    strokeText() {},
    measureText: () => ({ width: 20 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    strokes,
    saveCount: () => saveCalls,
    restoreCount: () => restoreCalls,
    reset() {
      strokes.length = 0;
      pathSegments = [];
      saveCalls = 0;
      restoreCalls = 0;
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
  public value = '';
  public placeholder = '';
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 200;
  public clientHeight = 200;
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

  public select(): void {}

  public scrollIntoView(): void {}

  public getBoundingClientRect(): { left: number; top: number; width: number; height: number; right: number; bottom: number } {
    return { left: 0, top: 0, width: 100, height: 40, right: 100, bottom: 40 };
  }

  public getClientRects(): readonly { left: number; top: number; width: number; height: number }[] {
    return this.hidden ? [] : [{ left: 0, top: 0, width: 100, height: 40 }];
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
    const parts = selector
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (parts.some((p) => matchesSimpleSelector(child, p))) {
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

class FakeInputElement extends FakeElement {
  constructor(docState: DocState) {
    super('input', docState);
  }
}

function matchesSimpleSelector(el: FakeElement, sel: string): boolean {
  if (sel === '[role="dialog"]') {
    return el.getAttribute('role') === 'dialog';
  }
  if (sel === '[hidden]') {
    return el.hidden;
  }
  if (sel === 'button[data-slot-index]') {
    return el.tagName === 'BUTTON' && el.dataset.slotIndex !== undefined;
  }
  if (sel === 'button:not([disabled])') {
    return el.tagName === 'BUTTON' && !el.disabled;
  }
  if (sel === 'input:not([disabled])') {
    return el.tagName === 'INPUT' && !el.disabled;
  }
  if (sel === '[tabindex]:not([tabindex="-1"])') {
    return el.tabIndex >= 0;
  }
  if (sel.startsWith('.')) {
    return el.classList.contains(sel.slice(1));
  }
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
  readonly windowListeners: ListenerRecord[];
  dispatchWindowKeyDown(overrides: {
    readonly key: string;
    readonly code?: string;
    readonly repeat?: boolean;
    readonly shiftKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly metaKey?: boolean;
    readonly altKey?: boolean;
    readonly defaultPrevented?: boolean;
    readonly target?: FakeElement | null;
  }): KeyDispatchResult;
  restore(): void;
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
] as const;

function installTestDom(): TestDomHarness {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of DOM_KEYS) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }

  const docState: DocState = { activeElement: null };
  const host = new FakeElement('div', docState);
  const docListeners: ListenerRecord[] = [];
  const windowListeners: ListenerRecord[] = [];

  const fakeDoc = {
    get activeElement() {
      return docState.activeElement;
    },
    createElement(tag: string) {
      const lower = tag.toLowerCase();
      if (lower === 'button') return new FakeButtonElement(docState);
      if (lower === 'input') return new FakeInputElement(docState);
      return new FakeElement(lower, docState);
    },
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

  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (ev: unknown) => void, capture = false) {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture = false) {
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
    matchMedia: () => ({ matches: false }),
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLInputElement', {
    value: FakeInputElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });

  return {
    host,
    docState,
    windowListeners,
    dispatchWindowKeyDown(overrides) {
      let defaultPrevented = overrides.defaultPrevented ?? false;
      let propagationStopped = false;
      let immediatePropagationStopped = false;
      const ev = {
        key: overrides.key,
        code: overrides.code ?? overrides.key,
        repeat: overrides.repeat ?? false,
        shiftKey: overrides.shiftKey ?? false,
        ctrlKey: overrides.ctrlKey ?? false,
        metaKey: overrides.metaKey ?? false,
        altKey: overrides.altKey ?? false,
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
      // Capture listeners run first, then bubble listeners; stopImmediatePropagation halts subsequent window listeners!
      const ordered = [
        ...windowListeners.filter((l) => l.type === 'keydown' && l.capture),
        ...windowListeners.filter((l) => l.type === 'keydown' && !l.capture),
      ];
      for (const entry of ordered) {
        if (immediatePropagationStopped) {
          break;
        }
        entry.listener(ev);
      }
      return {
        defaultPrevented,
        propagationStopped,
        immediatePropagationStopped,
      };
    },
    restore() {
      for (const k of DOM_KEYS) {
        const desc = saved.get(k);
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[k];
        } else {
          Object.defineProperty(globalThis, k, desc);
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
    hp: overrides.hp ?? 48,
    maxHp: overrides.maxHp ?? 64,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 1,
    maxCharge: overrides.maxCharge ?? 4,
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses,
    clanTelemetry: overrides.clanTelemetry,
    switchForecast: overrides.switchForecast,
    eotWarning: overrides.eotWarning,
  };
}

let activeDom: TestDomHarness | null = null;
afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// 1. mon-qa [15:08] — 4-Modal Keyboard Defense-in-Depth
// =============================================================================

describe('R42-B Task 1: 4-Modal Keyboard Defense-in-Depth', () => {
  it('pactReplaceModal respects defaultPrevented at entry and calls stopImmediatePropagation on every handled branch', () => {
    activeDom = installTestDom();
    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
    });
    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy);

    const request: PactReplaceRequest = {
      targetIndex: 0,
      targetName: '檐鸣兽',
      targetSpeciesId: 'echo_eaves',
      targetClan: 'echo',
      targetElement: 'water',
      chancePct: 72,
      recommendedSlotIndex: 1,
      slots: [
        {
          slotIndex: 0,
          unit: makeUnit({ speciesId: 'ember_candle', name: '烛烬兽', clan: 'ember', element: 'fire', isActive: true }),
          isLivingActive: true,
          isRecommended: false,
        },
        {
          slotIndex: 1,
          unit: makeUnit({ speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood', row: 'back' }),
          isLivingActive: false,
          isRecommended: true,
        },
        {
          slotIndex: 2,
          unit: makeUnit({ speciesId: 'seal_tablet', name: '简印兽', clan: 'seal', element: 'metal', row: 'back', hp: 0 }),
          isLivingActive: false,
          isRecommended: false,
        },
      ],
    };

    modal.open(request);

    // 1. Entry guard: event.defaultPrevented === true must short-circuit completely
    for (const ev of [
      { key: 'Escape', code: 'Escape' },
      { key: '2', code: 'Digit2' },
      { key: 'p', code: 'KeyP' },
      { key: 'Enter', code: 'Enter' },
      { key: 'ArrowRight', code: 'ArrowRight' },
      { key: 'Tab', code: 'Tab' },
    ]) {
      const res = activeDom.dispatchWindowKeyDown({ ...ev, defaultPrevented: true });
      expect(res.propagationStopped, `pactReplaceModal must ignore defaultPrevented ${ev.key}`).toBe(false);
      expect(res.immediatePropagationStopped, `pactReplaceModal must ignore defaultPrevented ${ev.key}`).toBe(false);
    }
    expect(modal.isOpen()).toBe(true);
    expect(onCancel).not.toHaveBeenCalled();
    expect(onSelectSlot).not.toHaveBeenCalled();

    // 2. ArrowRight handled branch calls preventDefault + stopPropagation + stopImmediatePropagation
    downstreamSpy.mockClear();
    const arrowRes = activeDom.dispatchWindowKeyDown({ key: 'ArrowRight', code: 'ArrowRight' });
    expect(arrowRes).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(downstreamSpy).not.toHaveBeenCalled();

    // 3. Tab wrap (forward from cancelBtn and backward Shift+Tab from first selectable slot)
    const cancelBtn = activeDom.host.findByClass('nc-pact-replace-cancel')!;
    cancelBtn.focus();
    const tabFwd = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(tabFwd).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(downstreamSpy).not.toHaveBeenCalled();

    const tabBack = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
    expect(tabBack).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.docState.activeElement).toBe(cancelBtn);

    // 4. Repeat Escape/Digit2/KeyP/Enter all stop immediate propagation without firing callbacks
    for (const ev of [
      { key: 'Escape', code: 'Escape', repeat: true },
      { key: '2', code: 'Digit2', repeat: true },
      { key: 'p', code: 'KeyP', repeat: true },
      { key: 'Enter', code: 'Enter', repeat: true },
    ]) {
      const rep = activeDom.dispatchWindowKeyDown(ev);
      expect(rep, `pactReplaceModal repeat ${ev.code}`).toEqual({
        defaultPrevented: true,
        propagationStopped: true,
        immediatePropagationStopped: true,
      });
    }
    expect(onCancel).not.toHaveBeenCalled();
    expect(onSelectSlot).not.toHaveBeenCalled();

    // 5. Non-repeat Digit2, KeyP, Enter, Escape all stopImmediatePropagation
    const d2 = activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' });
    expect(d2).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(onSelectSlot).toHaveBeenLastCalledWith(0, 1);

    modal.open(request);
    const kp = activeDom.dispatchWindowKeyDown({ key: 'p', code: 'KeyP' });
    expect(kp).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(onSelectSlot).toHaveBeenCalledTimes(2);

    modal.open(request);
    const ent = activeDom.dispatchWindowKeyDown({ key: 'Enter', code: 'Enter' });
    expect(ent).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(onSelectSlot).toHaveBeenCalledTimes(3);

    modal.open(request);
    const esc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
    expect(esc).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(downstreamSpy).not.toHaveBeenCalled();

    window.removeEventListener('keydown', downstreamSpy);
    modal.destroy();
  });

  it('codexModal respects defaultPrevented at entry and calls stopImmediatePropagation on Escape, /, Arrow/Home/End, and Tab wrap', () => {
    activeDom = installTestDom();
    const onClose = vi.fn();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, onClose);
    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy);

    const previewCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;
    codex.open(previewCodex);

    // 1. Entry guard: event.defaultPrevented === true must short-circuit
    for (const key of ['Escape', '/', 'ArrowRight', 'Home', 'End', 'Tab']) {
      const res = activeDom.dispatchWindowKeyDown({ key, defaultPrevented: true });
      expect(res.propagationStopped, `codexModal must ignore defaultPrevented ${key}`).toBe(false);
      expect(res.immediatePropagationStopped, `codexModal must ignore defaultPrevented ${key}`).toBe(false);
    }
    expect(codex.isOpen()).toBe(true);
    expect(onClose).not.toHaveBeenCalled();

    // 2. ArrowRight, End, Home call stopImmediatePropagation
    downstreamSpy.mockClear();
    for (const key of ['ArrowRight', 'End', 'Home']) {
      const res = activeDom.dispatchWindowKeyDown({ key });
      expect(res, `codexModal ${key}`).toEqual({
        defaultPrevented: true,
        propagationStopped: true,
        immediatePropagationStopped: true,
      });
    }
    expect(downstreamSpy).not.toHaveBeenCalled();

    // 3. '/' focuses search input and calls stopImmediatePropagation
    const slashRes = activeDom.dispatchWindowKeyDown({ key: '/', code: 'Slash' });
    expect(slashRes).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(downstreamSpy).not.toHaveBeenCalled();

    // 4. Tab wrap calls stopImmediatePropagation (focus outside modal pulls into first; Shift+Tab wraps to last)
    const outsideEl = new FakeElement('button', activeDom.docState);
    outsideEl.focus();
    const tabPullIn = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(tabPullIn).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });

    const tabShiftWrap = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
    expect(tabShiftWrap).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(downstreamSpy).not.toHaveBeenCalled();

    // 5. Escape calls stopImmediatePropagation both when clearing search and when closing modal
    const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
    searchInput.value = '烛烬';
    const escClearRes = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
    expect(escClearRes).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(codex.isOpen()).toBe(true);
    expect(searchInput.value).toBe('');
    expect(onClose).not.toHaveBeenCalled();

    const escRes = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
    expect(escRes).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(codex.isOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(downstreamSpy).not.toHaveBeenCalled();

    window.removeEventListener('keydown', downstreamSpy);
    codex.destroy();
  });

  it('shrineOfferModal swallows repeat shortcuts before returning and calls stopImmediatePropagation on every handled branch', () => {
    activeDom = installTestDom();
    const onPick = vi.fn();
    const onSkip = vi.fn();
    const shrineModal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick,
      onSkip,
    });
    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy);

    const offer: ShrineOfferView = {
      shrineId: 'shrine_r42',
      options: [
        {
          id: 'rel_1',
          name: '寒泉玉佩',
          category: 'combat',
          upside: '首回合护盾 +8',
          downside: '敌意 +3',
          charges: null,
          active: true,
        },
        {
          id: 'rel_2',
          name: '旧灯铜盏',
          category: 'dungeon',
          upside: '视野 +1',
          downside: '最大气血 -4',
          charges: 2,
          active: true,
        },
        {
          id: 'rel_3',
          name: '青契石印',
          category: 'pact',
          upside: '结契率 +10%',
          downside: '首回合减防 1',
          charges: null,
          active: true,
        },
      ],
    };

    shrineModal.update(offer);

    // 1. Repeat shortcuts MUST call preventDefault + stopPropagation + stopImmediatePropagation without invoking callbacks!
    const repeatKeys = [
      { key: '1', code: 'Digit1' },
      { key: '2', code: 'Numpad2' },
      { key: '3', code: 'Digit3' },
      { key: '0', code: 'Digit0' },
      { key: '0', code: 'Numpad0' },
      { key: 's', code: 'KeyS' },
      { key: 'S', code: 'KeyS' },
      { key: 'Escape', code: 'Escape' },
    ];
    for (const rk of repeatKeys) {
      const res = activeDom.dispatchWindowKeyDown({ ...rk, repeat: true });
      expect(res, `shrineOfferModal repeat ${rk.code}/${rk.key} must not leak to Phaser`).toEqual({
        defaultPrevented: true,
        propagationStopped: true,
        immediatePropagationStopped: true,
      });
    }
    expect(onPick).not.toHaveBeenCalled();
    expect(onSkip).not.toHaveBeenCalled();
    expect(downstreamSpy).not.toHaveBeenCalled();

    // 2. Tab wrap (Shift+Tab on first card -> skipBtn, forward Tab on skipBtn -> first card)
    const shiftWrap = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
    expect(shiftWrap).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    const fwdWrap = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(fwdWrap).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(downstreamSpy).not.toHaveBeenCalled();

    // 3. Non-repeat Digit1, Digit2, Digit3, KeyS, Escape all call stopImmediatePropagation
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' })).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' })).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.dispatchWindowKeyDown({ key: '3', code: 'Digit3' })).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.dispatchWindowKeyDown({ key: 's', code: 'KeyS' })).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' })).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(onPick.mock.calls).toEqual([[0], [1], [2]]);
    expect(onSkip).toHaveBeenCalledTimes(2);
    expect(downstreamSpy).not.toHaveBeenCalled();

    window.removeEventListener('keydown', downstreamSpy);
    shrineModal.destroy();
  });

  it('sanctuaryModal swallows repeat shortcuts before returning and calls stopImmediatePropagation on every handled branch', () => {
    activeDom = installTestDom();
    const onChoose = vi.fn();
    const sanctuaryModal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose,
    });
    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy);

    const prompt: SanctuaryPromptView = {
      sanctuaryId: 'sanc_r42',
      floor: 2,
      floorHostility: 12,
      livingCount: 2,
      faintedCount: 1,
      partyCount: 3,
      kindleLivingHealPct: 45,
      kindleRevivePct: 35,
      kindleHostilityDelta: 8,
      kindleTotalHeal: 42,
      meditateHostilityRelief: 10,
      meditateActualHostilityDelta: -10,
      meditateLivingHealPct: 15,
      meditateTotalHeal: 14,
      meditateChargeGain: 1,
    };

    sanctuaryModal.update(prompt);

    // 1. Repeat shortcuts MUST call preventDefault + stopPropagation + stopImmediatePropagation without invoking onChoose!
    const repeatKeys = [
      { key: '1', code: 'Digit1' },
      { key: '2', code: 'Numpad2' },
      { key: '0', code: 'Digit0' },
      { key: '0', code: 'Numpad0' },
      { key: 's', code: 'KeyS' },
      { key: 'S', code: 'KeyS' },
      { key: 'Escape', code: 'Escape' },
    ];
    for (const rk of repeatKeys) {
      const res = activeDom.dispatchWindowKeyDown({ ...rk, repeat: true });
      expect(res, `sanctuaryModal repeat ${rk.code}/${rk.key} must not leak to Phaser`).toEqual({
        defaultPrevented: true,
        propagationStopped: true,
        immediatePropagationStopped: true,
      });
    }
    expect(onChoose).not.toHaveBeenCalled();
    expect(downstreamSpy).not.toHaveBeenCalled();

    // 2. Tab wrap (Shift+Tab on first card -> leaveBtn, forward Tab on leaveBtn -> first card)
    expect(activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true })).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' })).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });

    // 3. Non-repeat Digit1, Digit2, KeyS, Escape all call stopImmediatePropagation
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' })).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' })).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.dispatchWindowKeyDown({ key: 's', code: 'KeyS' })).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' })).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(onChoose.mock.calls).toEqual([['kindle'], ['meditate'], ['leave'], ['leave']]);
    expect(downstreamSpy).not.toHaveBeenCalled();

    window.removeEventListener('keydown', downstreamSpy);
    sanctuaryModal.destroy();
  });
});

// =============================================================================
// 2. mon-core 13:20 — Minimap Uint8Array Reuse, 2-Path Wall Batching & Party Slot Memoization
// =============================================================================

function buildTestDungeon(width: number, height: number, playerX: number, playerY: number): DungeonView {
  const cells: MinimapCellView[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inVisRoom = x >= 2 && x <= 5 && y >= 2 && y <= 4;
      const inExpRoom = x >= 8 && x <= 11 && y >= 6 && y <= 8;
      const walkable = inVisRoom || inExpRoom;
      const fog = inVisRoom ? 'visible' : inExpRoom ? 'explored' : 'hidden';
      cells.push({
        x,
        y,
        walkable,
        fog,
        marker: x === 4 && y === 3 ? 'relic' : 'none',
        hasLantern: x === 3 && y === 3,
      });
    }
  }
  return {
    floor: 1,
    maxFloor: 5,
    floorTitle: '残碑前廊',
    width,
    height,
    playerX,
    playerY,
    turn: 1,
    exploredPct: 24,
    cells,
  };
}

describe('R42-B Task 2: HUD Minimap Perf & Party Slot Memoization', () => {
  it('reuses minimap scratch Uint8Array without per-redraw allocations and batches wall strokes into <= 2 paths with pixel-identical segments', () => {
    activeDom = installTestDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    // 1. Render initial 28x28 floor with both visible (4x3 = 12 cells) and explored (4x3 = 12 cells) rooms
    const dungeonA = buildTestDungeon(28, 28, 3, 3);
    hud.update({ ...baseVm, dungeon: dungeonA }, { isPreview: false });

    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
    const spy = minimapCanvas.canvasSpy!;
    expect(spy).not.toBeNull();

    const visColor = PALETTE.textMuted;
    const expColor = withAlpha(PALETTE.borderStrong, 0.92);

    const visStrokes = spy.strokes.filter((s) => s.strokeStyle === visColor);
    const expStrokes = spy.strokes.filter((s) => s.strokeStyle === expColor);

    // Must batch ALL visible wall segments into 1 stroke call and ALL explored wall segments into 1 stroke call!
    expect(visStrokes.length).toBe(1);
    expect(expStrokes.length).toBe(1);

    // Verify pixel-identical segment coordinates for both rooms
    // Desktop minimap is 164x126, pad=6, 28x28 => rawCellSize = min(152/28, 114/28) = 4.071 => cellSize = 4
    // gridW = 112, gridH = 112 => offsetX = floor((164-112)/2) = 26, offsetY = floor((126-112)/2) = 7
    const cellSize = 4;
    const offsetX = 26;
    const offsetY = 7;

    const expectedSegmentsForRect = (
      x0: number,
      x1: number,
      y0: number,
      y1: number,
    ): string[] => {
      const segs: string[] = [];
      for (let y = y0; y <= y1; y += 1) {
        for (let x = x0; x <= x1; x += 1) {
          const px = offsetX + x * cellSize;
          const py = offsetY + y * cellSize;
          if (y === y0) segs.push(`${px},${py + 0.5}->${px + cellSize},${py + 0.5}`);
          if (y === y1) segs.push(`${px},${py + cellSize - 0.5}->${px + cellSize},${py + cellSize - 0.5}`);
          if (x === x0) segs.push(`${px + 0.5},${py}->${px + 0.5},${py + cellSize}`);
          if (x === x1) segs.push(`${px + cellSize - 0.5},${py}->${px + cellSize - 0.5},${py + cellSize}`);
        }
      }
      return segs.sort();
    };

    const actualVisSegs = visStrokes[0]!.segments
      .map((s) => `${s.x1},${s.y1}->${s.x2},${s.y2}`)
      .sort();
    const actualExpSegs = expStrokes[0]!.segments
      .map((s) => `${s.x1},${s.y1}->${s.x2},${s.y2}`)
      .sort();

    expect(actualVisSegs).toEqual(expectedSegmentsForRect(2, 5, 2, 4));
    expect(actualExpSegs).toEqual(expectedSegmentsForRect(8, 11, 6, 8));
    expect(spy.saveCount()).toBe(spy.restoreCount());

    // 2. Subsequent redraws at <= high-water size must allocate ZERO Uint8Arrays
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
      hud.update({ ...baseVm, dungeon: buildTestDungeon(28, 28, 4, 3) }, { isPreview: false });
      hud.update({ ...baseVm, dungeon: buildTestDungeon(28, 28, 5, 3) }, { isPreview: false });
      hud.update({ ...baseVm, dungeon: buildTestDungeon(20, 20, 3, 3) }, { isPreview: false });
      expect(allocCount).toBe(0);

      // Growing beyond previous high-water mark (40x40 = 1600 > 784) allocates once, then reuses cleanly
      hud.update({ ...baseVm, dungeon: buildTestDungeon(40, 40, 3, 3) }, { isPreview: false });
      expect(allocCount).toBe(1);
      hud.update({ ...baseVm, dungeon: buildTestDungeon(40, 40, 4, 3) }, { isPreview: false });
      expect(allocCount).toBe(1);
    } finally {
      Object.defineProperty(globalThis, 'Uint8Array', {
        value: OriginalUint8Array,
        configurable: true,
        writable: true,
      });
    }

    // 3. Stale walkable grid cells from a previous floor must be cleared (no phantom walls when room shrinks)
    spy.reset();
    const visibleOnlyDungeon: DungeonView = {
      ...dungeonA,
      playerX: 2,
      playerY: 2,
      cells: dungeonA.cells.map((c) =>
        c.x === 2 && c.y === 2
          ? { ...c, walkable: true, fog: 'visible', marker: 'none' }
          : { ...c, walkable: false, fog: 'hidden', marker: 'none' },
      ),
    };
    hud.update({ ...baseVm, dungeon: visibleOnlyDungeon }, { isPreview: false });
    const singleVis = spy.strokes.filter((s) => s.strokeStyle === visColor);
    const singleExp = spy.strokes.filter((s) => s.strokeStyle === expColor);
    expect(singleVis.length).toBe(1);
    expect(singleExp.length).toBe(0);
    expect(singleVis[0]!.segments.length).toBe(4); // exactly 4 sides of the single walkable cell

    hud.destroy();
  });

  it('memoizes updatePartySlot per slot with zero DOM writes when unchanged, and updates immediately on every dynamic field change', () => {
    activeDom = installTestDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('battle').getSnapshot();

    const unit0 = makeUnit({
      instanceId: 'ally_0',
      speciesId: 'ember_candle',
      name: '烛烬兽',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      isActive: true,
      hp: 50,
      maxHp: 64,
      shield: 6,
      charge: 2,
      maxCharge: 4,
      affixes: [{ id: 'afx_bark', name: '厚皮', summary: '气血上限 +16', polarity: 'positive' }],
    });
    const unit1 = makeUnit({
      instanceId: 'ally_1',
      speciesId: 'corrode_moss',
      name: '苔蚀兽',
      clan: 'corrode',
      element: 'wood',
      row: 'back',
      isActive: false,
      hp: 40,
      maxHp: 56,
      shield: 0,
      charge: 1,
      maxCharge: 4,
      switchForecast: {
        matchup: 'advantage',
        counteredByEnemyElement: null,
        countersEnemyElement: 'earth',
        estimatedIncomingDamage: 8,
        estimatedNetDamage: 8,
        highRisk: false,
        lethalRisk: false,
        isForcedSwitch: false,
        badgeLabel: '克制',
        badgeTone: 'advantage',
        tooltip: '换入克制目标，预计承伤 8',
      },
      eotWarning: {
        corrodeDamage: 4,
        echoDamage: 0,
        totalDamage: 4,
        netHpDamage: 4,
        lethalRisk: false,
        badgeLabel: '末-4',
        tooltip: '回合末侵蚀 -4 气血',
      },
      statuses: [{ id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' }],
      clanTelemetry: {
        corrodeStacks: 2,
        corrodeDefShred: 2,
        corrodeEotDamage: 4,
        sealStacks: 0,
        sealSlow: 0,
        echoStacks: 0,
        pendingEcho: 0,
        emberStacks: 0,
        emberBonusPct: 0,
      },
    });

    const vm1: UiViewModel = {
      ...baseVm,
      party: [unit0, unit1], // slot 2 is empty
    };
    hud.update(vm1, { isPreview: false });

    const slots = activeDom.host.findAll((el) => el.classList.contains('nc-party-slot'));
    expect(slots.length).toBe(3);

    // Reset write counters on all 3 slots, then push an update with identical party data (new object copies!)
    for (const s of slots) s.resetSubtreeWrites();

    const vmSameParty: UiViewModel = {
      ...vm1,
      dungeon: { ...vm1.dungeon, turn: vm1.dungeon.turn + 1 },
      party: [{ ...unit0, affixes: [...unit0.affixes] }, { ...unit1, statuses: [...(unit1.statuses ?? [])] }],
    };
    hud.update(vmSameParty, { isPreview: false });

    expect(slots[0]!.getSubtreeWrites(), 'unchanged slot 0 must perform 0 DOM writes').toBe(0);
    expect(slots[1]!.getSubtreeWrites(), 'unchanged slot 1 must perform 0 DOM writes').toBe(0);
    expect(slots[2]!.getSubtreeWrites(), 'unchanged empty slot 2 must perform 0 DOM writes').toBe(0);

    // Mutate ONLY slot 0 HP -> slot 0 updates, slots 1 & 2 stay at 0 writes
    hud.update(
      { ...vmSameParty, party: [{ ...unit0, hp: 12 }, unit1] },
      { isPreview: false },
    );
    expect(slots[0]!.getSubtreeWrites()).toBeGreaterThan(0);
    expect(slots[0]!.findByClass('nc-hp-text')!.textContent).toContain('12/64');
    expect(slots[1]!.getSubtreeWrites()).toBe(0);
    expect(slots[2]!.getSubtreeWrites()).toBe(0);

    // Mutate ONLY slot 1 switchForecast (advantage -> lethal) -> slot 1 updates, slot 0 stays at 0 writes
    for (const s of slots) s.resetSubtreeWrites();
    const unit1Lethal: UnitView = {
      ...unit1,
      switchForecast: {
        ...unit1.switchForecast!,
        matchup: 'disadvantage',
        lethalRisk: true,
        badgeLabel: '致命',
        badgeTone: 'lethal',
        tooltip: '换入致命危险',
      },
    };
    hud.update(
      { ...vmSameParty, party: [{ ...unit0, hp: 12 }, unit1Lethal] },
      { isPreview: false },
    );
    expect(slots[0]!.getSubtreeWrites()).toBe(0);
    expect(slots[1]!.getSubtreeWrites()).toBeGreaterThan(0);
    expect(slots[1]!.findByClass('nc-switch-badge')!.textContent).toBe('致命');

    // Mutate ONLY slot 1 eotWarning & clanTelemetry -> updates immediately
    for (const s of slots) s.resetSubtreeWrites();
    hud.update(
      {
        ...vmSameParty,
        party: [
          { ...unit0, hp: 12 },
          {
            ...unit1Lethal,
            eotWarning: {
              ...unit1Lethal.eotWarning!,
              totalDamage: 9,
              lethalRisk: true,
              badgeLabel: '末-9!',
              tooltip: '回合末侵蚀 -9 致命',
            },
          },
        ],
      },
      { isPreview: false },
    );
    expect(slots[1]!.getSubtreeWrites()).toBeGreaterThan(0);
    expect(slots[1]!.findByClass('nc-eot-badge')!.textContent).toBe('末-9!');

    // Mutate slot 0 across shield, charge, row, isActive, affixes, clanTelemetry, and fainted state -> zero stale UI
    for (const s of slots) s.resetSubtreeWrites();
    hud.update(
      {
        ...vmSameParty,
        party: [
          {
            ...unit0,
            hp: 12,
            shield: 14,
            charge: 4,
            row: 'back',
            isActive: false,
            affixes: [{ id: 'afx_iron', name: '沉铁', summary: '防+2 速-5', polarity: 'tradeoff' }],
            clanTelemetry: {
              corrodeStacks: 0,
              corrodeDefShred: 0,
              corrodeEotDamage: 0,
              sealStacks: 0,
              sealSlow: 0,
              echoStacks: 0,
              pendingEcho: 0,
              emberStacks: 2,
              emberBonusPct: 24,
            },
          },
          unit1Lethal,
        ],
      },
      { isPreview: false },
    );
    expect(slots[0]!.getSubtreeWrites()).toBeGreaterThan(0);
    expect(slots[0]!.findByClass('nc-shield-text')!.textContent).toBe('+14');
    expect(slots[0]!.findByClass('nc-row-chip')!.textContent).toBe('后排');
    expect(slots[0]!.classList.contains('nc-party-slot--active')).toBe(false);
    expect(slots[0]!.findByClass('nc-slot-affixes')!.textContent).toContain('沉铁');
    expect(slots[0]!.findByClass('nc-status-pills')!.textContent).toContain('燃+24%');

    // Mutate slot 2 from empty -> occupied -> empty again
    for (const s of slots) s.resetSubtreeWrites();
    const unit2 = makeUnit({ speciesId: 'echo_eaves', name: '檐鸣兽', row: 'back', hp: 30, maxHp: 50 });
    hud.update(
      { ...vmSameParty, party: [{ ...unit0, hp: 12 }, unit1Lethal, unit2] },
      { isPreview: false },
    );
    expect(slots[2]!.getSubtreeWrites()).toBeGreaterThan(0);
    expect(slots[2]!.findByClass('nc-slot-name')!.textContent).toBe('檐鸣兽');

    for (const s of slots) s.resetSubtreeWrites();
    hud.update(
      { ...vmSameParty, party: [{ ...unit0, hp: 12 }, unit1Lethal] },
      { isPreview: false },
    );
    expect(slots[2]!.getSubtreeWrites()).toBeGreaterThan(0);
    expect(slots[2]!.disabled).toBe(true);

    hud.destroy();
  });
});

// =============================================================================
// 3. mon-qa [14:42] Observation #1 — Inline Eastern Ink-Ash SVG Favicon
// =============================================================================

describe('R42-B Task 3: Inline Eastern Ink-Ash SVG Favicon in index.html', () => {
  it('embeds a crisp Nightcodex ink-deep (#0E1422) & amber-gold (#E2A44F) diamond lantern SVG favicon without #FFFFFF/#000000', () => {
    const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');
    const headMatch = /<head>([\s\S]*?)<\/head>/i.exec(html);
    expect(headMatch).not.toBeNull();
    const head = headMatch![1]!;

    const linkMatch =
      /<link\s+[^>]*rel=["']icon["'][^>]*type=["']image\/svg\+xml["'][^>]*href="(data:image\/svg\+xml,[^"]+)"[^>]*\/?>/i.exec(
        head,
      );
    expect(linkMatch).not.toBeNull();

    const rawDataUri = linkMatch![1]!;
    // '#' inside inline SVG data URI must be percent-encoded (%23), never raw '#'
    expect(rawDataUri).not.toContain('#');
    const decodedSvg = decodeURIComponent(rawDataUri.slice('data:image/svg+xml,'.length));

    expect(decodedSvg).toContain('<svg');
    expect(decodedSvg).toContain('</svg>');
    expect(decodedSvg).toContain('viewBox=');
    // Uses Nightcodex inkDeep (#0E1422) and amberPrimary (#E2A44F) with diamond lantern polygon
    expect(decodedSvg.toUpperCase()).toContain('#0E1422');
    expect(decodedSvg.toUpperCase()).toContain('#E2A44F');
    expect(decodedSvg).toContain('<polygon');
    // Strictly zero pure white / pure black or forbidden terms
    expect(decodedSvg.toUpperCase()).not.toContain('#FFFFFF');
    expect(decodedSvg.toUpperCase()).not.toContain('#000000');
    expect(findForbiddenTerm(html)).toBeNull();
  });
});
