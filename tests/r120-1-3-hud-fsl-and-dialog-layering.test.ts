import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasHigherVisibleDialog, isVisibleConnectedEditable } from '../src/ui/dialogLayering';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

interface ListenerEntry {
  readonly type: string;
  readonly listener: (ev: unknown) => void;
  readonly capture: boolean;
}

interface ComputedStyleRecord {
  readonly target: unknown;
  readonly afterDomWrite: boolean;
  readonly writeCountAtRead: number;
}

class FakeClassList {
  private readonly tokens = new Set<string>();
  private readonly onWrite?: () => void;

  constructor(onWrite?: () => void) {
    this.onWrite = onWrite;
  }

  public add(...items: string[]): void {
    for (const item of items) {
      const trimmed = item.trim();
      if (trimmed.length > 0 && !this.tokens.has(trimmed)) {
        this.tokens.add(trimmed);
        this.onWrite?.();
      }
    }
  }

  public remove(...items: string[]): void {
    for (const item of items) {
      const trimmed = item.trim();
      if (this.tokens.delete(trimmed)) {
        this.onWrite?.();
      }
    }
  }

  public toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.tokens.has(token)) {
        this.tokens.delete(token);
        this.onWrite?.();
        return false;
      }
      this.tokens.add(token);
      this.onWrite?.();
      return true;
    }
    if (force) {
      if (!this.tokens.has(token)) {
        this.tokens.add(token);
        this.onWrite?.();
      }
      return true;
    }
    if (this.tokens.delete(token)) {
      this.onWrite?.();
    }
    return false;
  }

  public contains(token: string): boolean {
    return this.tokens.has(token);
  }

  public setFromString(raw: string): void {
    const next = new Set<string>();
    for (const part of raw.split(/\s+/)) {
      if (part.length > 0) {
        next.add(part);
      }
    }
    this.tokens.clear();
    for (const token of next) {
      this.tokens.add(token);
    }
    this.onWrite?.();
  }

  public toString(): string {
    return [...this.tokens].join(' ');
  }
}

class FakeElement {
  public readonly nodeType = 1;
  public readonly tagName: string;
  public readonly classList: FakeClassList;
  public readonly style: Record<string, string>;
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public parentNode: FakeElement | null = null;
  public isConnected = true;
  public isContentEditable = false;
  public disabled = false;
  public type = '';
  public min = '';
  public max = '';
  public step = '';
  public value = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public scrollLeft = 0;
  public scrollTop = 0;
  public simulatedComputedDisplay = 'block';
  public simulatedComputedVisibility = 'visible';

  private _hidden = false;
  private _textContent = '';
  private _title = '';
  private readonly onWrite?: () => void;
  private readonly onFocus?: (el: FakeElement) => void;
  private readonly onBlur?: (el: FakeElement) => void;

  constructor(
    tag: string,
    hooks?: {
      readonly onWrite?: () => void;
      readonly onFocus?: (el: FakeElement) => void;
      readonly onBlur?: (el: FakeElement) => void;
    },
  ) {
    this.tagName = tag.toUpperCase();
    this.onWrite = hooks?.onWrite;
    this.onFocus = hooks?.onFocus;
    this.onBlur = hooks?.onBlur;
    this.classList = new FakeClassList(this.onWrite);
    const backingStyle: Record<string, string> = {};
    const recordWrite = this.onWrite;
    this.style = new Proxy(backingStyle, {
      set(target, prop, value) {
        if (typeof prop === 'string') {
          target[prop] = String(value);
          recordWrite?.();
        }
        return true;
      },
    });
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this._hidden = Boolean(val);
    this.onWrite?.();
  }

  public get textContent(): string {
    return this._textContent;
  }

  public set textContent(val: string) {
    this._textContent = String(val);
    this.onWrite?.();
  }

  public get title(): string {
    return this._title;
  }

  public set title(val: string) {
    this._title = String(val);
    this.onWrite?.();
  }

  public get className(): string {
    return this.classList.toString();
  }

  public set className(val: string) {
    this.classList.setFromString(val);
  }

  public get clientWidth(): number {
    return 320;
  }

  public get scrollWidth(): number {
    return 320;
  }

  public getBoundingClientRect(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return { left: 20, top: 20, right: 180, bottom: 80, width: 160, height: 60 };
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'hidden') {
      this._hidden = true;
    }
    this.onWrite?.();
  }

  public getAttribute(name: string): string | null {
    if (name === 'hidden' && this._hidden && !this.attributes.has('hidden')) {
      return '';
    }
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === 'hidden') {
      this._hidden = false;
    }
    this.onWrite?.();
  }

  public appendChild(child: FakeElement): FakeElement {
    child.parentNode = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    this.onWrite?.();
    return child;
  }

  public remove(): void {
    if (!this.parentNode) {
      this.isConnected = false;
      return;
    }
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) {
      this.parentNode.children.splice(idx, 1);
    }
    this.parentNode = null;
    this.isConnected = false;
    this.onWrite?.();
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public contains(other: unknown): boolean {
    let cur: unknown = other;
    let hops = 0;
    while (cur !== null && cur !== undefined && typeof cur === 'object' && hops < 64) {
      if (cur === this) {
        return true;
      }
      const node = cur as { readonly parentNode?: unknown; readonly parentElement?: unknown };
      cur = node.parentElement ?? node.parentNode ?? null;
      hops += 1;
    }
    return false;
  }

  public matches(selector: string): boolean {
    const parts = selector
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    for (const sel of parts) {
      if (sel === '[hidden]' && (this._hidden || this.attributes.has('hidden'))) {
        return true;
      }
      if (sel === '[role="dialog"]' && this.attributes.get('role') === 'dialog') {
        return true;
      }
      if (sel.startsWith('[contenteditable=')) {
        const expected = sel.slice('[contenteditable='.length, -1).replace(/^"|"$/g, '');
        const actual = this.attributes.get('contenteditable');
        if (actual !== undefined && actual.trim().toLowerCase() === expected.toLowerCase()) {
          return true;
        }
      }
      if (sel.startsWith('.') && this.classList.contains(sel.slice(1))) {
        return true;
      }
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (child.matches(selector)) {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  public focus(): void {
    this.onFocus?.(this);
  }

  public blur(): void {
    this.onBlur?.(this);
  }

  public addEventListener(
    type: string,
    listener: (ev: unknown) => void,
    options?: boolean | { readonly capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    this.listeners.push({ type, listener, capture });
  }

  public removeEventListener(
    type: string,
    listener: (ev: unknown) => void,
    options?: boolean | { readonly capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const idx = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public dispatch(type: string, ev: Record<string, unknown> = {}): { defaultPrevented: boolean } {
    let defaultPrevented = false;
    const eventObj = {
      type,
      target: this,
      currentTarget: this,
      ...ev,
      get defaultPrevented(): boolean {
        return defaultPrevented;
      },
      preventDefault(): void {
        defaultPrevented = true;
      },
      stopPropagation(): void {},
      stopImmediatePropagation(): void {},
    };
    for (const entry of [...this.listeners]) {
      if (entry.type === type) {
        entry.listener(eventObj);
      }
    }
    return { defaultPrevented };
  }

  public getContext(): Record<string, unknown> {
    return {
      save() {},
      restore() {},
      scale() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      fill() {},
      stroke() {},
      clip() {},
      translate() {},
      rotate() {},
      setTransform() {},
      setLineDash() {},
      drawImage() {},
      fillText() {},
      strokeText() {},
      measureText: () => ({ width: 8 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    };
  }

  public findByClass(token: string): FakeElement | null {
    if (this.classList.contains(token)) {
      return this;
    }
    for (const child of this.children) {
      const found = child.findByClass(token);
      if (found !== null) {
        return found;
      }
    }
    return null;
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (predicate(this)) {
      out.push(this);
    }
    for (const child of this.children) {
      out.push(...child.findAll(predicate));
    }
    return out;
  }
}

const GLOBAL_KEYS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

interface FakeDomEnv {
  readonly host: FakeElement;
  readonly docBody: FakeElement;
  readonly computedStyleLog: ComputedStyleRecord[];
  readonly docState: { activeElement: unknown };
  getWriteCount(): number;
  resetTracking(): void;
  createElement(tag: string): FakeElement;
  dispatchWindowKeyDown(init: {
    readonly key: string;
    readonly code?: string;
    readonly target?: unknown;
  }): { defaultPrevented: boolean };
  restore(): void;
}

let activeEnv: FakeDomEnv | null = null;

function installFakeDom(): FakeDomEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  let writeCount = 0;
  const computedStyleLog: ComputedStyleRecord[] = [];
  const docState: { activeElement: unknown } = { activeElement: null };
  const windowListeners: ListenerEntry[] = [];
  const docListeners: ListenerEntry[] = [];

  const hooks = {
    onWrite: () => {
      writeCount += 1;
    },
    onFocus: (el: FakeElement) => {
      docState.activeElement = el;
    },
    onBlur: (el: FakeElement) => {
      if (docState.activeElement === el) {
        docState.activeElement = null;
      }
    },
  };

  const docBody = new FakeElement('body', hooks);
  const host = new FakeElement('div', hooks);
  docBody.appendChild(host);

  const fakeDocument = {
    body: docBody,
    get activeElement(): unknown {
      return docState.activeElement;
    },
    createElement(tag: string): FakeElement {
      return new FakeElement(tag, hooks);
    },
    querySelectorAll(selector: string): FakeElement[] {
      return docBody.querySelectorAll(selector);
    },
    addEventListener(
      type: string,
      listener: (ev: unknown) => void,
      options?: boolean | { readonly capture?: boolean },
    ): void {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      docListeners.push({ type, listener, capture });
    },
    removeEventListener(
      type: string,
      listener: (ev: unknown) => void,
      options?: boolean | { readonly capture?: boolean },
    ): void {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const idx = docListeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
      );
      if (idx >= 0) {
        docListeners.splice(idx, 1);
      }
    },
  };

  let nextRafId = 1;
  const fakeWindow = {
    document: fakeDocument,
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: () => nextRafId++,
    cancelAnimationFrame: () => {},
    getComputedStyle(target: unknown): CSSStyleDeclaration {
      computedStyleLog.push({
        target,
        afterDomWrite: writeCount > 0,
        writeCountAtRead: writeCount,
      });
      const fakeEl = target as FakeElement | null | undefined;
      return {
        display: fakeEl?.simulatedComputedDisplay ?? 'block',
        visibility: fakeEl?.simulatedComputedVisibility ?? 'visible',
      } as unknown as CSSStyleDeclaration;
    },
    addEventListener(
      type: string,
      listener: (ev: unknown) => void,
      options?: boolean | { readonly capture?: boolean },
    ): void {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      windowListeners.push({ type, listener, capture });
    },
    removeEventListener(
      type: string,
      listener: (ev: unknown) => void,
      options?: boolean | { readonly capture?: boolean },
    ): void {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const idx = windowListeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    writable: true,
    value: fakeWindow,
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: fakeDocument,
  });
  Object.defineProperty(globalThis, 'Node', {
    configurable: true,
    writable: true,
    value: FakeElement,
  });
  Object.defineProperty(globalThis, 'Element', {
    configurable: true,
    writable: true,
    value: FakeElement,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    configurable: true,
    writable: true,
    value: FakeElement,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    configurable: true,
    writable: true,
    value: FakeElement,
  });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', {
    configurable: true,
    writable: true,
    value: FakeElement,
  });

  const env: FakeDomEnv = {
    host,
    docBody,
    computedStyleLog,
    docState,
    getWriteCount: () => writeCount,
    resetTracking: () => {
      writeCount = 0;
      computedStyleLog.length = 0;
    },
    createElement: (tag: string) => new FakeElement(tag, hooks),
    dispatchWindowKeyDown(init) {
      let defaultPrevented = false;
      const ev = {
        type: 'keydown',
        key: init.key,
        code: init.code ?? init.key,
        target: init.target ?? docBody,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        repeat: false,
        isComposing: false,
        get defaultPrevented(): boolean {
          return defaultPrevented;
        },
        preventDefault(): void {
          defaultPrevented = true;
        },
        stopPropagation(): void {},
        stopImmediatePropagation(): void {},
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(ev);
        }
      }
      return { defaultPrevented };
    },
    restore() {
      for (const key of GLOBAL_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };

  activeEnv = env;
  return env;
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

describe('[R120-1][P1 · Cat 2 Write→Read FSL] HUD update() pure-read dialog pre-measure & 2-pass isDialogElementHidden', () => {
  it('pre-reads hasOtherVisibleDialog() ONCE in Phase 1 before DOM writes when mixerOpen & pinnedPartySlot are active (0 post-write getComputedStyle)', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onToggleMute: vi.fn(),
      onUiSound: vi.fn(),
    });

    try {
      const baseSnap = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(baseSnap, { isPreview: false });

      const mixerToggleBtn = env.host.findByClass('nc-audio-mixer-toggle')!;
      const mixerPopover = env.host.findByClass('nc-audio-mixer-popover')!;
      const partyStrip = env.host.findByClass('nc-party-strip')!;
      const partyAffixPopover = env.host.findByClass('nc-party-affix-popover')!;
      const partySlotBtn = partyStrip.findAll((el) => el.classList.contains('nc-party-slot'))[0]!;
      expect(mixerToggleBtn).toBeDefined();
      expect(partySlotBtn).toBeDefined();

      // Mount a sibling wrapper with a CSS-class-hidden dialog (no [hidden] attr, no inline style)
      // so isDialogElementHidden must reach Pass 2 (getComputedStyle) to verify it is hidden.
      const cssWrapper = env.createElement('div');
      const cssClosedDialog = env.createElement('div');
      cssClosedDialog.setAttribute('role', 'dialog');
      cssClosedDialog.simulatedComputedDisplay = 'none';
      cssWrapper.appendChild(cssClosedDialog);
      env.host.appendChild(cssWrapper);

      // Phase A: mixerOpen active (R29-1 enforces mutual exclusion with pinnedPartySlot) ->
      // Phase-1 pure-read pre-measure with 0 post-write getComputedStyle calls
      mixerToggleBtn.dispatch('click');
      expect(mixerPopover.hidden).toBe(false);

      env.resetTracking();
      hud.update(
        {
          ...baseSnap,
          dungeon: { ...baseSnap.dungeon, turn: baseSnap.dungeon.turn + 1 },
        },
        { isPreview: false },
      );

      expect(env.getWriteCount(), 'mixerOpen update must actually exercise HUD DOM writes').toBeGreaterThan(0);
      expect(
        env.computedStyleLog.filter((rec) => rec.afterDomWrite).length,
        'hud.update() (mixerOpen) must NOT call window.getComputedStyle after DOM writes (Write→Read FSL)',
      ).toBe(0);
      expect(
        env.computedStyleLog.filter((rec) => rec.target === cssClosedDialog).length,
        'hasOtherVisibleDialog() must be cached once in Phase 1 for mixerOpen',
      ).toBe(1);
      expect(mixerPopover.hidden).toBe(false);

      // Making sibling dialog visible closes mixerPopover with 0 post-write getComputedStyle calls
      cssClosedDialog.simulatedComputedDisplay = 'flex';
      env.resetTracking();
      hud.update(
        {
          ...baseSnap,
          dungeon: { ...baseSnap.dungeon, turn: baseSnap.dungeon.turn + 2 },
        },
        { isPreview: false },
      );
      expect(env.getWriteCount()).toBeGreaterThan(0);
      expect(
        env.computedStyleLog.filter((rec) => rec.afterDomWrite).length,
        'mixerOpen teardown update() with visible sibling dialog must perform 0 post-write getComputedStyle calls',
      ).toBe(0);
      expect(mixerPopover.hidden).toBe(true);

      // Phase B: pinnedPartySlot active (after mixer closed & sibling dialog hidden again) ->
      // Phase-1 pure-read pre-measure with 0 post-write getComputedStyle calls
      cssClosedDialog.simulatedComputedDisplay = 'none';
      partyStrip.dispatch('contextmenu', { target: partySlotBtn });
      expect(partyAffixPopover.hidden).toBe(false);

      env.resetTracking();
      hud.update(
        {
          ...baseSnap,
          dungeon: { ...baseSnap.dungeon, turn: baseSnap.dungeon.turn + 3 },
        },
        { isPreview: false },
      );
      expect(env.getWriteCount(), 'pinnedPartySlot update must actually exercise HUD DOM writes').toBeGreaterThan(0);
      expect(
        env.computedStyleLog.filter((rec) => rec.afterDomWrite).length,
        'hud.update() (pinnedPartySlot) must NOT call window.getComputedStyle after DOM writes (Write→Read FSL)',
      ).toBe(0);
      expect(
        env.computedStyleLog.filter((rec) => rec.target === cssClosedDialog).length,
        'hasOtherVisibleDialog() must be cached once in Phase 1 for pinnedPartySlot',
      ).toBe(1);
      expect(partyAffixPopover.hidden).toBe(false);

      // Making sibling dialog visible closes pinnedPartySlot with 0 post-write getComputedStyle calls
      cssClosedDialog.simulatedComputedDisplay = 'flex';
      env.resetTracking();
      hud.update(
        {
          ...baseSnap,
          dungeon: { ...baseSnap.dungeon, turn: baseSnap.dungeon.turn + 4 },
        },
        { isPreview: false },
      );
      expect(env.getWriteCount()).toBeGreaterThan(0);
      expect(
        env.computedStyleLog.filter((rec) => rec.afterDomWrite).length,
        'pinnedPartySlot teardown update() with visible sibling dialog must perform 0 post-write getComputedStyle calls',
      ).toBe(0);
      expect(partyAffixPopover.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('pre-reads hasOtherVisibleDialog() in Phase 1 with 0 post-write getComputedStyle when partyAffixHoverCloseTimer is active', () => {
    vi.useFakeTimers();
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUiSound: vi.fn(),
    });

    try {
      const baseSnap = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(baseSnap, { isPreview: false });

      const partyStrip = env.host.findByClass('nc-party-strip')!;
      const partyAffixPopover = env.host.findByClass('nc-party-affix-popover')!;
      const partySlotBtn = partyStrip.findAll((el) => el.classList.contains('nc-party-slot'))[0]!;

      // Hover slot, then mouseout to stage canvas -> starts partyAffixHoverCloseTimer
      const stageCanvas = env.createElement('canvas');
      partyStrip.dispatch('mouseover', { target: partySlotBtn });
      expect(partyAffixPopover.hidden).toBe(false);
      partyStrip.dispatch('mouseout', { target: partySlotBtn, relatedTarget: stageCanvas });
      expect(partyAffixPopover.hidden).toBe(false);

      const visibleDialog = env.createElement('div');
      visibleDialog.setAttribute('role', 'dialog');
      visibleDialog.simulatedComputedDisplay = 'flex';
      env.host.appendChild(visibleDialog);

      env.resetTracking();
      const nextSnap: UiViewModel = {
        ...baseSnap,
        dungeon: { ...baseSnap.dungeon, turn: baseSnap.dungeon.turn + 1 },
      };
      hud.update(nextSnap, { isPreview: false });

      expect(env.getWriteCount()).toBeGreaterThan(0);
      expect(env.computedStyleLog.filter((rec) => rec.afterDomWrite).length).toBe(0);
      expect(partyAffixPopover.hidden).toBe(true);
    } finally {
      hud.destroy();
      vi.useRealTimers();
    }
  });

  it('2-pass isDialogElementHidden / isExternalDialogHidden calls window.getComputedStyle ZERO times for [hidden]-ancestor, inline-hidden, or disconnected dialogs', () => {
    const env = installFakeDom();

    // 1. External activeElement inside <div hidden><div role="dialog"><button/></div></div>
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUiSound: vi.fn(),
    });
    try {
      const baseSnap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(baseSnap, { isPreview: false });

      const mixerToggleBtn = env.host.findByClass('nc-audio-mixer-toggle')!;
      const mixerPopover = env.host.findByClass('nc-audio-mixer-popover')!;
      mixerToggleBtn.dispatch('click');
      expect(mixerPopover.hidden).toBe(false);

      const hiddenBackdrop = env.createElement('div');
      hiddenBackdrop.hidden = true;
      const innerDialog = env.createElement('div');
      innerDialog.setAttribute('role', 'dialog');
      const innerBtn = env.createElement('button');
      innerDialog.appendChild(innerBtn);
      hiddenBackdrop.appendChild(innerDialog);
      env.docBody.appendChild(hiddenBackdrop);

      // Focus button inside external [hidden]-ancestor dialog -> hits isExternalDialogHidden -> isDialogElementHidden
      env.docState.activeElement = innerBtn;
      env.resetTracking();
      hud.update(
        { ...baseSnap, dungeon: { ...baseSnap.dungeon, turn: baseSnap.dungeon.turn + 1 } },
        { isPreview: false },
      );
      expect(
        env.computedStyleLog.length,
        'external dialog inside [hidden] ancestor must short-circuit in Pass 1 with 0 getComputedStyle calls',
      ).toBe(0);
      expect(mixerPopover.hidden).toBe(false);

      // External ancestor with inline style.display = 'none' (without [hidden]) -> also 0 getComputedStyle
      hiddenBackdrop.hidden = false;
      hiddenBackdrop.style.display = 'none';
      env.resetTracking();
      hud.update(
        { ...baseSnap, dungeon: { ...baseSnap.dungeon, turn: baseSnap.dungeon.turn + 2 } },
        { isPreview: false },
      );
      expect(
        env.computedStyleLog.length,
        'external dialog inside inline display:none ancestor must short-circuit in Pass 1 with 0 getComputedStyle calls',
      ).toBe(0);
      expect(mixerPopover.hidden).toBe(false);

      // External dialog with disconnected isConnected = false -> also 0 getComputedStyle
      hiddenBackdrop.style.display = '';
      innerDialog.isConnected = false;
      env.resetTracking();
      hud.update(
        { ...baseSnap, dungeon: { ...baseSnap.dungeon, turn: baseSnap.dungeon.turn + 3 } },
        { isPreview: false },
      );
      expect(
        env.computedStyleLog.length,
        'disconnected dialog must short-circuit in Pass 1 with 0 getComputedStyle calls',
      ).toBe(0);
      expect(mixerPopover.hidden).toBe(false);

      hiddenBackdrop.remove();
    } finally {
      hud.destroy();
    }

    // 2. querySelectorAll fallback container returning a dialog inside a [hidden] ancestor -> 0 getComputedStyle
    const innerHost = env.createElement('div');
    const hiddenAncestor = env.createElement('div');
    hiddenAncestor.hidden = true;
    const qsaDialog = env.createElement('div');
    qsaDialog.setAttribute('role', 'dialog');
    hiddenAncestor.appendChild(qsaDialog);
    env.docBody.appendChild(hiddenAncestor);

    const fallbackContainer = {
      appendChild: (node: FakeElement) => innerHost.appendChild(node),
      querySelectorAll: (sel: string) =>
        sel === '[role="dialog"]' ? [...innerHost.querySelectorAll(sel), qsaDialog] : [],
    };
    const hudQsa = mountHud(fallbackContainer as unknown as HTMLElement, {
      onUiSound: vi.fn(),
    });
    try {
      const baseSnap = createPreviewViewModelSource('dungeon').getSnapshot();
      hudQsa.update(baseSnap, { isPreview: false });
      const mixerToggleBtn = innerHost.findByClass('nc-audio-mixer-toggle')!;
      const mixerPopover = innerHost.findByClass('nc-audio-mixer-popover')!;
      mixerToggleBtn.dispatch('click');
      expect(mixerPopover.hidden).toBe(false);

      env.docState.activeElement = null;
      env.resetTracking();
      hudQsa.update(
        { ...baseSnap, dungeon: { ...baseSnap.dungeon, turn: baseSnap.dungeon.turn + 1 } },
        { isPreview: false },
      );
      expect(
        env.computedStyleLog.length,
        'querySelectorAll fallback dialog under [hidden] ancestor must short-circuit in Pass 1 with 0 getComputedStyle calls',
      ).toBe(0);
      expect(mixerPopover.hidden).toBe(false);
    } finally {
      hudQsa.destroy();
      hiddenAncestor.remove();
    }
  });
});

describe('[R120-3][P1 · Cat 4 Host-Stub Crashes & Text-Node Shortcut Deadlock] dialogLayering.ts + hud.ts', () => {
  it('dialogLayering.isVisibleConnectedEditable resolves Text nodes, rejects hidden/disconnected/contenteditable=false islands, and resists hostile stubs', () => {
    const env = installFakeDom();

    // 1. Text node inside <div hidden><div contenteditable="true">TEXT</div></div> (both with & without isContentEditable on Text)
    const hiddenOuter = env.createElement('div');
    hiddenOuter.hidden = true;
    const innerCe = env.createElement('div');
    innerCe.setAttribute('contenteditable', 'true');
    innerCe.isContentEditable = true;
    hiddenOuter.appendChild(innerCe);
    env.host.appendChild(hiddenOuter);

    const textInHiddenOuterPlain = {
      nodeType: 3,
      isConnected: true,
      parentElement: innerCe,
      parentNode: innerCe,
    };
    const textInHiddenOuterFlagged = {
      nodeType: 3,
      isConnected: true,
      isContentEditable: true,
      parentElement: innerCe,
      parentNode: innerCe,
    };
    const duckTypedTextStubInHidden = {
      isContentEditable: true,
      parentElement: innerCe,
    };

    expect(
      isVisibleConnectedEditable(textInHiddenOuterPlain),
      'Text node inside <div hidden><div contenteditable="true"> must return false',
    ).toBe(false);
    expect(
      isVisibleConnectedEditable(textInHiddenOuterFlagged),
      'Text node with isContentEditable:true inside <div hidden><div contenteditable="true"> must return false',
    ).toBe(false);
    expect(
      isVisibleConnectedEditable(duckTypedTextStubInHidden),
      'Duck-typed Text stub missing nodeType/tagName/closest inside hidden ancestor must return false',
    ).toBe(false);

    // 2. Text node inside <div contenteditable="true" hidden>TEXT</div>
    const selfHiddenCe = env.createElement('div');
    selfHiddenCe.hidden = true;
    selfHiddenCe.setAttribute('contenteditable', 'true');
    selfHiddenCe.isContentEditable = true;
    env.host.appendChild(selfHiddenCe);

    const textInSelfHiddenCe = {
      nodeType: 3,
      isConnected: true,
      isContentEditable: true,
      parentElement: selfHiddenCe,
      parentNode: selfHiddenCe,
    };
    expect(
      isVisibleConnectedEditable(textInSelfHiddenCe),
      'Text node inside self-hidden [contenteditable] must return false',
    ).toBe(false);

    // 3. Text node inside VISIBLE connected <div contenteditable="true">TEXT</div> -> true
    const visibleCe = env.createElement('div');
    visibleCe.setAttribute('contenteditable', 'true');
    visibleCe.isContentEditable = true;
    env.host.appendChild(visibleCe);

    const textInVisibleCe = {
      nodeType: 3,
      isConnected: true,
      parentElement: visibleCe,
      parentNode: visibleCe,
    };
    expect(
      isVisibleConnectedEditable(textInVisibleCe),
      'Connected Text node inside visible [contenteditable] must return true',
    ).toBe(true);

    // 4. Nested contenteditable="false" island inside visible contenteditable="true" -> false
    const nonEditableIsland = env.createElement('span');
    nonEditableIsland.setAttribute('contenteditable', 'false');
    nonEditableIsland.isContentEditable = false;
    visibleCe.appendChild(nonEditableIsland);

    const textInNonEditableIsland = {
      nodeType: 3,
      isConnected: true,
      parentElement: nonEditableIsland,
      parentNode: nonEditableIsland,
    };
    expect(
      isVisibleConnectedEditable(nonEditableIsland),
      'Element inside contenteditable="false" island must return false',
    ).toBe(false);
    expect(
      isVisibleConnectedEditable(textInNonEditableIsland),
      'Text node inside contenteditable="false" island must return false',
    ).toBe(false);

    // 5. Detached Text node inside connected visible contenteditable -> false
    const detachedTextInVisibleCe = {
      nodeType: 3,
      isConnected: false,
      isContentEditable: true,
      parentElement: visibleCe,
      parentNode: visibleCe,
    };
    expect(isVisibleConnectedEditable(detachedTextInVisibleCe)).toBe(false);

    // 6. Hostile throwing getters and cyclic parentElement never throw
    const hostileCyclicA: Record<string, unknown> = {
      nodeType: 3,
      get isConnected(): never {
        throw new Error('isConnected boom');
      },
      get hidden(): never {
        throw new Error('hidden boom');
      },
      get closest(): never {
        throw new Error('closest boom');
      },
      get isContentEditable(): never {
        throw new Error('isContentEditable boom');
      },
    };
    const hostileCyclicB: Record<string, unknown> = {
      nodeType: 3,
      parentElement: hostileCyclicA,
    };
    hostileCyclicA.parentElement = hostileCyclicB;
    expect(() => isVisibleConnectedEditable(hostileCyclicA)).not.toThrow();
    expect(isVisibleConnectedEditable(hostileCyclicA)).toBe(false);

    // 7. Page Visibility API `document.hidden === true` on ancestor document must NOT break visible editable check
    const docWithHidden = { nodeType: 9, hidden: true };
    const htmlStub = env.createElement('html');
    const bodyStub = env.createElement('body');
    const inputInBgTab = env.createElement('input');
    bodyStub.appendChild(inputInBgTab);
    htmlStub.appendChild(bodyStub);
    (htmlStub as unknown as { parentNode: unknown }).parentNode = docWithHidden;
    expect(
      isVisibleConnectedEditable(inputInBgTab),
      'Document.hidden (Page Visibility API) must NOT falsely hide a visible <input>',
    ).toBe(true);
  });

  it('dialogLayering.hasHigherVisibleDialog survives null container/selfDialog and hostile throwing DOM stubs without crashing', () => {
    const env = installFakeDom();

    const selfDlg = env.createElement('div');
    selfDlg.setAttribute('role', 'dialog');
    env.host.appendChild(selfDlg);

    // 1. container === null / undefined must NOT throw and MUST fall back to document check
    expect(() =>
      hasHigherVisibleDialog(
        selfDlg as unknown as HTMLElement,
        null as unknown as ParentNode,
      ),
    ).not.toThrow();
    expect(
      hasHigherVisibleDialog(selfDlg as unknown as HTMLElement, null as unknown as ParentNode),
    ).toBe(false);

    const higherDocDlg = env.createElement('div');
    higherDocDlg.setAttribute('role', 'dialog');
    env.docBody.appendChild(higherDocDlg);
    expect(
      hasHigherVisibleDialog(selfDlg as unknown as HTMLElement, null as unknown as ParentNode),
      'container===null must still detect a higher visible dialog via document fallback',
    ).toBe(true);
    higherDocDlg.remove();

    // 2. selfDialog === null / undefined must NOT throw
    expect(() =>
      hasHigherVisibleDialog(
        null as unknown as HTMLElement,
        env.host as unknown as ParentNode,
      ),
    ).not.toThrow();
    expect(
      hasHigherVisibleDialog(null as unknown as HTMLElement, env.host as unknown as ParentNode),
    ).toBe(false);

    // 3. Hostile container.querySelectorAll throwing -> must NOT crash
    const throwingQsaContainer = {
      querySelectorAll(): never {
        throw new Error('querySelectorAll boom');
      },
    };
    expect(() =>
      hasHigherVisibleDialog(
        selfDlg as unknown as HTMLElement,
        throwingQsaContainer as unknown as ParentNode,
      ),
    ).not.toThrow();

    // 4. Hostile dialog with throwing isConnected / hidden / closest -> must NOT crash
    const hostileDlg = env.createElement('div');
    hostileDlg.setAttribute('role', 'dialog');
    env.host.appendChild(hostileDlg);
    Object.defineProperty(hostileDlg, 'isConnected', {
      configurable: true,
      get(): never {
        throw new Error('isConnected boom');
      },
    });
    Object.defineProperty(hostileDlg, 'hidden', {
      configurable: true,
      get(): never {
        throw new Error('hidden boom');
      },
    });
    Object.defineProperty(hostileDlg, 'closest', {
      configurable: true,
      value(): never {
        throw new Error('closest boom');
      },
    });
    expect(() =>
      hasHigherVisibleDialog(selfDlg as unknown as HTMLElement, env.host as unknown as ParentNode),
    ).not.toThrow();
    env.host.children.pop();
    hostileDlg.parentNode = null;

    // 5. Throwing document.activeElement getter -> must NOT crash
    const origDoc = globalThis.document;
    try {
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: {
          querySelectorAll: () => [],
          get activeElement(): never {
            throw new Error('activeElement boom');
          },
        },
      });
      expect(() =>
        hasHigherVisibleDialog(selfDlg as unknown as HTMLElement, env.host as unknown as ParentNode),
      ).not.toThrow();
    } finally {
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: origDoc,
      });
    }

    // 6. Throwing active.closest() -> must NOT crash
    env.docState.activeElement = {
      closest(): never {
        throw new Error('active.closest boom');
      },
    };
    expect(() =>
      hasHigherVisibleDialog(selfDlg as unknown as HTMLElement, env.host as unknown as ParentNode),
    ).not.toThrow();

    // 7. Throwing selfDialog.compareDocumentPosition() -> must NOT crash and must fall back to DOM order
    const earlierDlg = env.createElement('div');
    earlierDlg.setAttribute('role', 'dialog');
    const earlierBtn = env.createElement('button');
    earlierDlg.appendChild(earlierBtn);
    // Insert earlierDlg BEFORE selfDlg
    env.host.children.unshift(earlierDlg);
    earlierDlg.parentNode = env.host;
    env.docState.activeElement = earlierBtn;

    (selfDlg as unknown as { compareDocumentPosition?: () => number }).compareDocumentPosition =
      () => {
        throw new Error('compareDocumentPosition boom');
      };
    expect(() =>
      hasHigherVisibleDialog(selfDlg as unknown as HTMLElement, env.host as unknown as ParentNode),
    ).not.toThrow();
    expect(
      hasHigherVisibleDialog(selfDlg as unknown as HTMLElement, env.host as unknown as ParentNode),
      'throwing compareDocumentPosition must fall back to isOtherDialogStrictlyAfterSelf and return false for earlier dialog',
    ).toBe(false);
  });

  it('hud.ts ignores Text nodes inside hidden [contenteditable] and contenteditable="false" islands (zero Escape / M hotkey deadlock) while yielding to visible [contenteditable] Text nodes', () => {
    const env = installFakeDom();
    const onToggleMute = vi.fn();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onToggleMute,
      onUiSound: vi.fn(),
    });

    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(snap, { isPreview: false });

      const mixerToggleBtn = env.host.findByClass('nc-audio-mixer-toggle')!;
      const mixerPopover = env.host.findByClass('nc-audio-mixer-popover')!;

      const hiddenOuter = env.createElement('div');
      hiddenOuter.hidden = true;
      const innerCe = env.createElement('div');
      innerCe.setAttribute('contenteditable', 'true');
      innerCe.isContentEditable = true;
      hiddenOuter.appendChild(innerCe);
      env.docBody.appendChild(hiddenOuter);

      const selfHiddenCe = env.createElement('div');
      selfHiddenCe.hidden = true;
      selfHiddenCe.setAttribute('contenteditable', 'true');
      selfHiddenCe.isContentEditable = true;
      env.docBody.appendChild(selfHiddenCe);

      const visibleCe = env.createElement('div');
      visibleCe.setAttribute('contenteditable', 'true');
      visibleCe.isContentEditable = true;
      const nonEditableIsland = env.createElement('span');
      nonEditableIsland.setAttribute('contenteditable', 'false');
      nonEditableIsland.isContentEditable = false;
      visibleCe.appendChild(nonEditableIsland);
      env.docBody.appendChild(visibleCe);

      const nonBlockingTargets: readonly [string, unknown][] = [
        [
          'Text(isContentEditable:true) in hidden outer [contenteditable]',
          { nodeType: 3, isConnected: true, isContentEditable: true, parentElement: innerCe, parentNode: innerCe },
        ],
        [
          'Text(isContentEditable:true) in self-hidden [contenteditable]',
          { nodeType: 3, isConnected: true, isContentEditable: true, parentElement: selfHiddenCe, parentNode: selfHiddenCe },
        ],
        [
          'Duck-typed Text stub in hidden [contenteditable]',
          { isContentEditable: true, parentElement: innerCe },
        ],
        [
          'Text in nested contenteditable="false" island',
          { nodeType: 3, isConnected: true, isContentEditable: true, parentElement: nonEditableIsland, parentNode: nonEditableIsland },
        ],
      ];

      for (const [label, target] of nonBlockingTargets) {
        mixerToggleBtn.dispatch('click');
        expect(mixerPopover.hidden, `${label}: mixer should open`).toBe(false);
        env.docState.activeElement = target;

        onToggleMute.mockClear();
        const mRes = env.dispatchWindowKeyDown({ key: 'm', code: 'KeyM', target });
        expect(mRes.defaultPrevented, `${label}: M shortcut must NOT deadlock`).toBe(true);
        expect(onToggleMute, `${label}: onToggleMute must fire`).toHaveBeenCalledTimes(1);

        const escRes = env.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape', target });
        expect(escRes.defaultPrevented, `${label}: Escape must NOT deadlock`).toBe(true);
        expect(mixerPopover.hidden, `${label}: Escape must close mixer`).toBe(true);
      }

      // Contrast: connected Text node inside VISIBLE [contenteditable] MUST yield HUD hotkeys
      const visibleTextNode = {
        nodeType: 3,
        isConnected: true,
        parentElement: visibleCe,
        parentNode: visibleCe,
      };
      mixerToggleBtn.dispatch('click');
      expect(mixerPopover.hidden).toBe(false);
      env.docState.activeElement = visibleTextNode;
      onToggleMute.mockClear();
      const visibleEsc = env.dispatchWindowKeyDown({
        key: 'Escape',
        code: 'Escape',
        target: visibleTextNode,
      });
      expect(visibleEsc.defaultPrevented, 'visible [contenteditable] Text node must yield Escape').toBe(false);
      expect(mixerPopover.hidden, 'mixer must stay open when typing in visible [contenteditable]').toBe(false);

      hiddenOuter.remove();
      selfHiddenCe.remove();
      visibleCe.remove();
    } finally {
      hud.destroy();
    }
  });

  it('[RedTeam 641764a4 P2] treats minimal Element stubs carrying hidden or getAttribute (without tagName/closest/nodeType) as Elements in both dialogLayering and hud.ts', () => {
    const env = installFakeDom();
    const visibleParent = env.createElement('div');
    const visibleCe = env.createElement('div');
    visibleCe.setAttribute('contenteditable', 'true');
    visibleCe.isContentEditable = true;
    env.docBody.appendChild(visibleParent);
    env.docBody.appendChild(visibleCe);

    // 1. Minimal hidden editable Element stub (no tagName, no closest, no nodeType, has hidden: true + parentElement)
    const minimalSelfHiddenCe = {
      isContentEditable: true,
      hidden: true,
      parentElement: visibleParent,
    };
    expect(
      isVisibleConnectedEditable(minimalSelfHiddenCe),
      'dialogLayering: minimal stub with hidden:true must return false',
    ).toBe(false);

    // 2. Minimal hidden ancestor wrapper stub (no tagName, no closest, no nodeType, has hidden: true + parentElement)
    const minimalHiddenWrapper = {
      hidden: true,
      parentElement: visibleParent,
    };
    const innerCeUnderMinimalHidden = {
      tagName: 'DIV',
      isContentEditable: true,
      parentElement: minimalHiddenWrapper,
    };
    expect(
      isVisibleConnectedEditable(innerCeUnderMinimalHidden),
      'dialogLayering: minimal hidden ancestor wrapper must NOT terminate visibility walk early',
    ).toBe(false);

    // 3. Minimal contenteditable="false" island stub (no tagName, no closest, no nodeType, has getAttribute + parentElement)
    const minimalNonEditableIsland = {
      getAttribute: (k: string) => (k === 'contenteditable' ? 'false' : null),
      parentElement: visibleCe,
    };
    expect(
      isVisibleConnectedEditable(minimalNonEditableIsland),
      'dialogLayering: minimal contenteditable="false" island stub must return false',
    ).toBe(false);

    // 4. Verify all 3 stubs also do NOT deadlock HUD hotkeys in src/ui/hud.ts
    const onToggleMute = vi.fn();
    const hud = mountHud(env.host as unknown as HTMLElement, { onToggleMute, onUiSound: vi.fn() });
    try {
      hud.update(createPreviewViewModelSource('dungeon').getSnapshot(), { isPreview: false });
      const mixerToggleBtn = env.host.findByClass('nc-audio-mixer-toggle')!;
      const mixerPopover = env.host.findByClass('nc-audio-mixer-popover')!;

      for (const [label, target] of [
        ['minimalSelfHiddenCe', minimalSelfHiddenCe],
        ['innerCeUnderMinimalHidden', innerCeUnderMinimalHidden],
        ['minimalNonEditableIsland', minimalNonEditableIsland],
      ] as const) {
        mixerToggleBtn.dispatch('click');
        expect(mixerPopover.hidden, `${label}: mixer should open`).toBe(false);
        env.docState.activeElement = target;
        onToggleMute.mockClear();

        const mRes = env.dispatchWindowKeyDown({ key: 'm', code: 'KeyM', target });
        expect(mRes.defaultPrevented, `hud.ts ${label}: M must NOT deadlock`).toBe(true);
        expect(onToggleMute, `hud.ts ${label}: onToggleMute must fire`).toHaveBeenCalledTimes(1);

        const escRes = env.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape', target });
        expect(escRes.defaultPrevented, `hud.ts ${label}: Escape must NOT deadlock`).toBe(true);
        expect(mixerPopover.hidden, `hud.ts ${label}: Escape must close mixer`).toBe(true);
      }
    } finally {
      hud.destroy();
      visibleParent.remove();
      visibleCe.remove();
    }
  });
});
