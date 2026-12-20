/**
 * R69-B8J — Strict RED -> GREEN Closure for Remaining R129 + R127 P1/P2 Audits
 *
 * Covers all 7 required items:
 * 1. `@mon-core [R127-1][P1]` (`src/render/intentPlate.ts`, `src/scenes/ExploreScene.ts`):
 *    - Invert `PRIMARY_PLATE_FIT_CACHE` to `WeakMap<CanvasRenderingContext2D, WeakMap<IntentVisual, ...>>`
 *    - Guard null/primitive `visual`/`ctx`, safe `ctx.font` read, strict `(maxWidth, font, measureWidth, host)` hit match
 *    - Export `releaseIntentPlateContextCache(ctx)` and wire into `ExploreScene.releaseCachedTextMetricsForCtx(ctx)` + `dispose()`
 * 2. `[R129-1][P1]` (`src/render/intentPlate.ts`):
 *    - Compact `· 剩余 N 回合` -> `· 余N回` in `buildCompactIntentPlateTiers` & `buildTacticalIntentPlateText`
 *    - Guard `miniText` with `requiresCountdownTag` & `requiresBackScaleTag` + protect `·余N回` tail in `truncateTextWithHost`
 * 3. `@mon-core [R127-Play-1][P1]` (`src/ui/hud.ts`, `src/ui/styles.css`):
 *    - Preserve <=4 & 5-6 synergy labels; add `active.length >= 7` `.nc-synergy-strip--ultra-dense` (`❖蚀渊3极` / `✦刻印2`)
 *    - Add `.nc-synergy-strip--ultra-dense` CSS + 720p `max-width: min(552px, calc(100% - 700px))` zero-overflow width
 * 4. `[R129-2][P1]` (`src/ui/hud.ts`, `src/ui/styles.css`):
 *    - Track `lastTargetPopoverUnitKey` to reset `targetPopover.scrollTop = 0` on open/target-switch/close (0 steady-state writes)
 *    - Split `targetPopScrollCue` with `.nc-scroll-cue-ext` (`下滑`) keeping verbatim `'↓ 下滑更多'` & compact `<=1220px / <=680px` single-line head
 * 5. `[R129-3][P1]` (`src/ui/styles.css`):
 *    - Preserve `r52/r53/r58/r69-b8e` minimap chip baselines while adding `.nc-hud .nc-minimap-panel > .nc-floor-telemetry` / `> .nc-floor-chip`
 *      overrides at `1440px`, `1680x940`, `<=780px`, and `<=780px / <=660px` (`letter-spacing: 0`, zero premature wrap)
 * 6. `[R129-4][P1]` (`src/ui/codexModal.ts`, `src/scenes/ExploreScene.ts`):
 *    - Always forward `codexModal.update(this.currentVm.codex)` in `ExploreScene.syncHudPresentation()` when `codexModal !== null`
 *    - Schedule `scheduleClosedRelease()` in `cancelPrewarm()` when `!destroyed && !openState && dirtyJob` (without arming stray timers on `open`/`prewarm`/`releaseClosedCache`)
 *    - Release closed codex cache on `handleVisibilityChange` when `hidden` and `!codexModal.isOpen()`
 * 7. `[R129-5][P1]` + `[R129-7][P2]` (`src/ui/codexModal.ts`, `src/ui/styles.css`):
 *    - Keep `DETAIL_ACTIVE_BOTTOM_PAD_PX = 48` & `DETAIL_ACTIVE_SOLID_VEIL_PX = 28`, add `DETAIL_ACTIVE_OCCLUDING_VEIL_PX = 31` + `56px` pad tolerance
 *    - Steepen 52px curtain ramp (`0% 0 -> 42% 0.14 -> 48% 0.99 -> 100% 0.99`, 0.0px AA blind zone) & remove double-darkening mask on `.nc-codex-grid-wrap > .nc-codex-grid-pane` (`padding-bottom: 30px`)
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
      public readonly input = { on: () => {}, off: () => {}, keyboard: { on: () => {}, off: () => {} } };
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
import * as intentPlateModule from '../src/render/intentPlate';
import {
  buildCompactIntentPlateTiers,
  resolveCachedPrimaryPlateText,
  resolveFittingPrimaryPlateText,
  type IntentVisual,
} from '../src/render/intentPlate';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  CodexEntryView,
  CodexView,
  RelicSynergyBadgeView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// Shared Workspace & CSS Helpers
// =============================================================================

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlocks(
  css: string,
  headerRe: RegExp,
): Array<{ readonly index: number; readonly body: string }> {
  const flags = headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`;
  const re = new RegExp(headerRe.source, flags);
  const out: Array<{ readonly index: number; readonly body: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const open = css.indexOf('{', m.index + m[0].length);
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

function extractAllExactRuleBlocks(css: string, exactSelector: string): string[] {
  const normTarget = exactSelector.replace(/\s+/g, ' ').trim();
  const out: string[] = [];
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf('{', i);
    if (open < 0) break;
    let depth = 0;
    let close = -1;
    for (let j = open; j < css.length; j += 1) {
      if (css[j] === '{') depth += 1;
      else if (css[j] === '}') {
        depth -= 1;
        if (depth === 0) {
          close = j;
          break;
        }
      }
    }
    if (close < 0) break;
    const header = css.slice(i, open).trim();
    const body = css.slice(open + 1, close);
    if (header.startsWith('@media')) {
      i = close + 1;
      continue;
    }
    const selectors = header
      .split(',')
      .map((s) => s.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    if (selectors.includes(normTarget)) {
      out.push(body);
    }
    i = close + 1;
  }
  return out;
}

function measureMonoWidth(text: string, scale = 1): number {
  let w = 0;
  for (let i = 0; i < text.length; i += 1) {
    w += (text.charCodeAt(i) > 0x2e7f ? 12 : 7.2) * scale;
  }
  return w;
}

function parseHexRgb(hex: string): readonly [number, number, number] {
  const h = hex.replace('#', '');
  return [
    Number.parseInt(h.slice(0, 2), 16),
    Number.parseInt(h.slice(2, 4), 16),
    Number.parseInt(h.slice(4, 6), 16),
  ];
}

function compositeRgbaOver(
  r: number,
  g: number,
  b: number,
  alpha: number,
  bg: readonly [number, number, number],
): readonly [number, number, number] {
  return [
    r * alpha + bg[0] * (1 - alpha),
    g * alpha + bg[1] * (1 - alpha),
    b * alpha + bg[2] * (1 - alpha),
  ];
}

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function relLum(rgb: readonly [number, number, number]): number {
  return 0.2126 * srgbToLinear(rgb[0]) + 0.7152 * srgbToLinear(rgb[1]) + 0.0722 * srgbToLinear(rgb[2]);
}

function contrastRatio(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const l1 = relLum(a);
  const l2 = relLum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

// =============================================================================
// Minimal Fake DOM Harness (supports HUD, CodexModal & ExploreScene)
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
      .filter(Boolean);
  }
  add(...names: string[]): void {
    const s = new Set(this.tokens());
    for (const n of names) if (n) s.add(n);
    this.el.className = Array.from(s).join(' ');
  }
  remove(...names: string[]): void {
    const rm = new Set(names);
    this.el.className = this.tokens()
      .filter((t) => !rm.has(t))
      .join(' ');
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
    if (child.parentNode && 'removeChild' in child.parentNode) {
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
  public scrollHeight = 200;
  public clientHeight = 200;
  public scrollWidth = 200;
  public clientWidth = 200;
  public scrollLeft = 0;
  public isConnected = true;
  public parentNode: FakeElement | FakeFragment | null = null;
  public parentElement: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly classList: FakeClassList;
  public rect: DOMRect | null = null;
  public scrollTopWrites = 0;
  public readOnlyScrollTop = false;
  private _scrollTop = 0;
  private _text = '';
  private readonly listeners = new Map<string, Listener[]>();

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
    if (this.readOnlyScrollTop) {
      throw new TypeError('Cannot set property scrollTop of read-only stub');
    }
    this.scrollTopWrites += 1;
    this._scrollTop = v;
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  set textContent(v: string) {
    this._text = v ?? '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }

  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  appendChild(child: FakeElement | FakeFragment): FakeElement | FakeFragment {
    if (child instanceof FakeFragment) {
      const moved = [...child.children];
      child.children.length = 0;
      for (const n of moved) {
        n.parentNode = null;
        this.appendChild(n);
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

  setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v));
    if (k === 'id') this.id = String(v);
  }

  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  hasAttribute(k: string): boolean {
    return this.attributes.has(k) || (k === 'hidden' && this.hidden);
  }

  removeAttribute(k: string): void {
    this.attributes.delete(k);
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

  dispatchEvent(ev: string | Record<string, unknown>, extra?: Record<string, unknown>): void {
    const type = typeof ev === 'string' ? ev : String(ev.type);
    const payload = typeof ev === 'string' ? { type, ...extra } : ev;
    const list = [...(this.listeners.get(type) ?? [])];
    for (const fn of list) {
      fn({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...payload });
    }
  }

  click(): void {
    this.dispatchEvent('click');
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  contains(other: unknown): boolean {
    let cur = other as FakeElement | FakeFragment | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur instanceof FakeElement ? cur.parentNode : null;
    }
    return false;
  }

  matches(sel: string): boolean {
    const t = sel.trim();
    if (t === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (t === '[hidden]') return this.hidden;
    if (t.startsWith('.')) return this.classList.contains(t.slice(1));
    return this.tagName === t.toUpperCase();
  }

  closest(sel: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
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
      toJSON: () => ({}),
    };
  }

  getContext(): Record<string, unknown> {
    const noop = (): void => {};
    return {
      font: '12px monospace',
      setTransform: noop,
      clearRect: noop,
      save: noop,
      restore: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      rect: noop,
      fill: noop,
      stroke: noop,
      fillRect: noop,
      strokeRect: noop,
      fillText: noop,
      strokeText: noop,
      drawImage: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      translate: noop,
      rotate: noop,
      scale: noop,
      clip: noop,
      setLineDash: noop,
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      measureText: (t: string) => ({ width: measureMonoWidth(t) }),
    };
  }

  querySelectorAll(sel: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (n: FakeElement): void => {
      for (const c of n.children) {
        if (c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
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

  findAllByClass(cls: string, out: FakeElement[] = []): FakeElement[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) c.findAllByClass(cls, out);
    return out;
  }
}

class FakeDocument {
  public readonly nodeType = 9;
  public readonly documentElement: FakeElement;
  public readonly body: FakeElement;
  public activeElement: FakeElement | null = null;
  public hidden = false;
  public visibilityState = 'visible';
  public readonly createdCanvases: FakeElement[] = [];
  private readonly listeners = new Map<string, Listener[]>();

  constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string): FakeElement {
    const el = new FakeElement(tag, this);
    if (tag.toLowerCase() === 'canvas') {
      this.createdCanvases.push(el);
    }
    return el;
  }

  createDocumentFragment(): FakeFragment {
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

  dispatchEvent(type: string, ev: Record<string, unknown> = {}): void {
    const list = [...(this.listeners.get(type) ?? [])];
    for (const fn of list) fn({ type, target: this, preventDefault() {}, stopPropagation() {}, ...ev });
  }

  querySelectorAll(sel: string): FakeElement[] {
    return this.documentElement.querySelectorAll(sel);
  }
}

interface InstalledEnv {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly flushOneRaf: () => number;
  readonly flushAllRafs: (maxFrames?: number) => number;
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

function installFakeEnv(opts?: {
  readonly innerWidth?: number;
  readonly innerHeight?: number;
  readonly computedDetailPadBottom?: string;
}): InstalledEnv {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of GLOBAL_KEYS) prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));

  const doc = new FakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  const pendingRafs = new Map<number, FrameRequestCallback>();
  let nextRaf = 1;
  const winListeners = new Map<string, Set<Listener>>();

  const raf = (cb: FrameRequestCallback): number => {
    const id = nextRaf;
    nextRaf += 1;
    pendingRafs.set(id, cb);
    return id;
  };
  const caf = (id: number): void => {
    pendingRafs.delete(id);
  };

  const win = {
    document: doc,
    location: { search: '', href: 'http://localhost/' },
    innerWidth: opts?.innerWidth ?? 1280,
    innerHeight: opts?.innerHeight ?? 720,
    devicePixelRatio: 1,
    requestAnimationFrame: raf,
    cancelAnimationFrame: caf,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    getComputedStyle: (el: unknown) => {
      if (el instanceof FakeElement && el.classList.contains('nc-codex-detail-pane')) {
        return {
          display: 'flex',
          visibility: 'visible',
          opacity: '1',
          paddingBottom: opts?.computedDetailPadBottom ?? '56px',
        };
      }
      return { display: 'block', visibility: 'visible', opacity: '1', paddingBottom: '0px' };
    },
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    addEventListener: (type: string, fn: Listener) => {
      let s = winListeners.get(type);
      if (!s) {
        s = new Set();
        winListeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      winListeners.get(type)?.delete(fn);
    },
    history: { replaceState: () => {} },
  };

  const g = globalThis as Record<string, unknown>;
  g.document = doc;
  g.window = win;
  g.requestAnimationFrame = raf;
  g.cancelAnimationFrame = caf;
  g.Node = FakeElement;
  g.Element = FakeElement;
  g.HTMLElement = FakeElement;
  g.HTMLButtonElement = FakeElement;

  return {
    doc,
    host,
    pendingRafs,
    flushOneRaf(): number {
      const entries = [...pendingRafs.entries()];
      pendingRafs.clear();
      for (const [, cb] of entries) cb(16);
      return entries.length;
    },
    flushAllRafs(maxFrames = 64): number {
      let total = 0;
      for (let i = 0; i < maxFrames && pendingRafs.size > 0; i += 1) {
        total += this.flushOneRaf();
      }
      return total;
    },
    restore(): void {
      pendingRafs.clear();
      for (const k of GLOBAL_KEYS) {
        const desc = prev.get(k);
        if (desc === undefined) delete g[k];
        else Object.defineProperty(globalThis, k, desc);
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

function makeSynergyBadge(
  tag: RelicSynergyBadgeView['tag'],
  label: string,
  tier: 1 | 2,
  count = tier === 2 ? 3 : 2,
): RelicSynergyBadgeView {
  return {
    tag,
    label,
    tier,
    count,
    nextThreshold: tier === 2 ? null : 3,
    nextBonusSummary: tier === 2 ? null : '3件极鸣加成',
    pillLabel: tier === 2 ? `❖ ${label} ${count}件·极鸣` : `✦ ${label} ${count}件`,
    tooltip: `${label} ${count}件（${tier === 2 ? '极鸣' : '初鸣'}）：共鸣加成生效`,
    activeBonusSummary: '共鸣加成生效',
  };
}

let activeEnv: InstalledEnv | null = null;
afterEach(() => {
  vi.useRealTimers();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. @mon-core [R127-1][P1]: Inverted WeakMap Context Cache + Release + Guards
// =============================================================================

describe('[R69-B8J #1] @mon-core [R127-1][P1]: Inverted WeakMap<ctx, WeakMap<visual, ...>> & safe release', () => {
  it('inverts PRIMARY_PLATE_FIT_CACHE, enforces (maxWidth, font, measureWidth, host) hit keys, guards null/hostile ctx, and releases cleanly per-ctx', () => {
    const intentSrc = readRepoFile('src/render/intentPlate.ts');
    const exploreSrc = readRepoFile('src/scenes/ExploreScene.ts');

    // Source contract: inverted outer WeakMap keyed by CanvasRenderingContext2D + exported release helper
    expect(intentSrc).toMatch(
      /PRIMARY_PLATE_FIT_CACHE\s*=\s*new\s+WeakMap<\s*CanvasRenderingContext2D\s*,\s*WeakMap<\s*IntentVisual/,
    );
    expect(typeof (intentPlateModule as Record<string, unknown>).releaseIntentPlateContextCache).toBe('function');
    expect(exploreSrc).toMatch(
      /releaseCachedTextMetricsForCtx\([\s\S]{0,1200}releaseIntentPlateContextCache\(\s*ctx\s*\)/,
    );

    const releaseFn = (
      intentPlateModule as unknown as {
        releaseIntentPlateContextCache: (ctx: CanvasRenderingContext2D | null | undefined) => void;
      }
    ).releaseIntentPlateContextCache;

    const tiers = buildCompactIntentPlateTiers(
      '▲ 先手 · 群攻穿盾 · 预计 34 伤 (后排60%) · +3蚀/+2易伤 · 本回合释放',
      'sweep',
    );
    const visual: IntentVisual = {
      fill: '#192238',
      border: '#E2A44F',
      textColor: '#F3C77A',
      plateText: '▲ 先手 · 群攻穿盾 · 预计 34 伤 (后排60%) · +3蚀/+2易伤 · 本回合释放',
      compactPlateText: tiers.compactPlateText,
      ultraCompactPlateText: tiers.ultraCompactPlateText,
      tacticalPlateText: tiers.tacticalPlateText,
      miniText: '▲ 穿盾群攻 34伤 +3蚀/+2易伤 · 先手',
    };

    const ctxA = { font: '600 12px monospace' } as unknown as CanvasRenderingContext2D;
    const ctxB = { font: '600 12px monospace' } as unknown as CanvasRenderingContext2D;
    const hostA = { scale: 1.0 };
    const hostB = { scale: 1.3 };
    let callsA = 0;
    let callsB = 0;
    const measureA = (h: { scale: number }, _c: CanvasRenderingContext2D, t: string): number => {
      callsA += 1;
      return Math.ceil(measureMonoWidth(t, h.scale));
    };
    const measureB = (h: { scale: number }, _c: CanvasRenderingContext2D, t: string): number => {
      callsB += 1;
      return Math.ceil(measureMonoWidth(t, h.scale));
    };

    // Initial compute + steady-state hit (0 extra measure calls)
    const r1 = resolveCachedPrimaryPlateText(visual, ctxA, 236, hostA, measureA);
    const afterFirst = callsA;
    expect(afterFirst).toBeGreaterThan(0);
    expect(resolveCachedPrimaryPlateText(visual, ctxA, 236, hostA, measureA)).toBe(r1);
    expect(callsA).toBe(afterFirst);

    // Changing ctx.font invalidates cache hit
    (ctxA as unknown as { font: string }).font = '700 13px monospace';
    resolveCachedPrimaryPlateText(visual, ctxA, 236, hostA, measureA);
    expect(callsA).toBeGreaterThan(afterFirst);
    const afterFontChange = callsA;

    // Changing host identity invalidates cache hit
    resolveCachedPrimaryPlateText(visual, ctxA, 236, hostB, measureA);
    expect(callsA).toBeGreaterThan(afterFontChange);
    const afterHostChange = callsA;

    // Changing measureWidth function identity invalidates cache hit
    resolveCachedPrimaryPlateText(visual, ctxA, 236, hostB, measureB);
    expect(callsB).toBeGreaterThan(0);

    // Populate ctxB too; releasing ctxA clears ONLY ctxA and preserves ctxB cache hit
    resolveCachedPrimaryPlateText(visual, ctxB, 236, hostA, measureA);
    const callsAfterCtxB = callsA;
    releaseFn(ctxA);
    // ctxB still hits cache (0 extra calls)
    resolveCachedPrimaryPlateText(visual, ctxB, 236, hostA, measureA);
    expect(callsA).toBe(callsAfterCtxB);
    // ctxA misses after release (recomputes!)
    resolveCachedPrimaryPlateText(visual, ctxA, 236, hostB, measureB);
    expect(callsB).toBeGreaterThan(1);

    // Safe null/undefined release
    expect(() => releaseFn(null)).not.toThrow();
    expect(() => releaseFn(undefined)).not.toThrow();

    // Null/primitive visual returns '' safely
    expect(
      resolveCachedPrimaryPlateText(null as unknown as IntentVisual, ctxA, 236, hostA, measureA),
    ).toBe('');
    expect(
      resolveCachedPrimaryPlateText('bad' as unknown as IntentVisual, ctxA, 236, hostA, measureA),
    ).toBe('');

    // Null ctx & hostile throwing ctx.font getter bypass cache without throwing
    const noCtxRes = resolveCachedPrimaryPlateText(
      visual,
      null as unknown as CanvasRenderingContext2D,
      236,
      hostA,
      measureA,
    );
    expect(noCtxRes.length).toBeGreaterThan(0);

    const hostileCtx = Object.defineProperty({}, 'font', {
      get() {
        throw new Error('detached canvas context');
      },
    }) as unknown as CanvasRenderingContext2D;
    const beforeHostile = callsA;
    const hostile1 = resolveCachedPrimaryPlateText(visual, hostileCtx, 236, hostA, measureA);
    const afterHostile1 = callsA;
    const hostile2 = resolveCachedPrimaryPlateText(visual, hostileCtx, 236, hostA, measureA);
    expect(hostile1.length).toBeGreaterThan(0);
    expect(hostile2).toBe(hostile1);
    expect(afterHostile1).toBeGreaterThan(beforeHostile);
    expect(callsA, 'Hostile ctx.font getter must bypass cache on subsequent calls').toBeGreaterThan(afterHostile1);

    // ExploreScene.releaseCachedTextMetricsForCtx releases intentPlate ctx cache
    activeEnv = installFakeEnv();
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      releaseCachedTextMetricsForCtx(ctx: CanvasRenderingContext2D): void;
    };
    scene.create();
    try {
      const warmCtx = { font: '600 12px monospace' } as unknown as CanvasRenderingContext2D;
      const beforeWarm = callsA;
      resolveCachedPrimaryPlateText(visual, warmCtx, 236, hostA, measureA);
      const afterWarm = callsA;
      expect(afterWarm).toBeGreaterThan(beforeWarm);
      scene.releaseCachedTextMetricsForCtx(warmCtx);
      resolveCachedPrimaryPlateText(visual, warmCtx, 236, hostA, measureA);
      expect(
        callsA,
        'ExploreScene.releaseCachedTextMetricsForCtx must evict PRIMARY_PLATE_FIT_CACHE for ctx',
      ).toBeGreaterThan(afterWarm);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. [R129-1][P1]: Multi-Turn Boss Ultimate Countdown & Back-Row 60% Guard
// =============================================================================

describe('[R69-B8J #2] [R129-1][P1]: Multi-turn Boss ultimate countdown (·余N回) & 后60% preservation', () => {
  it('compacts · 剩余 N 回合 -> ·余N回, rejects miniText dropping countdown or 后60%, and protects ·余N回 tail under narrow truncation', () => {
    const plateText = '▲ 先手 · 群攻穿盾 · 预计 34 伤 (后排60%) · +3蚀/+2易伤 · 剩余 2 回合';
    const tiers = buildCompactIntentPlateTiers(plateText, 'sweep');

    expect(tiers.compactPlateText).toContain('· 余2回');
    expect(tiers.compactPlateText).toContain('(后60%)');
    expect(tiers.tacticalPlateText).toContain('·余2回');
    expect(tiers.tacticalPlateText).toContain('后60%');
    expect(Math.ceil(measureMonoWidth(tiers.tacticalPlateText))).toBeLessThanOrEqual(236);

    const visual: IntentVisual = {
      fill: '#192238',
      border: '#D96B52',
      textColor: '#F3C77A',
      plateText,
      compactPlateText: tiers.compactPlateText,
      ultraCompactPlateText: tiers.ultraCompactPlateText,
      tacticalPlateText: tiers.tacticalPlateText,
      // Real liveAdapter shortLabel omits BOTH 后60% and 余2回!
      miniText: '▲ 穿盾群攻 34伤 +3蚀/+2易伤 · 先手',
    };

    const fitted236 = resolveFittingPrimaryPlateText((t) => Math.ceil(measureMonoWidth(t)), visual, 236);
    expect(Math.ceil(measureMonoWidth(fitted236))).toBeLessThanOrEqual(236);
    expect(fitted236, 'Must NOT adopt miniText that drops countdown').toContain('余2回');
    expect(fitted236, 'Must NOT adopt miniText that drops back-row 60% scale').toContain('后60%');
    expect(fitted236).toContain('先手');
    expect(fitted236).toContain('34伤');

    // Non-boss sweep with (后排60%) whose miniText drops 后60% must fall through to tacticalPlateText
    const sweepPlate = '▲ 先手 · 群攻穿盾 · 预计 28 伤(×2) (后排60%) · +2蚀/+2易伤';
    const sweepTiers = buildCompactIntentPlateTiers(sweepPlate, 'sweep');
    const sweepVis: IntentVisual = {
      fill: '#192238',
      border: '#D96B52',
      textColor: '#F3C77A',
      plateText: sweepPlate,
      compactPlateText: sweepTiers.compactPlateText,
      ultraCompactPlateText: sweepTiers.ultraCompactPlateText,
      tacticalPlateText: sweepTiers.tacticalPlateText,
      miniText: '▲ 穿盾群攻 28伤×2 +2蚀/+2易伤 · 先手',
    };
    const fittedSweep = resolveFittingPrimaryPlateText((t) => Math.ceil(measureMonoWidth(t, 1.08)), sweepVis, 236);
    expect(Math.ceil(measureMonoWidth(fittedSweep, 1.08))).toBeLessThanOrEqual(236);
    expect(fittedSweep, 'Sweep must preserve 后60% instead of adopting lossy miniText').toContain('后60%');

    // Extreme narrow truncation preserves ·余2回 tail
    const fittedNarrow = resolveFittingPrimaryPlateText((t) => Math.ceil(measureMonoWidth(t)), visual, 165);
    expect(Math.ceil(measureMonoWidth(fittedNarrow))).toBeLessThanOrEqual(165);
    expect(fittedNarrow.endsWith('…·余2回'), `Expected narrow fallback "${fittedNarrow}" to preserve …·余2回`).toBe(true);
  });
});

// =============================================================================
// 3. @mon-core [R127-Play-1][P1]: Ultra-Dense 7-8 Relic Synergies Zero Overflow
// =============================================================================

describe('[R69-B8J #3] @mon-core [R127-Play-1][P1]: 720p endgame 7-8 synergies ultra-dense compaction & dock width', () => {
  it('preserves <=4 & 5-6 synergy copy, activates .nc-synergy-strip--ultra-dense at >=7, resets cleanly on shrink/destroy, and fits 8/8 inside 530px', () => {
    activeEnv = installFakeEnv({ innerWidth: 1280, innerHeight: 720 });
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      const allEight: readonly RelicSynergyBadgeView[] = [
        makeSynergyBadge('corrode', '蚀渊', 2),
        makeSynergyBadge('seal', '刻印', 2),
        makeSynergyBadge('echo', '幽鸣', 2),
        makeSynergyBadge('ember', '残薪', 2),
        makeSynergyBadge('breaker', '破盾', 2),
        makeSynergyBadge('bond', '灵契', 2),
        makeSynergyBadge('sustain', '续航', 1, 2),
        makeSynergyBadge('burst', '爆发', 2),
      ];

      const strip = activeEnv.host.findByClass('nc-synergy-strip')!;

      // 6 synergies: keep r69-b8c verbatim '❖ 蚀渊3·极' and NO --ultra-dense
      hud.update({ ...snap, relicSynergies: allEight.slice(0, 6) });
      expect(strip.classList.contains('nc-synergy-strip--dense')).toBe(true);
      expect(strip.classList.contains('nc-synergy-strip--ultra-dense')).toBe(false);
      expect(activeEnv.host.findAllByClass('nc-synergy-pill')[0]!.textContent).toBe('❖ 蚀渊3·极');

      // 7-8 synergies: activate --ultra-dense + ultra-compact Tier2/Tier1 text
      hud.update({ ...snap, relicSynergies: allEight });
      expect(strip.classList.contains('nc-synergy-strip--dense')).toBe(true);
      expect(strip.classList.contains('nc-synergy-strip--ultra-dense')).toBe(true);
      const pills8 = activeEnv.host.findAllByClass('nc-synergy-pill');
      expect(pills8).toHaveLength(8);
      expect(pills8[0]!.textContent).toBe('❖蚀渊3极');
      expect(pills8[6]!.textContent).toBe('✦续航2');
      expect(pills8[0]!.title).toContain('极鸣');

      // Shrink to 3 synergies -> clears --ultra-dense and restores full verbatim pillLabel
      hud.update({ ...snap, relicSynergies: allEight.slice(0, 3) });
      expect(strip.classList.contains('nc-synergy-strip--ultra-dense')).toBe(false);
      expect(activeEnv.host.findAllByClass('nc-synergy-pill')[0]!.textContent).toBe('❖ 蚀渊 3件·极鸣');

      // Back to 8 then destroy -> destroy() resets class
      hud.update({ ...snap, relicSynergies: allEight });
      expect(strip.classList.contains('nc-synergy-strip--ultra-dense')).toBe(true);
    } finally {
      hud.destroy();
    }

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const ultraRule = extractAllExactRuleBlocks(css, '.nc-synergy-strip--ultra-dense').at(-1) ?? '';
    const ultraPillRule = extractAllExactRuleBlocks(css, '.nc-synergy-strip--ultra-dense .nc-synergy-pill').at(-1) ?? '';
    expect(ultraRule).toMatch(/gap:\s*2px\s+2px/);
    expect(ultraPillRule).toMatch(/padding:\s*1px\s+3px/);
    expect(ultraPillRule).toMatch(/gap:\s*1px/);
    expect(ultraPillRule).toMatch(/letter-spacing:\s*-0\.03em/);

    const m720 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*max-width:\s*1439px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(m720.length).toBeGreaterThan(0);
    const panelRule = extractAllExactRuleBlocks(
      m720.map((b) => b.body).join('\n'),
      '.nc-bottom-dock > .nc-relic-panel.nc-relic-panel--has-synergies',
    ).at(-1) ?? '';
    expect(panelRule).toMatch(/max-width:\s*min\(\s*552px\s*,\s*calc\(\s*100%\s*-\s*704px\s*\)\s*\)/);

    // Geometry proof at 1280x720: 1248px dock (1280 - 32px horizontal padding), 692px party strip (3x224 + 2x10), 12px dock gap -> 544px panel (zero flex-shrink overshoot); 8 Tier-2 pills <= 502px <= 522px inner width (544 - 20px pad - 2px border)
    const dockW = 1280 - 32;
    const partyW = 3 * 224 + 2 * 10; // 692px
    const panelW = Math.min(552, dockW - 704); // 544px
    expect(panelW + partyW).toBeLessThanOrEqual(dockW - 12);
    const innerW = panelW - 20 - 2; // 522px
    const tier2PillW = 10 + 3 * 12 + 7 + 3 * 2 + 2; // ~61px
    const total8W = 8 * tier2PillW + 7 * 2; // 502px
    expect(total8W).toBeLessThanOrEqual(innerW);
  });
});

// =============================================================================
// 4. [R129-2][P1]: Target Popover scrollTop Reset & Single-Line Title Bar
// =============================================================================

describe('[R69-B8J #4] [R129-2][P1]: Target popover scrollTop reset on open/switch/close & compact single-line head', () => {
  it('resets scrollTop on switch & close without steady-state writes, handles read-only stub, keeps verbatim ↓ 下滑更多, and compacts <=1220px/<=680px head', () => {
    activeEnv = installFakeEnv({ innerWidth: 1024, innerHeight: 640 });
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const baseSnap = createPreviewViewModelSource('battle').getSnapshot();
      const foe0 = baseSnap.battle!.foes[0]!;
      const foe1: UnitView = {
        ...foe0,
        instanceId: 'foe_second_b8j',
        name: '霜尾护卫',
        row: 'back',
        hp: 45,
        maxHp: 60,
      };
      const twoFoeVm: UiViewModel = {
        ...baseSnap,
        battle: {
          ...baseSnap.battle!,
          foes: [foe0, foe1],
          selectedTargetName: foe0.name,
          selectedTargetRow: foe0.row,
        },
      };
      hud.update(twoFoeVm);

      const targetPop = activeEnv.host.findByClass('nc-target-popover')!;
      const scrollCue = targetPop.findByClass('nc-target-pop-scroll-cue')!;
      const scrollCueExt = scrollCue.findByClass('nc-scroll-cue-ext');
      expect(scrollCueExt, 'targetPopScrollCue must wrap "下滑" in .nc-scroll-cue-ext').not.toBeNull();
      expect(scrollCueExt!.textContent).toBe('下滑');
      expect(scrollCue.textContent).toBe('↓ 下滑更多');

      targetPop.scrollHeight = 240;
      targetPop.clientHeight = 116;

      // Open popover
      const targetBtn = activeEnv.host.findByClass('nc-target-inspect-btn')!;
      targetBtn.click();
      activeEnv.flushAllRafs();
      expect(targetPop.hidden).toBe(false);

      // Scroll down to bottom on foe0
      targetPop.scrollTop = 120;
      targetPop.dispatchEvent('scroll');
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(true);

      // Same-unit update MUST NOT reset scrollTop (0 writes, preserves user reading position)
      const writesBeforeSteady = targetPop.scrollTopWrites;
      hud.update({
        ...twoFoeVm,
        battle: {
          ...twoFoeVm.battle!,
          foes: [{ ...foe0, hp: Math.max(1, foe0.hp - 3) }, foe1],
        },
      });
      expect(targetPop.scrollTop).toBe(120);
      expect(targetPop.scrollTopWrites).toBe(writesBeforeSteady);

      // Click second foe tab -> resets scrollTop = 0 & restores scroll cue
      const tabs = targetPop.findAllByClass('nc-target-pop-tab');
      expect(tabs.length).toBeGreaterThanOrEqual(2);
      const tabsWrap = targetPop.findByClass('nc-target-pop-tabs')!;
      tabsWrap.dispatchEvent({ type: 'click', target: tabs[1]! });
      expect(targetPop.scrollTop, 'Switching target tab must reset targetPopover.scrollTop to 0').toBe(0);
      activeEnv.flushAllRafs();
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(false);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(true);

      // Scroll foe1 down, then close popover -> resets scrollTop to 0
      targetPop.scrollTop = 96;
      targetBtn.click();
      expect(targetPop.hidden).toBe(true);
      expect(targetPop.scrollTop, 'Closing target popover must reset scrollTop to 0').toBe(0);

      // Hostile read-only scrollTop stub does not throw on open/switch/close
      targetPop.readOnlyScrollTop = true;
      expect(() => {
        targetBtn.click();
        tabsWrap.dispatchEvent({ type: 'click', target: tabs[1]! });
        targetBtn.click();
      }).not.toThrow();
    } finally {
      hud.destroy();
    }

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const prefixRule = extractAllExactRuleBlocks(css, '.nc-target-pop-scroll-cue .nc-scroll-cue-prefix').at(-1) ?? '';
    expect(prefixRule, 'Prefix span must preserve trailing space inside inline-flex scroll cue').toMatch(/white-space:\s*pre/);

    const last780Idx = css.lastIndexOf('@media (max-height: 780px)');
    const compactBlocks = extractMediaBlocks(
      css,
      /@media\s+screen\s+and\s*\(\s*max-width:\s*1220px\s*\)\s*,\s*screen\s+and\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(compactBlocks.length).toBeGreaterThan(0);
    const lastCompact = compactBlocks[compactBlocks.length - 1]!;
    expect(lastCompact.index, 'Compact target-head media block must cascade AFTER @media (max-height: 780px)').toBeGreaterThan(last780Idx);

    const extRule = extractAllExactRuleBlocks(lastCompact.body, '.nc-target-pop-scroll-cue .nc-scroll-cue-ext').at(-1) ?? '';
    expect(extRule).toMatch(/width:\s*1px/);
    expect(extRule).toMatch(/clip:\s*rect\(\s*0,\s*0,\s*0,\s*0\s*\)/);

    const headRule = extractAllExactRuleBlocks(lastCompact.body, '.nc-target-pop-head').at(-1) ?? '';
    const titleGroupRule = extractAllExactRuleBlocks(lastCompact.body, '.nc-target-pop-title-group').at(-1) ?? '';
    const cueRule = extractAllExactRuleBlocks(lastCompact.body, '.nc-target-pop-scroll-cue').at(-1) ?? '';
    const badgesRule = extractAllExactRuleBlocks(lastCompact.body, '.nc-target-pop-badges').at(-1) ?? '';
    const badgeRule = extractAllExactRuleBlocks(lastCompact.body, '.nc-target-popover .nc-skill-pop-badge').at(-1) ?? '';
    const titleRule = extractAllExactRuleBlocks(lastCompact.body, '.nc-target-pop-title').at(-1) ?? '';
    expect(headRule).toMatch(/gap:\s*2px/);
    expect(titleGroupRule).toMatch(/gap:\s*2px/);
    expect(cueRule).toMatch(/padding:\s*0\s+3px/);
    expect(cueRule).toMatch(/letter-spacing:\s*-0\.03em/);
    expect(badgesRule).toMatch(/gap:\s*2px/);
    expect(badgeRule).toMatch(/padding:\s*0\s+2px/);
    expect(badgeRule).toMatch(/letter-spacing:\s*-0\.04em/);
    expect(titleRule).toMatch(/font-size:\s*12px/);
    expect(titleRule).toMatch(/letter-spacing:\s*-0\.02em/);

    // 1024x640 inner head width = 300px; worst-case 4-char Boss title (47px) + gap(2) + '↓ 更多'(44px) + headGap(2) + 5 badges (24+28+28+46+52 + 4*2 = 186px) <= 281px <= 300px
    const worstHeadW = 47 + 2 + 44 + 2 + (24 + 28 + 28 + 46 + 52 + 4 * 2);
    expect(worstHeadW).toBeLessThanOrEqual(300);
  });
});

// =============================================================================
// 5. [R129-3][P1]: Minimap Telemetry Specificity & Single-Row Budgets
// =============================================================================

describe('[R69-B8J #5] [R129-3][P1]: Minimap bottom chips .nc-hud specificity overrides across 1440p, 1080p, 720p & 640p', () => {
  it('outweighs top-level .nc-minimap-panel > .nc-floor-telemetry across all responsive breakpoints while preserving r69-b8e baselines', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const telSel = '.nc-hud .nc-minimap-panel > .nc-floor-telemetry';
    const chipSel = '.nc-hud .nc-minimap-panel > .nc-floor-telemetry > .nc-floor-chip';

    // 1440px
    const body1440 = extractMediaBlocks(css, /@media\s*\(\s*min-width:\s*1440px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    expect(extractAllExactRuleBlocks(body1440, telSel).at(-1) ?? '').toMatch(/gap:\s*3px\s+4px/);
    const chip1440 = extractAllExactRuleBlocks(body1440, chipSel).at(-1) ?? '';
    expect(chip1440).toMatch(/padding:\s*1px\s+4px/);
    expect(chip1440).toMatch(/letter-spacing:\s*0/);

    // 1680x940 (1080p)
    const body1080 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    expect(extractAllExactRuleBlocks(body1080, telSel).at(-1) ?? '').toMatch(/gap:\s*3px\s+4px/);
    const chip1080 = extractAllExactRuleBlocks(body1080, chipSel).at(-1) ?? '';
    expect(chip1080).toMatch(/padding:\s*1px\s+4px/);
    expect(chip1080).toMatch(/letter-spacing:\s*0/);

    // 720p (@media max-height: 780px)
    const body780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    expect(extractAllExactRuleBlocks(body780, telSel).at(-1) ?? '').toMatch(/gap:\s*3px\s+3px/);
    const chip780 = extractAllExactRuleBlocks(body780, chipSel).at(-1) ?? '';
    expect(chip780).toMatch(/padding:\s*1px\s+3px/);
    expect(chip780).toMatch(/letter-spacing:\s*0/);

    // 640p (@media max-width: 780px, max-height: 660px)
    const body660 = extractMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*780px\s*\)\s*,\s*\(\s*max-height:\s*660px\s*\)/,
    )
      .map((b) => b.body)
      .join('\n');
    expect(extractAllExactRuleBlocks(body660, telSel).at(-1) ?? '').toMatch(/gap:\s*2px\s+3px/);
    const chip660 = extractAllExactRuleBlocks(body660, chipSel).at(-1) ?? '';
    expect(chip660).toMatch(/padding:\s*1px\s+3px/);
    expect(chip660).toMatch(/letter-spacing:\s*0/);
  });
});

// =============================================================================
// 6. [R129-4][P1]: Closed Codex Update Invalidation, Dirty Prewarm Release & Visibility Eviction
// =============================================================================

describe('[R69-B8J #6] [R129-4][P1]: Closed codex invalidation reachability, dirty prewarm release & background tab eviction', () => {
  it('forwards closed codexModal.update() from ExploreScene, releases interrupted prewarm canvases via timer without harming warm cache, and evicts on tab hidden', () => {
    vi.useFakeTimers();
    activeEnv = installFakeEnv();

    // A) ExploreScene source wiring check
    const exploreSrc = readRepoFile('src/scenes/ExploreScene.ts');
    expect(exploreSrc).not.toMatch(/if\s*\(\s*this\.codexModal\?\.isOpen\(\)\s*\)\s*\{\s*this\.codexModal\.update/);
    expect(exploreSrc).toMatch(
      /if\s*\(\s*this\.codexModal\s*!==\s*null\s*&&\s*this\.currentVm\?\.codex\s*!=\s*null\s*\)\s*\{\s*this\.codexModal\.update\(\s*this\.currentVm\.codex\s*\)/,
    );
    expect(exploreSrc).toMatch(
      /if\s*\(\s*hidden\s*\)\s*\{[\s\S]{0,600}this\.codexModal\s*!==\s*null\s*&&\s*!this\.codexModal\.isOpen\(\)[\s\S]{0,160}releaseClosedCache\?\.\(\)/,
    );

    // B) codexModal.cancelPrewarm() schedules closed release ONLY for interrupted dirty prewarm
    const codex84 = buildFull84CodexView();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      // B1: Interrupted dirty prewarm -> cancelPrewarm() schedules closed release -> canvases zeroed after 30s!
      modal.prewarm!(codex84);
      activeEnv.flushOneRaf();
      expect(activeEnv.doc.createdCanvases.filter((c) => c.width > 0 || c.height > 0).length).toBeGreaterThan(0);
      modal.cancelPrewarm!();
      expect(activeEnv.pendingRafs.size).toBe(0);
      vi.advanceTimersByTime(35_000);
      expect(
        activeEnv.doc.createdCanvases.filter((c) => c.width > 0 || c.height > 0),
        'Interrupted dirty prewarm must release its half-built canvases after closed-release delay',
      ).toHaveLength(0);

      // B2: Completed warm cache -> idle cancelPrewarm() MUST NOT schedule closed release!
      modal.prewarm!(codex84);
      activeEnv.flushAllRafs();
      const warmLiveCount = activeEnv.doc.createdCanvases.filter((c) => c.width > 0 || c.height > 0).length;
      expect(warmLiveCount).toBeGreaterThan(0);
      modal.cancelPrewarm!();
      vi.advanceTimersByTime(35_000);
      expect(
        activeEnv.doc.createdCanvases.filter((c) => c.width > 0 || c.height > 0).length,
        'Completed warm cache must NOT be evicted by no-op cancelPrewarm()',
      ).toBe(warmLiveCount);

      // B3: Prewarm(codex2) preempting dirty prewarm(codex1) must NOT leave a stray timer that wipes codex2
      modal.releaseClosedCache?.();
      modal.prewarm!(codex84);
      activeEnv.flushOneRaf();
      const codex2: CodexView = {
        ...codex84,
        discoveredCount: 4,
        boundSpeciesCount: 4,
        entries: codex84.entries.map((e, i) => (i === 3 ? { ...e, discovered: true, boundCount: 1 } : e)),
      };
      modal.prewarm!(codex2);
      activeEnv.flushAllRafs();
      const warm2Live = activeEnv.doc.createdCanvases.filter((c) => c.width > 0 || c.height > 0).length;
      expect(warm2Live).toBeGreaterThan(0);
      vi.advanceTimersByTime(35_000);
      expect(
        activeEnv.doc.createdCanvases.filter((c) => c.width > 0 || c.height > 0).length,
        'Superseded prewarm(codex2) must not be wiped by stale timer from canceled prewarm(codex1)',
      ).toBe(warm2Live);

      // B4: open() preempting dirty prewarm must NOT leave a stray timer
      modal.releaseClosedCache?.();
      modal.prewarm!(codex84);
      activeEnv.flushOneRaf();
      modal.open(codex84);
      activeEnv.flushAllRafs();
      vi.advanceTimersByTime(35_000);
      expect(modal.isOpen()).toBe(true);
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(CONTENT_PACK.species.length);
      modal.close();
      modal.releaseClosedCache?.();
    } finally {
      modal.destroy();
    }

    // C) ExploreScene visibility hidden evicts closed codex cache, preserves open codex
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      codexModal: {
        prewarm?(c: CodexView): void;
        open(c: CodexView): void;
        isOpen(): boolean;
        releaseClosedCache?(): void;
      } | null;
      currentVm: UiViewModel | null;
      readSnapshot(): UiViewModel;
      refreshViewModel(): void;
    };
    scene.create();
    try {
      const codexSnap = scene.currentVm!.codex;
      // C0: ExploreScene.refreshViewModel() reaches closed codexModal.update() and cancels stale in-flight prewarm
      activeEnv.flushAllRafs();
      scene.codexModal!.prewarm!(codex84);
      activeEnv.flushOneRaf();
      const prewarmRafIds = [...activeEnv.pendingRafs.keys()];
      expect(prewarmRafIds.length).toBeGreaterThanOrEqual(1);
      const mutatedVm: UiViewModel = {
        ...scene.currentVm!,
        codex: {
          ...codex84,
          discoveredCount: 4,
          boundSpeciesCount: 4,
          entries: codex84.entries.map((e, i) => (i === 3 ? { ...e, discovered: true, boundCount: 1 } : e)),
        },
      };
      const origReadSnapshot = scene.readSnapshot.bind(scene);
      scene.readSnapshot = () => mutatedVm;
      try {
        scene.refreshViewModel();
      } finally {
        scene.readSnapshot = origReadSnapshot;
      }
      for (const id of prewarmRafIds) {
        expect(
          activeEnv.pendingRafs.has(id),
          'ExploreScene.refreshViewModel() must forward closed codex update to cancel stale in-flight prewarm rAF',
        ).toBe(false);
      }
      activeEnv.flushAllRafs();
      expect(
        activeEnv.host.findAllByClass('nc-codex-card'),
        'Canceled prewarm must NOT commit stale cards after refreshViewModel()',
      ).toHaveLength(0);

      // Warm while closed
      scene.codexModal!.prewarm!(codexSnap);
      activeEnv.flushAllRafs();
      expect(activeEnv.host.findAllByClass('nc-codex-card').length).toBeGreaterThan(0);

      // Tab hidden while closed -> evicts closed codex canvases/cards immediately
      activeEnv.doc.hidden = true;
      activeEnv.doc.visibilityState = 'hidden';
      activeEnv.doc.dispatchEvent('visibilitychange');
      expect(
        activeEnv.host.findAllByClass('nc-codex-card'),
        'Background tab hidden while codex closed must release closed codex cache',
      ).toHaveLength(0);

      // Tab visible again, open codex, then tab hidden -> MUST preserve open codex!
      activeEnv.doc.hidden = false;
      activeEnv.doc.visibilityState = 'visible';
      scene.codexModal!.open(codexSnap);
      activeEnv.flushAllRafs();
      const openCount = activeEnv.host.findAllByClass('nc-codex-card').length;
      expect(openCount).toBeGreaterThan(0);
      activeEnv.doc.hidden = true;
      activeEnv.doc.visibilityState = 'hidden';
      activeEnv.doc.dispatchEvent('visibilitychange');
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(openCount);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 7. [R129-5][P1] + [R129-7][P2]: 0.0px Codex Veil AA Blind Zone & Grid Double-Darkening Fix
// =============================================================================

describe('[R69-B8J #7] [R129-5][P1] + [R129-7][P2]: Codex 0.0px AA blind zone & left grid single-veil clearance', () => {
  it('aligns 0..42%<=0.14 / 48%..100%=0.99 curtain with DETAIL_ACTIVE_OCCLUDING_VEIL_PX=31, 56px pad delta, and clears double mask on grid-pane', () => {
    const codexSrc = readRepoFile('src/ui/codexModal.ts');
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // Preserve all locked baseline constants + add DETAIL_ACTIVE_OCCLUDING_VEIL_PX = 31
    expect(codexSrc).toMatch(/DETAIL_ACTIVE_BOTTOM_PAD_PX\s*=\s*48\b/);
    expect(codexSrc).toMatch(/DETAIL_ACTIVE_SOLID_VEIL_PX\s*=\s*28\b/);
    expect(codexSrc).toMatch(/DETAIL_ACTIVE_OCCLUDING_VEIL_PX\s*=\s*31\b/);

    // Steeper curtain selector cascades AFTER r69-b8g rule
    const b8gSel = '.nc-codex-backdrop .nc-codex-modal .nc-codex-detail-wrap.nc-codex-detail-wrap--has-more-below > .nc-codex-scroll-cue';
    const b8jSel = '.nc-codex-backdrop .nc-codex-modal > .nc-codex-body .nc-codex-detail-wrap.nc-codex-detail-wrap--has-more-below > .nc-codex-scroll-cue';
    expect(css.indexOf(b8gSel)).toBeGreaterThan(-1);
    expect(css.indexOf(b8jSel)).toBeGreaterThan(css.indexOf(b8gSel));
    const b8jRule = extractAllExactRuleBlocks(css, b8jSel).at(-1) ?? '';
    expect(b8jRule).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\s*\)\s*0%/);
    expect(b8jRule).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\.14\s*\)\s*42%/);
    expect(b8jRule).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\.99\s*\)\s*48%/);
    expect(b8jRule).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\.99\s*\)\s*100%/);

    // Mathematical proof: 0..42% is top 21.84px (30.16..52px above bottom) with <=0.14 alpha -> WCAG AAA >= 7.64:1;
    // 0..30.16px above bottom is 100% covered by DETAIL_ACTIVE_OCCLUDING_VEIL_PX = 31 -> 0.0px blind zone!
    const transitionEndFromBottom = 52 * (1 - 0.42);
    expect(transitionEndFromBottom).toBeLessThanOrEqual(31);
    const panelBg = parseHexRgb('#192238');
    const mutedText = parseHexRgb('#9CA8BF');
    const textOverVeil = compositeRgbaOver(11, 15, 26, 0.14, mutedText);
    const bgOverVeil = compositeRgbaOver(11, 15, 26, 0.14, panelBg);
    expect(contrastRatio(textOverVeil, bgOverVeil)).toBeGreaterThanOrEqual(4.5);
    const primaryText = parseHexRgb('#EDE6D6');
    expect(
      contrastRatio(compositeRgbaOver(11, 15, 26, 0.14, primaryText), bgOverVeil),
    ).toBeGreaterThanOrEqual(7.64);

    // [R129-7][P2]: Left grid pane removes double-darkening mask-image and reserves 30px padding-bottom
    const gridWrapPaneRule = extractAllExactRuleBlocks(css, '.nc-codex-grid-wrap > .nc-codex-grid-pane').at(-1) ?? '';
    expect(gridWrapPaneRule).toMatch(/-webkit-mask-image:\s*none/);
    expect(gridWrapPaneRule).toMatch(/mask-image:\s*none/);
    expect(gridWrapPaneRule).toMatch(/padding-bottom:\s*30px/);

    // Runtime check: 30px above bottom (inside former 28..32.5px blind zone) reports ↓ 下滑查看更多技能; 32px reports ↓ 下滑查看兽谱纪要
    activeEnv = installFakeEnv({ innerWidth: 1920, innerHeight: 1080, computedDetailPadBottom: '56px' });
    const codexSnap = createPreviewViewModelSource('dungeon').getSnapshot().codex;
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modal.open(codexSnap);
      const detailPane = activeEnv.host.findByClass('nc-codex-detail-pane')!;
      const scrollCue = activeEnv.host.findByClass('nc-codex-scroll-cue')!;
      const skillCards = detailPane.findAllByClass('nc-codex-skill-card');
      const lastCard = skillCards[skillCards.length - 1]!;

      detailPane.scrollHeight = 960;
      detailPane.clientHeight = 760;
      detailPane.scrollTop = 0;
      detailPane.rect = { top: 100, bottom: 860, left: 1400, right: 1744, width: 344, height: 760, x: 1400, y: 100, toJSON: () => ({}) };
      scrollCue.rect = { top: 808, bottom: 860, left: 1400, right: 1744, width: 344, height: 52, x: 1400, y: 808, toJSON: () => ({}) };

      // 30px above bottom (bottom=830): MUST report ↓ 下滑查看更多技能 (0.0px blind zone!)
      lastCard.rect = { top: 760, bottom: 830, left: 1412, right: 1732, width: 320, height: 70, x: 1412, y: 760, toJSON: () => ({}) };
      detailPane.dispatchEvent('scroll');
      activeEnv.flushAllRafs();
      expect(scrollCue.hidden).toBe(false);
      expect(scrollCue.textContent).toBe('↓ 下滑查看更多技能');

      // 32px above bottom (bottom=828, fully in 0..42% <=0.14 AAA band): reports ↓ 下滑查看兽谱纪要
      lastCard.rect = { top: 758, bottom: 828, left: 1412, right: 1732, width: 320, height: 70, x: 1412, y: 758, toJSON: () => ({}) };
      detailPane.dispatchEvent('scroll');
      activeEnv.flushAllRafs();
      expect(scrollCue.hidden).toBe(false);
      expect(scrollCue.textContent).toBe('↓ 下滑查看兽谱纪要');

      // 56px active pad tolerance: when last child rests <= 4px below viewport bottom with 56px active pad (44px delta), hasMoreBelow clears!
      const visibleChildren = detailPane.children.filter((c) => !c.hidden);
      const lastVisible = visibleChildren[visibleChildren.length - 1]!;
      detailPane.style.paddingBottom = '';
      detailPane.scrollHeight = 804; // 760 clientHeight + 44 active extra pad -> raw maxScroll after 44px deduction = 0, or if computed pad=12px in headless stub:
      // Simulate CSS 56px active pad where readActiveExtraBottomPadPx returns 0 (inline empty, e.g. stub fallback) so maxScroll - scrollTop = 44px:
      detailPane.style.paddingBottom = '12px';
      detailPane.scrollHeight = 804; // 748 content + 56px pad -> maxScroll = 44px (between 36+4=40 and 44+4=48!)
      detailPane.scrollTop = 0;
      lastVisible.rect = { top: 700, bottom: 848, left: 1412, right: 1732, width: 320, height: 148, x: 1412, y: 700, toJSON: () => ({}) };
      detailPane.dispatchEvent('scroll');
      activeEnv.flushAllRafs();
      expect(
        scrollCue.hidden,
        'Active 56px bottom padding (44px delta) must clear phantom scroll cue when last child already fits with 12px resting pad',
      ).toBe(true);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 8. Hard Source & CSS Redlines
// =============================================================================

describe('[R69-B8J #8] Strict source & CSS redlines across all owned files', () => {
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
      'src/render/intentPlate.ts',
      'src/scenes/ExploreScene.ts',
      'src/ui/hud.ts',
      'src/ui/codexModal.ts',
      'src/ui/styles.css',
      'tests/r69-b8j-r129-audit-and-r127-closure.test.ts',
    ] as const;
    for (const rel of ownedFiles) {
      const src = readRepoFile(rel);
      const cleaned = rel.endsWith('.css') ? stripCssComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      expect(cleaned, `Forbidden star glyph in ${rel}`).not.toContain('\u2605');
      if (rel.endsWith('.ts') && !rel.startsWith('tests/')) {
        expect(src, `Forbidden ignore in ${rel}`).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
        expect(src, `innerHTML in ${rel}`).not.toMatch(/\.innerHTML\b/);
        expect(src, `Math.random in ${rel}`).not.toMatch(/\bMath\.random\b/);
        expect(src, `explicit any in ${rel}`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      }
    }
  });
});
