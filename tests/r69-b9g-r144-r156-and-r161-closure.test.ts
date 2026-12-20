import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { drawBossHudBar, releaseBossStageContextCaches } from '../src/render/bossStage';
import type { BossStageHudView } from '../src/render/bossStage';
import { disposeCreatureCaches, drawCreature } from '../src/render/creatures';
import type { CreatureRenderSpec } from '../src/render/creatures';
import { PALETTE } from '../src/render/palette';
import { drawUnitStatusAuras } from '../src/render/statusAura';
import type { UnitStatusAuraInput } from '../src/render/statusAura';
import { mountAltarOfferModal } from '../src/ui/altarOfferModal';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountEliteTrialModal } from '../src/ui/eliteTrialModal';
import { mountHud } from '../src/ui/hud';
import { mountPactReplaceModal } from '../src/ui/pactReplaceModal';
import type { PactReplaceRequest } from '../src/ui/pactReplaceModal';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type { MetaChronicleSummary } from '../src/save/chronicle';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  BattleEventView,
  CodexView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// Minimal Fake DOM / Canvas Harnesses (isolated per test, 0 global leakage)
// =============================================================================

type Listener = (event: Record<string, unknown>) => void;

class FakeClassList {
  private readonly tokens = new Set<string>();
  constructor(private readonly owner: FakeElement) {}
  setFromString(raw: string): void {
    this.tokens.clear();
    for (const t of raw.split(/\s+/)) {
      if (t) this.tokens.add(t);
    }
  }
  toString(): string {
    return Array.from(this.tokens).join(' ');
  }
  add(...names: string[]): void {
    for (const n of names) if (n) this.tokens.add(n);
    this.owner._syncClassName();
  }
  remove(...names: string[]): void {
    for (const n of names) this.tokens.delete(n);
    this.owner._syncClassName();
  }
  toggle(name: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.tokens.has(name)) {
        this.tokens.delete(name);
        this.owner._syncClassName();
        return false;
      }
      this.tokens.add(name);
      this.owner._syncClassName();
      return true;
    }
    if (force) this.tokens.add(name);
    else this.tokens.delete(name);
    this.owner._syncClassName();
    return force;
  }
  contains(name: string): boolean {
    return this.tokens.has(name);
  }
}

class FakeElement {
  readonly tagName: string;
  id = '';
  hidden = false;
  disabled = false;
  tabIndex = 0;
  type = '';
  title = '';
  value = '';
  width = 0;
  height = 0;
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  parentNode: FakeElement | null = null;
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  dataset: Record<string, string> = {};
  style: Record<string, string | ((k: string, v: string) => void)> & {
    setProperty(k: string, v: string): void;
  } = {
    setProperty(k: string, v: string): void {
      this[k] = v;
    },
  };
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Set<Listener>>();
  readonly classList: FakeClassList;
  private _className = '';
  private _text = '';

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList(this);
  }

  get className(): string {
    return this._className;
  }
  set className(val: string) {
    this._className = String(val ?? '');
    this.classList.setFromString(this._className);
  }
  _syncClassName(): void {
    this._className = this.classList.toString();
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(val: string | null) {
    this._text = val == null ? '' : String(val);
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children = [];
  }

  get childNodes(): FakeElement[] {
    return this.children;
  }
  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  get lastChild(): FakeElement | null {
    return this.children[this.children.length - 1] ?? null;
  }

  appendChild<T extends FakeElement>(child: T): T {
    if (child.tagName === '#DOCUMENT-FRAGMENT') {
      const moved = [...child.children];
      child.children = [];
      for (const m of moved) {
        this.appendChild(m);
      }
      return child;
    }
    if (child.parentNode) {
      child.remove();
    }
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  insertBefore<T extends FakeElement>(child: T, ref: FakeElement | null): T {
    if (ref === null) return this.appendChild(child);
    if (child.tagName === '#DOCUMENT-FRAGMENT') {
      const moved = [...child.children];
      child.children = [];
      for (const m of moved) {
        this.insertBefore(m, ref);
      }
      return child;
    }
    if (child.parentNode) child.remove();
    const idx = this.children.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    child.parentElement = this;
    this.children.splice(idx, 0, child);
    return child;
  }

  removeChild<T extends FakeElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
    }
    return child;
  }

  replaceChildren(...nodes: Array<FakeElement | string>): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children = [];
    this._text = '';
    for (const n of nodes) {
      if (typeof n === 'string') {
        this._text += n;
      } else {
        this.appendChild(n);
      }
    }
  }

  remove(): void {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }

  setAttribute(k: string, v: string): void {
    const str = String(v);
    this.attributes.set(k, str);
    if (k === 'class') this.className = str;
    if (k === 'id') this.id = str;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  hasAttribute(k: string): boolean {
    return this.attributes.has(k);
  }

  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }
  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }
  focus(): void {}
  blur(): void {}
  scrollIntoView(): void {}
  getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 120,
      bottom: 40,
      width: 120,
      height: 40,
      toJSON: () => ({}),
    };
  }
  getContext(): CanvasRenderingContext2D {
    return createStubCanvasCtx();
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
    for (const c of this.children) {
      c.findAllByClass(cls, out);
    }
    return out;
  }
  querySelector(sel: string): FakeElement | null {
    const clean = sel.trim().replace(/^\./, '');
    return this.findByClass(clean);
  }
  querySelectorAll(sel: string): FakeElement[] {
    const clean = sel.trim();
    if (clean.startsWith('.')) return this.findAllByClass(clean.slice(1));
    const upper = clean.toUpperCase();
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      if (node.tagName === upper) out.push(node);
      for (const c of node.children) walk(c);
    };
    walk(this);
    return out;
  }
}

function createStubCanvasCtx(): CanvasRenderingContext2D {
  const grad = { addColorStop() {} };
  return {
    save() {},
    restore() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    ellipse() {},
    rect() {},
    fill() {},
    stroke() {},
    clip() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    fillText() {},
    strokeText() {},
    translate() {},
    scale() {},
    rotate() {},
    setTransform() {},
    resetTransform() {},
    drawImage() {},
    setLineDash() {},
    getLineDash: () => [],
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
    measureText: (txt: string) => ({ width: txt.length * 8 }),
    globalAlpha: 1,
    fillStyle: '#0E1422',
    strokeStyle: '#0E1422',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    canvas: { width: 128, height: 128 },
  } as unknown as CanvasRenderingContext2D;
}

interface FakeDomEnv {
  host: FakeElement;
  windowListeners: Map<string, Set<Listener>>;
  documentListeners: Map<string, Set<Listener>>;
  rafQueue: Array<{ id: number; cb: FrameRequestCallback }>;
  totalWindowListeners(): number;
  totalDocumentListeners(): number;
  dispatchKeyDown(key: string, code: string): void;
  restore(): void;
}

let activeEnv: FakeDomEnv | null = null;

function installFakeDom(opts?: {
  throwOnWindowAddListenerAt?: number;
  throwOnDocumentAddListenerAt?: number;
}): FakeDomEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;

  const host = new FakeElement('div');
  const body = new FakeElement('body');
  body.appendChild(host);

  const windowListeners = new Map<string, Set<Listener>>();
  const documentListeners = new Map<string, Set<Listener>>();
  const rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
  let nextRafId = 1;
  let winAddCount = 0;
  let docAddCount = 0;

  const fakeDoc = {
    body,
    documentElement: body,
    activeElement: body,
    createElement: (tag: string) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement('#document-fragment'),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: (type: string, fn: Listener) => {
      docAddCount += 1;
      if (opts?.throwOnDocumentAddListenerAt === docAddCount) {
        throw new Error(`simulated document.addEventListener throw #${docAddCount}`);
      }
      let set = documentListeners.get(type);
      if (!set) {
        set = new Set();
        documentListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      documentListeners.get(type)?.delete(fn);
    },
  };

  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    document: fakeDoc,
    matchMedia: () => ({ matches: false }),
    addEventListener: (type: string, fn: Listener) => {
      winAddCount += 1;
      if (opts?.throwOnWindowAddListenerAt === winAddCount) {
        throw new Error(`simulated window.addEventListener throw #${winAddCount}`);
      }
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      windowListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      const idx = rafQueue.findIndex((item) => item.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    },
  };

  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).requestAnimationFrame = fakeWin.requestAnimationFrame;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = fakeWin.cancelAnimationFrame;

  const env: FakeDomEnv = {
    host,
    windowListeners,
    documentListeners,
    rafQueue,
    totalWindowListeners() {
      let n = 0;
      for (const s of windowListeners.values()) n += s.size;
      return n;
    },
    totalDocumentListeners() {
      let n = 0;
      for (const s of documentListeners.values()) n += s.size;
      return n;
    },
    dispatchKeyDown(key: string, code: string) {
      const evt = {
        type: 'keydown',
        key,
        code,
        repeat: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: body,
        preventDefault() {},
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      for (const fn of [...(windowListeners.get('keydown') ?? [])]) {
        fn(evt);
      }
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
  activeEnv = env;
  return env;
}

afterEach(() => {
  vi.restoreAllMocks();
  disposeCreatureCaches();
  releaseBossStageContextCaches();
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// CSS & True 13-Model WCAG 2.1 Helpers
// =============================================================================

const REPO_ROOT = resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlocks(css: string, headerRe: RegExp): string[] {
  const results: string[] = [];
  const re = new RegExp(headerRe.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const braceStart = css.indexOf('{', m.index + m[0].length);
    if (braceStart < 0) break;
    let depth = 0;
    let end = -1;
    for (let i = braceStart; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end > braceStart) {
      results.push(css.slice(braceStart + 1, end));
    }
  }
  return results;
}

function normalizeSel(sel: string): string {
  return sel.replace(/\s+/g, ' ').trim();
}

function extractExactRuleBlocks(cssText: string, exactSelector: string): string[] {
  const wanted = normalizeSel(exactSelector);
  const out: string[] = [];
  let i = 0;
  while (i < cssText.length) {
    const open = cssText.indexOf('{', i);
    if (open < 0) break;
    let depth = 1;
    let j = open + 1;
    while (j < cssText.length && depth > 0) {
      if (cssText[j] === '{') depth += 1;
      else if (cssText[j] === '}') depth -= 1;
      j += 1;
    }
    const header = cssText.slice(i, open).trim();
    const body = cssText.slice(open + 1, j - 1);
    if (header.startsWith('@')) {
      out.push(...extractExactRuleBlocks(body, exactSelector));
    } else {
      const sels = header.split(',').map(normalizeSel);
      if (sels.includes(wanted)) {
        out.push(body);
      }
    }
    i = j;
  }
  return out;
}

type Rgb = readonly [number, number, number];

function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function overRgb(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}

function srgbToLin(c: number): number {
  const s = Math.max(0, Math.min(255, c)) / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function linToSrgb(l: number): number {
  const c = Math.max(0, Math.min(1, l));
  return (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255;
}

function relLum(rgb: Rgb): number {
  return 0.2126 * srgbToLin(rgb[0]) + 0.7152 * srgbToLin(rgb[1]) + 0.0722 * srgbToLin(rgb[2]);
}

function contrastRatioRgb(a: Rgb, b: Rgb): number {
  const la = relLum(a);
  const lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function applyLinearMatrix(rgb: Rgb, m: readonly (readonly [number, number, number])[]): Rgb {
  const lr = srgbToLin(rgb[0]);
  const lg = srgbToLin(rgb[1]);
  const lb = srgbToLin(rgb[2]);
  return [
    linToSrgb(m[0]![0] * lr + m[0]![1] * lg + m[0]![2] * lb),
    linToSrgb(m[1]![0] * lr + m[1]![1] * lg + m[1]![2] * lb),
    linToSrgb(m[2]![0] * lr + m[2]![1] * lg + m[2]![2] * lb),
  ];
}

function applySrgbMatrix(rgb: Rgb, m: readonly (readonly [number, number, number])[]): Rgb {
  return [
    Math.max(0, Math.min(255, m[0]![0] * rgb[0] + m[0]![1] * rgb[1] + m[0]![2] * rgb[2])),
    Math.max(0, Math.min(255, m[1]![0] * rgb[0] + m[1]![1] * rgb[1] + m[1]![2] * rgb[2])),
    Math.max(0, Math.min(255, m[2]![0] * rgb[0] + m[2]![1] * rgb[1] + m[2]![2] * rgb[2])),
  ];
}

// True 13-model suite: Normal + Vienot P/D/T + Machado 2009 P/D/T + Brettel 1997 P/D/T (A/B) + Grayscale
const VIENOT_P = [
  [0.11238, 0.88762, 0.0],
  [0.11238, 0.88762, 0.0],
  [0.00401, -0.00401, 1.0],
] as const;
const VIENOT_D = [
  [0.29275, 0.70725, 0.0],
  [0.29275, 0.70725, 0.0],
  [-0.02234, 0.02234, 1.0],
] as const;
const VIENOT_T = [
  [1.0, 0.14461, -0.14461],
  [0.0, 0.85924, 0.14076],
  [0.0, 0.85924, 0.14076],
] as const;

const MACHADO_P = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
] as const;
const MACHADO_D = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
] as const;
const MACHADO_T = [
  [1.255528, -0.076749, -0.178779],
  [-0.078411, 0.930809, 0.147602],
  [0.004733, 0.691367, 0.3039],
] as const;

const BRETTEL_PA = [
  [0.1451, 1.20165, -0.34675],
  [0.10447, 0.85316, 0.04237],
  [0.00429, -0.00603, 1.00174],
] as const;
const BRETTEL_PB = [
  [0.14115, 1.16782, -0.30897],
  [0.10495, 0.8573, 0.03776],
  [0.00431, -0.00586, 1.00155],
] as const;
const BRETTEL_DA = [
  [0.36198, 0.86755, -0.22953],
  [0.26099, 0.64512, 0.09389],
  [-0.01975, 0.02686, 0.99289],
] as const;
const BRETTEL_DB = [
  [0.37009, 0.8854, -0.25549],
  [0.25767, 0.63782, 0.10451],
  [-0.0195, 0.02741, 0.99209],
] as const;
const BRETTEL_TA = [
  [1.01354, 0.14268, -0.15622],
  [-0.01181, 0.87561, 0.13619],
  [0.07707, 0.81208, 0.11085],
] as const;
const BRETTEL_TB = [
  [0.93337, 0.19999, -0.13336],
  [0.05809, 0.82565, 0.11626],
  [-0.37923, 1.13825, 0.24098],
] as const;

function minContrast13Models(fg: Rgb, bg: Rgb): number {
  const models: Array<(c: Rgb) => Rgb> = [
    (c) => c,
    (c) => applyLinearMatrix(c, VIENOT_P),
    (c) => applyLinearMatrix(c, VIENOT_D),
    (c) => applyLinearMatrix(c, VIENOT_T),
    (c) => applySrgbMatrix(c, MACHADO_P),
    (c) => applySrgbMatrix(c, MACHADO_D),
    (c) => applySrgbMatrix(c, MACHADO_T),
    (c) => applyLinearMatrix(c, BRETTEL_PA),
    (c) => applyLinearMatrix(c, BRETTEL_PB),
    (c) => applyLinearMatrix(c, BRETTEL_DA),
    (c) => applyLinearMatrix(c, BRETTEL_DB),
    (c) => applyLinearMatrix(c, BRETTEL_TA),
    (c) => applyLinearMatrix(c, BRETTEL_TB),
    (c) => {
      const g = linToSrgb(relLum(c));
      return [g, g, g];
    },
  ];
  let worst = Number.POSITIVE_INFINITY;
  for (const fn of models) {
    const cr = contrastRatioRgb(fn(fg), fn(bg));
    if (cr < worst) worst = cr;
  }
  return worst;
}

function parseRgbaString(style: string): { rgb: Rgb; alpha: number } | null {
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(
    style.trim(),
  );
  if (m) {
    return {
      rgb: [Number(m[1]), Number(m[2]), Number(m[3])],
      alpha: m[4] !== undefined ? Number(m[4]) : 1,
    };
  }
  if (/^#[0-9a-f]{6}$/i.test(style.trim())) {
    return { rgb: hexToRgb(style.trim()), alpha: 1 };
  }
  return null;
}

// =============================================================================
// 1. Core [R156-3][P1] + [R161-9][P2]: creatures.ts oversized speciesId DoS & hot-path snapshot
// =============================================================================

describe('Push #53 [Core R156-3 & R161-9]: creatures.ts truncates >128-char speciesId before hashing and skips redundant scratch re-validation', () => {
  it('draws 20 frames with a 2,000,000-char speciesId in < 35ms (eliminating 259ms hash DoS)', () => {
    const ctx = createStubCanvasCtx();
    const longId = 'echo_eave_' + 'x'.repeat(2_000_000);
    const spec: CreatureRenderSpec = {
      speciesId: longId,
      clan: 'echo',
      element: 'wood',
      isBoss: false,
      facing: 'right',
      undiscovered: false,
      hitFlash: 0,
    };

    const t0 = performance.now();
    for (let i = 0; i < 20; i += 1) {
      drawCreature(ctx, spec, 64, 64, 96, i * 0.05);
    }
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(35);
  });

  it('[R161-9] drawCreatureWithSnapshot & buildCreatureAffixKey read already-validated SCRATCH_DRAW_SPEC directly without redundant safeCreatureProp calls', () => {
    const src = readRepoFile('src/render/creatures.ts');
    const fnStart = src.indexOf('function drawCreatureWithSnapshot(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = src.indexOf('\nfunction ', fnStart + 10);
    const body = src.slice(fnStart, fnEnd > fnStart ? fnEnd : fnStart + 4000);
    expect(body).not.toContain('safeCreatureProp');

    const affixStart = src.indexOf('function buildCreatureAffixKey(');
    const affixEnd = src.indexOf('\nlet sharedFlashScratch', affixStart);
    const affixBody = src.slice(affixStart, affixEnd);
    expect(affixBody).not.toContain('safeCreatureProp');
  });
});

// =============================================================================
// 2. Core [R156-4][P1]: All 11 UI mount functions rollback on appendChild/listener throw
// =============================================================================

describe('Push #53 [Core R156-4][P1]: all 11 UI mount functions leak 0 global listeners and 0 DOM children when container.appendChild or addEventListener throws', () => {
  const mounters: ReadonlyArray<{ readonly name: string; readonly mount: (el: HTMLElement) => void }> = [
    { name: 'hud', mount: (el) => { mountHud(el); } },
    { name: 'baseCampOverlay', mount: (el) => { mountBaseCampOverlay(el); } },
    { name: 'settlementOverlay', mount: (el) => { mountSettlementOverlay(el); } },
    { name: 'shrineOfferModal', mount: (el) => { mountShrineOfferModal(el, { onPick: () => {}, onSkip: () => {} }); } },
    { name: 'altarOfferModal', mount: (el) => { mountAltarOfferModal(el, { onChoose: () => {} }); } },
    { name: 'vaultOfferModal', mount: (el) => { mountVaultOfferModal(el, { onChoose: () => {} }); } },
    { name: 'sanctuaryModal', mount: (el) => { mountSanctuaryModal(el, { onChoose: () => {} }); } },
    { name: 'pactReplaceModal', mount: (el) => { mountPactReplaceModal(el, { onSelectSlot: () => {}, onCancel: () => {} }); } },
    { name: 'codexModal', mount: (el) => { mountCodexModal(el); } },
    { name: 'chronicleModal', mount: (el) => { mountChronicleModal(el, {}); } },
    { name: 'eliteTrialModal', mount: (el) => { mountEliteTrialModal(el, { onChoose: () => {} }); } },
  ];

  it('leaks 0 window/document listeners and 0 children when 1st container.appendChild throws across all 11 UI mounts', () => {
    for (const entry of mounters) {
      const env = installFakeDom();
      const badHost = new FakeElement('div');
      badHost.appendChild = (() => {
        throw new Error(`${entry.name} appendChild boom`);
      }) as typeof badHost.appendChild;

      expect(() => entry.mount(badHost as unknown as HTMLElement), entry.name).toThrow(
        `${entry.name} appendChild boom`,
      );
      expect(env.totalWindowListeners(), `${entry.name}: leaked window listeners`).toBe(0);
      expect(env.totalDocumentListeners(), `${entry.name}: leaked document listeners`).toBe(0);
      expect(badHost.children.length, `${entry.name}: orphaned children`).toBe(0);
      env.restore();
      activeEnv = null;
    }
  });

  it('mountHud rolls back 1st root child and all global listeners when 2nd appendChild (relicToastLayer) or 2nd window.addEventListener throws', () => {
    // A. Throw on 2nd appendChild
    const envA = installFakeDom();
    let appendCount = 0;
    const origAppend = envA.host.appendChild.bind(envA.host);
    envA.host.appendChild = ((node: FakeElement) => {
      appendCount += 1;
      if (appendCount === 2) {
        throw new Error('relicToastLayer append boom');
      }
      return origAppend(node);
    }) as typeof envA.host.appendChild;

    expect(() => mountHud(envA.host as unknown as HTMLElement)).toThrow('relicToastLayer append boom');
    expect(envA.totalWindowListeners()).toBe(0);
    expect(envA.totalDocumentListeners()).toBe(0);
    expect(envA.host.children.length).toBe(0);
    envA.restore();
    activeEnv = null;

    // B. Throw on 2nd window.addEventListener (after 1st doc + 1st win listener attached)
    const envB = installFakeDom({ throwOnWindowAddListenerAt: 2 });
    expect(() => mountHud(envB.host as unknown as HTMLElement)).toThrow(
      'simulated window.addEventListener throw #2',
    );
    expect(envB.totalWindowListeners()).toBe(0);
    expect(envB.totalDocumentListeners()).toBe(0);
    expect(envB.host.children.length).toBe(0);
  });
});

// =============================================================================
// 3. Core [R156-5][P1]: hud.ts collectBattleLogEvents / resolveBattleUnitName guards
// =============================================================================

describe('Push #53 [Core R156-5][P1]: hud.ts battle log fails closed on hostile event/unit getters & revoked Proxies', () => {
  it('does not throw when battle log events or allies/foes units contain revoked Proxies or throwing getters', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const hostileEvent: Record<string, unknown> = { id: 'ev_hostile_1' };
      for (const prop of ['label', 'kind', 'value', 'effectiveness', 'turn', 'sourceId', 'targetId']) {
        Object.defineProperty(hostileEvent, prop, {
          enumerable: true,
          get() {
            throw new Error(`ev.${prop} boom`);
          },
        });
      }

      const revUnit = Proxy.revocable(
        { instanceId: 'u_rev', name: '幽影' },
        {},
      );
      revUnit.revoke();

      const throwingUnit: Record<string, unknown> = {};
      Object.defineProperty(throwingUnit, 'instanceId', {
        enumerable: true,
        get() {
          throw new Error('unit.instanceId boom');
        },
      });
      Object.defineProperty(throwingUnit, 'name', {
        enumerable: true,
        get() {
          throw new Error('unit.name boom');
        },
      });

      const goodEvent: BattleEventView = {
        id: 'ev_good_2',
        kind: 'hit',
        sourceId: 'ally_0',
        targetId: 'foe_0',
        value: 24,
        label: '命中 24 伤',
        effectiveness: 'advantage',
        turn: 1,
      };

      const hostileVm: UiViewModel = {
        ...baseVm,
        battle: {
          ...baseVm.battle!,
          allies: [
            revUnit.proxy as unknown as UnitView,
            throwingUnit as unknown as UnitView,
            ...baseVm.battle!.allies,
          ],
          foes: [
            revUnit.proxy as unknown as UnitView,
            throwingUnit as unknown as UnitView,
            ...baseVm.battle!.foes,
          ],
          recentEvents: [
            hostileEvent as unknown as BattleEventView,
            goodEvent,
          ],
        },
      };

      expect(() => hud.update(hostileVm, { isPreview: false })).not.toThrow();
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 4. [R161-1][P1] + Core [R156-Play-1] + QA Commit R61: .nc-condition-pill--unmet overflow
// =============================================================================

describe('Push #53 [R161-1 & Core R156-Play-1]: .nc-condition-pill--unmet wraps ultra-long (>=32-char) guidance & fixes (0,2,0) compact-gap conflict', () => {
  it('sets .nc-condition-pill--long ONLY for >=32-char conditions (preserving r51-b 29-char Boss contract) and wraps full-width in styles.css', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const pill = env.host.findByClass('nc-condition-pill')!;
      const factors = env.host.findByClass('nc-binding-factors')!;

      // 26-char Boss condition (r51-b Case B, bonus=0): must NOT get --long or --compact
      hud.update(
        {
          ...baseVm,
          battle: {
            ...baseVm.battle!,
            binding: {
              ...baseVm.battle!.binding!,
              conditionMet: false,
              bondConditionLabel: '需将目标生命压至 50% 以下',
              bondConditionProgress: '当前 64%',
              breakdown: {
                basePct: 30,
                weaknessBonusPct: 16,
                sameClanCount: 1,
                sameClanBonusPct: 10,
                hostilityPenaltyPct: 18,
                relicAffixBonusPct: 0,
              },
            },
          },
        },
        { isPreview: false },
      );
      expect(pill.classList.contains('nc-condition-pill--long')).toBe(false);
      expect(factors.classList.contains('nc-binding-factors--compact')).toBe(false);

      // 39-char element-unreachable warning (Core R156-Play-1, bonus=0): MUST get --long AND compact factors
      hud.update(
        {
          ...baseVm,
          battle: {
            ...baseVm.battle!,
            binding: {
              ...baseVm.battle!.binding!,
              conditionMet: false,
              bondConditionLabel: '需以五行克制命中 1 次（木惧金 · 全队无金行技，本战无法解锁）',
              bondConditionProgress: '0/1',
              breakdown: {
                basePct: 22,
                weaknessBonusPct: 0,
                sameClanCount: 1,
                sameClanBonusPct: 8,
                hostilityPenaltyPct: 18,
                relicAffixBonusPct: 0,
              },
            },
          },
        },
        { isPreview: false },
      );
      expect(pill.textContent).toContain('本战无法解锁');
      expect(pill.classList.contains('nc-condition-pill--long')).toBe(true);
      expect(factors.classList.contains('nc-binding-factors--compact')).toBe(true);
    } finally {
      hud.destroy();
    }

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    // 1. Long condition wrap rules
    const wrapRow =
      extractExactRuleBlocks(
        css,
        '.nc-binding-bar > .nc-binding-bottom:has(> .nc-condition-pill.nc-condition-pill--long:not([hidden]))',
      ).at(-1) ?? '';
    expect(wrapRow).toMatch(/flex-wrap:\s*wrap/);

    const longPill =
      extractExactRuleBlocks(
        css,
        '.nc-binding-bar > .nc-binding-bottom > .nc-condition-pill.nc-condition-pill--long:not([hidden])',
      ).at(-1) ?? '';
    expect(longPill).toMatch(/flex:\s*1\s+1\s+100%/);
    expect(longPill).toMatch(/white-space:\s*normal/);

    // 2. (0,3,0) compact gap/padding overrides defeating base (0,2,0) gap: 5px at <=780px
    const mq780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/).join('\n');
    const compactGap780 =
      extractExactRuleBlocks(
        mq780,
        '.nc-binding-bottom > .nc-binding-factors.nc-binding-factors--compact',
      ).at(-1) ?? '';
    expect(compactGap780).toMatch(/gap:\s*3px/);

    const compactChip780 =
      extractExactRuleBlocks(
        mq780,
        '.nc-binding-bottom > .nc-binding-factors.nc-binding-factors--compact > .nc-factor-chip',
      ).at(-1) ?? '';
    expect(compactChip780).toMatch(/padding:\s*1px\s+5px/);
  });
});

// =============================================================================
// 5. [R161-2][P1] + R144 Top #1 & [R161-3][P1] + R144 Top #2: [T] popover 720p & 1080p
// =============================================================================

describe('Push #53 [R161-2/3 & R144 Top #1/#2]: [T] popover clears 720p multi-foe non-Boss & 1080p 3-status multi-clan Boss', () => {
  it('[R161-2 / R144 Top #1] steps 720p multi-foe non-Boss [T] popover to 130px (<=132px) with <=680px 118px guard', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const sel =
      '.nc-binding-bar > .nc-target-popover:has(> .nc-target-pop-switcher:not([hidden])):has(> .nc-target-pop-boss[hidden])';

    const mq780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/).join('\n');
    const rule780 = extractExactRuleBlocks(mq780, sel).at(-1) ?? '';
    expect(rule780).toMatch(/max-height:\s*130px/);

    const mq680 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*680px\s*\)/).join('\n');
    const rule680 = extractExactRuleBlocks(mq680, sel).at(-1) ?? '';
    expect(rule680).toMatch(/max-height:\s*118px/);
  });

  it('[R161-3 / R144 Top #2] compacts 3+ status chips in hud.ts (preserving full title/aria-label) and tightens 1080p multi-foe Boss CSS + Row-2 clan fold', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const foe0 = baseVm.battle!.foes[0]!;

      // 2 statuses -> preserves full label with （shortLbl） & · 余 N 回合
      hud.update(
        {
          ...baseVm,
          battle: {
            ...baseVm.battle!,
            foes: [
              {
                ...foe0,
                statuses: [
                  { id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 3, tone: 'debuff' },
                  { id: 'seal', shortLabel: '印', stacks: 1, duration: 2, tone: 'debuff' },
                ],
              },
            ],
          },
        },
        { isPreview: false },
      );
      // Open [T] target inspector popover first so status chips populate
      env.dispatchKeyDown('t', 'KeyT');
      const twoItems = env.host.findAllByClass('nc-target-pop-status-item');
      expect(twoItems).toHaveLength(2);
      expect(twoItems[0]!.textContent).toContain('余 3 回合');

      // 3+ statuses -> compacts text so 3 chips fit 1 row at 1080p, while title preserves full wording
      hud.update(
        {
          ...baseVm,
          battle: {
            ...baseVm.battle!,
            foes: [
              {
                ...foe0,
                statuses: [
                  { id: 'corrode', shortLabel: '蚀', stacks: 3, duration: 3, tone: 'debuff' },
                  { id: 'seal', shortLabel: '印', stacks: 2, duration: 2, tone: 'debuff' },
                  { id: 'vulnerable', shortLabel: '易', stacks: 2, duration: 2, tone: 'debuff' },
                ],
              },
            ],
          },
        },
        { isPreview: false },
      );
      const threeItems = env.host.findAllByClass('nc-target-pop-status-item');
      expect(threeItems).toHaveLength(3);
      expect(threeItems[0]!.textContent).not.toContain('（蚀）');
      expect(threeItems[0]!.textContent).toContain('余3回');
      expect(threeItems[0]!.title).toContain('余 3 回合');
      expect(threeItems[0]!.getAttribute('aria-label')).toBe(threeItems[0]!.title);
    } finally {
      hud.destroy();
    }

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const mq1080 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*1080px\s*\)/,
    ).join('\n');

    const nonSynBoss =
      extractExactRuleBlocks(
        mq1080,
        '.nc-binding-bar > .nc-target-popover:has(> .nc-target-pop-switcher:not([hidden])):has(> .nc-target-pop-boss:not([hidden]))',
      ).at(-1) ?? '';
    expect(nonSynBoss).toMatch(/padding:\s*4px\s+10px/);
    expect(nonSynBoss).toMatch(/gap:\s*2px/);

    const row2Push =
      extractExactRuleBlocks(
        mq1080,
        '.nc-hud--synergies-active .nc-binding-bar > .nc-target-popover:has(> .nc-target-pop-switcher:not([hidden])):has(> .nc-target-pop-boss:not([hidden])) > .nc-target-pop-clan > .nc-target-pop-clan-line:nth-of-type(n + 2)',
      ).at(-1) ?? '';
    expect(row2Push).toMatch(/margin-top:\s*3px/);
  });
});

// =============================================================================
// 6. [R161-4][P1] + @mon-qa [QA-Vis-BaseCampRelicDescBottomSliver] + R144 Top #3
// =============================================================================

describe('Push #53 [R161-4 & QA BaseCamp Sliver]: BaseCamp loadout detail has stable fixed height at 720p & 1080p (0px hover jump, 0px sliver)', () => {
  it('stabilizes 1080p (>=1121x900) min-height >= 112px and 720p (700..780px) returning/pre-run/dual-banner fixed heights without breaking r69-b8s or 1121x681', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const mq900 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*min-height:\s*900px\s*\)/,
    ).join('\n');
    const detail1080 =
      extractExactRuleBlocks(
        mq900,
        '.nc-basecamp-shell > .nc-basecamp-body > .nc-basecamp-squad-col > .nc-basecamp-loadout-section > .nc-basecamp-loadout-detail.nc-basecamp-loadout-detail--structured',
      ).at(-1) ?? '';
    expect(detail1080).toMatch(/min-height:\s*112px/);

    const mq700to780 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*min-height:\s*700px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    ).join('\n');

    const retDetail720 =
      extractExactRuleBlocks(
        mq700to780,
        '.nc-basecamp-shell > .nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-first-guide[hidden] ~ .nc-basecamp-body > .nc-basecamp-squad-col > .nc-basecamp-loadout-section > .nc-basecamp-loadout-detail.nc-basecamp-loadout-detail--structured',
      ).at(-1) ?? '';
    expect(retDetail720).toMatch(/height:\s*91px/);
    expect(retDetail720).toMatch(/flex:\s*0\s+0\s+91px/);
    expect(retDetail720).toMatch(/line-height:\s*1\.17/);
    expect(retDetail720).toMatch(/overflow-y:\s*auto/);

    const preDetail720 =
      extractExactRuleBlocks(
        mq700to780,
        '.nc-basecamp-shell > .nc-basecamp-harvest[hidden] ~ .nc-basecamp-body > .nc-basecamp-squad-col > .nc-basecamp-loadout-section > .nc-basecamp-loadout-detail.nc-basecamp-loadout-detail--structured',
      ).at(-1) ?? '';
    expect(preDetail720).toMatch(/height:\s*92px/);
    expect(preDetail720).toMatch(/overflow-y:\s*auto/);
    // [R161-R2-1]: Never use unsafe justify-content: center on overflow-y: auto (clips top lines into unreachable y<0 scroll space)
    expect(preDetail720).toMatch(/justify-content:\s*flex-start/);
    expect(preDetail720).not.toMatch(/justify-content:\s*center\b/);

    const dualDetail720 =
      extractExactRuleBlocks(
        mq700to780,
        '.nc-basecamp-shell > .nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-first-guide:not([hidden]) ~ .nc-basecamp-body > .nc-basecamp-squad-col > .nc-basecamp-loadout-section > .nc-basecamp-loadout-detail.nc-basecamp-loadout-detail--structured',
      ).at(-1) ?? '';
    expect(dualDetail720).toMatch(/height:\s*70px/);
    expect(dualDetail720).toMatch(/overflow-y:\s*auto/);
  });
});

// =============================================================================
// 7. [R161-5][P1]: statusAura.ts true 13-model WCAG 2.1 SC 1.4.11 >= 3.0:1
// =============================================================================

describe('Push #53 [R161-5][P1]: statusAura.ts clears true 13-model WCAG 1.4.11 >= 3.0:1 over #222E4A across all 5 reported elements', () => {
  it('reinforces non-calm shield inner dashed hex (preserving stroke #2 alpha & >=1.25px back-row width), corrode calm glint, weakness dash[0], and calm flame/cinder outlines', () => {
    const surfaces = ['#192238', '#1C2438', '#1F2B44', '#222E4A'].map(hexToRgb);

    // Capture strokes & fills via lightweight recorder
    type Op = {
      kind: 'fill' | 'stroke';
      style: string;
      globalAlpha: number;
      lineWidth: number;
      lineDash: readonly number[];
    };
    const recordOps = (input: UnitStatusAuraInput): Op[] => {
      const ops: Op[] = [];
      let dash: number[] = [];
      const ctx = {
        ...createStubCanvasCtx(),
        setLineDash(d: number[]) {
          dash = [...d];
        },
        getLineDash() {
          return [...dash];
        },
        fill() {
          ops.push({
            kind: 'fill',
            style: String(this.fillStyle),
            globalAlpha: this.globalAlpha,
            lineWidth: this.lineWidth,
            lineDash: [...dash],
          });
        },
        stroke() {
          ops.push({
            kind: 'stroke',
            style: String(this.strokeStyle),
            globalAlpha: this.globalAlpha,
            lineWidth: this.lineWidth,
            lineDash: [...dash],
          });
        },
      };
      drawUnitStatusAuras(ctx as unknown as CanvasRenderingContext2D, input);
      return ops;
    };

    // A. Non-calm low-shield back-row inner dashed hex (strength=0.2, shimmer=0 -> animTimeSec = -Math.PI/5.2)
    const shieldOps = recordOps({
      x: 200,
      y: 200,
      plinthX: 200,
      plinthY: 236,
      size: 98, // sizeFactor = 98/100 = 0.98 >= 0.75, back-row
      isFront: false,
      shield: 5,
      maxHp: 100,
      weakness: 0,
      animTimeSec: -Math.PI / (2 * 2.6), // sin = -1 -> shimmer = 0
      reducedMotion: false,
      reducedStimulus: false,
      layer: 'underlay',
    });
    const innerHexStrokes = shieldOps.filter(
      (op) =>
        op.kind === 'stroke' &&
        op.lineDash.length > 0 &&
        op.style.toLowerCase() === PALETTE.jadeBright.toLowerCase(),
    );
    expect(innerHexStrokes.length).toBeGreaterThanOrEqual(2);
    expect(innerHexStrokes[0]!.lineWidth).toBeGreaterThanOrEqual(1.25);
    // Exact stroke #1 alpha preserves art-r10 / r69-b7t lock (0.34 + 0.2*0.22 + 0 = 0.384)
    expect(innerHexStrokes[0]!.globalAlpha).toBeCloseTo(0.384, 4);
    // Combined effective alpha across both passes clears >= 3.0:1 across all 13 models over #222E4A!
    const combinedAlpha = innerHexStrokes.reduce(
      (acc, op) => 1 - (1 - acc) * (1 - op.globalAlpha),
      0,
    );
    expect(combinedAlpha).toBeGreaterThanOrEqual(0.53);
    for (const bg of surfaces) {
      const comp = overRgb(hexToRgb(PALETTE.jadeBright), combinedAlpha, bg);
      expect(minContrast13Models(comp, bg)).toBeGreaterThanOrEqual(3.0);
    }

    // B. Weakness inner dashed arc (WEAKNESS_INNER_DASH_STYLES[0..4], rendered at stacks >= 3)
    const weakOps = recordOps({
      x: 200,
      y: 200,
      plinthX: 200,
      plinthY: 236,
      size: 120,
      isFront: false,
      shield: 0,
      maxHp: 100,
      weakness: 3,
      animTimeSec: 0,
      reducedMotion: false,
      reducedStimulus: false,
      layer: 'overlay',
    });
    const weakInner = weakOps.find(
      (op) =>
        op.kind === 'stroke' &&
        op.lineDash.length > 0 &&
        parseRgbaString(op.style)?.rgb.join(',') === hexToRgb(PALETTE.weaknessViolet).join(','),
    );
    expect(weakInner).toBeDefined();
    expect(weakInner!.lineWidth).toBeGreaterThanOrEqual(1.25);
    const weakParsed = parseRgbaString(weakInner!.style)!;
    for (const bg of surfaces) {
      const comp = overRgb(weakParsed.rgb, weakParsed.alpha * weakInner!.globalAlpha, bg);
      expect(minContrast13Models(comp, bg)).toBeGreaterThanOrEqual(3.0);
      // Also verify floor table entry [0] (0.62 + 0.2*0.22 = 0.664) clears >= 3.0:1 across all 13 models
      expect(minContrast13Models(overRgb(hexToRgb(PALETTE.weaknessViolet), 0.664, bg), bg)).toBeGreaterThanOrEqual(3.0);
    }

    // C. Corrode calm glint (CORRODE_BUBBLE_CALM_GLINT_STYLE)
    const corrOps = recordOps({
      x: 200,
      y: 200,
      plinthX: 200,
      plinthY: 236,
      size: 120,
      isFront: true,
      shield: 0,
      maxHp: 100,
      weakness: 0,
      clanTelemetry: {
        corrodeStacks: 2,
        corrodeDefShred: 0,
        corrodeEotDamage: 0,
        sealStacks: 0,
        sealSlow: 0,
        echoStacks: 0,
        pendingEcho: 0,
        emberStacks: 0,
        emberBonusPct: 0,
      },
      animTimeSec: 0,
      reducedMotion: true,
      reducedStimulus: false,
      layer: 'overlay',
    });
    const calmJadeFills = corrOps.filter(
      (op) =>
        op.kind === 'fill' &&
        parseRgbaString(op.style)?.rgb.join(',') === hexToRgb(PALETTE.jadeBright).join(','),
    );
    expect(calmJadeFills.length).toBeGreaterThanOrEqual(2);
    for (const op of calmJadeFills) {
      const parsed = parseRgbaString(op.style)!;
      expect(parsed.alpha).toBeLessThanOrEqual(0.58);
      for (const bg of surfaces) {
        const comp = overRgb(parsed.rgb, parsed.alpha * op.globalAlpha, bg);
        expect(minContrast13Models(comp, bg)).toBeGreaterThanOrEqual(3.0);
      }
    }

    // D. Calm flame & cinder fills vs their adjacent inkDeep@0.95 outlines
    const src = readRepoFile('src/render/statusAura.ts');
    expect(src).toMatch(/FLAME_OUTER_STROKE_CALM_STYLE\s*=\s*withAlpha\(PALETTE\.inkDeep,\s*0\.95\)/);
    expect(src).toMatch(/EMBER_CINDER_CALM_STROKE_STYLE\s*=\s*withAlpha\(PALETTE\.inkDeep,\s*0\.95\)/);
    for (const bg of surfaces) {
      const inkComp = overRgb(hexToRgb(PALETTE.inkDeep), 0.95, bg);
      expect(minContrast13Models(overRgb(hexToRgb(PALETTE.elFire), 0.58, bg), inkComp)).toBeGreaterThanOrEqual(3.0);
      expect(minContrast13Models(overRgb(hexToRgb(PALETTE.amberPrimary), 0.55, bg), inkComp)).toBeGreaterThanOrEqual(3.0);
    }
  });
});

// =============================================================================
// 8. [R161-6][P1]: pactReplaceModal.ts single-read open, frozen confirm & slotsGrid rollback
// =============================================================================

describe('Push #53 [R161-6][P1]: pactReplaceModal.ts normalizes once per open, reads frozen slots on confirm, and scrubs slotsGrid on render throw', () => {
  function makePactReq(): PactReplaceRequest {
    const baseBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;
    return {
      targetIndex: 0,
      targetName: '寒鸦',
      targetSpeciesId: 'echo_eave',
      targetClan: 'echo',
      targetElement: 'wood',
      chancePct: 68,
      recommendedSlotIndex: 1,
      slots: [
        { slotIndex: 0, unit: baseBattle.allies[0]!, isLivingActive: true, isRecommended: false },
        { slotIndex: 1, unit: baseBattle.allies[1] ?? baseBattle.allies[0]!, isLivingActive: false, isRecommended: true },
      ],
    };
  }

  it('invokes targetName and slots getters exactly ONCE during open() and 0 extra times on [2] confirm', () => {
    const env = installFakeDom();
    const chosen: Array<[number, number]> = [];
    const modal = mountPactReplaceModal(env.host as unknown as HTMLElement, {
      onSelectSlot: (t, s) => chosen.push([t, s]),
      onCancel: () => {},
    });
    try {
      const base = makePactReq();
      let nameReads = 0;
      let slotsReads = 0;
      const singleReadReq = { ...base };
      Object.defineProperty(singleReadReq, 'targetName', {
        enumerable: true,
        get() {
          nameReads += 1;
          return '寒鸦';
        },
      });
      Object.defineProperty(singleReadReq, 'slots', {
        enumerable: true,
        get() {
          slotsReads += 1;
          return base.slots;
        },
      });

      modal.open(singleReadReq);
      expect(nameReads).toBe(1);
      expect(slotsReads).toBe(1);

      env.dispatchKeyDown('2', 'Digit2');
      expect(chosen).toEqual([[0, 1]]);
      expect(slotsReads).toBe(1);
    } finally {
      modal.destroy();
    }
  });

  it('scrubs slotsGrid children completely when renderSlots throws mid-render', () => {
    const env = installFakeDom();
    const modal = mountPactReplaceModal(env.host as unknown as HTMLElement, {
      onSelectSlot: () => {},
      onCancel: () => {},
    });
    try {
      modal.open(makePactReq());
      const slotsGrid = env.host.findByClass('nc-pact-replace-slots')!;
      expect(slotsGrid.children.length).toBe(2);

      // Force a throw on backdrop.hidden assignment after renderSlots completes
      const backdrop = env.host.findByClass('nc-pact-replace-backdrop')!;
      backdrop.hidden = true;
      let armed = true;
      Object.defineProperty(backdrop, 'hidden', {
        configurable: true,
        get() {
          return true;
        },
        set() {
          if (armed) {
            armed = false;
            throw new Error('backdrop hidden boom');
          }
        },
      });

      expect(() =>
        modal.open({ ...makePactReq(), chancePct: 77 }),
      ).toThrow('backdrop hidden boom');
      expect(slotsGrid.children.length).toBe(0);
      expect(modal.isOpen()).toBe(false);
    } finally {
      modal.destroy();
    }
  });

  it('[R161-R2-2][P1] routes [1]/[2]/[3] hotkeys by rendered displayIdx rather than compacted slots array position on leading sparse holes', () => {
    const env = installFakeDom();
    const chosen: Array<[number, number]> = [];
    const modal = mountPactReplaceModal(env.host as unknown as HTMLElement, {
      onSelectSlot: (t, s) => chosen.push([t, s]),
      onCancel: () => {},
    });
    try {
      const base = makePactReq();
      // Leading sparse hole at index 0 -> slotA is rendered with badge [2] (displayIdx=1, slotIndex=1)
      const sparseSlots: PactReplaceRequest['slots'] = [];
      (sparseSlots as Array<PactReplaceRequest['slots'][number] | undefined>)[1] = {
        ...base.slots[1]!,
        slotIndex: 1,
        isLivingActive: false,
      };
      (sparseSlots as Array<PactReplaceRequest['slots'][number] | undefined>)[2] = {
        ...base.slots[1]!,
        slotIndex: 2,
        isLivingActive: false,
      };
      modal.open({
        ...base,
        slots: sparseSlots,
      });
      expect(modal.isOpen()).toBe(true);

      // Pressing [1] must NOT misroute to Card [2] (slotIndex=1)
      env.dispatchKeyDown('1', 'Digit1');
      expect(chosen).toEqual([]);
      expect(modal.isOpen()).toBe(true);

      // Pressing [2] cleanly selects Card [2] (displayIdx=1 -> slotIndex=1)
      env.dispatchKeyDown('2', 'Digit2');
      expect(chosen).toEqual([[0, 1]]);
      expect(modal.isOpen()).toBe(false);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 9. [R161-7][P2] + Core [R156-Play-1]: .nc-codex-sections 0px horizontal overflow
// =============================================================================

describe('Push #53 [R161-7 & Core R156-Play-1]: .nc-codex-sections absorbs child -4px margin with 0px horizontal overflow', () => {
  it('adds padding: 4px on .nc-codex-sections and compensates .nc-codex-grid-pane:has(> .nc-codex-sections) while keeping r69-b9c undiscovered rule intact', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const sectionsRule = extractExactRuleBlocks(css, '.nc-codex-sections').at(-1) ?? '';
    expect(sectionsRule).toMatch(/padding:\s*4px\b/);

    const paneComp =
      extractExactRuleBlocks(
        css,
        '.nc-codex-modal .nc-codex-grid-wrap > .nc-codex-grid-pane:has(> .nc-codex-sections)',
      ).at(-1) ?? '';
    expect(paneComp).toMatch(/padding:\s*8px\s+10px\s+42px/);

    const undisc =
      extractExactRuleBlocks(
        css,
        '.nc-codex-section--undiscovered:not(.nc-codex-section--collapsed)',
      ).at(-1) ?? '';
    expect(undisc).toMatch(/padding:\s*4px\b/);
    expect(undisc).toMatch(/margin:\s*-4px\b/);
  });
});

// =============================================================================
// 10. [R161-8][P2]: bossStage.ts bounded WIDTH_CACHE / TRUNC_CACHE key lengths
// =============================================================================

describe('Push #53 [R161-8][P2]: bossStage.ts skips caching >128-char strings in WIDTH_CACHE & TRUNC_CACHE', () => {
  it('defines MAX_BOSS_TEXT_CACHE_LEN = 128 and guards WIDTH_CACHE/TRUNC_CACHE writes while rendering oversized titles safely', () => {
    const src = readRepoFile('src/render/bossStage.ts');
    expect(src).toMatch(/MAX_BOSS_TEXT_CACHE_LEN\s*=\s*128/);

    const ctx = createStubCanvasCtx();
    const hugeTitle = '镇渊古炉' + '铭'.repeat(4000);
    const view: BossStageHudView = {
      archetypeId: 'f5_warden_brazier',
      bossName: hugeTitle,
      bossTitle: hugeTitle,
      clan: 'ember',
      element: 'fire',
      hp: 200,
      maxHp: 300,
      shield: 40,
      weakness: 1,
      enrageStacks: 1,
      effectiveHostility: 20,
      phase: 2,
      maxPhases: 3,
      phaseTitle: hugeTitle,
      phaseThresholdsBp: [6500, 3500],
      statuses: [],
      charge: null,
      intentSummary: hugeTitle,
      isSelectedTarget: true,
    };
    const t0 = performance.now();
    expect(() => drawBossHudBar(ctx, view, 1.2, false, 1280)).not.toThrow();
    expect(performance.now() - t0).toBeLessThan(50);
  });
});

// =============================================================================
// 11. [R161-10][P2]: codexModal & chronicleModal closed-state zero-alloc fast paths
// =============================================================================

describe('Push #53 [R161-10][P2]: codexModal prewarm & chronicleModal closed update skip redundant snapshot allocations', () => {
  it('codexModal.update(sameCodex) during closed prewarm skips re-normalizing entries', () => {
    const env = installFakeDom();
    const modal = mountCodexModal(env.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const baseCodex = createPreviewViewModelSource('battle').getSnapshot().codex;
      let skillReads = 0;
      const watchedEntries = baseCodex.entries.map((entry, idx) => {
        if (idx !== 0) return entry;
        const clone = { ...entry };
        Object.defineProperty(clone, 'skills', {
          enumerable: true,
          get() {
            skillReads += 1;
            return entry.skills;
          },
        });
        return clone;
      });
      const codex: CodexView = { ...baseCodex, entries: watchedEntries };

      modal.prewarm(codex);
      const readsAfterPrewarm = skillReads;
      expect(readsAfterPrewarm).toBeGreaterThan(0);

      // Calling update(sameCodex) while closed & prewarmJob active must short-circuit with 0 extra reads
      modal.update(codex);
      modal.update(codex);
      expect(skillReads).toBe(readsAfterPrewarm);
    } finally {
      modal.destroy();
    }
  });

  it('chronicleModal.update(summary) while closed skips normalizeChronicleSummary (0 getter reads)', () => {
    const env = installFakeDom();
    const modal = mountChronicleModal(env.host as unknown as HTMLElement, {});
    try {
      let totalRunsReads = 0;
      let recentRunsReads = 0;
      const watchedSummary: Record<string, unknown> = {
        totalVictories: 1,
        bestFloor: 5,
        currentStreak: 1,
        bestStreak: 1,
        difficulties: [],
      };
      Object.defineProperty(watchedSummary, 'totalRuns', {
        enumerable: true,
        get() {
          totalRunsReads += 1;
          return 4;
        },
      });
      Object.defineProperty(watchedSummary, 'recentRuns', {
        enumerable: true,
        get() {
          recentRunsReads += 1;
          return [];
        },
      });

      modal.update(watchedSummary as unknown as MetaChronicleSummary);
      expect(totalRunsReads).toBe(0);
      expect(recentRunsReads).toBe(0);
      expect(modal.isOpen()).toBe(false);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 12. @mon-content 96-species UI Codex unlock + Originality self-check
// =============================================================================

describe('Push #53 [@mon-content 96-species unlock & Originality]: r69-b7r uses CONTENT_PACK.species.length and zero forbidden terms exist', () => {
  it('tests/r69-b7r-basecamp-and-codex-hardening.test.ts removes hardcoded 84 / 255 species/canvas counts', () => {
    const src = readRepoFile('tests/r69-b7r-basecamp-and-codex-hardening.test.ts');
    const sliceStart = src.indexOf('R69-B7R Fix 2 [R102 P1-3]');
    const sliceEnd = src.indexOf('R69-B7R Fix 3', sliceStart);
    const block = src.slice(sliceStart, sliceEnd);
    expect(block).not.toContain('toHaveLength(84)');
    expect(block).not.toContain('toHaveLength(255)');
    expect(block).toContain('CONTENT_PACK.species.length');
    expect(CONTENT_PACK.species.length).toBeGreaterThanOrEqual(84);
  });

  it('zero findForbiddenTerm hits across all Push #53 touched files', () => {
    const files = [
      'src/render/creatures.ts',
      'src/render/statusAura.ts',
      'src/render/bossStage.ts',
      'src/ui/hud.ts',
      'src/ui/baseCampOverlay.ts',
      'src/ui/settlementOverlay.ts',
      'src/ui/shrineOfferModal.ts',
      'src/ui/altarOfferModal.ts',
      'src/ui/vaultOfferModal.ts',
      'src/ui/sanctuaryModal.ts',
      'src/ui/pactReplaceModal.ts',
      'src/ui/codexModal.ts',
      'src/ui/chronicleModal.ts',
      'src/ui/eliteTrialModal.ts',
      'src/ui/styles.css',
      'tests/r69-b9g-r144-r156-and-r161-closure.test.ts',
    ];
    for (const rel of files) {
      expect(findForbiddenTerm(readRepoFile(rel)), `Forbidden term in ${rel}`).toBeNull();
    }
  });
});
