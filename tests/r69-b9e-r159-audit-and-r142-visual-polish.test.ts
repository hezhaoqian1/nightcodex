/**
 * Push #51 (`R69-B9E`) — Strict RED -> GREEN closure for:
 *  - ALL 8 Strict 5-Class Auditor R159 findings (`[R159-1]` P0, `[R159-2..7]` P1, `[R159-8]` P2)
 *  - 16781 R142 Top #1 (720p/1080p multi-foe Boss `[T]` popover glyph-slice fix),
 *    Top #3 (Codex last-row `:focus-visible` scroll-padding/margin),
 *    Top #4 (2F `古炉` `#D8E0F0` illuminated cool-stone square bezel unifying all 3 states & legend)
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import { drawBossHudBar, releaseBossStageContextCaches, type BossStageHudView } from '../src/render/bossStage';
import { disposeCreatureCaches, prewarmCreatureRenderer, type CreatureRenderSpec } from '../src/render/creatures';
import { getFloorMinimapPalette } from '../src/render/floorThemes';
import { PALETTE, withAlpha } from '../src/render/palette';
import { drawUnitStatusAuras, type UnitStatusAuraInput } from '../src/render/statusAura';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import type { BaseCampView } from '../src/ui/baseCampView';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  CodexEntryView,
  CodexView,
  DungeonView,
  MinimapCellView,
  ShrineOfferView,
  SteleBrazierView,
  UiViewModel,
} from '../src/ui/viewModel';

const REPO_ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractAllMediaBodies(css: string, headerPattern: RegExp): string[] {
  const bodies: string[] = [];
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
    if (headerPattern.test(header)) {
      bodies.push(css.slice(open + 1, pos - 1));
    }
    idx = pos;
  }
  return bodies;
}

function extractExactRuleBodies(css: string, selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const re = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const out: string[] = [];
  for (const m of css.matchAll(re)) {
    if (m[1] !== undefined) out.push(m[1]);
  }
  return out;
}

// =============================================================================
// True 13-Model Vision & WCAG 2.1 Contrast Math
// (Normal + Vienot/Machado/Brettel P/D/T + Grayscale)
// =============================================================================
type Rgb = readonly [number, number, number];
type Mat3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const CVD_MATRICES: Readonly<Record<string, Mat3>> = {
  normal: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  vienotProtan: [
    [0.11238, 0.88762, 0.0],
    [0.11238, 0.88762, 0.0],
    [0.00401, -0.00401, 1.0],
  ],
  vienotDeutan: [
    [0.29275, 0.70725, 0.0],
    [0.29275, 0.70725, 0.0],
    [-0.02234, 0.02234, 1.0],
  ],
  vienotTritan: [
    [1.0, 0.14461, -0.14461],
    [0.0, 0.85924, 0.14076],
    [0.0, 0.85924, 0.14076],
  ],
  machadoProtan: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  machadoDeutan: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  machadoTritan: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
  brettelProtanA: [
    [0.1498, 1.19548, -0.34528],
    [0.10764, 0.84864, 0.04372],
    [0.00384, -0.0054, 1.00156],
  ],
  brettelProtanB: [
    [0.1457, 1.16172, -0.30742],
    [0.10816, 0.85291, 0.03892],
    [0.00386, -0.00524, 1.00139],
  ],
  brettelDeutanA: [
    [0.36477, 0.86381, -0.22858],
    [0.26294, 0.64245, 0.09462],
    [-0.02006, 0.02728, 0.99278],
  ],
  brettelDeutanB: [
    [0.37298, 0.88166, -0.25464],
    [0.25954, 0.63506, 0.1054],
    [-0.0198, 0.02784, 0.99196],
  ],
  brettelTritanA: [
    [1.01277, 0.13548, -0.14826],
    [-0.01243, 0.86812, 0.14431],
    [0.07589, 0.805, 0.11911],
  ],
  brettelTritanB: [
    [0.93678, 0.18979, -0.12657],
    [0.06154, 0.81526, 0.1232],
    [-0.37562, 1.12767, 0.24796],
  ],
  grayscale: [
    [0.2126, 0.7152, 0.0722],
    [0.2126, 0.7152, 0.0722],
    [0.2126, 0.7152, 0.0722],
  ],
};

function parseHexRgb(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function parseColorRgba(style: string): { rgb: Rgb; alpha: number } | null {
  const s = style.trim();
  if (s.startsWith('#') && s.length === 7) {
    return { rgb: parseHexRgb(s), alpha: 1 };
  }
  const m = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(s);
  if (!m) return null;
  return {
    rgb: [Number(m[1]), Number(m[2]), Number(m[3])],
    alpha: m[4] !== undefined ? Number(m[4]) : 1,
  };
}

function compositeOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  const a = Math.max(0, Math.min(1, alpha));
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
  ];
}

function srgbToLinear(c255: number): number {
  const c = Math.max(0, Math.min(1, c255 / 255));
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  return (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055) * 255;
}

function simulateMat3(rgb: Rgb, m: Mat3): Rgb {
  const lr = srgbToLinear(rgb[0]);
  const lg = srgbToLinear(rgb[1]);
  const lb = srgbToLinear(rgb[2]);
  return [
    linearToSrgb(m[0][0] * lr + m[0][1] * lg + m[0][2] * lb),
    linearToSrgb(m[1][0] * lr + m[1][1] * lg + m[1][2] * lb),
    linearToSrgb(m[2][0] * lr + m[2][1] * lg + m[2][2] * lb),
  ];
}

function relativeLuminance(rgb: Rgb): number {
  return (
    0.2126 * srgbToLinear(rgb[0]) +
    0.7152 * srgbToLinear(rgb[1]) +
    0.0722 * srgbToLinear(rgb[2])
  );
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function minContrastAll13Models(fg: Rgb, bg: Rgb): number {
  let minCr = Number.POSITIVE_INFINITY;
  for (const m of Object.values(CVD_MATRICES)) {
    const cr = contrastRatio(simulateMat3(fg, m), simulateMat3(bg, m));
    if (cr < minCr) minCr = cr;
  }
  return minCr;
}

// =============================================================================
// Minimal Headless DOM & Canvas2D Harness
// =============================================================================
interface CanvasDrawOp {
  readonly kind: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly lineWidth: number;
  readonly globalAlpha: number;
  readonly shape: 'arc' | 'poly' | 'rect';
}

class FakeCanvasContext {
  fillStyle: string = PALETTE.inkDeep;
  strokeStyle: string = PALETTE.inkDeep;
  lineWidth = 1;
  globalAlpha = 1;
  font = '12px sans-serif';
  textAlign = 'left';
  textBaseline = 'middle';
  lineCap = 'butt';
  lineJoin = 'miter';
  readonly ops: CanvasDrawOp[] = [];
  private pathShape: 'arc' | 'poly' | 'rect' = 'poly';
  private saveDepth = 0;

  clearOps(): void {
    this.ops.length = 0;
  }
  getSaveDepth(): number {
    return this.saveDepth;
  }
  save(): void {
    this.saveDepth += 1;
  }
  restore(): void {
    this.saveDepth -= 1;
  }
  scale(): void {}
  setTransform(): void {}
  translate(): void {}
  rotate(): void {}
  setLineDash(): void {}
  beginPath(): void {
    this.pathShape = 'poly';
  }
  closePath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  quadraticCurveTo(): void {}
  bezierCurveTo(): void {}
  ellipse(): void {
    this.pathShape = 'arc';
  }
  arc(): void {
    this.pathShape = 'arc';
  }
  rect(): void {
    this.pathShape = 'rect';
  }
  roundRect(): void {
    this.pathShape = 'rect';
  }
  clip(): void {}
  createLinearGradient() {
    return { addColorStop() {} };
  }
  createRadialGradient() {
    return { addColorStop() {} };
  }
  fill(): void {
    this.ops.push({
      kind: 'fill',
      style: String(this.fillStyle),
      lineWidth: this.lineWidth,
      globalAlpha: this.globalAlpha,
      shape: this.pathShape,
    });
  }
  stroke(): void {
    this.ops.push({
      kind: 'stroke',
      style: String(this.strokeStyle),
      lineWidth: this.lineWidth,
      globalAlpha: this.globalAlpha,
      shape: this.pathShape,
    });
  }
  fillRect(): void {
    this.ops.push({
      kind: 'fillRect',
      style: String(this.fillStyle),
      lineWidth: this.lineWidth,
      globalAlpha: this.globalAlpha,
      shape: 'rect',
    });
  }
  strokeRect(): void {
    this.ops.push({
      kind: 'strokeRect',
      style: String(this.strokeStyle),
      lineWidth: this.lineWidth,
      globalAlpha: this.globalAlpha,
      shape: 'rect',
    });
  }
  clearRect(): void {}
  drawImage(): void {}
  measureText(text: string): { width: number } {
    return { width: String(text).length * 7 };
  }
  fillText(): void {}
  strokeText(): void {}
}

class FakeClassList {
  private readonly tokens = new Set<string>();
  constructor(private readonly owner: FakeElement) {}
  syncFrom(className: string): void {
    this.tokens.clear();
    for (const tok of className.split(/\s+/)) {
      if (tok) this.tokens.add(tok);
    }
  }
  add(...names: string[]): void {
    for (const n of names) if (n) this.tokens.add(n);
    this.owner._className = [...this.tokens].join(' ');
  }
  remove(...names: string[]): void {
    for (const n of names) this.tokens.delete(n);
    this.owner._className = [...this.tokens].join(' ');
  }
  contains(name: string): boolean {
    return this.tokens.has(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force !== undefined ? force : !this.tokens.has(name);
    if (next) this.tokens.add(name);
    else this.tokens.delete(name);
    this.owner._className = [...this.tokens].join(' ');
    return next;
  }
}

class FakeElement {
  readonly nodeType: number;
  readonly tagName: string;
  readonly ownerDocument: FakeDocument;
  _className = '';
  id = '';
  hidden = false;
  disabled = false;
  tabIndex = -1;
  title = '';
  type = '';
  value = '';
  width = 0;
  height = 0;
  clientWidth = 220;
  clientHeight = 160;
  scrollWidth = 220;
  scrollHeight = 160;
  scrollTop = 0;
  scrollLeft = 0;
  isConnected = true;
  parentElement: FakeElement | null = null;
  parentNode: FakeElement | null = null;
  readonly children: FakeElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string | undefined> = {};
  readonly style: Record<string, string> = {};
  readonly classList: FakeClassList;
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  insertBeforeCalls = 0;
  private _text = '';
  private ctx2d: FakeCanvasContext | null = null;

  constructor(tagName: string, ownerDoc: FakeDocument, nodeType = 1) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDoc;
    this.nodeType = nodeType;
    this.classList = new FakeClassList(this);
  }

  get className(): string {
    return this._className;
  }
  set className(v: string) {
    this._className = String(v ?? '');
    this.classList.syncFrom(this._className);
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this._text = String(v ?? '');
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
  }
  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  getContext(kind: string): FakeCanvasContext | null {
    if (kind !== '2d') return null;
    if (this.ctx2d === null) this.ctx2d = new FakeCanvasContext();
    return this.ctx2d;
  }
  appendChild(child: FakeElement): FakeElement {
    this.ownerDocument.onDomWrite?.(this, 'appendChild');
    if (child.nodeType === 11) {
      const moved = child.children.splice(0, child.children.length);
      for (const m of moved) {
        m.parentElement = this;
        m.parentNode = this;
        this.children.push(m);
      }
      return child;
    }
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child);
      if (idx >= 0) child.parentElement.children.splice(idx, 1);
    }
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  insertBefore(child: FakeElement, ref: FakeElement | null): FakeElement {
    this.insertBeforeCalls += 1;
    this.ownerDocument.onDomWrite?.(this, 'insertBefore');
    const nodes = child.nodeType === 11 ? child.children.splice(0, child.children.length) : [child];
    for (const n of nodes) {
      if (n.parentElement) {
        const prev = n.parentElement.children.indexOf(n);
        if (prev >= 0) n.parentElement.children.splice(prev, 1);
      }
      n.parentElement = this;
      n.parentNode = this;
    }
    const refIdx = ref !== null ? this.children.indexOf(ref) : -1;
    if (refIdx < 0) {
      this.children.push(...nodes);
    } else {
      this.children.splice(refIdx, 0, ...nodes);
    }
    return child;
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this.ownerDocument.onDomWrite?.(this, 'replaceChildren');
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    if (this.parentElement) {
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
      this.parentNode = null;
    }
  }
  setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v));
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  dispatchEvent(ev: Record<string, unknown>): void {
    const type = String(ev.type ?? '');
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
  }
  click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click', target: this, preventDefault() {}, stopPropagation() {} });
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = null;
  }
  scrollIntoView(): void {}
  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) if (c.contains(other)) return true;
    return false;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight };
  }
  findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const found = c.findByClass(cls);
      if (found) return found;
    }
    return null;
  }
  findAllByClass(cls: string, out: FakeElement[] = []): FakeElement[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) c.findAllByClass(cls, out);
    return out;
  }
  findAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.findAll(pred, out);
    return out;
  }
  querySelectorAll(sel: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const c of node.children) {
        if (
          (sel === 'canvas' && c.tagName === 'CANVAS') ||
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

class FakeDocument {
  readonly body: FakeElement;
  readonly documentElement: FakeElement;
  activeElement: FakeElement | null = null;
  hidden = false;
  readonly createdCanvases: FakeElement[] = [];
  onDomWrite: ((el: FakeElement, op: string) => void) | null = null;
  private readonly listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string): FakeElement {
    const el = new FakeElement(tag, this, 1);
    if (tag.toLowerCase() === 'canvas') {
      this.createdCanvases.push(el);
    }
    return el;
  }
  createDocumentFragment(): FakeElement {
    return new FakeElement('#fragment', this, 11);
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  querySelectorAll(sel: string): FakeElement[] {
    return this.body.querySelectorAll(sel);
  }
}

interface FakeEnv {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly pendingRafs: Map<number, () => void>;
  flushAllRafs(): number;
  restore(): void;
}

let activeEnv: FakeEnv | null = null;

function installFakeEnv(): FakeEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;

  const doc = new FakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);

  const pendingRafs = new Map<number, () => void>();
  let nextRafId = 1;
  const raf = (cb: () => void): number => {
    const id = nextRafId++;
    pendingRafs.set(id, cb);
    return id;
  };
  const caf = (id: number): void => {
    pendingRafs.delete(id);
  };

  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const win = {
    document: doc,
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    requestAnimationFrame: raf,
    cancelAnimationFrame: caf,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({ paddingBottom: '0px', display: 'block', visibility: 'visible' }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).requestAnimationFrame = raf;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = caf;

  return {
    doc,
    host,
    pendingRafs,
    flushAllRafs(): number {
      let count = 0;
      while (pendingRafs.size > 0 && count < 64) {
        const batch = [...pendingRafs.entries()];
        pendingRafs.clear();
        for (const [, cb] of batch) {
          cb();
          count += 1;
        }
      }
      return count;
    },
    restore(): void {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
      (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCaf;
    },
  };
}

afterEach(() => {
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
  disposeCreatureCaches();
});

function makeCodexEntries(count: number, prefix: string): CodexEntryView[] {
  return Array.from({ length: count }, (_, i) => ({
    speciesId: `${prefix}_sp_${i}`,
    name: `${prefix}夜兽${i}`,
    clan: (['corrode', 'seal', 'echo', 'ember'] as const)[i % 4]!,
    element: (['water', 'fire', 'metal', 'earth'] as const)[i % 4]!,
    rarity: i % 10 === 0 ? 'rare' : 'common',
    discovered: i < 10,
    boundCount: i < 4 ? 1 : 0,
    minFloor: 1,
    floors: [1],
    habitatLabel: '第1层',
    lore: '录于夜谱。',
    bondHint: '削弱后可结契',
    baseStats: { maxHp: 50, atk: 12, def: 8, spd: 10 },
    skills: [],
    signatureAffixes: [],
  }));
}

function makeCodexView(count: number, prefix: string, nextTargetIndex = 0): CodexView {
  const entries = makeCodexEntries(count, prefix);
  return {
    entries,
    discoveredCount: Math.min(10, count),
    boundSpeciesCount: Math.min(4, count),
    totalSpecies: count,
    completionPct: Math.round((Math.min(4, count) / Math.max(1, count)) * 100),
    nextTarget: {
      speciesId: entries[nextTargetIndex]!.speciesId,
      floorLabel: '第1层',
      summary: '下一目标',
    },
    globalBonusPct: 4,
    globalBonusSummary: '全员 +4%',
  };
}

// =============================================================================
// 1. [R159-1][P0] Battle HUD hostile inputs (revoked activeSkills, Symbol target key, sibling breakdown/binding/battle getters)
// =============================================================================
describe('[R69-B9E #1] [R159-1][P0] Battle HUD hostile-input hardening', () => {
  it('survives revoked Proxy battle.activeSkills, [revokedProxy], Symbol target header fields, and throwing breakdown/binding/battle getters in battle phase', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('battle').getSnapshot();

    try {
      // 1a. Revoked Proxy array as battle.activeSkills with living foe
      type BattleSkills = NonNullable<NonNullable<UiViewModel['battle']>['activeSkills']>;
      const revSkills = Proxy.revocable<BattleSkills>([], {});
      revSkills.revoke();
      expect(() =>
        hud.update({
          ...baseVm,
          phase: 'battle',
          battle: {
            ...baseVm.battle!,
            activeSkills: revSkills.proxy,
          },
        }),
      ).not.toThrow();

      // 1b. Array containing revoked Proxy element as battle.activeSkills[0]
      const revSkillItem = Proxy.revocable<BattleSkills[number]>(
        baseVm.battle!.activeSkills![0]!,
        {},
      );
      revSkillItem.revoke();
      expect(() =>
        hud.update({
          ...baseVm,
          phase: 'battle',
          battle: {
            ...baseVm.battle!,
            activeSkills: [revSkillItem.proxy],
          },
        }),
      ).not.toThrow();

      // 1c. Symbol values in selectedTargetName / selectedTargetRow / binding.targetInstanceId
      const symTarget = Symbol('symTarget') as unknown as string;
      const symRow = Symbol('symRow') as unknown as 'front';
      expect(() =>
        hud.update({
          ...baseVm,
          phase: 'battle',
          battle: {
            ...baseVm.battle!,
            selectedTargetName: symTarget,
            selectedTargetRow: symRow,
            binding: {
              ...baseVm.battle!.binding!,
              targetInstanceId: symTarget,
            },
          },
        }),
      ).not.toThrow();

      // 1d. Throwing getters across sibling breakdown.*, battle.turn/enemyEnrageStacks, binding.* & revoked foes in resolveCurrentTargetFoe
      const hostileBreakdown = {} as NonNullable<NonNullable<UiViewModel['battle']>['binding']>['breakdown'];
      for (const k of [
        'basePct',
        'weaknessBonusPct',
        'sameClanCount',
        'sameClanBonusPct',
        'hostilityPenaltyPct',
        'floorHostility',
        'targetHostility',
        'relicAffixBonusPct',
      ]) {
        Object.defineProperty(hostileBreakdown, k, {
          enumerable: true,
          get() {
            throw new Error(`hostile breakdown.${k}`);
          },
        });
      }
      const hostileBinding = {
        ...baseVm.battle!.binding!,
        breakdown: hostileBreakdown,
      } as NonNullable<NonNullable<UiViewModel['battle']>['binding']> & { targetId?: string };
      for (const k of [
        'enrageStacks',
        'chancePct',
        'attemptsRemaining',
        'maxAttempts',
        'effectiveHostility',
        'pactSetupHint',
        'targetName',
        'targetSpeciesId',
        'conditionMet',
        'targetId',
      ]) {
        Object.defineProperty(hostileBinding, k, {
          enumerable: true,
          get() {
            throw new Error(`hostile binding.${k}`);
          },
        });
      }
      const hostileBattle = {
        ...baseVm.battle!,
        binding: hostileBinding,
      };
      Object.defineProperty(hostileBattle, 'turn', {
        enumerable: true,
        get() {
          throw new Error('hostile battle.turn');
        },
      });
      Object.defineProperty(hostileBattle, 'enemyEnrageStacks', {
        enumerable: true,
        get() {
          throw new Error('hostile battle.enemyEnrageStacks');
        },
      });
      expect(() =>
        hud.update({
          ...baseVm,
          phase: 'battle',
          battle: hostileBattle,
        }),
      ).not.toThrow();

      // Revoked Proxy foes array during battle update (exercises resolveCurrentTargetFoe)
      const revFoes = Proxy.revocable<NonNullable<UiViewModel['battle']>['foes']>([], {});
      revFoes.revoke();
      expect(() =>
        hud.update({
          ...baseVm,
          phase: 'battle',
          battle: {
            ...baseVm.battle!,
            foes: revFoes.proxy,
          },
        }),
      ).not.toThrow();
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 2. [R159-2][P1] bossStage.ts single-read & hostile-input hardening
// =============================================================================
describe('[R69-B9E #2] [R159-2][P1] bossStage.ts single-read & revoked/throwing guards', () => {
  it('guards view.element/clan, statuses[i].*, revoked trail Proxy, and strictly single-reads trail.hp and charge.targetRow', () => {
    const ctx = new FakeCanvasContext() as unknown as CanvasRenderingContext2D;
    try {
      const baseView: BossStageHudView = {
        archetypeId: 'f3_fume',
        bossName: '焦瘴镇守',
        bossTitle: '赤瘴坛主',
        clan: 'corrode',
        element: 'fire',
        hp: 40,
        maxHp: 100,
        shield: 20,
        phase: 1,
        maxPhases: 2,
        phaseTitle: '赤瘴布阵',
        phaseThresholdsBp: [5000],
        weakness: 1,
        enrageStacks: 0,
        effectiveHostility: 18,
        intentSummary: '蓄力中',
        statuses: [],
        charge: {
          ultimateId: 'fume_blight',
          ultimateName: '焦瘴覆阵',
          element: 'fire',
          remainingTurns: 2,
          targetSummary: '后排',
          targetRow: 'back',
          pierceShield: true,
          interruptLabel: '再施弱即破',
        },
      };

      // 2a. Throwing getters on view.element, view.clan, status id/label, mid-read revoked status Proxy, charge.pierceShield, charge.element, and revoked trail Proxy
      const hostileStatus = { stacks: 2 } as NonNullable<BossStageHudView['statuses']>[number];
      for (const k of ['id', 'label']) {
        Object.defineProperty(hostileStatus, k, {
          enumerable: true,
          get() {
            throw new Error(`hostile status.${k}`);
          },
        });
      }
      const midRevokeStatusTarget = { id: 'corrode', label: '蚀', stacks: 2 };
      const midRevokeStatus = Proxy.revocable(midRevokeStatusTarget, {
        get(target, prop, receiver) {
          if (prop === 'stacks') {
            midRevokeStatus.revoke();
            throw new TypeError('revoked mid-status');
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const hostileCharge = { ...baseView.charge! };
      Object.defineProperty(hostileCharge, 'pierceShield', {
        enumerable: true,
        get() {
          throw new Error('hostile charge.pierceShield');
        },
      });
      Object.defineProperty(hostileCharge, 'element', {
        enumerable: true,
        get() {
          throw new Error('hostile charge.element');
        },
      });
      const hostileView: BossStageHudView = {
        ...baseView,
        statuses: [hostileStatus, midRevokeStatus.proxy as NonNullable<BossStageHudView['statuses']>[number]],
        charge: hostileCharge,
      };
      Object.defineProperty(hostileView, 'element', {
        enumerable: true,
        get() {
          throw new Error('hostile view.element');
        },
      });
      Object.defineProperty(hostileView, 'clan', {
        enumerable: true,
        get() {
          throw new Error('hostile view.clan');
        },
      });

      const revTrail = Proxy.revocable<{ hp: number; tone?: 'hit' | 'corrode' }>({ hp: 70, tone: 'hit' }, {});
      revTrail.revoke();

      expect(() =>
        drawBossHudBar(ctx, hostileView, 0.5, false, 680, revTrail.proxy),
      ).not.toThrow();

      // 2b. Strict single-read counters on trail.hp and charge.targetRow
      let trailHpReads = 0;
      const countedTrail = {
        get hp(): number {
          trailHpReads += 1;
          return trailHpReads === 1 ? 80 : 10;
        },
        tone: 'corrode' as const,
      };
      let targetRowReads = 0;
      const countedCharge = {
        ...baseView.charge!,
        get targetRow(): 'front' | 'back' {
          targetRowReads += 1;
          return targetRowReads === 1 ? 'back' : 'front';
        },
      };
      expect(() =>
        drawBossHudBar(
          ctx,
          { ...baseView, charge: countedCharge },
          0.5,
          false,
          680,
          countedTrail,
        ),
      ).not.toThrow();
      expect(trailHpReads, 'trail.hp must be read <= 1 time per drawBossHudBar').toBeLessThanOrEqual(1);
      expect(targetRowReads, 'charge.targetRow must be read <= 1 time per drawBossHudBar').toBeLessThanOrEqual(1);
    } finally {
      releaseBossStageContextCaches(ctx);
    }
  });
});

// =============================================================================
// 3. [R159-3][P1] baseCampOverlay.ts single-read selectedStartingRelicId & unlockedCount/lockedCount
// =============================================================================
describe('[R69-B9E #3] [R159-3][P1] baseCampOverlay single-read TOCTOU & throwing selectedStartingRelicId', () => {
  it('reads selectedStartingRelicId, unlockedCount & lockedCount <= 1 time per update() and survives throwing selectedStartingRelicId without rolling back', () => {
    activeEnv = installFakeEnv();
    const overlay = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onStartRun: () => {},
      onSelectStartingRelic: () => {},
    });

    const baseCampView: BaseCampView = {
      runsAttempted: 3,
      runsCompleted: 1,
      bestFloor: 3,
      maxPartySize: 3,
      defaultStarterIds: ['sp_a'],
      codexBoundCount: 6,
      codexTotalSpecies: 84,
      globalBonusPct: 6,
      globalBonusSummary: '全员 +6%',
      unlockedCount: 2,
      lockedCount: 1,
      selectedStarterIds: ['sp_a'],
      selectedStartingRelicId: 'relic_a',
      selectedDifficultyId: 'standard',
      lastRun: null,
      startingRelicOptions: [
        {
          id: 'relic_a',
          name: '铜灯',
          upside: '首回合护盾 +8',
          downside: '敌意 +2',
          unlocked: true,
          selected: true,
          conditionLabel: '初始解锁',
          progressLabel: null,
        },
      ],
      difficultyOptions: [
        {
          id: 'standard',
          name: '常规夜行',
          description: '标准难度',
          badgeLabel: null,
          unlocked: true,
          selected: true,
          conditionLabel: '初始解锁',
          progressLabel: null,
        },
      ],
      starters: [
        {
          speciesId: 'sp_a',
          name: '檐鸣兽',
          clan: 'echo',
          element: 'metal',
          rarity: 'common',
          roleLabel: '主攻',
          habitatLabel: '第1层',
          minFloor: 1,
          maxHp: 50,
          atk: 12,
          def: 8,
          spd: 11,
          state: 'selected',
          selectedSlotNumber: 1,
          unlockConditionLabel: '初始解锁',
          unlockProgressLabel: null,
          unlockedJustNow: false,
          discovered: true,
        },
        {
          speciesId: 'sp_b',
          name: '苔蚀兽',
          clan: 'corrode',
          element: 'water',
          rarity: 'common',
          roleLabel: '辅攻',
          habitatLabel: '第1层',
          minFloor: 1,
          maxHp: 54,
          atk: 10,
          def: 9,
          spd: 9,
          state: 'unlocked',
          selectedSlotNumber: null,
          unlockConditionLabel: '初始解锁',
          unlockProgressLabel: null,
          unlockedJustNow: false,
          discovered: true,
        },
      ],
    };

    try {
      // 3a. TOCTOU flipping selectedStartingRelicId + counted unlockedCount/lockedCount
      let relicIdReads = 0;
      let unlockedReads = 0;
      let lockedReads = 0;
      const toctouView: BaseCampView = { ...baseCampView };
      Object.defineProperty(toctouView, 'selectedStartingRelicId', {
        enumerable: true,
        get() {
          relicIdReads += 1;
          return relicIdReads === 1 ? 'relic_a' : null;
        },
      });
      Object.defineProperty(toctouView, 'unlockedCount', {
        enumerable: true,
        get() {
          unlockedReads += 1;
          return 2;
        },
      });
      Object.defineProperty(toctouView, 'lockedCount', {
        enumerable: true,
        get() {
          lockedReads += 1;
          return 1;
        },
      });

      expect(() => overlay.update(toctouView)).not.toThrow();
      expect(relicIdReads, 'view.selectedStartingRelicId must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(unlockedReads, 'view.unlockedCount must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(lockedReads, 'view.lockedCount must be read <= 1 time').toBeLessThanOrEqual(1);

      const selectedChips = activeEnv.host
        .findAllByClass('nc-basecamp-loadout-chip--selected')
        .filter((el) => el.dataset.relicId !== undefined);
      expect(selectedChips, 'TOCTOU getter must NEVER select both 轻装无遗物 and relic_a').toHaveLength(1);
      expect(selectedChips[0]!.dataset.relicId).toBe('relic_a');

      // 3b. Throwing selectedStartingRelicId must NOT throw or roll back / close BaseCamp
      const throwingRelicView: BaseCampView = { ...baseCampView };
      Object.defineProperty(throwingRelicView, 'selectedStartingRelicId', {
        enumerable: true,
        get() {
          throw new Error('hostile selectedStartingRelicId');
        },
      });
      expect(() => overlay.update(throwingRelicView)).not.toThrow();
      expect(overlay.isOpen(), 'throwing selectedStartingRelicId must NOT wedge/close BaseCamp').toBe(true);
    } finally {
      overlay.destroy();
    }
  });
});

// =============================================================================
// 4. [R159-4][P1] statusAura.ts 3rd Echo ring 13-model WCAG 1.4.11 >= 3.0:1 & back-row lw >= 1.5
// =============================================================================
describe('[R69-B9E #4] [R159-4][P1] statusAura 3rd Echo ring 13-model contrast & back-row lineWidth >= 1.5', () => {
  it('renders all 3 back-row Echo resonance rings with lineWidth >= 1.5 and >= 3.0:1 contrast across all 13 vision models on all battle surfaces', () => {
    const ctx = new FakeCanvasContext();
    const input: UnitStatusAuraInput = {
      x: 240,
      y: 260,
      plinthX: 240,
      plinthY: 291,
      size: 84, // back-row battle sprite size (sizeFactor = 84 / 86 = 0.977)
      isFront: false,
      hp: 80,
      maxHp: 80,
      shield: 0,
      weakness: 0,
      statuses: [{ id: 'echo', shortLabel: '鸣', stacks: 3, duration: 2, tone: 'echo' }],
      clanTelemetry: {
        corrodeStacks: 0,
        corrodeDefShred: 0,
        corrodeEotDamage: 0,
        sealStacks: 0,
        sealSlow: 0,
        echoStacks: 3,
        pendingEcho: 0,
        emberStacks: 0,
        emberBonusPct: 0,
      },
      animTimeSec: 0.4,
      reducedMotion: false,
      layer: 'all',
    };
    drawUnitStatusAuras(ctx as unknown as CanvasRenderingContext2D, input);

    // Filter out ink halo (dark) -> keep bright clanEcho / jadeBright resonance arc strokes
    const brightArcs = ctx.ops.filter((op) => {
      if (op.kind !== 'stroke' || op.shape !== 'arc') return false;
      const parsed = parseColorRgba(op.style);
      if (!parsed) return false;
      return relativeLuminance(parsed.rgb) > 0.25;
    });
    // 3 rings x 2 flanking arcs = 6 strokes (+ optional inner shimmer pair = 2 -> >= 6)
    expect(brightArcs.length).toBeGreaterThanOrEqual(6);

    const surfaces: ReadonlyArray<readonly [string, Rgb]> = [
      ['bgPanel #192238', parseHexRgb('#192238')],
      ['plinth #1C2438', parseHexRgb('#1C2438')],
      ['inkMid #1F2B44', parseHexRgb('#1F2B44')],
      ['bgElevated #222E4A', parseHexRgb('#222E4A')],
    ];

    // Identify the 3 outer resonance rings (6 main flanking arcs); verify lw >= 1.5 AND >= 3.0:1 across all 13 models!
    const clanEchoRgb = parseHexRgb(PALETTE.clanEcho);
    const echoRingArcs = brightArcs.filter((op) => {
      const parsed = parseColorRgba(op.style);
      return (
        parsed !== null &&
        Math.abs(parsed.rgb[0] - clanEchoRgb[0]) <= 2 &&
        Math.abs(parsed.rgb[1] - clanEchoRgb[1]) <= 2 &&
        Math.abs(parsed.rgb[2] - clanEchoRgb[2]) <= 2
      );
    });
    // Ring 0 (2 arcs) + Ring 2 (2 arcs) = 4 clanEcho strokes
    expect(echoRingArcs.length).toBeGreaterThanOrEqual(4);
    for (const op of echoRingArcs) {
      expect(op.lineWidth, `back-row echo ring lineWidth (${op.lineWidth}) must be >= 1.5px`).toBeGreaterThanOrEqual(1.5);
      const parsed = parseColorRgba(op.style)!;
      for (const [label, bg] of surfaces) {
        const composited = compositeOver(parsed.rgb, parsed.alpha, bg);
        const cr = minContrastAll13Models(composited, bg);
        expect(cr, `echo ring ${op.style} over ${label} min-13 contrast (${cr.toFixed(2)}:1) must be >= 3.0:1`).toBeGreaterThanOrEqual(3.0);
      }
    }
  });
});

// =============================================================================
// 5. [R159-5][P1] creatures.ts prewarmCreatureRenderer fallback canvas cap <= 1024
// =============================================================================
describe('[R69-B9E #5] [R159-5][P1] prewarmCreatureRenderer clamps fallback scratch canvas <= 1024', () => {
  it('clamps fallback scratch canvas width/height <= 1024 when prewarmCreatureRenderer receives an oversized 50_000 size', () => {
    activeEnv = installFakeEnv();
    const spec: CreatureRenderSpec = {
      speciesId: 'echo_eave',
      clan: 'echo',
      element: 'metal',
      isBoss: false,
      affixes: [],
    };
    const warmed = prewarmCreatureRenderer([spec], [50_000]);
    expect(warmed).toBe(1);
    const maxDim = activeEnv.doc.createdCanvases.reduce(
      (acc, c) => Math.max(acc, c.width, c.height),
      0,
    );
    // Note: releaseOffscreenCanvas zeroes width/height at end, so wrap canvas setter to observe peak dim!
    expect(maxDim).toBeLessThanOrEqual(1024);

    // Observe peak assigned width/height via createElement spy
    let peakWidth = 0;
    let peakHeight = 0;
    const origCreate = activeEnv.doc.createElement.bind(activeEnv.doc);
    activeEnv.doc.createElement = (tag: string): FakeElement => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === 'canvas') {
        let w = 0;
        let h = 0;
        Object.defineProperty(el, 'width', {
          get: () => w,
          set: (v: number) => {
            w = v;
            if (v > peakWidth) peakWidth = v;
          },
        });
        Object.defineProperty(el, 'height', {
          get: () => h,
          set: (v: number) => {
            h = v;
            if (v > peakHeight) peakHeight = v;
          },
        });
      }
      return el;
    };

    const warmed2 = prewarmCreatureRenderer([spec], [50_000]);
    expect(warmed2).toBe(1);
    expect(peakWidth, `fallback scratch width (${peakWidth}) must be clamped <= 1024`).toBeLessThanOrEqual(1024);
    expect(peakHeight, `fallback scratch height (${peakHeight}) must be clamped <= 1024`).toBeLessThanOrEqual(1024);
    expect(peakWidth).toBeGreaterThanOrEqual(32);
  });
});

// =============================================================================
// 6. [R159-6][P1] codexModal.ts rollback invalidates signature + DocumentFragment batch insertBefore
// =============================================================================
describe('[R69-B9E #6] [R159-6][P1] codexModal rollback signature invalidation & insertBefore DocumentFragment batching', () => {
  it('invalidates lastCodexSignature on mid-render throw in open() and update() so retry/reopen never reveals corrupted DOM, and batches insertBefore via DocumentFragment', () => {
    activeEnv = installFakeEnv();
    const codexA = makeCodexView(20, 'alpha');
    const codexB = makeCodexView(20, 'beta');
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      // 6a. open(codexA) -> close() -> open(codexB) throws AFTER gridContainer.replaceChildren() -> next open(codexA) MUST rebuild codexA cleanly!
      modal.open(codexA);
      activeEnv.flushAllRafs();
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(20);
      modal.close();

      let armedOpenThrow = true;
      let replaceHits = 0;
      activeEnv.doc.onDomWrite = (el, op) => {
        if (armedOpenThrow && op === 'replaceChildren' && el.classList.contains('nc-codex-sections')) {
          replaceHits += 1;
        } else if (armedOpenThrow && replaceHits > 0 && op === 'appendChild' && el.classList.contains('nc-codex-grid')) {
          armedOpenThrow = false;
          throw new Error('simulated mid-render throw in open(codexB)');
        }
      };
      expect(() => modal.open(codexB)).toThrow('simulated mid-render throw in open(codexB)');
      activeEnv.doc.onDomWrite = null;
      expect(modal.isOpen()).toBe(false);

      // Re-opening codexA MUST re-render all 20 alpha cards (NOT skip via stale prevSig!)
      modal.open(codexA);
      activeEnv.flushAllRafs();
      const recoveredA = activeEnv.host.findAllByClass('nc-codex-card');
      expect(recoveredA, 'open(codexA) after failed open(codexB) must rebuild all 20 alpha cards').toHaveLength(20);
      expect(recoveredA[0]!.dataset.speciesId).toBe('alpha_sp_0');

      // 6b. update(codexB) while open throws mid-render -> retrying update(codexB) MUST NOT be a poisoned no-op!
      let armedUpdateThrow = true;
      let updateReplaceHits = 0;
      activeEnv.doc.onDomWrite = (el, op) => {
        if (armedUpdateThrow && op === 'replaceChildren' && el.classList.contains('nc-codex-sections')) {
          updateReplaceHits += 1;
        } else if (armedUpdateThrow && updateReplaceHits > 0 && op === 'appendChild' && el.classList.contains('nc-codex-grid')) {
          armedUpdateThrow = false;
          throw new Error('simulated mid-render throw in update(codexB)');
        }
      };
      expect(() => modal.update(codexB)).toThrow('simulated mid-render throw in update(codexB)');
      activeEnv.doc.onDomWrite = null;

      modal.update(codexB);
      activeEnv.flushAllRafs();
      const recoveredB = activeEnv.host.findAllByClass('nc-codex-card');
      expect(recoveredB, 'Retrying update(codexB) after mid-render throw must render all 20 beta cards').toHaveLength(20);
      expect(recoveredB[0]!.dataset.speciesId).toBe('beta_sp_0');
      modal.close();
      modal.releaseClosedCache?.();

      // 6c. Locate deep target (index 45 of 60) -> hydrating preceding cards before targetCard batches insertBefore via DocumentFragment!
      const codexDeep = makeCodexView(60, 'deep', 45);
      modal.open(codexDeep);
      const locateBtn = activeEnv.host.findByClass('nc-btn--amber')!;
      locateBtn.click();
      const grids = activeEnv.host.findAllByClass('nc-codex-grid');
      for (const g of grids) g.insertBeforeCalls = 0;

      activeEnv.flushAllRafs();
      const totalInsertBeforeCalls = grids.reduce((sum, g) => sum + g.insertBeforeCalls, 0);
      // Without DocumentFragment batching, ~21 preceding cards invoke ~21 individual insertBefore calls;
      // with DocumentFragment batching (10-card rAF batches), <= 4 calls suffice!
      expect(totalInsertBeforeCalls, 'Hydrating preceding cards must actually call insertBefore').toBeGreaterThanOrEqual(1);
      expect(totalInsertBeforeCalls, 'beforeNode hydration must batch via DocumentFragment (<= 6 insertBefore calls, not 20+)').toBeLessThanOrEqual(6);
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(60);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 7. [R159-7][P1] shrineOfferModal.ts inner opt.* & preview.* fail-closed
// =============================================================================
describe('[R69-B9E #7] [R159-7][P1] shrineOfferModal guards inner opt.* and preview.* getters', () => {
  it('fails closed with 0 throws on throwing getters in opt.* and opt.synergyPreviews[j].*', () => {
    activeEnv = installFakeEnv();
    const modal = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, {
      onPick: () => {},
      onSkip: () => {},
    });

    try {
      const hostilePreview = {} as NonNullable<ShrineOfferView['options'][number]['synergyPreviews']>[number];
      for (const k of [
        'tag',
        'tagLabel',
        'willActivateTier',
        'currentTier',
        'nextTier',
        'currentCount',
        'nextCount',
        'threshold',
        'chipLabel',
        'bonusSummary',
        'teaserBonusSummary',
      ]) {
        Object.defineProperty(hostilePreview, k, {
          enumerable: true,
          get() {
            throw new Error(`hostile preview.${k}`);
          },
        });
      }
      // Mid-read revoked option Proxy + throwing synergyPreviews[j].* getters must fail closed with 0 throws
      const midRevokeOptTarget = {
        id: 'relic_mid_rev',
        name: '折光灯',
        category: 'combat' as const,
        upside: '攻+2',
        downside: '无',
        charges: null,
        active: true,
        synergyPreviews: [hostilePreview],
      };
      const midRevokeOpt = Proxy.revocable(midRevokeOptTarget, {
        get(target, prop, receiver) {
          if (prop === 'upside') {
            midRevokeOpt.revoke();
            throw new TypeError('revoked mid-opt');
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      const safeOptWithHostilePreview: ShrineOfferView['options'][number] = {
        id: 'relic_preview_throw',
        name: '残碑镜',
        category: 'combat',
        upside: '盾+4',
        downside: '敌意+1',
        charges: null,
        active: true,
        synergyPreviews: [hostilePreview],
      };
      const offer: ShrineOfferView = {
        shrineId: 'shrine_hostile',
        source: 'shrine',
        options: [midRevokeOpt.proxy, safeOptWithHostilePreview],
      };

      expect(() => modal.update(offer)).not.toThrow();

      // Also verify opt.synergyPreviews throwing getter fails closed cleanly
      const hostileOpt2 = {
        id: 'relic_safe',
        name: '安稳灯',
        category: 'combat',
        upside: '攻+2',
        downside: '无',
      } as ShrineOfferView['options'][number];
      Object.defineProperty(hostileOpt2, 'synergyPreviews', {
        enumerable: true,
        get() {
          throw new Error('hostile opt.synergyPreviews');
        },
      });
      expect(() =>
        modal.update({
          shrineId: 'shrine_hostile_2',
          source: 'shrine',
          options: [hostileOpt2],
        }),
      ).not.toThrow();
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 8. [R159-8][P2] + R142 Top #1 / #3 / #4: Responsive CSS & 2F Lit Brazier Bezel
// =============================================================================
describe('[R69-B9E #8] [R159-8] & 16781 R142 Top #1 / #3 / #4 visual polish', () => {
  it('fixes [R159-8] (0,4,0) battle status-row padding-bottom, R142 Top #1 720p/1080p Boss [T] popover, and R142 Top #3 Codex focus scroll padding/margin', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // [R159-8] @media (max-height: 780px): (0,4,0) battle status-row bottom padding: 4px (preserves existing (0,3,0) & (0,2,0))
    const block780 = extractAllMediaBodies(css, /^@media\s*\(\s*max-height:\s*780px\s*\)$/).join('\n');
    const battleRow780 = extractExactRuleBodies(
      block780,
      '.nc-hud--battle .nc-party-slot-wrap > .nc-party-slot .nc-slot-status-row',
    );
    expect(battleRow780.length, 'Missing (0,4,0) battle .nc-slot-status-row rule in <=780px').toBeGreaterThan(0);
    expect(battleRow780.at(-1)!).toMatch(/padding-bottom:\s*4px/);

    // [R159-8] @media (max-width: 1120px), (max-height: 680px): (0,4,0) battle status-row bottom padding: 2px
    const blockCompact = extractAllMediaBodies(
      css,
      /^@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)$/,
    ).join('\n');
    const battleRowCompact = extractExactRuleBodies(
      blockCompact,
      '.nc-hud--battle .nc-party-slot-wrap > .nc-party-slot .nc-slot-status-row',
    );
    expect(battleRowCompact.length, 'Missing (0,4,0) battle .nc-slot-status-row rule in <=1120px/<=680px').toBeGreaterThan(0);
    expect(battleRowCompact.at(-1)!).toMatch(/padding-bottom:\s*2px/);

    // R142 Top #1 (720p): multi-foe Boss [T] popover steps to 129px (<=132px clearance), preserving base 122px & <=680px 118px guard
    const bossPopSel =
      '.nc-binding-bar > .nc-target-popover:has(> .nc-target-pop-switcher:not([hidden])):has(> .nc-target-pop-boss:not([hidden]))';
    const bossPop780 = extractExactRuleBodies(block780, bossPopSel);
    expect(bossPop780.length, 'Missing 720p multi-foe Boss [T] popover 129px rule').toBeGreaterThan(0);
    expect(bossPop780.at(-1)!).toMatch(/max-height:\s*129px/);
    expect(
      extractExactRuleBodies(block780, '.nc-binding-bar > .nc-target-popover').at(-1) ?? '',
    ).toMatch(/max-height:\s*122px/);

    const block680 = extractAllMediaBodies(css, /^@media\s*\(\s*max-height:\s*680px\s*\)$/).join('\n');
    const bossPop680 = extractExactRuleBodies(block680, bossPopSel);
    expect(bossPop680.length, 'Missing <=680px (0,4,0) multi-foe Boss [T] popover 118px guard').toBeGreaterThan(0);
    expect(bossPop680.at(-1)!).toMatch(/max-height:\s*118px/);

    // R142 Top #1 (1080p): synergy multi-foe Boss [T] popover reclaims ~6px internal slack while keeping max-height: 216px intact
    const block1080 = extractAllMediaBodies(
      css,
      /^@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*1080px\s*\)$/,
    ).join('\n');
    const bossPop1080 = extractExactRuleBodies(
      block1080,
      `.nc-hud--synergies-active ${bossPopSel}`,
    );
    expect(bossPop1080.length, 'Missing 1080p synergy multi-foe Boss [T] popover compact slack rule').toBeGreaterThan(0);
    expect(bossPop1080.at(-1)!).toMatch(/padding:\s*4px\s+10px/);
    expect(bossPop1080.at(-1)!).toMatch(/gap:\s*2px/);

    // R142 Top #3 (Codex last-row :focus-visible outline clearance inside scrollpane)
    const paneRules = extractExactRuleBodies(css, '.nc-codex-grid-wrap > .nc-codex-grid-pane').join('\n');
    expect(paneRules).toMatch(/scroll-padding-block:\s*(?:[89]|1[0-6])px/);
    const cardRules = extractExactRuleBodies(css, '.nc-codex-card').join('\n');
    expect(cardRules).toMatch(/scroll-margin-block:\s*[6-9]px/);
  });

  it('draws R142 Top #4 illuminated #D8E0F0 cool-stone square bezel on 2F lit Stele Brazier & 古炉 legend with >= 4.5:1 / >= 3.5:1 across all 13 vision models', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    try {
      const cells: MinimapCellView[] = [
        { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 3, y: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      ];
      const dungeon2f: DungeonView = {
        ...baseVm.dungeon!,
        floor: 2,
        width: 8,
        height: 8,
        playerX: 1,
        playerY: 1,
        cells,
        steleBraziers: [{ x: 3, y: 3, state: 'lit', turnsRemaining: 8 } satisfies SteleBrazierView],
      };

      const minimapCanvas = activeEnv.host.findByClass('nc-minimap-canvas')!;
      const mmCtx = minimapCanvas.getContext('2d')!;
      mmCtx.clearOps();

      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: dungeon2f,
        },
        { isPreview: false },
      );

      // Lit brazier frames amber flame inside #D8E0F0 illuminated cool-stone square bezel (1.5px), distinct from #C4D0E8 (unlit) & #A8B8D4 (spent)
      expect(
        mmCtx.ops.some(
          (op) =>
            op.kind === 'stroke' &&
            op.shape === 'poly' &&
            op.style.toUpperCase() === '#D8E0F0' &&
            op.lineWidth === 1.5,
        ),
        '2F lit stele brazier must stroke #D8E0F0 illuminated cool-stone square bezel at 1.5px',
      ).toBe(true);
      expect(
        mmCtx.ops.some((op) => op.kind === 'fill' && op.style.toUpperCase() === withAlpha(PALETTE.amberBright, 0.36).toUpperCase()),
        '2F lit stele brazier must retain radiant halo',
      ).toBe(true);
      expect(
        mmCtx.ops.some((op) => op.kind === 'fill' && op.style.toUpperCase() === PALETTE.amberBright.toUpperCase()),
        '2F lit stele brazier must retain inner #F2C57C amber flame',
      ).toBe(true);
      expect(
        mmCtx.ops.some((op) => op.kind === 'stroke' && op.style.toUpperCase() === '#C4D0E8'),
        '2F lit stele brazier must NOT reuse unlit #C4D0E8 stroke (r69-b8y contract)',
      ).toBe(false);

      // Legend swatch canvas for 古炉 also draws the #D8E0F0 stone square bezel!
      const legendEl = activeEnv.host.findByClass('nc-minimap-legend')!;
      const brazierItem = legendEl.findAll((el) => el.dataset.legendMarker === 'brazier')[0]!;
      const legendCanvas = brazierItem.querySelectorAll('canvas')[0]!;
      const legendCtx = legendCanvas.getContext('2d')!;
      expect(
        legendCtx.ops.some(
          (op) =>
            op.kind === 'stroke' &&
            op.shape === 'poly' &&
            op.style.toUpperCase() === '#D8E0F0' &&
            op.lineWidth === 1.5,
        ),
        '古炉 12x12 legend swatch must show the #D8E0F0 cool-stone square bezel',
      ).toBe(true);

      // True 13-model WCAG contrast verification for #D8E0F0
      const bezelRgb = parseHexRgb('#D8E0F0');
      const f2Live = getFloorMinimapPalette(2);
      expect(minContrastAll13Models(bezelRgb, parseHexRgb(PALETTE.bgAbyss))).toBeGreaterThanOrEqual(4.5);
      expect(minContrastAll13Models(bezelRgb, parseHexRgb('#232B1D'))).toBeGreaterThanOrEqual(3.5);
      expect(minContrastAll13Models(bezelRgb, parseHexRgb('#192014'))).toBeGreaterThanOrEqual(3.5);
      expect(minContrastAll13Models(bezelRgb, parseHexRgb(f2Live.floorVisible))).toBeGreaterThanOrEqual(3.5);
      expect(minContrastAll13Models(bezelRgb, parseHexRgb(f2Live.floorExplored))).toBeGreaterThanOrEqual(3.5);
    } finally {
      hud.destroy();
    }
  });

  it('enforces all global hard redlines and balanced CSS braces', () => {
    const css = readRepoFile('src/ui/styles.css');
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `CSS brace underflow at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'CSS braces must be balanced').toBe(0);
    expect(findForbiddenTerm(readRepoFile('tests/r69-b9e-r159-audit-and-r142-visual-polish.test.ts'))).toBeNull();
  });
});
