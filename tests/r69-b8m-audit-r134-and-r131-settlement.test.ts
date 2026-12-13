import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountHud } from '../src/ui/hud';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { SettlementView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness (supports focus, keyboard, scroll, rAF, throwing stubs)
// =============================================================================

type ListenerFn = (event: unknown) => void;

class FakeClassList {
  private readonly set = new Set<string>();
  constructor(private readonly el: FakeEl) {}
  syncFrom(raw: string): void {
    this.set.clear();
    for (const tok of raw.split(/\s+/)) {
      if (tok.length > 0) this.set.add(tok);
    }
  }
  toString(): string {
    return Array.from(this.set).join(' ');
  }
  add(...tokens: string[]): void {
    for (const t of tokens) if (t.length > 0) this.set.add(t);
    this.el._rawClassName = this.toString();
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
    this.el._rawClassName = this.toString();
  }
  toggle(token: string, force?: boolean): boolean {
    const next = force === undefined ? !this.set.has(token) : Boolean(force);
    if (next) this.set.add(token);
    else this.set.delete(token);
    this.el._rawClassName = this.toString();
    return next;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class FakeEl {
  readonly tagName: string;
  id = '';
  type = '';
  disabled = false;
  hidden = false;
  tabIndex = -1;
  title = '';
  value = '';
  _rawClassName = '';
  readonly classList: FakeClassList;
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly children: FakeEl[] = [];
  parentElement: FakeEl | null = null;
  parentNode: FakeEl | null = null;
  ownerDocument: FakeDoc | null = null;
  private _text = '';
  private readonly listeners = new Map<string, ListenerFn[]>();

  // Layout / scroll instrumentation
  width = 0;
  height = 0;
  canvasDrawOps = 0;
  scrollHeightValue = 0;
  clientHeightValue = 0;
  scrollTopValue = 0;
  scrollHeightReads = 0;
  clientHeightReads = 0;
  scrollTopReads = 0;
  throwOnHiddenSet = false;

  constructor(tag: string, ownerDocument: FakeDoc | null = null) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.classList = new FakeClassList(this);
  }

  get className(): string {
    return this._rawClassName;
  }
  set className(v: string) {
    this._rawClassName = v;
    this.classList.syncFrom(v);
  }
  get scrollHeight(): number {
    this.scrollHeightReads += 1;
    return this.scrollHeightValue;
  }
  set scrollHeight(v: number) {
    this.scrollHeightValue = v;
  }
  get clientHeight(): number {
    this.clientHeightReads += 1;
    return this.clientHeightValue;
  }
  set clientHeight(v: number) {
    this.clientHeightValue = v;
  }
  get scrollTop(): number {
    this.scrollTopReads += 1;
    return this.scrollTopValue;
  }
  set scrollTop(v: number) {
    this.scrollTopValue = v;
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this._text = String(v ?? '');
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
  }
  get isConnected(): boolean {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (cur === this.ownerDocument?.body) return true;
      cur = cur.parentElement;
    }
    return false;
  }
  appendChild<T extends FakeEl>(child: T): T {
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child);
      if (idx >= 0) child.parentElement.children.splice(idx, 1);
    }
    child.parentElement = this;
    child.parentNode = this;
    child.ownerDocument = this.ownerDocument;
    this.children.push(child);
    return child;
  }
  removeChild<T extends FakeEl>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
      child.parentNode = null;
    }
    return child;
  }
  replaceChildren(...nodes: (FakeEl | string)[]): void {
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) {
      if (typeof n === 'string') {
        const span = new FakeEl('span', this.ownerDocument);
        span.textContent = n;
        this.appendChild(span);
      } else {
        this.appendChild(n);
      }
    }
  }
  remove(): void {
    this.parentElement?.removeChild(this);
  }
  setAttribute(k: string, v: string): void {
    if (k === 'hidden' && this.throwOnHiddenSet) throw new Error('hostile hidden');
    this.attrs.set(k, String(v));
    if (k === 'id') this.id = String(v);
    if (k === 'tabindex') this.tabIndex = Number(v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  contains(node: unknown): boolean {
    let cur = node as FakeEl | null;
    while (cur != null && typeof cur === 'object') {
      if (cur === this) return true;
      cur = cur.parentElement ?? null;
    }
    return false;
  }
  addEventListener(type: string, fn: ListenerFn): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: ListenerFn): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev: {
    type: string;
    target?: unknown;
    relatedTarget?: unknown;
    key?: string;
    code?: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    defaultPrevented?: boolean;
    preventDefault?: () => void;
    stopPropagation?: () => void;
  }): { defaultPrevented: boolean } {
    const event = {
      defaultPrevented: false,
      target: ev.target ?? this,
      ...ev,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        /* noop */
      },
    };
    let cur: FakeEl | null = this;
    while (cur !== null) {
      const fns = cur.listeners.get(ev.type);
      if (fns) {
        for (const fn of [...fns]) fn(event);
      }
      if (ev.type === 'scroll') break;
      cur = cur.parentElement;
    }
    return event;
  }
  focus(): void {
    if (this.ownerDocument) {
      const prev = this.ownerDocument.activeElement;
      this.ownerDocument.activeElement = this;
      if (prev && prev !== this) {
        prev.dispatchEvent({ type: 'focusout', target: prev, relatedTarget: this });
      }
      this.dispatchEvent({ type: 'focusin', target: this, relatedTarget: prev });
    }
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
      this.dispatchEvent({ type: 'focusout', target: this, relatedTarget: null });
    }
  }
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 0, top: 0, right: 320, bottom: 200, width: 320, height: 200 };
  }
  getContext(kind: string): Record<string, unknown> | null {
    if (kind !== '2d') return null;
    const self = this;
    return {
      save() {},
      restore() {},
      setTransform() {},
      scale() {},
      translate() {},
      rotate() {},
      clearRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      rect() {},
      roundRect() {},
      fill() {
        self.canvasDrawOps += 1;
      },
      stroke() {
        self.canvasDrawOps += 1;
      },
      fillRect() {
        self.canvasDrawOps += 1;
      },
      strokeRect() {
        self.canvasDrawOps += 1;
      },
      fillText() {
        self.canvasDrawOps += 1;
      },
      createLinearGradient() {
        return { addColorStop() {} };
      },
      createRadialGradient() {
        return { addColorStop() {} };
      },
      setLineDash() {},
      measureText(t: string) {
        return { width: t.length * 8 };
      },
    };
  }
  findByClass(cls: string): FakeEl | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const found = c.findByClass(cls);
      if (found) return found;
    }
    return null;
  }
  findAllByClass(cls: string, out: FakeEl[] = []): FakeEl[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) c.findAllByClass(cls, out);
    return out;
  }
  querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const visit = (node: FakeEl): void => {
      for (const c of node.children) {
        if (
          (sel === 'canvas' && c.tagName === 'CANVAS') ||
          (sel === '[role="dialog"]' && c.getAttribute('role') === 'dialog') ||
          (sel.startsWith('.') && c.classList.contains(sel.slice(1)))
        ) {
          out.push(c);
        }
        visit(c);
      }
    };
    visit(this);
    return out;
  }
}

class FakeDoc {
  readonly body: FakeEl;
  activeElement: FakeEl | null = null;
  hidden = false;
  private readonly listeners = new Map<string, ListenerFn[]>();
  constructor() {
    this.body = new FakeEl('body', this);
  }
  createElement(tag: string): FakeEl {
    return new FakeEl(tag, this);
  }
  createTextNode(text: string): FakeEl {
    const el = new FakeEl('#text', this);
    el.textContent = text;
    return el;
  }
  addEventListener(type: string, fn: ListenerFn): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: ListenerFn): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev: { type: string; target?: unknown }): void {
    for (const fn of [...(this.listeners.get(ev.type) ?? [])]) fn(ev);
  }
  querySelectorAll(sel: string): FakeEl[] {
    return this.body.querySelectorAll(sel);
  }
}

interface FakeEnv {
  readonly doc: FakeDoc;
  readonly host: FakeEl;
  readonly queuedRafs: Map<number, () => void>;
  readonly rafCalls: number[];
  readonly canceledRafs: number[];
  dispatchWindowKeyDown(ev: {
    key: string;
    code?: string;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    target?: unknown;
  }): { defaultPrevented: boolean };
  dispatchDocMouseDown(target: unknown): void;
  flushNextRaf(): boolean;
  flushAllRafs(): number;
  restore(): void;
}

function installFakeEnv(): FakeEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;

  const doc = new FakeDoc();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  const winListeners = new Map<string, ListenerFn[]>();
  const queuedRafs = new Map<number, () => void>();
  const rafCalls: number[] = [];
  const canceledRafs: number[] = [];
  let nextRafId = 1;

  const raf = (cb: () => void): number => {
    const id = nextRafId++;
    rafCalls.push(id);
    queuedRafs.set(id, cb);
    return id;
  };
  const caf = (id: number): void => {
    canceledRafs.push(id);
    queuedRafs.delete(id);
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    document: doc,
    requestAnimationFrame: raf,
    cancelAnimationFrame: caf,
    addEventListener(type: string, fn: ListenerFn): void {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: ListenerFn): void {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    matchMedia() {
      return { matches: false, addEventListener() {}, removeEventListener() {} };
    },
  };

  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).requestAnimationFrame = raf;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = caf;

  return {
    doc,
    host,
    queuedRafs,
    rafCalls,
    canceledRafs,
    dispatchWindowKeyDown(ev) {
      const event = {
        type: 'keydown',
        defaultPrevented: false,
        target: ev.target ?? doc.body,
        ...ev,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          /* noop */
        },
      };
      for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(event);
      return event;
    },
    dispatchDocMouseDown(target) {
      doc.dispatchEvent({ type: 'mousedown', target });
    },
    flushNextRaf() {
      const first = queuedRafs.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      queuedRafs.delete(id);
      cb();
      return true;
    },
    flushAllRafs() {
      let count = 0;
      while (queuedRafs.size > 0 && count < 64) {
        const entries = [...queuedRafs.entries()];
        queuedRafs.clear();
        for (const [, cb] of entries) {
          cb();
          count += 1;
        }
      }
      return count;
    },
    restore() {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
      if (prevRaf === undefined) delete (globalThis as Record<string, unknown>).requestAnimationFrame;
      else (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
      if (prevCaf === undefined) delete (globalThis as Record<string, unknown>).cancelAnimationFrame;
      else (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCaf;
    },
  };
}

// =============================================================================
// CSS Parsing & WCAG 2.1 + 3-CVD Helpers (BOTH sRGB & Linear Vienot matrices)
// =============================================================================

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlocks(css: string, mediaPattern: RegExp): Array<{ header: string; body: string }> {
  const out: Array<{ header: string; body: string }> = [];
  let idx = 0;
  while (idx < css.length) {
    const at = css.indexOf('@media', idx);
    if (at < 0) break;
    const open = css.indexOf('{', at);
    if (open < 0) break;
    const header = css.slice(at, open).trim();
    let depth = 1;
    let pos = open + 1;
    while (pos < css.length && depth > 0) {
      if (css[pos] === '{') depth += 1;
      else if (css[pos] === '}') depth -= 1;
      pos += 1;
    }
    const body = css.slice(open + 1, pos - 1);
    if (mediaPattern.test(header)) out.push({ header, body });
    idx = pos;
  }
  return out;
}

function extractAllExactRuleBlocks(css: string, selector: string): string[] {
  const results: string[] = [];
  const normTarget = selector.trim().replace(/\s+/g, ' ');
  let idx = 0;
  while (idx < css.length) {
    const open = css.indexOf('{', idx);
    if (open < 0) break;
    const header = css.slice(idx, open).trim();
    let depth = 1;
    let pos = open + 1;
    while (pos < css.length && depth > 0) {
      if (css[pos] === '{') depth += 1;
      else if (css[pos] === '}') depth -= 1;
      pos += 1;
    }
    const body = css.slice(open + 1, pos - 1);
    if (!header.startsWith('@')) {
      const sels = header.split(',').map((s) => s.trim().replace(/\s+/g, ' '));
      if (sels.includes(normTarget)) results.push(body);
    }
    idx = pos;
  }
  return results;
}

function lin(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
function lum(rgb: readonly [number, number, number]): number {
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}
function cr(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const l1 = lum(a);
  const l2 = lum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
function over(
  fg: readonly [number, number, number],
  alpha: number,
  bg: readonly [number, number, number],
): readonly [number, number, number] {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}
function mulCvd(
  rgb: readonly [number, number, number],
  m: readonly number[],
): readonly [number, number, number] {
  return [
    Math.max(0, Math.min(255, rgb[0] * m[0]! + rgb[1] * m[1]! + rgb[2] * m[2]!)),
    Math.max(0, Math.min(255, rgb[0] * m[3]! + rgb[1] * m[4]! + rgb[2] * m[5]!)),
    Math.max(0, Math.min(255, rgb[0] * m[6]! + rgb[1] * m[7]! + rgb[2] * m[8]!)),
  ];
}
const CVD_MATRICES: readonly (readonly number[])[] = [
  // Linear Vienot 1999
  [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
  [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039],
  // sRGB Vienot 1999
  [0.567, 0.433, 0, 0.558, 0.442, 0, 0, 0.242, 0.758],
  [0.625, 0.375, 0, 0.7, 0.3, 0, 0, 0.3, 0.7],
  [0.95, 0.05, 0, 0, 0.433, 0.567, 0, 0.475, 0.525],
];

function minContrastAllVisionBoth(
  fg: readonly [number, number, number],
  bg: readonly [number, number, number],
): number {
  let worst = cr(fg, bg);
  for (const m of CVD_MATRICES) {
    worst = Math.min(worst, cr(mulCvd(fg, m), mulCvd(bg, m)));
  }
  return worst;
}

let activeEnv: FakeEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. [R134-1][P1]: Keyboard-reachable ▲契+4% & Pact Popover ([B] hotkey + click/Enter/Space + cleanup)
// =============================================================================

describe('[R69-B8M #1] [R134-1][P1]: Battle [B] hotkey + factorBonusChip button semantics & exit-battle cleanup', () => {
  it('toggles pactPopover pinned via [B] in live battle, supports Enter/Space/click on ▲契+4%, respects Esc/entrance/blocking-modal guards, and cleans up on battle exit', () => {
    activeEnv = installFakeEnv();
    let hotkeyBlocked = false;
    const onUiSound = vi.fn();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUiSound,
      isGlobalHotkeyBlocked: (key) => (key === 'm' ? hotkeyBlocked : false),
    });
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      const vmWithBonus: UiViewModel = {
        ...snap,
        battle: {
          ...snap.battle!,
          binding: {
            ...snap.battle!.binding!,
            breakdown: {
              ...snap.battle!.binding!.breakdown!,
              relicAffixBonusPct: 4,
              relicAffixBonusDetails: ['「青铜兵符」+4%'],
            },
          },
        },
      };
      hud.update(vmWithBonus);

      const factorsWrap = activeEnv.host.findByClass('nc-binding-factors')!;
      const bonusChip = factorsWrap.children[4]!;
      const pactPopover = activeEnv.host.findByClass('nc-pact-popover')!;

      // Accessible button semantics on factorBonusChip
      expect(bonusChip.getAttribute('role')).toBe('button');
      expect(bonusChip.getAttribute('aria-controls')).toBe('nc-pact-popover');
      expect(bonusChip.getAttribute('aria-expanded')).toBe('false');
      expect(bonusChip.tabIndex).toBe(0);

      // 1. Pure keyboard [B] opens pactPopover directly in live battle (even though Tab is intercepted for cycleBattleTarget)
      const evOpen = activeEnv.dispatchWindowKeyDown({ key: 'b', code: 'KeyB' });
      expect(evOpen.defaultPrevented).toBe(true);
      expect(pactPopover.hidden).toBe(false);
      expect(pactPopover.textContent).toContain('契修（遗物/词条）');
      expect(bonusChip.getAttribute('aria-expanded')).toBe('true');

      // 2. Pressing [B] again closes pactPopover cleanly
      const evClose = activeEnv.dispatchWindowKeyDown({ key: 'b', code: 'KeyB' });
      expect(evClose.defaultPrevented).toBe(true);
      expect(pactPopover.hidden).toBe(true);
      expect(bonusChip.getAttribute('aria-expanded')).toBe('false');

      // 3. Re-open with [B], dismiss via Escape, then re-open via Enter/Space on focused factorBonusChip
      activeEnv.dispatchWindowKeyDown({ key: 'b', code: 'KeyB' });
      expect(pactPopover.hidden).toBe(false);
      activeEnv.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(pactPopover.hidden).toBe(true);

      bonusChip.focus();
      expect(pactPopover.hidden).toBe(false);
      activeEnv.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(pactPopover.hidden).toBe(true);
      const evEnter = bonusChip.dispatchEvent({ type: 'keydown', key: 'Enter', code: 'Enter' });
      expect(evEnter.defaultPrevented).toBe(true);
      expect(pactPopover.hidden).toBe(false);
      const evSpace = bonusChip.dispatchEvent({ type: 'keydown', key: ' ', code: 'Space' });
      expect(evSpace.defaultPrevented).toBe(true);
      expect(pactPopover.hidden).toBe(true);

      // [R134-B8M-R2-3b]: Key-repeat on Enter/Space must NOT rapidly toggle or fire sound; NumpadEnter works cleanly
      const soundCallsBeforeRepeat = onUiSound.mock.calls.length;
      const evRepeat = bonusChip.dispatchEvent({
        type: 'keydown',
        key: 'Enter',
        code: 'Enter',
        repeat: true,
      } as Parameters<FakeEl['dispatchEvent']>[0]);
      expect(evRepeat.defaultPrevented).toBe(false);
      expect(pactPopover.hidden).toBe(true);
      expect(onUiSound.mock.calls.length).toBe(soundCallsBeforeRepeat);

      const evNumpad = bonusChip.dispatchEvent({
        type: 'keydown',
        key: 'Enter',
        code: 'NumpadEnter',
      });
      expect(evNumpad.defaultPrevented).toBe(true);
      expect(pactPopover.hidden).toBe(false);
      activeEnv.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(pactPopover.hidden).toBe(true);

      // 4. Click on factorBonusChip toggles pinned state
      bonusChip.dispatchEvent({ type: 'click' });
      expect(pactPopover.hidden).toBe(false);
      activeEnv.dispatchDocMouseDown(activeEnv.host);
      expect(pactPopover.hidden).toBe(true);

      // 5. Entrance lock (battleHudAlpha < 1) & isGlobalHotkeyBlocked('m') block [B]
      hud.setBattleHudAlpha?.(0.3);
      const evEntrance = activeEnv.dispatchWindowKeyDown({ key: 'b', code: 'KeyB' });
      expect(evEntrance.defaultPrevented).toBe(false);
      expect(pactPopover.hidden).toBe(true);
      hud.setBattleHudAlpha?.(1);

      hotkeyBlocked = true;
      const evBlocked = activeEnv.dispatchWindowKeyDown({ key: 'b', code: 'KeyB' });
      expect(evBlocked.defaultPrevented).toBe(false);
      expect(pactPopover.hidden).toBe(true);
      hotkeyBlocked = false;

      // 6. Exiting battle resets factorBonusChip tabIndex, aria-describedby, aria-expanded
      hud.update({ ...snap, phase: 'explore', battle: null });
      expect(bonusChip.hidden).toBe(true);
      expect(bonusChip.tabIndex).toBe(-1);
      expect(bonusChip.getAttribute('aria-describedby')).toBeNull();
      expect(bonusChip.getAttribute('aria-expanded')).toBe('false');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 2. [R134-2][P1] + R128 Top #4: Downside ledger WCAG AA+3-CVD, 0px border jump, rAF scroll & 720p 284px fit
// =============================================================================

describe('[R69-B8M #2] [R134-2][P1] + R128 Top #4: Downside ledger 3-CVD >=4.5:1 mask, 0px border reserve, rAF scroll & 720p 284px cap', () => {
  it('passes WCAG 2.1 AA across Normal + 3-CVD at bottom mask edge, reserves 1px transparent border-bottom, lifts 720p grid cap to 284px, and coalesces scroll events into 1 rAF', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // Base .nc-downside-ledger-list reserves 1px solid transparent border-bottom (0px height jump)
    const baseListRule = extractAllExactRuleBlocks(css, '.nc-downside-ledger-list').at(0) ?? '';
    expect(baseListRule).toMatch(/border-bottom:\s*1px\s+solid\s+transparent/);

    // Bottom fade mask alpha >= 0.84 so coral (#E68D80) passes >= 4.5:1 across Normal + all 3 CVD models
    const fadeRule =
      extractAllExactRuleBlocks(
        css,
        '.nc-relic-popover--downside-ledger > .nc-downside-ledger-list.nc-downside-ledger-list--fade-bottom',
      ).at(-1) ?? '';
    const alphaMatches = [...fadeRule.matchAll(/rgba\(\s*14\s*,\s*20\s*,\s*34\s*,\s*([0-9.]+)\s*\)\s*100%/g)];
    expect(alphaMatches.length).toBeGreaterThanOrEqual(2);
    const popBg = over([14, 20, 34], 0.98, [11, 15, 26]);
    for (const m of alphaMatches) {
      const alpha = Number(m[1]);
      expect(alpha).toBeGreaterThanOrEqual(0.84);
      const fgMasked = over([230, 141, 128], alpha, popBg);
      const bgMasked = over([14, 20, 34], alpha, popBg);
      expect(minContrastAllVisionBoth(fgMasked, bgMasked)).toBeGreaterThanOrEqual(4.5);
    }

    // R128 Top #4: 720p desktop band raises downside-grid max-height to 284px (6 downsides 245px -> 0 scroll chop!)
    const desk720 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1201px\s*\)\s*and\s*\(\s*max-width:\s*1439px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    const grid720 =
      extractAllExactRuleBlocks(
        desk720,
        '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover.nc-relic-popover--downside-ledger.nc-relic-popover--downside-grid',
      ).at(-1) ?? '';
    expect(grid720).toMatch(/max-height:\s*284px/);

    // rAF-coalesced onDownsideLedgerScroll: 5 rapid scroll events -> 0 sync scrollHeight/clientHeight reads & 1 coalesced rAF
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('dungeon').getSnapshot();
      const relics = Array.from({ length: 7 }, (_, i) => ({
        id: `relic_${i}`,
        name: `试炼器${i}`,
        category: 'combat' as const,
        upside: `攻击 +${i + 1}`,
        downside: `每战首回合承受 ${i + 2} 伤`,
        charges: null,
        active: true,
      }));
      hud.update({ ...snap, relics });

      const badge = activeEnv.host.findByClass('nc-relic-downside-badge')!;
      const list = activeEnv.host.findByClass('nc-downside-ledger-list')!;
      list.scrollHeight = 320;
      list.clientHeight = 200;
      list.scrollTop = 0;

      badge.dispatchEvent({ type: 'click' });
      activeEnv.flushAllRafs();
      expect(list.classList.contains('nc-downside-ledger-list--fade-bottom')).toBe(true);

      const shBefore = list.scrollHeightReads;
      const chBefore = list.clientHeightReads;
      const rafBefore = activeEnv.rafCalls.length;

      for (let i = 1; i <= 5; i += 1) {
        list.scrollTop = i * 24; // reaches 120 = bottom on 5th event
        list.dispatchEvent({ type: 'scroll' });
      }
      // Immediate cached scrollTop flip works with ZERO sync scrollHeight/clientHeight reflow reads & only 1 rAF scheduled!
      expect(list.scrollHeightReads).toBe(shBefore);
      expect(list.clientHeightReads).toBe(chBefore);
      expect(activeEnv.rafCalls.length - rafBefore).toBe(1);
      expect(list.classList.contains('nc-downside-ledger-list--fade-bottom')).toBe(false);

      activeEnv.flushAllRafs();
      expect(list.classList.contains('nc-downside-ledger-list--fade-bottom')).toBe(false);

      // [R134-B8M-R2-3a]: Rebuilding from 7-item overflowing ledger down to 3-item non-overflowing ledger invalidates cached 320/200 BEFORE first rAF fires
      badge.dispatchEvent({ type: 'click' }); // close
      hud.update({ ...snap, relics: relics.slice(0, 3) });
      list.scrollHeight = 160;
      list.clientHeight = 200;
      list.scrollTop = 0;
      badge.dispatchEvent({ type: 'click' }); // re-open 3-item ledger (rAF pending)
      const shBeforeRebuildScroll = list.scrollHeightReads;
      list.dispatchEvent({ type: 'scroll' }); // scroll BEFORE flushAllRafs
      expect(
        list.classList.contains('nc-downside-ledger-list--fade-bottom'),
        'Stale cached 320/200 must NOT falsely enable --fade-bottom on rebuilt 3-item ledger before rAF',
      ).toBe(false);
      expect(list.scrollHeightReads).toBe(shBeforeRebuildScroll);
      activeEnv.flushAllRafs();
      expect(list.classList.contains('nc-downside-ledger-list--fade-bottom')).toBe(false);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 3. [R134-3][P1] + R128 Top #1: Boss [T] popover 720p dedupe (40/40 PASS) + 1440x900 & 1920x1080 sizing
// =============================================================================

describe('[R69-B8M #3] [R134-3][P1] + R128 Top #1: Boss [T] redundant charging line dedupe & 1440x900 / 1920x1080 sizing', () => {
  it('omits redundant charging intent text when Boss intentHead + hoisted 破招要点 already convey it, while keeping non-redundant intent text intact', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      const baseFoe = snap.battle!.foes[0]!;
      const bossFoe = {
        ...baseFoe,
        isBoss: true,
        isTarget: true,
        name: '瘴蚀兽',
      };
      const redundantBossIntent = {
        actorUid: bossFoe.instanceId,
        kind: 'charge' as const,
        skillName: '焦瘴覆阵',
        remainingTurns: 2,
        estimatedDamage: 24,
        label: '蓄力中 · 焦瘴覆阵（剩余 2 回合）',
        shortLabel: '蓄力余 2 回合',
        targetRow: 'all' as const,
      };
      const bossBattle: UiViewModel = {
        ...snap,
        battle: {
          ...snap.battle!,
          isBoss: true,
          bossStage: {
            archetypeId: 'f3_fume',
            bossName: '瘴蚀兽',
            bossTitle: '焦瘴镇守',
            clan: 'corrode',
            element: 'fire',
            hp: 29,
            maxHp: 58,
            shield: 58,
            phase: 2,
            maxPhases: 2,
            phaseTitle: '焦瘴合围',
            phaseThresholdsBp: [5000],
            weakness: 2,
            enrageStacks: 0,
            effectiveHostility: 24,
            intentSummary: '蓄力中 · 焦瘴覆阵（剩余 2 回合）',
            charge: {
              ultimateId: 'fume_blight',
              ultimateName: '焦瘴覆阵',
              element: 'fire',
              remainingTurns: 2,
              targetSummary: '全阵',
              interruptLabel: '清除护卫 或 再施弱即破',
            },
          },
          foes: [bossFoe],
          enemyIntents: [redundantBossIntent],
        },
      };
      hud.update(bossBattle);
      activeEnv.dispatchWindowKeyDown({ key: 't', code: 'KeyT' });

      const intentBox = activeEnv.host.findByClass('nc-target-pop-intent')!;
      const redundantDesc = intentBox.findByClass('nc-target-pop-intent-text');
      const interruptEl = intentBox.findByClass('nc-target-pop-boss-interrupt')!;
      expect(redundantDesc, 'Redundant "蓄力中 · 焦瘴覆阵（剩余 2 回合）" must be omitted when intentHead + hoisted interrupt cover it').toBeNull();
      expect(intentBox.textContent).toContain('「焦瘴覆阵」');
      expect(intentBox.textContent).toContain('蓄力余 2 回合');
      expect(interruptEl.textContent).toContain('破招要点：清除护卫 或 再施弱即破');

      // Non-redundant extra info in intent.label MUST still render!
      hud.update({
        ...bossBattle,
        battle: {
          ...bossBattle.battle!,
          enemyIntents: [
            {
              ...redundantBossIntent,
              label: '蓄力中 · 焦瘴覆阵 · 附带全阵 2 层蚀甲',
            },
          ],
        },
      });
      const keptDesc = intentBox.findByClass('nc-target-pop-intent-text');
      expect(keptDesc).not.toBeNull();
      expect(keptDesc!.textContent).toContain('附带全阵 2 层蚀甲');

      // [R134-B8M-R2-1]: actsFirst === true ("先手 · 蓄力中 · 焦瘴覆阵（剩余 2 回合）") MUST also dedupe because intentHead already shows ▲ 先手
      hud.update({
        ...bossBattle,
        battle: {
          ...bossBattle.battle!,
          enemyIntents: [
            {
              ...redundantBossIntent,
              actsFirst: true,
              label: '先手 · 蓄力中 · 焦瘴覆阵（剩余 2 回合）',
            },
          ],
        },
      });
      expect(
        intentBox.findByClass('nc-target-pop-intent-text'),
        'actsFirst===true redundant "先手 · 蓄力中 · 焦瘴覆阵（剩余 2 回合）" must omit duplicate <p>',
      ).toBeNull();
      expect(intentBox.textContent).toContain('▲ 先手');
      expect(intentBox.textContent).toContain('「焦瘴覆阵」');
      expect(intentBox.textContent).toContain('破招要点：清除护卫 或 再施弱即破');

      // When actsFirst is false, leading "先手 · " is NOT shown in intentHead and MUST NOT be stripped!
      hud.update({
        ...bossBattle,
        battle: {
          ...bossBattle.battle!,
          enemyIntents: [
            {
              ...redundantBossIntent,
              actsFirst: false,
              label: '先手 · 蓄力中 · 焦瘴覆阵（剩余 2 回合）',
            },
          ],
        },
      });
      expect(intentBox.findByClass('nc-target-pop-intent-text')).not.toBeNull();
    } finally {
      hud.destroy();
    }

    // [R134-B8M-R2-2]: Phaser.Scale.FIT clearance matrix across ALL desktop viewports (non-synergy & synergy-active)
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const resolveTargetPopMaxH = (w: number, h: number, synergiesActive: boolean): number => {
      let maxH = 164;
      const evalMedia = (hdr: string): boolean => {
        const checks = [...hdr.matchAll(/\(\s*(min|max)-(width|height)\s*:\s*(\d+)px\s*\)/g)];
        if (checks.length === 0) return false;
        return checks.every((m) => {
          const val = m[2] === 'width' ? w : h;
          const limit = Number(m[3]);
          return m[1] === 'min' ? val >= limit : val <= limit;
        });
      };
      let idx = 0;
      while (idx < css.length) {
        const at = css.indexOf('@media', idx);
        if (at < 0) break;
        const open = css.indexOf('{', at);
        if (open < 0) break;
        const header = css.slice(at, open).trim();
        let depth = 1;
        let pos = open + 1;
        while (pos < css.length && depth > 0) {
          if (css[pos] === '{') depth += 1;
          else if (css[pos] === '}') depth -= 1;
          pos += 1;
        }
        const body = css.slice(open + 1, pos - 1);
        if (evalMedia(header)) {
          for (const rule of extractAllExactRuleBlocks(body, '.nc-binding-bar > .nc-target-popover')) {
            const mh = /max-height:\s*(\d+)px/.exec(rule);
            if (mh) maxH = Number(mh[1]);
          }
          if (synergiesActive) {
            for (const rule of extractAllExactRuleBlocks(
              body,
              '.nc-hud--synergies-active .nc-binding-bar > .nc-target-popover',
            )) {
              const mh = /max-height:\s*(\d+)px/.exec(rule);
              if (mh) maxH = Number(mh[1]);
            }
          }
        }
        idx = pos;
      }
      return maxH;
    };

    const viewports: Array<[number, number]> = [
      [1440, 781],
      [1440, 900],
      [1600, 900],
      [1680, 940],
      [1680, 1050],
      [1920, 1050],
      [1920, 1080],
    ];
    for (const [w, h] of viewports) {
      const scale = Math.min(w / 1280, h / 720);
      const offsetY = (h - 720 * scale) / 2;
      const foeBot = offsetY + 444 * scale;
      const baseDockH = w >= 1680 && h >= 940 ? 124 : 138;
      for (const syn of [false, true]) {
        const dockH = syn ? 170 : baseDockH;
        const barBot = h - 12 - dockH - 16;
        const maxH = resolveTargetPopMaxH(w, h, syn);
        expect(
          barBot - maxH,
          `${w}x${h} (syn=${syn}): popTop (${(barBot - maxH).toFixed(1)}) must clear FOE_BACK_SLOTS[0] (${foeBot.toFixed(1)}), got maxH=${maxH}`,
        ).toBeGreaterThanOrEqual(foeBot);
      }
    }
    expect(resolveTargetPopMaxH(1440, 900, false)).toBe(188);
    expect(resolveTargetPopMaxH(1600, 900, false)).toBe(178);
    expect(resolveTargetPopMaxH(1680, 940, false)).toBe(208);
    expect(resolveTargetPopMaxH(1920, 1080, false)).toBe(252);
    expect(resolveTargetPopMaxH(1920, 1080, true)).toBe(216);
  });
});

// =============================================================================
// 4. [R134-4][P1] + [R134-5][P2]: Wide-short coach clearance (1440x720/1536x768), Settlement chip specificity & 640p codex reset
// =============================================================================

describe('[R69-B8M #4] [R134-4][P1] & [R134-5][P2]: Wide-short coach clearance, settlement beast chip responsive specificity & <=680p codex lore reset', () => {
  it('covers >=1440x681..780 battle coach bottom: 144px, scopes settlement beast chip padding via :where(), and resets codex lore margin-top at <=680px', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // [R134-4]: >=1440px x 681..780px lifts battle coach to bottom: 144px (8px above 12+124=136px relic panel)
    const wideShort = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1440px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    const wideShortCoach =
      extractAllExactRuleBlocks(wideShort, '.nc-hud--battle.nc-hud--synergies-active > .nc-coach-strip--battle').at(-1) ?? '';
    expect(wideShortCoach).toMatch(/bottom:\s*144px/);

    // [R134-5a]: Settlement count-aware chip rules use :where(...) so <=780px & >=1680x940 .nc-settlement-beast-chip padding wins cleanly
    expect(css).toContain(
      ':where(.nc-settlement-card > .nc-settlement-bound-box[data-bound-count="1"]:has(> .nc-settlement-unlock-banner:not([hidden]))) .nc-settlement-beast-chip',
    );
    expect(css).toContain(
      ':where(.nc-settlement-card > .nc-settlement-bound-box[data-bound-count="1"]:not(:has(> .nc-settlement-unlock-banner:not([hidden])))) .nc-settlement-beast-chip',
    );
    expect(css).toContain(
      ':where(.nc-settlement-card > .nc-settlement-bound-box > .nc-settlement-bound-list[data-bound-count="2"]) > .nc-settlement-beast-chip',
    );

    // [R134-5b]: @media (max-height: 680px) resets codex lore margin-top to 0 so 1024x640 does not inherit 36px gap
    const blocks680 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*680px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    const loreReset680 =
      extractAllExactRuleBlocks(
        blocks680,
        '.nc-codex-detail-pane > .nc-detail-section--skills + .nc-detail-section--lore',
      ).at(-1) ?? '';
    expect(loreReset680).toMatch(/margin-top:\s*0\b/);
  });
});

// =============================================================================
// 5. [R134-6][P2]: WCAG 2.1 SC 1.4.11 + 3-CVD >= 3.0:1 across all 7 Altar & Settlement borders
// =============================================================================

describe('[R69-B8M #5] [R134-6][P2]: WCAG 2.1 SC 1.4.11 >= 3.0:1 across Normal + 3-CVD for Altar & Settlement borders', () => {
  it('enforces >= 3.0:1 border contrast on Altar meta/downside/CTA & Settlement defeat/victory headers', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const parseRgba = (block: string, prop: string): { rgb: [number, number, number]; a: number } => {
      const m = new RegExp(`${prop}:[^;]*rgba\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*([0-9.]+)\\s*\\)`).exec(block);
      expect(m, `Missing rgba ${prop} in:\n${block}`).not.toBeNull();
      return { rgb: [Number(m![1]), Number(m![2]), Number(m![3])], a: Number(m![4]) };
    };

    const offerBg: [number, number, number] = [22, 18, 36];
    const leaveBg: [number, number, number] = [18, 25, 43];
    const altarCardBg: [number, number, number] = [18, 25, 43];
    const settCardBg = over([18, 25, 43], 0.97, [8, 12, 22]);
    const settDefeatBg = over([46, 25, 36], 0.42, settCardBg);
    const settVictoryBg = over([24, 62, 66], 0.46, settCardBg);

    const metaRule = extractAllExactRuleBlocks(css, '.nc-altar-card > .nc-altar-meta').at(-1) ?? '';
    const metaC = parseRgba(metaRule, 'border-top');
    expect(minContrastAllVisionBoth(over(metaC.rgb, metaC.a, altarCardBg), altarCardBg)).toBeGreaterThanOrEqual(3.0);

    const downOfferRule = extractAllExactRuleBlocks(css, '.nc-altar-options > .nc-altar-option > .nc-altar-downside').at(-1) ?? '';
    const downOfferC = parseRgba(downOfferRule, 'border-top');
    expect(minContrastAllVisionBoth(over(downOfferC.rgb, downOfferC.a, offerBg), offerBg)).toBeGreaterThanOrEqual(3.0);

    const downLeaveRule = extractAllExactRuleBlocks(
      css,
      '.nc-altar-options > .nc-altar-option > .nc-altar-downside.nc-altar-downside--leave',
    ).at(-1) ?? '';
    const downLeaveC = parseRgba(downLeaveRule, 'border-top');
    expect(minContrastAllVisionBoth(over(downLeaveC.rgb, downLeaveC.a, leaveBg), leaveBg)).toBeGreaterThanOrEqual(3.0);

    const ctaOfferRule = extractAllExactRuleBlocks(css, '.nc-altar-options > .nc-altar-option--offer > .nc-altar-cta').at(-1) ?? '';
    const ctaOfferC = parseRgba(ctaOfferRule, 'border-top-color');
    expect(minContrastAllVisionBoth(over(ctaOfferC.rgb, ctaOfferC.a, offerBg), offerBg)).toBeGreaterThanOrEqual(3.0);

    const ctaLeaveRule = extractAllExactRuleBlocks(css, '.nc-altar-options > .nc-altar-option--leave > .nc-altar-cta').at(-1) ?? '';
    const ctaLeaveC = parseRgba(ctaLeaveRule, 'border-top-color');
    expect(minContrastAllVisionBoth(over(ctaLeaveC.rgb, ctaLeaveC.a, leaveBg), leaveBg)).toBeGreaterThanOrEqual(3.0);

    const settDefeatRule = extractAllExactRuleBlocks(css, '.nc-settlement-card > .nc-settlement-header').at(-1) ?? '';
    const settDefeatC = parseRgba(settDefeatRule, 'border-bottom');
    expect(minContrastAllVisionBoth(over(settDefeatC.rgb, settDefeatC.a, settDefeatBg), settDefeatBg)).toBeGreaterThanOrEqual(3.0);

    const settVictoryRule = extractAllExactRuleBlocks(css, '.nc-settlement-card--victory > .nc-settlement-header').at(-1) ?? '';
    const settVictoryC = parseRgba(settVictoryRule, 'border-bottom-color');
    expect(minContrastAllVisionBoth(over(settVictoryC.rgb, settVictoryC.a, settVictoryBg), settVictoryBg)).toBeGreaterThanOrEqual(3.0);
  });
});

// =============================================================================
// 6. @mon-core [R131-6][P1] & [R131-7][P2]: Settlement focus rAF teardown + sync preview/standalone sprite bake
// =============================================================================

describe('[R69-B8M #6] @mon-core [R131-6][P1] & [R131-7][P2]: Settlement focusSessionId/catch teardown & immediate sprite paint for preview/non-deferred updates', () => {
  const sampleSettlement: SettlementView = {
    outcome: 'victory',
    floorReached: 5,
    maxFloor: 5,
    turnsElapsed: 210,
    battlesWon: 12,
    pactsSucceeded: 4,
    pactsAttempted: 6,
    relicsCollected: 8,
    codexBoundCount: 14,
    previousCodexBoundCount: 10,
    codexTotalSpecies: 48,
    nextRunBonusPct: 10,
    nextRunBonusLabel: '+10%',
    newlyBoundSpecies: ['焦鳞兽', '霜尾兽', '渊蚀兽', '铁爪兽'],
    newlyBoundBeasts: [
      { speciesId: 'ember_scale', name: '焦鳞兽', clan: 'ember', element: 'fire' },
      { speciesId: 'frost_tail', name: '霜尾兽', clan: 'echo', element: 'water' },
      { speciesId: 'corrode_fume', name: '渊蚀兽', clan: 'corrode', element: 'water' },
      { speciesId: 'iron_claw', name: '铁爪兽', clan: 'echo', element: 'metal' },
    ],
  };

  it('[R131-7][P2]: paints newly bound sprites synchronously on Frame 0 for standalone reducedMotion and isPreview calls (0 blank canvases, 0 pending rAFs)', () => {
    activeEnv = installFakeEnv();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const overlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    try {
      // Repro 1: standalone update(..., false, { reducedMotion: true }) without deferInitialFocus -> immediate paint!
      overlay.update(sampleSettlement, codex, false, { reducedMotion: true });
      const canvases = activeEnv.host.querySelectorAll('canvas');
      expect(canvases).toHaveLength(4);
      expect(canvases.filter((c) => c.canvasDrawOps > 0)).toHaveLength(4);
      expect(activeEnv.queuedRafs.size).toBe(0);

      // Preview mode (isPreview = true) ALSO paints synchronously even if deferInitialFocus: true is passed
      overlay.update(null, codex, false, { reducedMotion: true });
      overlay.update({ ...sampleSettlement, turnsElapsed: 211 }, codex, true, {
        reducedMotion: false,
        deferInitialFocus: true,
      });
      const previewCanvases = activeEnv.host.querySelectorAll('canvas');
      expect(previewCanvases).toHaveLength(4);
      expect(previewCanvases.filter((c) => c.canvasDrawOps > 0)).toHaveLength(4);
      expect(activeEnv.queuedRafs.size).toBe(0);
    } finally {
      overlay.destroy();
    }
  });

  it('[R131-6][P1]: cancels pendingFocusRafId on catch rollback, invalidates stale focus rAF via focusSessionId, and cleans pending rAFs on close', () => {
    activeEnv = installFakeEnv();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const overlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    try {
      // Open with deferInitialFocus: true -> queues focus rAF
      overlay.update(sampleSettlement, codex, false, { deferInitialFocus: true });
      expect(activeEnv.queuedRafs.size).toBeGreaterThan(0);

      // Repro 2: trigger a DOM write error inside try { ... } catch rollback while pendingFocusRafId is queued -> catch rollback MUST cancel ALL pending focus/sprite rAFs!
      const cardEl = activeEnv.host.findByClass('nc-settlement-card')!;
      Object.defineProperty(cardEl, 'className', {
        configurable: true,
        get: () => cardEl._rawClassName,
        set: () => {
          throw new Error('hostile DOM setter');
        },
      });
      expect(() =>
        overlay.update({ ...sampleSettlement, turnsElapsed: 999 }, codex, false, { deferInitialFocus: true }),
      ).toThrow('hostile DOM setter');
      delete (cardEl as unknown as Record<string, unknown>).className;
      expect(activeEnv.queuedRafs.size, 'catch rollback must cancel ALL pending focus/sprite rAFs').toBe(0);

      // Even if a stale rAF callback were invoked directly after close+reopen, focusSessionId blocks stale focus
      const staleCallbacks: Array<() => void> = [];
      const origRaf = (globalThis as Record<string, unknown>).requestAnimationFrame as (cb: () => void) => number;
      (globalThis as Record<string, unknown>).window = {
        ...((globalThis as Record<string, unknown>).window as Record<string, unknown>),
        requestAnimationFrame(cb: () => void) {
          staleCallbacks.push(cb);
          return origRaf(cb);
        },
      };
      overlay.update(sampleSettlement, codex, false, { deferInitialFocus: true });
      const firstGenCbs = [...staleCallbacks];
      overlay.update(null, codex, false);
      // Re-open synchronously without deferInitialFocus, blur activeElement, then fire stale first-gen rAF callback
      overlay.update({ ...sampleSettlement, turnsElapsed: 300 }, codex, false, { deferInitialFocus: false });
      activeEnv.doc.activeElement?.blur();
      expect(activeEnv.doc.activeElement).toBeNull();
      for (const cb of firstGenCbs) cb();
      expect(activeEnv.doc.activeElement, 'Stale focus rAF callback from previous session must be ignored').toBeNull();
    } finally {
      overlay.destroy();
    }
  });
});

// =============================================================================
// 7. Strict Redlines
// =============================================================================

describe('[R69-B8M #7] Strict source & CSS redlines', () => {
  it('enforces balanced CSS braces, 780px < 660px media ordering, zero forbidden directives/innerHTML/Math.random/100vh/blur/#000/#FFF/star-glyph', () => {
    for (const f of ['src/ui/hud.ts', 'src/ui/settlementOverlay.ts']) {
      const src = readRepoFile(f);
      expect(src).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
      expect(src).not.toMatch(/\.innerHTML\s*=/);
      expect(src).not.toMatch(/\bMath\.random\s*\(/);
    }
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    let depth = 0;
    let minDepth = 0;
    for (const ch of css) {
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth < minDepth) minDepth = depth;
      }
    }
    expect(depth).toBe(0);
    expect(minDepth).toBe(0);
    expect(css).not.toMatch(/\b100vh\b/i);
    expect(css).not.toMatch(/backdrop-filter\s*:\s*[^;]*blur/i);
    expect(css).not.toMatch(/#000000\b|#ffffff\b/i);
    expect(css).not.toMatch(/★/);
    expect(css.indexOf('@media (max-height: 780px)')).toBeLessThan(
      css.indexOf('@media (max-height: 660px)'),
    );
  });
});
