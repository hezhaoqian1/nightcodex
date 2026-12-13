import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountHud } from '../src/ui/hud';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { resolveFittingPrimaryPlateText, type IntentVisual } from '../src/render/intentPlate';
import type { ShrineOfferView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness (with Set / getComputedStyle / scroll / rAF spies)
// =============================================================================

type ListenerFn = (event: unknown) => void;

class FakeClassList {
  private readonly set = new Set<string>();
  constructor(private readonly el: FakeEl) {}
  syncFrom(raw: string): void {
    this.set.clear();
    for (const tok of raw.split(/\s+/)) if (tok.length > 0) this.set.add(tok);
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
  readonly nodeType = 1;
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
  scrollHeightValue = 0;
  clientHeightValue = 0;
  scrollTopValue = 0;
  scrollHeightReads = 0;
  clientHeightReads = 0;
  scrollTopReads = 0;
  simulatedComputedDisplay = 'block';
  simulatedComputedVisibility = 'visible';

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
  get attributes(): ReadonlyArray<{ readonly name: string; readonly value: string }> {
    const list: Array<{ readonly name: string; readonly value: string }> = [];
    for (const [name, value] of this.attrs.entries()) {
      list.push({ name, value });
    }
    return list;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
    if (k === 'id') this.id = String(v);
    if (k === 'tabindex') this.tabIndex = Number(v);
    if (k === 'hidden') this.hidden = true;
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
    if (k === 'hidden') this.hidden = false;
  }
  hasAttribute(k: string): boolean {
    if (k === 'hidden') return this.hidden || this.attrs.has('hidden');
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
  closest(sel: string): FakeEl | null {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (sel === '[hidden]' && (cur.hidden || cur.attrs.has('hidden'))) return cur;
      if (sel === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      cur = cur.parentElement;
    }
    return null;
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
  listenerCount(type: string): number {
    return (this.listeners.get(type) ?? []).length;
  }
  dispatchEvent(ev: {
    type: string;
    target?: unknown;
    key?: string;
    code?: string;
    repeat?: boolean;
  }): { defaultPrevented: boolean } {
    const event = {
      defaultPrevented: false,
      target: ev.target ?? this,
      ...ev,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {},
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
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
    }
  }
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 0, top: 0, right: 320, bottom: 200, width: 320, height: 200 };
  }
  getContext(kind: string): Record<string, unknown> | null {
    if (kind !== '2d') return null;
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
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
      fillText() {},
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
        if (sel === '[role="dialog"]' && c.getAttribute('role') === 'dialog') out.push(c);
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
  querySelectorAll(sel: string): FakeEl[] {
    return this.body.querySelectorAll(sel);
  }
}

interface FakeEnv {
  readonly doc: FakeDoc;
  readonly host: FakeEl;
  readonly queuedRafs: Map<number, () => void>;
  readonly computedStyleCalls: FakeEl[];
  dispatchWindowKeyDown(ev: {
    key?: string;
    code?: string;
    repeat?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    target?: unknown;
  }): { defaultPrevented: boolean };
  dispatchWindowResize(): void;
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
  const computedStyleCalls: FakeEl[] = [];
  let nextRafId = 1;

  const raf = (cb: () => void): number => {
    const id = nextRafId++;
    queuedRafs.set(id, cb);
    return id;
  };
  const caf = (id: number): void => {
    queuedRafs.delete(id);
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    document: doc,
    requestAnimationFrame: raf,
    cancelAnimationFrame: caf,
    getComputedStyle(target: unknown): { display: string; visibility: string; zIndex: string } {
      const el = target as FakeEl;
      computedStyleCalls.push(el);
      return {
        display: el?.simulatedComputedDisplay ?? 'block',
        visibility: el?.simulatedComputedVisibility ?? 'visible',
        zIndex: '0',
      };
    },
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
    computedStyleCalls,
    dispatchWindowKeyDown(ev) {
      const event = {
        type: 'keydown',
        defaultPrevented: false,
        target: ev.target ?? doc.body,
        ...ev,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(event);
      return event;
    },
    dispatchWindowResize() {
      for (const fn of [...(winListeners.get('resize') ?? [])]) fn({ type: 'resize' });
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

let activeEnv: FakeEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. @mon-core [R133-1][P1]: shrineOfferModal populateShrineEffectText non-string guard
// =============================================================================

describe('[R69-B8O #1] @mon-core [R133-1][P1]: shrineOfferModal safe non-string upside/downside guard', () => {
  it('handles non-string scientific-notation numbers and throwing-toString objects in upside/downside without throwing, while keeping valid numeric highlights intact', () => {
    activeEnv = installFakeEnv();
    const modal = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    try {
      const hostileObj = {
        toString(): string {
          throw new Error('hostile toString boom');
        },
      };
      const malformedOffer: ShrineOfferView = {
        shrineId: hostileObj as unknown as string,
        options: [
          {
            id: undefined as unknown as string,
            name: hostileObj as unknown as string,
            category: hostileObj as unknown as 'combat',
            upside: 1e-7 as unknown as string,
            downside: 1e25 as unknown as string,
            charges: null,
            active: true,
            synergyPreviews: [
              123,
              {
                tag: hostileObj,
                tagLabel: hostileObj,
                currentCount: 0,
                nextCount: 1,
                threshold: 2,
              },
              {
                tag: 'corrode',
                tagLabel: undefined,
                currentCount: 0,
                nextCount: 1,
                threshold: 2,
              },
              {
                tag: 'echo',
                tagLabel: '幽鸣',
                currentCount: 1,
                nextCount: 2,
                threshold: 2,
                willActivateTier: 1,
                bonusSummary: '回声 +1',
              },
              {
                tag: 'ember',
                tagLabel: undefined,
                currentCount: undefined,
                nextCount: undefined,
                threshold: 2,
              },
            ] as unknown as ShrineOfferView['options'][number]['synergyPreviews'],
          },
          {
            id: 'r_hostile',
            name: 12345 as unknown as string,
            category: 'pact',
            upside: hostileObj as unknown as string,
            downside: null as unknown as string,
            charges: null,
            active: true,
          },
          {
            id: 'r_valid',
            name: '青铜兵符',
            category: 'combat',
            upside: '全队攻击 +15%',
            downside: '首回合承受 2 点侵蚀',
            charges: null,
            active: true,
          },
        ],
      };

      expect(() => modal.update(malformedOffer)).not.toThrow();
      expect(modal.isOpen()).toBe(true);

      const cards = activeEnv.host.findAllByClass('nc-shrine-card');
      expect(cards).toHaveLength(3);

      // [R136-1][P1]: No "undefined" leakage into dataset, card title, synergy chips, or collapsed "+N" tooltip
      expect(cards[0]!.dataset.relicId).toBe('');
      expect(cards[0]!.findByClass('nc-shrine-name')!.textContent).toBe('');
      expect(cards[1]!.findByClass('nc-shrine-name')!.textContent).toBe('');
      for (const chip of cards[0]!.findAllByClass('nc-shrine-synergy-chip')) {
        expect(chip.textContent).not.toContain('undefined');
        expect(chip.title).not.toContain('undefined');
      }

      // Valid third card still highlights numeric spans cleanly
      const validNums = cards[2]!.findAllByClass('nc-shrine-num').map((el) => el.textContent);
      expect(validNums).toContain('+15%');
      expect(validNums).toContain('2');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. @mon-core [R133-3][P2]: intentPlate fail-closed non-finite/non-positive maxWidth & zero guardedMeasure closure
// =============================================================================

describe('[R69-B8O #2] @mon-core [R133-3][P2]: intentPlate fail-closed maxWidth & closure-free truncation', () => {
  const sampleVisual: IntentVisual = {
    fill: '#231A10',
    border: '#E2A44F',
    textColor: '#F2C57C',
    plateText: '蓄力·焦瘴覆阵（余2回）',
    compactPlateText: '焦瘴覆阵·余2回',
    ultraCompactPlateText: '焦瘴·余2回',
    tacticalPlateText: '焦瘴·余2回',
    miniText: '蓄力余2',
  };

  it('returns empty string fail-closed for NaN, -Infinity, <= 0, and Infinity (even with throwing measureWidth) while preserving finite fitting', () => {
    const measure = (t: string): number => t.length * 10;
    const throwingMeasure = (): number => {
      throw new Error('hostile measureWidth');
    };

    expect(resolveFittingPrimaryPlateText(measure, sampleVisual, Number.NaN)).toBe('');
    expect(resolveFittingPrimaryPlateText(measure, sampleVisual, Number.NEGATIVE_INFINITY)).toBe('');
    expect(resolveFittingPrimaryPlateText(measure, sampleVisual, 0)).toBe('');
    expect(resolveFittingPrimaryPlateText(measure, sampleVisual, -42)).toBe('');
    expect(resolveFittingPrimaryPlateText(throwingMeasure, sampleVisual, Number.POSITIVE_INFINITY)).toBe('');
    expect(resolveFittingPrimaryPlateText(measure, sampleVisual, Number.POSITIVE_INFINITY)).toBe('');

    // Normal finite positive widths still resolve and truncate accurately
    expect(resolveFittingPrimaryPlateText(measure, sampleVisual, 300)).toBe(sampleVisual.plateText);
    const tight = resolveFittingPrimaryPlateText(measure, sampleVisual, 70);
    expect(tight.length).toBeGreaterThan(0);
    expect(measure(tight)).toBeLessThanOrEqual(70);

    // Zero per-frame guardedMeasure closure allocation in resolveFittingPrimaryPlateTextCore
    const src = readRepoFile('src/render/intentPlate.ts');
    expect(src).not.toMatch(/const\s+guardedMeasure\s*=/);
  });
});

// =============================================================================
// 3. @mon-core [R133-4][P2]: hud.ts 0-hop resolveNearestElementSafe (0 Set alloc) & steady-frame getComputedStyle reduction
// =============================================================================

describe('[R69-B8O #3] @mon-core [R133-4][P2]: HUD steady-frame zero Set alloc in resolveNearestElementSafe & <=4 getComputedStyle over 61 frames with open dialog', () => {
  it('avoids Set allocation in resolveNearestElementSafe on 0-hop steady frames and cuts open-dialog getComputedStyle from 122 to <=4 across 61 frames while reacting immediately on close/class/resize', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const baseSnap = createPreviewViewModelSource('dungeon').getSnapshot();
      const snapWithEvent: UiViewModel = {
        ...baseSnap,
        latestEventLine: '向东行至 (4, 3)',
      };
      activeEnv.doc.activeElement = activeEnv.doc.body;
      hud.update(snapWithEvent);

      // Part A: 30 steady explore updates with non-empty latestEventLine -> ZERO Set allocations in resolveNearestElementSafe
      const OrigSet = globalThis.Set;
      let setCtorCount = 0;
      class TrackedSet<T> extends OrigSet<T> {
        constructor(iterable?: Iterable<T> | null) {
          super(iterable ?? undefined);
          setCtorCount += 1;
        }
      }
      (globalThis as unknown as { Set: typeof Set }).Set = TrackedSet as unknown as typeof Set;
      try {
        for (let i = 0; i < 30; i += 1) {
          hud.update(snapWithEvent);
        }
      } finally {
        (globalThis as unknown as { Set: typeof Set }).Set = OrigSet;
      }
      expect(
        setCtorCount,
        'Steady hud.update() with activeElement=body must NOT allocate new Set() on every frame',
      ).toBe(0);

      // Part B: Open external modal ([role="dialog"] inside backdrop) across 61 consecutive frames -> <= 4 getComputedStyle calls (down from 122!)
      const backdrop = activeEnv.doc.createElement('div');
      backdrop.className = 'nc-codex-backdrop';
      const dlg = activeEnv.doc.createElement('section');
      dlg.className = 'nc-codex-modal';
      dlg.setAttribute('role', 'dialog');
      backdrop.appendChild(dlg);
      activeEnv.host.appendChild(backdrop);

      const whisperBar = activeEnv.host.findByClass('nc-whisper-bar')!;
      activeEnv.computedStyleCalls.length = 0;
      for (let f = 0; f < 61; f += 1) {
        hud.update({
          ...snapWithEvent,
          dungeon: { ...snapWithEvent.dungeon, turn: snapWithEvent.dungeon.turn + f + 1 },
        });
        expect(whisperBar.hidden).toBe(true);
      }
      expect(
        activeEnv.computedStyleCalls.length,
        '61 frames with open external dialog must NOT call getComputedStyle 122 times (expected <= 4)',
      ).toBeLessThanOrEqual(4);

      // [R136-2][P1] Case 1: Closing via backdrop.hidden=true MUST clear cache so reopening with display:none re-evaluates getComputedStyle (no stale hit!)
      const callsBeforeClose = activeEnv.computedStyleCalls.length;
      backdrop.hidden = true;
      hud.update({
        ...snapWithEvent,
        dungeon: { ...snapWithEvent.dungeon, turn: snapWithEvent.dungeon.turn + 100 },
      });
      expect(whisperBar.hidden).toBe(false);
      expect(whisperBar.textContent).toBe('向东行至 (4, 3)');
      expect(activeEnv.computedStyleCalls.length).toBe(callsBeforeClose);

      dlg.simulatedComputedDisplay = 'none';
      backdrop.hidden = false;
      hud.update({
        ...snapWithEvent,
        dungeon: { ...snapWithEvent.dungeon, turn: snapWithEvent.dungeon.turn + 101 },
      });
      expect(activeEnv.computedStyleCalls.length).toBeGreaterThan(callsBeforeClose);
      expect(whisperBar.hidden, 'Reopened dialog with display:none must NOT hit stale cache').toBe(false);

      // [R136-2][P1] Case 2: Removing backdrop releases detached DOM cache; re-attaching hidden dialog re-evaluates
      dlg.simulatedComputedDisplay = 'block';
      hud.update({
        ...snapWithEvent,
        dungeon: { ...snapWithEvent.dungeon, turn: snapWithEvent.dungeon.turn + 102 },
      });
      expect(whisperBar.hidden).toBe(true);
      backdrop.remove();
      hud.update({
        ...snapWithEvent,
        dungeon: { ...snapWithEvent.dungeon, turn: snapWithEvent.dungeon.turn + 103 },
      });
      expect(whisperBar.hidden).toBe(false);
      const callsAfterRemove = activeEnv.computedStyleCalls.length;
      dlg.simulatedComputedDisplay = 'none';
      activeEnv.host.appendChild(backdrop);
      hud.update({
        ...snapWithEvent,
        dungeon: { ...snapWithEvent.dungeon, turn: snapWithEvent.dungeon.turn + 104 },
      });
      expect(activeEnv.computedStyleCalls.length).toBeGreaterThan(callsAfterRemove);
      expect(whisperBar.hidden).toBe(false);

      // [R136-2][P1] Case 3: Reparenting dialog into a DIFFERENT backdrop with identical className invalidates cache by node identity
      dlg.simulatedComputedDisplay = 'block';
      hud.update({
        ...snapWithEvent,
        dungeon: { ...snapWithEvent.dungeon, turn: snapWithEvent.dungeon.turn + 105 },
      });
      expect(whisperBar.hidden).toBe(true);
      const callsBeforeReparent = activeEnv.computedStyleCalls.length;
      const backdrop2 = activeEnv.doc.createElement('div');
      backdrop2.className = 'nc-codex-backdrop';
      backdrop2.simulatedComputedDisplay = 'none';
      backdrop2.appendChild(dlg);
      backdrop.remove();
      activeEnv.host.appendChild(backdrop2);
      hud.update({
        ...snapWithEvent,
        dungeon: { ...snapWithEvent.dungeon, turn: snapWithEvent.dungeon.turn + 106 },
      });
      expect(activeEnv.computedStyleCalls.length).toBeGreaterThan(callsBeforeReparent);
      expect(whisperBar.hidden, 'Reparenting into a display:none backdrop with same className must invalidate cache').toBe(false);

      // [R136-2][P1] Case 4: Attribute mutation (data-state="closed") & container className change both invalidate cache
      backdrop2.simulatedComputedDisplay = 'block';
      hud.update({
        ...snapWithEvent,
        dungeon: { ...snapWithEvent.dungeon, turn: snapWithEvent.dungeon.turn + 107 },
      });
      expect(whisperBar.hidden).toBe(true);
      const callsBeforeAttr = activeEnv.computedStyleCalls.length;
      dlg.setAttribute('data-state', 'closed');
      dlg.simulatedComputedDisplay = 'none';
      hud.update({
        ...snapWithEvent,
        dungeon: { ...snapWithEvent.dungeon, turn: snapWithEvent.dungeon.turn + 108 },
      });
      expect(activeEnv.computedStyleCalls.length).toBeGreaterThan(callsBeforeAttr);
      expect(whisperBar.hidden, 'Attribute mutation must invalidate steady dialog cache').toBe(false);

      dlg.simulatedComputedDisplay = 'block';
      hud.update({
        ...snapWithEvent,
        dungeon: { ...snapWithEvent.dungeon, turn: snapWithEvent.dungeon.turn + 109 },
      });
      expect(whisperBar.hidden).toBe(true);
      const callsBeforeHostClass = activeEnv.computedStyleCalls.length;
      activeEnv.host.className = 'nc-root-hide-dialogs';
      dlg.simulatedComputedDisplay = 'none';
      hud.update({
        ...snapWithEvent,
        dungeon: { ...snapWithEvent.dungeon, turn: snapWithEvent.dungeon.turn + 110 },
      });
      expect(activeEnv.computedStyleCalls.length).toBeGreaterThan(callsBeforeHostClass);
      expect(whisperBar.hidden, 'Host container class change must invalidate steady dialog cache').toBe(false);

      // Window resize also invalidates steady cache
      dlg.simulatedComputedDisplay = 'block';
      hud.update({
        ...snapWithEvent,
        dungeon: { ...snapWithEvent.dungeon, turn: snapWithEvent.dungeon.turn + 111 },
      });
      expect(whisperBar.hidden).toBe(true);
      const callsBeforeResize = activeEnv.computedStyleCalls.length;
      activeEnv.dispatchWindowResize();
      dlg.simulatedComputedDisplay = 'none';
      hud.update({
        ...snapWithEvent,
        dungeon: { ...snapWithEvent.dungeon, turn: snapWithEvent.dungeon.turn + 112 },
      });
      expect(activeEnv.computedStyleCalls.length).toBeGreaterThan(callsBeforeResize);
      expect(whisperBar.hidden).toBe(false);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 4. @mon-core [R135-Play-1][P2]: [B] #nc-pact-popover scroll cue, keyboard scrolling & 720p compact cadence
// =============================================================================

describe('[R69-B8O #4] @mon-core [R135-Play-1][P2]: [B] #nc-pact-popover 720p compact fit, ↓ 下滑更多 scroll cue & keyboard scroll', () => {
  it('shows ↓ 下滑更多 cue on overflow, scrolls via ArrowDown/PageDown/End/ArrowUp/PageUp/Home with repeat geom cache, resets on close, and compacts 720p CSS', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(snap);

      const pactPopover = activeEnv.host.findByClass('nc-pact-popover')!;
      const scrollCue = activeEnv.host.findByClass('nc-pact-pop-scroll-cue');
      expect(scrollCue, 'Missing .nc-pact-pop-scroll-cue inside #nc-pact-popover').not.toBeNull();
      expect(scrollCue!.hidden).toBe(true);

      // Simulate 720p overflow (scrollHeight=164 > clientHeight=124 -> maxScroll=40)
      pactPopover.scrollHeight = 164;
      pactPopover.clientHeight = 124;
      pactPopover.scrollTop = 0;

      // Open via [B]
      const evOpen = activeEnv.dispatchWindowKeyDown({ key: 'b', code: 'KeyB' });
      expect(evOpen.defaultPrevented).toBe(true);
      expect(pactPopover.hidden).toBe(false);
      activeEnv.flushAllRafs();

      expect(scrollCue!.hidden).toBe(false);
      expect(scrollCue!.textContent).toContain('↓');
      expect(scrollCue!.textContent).toContain('更多');
      expect(scrollCue!.classList.contains('nc-pact-pop-scroll-cue--reached')).toBe(false);

      // ArrowDown scrolls down & reaches bottom (164 - 124 = 40 <= lineStep 56) -> marks --reached
      const evDown = activeEnv.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      expect(evDown.defaultPrevented).toBe(true);
      expect(pactPopover.scrollTop).toBe(40);
      expect(scrollCue!.classList.contains('nc-pact-pop-scroll-cue--reached')).toBe(true);

      // Key-repeat on ArrowDown uses cached geometry (0 extra scrollHeight/clientHeight reads)
      const shBeforeRep = pactPopover.scrollHeightReads;
      const chBeforeRep = pactPopover.clientHeightReads;
      const evRep = activeEnv.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown', repeat: true });
      expect(evRep.defaultPrevented).toBe(true);
      expect(pactPopover.scrollHeightReads).toBe(shBeforeRep);
      expect(pactPopover.clientHeightReads).toBe(chBeforeRep);

      // Home / PageUp scrolls back to top -> clears --reached
      const evHome = activeEnv.dispatchWindowKeyDown({ key: 'Home', code: 'Home' });
      expect(evHome.defaultPrevented).toBe(true);
      expect(pactPopover.scrollTop).toBe(0);
      expect(scrollCue!.classList.contains('nc-pact-pop-scroll-cue--reached')).toBe(false);

      // End scrolls straight to maxScroll
      const evEnd = activeEnv.dispatchWindowKeyDown({ key: 'End', code: 'End' });
      expect(evEnd.defaultPrevented).toBe(true);
      expect(pactPopover.scrollTop).toBe(40);
      expect(scrollCue!.classList.contains('nc-pact-pop-scroll-cue--reached')).toBe(true);

      // Escape closes, resets scrollTop = 0, hides scrollCue
      activeEnv.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(pactPopover.hidden).toBe(true);
      expect(pactPopover.scrollTop).toBe(0);
      expect(scrollCue!.hidden).toBe(true);

      // @mon-core [AUD-10I-5][P2]: Non-overflowing [B] & [T] popovers MUST cache geometry on first keydown so 30-60Hz key-repeat incurs 0 extra reflow reads
      pactPopover.scrollHeight = 120;
      pactPopover.clientHeight = 124;
      pactPopover.scrollTop = 0;
      activeEnv.dispatchWindowKeyDown({ key: 'b', code: 'KeyB' });
      activeEnv.flushAllRafs();
      activeEnv.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      const pactShAfterFirst = pactPopover.scrollHeightReads;
      const pactChAfterFirst = pactPopover.clientHeightReads;
      for (let r = 0; r < 5; r += 1) {
        activeEnv.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown', repeat: true });
      }
      expect(pactPopover.scrollHeightReads, 'Non-overflowing [B] key-repeat must hit geom cache').toBe(pactShAfterFirst);
      expect(pactPopover.clientHeightReads).toBe(pactChAfterFirst);
      activeEnv.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });

      const targetPopover = activeEnv.host.findByClass('nc-target-popover')!;
      targetPopover.scrollHeight = 110;
      targetPopover.clientHeight = 124;
      targetPopover.scrollTop = 0;
      activeEnv.dispatchWindowKeyDown({ key: 't', code: 'KeyT' });
      activeEnv.flushAllRafs();
      activeEnv.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown' });
      const tgtShAfterFirst = targetPopover.scrollHeightReads;
      const tgtChAfterFirst = targetPopover.clientHeightReads;
      for (let r = 0; r < 5; r += 1) {
        activeEnv.dispatchWindowKeyDown({ key: 'ArrowDown', code: 'ArrowDown', repeat: true });
      }
      expect(targetPopover.scrollHeightReads, 'Non-overflowing [T] key-repeat must hit geom cache ([AUD-10I-5])').toBe(tgtShAfterFirst);
      expect(targetPopover.clientHeightReads).toBe(tgtChAfterFirst);
      activeEnv.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });

      // destroy() cleans up scroll listener on pactPopover
      expect(pactPopover.listenerCount('scroll')).toBeGreaterThan(0);
    } finally {
      const pactPopover = activeEnv.host.findByClass('nc-pact-popover')!;
      hud.destroy();
      expect(pactPopover.listenerCount('scroll')).toBe(0);
    }

    // CSS compact 720p cadence & [R136-3][P2] narrow-screen single-line pact head check
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const basePactTitle = extractAllExactRuleBlocks(css, '.nc-pact-pop-title').at(0) ?? '';
    expect(basePactTitle).toMatch(/white-space:\s*nowrap/);
    expect(basePactTitle).toMatch(/text-overflow:\s*ellipsis/);

    const narrow1220 = extractMediaBlocks(
      css,
      /@media\s+screen\s+and\s*\(\s*max-width:\s*1220px\s*\),\s*screen\s+and\s*\(\s*max-height:\s*680px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    const narrowPactHead = extractAllExactRuleBlocks(narrow1220, '.nc-pact-pop-head').at(-1) ?? '';
    const narrowPactTitle = extractAllExactRuleBlocks(narrow1220, '.nc-pact-pop-title').at(-1) ?? '';
    const narrowPactMeta = extractAllExactRuleBlocks(narrow1220, '.nc-pact-pop-meta').at(-1) ?? '';
    expect(narrowPactHead).toMatch(/gap:\s*2px/);
    expect(narrowPactTitle).toMatch(/font-size:\s*12px/);
    expect(narrowPactMeta).toMatch(/gap:\s*4px/);

    const blocks780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    const pact780 = extractAllExactRuleBlocks(blocks780, '.nc-pact-popover').at(-1) ?? '';
    expect(pact780).toMatch(/max-height:\s*132px/);
    expect(pact780).toMatch(/padding:\s*4px\s+8px/);
    expect(pact780).toMatch(/gap:\s*3px/);
    const pactBody780 = extractAllExactRuleBlocks(blocks780, '.nc-pact-pop-body').at(-1) ?? '';
    expect(pactBody780).toMatch(/gap:\s*2px/);
  });
});

// =============================================================================
// 5. Hard Redlines
// =============================================================================

describe('[R69-B8O #5] Strict source & CSS redlines', () => {
  it('enforces balanced CSS braces, 780px < 660px cascade, zero forbidden directives/innerHTML/Math.random/100vh/blur/#000/#FFF/star-glyph', () => {
    for (const f of ['src/ui/shrineOfferModal.ts', 'src/render/intentPlate.ts', 'src/ui/hud.ts']) {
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
