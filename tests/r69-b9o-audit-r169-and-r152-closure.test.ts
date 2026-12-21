/**
 * Push #61 (R69-B9O) RED-FIRST Closure Suite:
 * - Strict 5-Class Audit R169 (`[R169-1..6]`):
 *   1. [R169-1][P1]: `baseCampOverlay.ts` `safeStarters()` preserves actual `Rarity` union
 *      (`'common' | 'uncommon' | 'rare' | 'boss'`) instead of coercing `'boss'` / `'uncommon'`
 *      to `'common'` (so Boss starters render `isBoss: true` portrait geometry & Boss cache keys).
 *   2. [R169-2][P1]: `creatures.ts` undiscovered structural silhouettes & inner contours clear
 *      true 13-model WCAG 2.1 AA (`>= 3.0:1`): primary Boss outer arch/finials/Echo pearls,
 *      floating runes, sound wave arcs, and tiny Echo lunar ring use opaque `PALETTE.borderStrong`
 *      (`>= 3.13:1` worst 13-model even on `bgElevated`); interior hull contours (`strokeUndiscoveredInnerContour`
 *      and Seal monolith inner apertures over `inkDeep`) use `RGBA_BORDER_STRONG_85` (`>= 3.39:1` on `inkDeep`),
 *      while keeping decorative subordinate inner resonance arches (`art-r16:1469`) intact.
 *   3. [R169-3][P2]: Pre-cap `.trim()` O(N) DoS hardening in `intentPlate.ts`, `emblems.ts`,
 *      and `palette.ts` — 1 MB whitespace-padded inputs reject/bound in O(1) without scanning the
 *      full string, while short padded values (e.g. `'  #7AD4C8  '`, `'  攻8  '`) still work.
 *   4. [R169-4][P2]: `palette.ts` JSDoc explicitly documents `amberMuted` (`#A97434`) as decorative /
 *      non-text and specifies `amberBright`/`textPrimary` for 13-model `>= 4.5:1` text on `bgElevated`.
 *   5. [R169-5][P2]: `styles.css` 1920x1080 multi-foe Boss `.nc-target-popover` rules include
 *      `scroll-padding-top: 4px;` matching their `padding: 4px 10px`.
 *   6. [R169-6][P2]: `renderCreatureToCanvas` survives throwing `canvas.getContext` getters
 *      (zeroing `canvas.width`/`height` before throwing explicit `Error`), and `prewarmCreatureRenderer`
 *      clamps huge finite sizes (e.g. `1e307`, `4096`) to `<= MAX_RENDER_CANVAS_SIZE` (`1024`) with
 *      zero `Infinity` gradient coordinates.
 * - Cross-Team `SYNC.md` Dispatches:
 *   7. [Core-R168-1][P1]: All 11 UI overlay/modal/HUD modules preserve receiver `this` via
 *      `Reflect.apply` when invoking `handlers`/`callbacks`/`options` methods on stateful class
 *      instances (never stripping `this` to `undefined`).
 *   8. @mon-world [06:51]: `ExploreScene.ts` appends a 0-alloc `.nc-relic-toast` guard rect
 *      (`bottom >= 228px`) into `encounterStatusBadgeScratch` (`avoidRects`) when `vm.relicToast != null`
 *      so Canvas `roamerScoutPill` clears tall 3-line relic toasts with 0px overlap.
 *   9. Core [R168-Play-2]: `hud.ts` hostility tooltip & `[P]` pact popover clarify relic
 *      in-battle hostility (`遗物`) when `targetHostility > 0`, while preserving exact `r51`/`r64`/`r69-b8s`
 *      substrings and zero forbidden terms.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import {
  drawCreature,
  prewarmCreatureRenderer,
  renderCreatureToCanvas,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import { drawClanEmblem } from '../src/render/emblems';
import { buildCompactIntentPlateTiers } from '../src/render/intentPlate';
import { PALETTE, hexToNumber, hexToRgb, withAlpha } from '../src/render/palette';
import { mountAltarOfferModal } from '../src/ui/altarOfferModal';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountEliteTrialModal } from '../src/ui/eliteTrialModal';
import { mountHud } from '../src/ui/hud';
import { mountPactReplaceModal } from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type {
  AltarOfferView,
  CodexView,
  EliteTrialOfferView,
  SanctuaryPromptView,
  SettlementView,
  ShrineOfferView,
  UiViewModel,
  VaultPromptView,
} from '../src/ui/viewModel';
import type { BaseCampView } from '../src/ui/baseCampView';
import type { PactReplaceRequest } from '../src/ui/pactReplaceModal';

type MetaChronicleSummaryArg = Parameters<ReturnType<typeof mountChronicleModal>['open']>[0];

const REPO_ROOT = resolve(import.meta.dirname, '..');
const readRepoFile = (rel: string): string => readFileSync(resolve(REPO_ROOT, rel), 'utf8');

// Exact 13-model WCAG 2.1 AA evaluator
type Rgb = readonly [number, number, number];
const clamp255 = (v: number): number => Math.max(0, Math.min(255, v));
const toRgb = (hex: string): Rgb => {
  const c = hexToRgb(hex);
  return [c.r, c.g, c.b];
};
const overRgb = (fg: Rgb, a: number, bg: Rgb): Rgb => [
  fg[0] * a + bg[0] * (1 - a),
  fg[1] * a + bg[1] * (1 - a),
  fg[2] * a + bg[2] * (1 - a),
];
const srgbToLin = (c: number): number => {
  const s = clamp255(c) / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
};
const linToSrgb = (l: number): number => {
  const c = Math.max(0, Math.min(1, l));
  return (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255;
};
const relLum = (rgb: Rgb): number =>
  0.2126 * srgbToLin(rgb[0]) + 0.7152 * srgbToLin(rgb[1]) + 0.0722 * srgbToLin(rgb[2]);
const crRgb = (a: Rgb, b: Rgb): number => {
  const la = relLum(a);
  const lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};
type Mat3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];
const CVD_MATS: readonly Mat3[] = [
  [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
  [[0.11238, 0.88762, 0], [0.11238, 0.88762, 0], [0.00401, -0.00401, 1]],
  [[0.29275, 0.70725, 0], [0.29275, 0.70725, 0], [-0.02234, 0.02234, 1]],
  [[0.95, 0.05, 0], [0, 0.43333, 0.56667], [0, 0.475, 0.525]],
];
const applyMatSrgb = (rgb: Rgb, m: Mat3): Rgb => [
  clamp255(m[0][0] * rgb[0] + m[0][1] * rgb[1] + m[0][2] * rgb[2]),
  clamp255(m[1][0] * rgb[0] + m[1][1] * rgb[1] + m[1][2] * rgb[2]),
  clamp255(m[2][0] * rgb[0] + m[2][1] * rgb[1] + m[2][2] * rgb[2]),
];
const applyMatLin = (rgb: Rgb, m: Mat3): Rgb => {
  const lr = srgbToLin(rgb[0]);
  const lg = srgbToLin(rgb[1]);
  const lb = srgbToLin(rgb[2]);
  return [
    linToSrgb(m[0][0] * lr + m[0][1] * lg + m[0][2] * lb),
    linToSrgb(m[1][0] * lr + m[1][1] * lg + m[1][2] * lb),
    linToSrgb(m[2][0] * lr + m[2][1] * lg + m[2][2] * lb),
  ];
};
const min13Contrast = (a: Rgb, b: Rgb): number => {
  let worst = crRgb(a, b);
  for (const m of CVD_MATS) {
    worst = Math.min(worst, crRgb(applyMatSrgb(a, m), applyMatSrgb(b, m)));
    worst = Math.min(worst, crRgb(applyMatLin(a, m), applyMatLin(b, m)));
  }
  return worst;
};
const parseRgba = (style: string): { rgb: Rgb; alpha: number } | null => {
  const m = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)$/.exec(style.trim());
  if (m) return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: Number(m[4]) };
  if (/^#[0-9a-fA-F]{6}$/.test(style.trim())) return { rgb: toRgb(style.trim()), alpha: 1 };
  return null;
};

// Minimal Fake DOM
type Listener = (ev: unknown) => void;
interface CanvasStrokeOp {
  readonly kind: 'stroke' | 'fill';
  readonly style: string;
  readonly lineWidth: number;
  readonly dashLen: number;
}

class FakeElement {
  readonly tagName: string;
  className = '';
  private _text = '';
  title = '';
  value = '';
  placeholder = '';
  hidden = false;
  disabled = false;
  readOnly = false;
  tabIndex = 0;
  type = '';
  width = 0;
  height = 0;
  scrollTop = 0;
  scrollLeft = 0;
  scrollWidth = 200;
  clientWidth = 200;
  scrollHeight = 100;
  clientHeight = 100;
  get textContent(): string {
    if (this.children.length === 0) return this._text;
    let acc = this._text;
    for (const c of this.children) acc += c.textContent;
    return acc;
  }
  set textContent(v: string) {
    this._text = String(v ?? '');
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
  }
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  readonly listeners = new Map<string, Set<Listener>>();
  readonly canvasOps: CanvasStrokeOp[] = [];
  private _ctx: CanvasRenderingContext2D | null = null;
  readonly classList = {
    add: (...tokens: string[]) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const t of tokens) if (t) s.add(t);
      this.className = [...s].join(' ');
    },
    remove: (...tokens: string[]) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const t of tokens) s.delete(t);
      this.className = [...s].join(' ');
    },
    toggle: (token: string, force?: boolean) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      const next = force !== undefined ? force : !s.has(token);
      if (next) s.add(token);
      else s.delete(token);
      this.className = [...s].join(' ');
      return next;
    },
    contains: (token: string) => this.className.split(/\s+/).includes(token),
  };
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get parentNode(): FakeElement | null {
    return this.parentElement;
  }
  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  get childNodes(): FakeElement[] {
    return this.children;
  }
  get isConnected(): boolean {
    return this.parentElement !== null;
  }
  appendChild(child: FakeElement): FakeElement {
    if (child.tagName === '#DOCUMENT-FRAGMENT') {
      for (const c of [...child.children]) this.appendChild(c);
      child.children.length = 0;
      return child;
    }
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentElement = null;
    return child;
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    if (this.parentElement) this.parentElement.removeChild(this);
  }
  setAttribute(k: string, v: string): void {
    const s = String(v);
    this.attrs.set(k, s);
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = s;
    }
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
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
  dispatchClick(): void {
    const ev = {
      type: 'click',
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
    };
    let cur: FakeElement | null = this;
    while (cur) {
      for (const fn of [...(cur.listeners.get('click') ?? [])]) fn(ev);
      cur = cur.parentElement;
    }
  }
  focus(): void {
    (globalThis.document as unknown as { activeElement: unknown }).activeElement = this;
  }
  blur(): void {}
  select(): void {}
  scrollTo(): void {}
  contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  closest(sel: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (matchesSimple(cur, sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(sel: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (n: FakeElement): void => {
      for (const c of n.children) {
        if (matchesSimple(c, sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): FakeElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const f = c.findByClass(cls);
      if (f) return f;
    }
    return null;
  }
  findAllByClass(cls: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (n: FakeElement): void => {
      if (n.classList.contains(cls)) out.push(n);
      for (const c of n.children) walk(c);
    };
    walk(this);
    return out;
  }
  getBoundingClientRect(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return { left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100 };
  }
  getContext(_id: string): CanvasRenderingContext2D {
    if (this._ctx) return this._ctx;
    const ops = this.canvasOps;
    let fillStyle: string | CanvasGradient = '#000000';
    let strokeStyle: string | CanvasGradient = '#000000';
    let lineWidth = 1;
    let dashLen = 0;
    const makeGrad = (): CanvasGradient =>
      ({
        addColorStop() {},
      }) as unknown as CanvasGradient;
    const ctx = {
      get fillStyle() {
        return fillStyle;
      },
      set fillStyle(v: string | CanvasGradient) {
        fillStyle = v;
      },
      get strokeStyle() {
        return strokeStyle;
      },
      set strokeStyle(v: string | CanvasGradient) {
        strokeStyle = v;
      },
      get lineWidth() {
        return lineWidth;
      },
      set lineWidth(v: number) {
        lineWidth = v;
      },
      globalAlpha: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      save() {},
      restore() {},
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
      clip() {},
      translate() {},
      rotate() {},
      scale() {},
      setTransform() {},
      clearRect() {},
      fillRect() {
        if (typeof fillStyle === 'string') ops.push({ kind: 'fill', style: fillStyle, lineWidth, dashLen });
      },
      strokeRect() {
        if (typeof strokeStyle === 'string') ops.push({ kind: 'stroke', style: strokeStyle, lineWidth, dashLen });
      },
      fill() {
        if (typeof fillStyle === 'string') ops.push({ kind: 'fill', style: fillStyle, lineWidth, dashLen });
      },
      stroke() {
        if (typeof strokeStyle === 'string') ops.push({ kind: 'stroke', style: strokeStyle, lineWidth, dashLen });
      },
      fillText() {},
      strokeText() {},
      measureText(t: string) {
        return { width: t.length * 7 };
      },
      setLineDash(arr: number[]) {
        dashLen = arr.length;
      },
      getLineDash() {
        return dashLen > 0 ? [2, 2] : [];
      },
      createLinearGradient: makeGrad,
      createRadialGradient: makeGrad,
      drawImage() {},
    } as unknown as CanvasRenderingContext2D;
    this._ctx = ctx;
    return ctx;
  }
}

function matchesSimple(el: FakeElement, sel: string): boolean {
  for (const part of sel.split(',').map((s) => s.trim())) {
    if (part === '[hidden]' && el.hidden) return true;
    if (part === '[role="dialog"]' && el.getAttribute('role') === 'dialog') return true;
    if (part.startsWith('.') && el.classList.contains(part.slice(1))) return true;
    if (part.toUpperCase() === el.tagName) return true;
  }
  return false;
}

interface FakeEnv {
  readonly host: FakeElement;
  readonly windowListeners: Map<string, Set<Listener>>;
  readonly dispatchKey: (key: string, extra?: Record<string, unknown>) => void;
  readonly restore: () => void;
}

function installFakeDom(): FakeEnv {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const host = new FakeElement('div');
  const body = new FakeElement('body');
  body.appendChild(host);
  const windowListeners = new Map<string, Set<Listener>>();
  const docListeners = new Map<string, Set<Listener>>();

  const fakeDoc = {
    body,
    activeElement: null as unknown,
    createElement: (tag: string) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement('#document-fragment'),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    querySelector: (sel: string) => body.querySelector(sel),
    addEventListener: (t: string, fn: Listener) => {
      let s = docListeners.get(t);
      if (!s) {
        s = new Set();
        docListeners.set(t, s);
      }
      s.add(fn);
    },
    removeEventListener: (t: string, fn: Listener) => {
      docListeners.get(t)?.delete(fn);
    },
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: (t: string, fn: Listener) => {
      let s = windowListeners.get(t);
      if (!s) {
        s = new Set();
        windowListeners.set(t, s);
      }
      s.add(fn);
    },
    removeEventListener: (t: string, fn: Listener) => {
      windowListeners.get(t)?.delete(fn);
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  (globalThis as unknown as { document: unknown }).document = fakeDoc;
  (globalThis as unknown as { window: unknown }).window = fakeWin;

  const dispatchKey = (key: string, extra: Record<string, unknown> = {}): void => {
    const ev = {
      type: 'keydown',
      key,
      code: key,
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      target: body,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {},
      ...extra,
    };
    for (const fn of [...(windowListeners.get('keydown') ?? [])]) fn(ev);
    for (const fn of [...(docListeners.get('keydown') ?? [])]) fn(ev);
  };

  return {
    host,
    windowListeners,
    dispatchKey,
    restore: () => {
      (globalThis as unknown as { document: unknown }).document = prevDoc;
      (globalThis as unknown as { window: unknown }).window = prevWin;
    },
  };
}

let activeEnv: FakeEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

function createRecordingCanvasCtx(ops: CanvasStrokeOp[], gradCalls?: Array<readonly number[]>): CanvasRenderingContext2D {
  let fillStyle: string | CanvasGradient = '#000000';
  let strokeStyle: string | CanvasGradient = '#000000';
  let lineWidth = 1;
  let dashLen = 0;
  const makeGrad = (...nums: number[]): CanvasGradient => {
    gradCalls?.push(nums);
    return { addColorStop() {} } as unknown as CanvasGradient;
  };
  return {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string | CanvasGradient) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string | CanvasGradient) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    globalAlpha: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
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
    clip() {},
    translate() {},
    rotate() {},
    scale() {},
    setTransform() {},
    clearRect() {},
    fillRect() {
      if (typeof fillStyle === 'string') ops.push({ kind: 'fill', style: fillStyle, lineWidth, dashLen });
    },
    strokeRect() {
      if (typeof strokeStyle === 'string') ops.push({ kind: 'stroke', style: strokeStyle, lineWidth, dashLen });
    },
    fill() {
      if (typeof fillStyle === 'string') ops.push({ kind: 'fill', style: fillStyle, lineWidth, dashLen });
    },
    stroke() {
      if (typeof strokeStyle === 'string') ops.push({ kind: 'stroke', style: strokeStyle, lineWidth, dashLen });
    },
    fillText() {},
    strokeText() {},
    measureText(t: string) {
      return { width: t.length * 7 };
    },
    setLineDash(arr: number[]) {
      dashLen = arr.length;
    },
    getLineDash() {
      return dashLen > 0 ? [2, 2] : [];
    },
    createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => makeGrad(x0, y0, x1, y1),
    createRadialGradient: (x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) =>
      makeGrad(x0, y0, r0, x1, y1, r1),
    drawImage() {},
  } as unknown as CanvasRenderingContext2D;
}

// =============================================================================
// 1. [R169-1][P1]: baseCampOverlay safeStarters() preserves 'boss' & 'uncommon'
// =============================================================================
describe('[R69-B9O / R169-1][P1] baseCampOverlay preserves full Rarity union (common | uncommon | rare | boss)', () => {
  it('renders a Boss starter portrait with Boss halo geometry (isBoss=true) instead of coercing rarity to common', () => {
    activeEnv = installFakeDom();
    const overlay = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement);
    try {
      const makeView = (rarity: 'common' | 'uncommon' | 'boss'): BaseCampView => ({
        codexBoundCount: 1,
        codexTotalSpecies: 12,
        globalBonusPct: 2,
        globalBonusSummary: '全队攻防 +2%',
        runsAttempted: 3,
        runsCompleted: 1,
        bestFloor: 5,
        maxPartySize: 3,
        selectedStarterIds: ['boss_guardian'],
        defaultStarterIds: ['boss_guardian'],
        unlockedCount: 1,
        lockedCount: 0,
        lastRun: null,
        starters: [
          {
            speciesId: 'boss_guardian',
            name: '玄门镇守',
            clan: 'seal',
            element: 'earth',
            rarity,
            roleLabel: '重甲守阵',
            habitatLabel: '三层·主祭坛',
            minFloor: 3,
            maxHp: 120,
            atk: 24,
            def: 18,
            spd: 10,
            state: 'selected',
            selectedSlotNumber: 1,
            unlockConditionLabel: '击败三层镇守',
            unlockProgressLabel: null,
            unlockedJustNow: false,
            discovered: true,
          },
        ],
      });

      // Render as common first and record stroke/fill op count on its portrait canvas
      overlay.update(makeView('common'));
      const cardCommon = activeEnv.host.findByClass('nc-starter-card')!;
      const canvasCommon = cardCommon.querySelector('canvas')!;
      const commonOpsCount = canvasCommon.canvasOps.length;
      expect(commonOpsCount).toBeGreaterThan(0);

      // Now update with rarity='boss': portrait MUST re-render with Boss halo/finials (more ops & distinct boss spec)
      canvasCommon.canvasOps.length = 0;
      overlay.update(makeView('boss'));
      const bossOpsCount = canvasCommon.canvasOps.length;
      expect(
        bossOpsCount,
        'Boss starter must not be coerced to common — portrait cache key & drawCreature must reflect isBoss=true',
      ).toBeGreaterThan(commonOpsCount);
    } finally {
      overlay.destroy();
    }

    // Source verification: safeStarters accepts 'uncommon' and 'boss' (never invalid 'epic')
    const src = readRepoFile('src/ui/baseCampOverlay.ts');
    const safeStartersBlock = src.slice(src.indexOf('function safeStarters'), src.indexOf('function safeSelectedStarterIds'));
    expect(safeStartersBlock).toContain("'uncommon'");
    expect(safeStartersBlock).toContain("'boss'");
    expect(safeStartersBlock).not.toContain("'epic'");
  });
});

// =============================================================================
// 2. [R169-2][P1]: creatures.ts undiscovered structural strokes >= 3.0:1 across 13 models
// =============================================================================
describe('[R69-B9O / R169-2][P1] creatures.ts undiscovered silhouettes & interior contours pass 13-model WCAG 3.0:1', () => {
  it('draws undiscovered Boss outer arch/finials/echo-pearls, tiny Echo ring, and Seal interior apertures >= 3.0:1 across all 13 models', () => {
    const bgElevated = toRgb(PALETTE.bgElevated);
    const inkDeep = toRgb(PALETTE.inkDeep);
    const bgAbyss = toRgb(PALETTE.bgAbyss);

    // 1) Undiscovered Bosses across all 4 clans at 96px: primary structural strokes over bgElevated
    const innerArchLockedStyle = withAlpha(PALETTE.borderStrong, 0.42);
    for (const clan of ['corrode', 'seal', 'echo', 'ember'] as const) {
      const ops: CanvasStrokeOp[] = [];
      const ctx = createRecordingCanvasCtx(ops);
      const spec: CreatureRenderSpec = {
        speciesId: `r169_boss_${clan}`,
        clan,
        element: 'metal',
        isBoss: true,
        undiscovered: true,
      };
      drawCreature(ctx, spec, 64, 64, 96, 0);
      const borderRgb = toRgb(PALETTE.borderStrong);
      const isBorderStrongColor = (style: string): boolean => {
        const p = parseRgba(style);
        return p !== null && p.rgb[0] === borderRgb[0] && p.rgb[1] === borderRgb[1] && p.rgb[2] === borderRgb[2];
      };
      const borderStrokes = ops.filter(
        (op) =>
          op.kind === 'stroke' &&
          isBorderStrongColor(op.style) &&
          op.style !== innerArchLockedStyle,
      );
      expect(borderStrokes.length, `${clan} Boss undiscovered structural strokes`).toBeGreaterThan(0);
      for (const st of borderStrokes) {
        const parsed = parseRgba(st.style);
        expect(parsed, `unparseable stroke ${st.style}`).not.toBeNull();
        // Dashed interior hull contours sit on inkDeep; solid exterior halo/finials sit on arbitrary surface (worst = bgElevated)
        const bg = st.dashLen > 0 || (clan === 'seal' && parsed!.alpha < 1) ? inkDeep : bgElevated;
        const comp = overRgb(parsed!.rgb, parsed!.alpha, bg);
        const worst = min13Contrast(comp, bg);
        expect(
          worst,
          `${clan} Boss undiscovered stroke ${st.style} (dash=${st.dashLen}) worst 13-model CR=${worst.toFixed(3)} < 3.0`,
        ).toBeGreaterThanOrEqual(3.0);
      }
    }

    // 2) Tiny undiscovered Echo creature (28px): inner lunar ring sits over card surface -> >= 3.0:1 even on bgElevated
    const tinyOps: CanvasStrokeOp[] = [];
    drawCreature(
      createRecordingCanvasCtx(tinyOps),
      { speciesId: 'r169_tiny_echo', clan: 'echo', element: 'water', isBoss: false, undiscovered: true },
      20,
      20,
      28,
      0,
    );
    const borderRgbTiny = toRgb(PALETTE.borderStrong);
    const tinyBorderStrokes = tinyOps.filter((op) => {
      if (op.kind !== 'stroke') return false;
      const p = parseRgba(op.style);
      return p !== null && p.rgb[0] === borderRgbTiny[0] && p.rgb[1] === borderRgbTiny[1] && p.rgb[2] === borderRgbTiny[2];
    });
    expect(tinyBorderStrokes.length).toBeGreaterThan(0);
    for (const st of tinyBorderStrokes) {
      const parsed = parseRgba(st.style)!;
      const worstElev = min13Contrast(overRgb(parsed.rgb, parsed.alpha, bgElevated), bgElevated);
      const worstAbyss = min13Contrast(overRgb(parsed.rgb, parsed.alpha, bgAbyss), bgAbyss);
      expect(
        worstElev,
        `tiny Echo undiscovered stroke ${st.style} on bgElevated worst CR=${worstElev.toFixed(3)} < 3.0`,
      ).toBeGreaterThanOrEqual(3.0);
      expect(worstAbyss).toBeGreaterThanOrEqual(3.0);
    }
  });
});

// =============================================================================
// 3. [R169-3][P2]: Pre-cap .trim() O(1) hardening in intentPlate / emblems / palette
// =============================================================================
describe('[R69-B9O / R169-3][P2] intentPlate, emblems, and palette guard oversized strings BEFORE .trim()', () => {
  it('bounds/rejects 1MB whitespace-padded adversarial strings without calling unbounded raw.trim()', () => {
    const millionSpaces = ' '.repeat(1_000_000);
    const bigHex = `${millionSpaces}#7AD4C8${millionSpaces}`;
    const bigIntent = `${millionSpaces}攻8${millionSpaces}`;

    // Verify functional parity on normal short padded strings
    expect(hexToRgb('  #7AD4C8  ')).toEqual(hexToRgb('#7AD4C8'));
    expect(hexToNumber('  #7AD4C8  ')).toBe(0x7ad4c8);
    expect(withAlpha('  #7AD4C8  ', 0.5)).toBe('rgba(122, 212, 200, 0.500)');
    const normalTiers = buildCompactIntentPlateTiers('  攻8  ', 'attack');
    expect(normalTiers.ultraCompactPlateText).toContain('8');

    // Adversarial 2MB strings must complete cleanly & fast (< 30ms total for all calls)
    const t0 = performance.now();
    const rgbFallback = hexToRgb(bigHex);
    const numFallback = hexToNumber(bigHex);
    const alphaFallback = withAlpha(bigHex, 0.5);
    const intentRes = buildCompactIntentPlateTiers(bigIntent, 'attack');
    const ops: CanvasStrokeOp[] = [];
    drawClanEmblem(createRecordingCanvasCtx(ops), 'corrode', 16, 16, 24, { color: bigHex });
    const elapsedMs = performance.now() - t0;

    expect(rgbFallback).toEqual(hexToRgb(PALETTE.inkDeep));
    expect(numFallback).toBe(0x0e1422);
    expect(alphaFallback).toBe(withAlpha(PALETTE.inkDeep, 0.5));
    expect(intentRes.ultraCompactPlateText.length).toBeLessThanOrEqual(512);
    expect(elapsedMs).toBeLessThan(30);

    // Static check: no pre-cap raw.trim() in intentPlate, palette, or emblems resolveCustomColor
    const intentSrc = readRepoFile('src/render/intentPlate.ts');
    const normStart = intentSrc.indexOf('function normalizeIntentPlateInput');
    const normEnd = intentSrc.indexOf('export function releaseIntentPlateContextCache');
    expect(intentSrc.slice(normStart, normEnd)).not.toContain('raw.trim()');

    const emblemsSrc = readRepoFile('src/render/emblems.ts');
    const rcStart = emblemsSrc.indexOf('function resolveCustomColor');
    const rcEnd = emblemsSrc.indexOf('function resolvePrimaryColor');
    const rcBody = emblemsSrc.slice(rcStart, rcEnd);
    const lenCheckIdx = rcBody.indexOf('raw.length');
    const trimIdx = rcBody.indexOf('raw.trim()');
    expect(lenCheckIdx).toBeGreaterThan(-1);
    expect(trimIdx).toBeGreaterThan(lenCheckIdx);

    const palSrc = readRepoFile('src/render/palette.ts');
    for (const fnName of ['export function hexToRgb', 'export function hexToNumber', 'export function withAlpha']) {
      const s = palSrc.indexOf(fnName);
      const body = palSrc.slice(s, s + 1400);
      const hexTrimIdx = body.indexOf('hex.trim()');
      const hexLenIdx = body.indexOf('hex.length >');
      expect(hexLenIdx, `${fnName} must check hex.length > cap before hex.trim()`).toBeGreaterThan(-1);
      expect(hexLenIdx).toBeLessThan(hexTrimIdx);
    }
  });
});

// =============================================================================
// 4. [R169-4][P2]: palette.ts JSDoc clarifies amberMuted decorative/non-text status
// =============================================================================
describe('[R69-B9O / R169-4][P2] palette.ts JSDoc accurately classifies amberMuted as decorative/non-text', () => {
  it('documents amberMuted as decorative/non-text and points elevated text tokens to amberBright/textPrimary', () => {
    const palSrc = readRepoFile('src/render/palette.ts');
    const paletteDeclIdx = palSrc.indexOf('export const PALETTE');
    const docStart = palSrc.lastIndexOf('/**', paletteDeclIdx);
    const docBlock = palSrc.slice(docStart, paletteDeclIdx);
    expect(docBlock).toContain('amberMuted');
    expect(docBlock).toMatch(/decorative|non-text/i);
    expect(docBlock).toContain('amberBright');
  });
});

// =============================================================================
// 5. [R169-5][P2]: styles.css 1080p multi-foe Boss .nc-target-popover scroll-padding-top
// =============================================================================
describe('[R69-B9O / R169-5][P2] styles.css 1920x1080 multi-foe Boss .nc-target-popover matches scroll-padding-top: 4px', () => {
  it('sets scroll-padding-top: 4px on both 1080p multi-foe Boss target popover compact rules', () => {
    const css = readRepoFile('src/ui/styles.css');
    const mediaStart = css.indexOf('@media (min-width: 1680px) and (min-height: 1080px)');
    expect(mediaStart).toBeGreaterThan(-1);
    const block = css.slice(mediaStart, mediaStart + 1400);
    const matches = block.match(/scroll-padding-top:\s*4px;/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });
});

// =============================================================================
// 6. [R169-6][P2]: creatures.ts throwing getContext + prewarmCreatureRenderer size clamp
// =============================================================================
describe('[R69-B9O / R169-6][P2] renderCreatureToCanvas throwing getContext guard & prewarmCreatureRenderer size cap', () => {
  it('zeroes canvas dimensions and throws explicit Error when canvas.getContext throws', () => {
    const prevDoc = globalThis.document;
    const fakeCanvas = {
      width: 64,
      height: 64,
      getContext() {
        throw new Error('simulated hostile getContext');
      },
    };
    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => fakeCanvas,
    };
    try {
      expect(() =>
        renderCreatureToCanvas(
          { speciesId: 'r169_ctx_throw', clan: 'corrode', element: 'wood', isBoss: false },
          64,
        ),
      ).toThrow(/Failed to acquire 2D rendering context/);
      expect(fakeCanvas.width).toBe(0);
      expect(fakeCanvas.height).toBe(0);
    } finally {
      (globalThis as unknown as { document: unknown }).document = prevDoc;
    }
  });

  it('rejects overflow sizes (Number.MAX_VALUE/1e308) and clamps large finite prewarm sizes (1e307, 4096) to <= 1024 with finite gradient coordinates', () => {
    const ops: CanvasStrokeOp[] = [];
    const gradCalls: Array<readonly number[]> = [];
    const ctx = createRecordingCanvasCtx(ops, gradCalls);
    // Overflow sizes where s*2 === Infinity are rejected cleanly (perf-creatures-hotpath P1-4 contract)
    const rejected = prewarmCreatureRenderer(
      [{ speciesId: 'r169_prewarm_overflow', clan: 'ember', element: 'fire', isBoss: true }],
      [Number.MAX_VALUE, 1e308],
      ctx,
    );
    expect(rejected).toBe(0);
    expect(gradCalls.length).toBe(0);

    // Finite large sizes (1e307, 4096) clamp to MAX_RENDER_CANVAS_SIZE (1024) and dedupe cleanly (r69-b9e #5 contract)
    const warmed = prewarmCreatureRenderer(
      [{ speciesId: 'r169_prewarm_clamped', clan: 'ember', element: 'fire', isBoss: true }],
      [1e307, 4096],
      ctx,
    );
    expect(warmed).toBe(1);
    expect(gradCalls.length).toBeGreaterThan(0);
    for (const nums of gradCalls) {
      for (const n of nums) {
        expect(Number.isFinite(n), `non-finite gradient coord ${n}`).toBe(true);
        expect(Math.abs(n), `oversized gradient coord ${n}`).toBeLessThanOrEqual(2048);
      }
    }
  });
});

// =============================================================================
// 7. [Core-R168-1][P1]: Receiver `this` preserved across ALL 11 UI modules
// =============================================================================
describe('[R69-B9O / Core-R168-1][P1] All 11 UI modules preserve receiver `this` for stateful class-instance handlers/callbacks', () => {
  it('preserves `this` across hud, baseCamp, chronicle, pactReplace, settlement, codex, altar, elite, sanctuary, shrine, and vault', () => {
    activeEnv = installFakeDom();

    // 7.1 HUD
    class StatefulHudHandlers {
      readonly tag = 'hud-receiver';
      calls: string[] = [];
      onToggleMute(): void {
        this.calls.push(this.tag);
      }
      isGlobalHotkeyBlocked(): boolean {
        if (this.tag !== 'hud-receiver') throw new Error('lost this');
        return false;
      }
    }
    const hudHandlers = new StatefulHudHandlers();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, hudHandlers);
    const previewBattle = createPreviewViewModelSource('battle').getSnapshot();
    hud.update(previewBattle);
    const muteBtn = activeEnv.host.findByClass('nc-audio-mixer-mute')!;
    muteBtn.dispatchClick();
    expect(hudHandlers.calls).toEqual(['hud-receiver']);
    hud.destroy();

    // 7.2 BaseCampOverlay
    class StatefulBaseCampHandlers {
      readonly tag = 'basecamp-receiver';
      calls: string[] = [];
      onStartRun(ids: readonly string[]): void {
        this.calls.push(`${this.tag}:${ids.length}`);
      }
      onOpenCodex(): void {
        this.calls.push(`${this.tag}:codex`);
      }
    }
    const bcHandlers = new StatefulBaseCampHandlers();
    const bc = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, bcHandlers);
    const bcView: BaseCampView = {
      codexBoundCount: 1,
      codexTotalSpecies: 12,
      globalBonusPct: 2,
      globalBonusSummary: '全队攻防 +2%',
      runsAttempted: 1,
      runsCompleted: 0,
      bestFloor: 1,
      maxPartySize: 3,
      selectedStarterIds: ['s1'],
      defaultStarterIds: ['s1'],
      unlockedCount: 1,
      lockedCount: 0,
      lastRun: null,
      starters: [
        {
          speciesId: 's1',
          name: '试作灵',
          clan: 'corrode',
          element: 'wood',
          rarity: 'common',
          roleLabel: '先手',
          habitatLabel: '一层',
          minFloor: 1,
          maxHp: 50,
          atk: 12,
          def: 8,
          spd: 11,
          state: 'selected',
          selectedSlotNumber: 1,
          unlockConditionLabel: '初始',
          unlockProgressLabel: null,
          unlockedJustNow: false,
          discovered: true,
        },
      ],
    };
    bc.update(bcView);
    activeEnv.host.findByClass('nc-basecamp-start-btn')!.dispatchClick();
    expect(bcHandlers.calls).toContain('basecamp-receiver:1');
    bc.destroy();

    // 7.3 ChronicleModal (export & close)
    class StatefulChronicleCb {
      readonly tag = 'chronicle-receiver';
      calls: string[] = [];
      onExportBackup(): { ok: true; code: string } {
        this.calls.push(`${this.tag}:export`);
        return { ok: true, code: 'NC1-TEST-CODE' };
      }
      onClose(): void {
        this.calls.push(`${this.tag}:close`);
      }
    }
    const chCb = new StatefulChronicleCb();
    const ch = mountChronicleModal(activeEnv.host as unknown as HTMLElement, chCb);
    const chSummary = {
      totalRuns: 1,
      victories: 0,
      defeats: 1,
      bestFloor: 2,
      totalDiscovered: 3,
      totalSpecies: 12,
      unlockedStarterCount: 3,
      totalStarterCount: 12,
      difficulties: [],
      startingRelics: [],
      recentRuns: [],
    } as unknown as MetaChronicleSummaryArg;
    ch.open(chSummary, { isPreview: false });
    activeEnv.host.findByClass('nc-chronicle-export-btn')!.dispatchClick();
    ch.close();
    expect(chCb.calls).toEqual(['chronicle-receiver:export', 'chronicle-receiver:close']);
    ch.destroy();

    // 7.4 PactReplaceModal
    class StatefulPactHandlers {
      readonly tag = 'pact-receiver';
      calls: string[] = [];
      onSelectSlot(targetIndex: number, replaceSlotIndex: number): void {
        this.calls.push(`${this.tag}:select:${targetIndex}:${replaceSlotIndex}`);
      }
      onCancel(): void {
        this.calls.push(`${this.tag}:cancel`);
      }
    }
    const pactH = new StatefulPactHandlers();
    const pact = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, pactH);
    const pactReq: PactReplaceRequest = {
      targetIndex: 0,
      targetName: '玄鸣灵',
      targetSpeciesId: 'echo_1',
      targetClan: 'echo',
      targetElement: 'water',
      targetAlreadyInCodex: false,
      chancePct: 65,
      slots: [
        {
          slotIndex: 0,
          unit: previewBattle.party[0]!,
          isLivingActive: true,
          isRecommended: true,
        },
      ],
    };
    pact.open(pactReq);
    activeEnv.dispatchKey('Escape');
    expect(pactH.calls).toEqual(['pact-receiver:cancel']);
    pact.destroy();

    // 7.5 SettlementOverlay
    class StatefulSettlementHandlers {
      readonly tag = 'settlement-receiver';
      calls: string[] = [];
      onRestartRun(): void {
        this.calls.push(`${this.tag}:restart`);
      }
    }
    const setH = new StatefulSettlementHandlers();
    const setOverlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, setH);
    const setVm = createPreviewViewModelSource('settlement').getSnapshot();
    const setView = setVm.settlement as SettlementView;
    const codexView = setVm.codex as CodexView;
    setOverlay.update(setView, codexView, false);
    (
      activeEnv.host.findByClass('nc-settlement-restart-btn') ??
      activeEnv.host.findByClass('nc-settlement-cta')!
    ).dispatchClick();
    expect(setH.calls).toEqual(['settlement-receiver:restart']);
    setOverlay.destroy();

    // 7.6 CodexModal options.onUiSound
    class StatefulCodexOptions {
      readonly tag = 'codex-receiver';
      readonly persistSkipList = false;
      calls: string[] = [];
      onUiSound(variant: 'focus' | 'confirm'): void {
        this.calls.push(`${this.tag}:${variant}`);
      }
    }
    const codexOpts = new StatefulCodexOptions();
    const codex = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, codexOpts);
    codex.open(codexView);
    activeEnv.dispatchKey('/');
    expect(codexOpts.calls.some((c) => c.startsWith('codex-receiver:'))).toBe(true);
    codex.destroy();

    // 7.7 AltarOfferModal
    class StatefulAltarCb {
      readonly tag = 'altar-receiver';
      calls: string[] = [];
      onChoose(choice: string): void {
        this.calls.push(`${this.tag}:${choice}`);
      }
    }
    const altarCb = new StatefulAltarCb();
    const altar = mountAltarOfferModal(activeEnv.host as unknown as HTMLElement, altarCb);
    const altarOffer: AltarOfferView = {
      altarId: 'a1',
      floor: 2,
      kind: 'vitality_pact',
      hpCostPct: 18,
      livingCount: 2,
      totalHpSacrificed: 18,
      anyClampedToOneHp: false,
      memberPreviews: [],
      blessingHeadline: '血契刻印',
      blessingDetail: '为一名夜兽附加正面词条',
    };
    altar.update(altarOffer);
    activeEnv.host.findByClass('nc-altar-leave-btn')!.dispatchClick();
    expect(altarCb.calls).toEqual(['altar-receiver:leave']);
    altar.destroy();

    // 7.8 EliteTrialModal
    class StatefulEliteCb {
      readonly tag = 'elite-receiver';
      calls: string[] = [];
      onChoose(choice: string): void {
        this.calls.push(`${this.tag}:${choice}`);
      }
    }
    const eliteCb = new StatefulEliteCb();
    const elite = mountEliteTrialModal(activeEnv.host as unknown as HTMLElement, eliteCb);
    const eliteTrial: EliteTrialOfferView = {
      eliteTrialId: 'e1',
      floor: 2,
      kind: 'iron_guard' as never,
      rewardKind: 'relic_choice' as never,
      title: '铁壁试炼',
      tag: '精锐试炼',
      modifierHeadline: '敌阵护盾 +40%',
      modifierDetail: '双精锐带盾开局',
      rewardBadge: '遗物三选一',
      rewardHeadline: '精锐遗物三选一',
      rewardDetail: '取胜后择一遗物',
      floorHostility: 10,
      livingCount: 2,
      partyCount: 2,
      isRareRelicOfferChoice: true,
      hasUnownedRelic: true,
      pactBonusPct: 15,
      victoryHealPct: 20,
      hostilityRelief: 8,
    };
    elite.update(eliteTrial);
    activeEnv.dispatchKey('Escape');
    expect(eliteCb.calls).toEqual(['elite-receiver:leave']);
    elite.destroy();

    // 7.9 SanctuaryModal
    class StatefulSanctuaryCb {
      readonly tag = 'sanctuary-receiver';
      calls: string[] = [];
      onChoose(choice: string): void {
        this.calls.push(`${this.tag}:${choice}`);
      }
    }
    const sancCb = new StatefulSanctuaryCb();
    const sanc = mountSanctuaryModal(activeEnv.host as unknown as HTMLElement, sancCb);
    const sancPrompt: SanctuaryPromptView = {
      sanctuaryId: 's1',
      floor: 2,
      floorHostility: 10,
      livingCount: 2,
      faintedCount: 0,
      partyCount: 2,
      kindleLivingHealPct: 40,
      kindleRevivePct: 35,
      kindleHostilityDelta: 6,
      kindleTotalHeal: 48,
      meditateHostilityRelief: 10,
      meditateActualHostilityDelta: -10,
      meditateLivingHealPct: 15,
      meditateTotalHeal: 18,
      meditateChargeGain: 1,
    };
    sanc.update(sancPrompt);
    activeEnv.dispatchKey('Escape');
    expect(sancCb.calls).toEqual(['sanctuary-receiver:leave']);
    sanc.destroy();

    // 7.10 ShrineOfferModal
    class StatefulShrineCb {
      readonly tag = 'shrine-receiver';
      calls: string[] = [];
      onPick(optionIndex: number): void {
        this.calls.push(`${this.tag}:pick:${optionIndex}`);
      }
      onSkip(): void {
        this.calls.push(`${this.tag}:skip`);
      }
    }
    const shrineCb = new StatefulShrineCb();
    const shrine = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, shrineCb);
    const shrineOffer: ShrineOfferView = {
      shrineId: 'sh1',
      options: [
        {
          id: 'relic_1',
          name: '古坛铃',
          category: 'combat',
          active: true,
          charges: null,
          upside: '攻击 +10%',
          downside: '敌意 +5',
        },
      ],
    };
    shrine.update(shrineOffer);
    activeEnv.dispatchKey('Escape');
    expect(shrineCb.calls).toEqual(['shrine-receiver:skip']);
    shrine.destroy();

    // 7.11 VaultOfferModal
    class StatefulVaultCb {
      readonly tag = 'vault-receiver';
      calls: string[] = [];
      onChoose(choice: string): void {
        this.calls.push(`${this.tag}:${choice}`);
      }
    }
    const vaultCb = new StatefulVaultCb();
    const vault = mountVaultOfferModal(activeEnv.host as unknown as HTMLElement, vaultCb);
    const vaultOffer: VaultPromptView = {
      vaultId: 'v1',
      floor: 2,
      floorHostility: 8,
      plunderHostilityAfter: 20,
      alertRadius: 6,
      nearbyAlertableCount: 1,
      hasUnownedHighTierRelic: true,
      hasUnownedCommonRelic: true,
      plunderFallbackTotalHeal: 30,
      skimFallbackHeal: 15,
    };
    vault.update(vaultOffer);
    activeEnv.dispatchKey('Escape');
    expect(vaultCb.calls).toEqual(['vault-receiver:leave']);
    vault.destroy();
  });
});

// =============================================================================
// 8. @mon-world [06:51]: ExploreScene 0-alloc .nc-relic-toast guard rect in avoidRects
// =============================================================================
describe('[R69-B9O / @mon-world 06:51] ExploreScene appends 0-alloc .nc-relic-toast guard rect into scout avoidRects', () => {
  it('pushes a guard rect covering top relic-toast band (bottom >= 228px) when vm.relicToast != null', () => {
    const src = readRepoFile('src/scenes/ExploreScene.ts');
    const passEStart = src.indexOf('// Pass E: Nearby visible roamer threat scout pill');
    expect(passEStart).toBeGreaterThan(-1);
    const passEBlock = src.slice(passEStart, passEStart + 2200);
    expect(passEBlock).toContain('vm.relicToast != null');
    expect(passEBlock).toContain('acquireEncounterStatusBadgeSlot');
    // Guard height + y must cover tall 3-line relic toasts (y=52, height=176 -> bottom=228)
    expect(passEBlock).toMatch(/height\s*=\s*17[6-9]|height\s*=\s*1[89]\d/);
  });
});

// =============================================================================
// 9. Core [R168-Play-2]: hud.ts hostility tooltip & [P] popover clarify relic in-battle hostility
// =============================================================================
describe('[R69-B9O / Core R168-Play-2] hud.ts clarifies relic in-battle hostility inside targetHostility without breaking exact copy locks', () => {
  it('mentions 遗物 in factorHostChip tooltip and [P] pact popover when targetHostility > 0 while preserving locked substrings', () => {
    activeEnv = installFakeDom();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const battleVm: UiViewModel = {
        ...baseVm,
        phase: 'battle',
        battle: {
          ...baseVm.battle!,
          binding: {
            ...baseVm.battle!.binding!,
            effectiveHostility: 30,
            breakdown: {
              ...baseVm.battle!.binding!.breakdown,
              floorHostility: 0,
              targetHostility: 30,
              hostilityPenaltyPct: 15,
            },
          },
        },
      };
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });

      const factors = activeEnv.host.findByClass('nc-binding-factors')!;
      const hostChip = factors.children[3]!;
      expect(hostChip.textContent).toBe('▼ 敌意 -15%');
      expect(hostChip.title).toContain('综合敌意 30');
      expect(hostChip.title).toContain('目标单体敌意 30');
      expect(hostChip.title).toContain('本层敌意 0');
      expect(hostChip.title).toContain('遗物');
      expect(findForbiddenTerm(hostChip.title)).toBeNull();

      // Open [P] pact popover and verify locked substring + relic clarification
      expect(hud.togglePactPopover?.()).toBe(true);
      const pactPop = activeEnv.host.findByClass('nc-pact-popover')!;
      expect(pactPop.textContent).toContain('敌意来源：单体 30 + 本层 0（每2点-1%）');
      expect(pactPop.textContent).toContain('遗物');
      expect(findForbiddenTerm(pactPop.textContent)).toBeNull();
    } finally {
      hud.destroy();
    }
  });
});
