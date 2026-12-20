/**
 * R69-B8G — Strict RED -> GREEN Regression Suite:
 * 1. `@mon-core [R124-Play-2][P1]` + `[R125-Play-1][P1]`:
 *    - Frame-sliced non-blocking `codexModal.prewarm(codex)` using `DocumentFragment` + `<= 10`-card
 *      rAF batches while `backdrop.hidden === true`, zero focus steal, zero live-tree `scrollTop` FSL,
 *      safe mid-prewarm `open()` preemption (`84/84` zero missing / zero duplicates), idempotency,
 *      signature switch cancellation, `releaseClosedCache()` / `destroy()` teardown, and clean exception
 *      rollback without wedging.
 *    - Low-priority idle prewarm wiring in `ExploreScene.ts` (`setTimeout(..., 450)` + `requestIdleCallback`
 *      when available, explore/basecamp only, skipped in battle, cleaned up on shutdown/destroy).
 *    - `.nc-codex-section { contain: layout style; }` + `.nc-codex-section--undiscovered`
 *      `content-visibility: auto; contain-intrinsic-size: auto 700px auto 1200px;` to prevent first
 *      unhide + `focus()` forced style/layout over 81 offscreen undiscovered cards.
 * 2. `16781 R125 Top-2 [P2]`:
 *    - 720p `.nc-detail-section--skills + .nc-detail-section--lore` effective `margin-top: 28px` +
 *      52px detail curtain opaque inflection raised to `30%..100% rgba(11, 15, 26, 0.99)` (preserving
 *      R69-B8E `0.98` baseline).
 *    - `syncDetailScrollCue()` deducts opaque solid bottom band (`DETAIL_ACTIVE_SOLID_VEIL_PX = 26`,
 *      preserving `DETAIL_ACTIVE_VEIL_HEIGHT_PX = 52`), eliminating 1080p false `↓ 下滑查看更多技能`.
 * 3. `16781 R125 Top-3 [P2]`:
 *    - Left 5-column Codex grid wrapper `.nc-codex-grid-wrap` with `28px` dark-feathered bottom veil
 *      (`pointer-events: none`, BaseCamp-unified `#0B0F1A` gradient), toggled via
 *      `.nc-codex-grid-wrap--has-more-below` only when scrollable and not at bottom (zero extra FSL).
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { mountCodexModal, type CodexModalController } from '../src/ui/codexModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { CodexEntryView, CodexView } from '../src/ui/viewModel';

// =============================================================================
// Fake DOM Harness with DocumentFragment, Canvas Draw Counting, rAF & Idle APIs
// =============================================================================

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
    if (child.parentNode && child.parentNode !== this) {
      if ('removeChild' in child.parentNode) {
        child.parentNode.removeChild(child);
      }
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
  public scrollHeight = 400;
  public clientHeight = 300;
  public isConnected = true;
  public parentNode: FakeElement | FakeFragment | null = null;
  public parentElement: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly classList: FakeClassList;
  public rect: DOMRect | null = null;
  public drawCalls = 0;
  private readonly listeners = new Map<string, Listener[]>();
  private _text = '';
  private _scrollTop = 0;

  constructor(tagName: string, ownerDocument: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.width = this.tagName === 'CANVAS' ? 300 : 0;
    this.height = this.tagName === 'CANVAS' ? 150 : 0;
    this.classList = new FakeClassList(this);
  }

  get scrollTop(): number {
    return this._scrollTop;
  }

  set scrollTop(v: number) {
    this._scrollTop = v;
    this.ownerDocument.onScrollTopWrite?.(this, v);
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
    this.ownerDocument.onDomWrite?.(this, 'appendChild');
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

  insertBefore(child: FakeElement, ref: FakeElement | null): FakeElement {
    this.ownerDocument.onDomWrite?.(this, 'insertBefore');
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
    this.ownerDocument.onDomWrite?.(this, 'replaceChildren');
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

  hasAttribute(name: string): boolean {
    return this.attributes.has(name) || (name === 'hidden' && this.hidden);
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
    const list = [...(this.listeners.get(String(ev.type)) ?? [])];
    for (const fn of list) fn({ target: this, preventDefault() {}, stopPropagation() {}, ...ev });
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  getContext(_kind: string): Record<string, unknown> {
    const bump = (): void => {
      this.drawCalls += 1;
    };
    return {
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc: bump,
      ellipse: bump,
      rect: bump,
      fill: bump,
      stroke: bump,
      fillRect: bump,
      strokeRect: bump,
      fillText: bump,
      strokeText: bump,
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
    };
  }

  getBoundingClientRect(): DOMRect {
    if (this.rect !== null) return this.rect;
    return {
      left: 0,
      top: 0,
      right: 120,
      bottom: 40,
      width: 120,
      height: 40,
      x: 0,
      y: 0,
      toJSON() {
        return {};
      },
    };
  }

  matches(selector: string): boolean {
    const trimmed = selector.trim();
    if (trimmed === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (trimmed === '[hidden]') return this.hidden;
    if (trimmed.startsWith('.')) return this.classList.contains(trimmed.slice(1));
    return this.tagName === trimmed.toUpperCase();
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const c of node.children) {
        if (c.matches(selector)) out.push(c);
        visit(c);
      }
    };
    visit(this);
    return out;
  }

  findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }

  findAllByClass(cls: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (node.classList.contains(cls)) out.push(node);
      for (const c of node.children) visit(c);
    };
    visit(this);
    return out;
  }

  countSubtreeNodes(): number {
    let total = 1;
    for (const c of this.children) total += c.countSubtreeNodes();
    return total;
  }
}

class FakeDocument {
  public readonly nodeType = 9;
  public readonly documentElement: FakeElement;
  public readonly body: FakeElement;
  public activeElement: FakeElement | null = null;
  public hidden = false;
  public visibilityState = 'visible';
  public createElementCalls = 0;
  public createFragmentCalls = 0;
  public readonly createdCanvases: FakeElement[] = [];
  public onCreateElement: ((tag: string) => void) | null = null;
  public onDomWrite: ((el: FakeElement, op: string) => void) | null = null;
  public onScrollTopWrite: ((el: FakeElement, val: number) => void) | null = null;
  private readonly listeners = new Map<string, Listener[]>();

  constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string): FakeElement {
    this.createElementCalls += 1;
    this.onCreateElement?.(tag);
    const el = new FakeElement(tag, this);
    if (tag.toLowerCase() === 'canvas') {
      this.createdCanvases.push(el);
    }
    return el;
  }

  createDocumentFragment(): FakeFragment {
    this.createFragmentCalls += 1;
    return new FakeFragment();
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

  querySelectorAll(selector: string): FakeElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

interface InstalledEnv {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly pendingIdleCallbacks: Map<number, () => void>;
  readonly cancelIdleCalls: number[];
  readonly flushOneRaf: () => number;
  readonly flushAllRafs: (maxFrames?: number) => number;
  readonly flushIdleCallbacks: () => number;
  readonly restore: () => void;
}

const GLOBAL_KEYS = ['document', 'window', 'Node', 'Element', 'HTMLElement', 'HTMLButtonElement'] as const;

function installFakeEnv(opts?: {
  readonly innerWidth?: number;
  readonly innerHeight?: number;
  readonly withIdleCallback?: boolean;
  readonly locationSearch?: string;
}): InstalledEnv {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of GLOBAL_KEYS) prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));

  const doc = new FakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const winListeners = new Map<string, Listener[]>();
  const pendingRafs = new Map<number, FrameRequestCallback>();
  const pendingIdleCallbacks = new Map<number, () => void>();
  const cancelIdleCalls: number[] = [];
  let nextRafId = 1;
  let nextIdleId = 1;

  const fakeWin: Record<string, unknown> = {
    document: doc,
    location: { search: opts?.locationSearch ?? '', href: `http://localhost/${opts?.locationSearch ?? ''}` },
    innerWidth: opts?.innerWidth ?? 1280,
    innerHeight: opts?.innerHeight ?? 720,
    devicePixelRatio: 1,
    addEventListener(type: string, fn: Listener) {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: Listener) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    requestAnimationFrame(cb: FrameRequestCallback): number {
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      pendingRafs.delete(id);
    },
    getComputedStyle(el: unknown): CSSStyleDeclaration {
      const fakeEl = el as FakeElement | null;
      return {
        display: fakeEl?.style.display || 'block',
        visibility: fakeEl?.style.visibility || 'visible',
        position: fakeEl?.style.position || 'fixed',
        zIndex: fakeEl?.style.zIndex || 'auto',
        paddingBottom: fakeEl?.style.paddingBottom || '',
      } as CSSStyleDeclaration;
    },
    matchMedia() {
      return { matches: false, addEventListener() {}, removeEventListener() {} };
    },
    history: { replaceState() {} },
  };

  if (opts?.withIdleCallback !== false) {
    fakeWin.requestIdleCallback = (cb: () => void): number => {
      const id = nextIdleId++;
      pendingIdleCallbacks.set(id, cb);
      return id;
    };
    fakeWin.cancelIdleCallback = (id: number): void => {
      cancelIdleCalls.push(id);
      pendingIdleCallbacks.delete(id);
    };
  }

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });

  return {
    doc,
    host,
    pendingRafs,
    pendingIdleCallbacks,
    cancelIdleCalls,
    flushOneRaf(): number {
      const batch = [...pendingRafs.entries()];
      pendingRafs.clear();
      for (const [, cb] of batch) cb(16);
      return batch.length;
    },
    flushAllRafs(maxFrames = 64): number {
      let frames = 0;
      while (pendingRafs.size > 0 && frames < maxFrames) {
        const batch = [...pendingRafs.entries()];
        pendingRafs.clear();
        for (const [, cb] of batch) cb(16);
        frames += 1;
      }
      return frames;
    },
    flushIdleCallbacks(): number {
      const batch = [...pendingIdleCallbacks.entries()];
      pendingIdleCallbacks.clear();
      for (const [, cb] of batch) cb();
      return batch.length;
    },
    restore() {
      pendingRafs.clear();
      pendingIdleCallbacks.clear();
      for (const k of GLOBAL_KEYS) {
        const d = prev.get(k);
        if (d === undefined) Reflect.deleteProperty(globalThis, k);
        else Object.defineProperty(globalThis, k, d);
      }
    },
  };
}

function buildFull84CodexView(): CodexView {
  const entries: CodexEntryView[] = CONTENT_PACK.species.map((sp, idx) => {
    const floorNum = (idx % 5) + 1;
    return {
      speciesId: sp.id,
      name: sp.name,
      clan: sp.clan,
      element: sp.element,
      rarity: sp.rarity,
      discovered: idx < 3,
      boundCount: idx < 3 ? 1 : 0,
      habitatLabel: `第 ${floorNum} 层`,
      floors: [floorNum],
      minFloor: floorNum,
      baseStats: { maxHp: 60, atk: 12, def: 8, spd: 10 },
      skills: [
        { id: `${sp.id}_s1`, name: '试锋一击', trigger: 'active', description: '对前排造成稳定伤害。' },
        { id: `${sp.id}_s2`, name: '夜息凝势', trigger: 'active', description: '叠加族系共鸣。' },
        { id: `${sp.id}_s3`, name: '潜影本能', trigger: 'passive', description: '回合末回复少量气血。' },
      ],
      signatureAffixes: [],
      lore: `夜雾深处的「${sp.name}」纪要记录，记载其栖息习性与灵契渊源。`,
      playstyleTip: '稳步叠层并以族系克制破阵。',
      weaknessNote: '惧怕克制五行爆发。',
      bondHint: idx === 0 ? '削弱至残血后按 [P] 结契。' : null,
    };
  });
  return {
    entries,
    totalSpecies: entries.length,
    boundSpeciesCount: 3,
    discoveredCount: 3,
    completionPct: Math.round((3 / Math.max(1, entries.length)) * 100),
    globalBonusSummary: '全谱共鸣：全队气血 +3%',
    nextTarget: {
      speciesId: entries[3]!.speciesId,
      floorLabel: `第 ${entries[3]!.minFloor} 层`,
      summary: `第 ${entries[3]!.minFloor} 层可寻「未知夜兽」`,
    },
  };
}

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlocks(css: string, headerRe: RegExp): Array<{ readonly index: number; readonly body: string }> {
  const flags = headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`;
  const re = new RegExp(headerRe.source, flags);
  const out: Array<{ readonly index: number; readonly body: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const open = css.indexOf('{', m.index);
    if (open < 0) continue;
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          out.push({ index: m.index, body: css.slice(open + 1, i) });
          break;
        }
      }
    }
  }
  return out;
}

function extractAllExactRuleBlocks(scopeCss: string, exactSelector: string): string[] {
  const escaped = exactSelector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(scopeCss)) !== null) {
    out.push(m[1] ?? '');
  }
  return out;
}

let activeEnv: InstalledEnv | null = null;
afterEach(() => {
  vi.useRealTimers();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. [@mon-core R124-Play-2 + R125-Play-1][P1]: Frame-Sliced Codex Prewarm + Section content-visibility
// =============================================================================

describe('[R69-B8G #1] Codex frame-sliced idle prewarm, preemption, rollback, ExploreScene hook & undiscovered content-visibility', () => {
  it('1a. prewarm(codex84) slices into <=10-card DocumentFragment rAF batches while hidden (0 focus steal, 0 scrollTop FSL), keeps canvases warm, and hits O(1) 0-DOM-rebuild warm path on first open()', () => {
    vi.useFakeTimers();
    activeEnv = installFakeEnv();
    const { doc, host, pendingRafs, flushOneRaf, flushAllRafs } = activeEnv;
    const codex84 = buildFull84CodexView();
    const totalSpecies = CONTENT_PACK.species.length;
    expect(codex84.entries.length).toBe(totalSpecies);

    const openerBtn = doc.createElement('button');
    doc.body.appendChild(openerBtn);
    openerBtn.focus();

    const modal: CodexModalController = mountCodexModal(host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      expect(typeof modal.prewarm, 'CodexModalController must expose prewarm(codex)').toBe('function');

      const backdrop = host.findByClass('nc-codex-backdrop')!;
      let scrollTopWritesDuringPrewarm = 0;
      doc.onScrollTopWrite = () => {
        scrollTopWritesDuringPrewarm += 1;
      };

      const fragsBefore = doc.createFragmentCalls;
      const canvasesBefore = doc.createdCanvases.length;
      modal.prewarm!(codex84);

      // Immediately after prewarm(): still hidden, never open, never stole focus, rAF scheduled
      expect(backdrop.hidden).toBe(true);
      expect(modal.isOpen()).toBe(false);
      expect(doc.activeElement).toBe(openerBtn);
      expect(pendingRafs.size).toBeGreaterThanOrEqual(1);
      expect(doc.createFragmentCalls, 'prewarm() must use DocumentFragment').toBeGreaterThan(fragsBefore);

      // Step 1 rAF slice: must cap work to <= 10 cards (<= 30 canvases/slice) so prewarm never spikes > 16ms
      const canvasesBeforeSlice1 = doc.createdCanvases.length;
      flushOneRaf();
      const canvasesAddedSlice1 = doc.createdCanvases.length - canvasesBeforeSlice1;
      expect(canvasesAddedSlice1).toBeGreaterThan(0);
      expect(canvasesAddedSlice1, 'Each prewarm rAF slice must build/paint <= 10 cards (<= 30 canvases)').toBeLessThanOrEqual(30);
      expect(backdrop.hidden).toBe(true);
      expect(modal.isOpen()).toBe(false);
      expect(doc.activeElement).toBe(openerBtn);

      // Idempotent re-entry with identical signature mid-flight must NOT reset or duplicate rAFs
      const rafCountMid = pendingRafs.size;
      modal.prewarm!(codex84);
      expect(pendingRafs.size).toBe(rafCountMid);

      // Complete remaining slices across multiple frames
      const remainingFrames = flushAllRafs();
      expect(remainingFrames, '84-species prewarm must spread across multiple rAF frames').toBeGreaterThanOrEqual(7);
      expect(pendingRafs.size).toBe(0);
      expect(backdrop.hidden).toBe(true);
      expect(modal.isOpen()).toBe(false);
      expect(doc.activeElement).toBe(openerBtn);
      expect(scrollTopWritesDuringPrewarm, 'prewarm() must not trigger live-tree scrollTop FSL').toBe(0);
      expect(doc.createdCanvases.length).toBeGreaterThan(canvasesBefore);

      // Freshly prewarmed canvases MUST stay warm (NOT torn down by CODEX_CLOSED_RELEASE_DELAY_MS!)
      vi.advanceTimersByTime(5000);
      expect(host.findAllByClass('nc-codex-card')).toHaveLength(totalSpecies);
      expect(host.querySelectorAll('canvas')).toHaveLength(totalSpecies * 3 + 3);

      // Idempotent post-completion prewarm with identical signature -> strict 0-work no-op
      const createsAfterPrewarm = doc.createElementCalls;
      modal.prewarm!(codex84);
      expect(pendingRafs.size).toBe(0);
      expect(doc.createElementCalls).toBe(createsAfterPrewarm);

      // First real open(codex84) hits O(1) WARM PATH: 0 DOM element creates, 0 card rebuilds, 0 portrait redraws!
      const prewarmedCards = host.findAllByClass('nc-codex-card');
      const card0StageCanvas = prewarmedCards[0]!.findByClass('nc-codex-card-stage')!.querySelectorAll('canvas')[0]!;
      const card0DrawsBeforeOpen = card0StageCanvas.drawCalls;
      const createsBeforeOpen = doc.createElementCalls;
      doc.onScrollTopWrite = null;

      modal.open(codex84);
      expect(modal.isOpen()).toBe(true);
      expect(backdrop.hidden).toBe(false);
      expect(doc.createElementCalls, 'First open() after prewarm must create 0 new DOM elements').toBe(createsBeforeOpen);
      expect(host.findAllByClass('nc-codex-card')).toHaveLength(totalSpecies);
      expect(host.findAllByClass('nc-codex-card')[0]).toBe(prewarmedCards[0]);
      expect(card0StageCanvas.drawCalls, 'Prewarmed portraits must NOT be redrawn on warm open()').toBe(card0DrawsBeforeOpen);
    } finally {
      modal.destroy();
    }
  });

  it('1b. safely preempts mid-prewarm on open(), cancels on signature change / releaseClosedCache / destroy, and rolls back cleanly on exception', () => {
    activeEnv = installFakeEnv();
    const { doc, host, pendingRafs, flushOneRaf, flushAllRafs } = activeEnv;
    const codex84 = buildFull84CodexView();
    const totalSpecies = CONTENT_PACK.species.length;

    const modal = mountCodexModal(host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    const skeletonNodeCount = host.countSubtreeNodes();

    try {
      // A) Mid-prewarm preemption by open(): cancel unfinished prewarm + mount <= 24 immediate cards then hydrate full 84/84 with 0 missing / 0 duplicates
      modal.prewarm!(codex84);
      flushOneRaf();
      flushOneRaf();
      expect(pendingRafs.size).toBeGreaterThanOrEqual(1);

      modal.open(codex84);
      expect(modal.isOpen()).toBe(true);
      expect(host.findAllByClass('nc-codex-card').length).toBeLessThanOrEqual(24);
      flushAllRafs();
      const cards = host.findAllByClass('nc-codex-card');
      expect(cards).toHaveLength(totalSpecies);
      const uniqueIds = new Set(cards.map((c) => c.dataset.speciesId));
      expect(uniqueIds.size, `Preempted open() must hydrate ${totalSpecies} unique cards with zero duplicates`).toBe(totalSpecies);
      expect(host.querySelectorAll('canvas')).toHaveLength(totalSpecies * 3 + 3);

      // Calling prewarm() while open is a strict no-op
      const createsWhileOpen = doc.createElementCalls;
      modal.prewarm!(codex84);
      expect(doc.createElementCalls).toBe(createsWhileOpen);

      // Release closed cache cleanly
      modal.close();
      modal.releaseClosedCache?.();
      expect(host.countSubtreeNodes()).toBe(skeletonNodeCount);
      expect(host.querySelectorAll('canvas')).toHaveLength(0);

      // B) Signature switch mid-prewarm cancels old job and commits ONLY new signature
      modal.prewarm!(codex84);
      flushOneRaf();
      const mutatedCodex: CodexView = {
        ...codex84,
        boundSpeciesCount: 4,
        discoveredCount: 4,
        entries: codex84.entries.map((e, i) => (i === 3 ? { ...e, discovered: true, boundCount: 1 } : e)),
      };
      modal.prewarm!(mutatedCodex);
      flushAllRafs();
      const boundText = host.findByClass('nc-codex-counts')!.textContent;
      expect(boundText).toContain(`4/${totalSpecies}`);

      // B2) [Audit R128-B8G P1-1]: Preempting an in-flight prewarm(codex2) started over an ALREADY-WARM codex1 cache
      // MUST invalidate lastCodexSignature so open(codex1) (or closed update(codex1) -> open(codex1)) never hits a stale
      // warm path with missing detached cards or 0x0 zeroed canvases!
      modal.prewarm!(codex84);
      flushAllRafs();
      expect(host.findAllByClass('nc-codex-card')).toHaveLength(totalSpecies);
      const changedSpeciesCodex: CodexView = {
        ...codex84,
        boundSpeciesCount: 4,
        discoveredCount: 4,
        entries: codex84.entries.map((e, i) =>
          i === 0 ? { ...e, boundCount: (e.boundCount ?? 0) + 1 } : i === 3 ? { ...e, discovered: true, boundCount: 1 } : e,
        ),
      };
      modal.prewarm!(changedSpeciesCodex);
      flushOneRaf(); // Detaches first 8 cards into offscreen fragment & releases changed species 0 canvas!
      modal.update(codex84); // Closed update cancels prewarmJob
      modal.open(codex84);
      expect(modal.isOpen()).toBe(true);
      expect(host.findAllByClass('nc-codex-card').length).toBeLessThanOrEqual(24);
      flushAllRafs();
      const recoveredCards = host.findAllByClass('nc-codex-card');
      expect(recoveredCards, `Interrupted prewarm over warm cache must recover all ${totalSpecies} cards cleanly`).toHaveLength(totalSpecies);
      const firstRecoveredStageCanvas = recoveredCards[0]!.findByClass('nc-codex-card-stage')!.querySelectorAll('canvas')[0]!;
      expect(firstRecoveredStageCanvas.width, 'Changed species canvas must be redrawn non-zero after preemption').toBeGreaterThan(0);
      expect(firstRecoveredStageCanvas.height).toBeGreaterThan(0);
      modal.close();

      // B3) [Audit R128-B8G P1-2]: cancelPrewarm() cancels in-flight rAF slices without discarding an already-completed warm cache
      modal.prewarm!(codex84);
      flushAllRafs(); // Already warm!
      const createsBeforeWarmCancel = doc.createElementCalls;
      modal.cancelPrewarm?.();
      modal.open(codex84);
      expect(doc.createElementCalls, 'cancelPrewarm() when idle must preserve completed warm cache').toBe(createsBeforeWarmCancel);
      modal.close();
      modal.releaseClosedCache?.();

      modal.prewarm!(codex84);
      flushOneRaf();
      expect(pendingRafs.size).toBeGreaterThanOrEqual(1);
      expect(typeof modal.cancelPrewarm).toBe('function');
      modal.cancelPrewarm!();
      expect(pendingRafs.size, 'cancelPrewarm() must immediately stop in-flight prewarm rAF chain').toBe(0);

      // C) releaseClosedCache() mid-prewarm cancels pending rAF and zeroes all canvases
      modal.releaseClosedCache?.();
      modal.prewarm!(codex84);
      flushOneRaf();
      expect(pendingRafs.size).toBeGreaterThanOrEqual(1);
      modal.releaseClosedCache?.();
      expect(pendingRafs.size).toBe(0);
      expect(host.countSubtreeNodes()).toBe(skeletonNodeCount);
      expect(doc.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);

      // D) Exception rollback during prewarm does NOT wedge modal; subsequent open() succeeds 84/84
      let threwOnce = false;
      doc.onDomWrite = (el, op) => {
        if (!threwOnce && op === 'replaceChildren' && (el.classList.contains('nc-codex-sections') || el.classList.contains('nc-codex-grid'))) {
          threwOnce = true;
          throw new Error('simulated prewarm commit failure');
        }
      };
      modal.prewarm!(codex84);
      expect(() => flushAllRafs()).not.toThrow();
      doc.onDomWrite = null;
      expect(threwOnce).toBe(true);
      expect(modal.isOpen()).toBe(false);
      expect(host.findByClass('nc-codex-backdrop')!.hidden).toBe(true);
      expect(pendingRafs.size).toBe(0);

      // Recovery via open() works 100% cleanly (<= 24 immediate -> 84 hydrated)
      modal.open(codex84);
      expect(modal.isOpen()).toBe(true);
      expect(host.findAllByClass('nc-codex-card').length).toBeLessThanOrEqual(24);
      flushAllRafs();
      expect(host.findAllByClass('nc-codex-card')).toHaveLength(totalSpecies);
      modal.close();
      modal.releaseClosedCache?.();

      // E) destroy() mid-prewarm cancels all rAFs and zeroes every canvas
      modal.prewarm!(codex84);
      flushOneRaf();
      expect(pendingRafs.size).toBeGreaterThanOrEqual(1);
    } finally {
      modal.destroy();
    }
    expect(pendingRafs.size, 'destroy() mid-prewarm must leave 0 pending rAFs').toBe(0);
    expect(doc.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
  });

  it('1c. ExploreScene schedules low-priority idle codexModal.prewarm() after explore/basecamp boot, skips battle, and cancels timer/idle handle on dispose()', () => {
    vi.useFakeTimers();
    activeEnv = installFakeEnv({ withIdleCallback: true });

    // 1. Explore mode schedules 450ms timer -> requestIdleCallback -> codexModal.prewarm()
    const exploreScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as { create(): void; dispose(): void };
    exploreScene.create();
    try {
      const backdrop = activeEnv.host.findByClass('nc-codex-backdrop')!;
      expect(backdrop.hidden).toBe(true);
      // Before 450ms: no idle prewarm triggered yet
      vi.advanceTimersByTime(300);
      expect(activeEnv.pendingIdleCallbacks.size).toBe(0);

      // After 450ms: idle callback queued -> flush -> prewarm runs in rAF slices while hidden
      vi.advanceTimersByTime(200);
      expect(activeEnv.pendingIdleCallbacks.size).toBeGreaterThanOrEqual(1);
      activeEnv.flushIdleCallbacks();
      activeEnv.flushAllRafs();
      expect(backdrop.hidden).toBe(true);
      expect(activeEnv.host.findAllByClass('nc-codex-card').length).toBeGreaterThan(0);
    } finally {
      exploreScene.dispose();
    }

    // 2. Disposing before idle callback fires cancels handle cleanly (0 post-dispose prewarm)
    activeEnv.restore();
    activeEnv = installFakeEnv({ withIdleCallback: true });
    const earlyDisposeScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as { create(): void; dispose(): void };
    earlyDisposeScene.create();
    vi.advanceTimersByTime(500);
    expect(activeEnv.pendingIdleCallbacks.size).toBeGreaterThanOrEqual(1);
    earlyDisposeScene.dispose();
    expect(activeEnv.cancelIdleCalls.length, 'dispose() must cancel pending requestIdleCallback handle').toBeGreaterThanOrEqual(1);
    expect(activeEnv.pendingIdleCallbacks.size).toBe(0);

    // 3. Battle preview scenario (?preview=battle) must NOT schedule codex idle prewarm during battle
    activeEnv.restore();
    activeEnv = installFakeEnv({ withIdleCallback: true, locationSearch: '?preview=battle' });
    const battleScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as { create(): void; dispose(): void };
    battleScene.create();
    try {
      vi.advanceTimersByTime(1000);
      activeEnv.flushIdleCallbacks();
      activeEnv.flushAllRafs();
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(0);
    } finally {
      battleScene.dispose();
    }
    // 4. [Audit R128-B8G P1-2]: Battle entry & visibility hidden cancel in-flight codex prewarm rAF immediately
    const exploreSrc = readRepoFile('src/scenes/ExploreScene.ts');
    expect(exploreSrc).toMatch(
      /private cancelCodexIdlePrewarm\(\): void \{[\s\S]{0,1200}codexModal\?\.cancelPrewarm\?\.\(\)/,
    );
    expect(exploreSrc).toMatch(/visibilityState\s*===\s*'hidden'/);
    expect(exploreSrc).toMatch(/flushPendingPrewarmForBattle\([^)]*\)[^{]*\{[\s\S]{0,400}cancelCodexIdlePrewarm\(\)/);
    expect(exploreSrc).toMatch(/if\s*\(\s*hidden\s*\)\s*\{[\s\S]{0,600}cancelCodexIdlePrewarm\(\)/);
  });

  it('1d. styles.css adds contain: layout style on .nc-codex-section, scopes content-visibility: auto to expanded undiscovered (2900px) & marks collapsed undiscovered with .nc-codex-section--collapsed', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const sectionRule = extractAllExactRuleBlocks(css, '.nc-codex-section').join('\n');
    expect(sectionRule).toMatch(/contain:\s*layout\s+style/);

    const undiscRule = extractAllExactRuleBlocks(
      css,
      '.nc-codex-section--undiscovered:not(.nc-codex-section--collapsed)',
    ).join('\n');
    expect(undiscRule).toMatch(/content-visibility:\s*auto/);
    expect(undiscRule).toMatch(/contain-intrinsic-size:\s*auto\s+700px\s+auto\s+2900px/);

    // Verify collapsed undiscovered section receives .nc-codex-section--collapsed in runtime DOM ([Audit R128-B8G P2-1])
    activeEnv = installFakeEnv();
    const codex84 = buildFull84CodexView();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modal.open(codex84);
      const undiscSecBefore = activeEnv.host.findByClass('nc-codex-section--undiscovered')!;
      expect(undiscSecBefore.classList.contains('nc-codex-section--collapsed')).toBe(false);
      const gridContainer = activeEnv.host.findByClass('nc-codex-sections')!;
      const toggleBtn = activeEnv.host.findByClass('nc-codex-section-toggle')!;
      gridContainer.dispatchEvent({ type: 'click', target: toggleBtn });
      const undiscSecAfter = activeEnv.host.findByClass('nc-codex-section--undiscovered')!;
      expect(undiscSecAfter.classList.contains('nc-codex-section--collapsed')).toBe(true);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. [16781 R125 Top-2][P2]: Zero 720p Lore Bleed-Through & Zero 1080p False Skill Cue
// =============================================================================

describe('[R69-B8G #2] 16781 R125 Top-2: 720p 28px lore push + aligned 48%..100% 0.99 solid curtain + 1080p solid-veil cue threshold', () => {
  it('2a. raises 720p skills->lore margin-top to 28px and aligns 52px solid bottom curtain (48%..100% 0.99, gentle 34% 0.14 feather) with DETAIL_ACTIVE_SOLID_VEIL_PX = 28', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const codexSrc = readRepoFile('src/ui/codexModal.ts');

    // Preserves R69-B8E 52px constant and aligns solid bottom veil constant (28px >= 27.04px 48%..100% solid band)
    expect(codexSrc).toMatch(/DETAIL_ACTIVE_VEIL_HEIGHT_PX\s*=\s*52\b/);
    expect(codexSrc).toMatch(/DETAIL_ACTIVE_SOLID_VEIL_PX\s*=\s*28\b/);

    // 720p skills + lore margin-top >= 28px
    const body780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    const loreRules = [
      ...extractAllExactRuleBlocks(body780, '.nc-codex-modal .nc-detail-section--skills + .nc-detail-section--lore'),
      ...extractAllExactRuleBlocks(body780, '.nc-codex-modal .nc-codex-detail-pane .nc-detail-section--skills + .nc-detail-section--lore'),
    ];
    const effectiveMarginTop = Number.parseInt(/margin-top:\s*(\d+)px/.exec(loreRules.at(-1) ?? '')?.[1] ?? '0', 10);
    expect(effectiveMarginTop).toBeGreaterThanOrEqual(28);

    // 52px curtain keeps upper 0..34% gentle (<=0.14 alpha so 3rd skill >=34px stays WCAG AAA) and solid 0.99 at 48%..100% (bottom 27px)
    const b8eSel = '.nc-codex-modal .nc-codex-detail-wrap.nc-codex-detail-wrap--has-more-below > .nc-codex-scroll-cue';
    const b8gSel = `.nc-codex-backdrop ${b8eSel}`;
    const b8eIdx = css.indexOf(b8eSel);
    const b8gIdx = css.indexOf(b8gSel);
    expect(b8eIdx).toBeGreaterThan(-1);
    expect(b8gIdx).toBeGreaterThan(b8eIdx);
    const b8gRule = extractAllExactRuleBlocks(css, b8gSel).at(-1) ?? '';
    expect(b8gRule).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\.14\s*\)\s*34%/);
    expect(b8gRule).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\.99\s*\)\s*48%/);
    expect(b8gRule).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\.99\s*\)\s*100%/);
  });

  it('2b. 1080p detail pane with all 3 skill cards visible above solid 28px curtain reports ↓ 下滑查看兽谱纪要, while skill occluded inside 28px solid band stays ↓ 下滑查看更多技能', () => {
    activeEnv = installFakeEnv({ innerWidth: 1920, innerHeight: 1080 });
    const codexSnap = createPreviewViewModelSource('dungeon').getSnapshot().codex;
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modal.open(codexSnap);
      const detailPane = activeEnv.host.findByClass('nc-codex-detail-pane')!;
      const scrollCue = activeEnv.host.findByClass('nc-codex-scroll-cue')!;
      const skillCards = detailPane.findAllByClass('nc-codex-skill-card');
      expect(skillCards.length).toBeGreaterThanOrEqual(3);

      // 1080p: pane bottom = 860, 3rd skill card bottom = 822 (38px clear above bottom -> fully visible above 28px solid curtain!)
      detailPane.scrollHeight = 960;
      detailPane.clientHeight = 760;
      detailPane.scrollTop = 0;
      detailPane.rect = { top: 100, bottom: 860, left: 1400, right: 1744, width: 344, height: 760, x: 1400, y: 100, toJSON: () => ({}) };
      scrollCue.rect = { top: 808, bottom: 860, left: 1400, right: 1744, width: 344, height: 52, x: 1400, y: 808, toJSON: () => ({}) };
      const lastCard = skillCards[skillCards.length - 1]!;
      lastCard.rect = { top: 752, bottom: 822, left: 1412, right: 1732, width: 320, height: 70, x: 1412, y: 752, toJSON: () => ({}) };

      // First sync (cue initially hidden -> uses DETAIL_ACTIVE_SOLID_VEIL_PX = 28)
      detailPane.dispatchEvent({ type: 'scroll' });
      activeEnv.flushAllRafs();
      expect(scrollCue.hidden).toBe(false);
      expect(scrollCue.textContent).toBe('↓ 下滑查看兽谱纪要');

      // Second sync (cue now visible with measured height 52px -> still deducts solid 28px band, ZERO false flip back to 查看更多技能!)
      detailPane.dispatchEvent({ type: 'scroll' });
      activeEnv.flushAllRafs();
      expect(scrollCue.hidden).toBe(false);
      expect(scrollCue.textContent).toBe('↓ 下滑查看兽谱纪要');

      // Skill bottom = 834 (only 26px above pane bottom, touching 27px solid curtain!) MUST stay ↓ 下滑查看更多技能 ([Audit R128-B8G P1-3])
      lastCard.rect = { top: 764, bottom: 834, left: 1412, right: 1732, width: 320, height: 70, x: 1412, y: 764, toJSON: () => ({}) };
      detailPane.dispatchEvent({ type: 'scroll' });
      activeEnv.flushAllRafs();
      expect(scrollCue.hidden).toBe(false);
      expect(scrollCue.textContent).toBe('↓ 下滑查看更多技能');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 3. [16781 R125 Top-3][P2]: Left 5-Column Codex Grid 28px Feathered Bottom Veil
// =============================================================================

describe('[R69-B8G #3] 16781 R125 Top-3: Codex left grid 28px feathered bottom curtain with scroll/bottom toggle', () => {
  it('wraps gridPane inside .nc-codex-grid-wrap, styles 28px pointer-events:none bottom veil, and toggles .nc-codex-grid-wrap--has-more-below via rAF on open/scroll', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const wrapRule = extractAllExactRuleBlocks(css, '.nc-codex-grid-wrap').join('\n');
    expect(wrapRule).toMatch(/position:\s*relative/);
    expect(wrapRule).toMatch(/contain:\s*layout\s+style/);

    const veilRule = extractAllExactRuleBlocks(css, '.nc-codex-grid-wrap::after').join('\n');
    expect(veilRule).toMatch(/height:\s*28px/);
    expect(veilRule).toMatch(/pointer-events:\s*none/);
    expect(veilRule).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\s*\)/);
    expect(veilRule).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\.96\s*\)/);

    const activeVeilRule = extractAllExactRuleBlocks(
      css,
      '.nc-codex-grid-wrap.nc-codex-grid-wrap--has-more-below::after',
    ).join('\n');
    expect(activeVeilRule).toMatch(/opacity:\s*1/);

    // Runtime toggle test
    activeEnv = installFakeEnv();
    const codexSnap = createPreviewViewModelSource('dungeon').getSnapshot().codex;
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const gridWrap = activeEnv.host.findByClass('nc-codex-grid-wrap');
      const gridPane = activeEnv.host.findByClass('nc-codex-grid-pane')!;
      expect(gridWrap, 'Expected .nc-codex-grid-wrap around .nc-codex-grid-pane').not.toBeNull();
      expect(gridPane.parentElement).toBe(gridWrap);
      expect(gridPane.children[0]!.classList.contains('nc-codex-grid')).toBe(true);

      // Open with scrollable grid -> after rAF, has-more-below activates
      gridPane.scrollHeight = 1400;
      gridPane.clientHeight = 520;
      gridPane.scrollTop = 0;
      modal.open(codexSnap);
      activeEnv.flushAllRafs();
      expect(gridWrap!.classList.contains('nc-codex-grid-wrap--has-more-below')).toBe(true);

      // Scroll to bottom -> removes has-more-below cleanly
      gridPane.scrollTop = 880;
      gridPane.dispatchEvent({ type: 'scroll' });
      activeEnv.flushAllRafs();
      expect(gridWrap!.classList.contains('nc-codex-grid-wrap--has-more-below')).toBe(false);

      // Scroll back up -> reactivates has-more-below
      gridPane.scrollTop = 200;
      gridPane.dispatchEvent({ type: 'scroll' });
      activeEnv.flushAllRafs();
      expect(gridWrap!.classList.contains('nc-codex-grid-wrap--has-more-below')).toBe(true);

      // Non-overflowing filtered list -> keeps has-more-below off
      gridPane.scrollHeight = 480;
      gridPane.clientHeight = 520;
      gridPane.scrollTop = 0;
      gridPane.dispatchEvent({ type: 'scroll' });
      activeEnv.flushAllRafs();
      expect(gridWrap!.classList.contains('nc-codex-grid-wrap--has-more-below')).toBe(false);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 4. Hard Source & CSS Redlines
// =============================================================================

describe('[R69-B8G #4] Strict source redlines across touched files', () => {
  it('enforces zero forbidden directives/innerHTML/Math.random/pure-hex/<12px/star-glyph/100vh/blur/forbidden terms and balanced CSS braces', () => {
    const rawCss = readRepoFile('src/ui/styles.css');
    const css = stripCssComments(rawCss);

    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
    expect(css).not.toMatch(/\b100vh\b/i);
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);

    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);

    const ownedFiles = [
      'src/ui/codexModal.ts',
      'src/scenes/ExploreScene.ts',
      'src/ui/styles.css',
      'tests/r69-b8g-codex-prewarm-and-polish.test.ts',
    ] as const;
    for (const rel of ownedFiles) {
      const src = readRepoFile(rel);
      const cleaned = rel.endsWith('.css') ? stripCssComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      expect(cleaned, `Forbidden star glyph in ${rel}`).not.toContain('\u2605');
      if (rel.endsWith('.ts') && !rel.startsWith('tests/')) {
        expect(src, `Forbidden TS/ESLint ignore in ${rel}`).not.toMatch(
          /@ts-ignore|@ts-expect-error|eslint-disable/,
        );
        expect(src, `innerHTML in ${rel}`).not.toMatch(/\.innerHTML\b/);
        expect(src, `Math.random in ${rel}`).not.toMatch(/\bMath\.random\b/);
        expect(src, `explicit any type in ${rel}`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      }
    }
  });
});
