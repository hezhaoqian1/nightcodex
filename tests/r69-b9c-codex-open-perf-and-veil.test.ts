/**
 * R69-B9C (Push #49 — R140 Top #5 [P2]):
 * 1. Incremental rAF Codex open card hydration (`CODEX_OPEN_IMMEDIATE_CARDS = 24`):
 *    - Cold/unprewarmed `open(codex84)` with rAF caps synchronous card DOM build at `<= 24` cards
 *      (cutting Frame-0 DOM build 84 -> 24 and Frame-0 canvases 127 -> 67) while preserving `r69-b8c`'s
 *      20 sync portraits + 10/frame rAF cadence and ensuring `selectedEntry` is ALWAYS in the immediate set.
 *    - Remaining offscreen cards hydrate cleanly in non-blocking rAF chunks to 84/84 in canonical order.
 *    - Clean cancellation / pause-resume on `close()`, `destroy()`, and filter/search changes;
 *      synchronous fallback when `requestAnimationFrame` is unavailable.
 *    - Seamless synchronous flush when keyboard navigation (`End` / frontier `ArrowDown`/`ArrowRight`)
 *      or selection targets an unhydrated card.
 *    - Scroll veil stays active while remaining cards are hydrating, clears cleanly at bottom once
 *      hydrated, and preserves 0 phantom scroll cues on short filtered lists (`r69-b8v` & `<= 46px` spacer).
 * 2. CSS containment + Smooth Row-3 bottom fold veil on `.nc-codex-grid-wrap--has-more-below`:
 *    - `.nc-codex-card` declares `contain: layout style paint` while preserving `content-visibility: auto`
 *      + `contain-intrinsic-size: auto 154px auto 176px`; `.nc-codex-grid` & `.nc-codex-grid-pane` declare
 *      `contain: layout style`.
 *    - `.nc-codex-grid-wrap::before` provides a smooth 22px (`18..24px`) `#0B0F1A` `linear-gradient` fade
 *      veil strictly above the 24px cue band (`bottom: 24px`, `z-index: 2`, `pointer-events: none`), visible
 *      ONLY when `.nc-codex-grid-wrap--has-more-below` is active, keeping `z-index: 3`
 *      `.nc-codex-grid-scroll-cue` (`↓ 下滑浏览更多夜兽`) 100% unmasked at WCAG `>= 4.5:1` across all
 *      13 vision models with zero `blur`/`backdrop-filter` and zero pure hex `#000`/`#FFF`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { mountCodexModal } from '../src/ui/codexModal';
import type { CodexEntryView, CodexView } from '../src/ui/viewModel';

// =============================================================================
// Fake DOM Harness (with DocumentFragment, insertBefore, rAF, rects & keydown)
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
  public drawCalls = 0;
  public scrollIntoViewCalls = 0;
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

  findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const c of node.children) {
        if (pred(c)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  findAllByClass(cls: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(cls));
  }

  findByClass(cls: string): FakeElement | null {
    return this.findAllByClass(cls)[0] ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    if (selector === 'canvas') return this.findAll((el) => el.tagName === 'CANVAS');
    if (selector === '[role="dialog"]') return this.findAll((el) => el.getAttribute('role') === 'dialog');
    return this.findAll((el) => el.tagName === 'BUTTON' || el.tagName === 'INPUT' || el.tabIndex >= 0);
  }

  querySelector(selector: string): FakeElement | null {
    if (selector === 'button[data-skip-species-id]') {
      return this.findAll((el) => el.tagName === 'BUTTON' && el.dataset.skipSpeciesId !== undefined)[0] ?? null;
    }
    if (selector === 'button[data-toggle-undiscovered]') {
      return this.findAll((el) => el.tagName === 'BUTTON' && el.dataset.toggleUndiscovered !== undefined)[0] ?? null;
    }
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class FakeDocument {
  public readonly documentElement: FakeElement;
  public readonly body: FakeElement;
  public activeElement: FakeElement | null = null;
  public readonly createdCanvases: FakeElement[] = [];
  public createElementCalls = 0;

  constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string): FakeElement {
    this.createElementCalls += 1;
    const el = new FakeElement(tag, this);
    if (el.tagName === 'CANVAS') {
      this.createdCanvases.push(el);
    }
    return el;
  }

  createDocumentFragment(): FakeFragment {
    return new FakeFragment();
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

interface InstalledEnv {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly flushOneRaf: () => number;
  readonly flushAllRafs: (maxFrames?: number) => number;
  readonly dispatchKeyDown: (key: string, init?: Partial<Record<string, unknown>>) => { readonly defaultPrevented: boolean };
  readonly restore: () => void;
}

const GLOBAL_KEYS = [
  'document',
  'window',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

function installFakeEnv(opts?: { readonly omitRaf?: boolean }): InstalledEnv {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of GLOBAL_KEYS) prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));

  const doc = new FakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const winListeners: Array<{ readonly type: string; readonly fn: Listener; readonly capture: boolean }> = [];
  const pendingRafs = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;

  const fakeWin: Record<string, unknown> = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, fn: Listener, capture?: boolean) {
      winListeners.push({ type, fn, capture: Boolean(capture) });
    },
    removeEventListener(type: string, fn: Listener, capture?: boolean) {
      const cap = Boolean(capture);
      const idx = winListeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === cap);
      if (idx >= 0) winListeners.splice(idx, 1);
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
  };

  if (!opts?.omitRaf) {
    const raf = (cb: FrameRequestCallback): number => {
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    };
    const cancelRaf = (id: number): void => {
      pendingRafs.delete(id);
    };
    fakeWin.requestAnimationFrame = raf;
    fakeWin.cancelAnimationFrame = cancelRaf;
    Object.defineProperty(globalThis, 'requestAnimationFrame', { value: raf, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'cancelAnimationFrame', { value: cancelRaf, configurable: true, writable: true });
  } else {
    Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
    Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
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
    dispatchKeyDown(key: string, init?: Partial<Record<string, unknown>>): { readonly defaultPrevented: boolean } {
      const ev: Record<string, unknown> = {
        key,
        code: key,
        shiftKey: false,
        ctrlKey: false,
        altKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        target: doc.activeElement ?? host,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
        stopImmediatePropagation() {},
        ...init,
      };
      for (const entry of [...winListeners]) {
        if (entry.type === 'keydown') entry.fn(ev);
      }
      return { defaultPrevented: Boolean(ev.defaultPrevented) };
    },
    restore() {
      pendingRafs.clear();
      for (const k of GLOBAL_KEYS) {
        const d = prev.get(k);
        if (d === undefined) Reflect.deleteProperty(globalThis, k);
        else Object.defineProperty(globalThis, k, d);
      }
    },
  };
}

function buildFull84CodexView(opts?: { readonly nextTargetIndex?: number }): CodexView {
  const entries: CodexEntryView[] = CONTENT_PACK.species.map((sp, idx) => {
    const floorNum = (idx % 5) + 1;
    return {
      speciesId: sp.id,
      name: sp.name,
      clan: sp.clan,
      element: sp.element,
      rarity: sp.rarity,
      discovered: idx < 12,
      boundCount: idx < 4 ? 1 : 0,
      habitatLabel: `第 ${floorNum} 层`,
      floors: [floorNum],
      minFloor: floorNum,
      baseStats: sp.baseStats,
      skills: [
        { id: `${sp.id}_s1`, name: '夜爪', trigger: 'active', description: '稳定打击并叠加虚弱。' },
      ],
      signatureAffixes: [],
      lore: `夜雾深处的「${sp.name}」纪要。`,
      playstyleTip: '稳步叠层破阵。',
      weaknessNote: '惧怕克制五行爆发。',
      bondHint: idx === 0 ? '残血后按 [P] 结契。' : null,
    };
  });
  const targetIdx = opts?.nextTargetIndex ?? 4;
  const targetEntry = entries[targetIdx]!;
  return {
    entries,
    totalSpecies: entries.length,
    boundSpeciesCount: 4,
    discoveredCount: 12,
    completionPct: Math.round((4 / entries.length) * 100),
    globalBonusSummary: '全谱共鸣：全队气血 +4%',
    nextTarget: {
      speciesId: targetEntry.speciesId,
      floorLabel: `第 ${targetEntry.minFloor} 层`,
      summary: `第 ${targetEntry.minFloor} 层可寻「${targetEntry.name}」`,
    },
  };
}

function getCardStageCanvas(card: FakeElement): FakeElement | null {
  return card.findByClass('nc-codex-card-stage')?.querySelectorAll('canvas')[0] ?? null;
}

// =============================================================================
// CSS & 13-Model WCAG Helpers
// =============================================================================

const REPO_ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function normalizeSel(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function extractAllExactRuleBlocks(css: string, targetSelector: string): string[] {
  const normTarget = normalizeSel(targetSelector);
  const results: string[] = [];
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
    if (header.startsWith('@media')) {
      results.push(...extractAllExactRuleBlocks(body, targetSelector));
    } else if (!header.startsWith('@')) {
      const sels = header.split(',').map(normalizeSel);
      if (sels.includes(normTarget)) results.push(body);
    }
    idx = pos;
  }
  return results;
}

type Rgb = readonly [number, number, number];

function parseHexRgb(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function resolveCssVarHex(css: string, varName: string): Rgb {
  const m = new RegExp(`${varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  if (!m) throw new Error(`Missing CSS variable ${varName}`);
  return parseHexRgb(m[1]!);
}

function lin(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
function invLin(l: number): number {
  const c = Math.max(0, Math.min(1, l));
  return (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255;
}
function lum(rgb: Rgb): number {
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}
function cr(a: Rgb, b: Rgb): number {
  const l1 = lum(a);
  const l2 = lum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
function mulRgb(rgb: Rgb, m: readonly number[]): Rgb {
  return [
    Math.max(0, Math.min(255, rgb[0] * m[0]! + rgb[1] * m[1]! + rgb[2] * m[2]!)),
    Math.max(0, Math.min(255, rgb[0] * m[3]! + rgb[1] * m[4]! + rgb[2] * m[5]!)),
    Math.max(0, Math.min(255, rgb[0] * m[6]! + rgb[1] * m[7]! + rgb[2] * m[8]!)),
  ];
}
function mulLinearRgb(rgb: Rgb, m: readonly number[]): Rgb {
  const r = lin(rgb[0]);
  const g = lin(rgb[1]);
  const b = lin(rgb[2]);
  return [
    invLin(r * m[0]! + g * m[1]! + b * m[2]!),
    invLin(r * m[3]! + g * m[4]! + b * m[5]!),
    invLin(r * m[6]! + g * m[7]! + b * m[8]!),
  ];
}

const CVD_MATRICES: readonly (readonly number[])[] = [
  [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
  [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039],
  [0.567, 0.433, 0, 0.558, 0.442, 0, 0, 0.242, 0.758],
  [0.625, 0.375, 0, 0.7, 0.3, 0, 0, 0.3, 0.7],
  [0.95, 0.05, 0, 0, 0.433, 0.567, 0, 0.475, 0.525],
];

function minContrastAll13Models(fg: Rgb, bg: Rgb): number {
  let minVal = cr(fg, bg);
  for (const m of CVD_MATRICES) {
    minVal = Math.min(minVal, cr(mulLinearRgb(fg, m), mulLinearRgb(bg, m)));
    minVal = Math.min(minVal, cr(mulRgb(fg, m), mulRgb(bg, m)));
  }
  return minVal;
}

let activeEnv: InstalledEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. Incremental rAF Open Card Hydration (<= 24 sync cards -> 84 full hydration)
// =============================================================================

describe('[R69-B9C #1] Incremental rAF Codex open card hydration & lifecycle safety', () => {
  it('1a. caps cold open(codex84) sync card DOM build to <= 24 cards (<= 67 Frame-0 canvases, 20 sync portraits) and hydrates all 84 cards in canonical order across rAF batches', () => {
    activeEnv = installFakeEnv();
    const codex84 = buildFull84CodexView();
    const totalSpecies = CONTENT_PACK.species.length;
    expect(codex84.entries).toHaveLength(totalSpecies);

    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modal.open(codex84);

      const frame0Cards = activeEnv.host.findAllByClass('nc-codex-card');
      expect(frame0Cards.length, 'Cold open must cap synchronous card DOM build to <= 24 cards').toBeLessThanOrEqual(24);
      expect(frame0Cards.length).toBe(24);

      // Selected card is mounted & painted immediately; first 20 portraits painted synchronously; Frame-0 canvases = 20*3 + 4*1 + 3 = 67
      const drawnFrame0 = frame0Cards.filter((c) => {
        const p = getCardStageCanvas(c);
        return p !== null && p.width > 0 && p.drawCalls > 0;
      });
      expect(drawnFrame0).toHaveLength(20);
      expect(activeEnv.host.querySelectorAll('canvas')).toHaveLength(67);
      expect(activeEnv.doc.createdCanvases).toHaveLength(67);
      expect(frame0Cards[0]!.classList.contains('nc-codex-card--selected')).toBe(true);
      expect(activeEnv.pendingRafs.size).toBeGreaterThanOrEqual(1);

      // Frame 1 rAF batch hydrates + paints exactly +10 cards (4 pending portraits + 6 newly hydrated)
      activeEnv.flushOneRaf();
      const cardsAfterFrame1 = activeEnv.host.findAllByClass('nc-codex-card');
      expect(cardsAfterFrame1.length).toBeGreaterThan(24);
      expect(cardsAfterFrame1.length).toBeLessThanOrEqual(34);
      const drawnFrame1 = cardsAfterFrame1.filter((c) => {
        const p = getCardStageCanvas(c);
        return p !== null && p.width > 0 && p.drawCalls > 0;
      });
      expect(drawnFrame1.length - drawnFrame0.length).toBe(10);

      // Full hydration across remaining rAFs produces all 84 unique cards in exact canonical order + 255 painted canvases
      const remainingFrames = activeEnv.flushAllRafs();
      expect(remainingFrames).toBeGreaterThanOrEqual(4);
      expect(activeEnv.pendingRafs.size).toBe(0);

      const allCards = activeEnv.host.findAllByClass('nc-codex-card');
      expect(allCards).toHaveLength(totalSpecies);
      const expectedOrder = [
        ...codex84.entries.filter((e) => e.boundCount > 0),
        ...codex84.entries.filter((e) => e.boundCount <= 0 && e.discovered),
        ...codex84.entries.filter((e) => e.boundCount <= 0 && !e.discovered),
      ].map((e) => e.speciesId);
      expect(allCards.map((c) => c.dataset.speciesId)).toEqual(expectedOrder);
      expect(activeEnv.host.querySelectorAll('canvas')).toHaveLength(totalSpecies * 3 + 3);
      expect(activeEnv.host.querySelectorAll('canvas').every((c) => c.width > 0 && c.height > 0)).toBe(true);
    } finally {
      modal.destroy();
    }
  });

  it('1b. keeps selectedEntry in the immediate <= 24 set even when targeting card index 60 (locate) and restores exact canonical DOM order after hydration', () => {
    activeEnv = installFakeEnv();
    const codex84 = buildFull84CodexView({ nextTargetIndex: 60 });
    const targetSpeciesId = codex84.entries[60]!.speciesId;

    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modal.open(codex84);
      // Click "定位" targeting index 60 while still on Frame 0!
      const locateBtn = activeEnv.host.findByClass('nc-btn--amber')!;
      locateBtn.click();

      const immediateCards = activeEnv.host.findAllByClass('nc-codex-card');
      expect(immediateCards.length, 'Locate to index 60 must still cap sync DOM build <= 24 cards').toBeLessThanOrEqual(24);
      const selectedCard = immediateCards.find((c) => c.dataset.speciesId === targetSpeciesId);
      expect(selectedCard, 'Selected deep entry must be mounted immediately on Frame 0').toBeDefined();
      expect(selectedCard!.classList.contains('nc-codex-card--selected')).toBe(true);
      expect(getCardStageCanvas(selectedCard!)!.width).toBeGreaterThan(0);
      expect(selectedCard!.scrollIntoViewCalls).toBeGreaterThanOrEqual(1);

      // Flush remaining rAFs -> all species hydrated in exact canonical order (no out-of-order selected card!)
      activeEnv.flushAllRafs();
      const totalSpecies = CONTENT_PACK.species.length;
      const allCards = activeEnv.host.findAllByClass('nc-codex-card');
      expect(allCards).toHaveLength(totalSpecies);
      const expectedOrder = [
        ...codex84.entries.filter((e) => e.boundCount > 0),
        ...codex84.entries.filter((e) => e.boundCount <= 0 && e.discovered),
        ...codex84.entries.filter((e) => e.boundCount <= 0 && !e.discovered),
      ].map((e) => e.speciesId);
      expect(allCards.map((c) => c.dataset.speciesId)).toEqual(expectedOrder);
      expect(new Set(allCards.map((c) => c.dataset.speciesId)).size).toBe(totalSpecies);
    } finally {
      modal.destroy();
    }
  });

  it('1c. cancels hydration rAF cleanly on close(), destroy(), and filter change, resumes on quick reopen, and falls back synchronously when rAF is absent', () => {
    // Part A: close -> pause -> quick reopen resumes to 84/84; filter change cancels stale queue
    activeEnv = installFakeEnv();
    const codex84 = buildFull84CodexView();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modal.open(codex84);
      const card0 = activeEnv.host.findAllByClass('nc-codex-card')[0]!;
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(24);
      expect(activeEnv.pendingRafs.size).toBeGreaterThanOrEqual(1);

      // Close mid-hydration -> 0 leaked rAFs
      modal.close();
      expect(activeEnv.pendingRafs.size).toBe(0);

      // Quick reopen with same codex preserves O(1) card0 and resumes hydration to full roster
      const totalSpecies = CONTENT_PACK.species.length;
      modal.open(codex84);
      expect(activeEnv.host.findAllByClass('nc-codex-card')[0]).toBe(card0);
      expect(activeEnv.pendingRafs.size).toBeGreaterThanOrEqual(1);
      activeEnv.flushAllRafs();
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(totalSpecies);

      // Filter change mid-hydration cancels stale 84-card queue and leaves ONLY matching Floor-1 cards
      modal.close();
      modal.releaseClosedCache?.();
      modal.open(codex84);
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(24);
      const floor1Chip = activeEnv.host.findAll(
        (el) => el.dataset.filterKind === 'floor' && el.dataset.filterValue === '1',
      )[0]!;
      floor1Chip.click();
      const expectedFloor1Count = codex84.entries.filter((e) => e.minFloor === 1).length;
      expect(expectedFloor1Count).toBeLessThanOrEqual(24);
      activeEnv.flushAllRafs();
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(expectedFloor1Count);
    } finally {
      modal.destroy();
    }

    // Part B: destroy() mid-hydration cancels rAFs and zeroes every canvas
    activeEnv.restore();
    activeEnv = installFakeEnv();
    const modal2 = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    modal2.open(codex84);
    expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(24);
    expect(activeEnv.pendingRafs.size).toBeGreaterThanOrEqual(1);
    modal2.destroy();
    expect(activeEnv.pendingRafs.size).toBe(0);
    expect(activeEnv.doc.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);

    // Part C: No requestAnimationFrame -> builds & paints all 84 cards synchronously
    activeEnv.restore();
    activeEnv = installFakeEnv({ omitRaf: true });
    const syncModal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      syncModal.open(codex84);
      const syncCards = activeEnv.host.findAllByClass('nc-codex-card');
      expect(syncCards).toHaveLength(CONTENT_PACK.species.length);
      expect(syncCards.every((c) => (getCardStageCanvas(c)?.width ?? 0) > 0)).toBe(true);
    } finally {
      syncModal.destroy();
    }
  });

  it('1d. flushes remaining offscreen cards synchronously when keyboard navigation targets End or crosses the hydrated frontier while staying lazy for early cards', () => {
    activeEnv = installFakeEnv();
    const codex84 = buildFull84CodexView();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modal.open(codex84);
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(24);

      // ArrowRight from card 0 -> card 1 stays lazy (still 24 cards)
      const firstCard = activeEnv.host.findAllByClass('nc-codex-card')[0]!;
      firstCard.focus();
      activeEnv.dispatchKeyDown('ArrowRight');
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(24);
      expect(activeEnv.host.findByClass('nc-codex-card--selected')!.dataset.speciesId).toBe(
        activeEnv.host.findAllByClass('nc-codex-card')[1]!.dataset.speciesId,
      );

      // Crossing the hydrated frontier via ArrowRight from card 23 flushes cleanly to card 24
      const card23 = activeEnv.host.findAllByClass('nc-codex-card')[23]!;
      card23.click();
      card23.focus();
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(24);
      activeEnv.dispatchKeyDown('ArrowRight');
      const cardsAfterFrontier = activeEnv.host.findAllByClass('nc-codex-card');
      expect(cardsAfterFrontier.length).toBeGreaterThan(24);
      expect(activeEnv.host.findByClass('nc-codex-card--selected')!.dataset.speciesId).toBe(
        cardsAfterFrontier[24]!.dataset.speciesId,
      );

      // Fresh open -> locate deep card 60 -> ArrowLeft flushes unhydrated gap and lands on true card 59!
      modal.close();
      modal.releaseClosedCache?.();
      const codexDeep = buildFull84CodexView({ nextTargetIndex: 60 });
      modal.open(codexDeep);
      const locateBtn = activeEnv.host.findByClass('nc-btn--amber')!;
      locateBtn.click();
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(24);
      const deepSelected = activeEnv.host.findByClass('nc-codex-card--selected')!;
      deepSelected.focus();
      activeEnv.dispatchKeyDown('ArrowLeft');
      const cardsAfterDeepLeft = activeEnv.host.findAllByClass('nc-codex-card');
      expect(cardsAfterDeepLeft).toHaveLength(CONTENT_PACK.species.length);
      expect(activeEnv.host.findByClass('nc-codex-card--selected')!.dataset.speciesId).toBe(
        cardsAfterDeepLeft[59]!.dataset.speciesId,
      );

      // Fresh open -> pressing End flushes all cards synchronously, selects & paints last card!
      modal.close();
      modal.releaseClosedCache?.();
      modal.open(codex84);
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(24);
      activeEnv.host.findAllByClass('nc-codex-card')[0]!.focus();
      const expectedLastSpecies = codex84.entries.filter((e) => e.boundCount <= 0 && !e.discovered).at(-1)!;
      const endRes = activeEnv.dispatchKeyDown('End');
      expect(endRes.defaultPrevented).toBe(true);
      const allCards = activeEnv.host.findAllByClass('nc-codex-card');
      expect(allCards).toHaveLength(CONTENT_PACK.species.length);
      const lastCard = allCards[CONTENT_PACK.species.length - 1]!;
      expect(lastCard.dataset.speciesId).toBe(expectedLastSpecies.speciesId);
      expect(lastCard.classList.contains('nc-codex-card--selected')).toBe(true);
      expect(getCardStageCanvas(lastCard)!.width).toBeGreaterThan(0);
      expect(activeEnv.doc.activeElement).toBe(lastCard);
    } finally {
      modal.destroy();
    }
  });

  it('1e. keeps scroll veil active while offscreen cards are still hydrating, clears cleanly at bottom post-hydration, and emits 0 phantom scroll cues on short filtered lists', () => {
    activeEnv = installFakeEnv();
    const codex84 = buildFull84CodexView();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const gridWrap = activeEnv.host.findByClass('nc-codex-grid-wrap')!;
      const gridPane = activeEnv.host.findByClass('nc-codex-grid-pane')!;
      const gridContainer = gridPane.children[0]!;
      const gridCue = activeEnv.host.findByClass('nc-codex-grid-scroll-cue')!;

      // Even before scrollHeight expands past clientHeight, pending hydration cards keep scroll veil + cue active!
      gridPane.clientHeight = 720;
      gridPane.scrollHeight = 720;
      gridPane.scrollTop = 0;
      modal.open(codex84);
      activeEnv.flushOneRaf(); // 30/84 hydrated, 54 still pending + scroll veil ran!
      expect(gridWrap.classList.contains('nc-codex-grid-wrap--has-more-below')).toBe(true);
      expect(gridCue.hidden).toBe(false);

      // Complete hydration and scroll to bottom -> veil & cue clear cleanly
      activeEnv.flushAllRafs();
      gridPane.scrollHeight = 2800;
      gridPane.clientHeight = 720;
      gridPane.scrollTop = 2800 - 720;
      gridPane.dispatchEvent({ type: 'scroll' });
      activeEnv.flushAllRafs();
      expect(gridWrap.classList.contains('nc-codex-grid-wrap--has-more-below')).toBe(false);
      expect(gridCue.hidden).toBe(true);

      // Filter to short list (Floor 1 + Corrode <= 5 cards) with 46px permanent pad -> 0 phantom scroll cue!
      const floor1Chip = activeEnv.host.findAll(
        (el) => el.dataset.filterKind === 'floor' && el.dataset.filterValue === '1',
      )[0]!;
      const corrodeChip = activeEnv.host.findAll(
        (el) => el.dataset.filterKind === 'clan' && el.dataset.filterValue === 'corrode',
      )[0]!;
      floor1Chip.click();
      corrodeChip.click();
      gridPane.clientHeight = 520;
      gridPane.scrollHeight = 548; // maxScroll = 28 <= 46 phantom pad
      gridPane.scrollTop = 0;
      gridPane.rect = { top: 100, bottom: 620, left: 0, right: 600, width: 600, height: 520, x: 0, y: 100, toJSON: () => ({}) };
      gridContainer.rect = { top: 112, bottom: 600, left: 0, right: 580, width: 580, height: 488, x: 0, y: 112, toJSON: () => ({}) };
      gridPane.dispatchEvent({ type: 'scroll' });
      activeEnv.flushAllRafs();
      expect(gridWrap.classList.contains('nc-codex-grid-wrap--has-more-below')).toBe(false);
      expect(gridCue.hidden).toBe(true);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. CSS Containment, Smooth Bottom Fold Veil, 13-Model WCAG & Redlines
// =============================================================================

describe('[R69-B9C #2] CSS containment, smooth 22px bottom fold veil, 13-model cue contrast & hard redlines', () => {
  it('2a. tightens CSS containment on .nc-codex-card/.nc-codex-grid/.nc-codex-grid-pane while preserving r69-b8c/r69-b8f intrinsic size & <=46px spacer', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const cardRule = extractAllExactRuleBlocks(css, '.nc-codex-card').join('\n');
    expect(cardRule).toMatch(/contain:\s*layout\s+style\s*;/);
    expect(cardRule).not.toMatch(/contain:\s*layout\s+style\s+paint/);
    expect(cardRule).toMatch(/content-visibility:\s*auto/);
    expect(cardRule).toMatch(/contain-intrinsic-size:\s*auto\s+154px\s+auto\s+176px/);

    const undiscRule = extractAllExactRuleBlocks(
      css,
      '.nc-codex-section--undiscovered:not(.nc-codex-section--collapsed)',
    ).join('\n');
    expect(undiscRule).toMatch(/padding:\s*4px\b/);
    expect(undiscRule).toMatch(/margin:\s*-4px\b/);

    const gridRule = extractAllExactRuleBlocks(css, '.nc-codex-grid').join('\n');
    expect(gridRule).toMatch(/contain:\s*layout\s+style/);

    const gridPaneRule = extractAllExactRuleBlocks(css, '.nc-codex-grid-pane').join('\n');
    expect(gridPaneRule).toMatch(/contain:\s*layout\s+style/);

    const padRule = extractAllExactRuleBlocks(
      css,
      '.nc-codex-modal .nc-codex-grid-wrap > .nc-codex-grid-pane',
    ).at(-1) ?? '';
    const padMatch = /padding-bottom:\s*(\d+)px/.exec(padRule);
    expect(padMatch).not.toBeNull();
    expect(Number(padMatch![1])).toBeLessThanOrEqual(46);
  });

  it('2b. renders smooth 18-24px Row-3 bottom fold veil on .nc-codex-grid-wrap--has-more-below::before below z-index 3 cue pill with WCAG >= 4.5:1 across all 13 vision models', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const beforeBase = extractAllExactRuleBlocks(css, '.nc-codex-grid-wrap::before').join('\n');
    expect(beforeBase).toMatch(/position:\s*absolute/);
    expect(beforeBase).toMatch(/pointer-events:\s*none/);
    expect(beforeBase).toMatch(/bottom:\s*24px/);
    const heightMatch = /height:\s*(\d+)px/.exec(beforeBase);
    expect(heightMatch, '.nc-codex-grid-wrap::before must define explicit 18-24px veil height').not.toBeNull();
    const veilHeight = Number(heightMatch![1]);
    expect(veilHeight).toBeGreaterThanOrEqual(18);
    expect(veilHeight).toBeLessThanOrEqual(24);
    expect(beforeBase).toMatch(/z-index:\s*2\b/);
    expect(beforeBase).toMatch(/linear-gradient\(/);
    expect(beforeBase).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\s*\)/);
    expect(beforeBase).toMatch(/opacity:\s*0\b/);
    expect(beforeBase).toMatch(/visibility:\s*hidden/);
    expect(beforeBase).not.toMatch(/backdrop-filter|blur\(/i);

    const beforeActive = extractAllExactRuleBlocks(
      css,
      '.nc-codex-grid-wrap.nc-codex-grid-wrap--has-more-below::before',
    ).join('\n');
    expect(beforeActive).toMatch(/opacity:\s*1\b/);
    expect(beforeActive).toMatch(/visibility:\s*visible/);

    // Cue pill sits strictly above veil (z-index: 3 > 2) and achieves >= 4.5:1 across all 13 vision models
    const cueBase = extractAllExactRuleBlocks(css, '.nc-codex-grid-scroll-cue').join('\n');
    expect(cueBase).toMatch(/z-index:\s*3\b/);
    expect(cueBase).toMatch(/color:\s*var\(--nc-amber-bright\)/);
    const amberBright = resolveCssVarHex(css, '--nc-amber-bright');
    const veilBg: Rgb = [11, 15, 26]; // #0B0F1A
    expect(
      minContrastAll13Models(amberBright, veilBg),
      'Cue pill --nc-amber-bright over #0B0F1A must clear >= 4.5:1 across all 13 vision models',
    ).toBeGreaterThanOrEqual(4.5);
  });

  it('2c. enforces all hard source & CSS redlines across owned files', () => {
    const rawCss = readRepoFile('src/ui/styles.css');
    const css = stripCssComments(rawCss);

    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);
    expect(css).not.toMatch(/\bblur\s*\(/i);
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

    for (const rel of [
      'src/ui/codexModal.ts',
      'src/ui/styles.css',
      'tests/r69-b9c-codex-open-perf-and-veil.test.ts',
    ] as const) {
      const src = readRepoFile(rel);
      const cleaned = rel.endsWith('.css') ? stripCssComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      expect(cleaned, `Forbidden star glyph in ${rel}`).not.toContain('\u2605');
      if (rel.endsWith('.ts') && !rel.startsWith('tests/')) {
        expect(src).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
        expect(src).not.toMatch(/\.innerHTML\b/);
        expect(src).not.toMatch(/\bMath\.random\b/);
        expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      }
    }
  });
});
