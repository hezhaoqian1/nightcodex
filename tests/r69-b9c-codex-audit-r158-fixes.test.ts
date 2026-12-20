/**
 * R69-B9C Audit R158 Red-Team Closure Tests (RED -> GREEN):
 * Reproduces and locks all Codex & CSS findings from Strict 5-Class Audit R158:
 * - [R158-#2/#3 Codex]: revoked Proxy / throwing getters on open()/update()/prewarm() fail closed
 *   with 0 uncaught throws & clean rollback; sparse 5e6 entries/affixes/skills/floors complete < 50ms.
 * - [R158-#5a]: Locate Target (`onGuideLocateClick`) to deep index 60 keeps target card scrolled into
 *   view after all preceding cards (`beforeNode === targetCard`) finish rAF hydration (no off-screen jump).
 * - [R158-#5b]: `Tab` / `Shift+Tab` focus trap flushes pending hydration cards so all 84 cards are reachable.
 * - [R158-#5c]: `readGridHasMoreBelow()` avoids phantom scroll-cue flash on a 25-card list that fits
 *   within the viewport (`scrollHeight === clientHeight === 400`, 0 extra rows).
 * - [R158-#6]: `.nc-codex-section--undiscovered:not(.nc-codex-section--collapsed)` gives >= 4px
 *   padding/negative-margin clearance inside its `content-visibility: auto` paint boundary so 4px
 *   `:focus-visible` outlines never clip; `.nc-codex-card` omits redundant `paint` containment.
 * - [R158-#8]: Composited `#0B0F1A` alpha across `::before` + `::after` + `.nc-codex-grid-scroll-cue`
 *   is strictly monotonic non-decreasing from `bottom: 46px` down to `bottom: 0px` (0 bright-sliver seam).
 * - [R158-#9]: `update(null)` immediately clears pending hydration tasks & prevents stale retention even
 *   when called while already closed.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { mountCodexModal } from '../src/ui/codexModal';
import type { CodexEntryView, CodexView } from '../src/ui/viewModel';

type Listener = (ev?: Record<string, unknown>) => void;

class FakeClassList {
  private readonly el: FakeElement;
  constructor(el: FakeElement) {
    this.el = el;
  }
  private tokens(): string[] {
    return this.el.className
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  private write(list: string[]): void {
    this.el.className = list.join(' ');
  }
  add(...names: string[]): void {
    const set = new Set(this.tokens());
    for (const n of names) if (n) set.add(n);
    this.write([...set]);
  }
  remove(...names: string[]): void {
    const rm = new Set(names);
    this.write(this.tokens().filter((t) => !rm.has(t)));
  }
  contains(name: string): boolean {
    return this.tokens().includes(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const has = this.contains(name);
    const next = force ?? !has;
    if (next && !has) this.add(name);
    else if (!next && has) this.remove(name);
    return next;
  }
}

class FakeFragment {
  public readonly nodeType = 11;
  public readonly children: FakeElement[] = [];

  appendChild(child: FakeElement): FakeElement {
    if (child.parentNode && child.parentNode !== this && 'removeChild' in child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    child.parentElement = null;
    this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
    }
    return child;
  }
}

class FakeElement {
  public readonly nodeType = 1;
  public readonly tagName: string;
  public readonly ownerDocument: FakeDocument;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public title = '';
  public type = '';
  public value = '';
  public width: number;
  public height: number;
  public scrollHeight = 0;
  public clientHeight = 0;
  public clientWidth = 0;
  public scrollTop = 0;
  public isConnected = true;
  public parentNode: FakeElement | FakeFragment | null = null;
  public parentElement: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly classList: FakeClassList;
  public rect: DOMRect | null = null;
  public scrollIntoViewCalls = 0;
  public lastScrollIntoViewDomIndex = -1;
  private readonly listeners = new Map<string, Listener[]>();
  private _text = '';

  constructor(tagName: string, ownerDocument: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.width = this.tagName === 'CANVAS' ? 300 : 0;
    this.height = this.tagName === 'CANVAS' ? 150 : 0;
    this.classList = new FakeClassList(this);
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this._text = val ?? '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }

  appendChild(child: FakeElement | FakeFragment): FakeElement | FakeFragment {
    if (child instanceof FakeFragment) {
      const moved = [...child.children];
      child.children.length = 0;
      for (const node of moved) {
        node.parentNode = null;
        this.appendChild(node);
      }
      return child;
    }
    if (child.parentNode && 'removeChild' in child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    child.parentElement = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }

  insertBefore(child: FakeElement | FakeFragment, ref: FakeElement | null): FakeElement | FakeFragment {
    if (child instanceof FakeFragment) {
      const moved = [...child.children];
      child.children.length = 0;
      for (const node of moved) {
        node.parentNode = null;
        this.insertBefore(node, ref);
      }
      return child;
    }
    if (child.parentNode && 'removeChild' in child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    child.parentElement = this;
    child.isConnected = this.isConnected;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, child);
    else this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      child.isConnected = false;
    }
    return child;
  }

  replaceChildren(...nodes: Array<FakeElement | FakeFragment>): void {
    this._text = '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  remove(): void {
    if (this.parentNode && 'removeChild' in this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? this.attributes.get(name)! : null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  getAttributeNames(): string[] {
    return [...this.attributes.keys()];
  }

  contains(other: unknown): boolean {
    let cur = other as FakeElement | FakeFragment | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur instanceof FakeElement ? cur.parentNode : null;
    }
    return false;
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatchEvent(ev: Record<string, unknown>): void {
    const type = String(ev.type);
    let cur: FakeElement | null = this;
    const payload = {
      target: ev.target ?? this,
      preventDefault() {},
      stopPropagation() {},
      ...ev,
    };
    while (cur) {
      const list = [...(cur.listeners.get(type) ?? [])];
      for (const fn of list) fn(payload);
      cur = cur.parentElement;
    }
  }

  click(): void {
    this.dispatchEvent({ type: 'click', target: this });
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  scrollIntoView(): void {
    this.scrollIntoViewCalls += 1;
    const allCards = this.ownerDocument.body.findAllByClass('nc-codex-card');
    this.lastScrollIntoViewDomIndex = allCards.indexOf(this);
  }

  getBoundingClientRect(): DOMRect {
    if (this.rect !== null) return this.rect;
    return {
      top: 0,
      bottom: 0,
      left: 0,
      right: 0,
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
  }

  getContext(): Record<string, unknown> {
    return {
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
      fillText() {},
      strokeText() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      translate() {},
      rotate() {},
      scale() {},
      clip() {},
      setLineDash() {},
      createLinearGradient() {
        return { addColorStop() {} };
      },
      createRadialGradient() {
        return { addColorStop() {} };
      },
      measureText() {
        return { width: 10 };
      },
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    };
  }

  findAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    for (const c of this.children) {
      if (pred(c)) out.push(c);
      c.findAll(pred, out);
    }
    return out;
  }

  findByClass(cls: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(cls))[0] ?? null;
  }

  findAllByClass(cls: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(cls));
  }

  querySelectorAll(selector: string): FakeElement[] {
    const parts = selector
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    return this.findAll((el) =>
      parts.some((p) => {
        if (p.includes('button') && el.tagName === 'BUTTON' && !el.disabled) return true;
        if (p.includes('input') && el.tagName === 'INPUT' && !el.disabled) return true;
        if (p.startsWith('.')) return el.classList.contains(p.slice(1));
        return el.tagName === p.toUpperCase();
      }),
    );
  }
}

class FakeDocument {
  public readonly body: FakeElement;
  public readonly documentElement: FakeElement;
  public activeElement: FakeElement | null = null;

  constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  createDocumentFragment(): FakeFragment {
    return new FakeFragment();
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.body.querySelectorAll(selector);
  }
}

interface FakeEnv {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly flushOneRaf: () => boolean;
  readonly flushAllRafs: (maxTicks?: number) => number;
  readonly dispatchKeyDown: (
    key: string,
    opts?: { readonly shiftKey?: boolean; readonly code?: string },
  ) => { readonly defaultPrevented: boolean };
  readonly restore: () => void;
}

function installFakeEnv(): FakeEnv {
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  const g = globalThis as Record<string, unknown>;
  const origDoc = g.document;
  const origWin = g.window;
  const origDpr = g.devicePixelRatio;
  const origHtmlElement = g.HTMLElement;

  let nextRafId = 1;
  const pendingRafs = new Map<number, FrameRequestCallback>();
  const winListeners = new Map<string, Listener[]>();

  const fakeWin = {
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    requestAnimationFrame(cb: FrameRequestCallback): number {
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      pendingRafs.delete(id);
    },
    addEventListener(type: string, fn: Listener): void {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: Listener): void {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    getComputedStyle(): Record<string, string> {
      return { display: 'block', visibility: 'visible', paddingBottom: '12px' };
    },
  };

  g.document = doc;
  g.window = fakeWin;
  g.devicePixelRatio = 1;
  g.HTMLElement = FakeElement;

  const flushOneRaf = (): boolean => {
    const entries = [...pendingRafs.entries()];
    if (entries.length === 0) return false;
    pendingRafs.clear();
    for (const [, cb] of entries) cb(performance.now());
    return true;
  };

  const flushAllRafs = (maxTicks = 40): number => {
    let ticks = 0;
    while (ticks < maxTicks && flushOneRaf()) ticks += 1;
    return ticks;
  };

  const dispatchKeyDown = (
    key: string,
    opts?: { readonly shiftKey?: boolean; readonly code?: string },
  ): { readonly defaultPrevented: boolean } => {
    let defaultPrevented = false;
    const ev = {
      type: 'keydown',
      key,
      code: opts?.code ?? key,
      shiftKey: Boolean(opts?.shiftKey),
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      target: doc.activeElement ?? doc.body,
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {},
    };
    const list = [...(winListeners.get('keydown') ?? [])];
    for (const fn of list) fn(ev);
    return { defaultPrevented };
  };

  return {
    doc,
    host,
    pendingRafs,
    flushOneRaf,
    flushAllRafs,
    dispatchKeyDown,
    restore() {
      g.document = origDoc;
      g.window = origWin;
      g.devicePixelRatio = origDpr;
      g.HTMLElement = origHtmlElement;
    },
  };
}

function buildCodexView(count: number, nextTargetIndex = 0): CodexView {
  const entries: CodexEntryView[] = CONTENT_PACK.species.slice(0, count).map((sp, idx) => ({
    speciesId: sp.id,
    name: sp.name,
    clan: sp.clan,
    element: sp.element,
    rarity: sp.rarity,
    discovered: idx < 3,
    boundCount: idx < 2 ? 1 : 0,
    habitatLabel: `第 ${Math.min(5, Math.floor(idx / 17) + 1)} 层`,
    floors: [Math.min(5, Math.floor(idx / 17) + 1)],
    minFloor: Math.min(5, Math.floor(idx / 17) + 1),
    signatureAffixes: [],
    baseStats: { maxHp: 80, atk: 20, def: 12, spd: 14 },
    skills: [],
    bondHint: '测试契约提示',
    lore: '测试夜兽志',
    playstyleTip: '测试机制说明',
    weaknessNote: '测试弱点说明',
  }));
  const target = entries[Math.min(nextTargetIndex, entries.length - 1)]!;
  return {
    totalSpecies: entries.length,
    discoveredCount: Math.min(3, entries.length),
    boundSpeciesCount: Math.min(2, entries.length),
    completionPct: Math.round((Math.min(2, entries.length) / Math.max(1, entries.length)) * 100),
    globalBonusSummary: '测试加成',
    nextTarget: {
      speciesId: target.speciesId,
      floorLabel: target.habitatLabel ?? '第 1 层',
      summary: '定位目标',
    },
    entries,
  };
}

function readStylesCss(): string {
  return fs
    .readFileSync(path.resolve(process.cwd(), 'src/ui/styles.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractExactRuleBlocks(css: string, selector: string): string[] {
  const out: string[] = [];
  const re = /([^{}@]+)\{([^{}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const selectors = m[1]!
      .split(',')
      .map((s) => s.trim().replace(/\s+/g, ' '));
    if (selectors.includes(selector.replace(/\s+/g, ' '))) {
      out.push(m[2]!);
    }
  }
  return out;
}

interface AlphaStop {
  readonly pct: number;
  readonly alpha: number;
}

function parseLinearGradientAlphaStops(block: string): AlphaStop[] {
  const m = /linear-gradient\(([\s\S]*?)\)\s*;/i.exec(block);
  if (!m) return [];
  const stops: AlphaStop[] = [];
  for (const s of m[1]!.matchAll(/rgba\(\s*11\s*,\s*15\s*,\s*26\s*,\s*([0-9.]+)\s*\)\s*([0-9.]+)%/g)) {
    stops.push({ alpha: Number.parseFloat(s[1]!), pct: Number.parseFloat(s[2]!) });
  }
  return stops;
}

function sampleGradientAlpha(stops: readonly AlphaStop[], pct: number): number {
  if (stops.length === 0) return 0;
  if (pct <= stops[0]!.pct) return stops[0]!.alpha;
  for (let i = 1; i < stops.length; i += 1) {
    const prev = stops[i - 1]!;
    const cur = stops[i]!;
    if (pct <= cur.pct) {
      const span = cur.pct - prev.pct;
      if (span <= 0) return cur.alpha;
      const t = (pct - prev.pct) / span;
      return prev.alpha + (cur.alpha - prev.alpha) * t;
    }
  }
  return stops[stops.length - 1]!.alpha;
}

let activeEnv: FakeEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

describe('[R69-B9C Audit R158] Codex & CSS adversarial findings closure', () => {
  it('[R158-#2/#3 Codex] fails closed on revoked Proxy & throwing getters across open/update/prewarm and bounds sparse 5e6 arrays', () => {
    activeEnv = installFakeEnv();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const rev = Proxy.revocable({} as CodexView, {});
      rev.revoke();

      expect(() => modal.open(rev.proxy)).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(() => modal.prewarm(rev.proxy)).not.toThrow();
      expect(() => modal.update(rev.proxy)).not.toThrow();

      // Open valid codex, then pass revoked proxy to update() -> closes cleanly without throwing
      const valid = buildCodexView(6);
      modal.open(valid);
      expect(modal.isOpen()).toBe(true);
      expect(() => modal.update(rev.proxy)).not.toThrow();
      expect(modal.isOpen()).toBe(false);

      // Sparse 5e6 entries / signatureAffixes / skills / floors must complete in < 50ms
      const sparseEntries = new Array(5_000_000) as CodexEntryView[];
      const sparseAffixes = new Array(5_000_000);
      const sparseSkills = new Array(5_000_000);
      const sparseFloors = new Array(5_000_000);
      sparseEntries[0] = {
        ...valid.entries[0]!,
        signatureAffixes: sparseAffixes as unknown as CodexEntryView['signatureAffixes'],
        skills: sparseSkills as unknown as CodexEntryView['skills'],
        floors: sparseFloors as unknown as CodexEntryView['floors'],
      };
      const hostileCodex: CodexView = {
        ...valid,
        entries: sparseEntries,
      };
      const t0 = performance.now();
      expect(() => modal.open(hostileCodex)).not.toThrow();
      activeEnv.flushAllRafs();
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs).toBeLessThan(50);
      expect(modal.isOpen()).toBe(true);
    } finally {
      modal.destroy();
    }
  });

  it('[R158-#5a] Locate Target to deep index 60 re-aligns targetCard into view once preceding hydration cards finish inserting', () => {
    activeEnv = installFakeEnv();
    const codex84 = buildCodexView(84, 60);
    const targetSpeciesId = codex84.entries[60]!.speciesId;
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modal.open(codex84);
      const locateBtn = activeEnv.host.findByClass('nc-btn--amber')!;
      locateBtn.click();

      const targetCard = activeEnv.host
        .findAllByClass('nc-codex-card')
        .find((c) => c.dataset.speciesId === targetSpeciesId)!;
      expect(targetCard).toBeDefined();
      expect(targetCard.scrollIntoViewCalls).toBe(1);

      // Flush hydration: 37 preceding cards get inserted before targetCard, shifting DOM index 23 -> 60.
      // Modal must re-scroll targetCard so its last scrollIntoView occurred at its final DOM index 60!
      activeEnv.flushAllRafs();
      const allCards = activeEnv.host.findAllByClass('nc-codex-card');
      const finalIdx = allCards.indexOf(targetCard);
      expect(finalIdx).toBe(60);
      expect(
        targetCard.lastScrollIntoViewDomIndex,
        'targetCard must be re-scrolled into view after preceding cards finish inserting',
      ).toBe(finalIdx);
    } finally {
      modal.destroy();
    }
  });

  it('[R158-#5b] Shift+Tab / Tab focus trap flushes pending hydration cards so all 84 cards are reachable immediately', () => {
    activeEnv = installFakeEnv();
    const codex84 = buildCodexView(84);
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modal.open(codex84);
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(24);

      // Pressing Shift+Tab on cold open must flush hydration so focus wraps to the true last focusable
      // rather than skipping 60 unhydrated cards.
      const res = activeEnv.dispatchKeyDown('Tab', { shiftKey: true, code: 'Tab' });
      expect(res.defaultPrevented).toBe(true);
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(84);
    } finally {
      modal.destroy();
    }
  });

  it('[R158-#5c] readGridHasMoreBelow avoids phantom scroll-cue flash on a short pending list that fits inside the viewport', () => {
    activeEnv = installFakeEnv();
    const codex31 = buildCodexView(31);
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const gridWrap = activeEnv.host.findByClass('nc-codex-grid-wrap')!;
      const gridPane = activeEnv.host.findByClass('nc-codex-grid-pane')!;
      const gridContainer = gridPane.children[0]!;
      const gridCue = activeEnv.host.findByClass('nc-codex-grid-scroll-cue')!;
      gridPane.clientHeight = 1400;
      gridPane.scrollHeight = 1400;
      gridPane.scrollTop = 0;
      gridPane.rect = { top: 0, bottom: 1400, left: 0, right: 900, width: 900, height: 1400, x: 0, y: 0, toJSON: () => ({}) };
      gridContainer.rect = { top: 12, bottom: 1110, left: 0, right: 860, width: 860, height: 1098, x: 0, y: 12, toJSON: () => ({}) };

      modal.open(codex31);
      // Frame 1 hydrates 24 -> 30 cards (1 card still pending) and runs coalesced scroll sync.
      // Card #31 adds at most 1 row (183px): 1110 + 183 = 1293 <= 1400 -> fits cleanly without flashing cue!
      activeEnv.flushOneRaf();
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(30);
      expect(gridWrap.classList.contains('nc-codex-grid-wrap--has-more-below')).toBe(false);
      expect(gridCue.hidden).toBe(true);

      // Flush final card #31 -> stays false
      activeEnv.flushAllRafs();
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(31);
      expect(gridWrap.classList.contains('nc-codex-grid-wrap--has-more-below')).toBe(false);
      expect(gridCue.hidden).toBe(true);
    } finally {
      modal.destroy();
    }
  });

  it('[R158-#6] .nc-codex-section--undiscovered clears 4px :focus-visible outline inside content-visibility paint boundary & .nc-codex-card drops redundant paint', () => {
    const css = readStylesCss();
    const undiscRule = extractExactRuleBlocks(
      css,
      '.nc-codex-section--undiscovered:not(.nc-codex-section--collapsed)',
    ).join('\n');
    expect(undiscRule).toMatch(/content-visibility:\s*auto/);
    expect(undiscRule).toMatch(/padding:\s*4px\b/);
    expect(undiscRule).toMatch(/margin:\s*-4px\b/);

    const cardRule = extractExactRuleBlocks(css, '.nc-codex-card').join('\n');
    expect(cardRule).toMatch(/contain:\s*layout\s+style\s*;/);
    expect(cardRule).not.toMatch(/contain:\s*layout\s+style\s+paint/);
  });

  it('[R158-#8] composited #0B0F1A alpha across ::before + ::after + .nc-codex-grid-scroll-cue is strictly monotonic (0 seam drop at bottom: 23px)', () => {
    const css = readStylesCss();
    const beforeBlock = extractExactRuleBlocks(css, '.nc-codex-grid-wrap::before').join('\n');
    const afterBlock = extractExactRuleBlocks(css, '.nc-codex-grid-wrap::after').join('\n');
    const cueActiveBlock = extractExactRuleBlocks(
      css,
      '.nc-codex-modal .nc-codex-grid-wrap.nc-codex-grid-wrap--has-more-below > .nc-codex-grid-scroll-cue',
    ).join('\n');

    const beforeStops = parseLinearGradientAlphaStops(beforeBlock);
    const afterStops = parseLinearGradientAlphaStops(afterBlock);
    const cueStops = parseLinearGradientAlphaStops(cueActiveBlock);
    expect(beforeStops.length).toBeGreaterThanOrEqual(3);
    expect(afterStops.length).toBeGreaterThanOrEqual(2);
    expect(cueStops.length).toBeGreaterThanOrEqual(3);

    let prevAlpha = 0;
    let maxDrop = 0;
    // Sample every 1px from bottom=46px down to bottom=0px
    for (let y = 46; y >= 0; y -= 1) {
      const aBefore =
        y >= 24 && y <= 46 ? sampleGradientAlpha(beforeStops, ((46 - y) / 22) * 100) : 0;
      const aAfter = y >= 0 && y <= 28 ? sampleGradientAlpha(afterStops, ((28 - y) / 28) * 100) : 0;
      const aCue = y >= 0 && y <= 42 ? sampleGradientAlpha(cueStops, ((42 - y) / 42) * 100) : 0;
      const combined = 1 - (1 - aBefore) * (1 - aAfter) * (1 - aCue);
      const drop = prevAlpha - combined;
      if (drop > maxDrop) maxDrop = drop;
      prevAlpha = combined;
    }
    expect(maxDrop, 'Composited bottom veil alpha must be strictly non-decreasing (0 bright-sliver seam)').toBeLessThanOrEqual(
      0.001,
    );
  });

  it('[R158-#9] update(null) immediately cancels pending hydration tasks even when modal is already closed', () => {
    activeEnv = installFakeEnv();
    const codex84 = buildCodexView(84);
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      // Open mid-hydration (24 mounted, 60 pending), close (pauses hydration without clearing),
      // then call update(null) while closed -> must clear pending hydration so reopening does NOT resume stale tasks!
      modal.open(codex84);
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(24);
      modal.close();
      expect(activeEnv.pendingRafs.size).toBe(0);

      modal.update(null as unknown as CodexView);
      // Even if a fresh small codex (6 cards) is then opened, stale 60 pending tasks must NOT appear!
      const codex6 = buildCodexView(6);
      modal.open(codex6);
      activeEnv.flushAllRafs();
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(6);

      // Also check source-level guarantee: update() null-branch calls cancelPortraitBatchRaf(true)
      const src = fs.readFileSync(
        path.resolve(process.cwd(), 'src/ui/codexModal.ts'),
        'utf8',
      );
      const updateIdx = src.indexOf('function update(');
      expect(updateIdx).toBeGreaterThan(-1);
      const updateHead = src.slice(updateIdx, updateIdx + 450);
      expect(updateHead).toContain('cancelPortraitBatchRaf(true)');
    } finally {
      modal.destroy();
    }
  });

  it('[R158-P49-1] multi-section Locate Target re-scrolls targetCard when cards hydrate into earlier sections above it', () => {
    activeEnv = installFakeEnv();
    // 10 bound (Section 1) + 30 seen (Section 2) + 44 undiscovered (Section 3) = 84 entries
    const base = buildCodexView(84, 40);
    const entries: CodexEntryView[] = base.entries.map((e, idx) => ({
      ...e,
      boundCount: idx < 10 ? 1 : 0,
      discovered: idx < 40,
    }));
    const targetSpeciesId = entries[40]!.speciesId;
    const multiSecCodex: CodexView = {
      ...base,
      boundSpeciesCount: 10,
      discoveredCount: 40,
      nextTarget: {
        speciesId: targetSpeciesId,
        floorLabel: entries[40]!.habitatLabel ?? '第 3 层',
        summary: '定位跨区目标',
      },
      entries,
    };

    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modal.open(multiSecCodex);
      const locateBtn = activeEnv.host.findByClass('nc-btn--amber')!;
      locateBtn.click();

      const targetCard = activeEnv.host
        .findAllByClass('nc-codex-card')
        .find((c) => c.dataset.speciesId === targetSpeciesId)!;
      expect(targetCard).toBeDefined();
      expect(targetCard.scrollIntoViewCalls).toBe(1);

      // Flush hydration: 17 cards hydrate into Section 2 ABOVE Section 3 (beforeNode: null),
      // pushing targetCard from global DOM index 23 -> 40. Modal must re-scroll targetCard!
      activeEnv.flushAllRafs();
      const allCards = activeEnv.host.findAllByClass('nc-codex-card');
      const finalIdx = allCards.indexOf(targetCard);
      expect(finalIdx).toBe(40);
      expect(targetCard.scrollIntoViewCalls).toBeGreaterThanOrEqual(2);
      expect(targetCard.lastScrollIntoViewDomIndex).toBe(finalIdx);
    } finally {
      modal.destroy();
    }
  });

  it('[R158-P49-2] normalizeCodexSnapshot validates numeric & enum fields at runtime against Symbol, revoked Proxy, and throwing toString()', () => {
    activeEnv = installFakeEnv();
    const valid = buildCodexView(4);
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const rev = Proxy.revocable({}, {});
      rev.revoke();
      const throwingToString = {
        toString(): string {
          throw new Error('boom');
        },
      };

      const hostileCases: unknown[] = [
        { ...valid, totalSpecies: Symbol('x') },
        { ...valid, totalSpecies: rev.proxy },
        { ...valid, discoveredCount: Symbol('d'), boundSpeciesCount: rev.proxy, completionPct: throwingToString },
        {
          ...valid,
          entries: [
            {
              ...valid.entries[0]!,
              clan: Symbol('c'),
              element: rev.proxy,
              rarity: rev.proxy,
              boundCount: throwingToString,
              baseStats: {
                maxHp: Symbol('hp'),
                atk: rev.proxy,
                def: throwingToString,
                spd: Number.NaN,
              },
            },
          ],
        },
      ];

      for (const hostile of hostileCases) {
        expect(() => modal.open(hostile as CodexView)).not.toThrow();
        expect(() => modal.update(hostile as CodexView)).not.toThrow();
        modal.close();
        expect(() => modal.prewarm(hostile as CodexView)).not.toThrow();
        activeEnv.flushAllRafs();
      }
    } finally {
      modal.destroy();
    }
  });
});
