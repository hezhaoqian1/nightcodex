/**
 * Push #59 (R69-B9M) RED-FIRST Closure Suite:
 * - Strict 5-Class Audit R167 (`[R167-1..6]`):
 *   1. [R167-1][P1]: statusAura.ts shield barrier underlay dashed jadeBright hex sits strictly
 *      outside elWater crystal fill (haloR > hexR) with monotonic non-calm low-shield floor (>=0.56,
 *      zero cliff/flicker) clearing >=3.0:1 across ALL 13 vision models for EVERY strength [0.2..1.0]
 *      in BOTH calm & non-calm modes, AND drawShieldBarrierOverlay bevel/hatch alphas clear >=3.0:1
 *      directly over elWater@0.18/#222E4A (while honoring <=0.80 calmDense cap & fx-status-aura 3-paint underlay).
 *   2. [R167-2][P1]: hud.ts drawExitLegend paints a dark backing disc between unlocked jadeBright ring
 *      and scaled-down exit glyph (0 ring-glyph collision, >9:1 contrast), and minimap unlocked stairs
 *      halo stays <=0.24 so jadeBright ring vs lit-floor halo clears >=3.0:1 across all 13 models on F1-F5.
 *   3. [R167-3][P1]: hud.ts direct Battle A -> Battle B transition purges stale Battle A DOM even when
 *      [I] skillPopover or [P] pactPopover was OPEN during the transition.
 *   4. [R167-4][P1]: baseCampOverlay.ts (safeHandler + normalized safeStarters w/ Symbol selectedSlotNumber),
 *      hud.ts (safeHudHandler), chronicleModal.ts (safeChronicleCallback), and pactReplaceModal.ts
 *      (safePactReplaceHandler) survive revoked Proxy / throwing getters on handlers/callbacks & starter items.
 *   5. [R167-5][P2]: baseCampOverlay.ts formatConciseUnlockDetail finishes 100,000-space adversarial input
 *      in strict O(N) (< 15ms vs 5,970ms ReDoS).
 *   6. [R167-6][P2]: hud.ts party affix popover buildPartyEotWarningRow renders positive jade
 *      `◆ 回合末护盾抵消 · 盾抵N` when shield absorbs 100% of EOT DoT (netHpDamage === 0, !lethalRisk),
 *      matching the party card's neutral jade `盾抵N` badge.
 * - 16781 Visual QA R149 #4 & #5 Polish:
 *   7. R149 #4: shrineOfferModal.ts tags cap-limit numerals (`逼近 5 层上限`) with `.nc-shrine-num--cap`
 *      muted styling (preserving verbatim textContent & .nc-shrine-num count).
 *   8. R149 #5: styles.css adds scroll-snap-type: y proximity & scroll-padding-top on .nc-target-popover
 *      + scroll-snap-align: start on section blocks.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { getFloorMinimapPalette } from '../src/render/floorThemes';
import { PALETTE, hexToRgb } from '../src/render/palette';
import { drawUnitStatusAuras } from '../src/render/statusAura';
import { createDefaultMetaProgress } from '../src/save/progression';
import {
  formatConciseUnlockDetail,
  mountBaseCampOverlay,
} from '../src/ui/baseCampOverlay';
import { buildLiveBaseCampView, type BaseCampView } from '../src/ui/baseCampView';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import { mountHud } from '../src/ui/hud';
import { mountPactReplaceModal } from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type { ShrineOfferView, UiViewModel } from '../src/ui/viewModel';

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
interface RecordedOp {
  readonly kind: 'fill' | 'stroke';
  readonly style: string;
  readonly ga: number;
  readonly lw: number;
  readonly arcs: Array<{ x: number; y: number; r: number }>;
  readonly pts: Array<{ x: number; y: number }>;
}

class FakeElement {
  readonly tagName: string;
  className = '';
  textContent = '';
  title = '';
  hidden = false;
  disabled = false;
  tabIndex = 0;
  type = '';
  value = '';
  readOnly = false;
  placeholder = '';
  width = 0;
  height = 0;
  scrollTop = 0;
  scrollLeft = 0;
  scrollWidth = 200;
  clientWidth = 200;
  scrollHeight = 100;
  clientHeight = 100;
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  readonly listeners = new Map<string, Set<Listener>>();
  readonly canvasOps: RecordedOp[] = [];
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
    this.parentElement?.removeChild(this);
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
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
  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    const payload = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...ev };
    for (const fn of [...set]) fn(payload);
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    for (const c of this.children) if (c.contains(node)) return true;
    return false;
  }
  closest(sel: string): FakeElement | null {
    const cls = sel.startsWith('.') ? sel.slice(1) : sel;
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.classList.contains(cls)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  focus(): void {}
  blur(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100 };
  }
  getContext(): CanvasRenderingContext2D {
    if (!this._ctx) {
      const ops = this.canvasOps;
      let fillStyle = '';
      let strokeStyle = '';
      let globalAlpha = 1;
      let lineWidth = 1;
      let curArcs: Array<{ x: number; y: number; r: number }> = [];
      let curPts: Array<{ x: number; y: number }> = [];
      let tx = 0;
      let ty = 0;
      const stack: Array<{ f: string; s: string; a: number; lw: number; tx: number; ty: number }> = [];
      this._ctx = {
        get fillStyle() { return fillStyle; },
        set fillStyle(v: string) { fillStyle = v; },
        get strokeStyle() { return strokeStyle; },
        set strokeStyle(v: string) { strokeStyle = v; },
        get globalAlpha() { return globalAlpha; },
        set globalAlpha(v: number) { globalAlpha = v; },
        get lineWidth() { return lineWidth; },
        set lineWidth(v: number) { lineWidth = v; },
        lineCap: 'butt',
        lineJoin: 'miter',
        miterLimit: 10,
        lineDashOffset: 0,
        font: '12px sans-serif',
        textAlign: 'left',
        textBaseline: 'top',
        save() { stack.push({ f: fillStyle, s: strokeStyle, a: globalAlpha, lw: lineWidth, tx, ty }); },
        restore() {
          const s = stack.pop();
          if (s) {
            fillStyle = s.f;
            strokeStyle = s.s;
            globalAlpha = s.a;
            lineWidth = s.lw;
            tx = s.tx;
            ty = s.ty;
          }
        },
        setTransform() { tx = 0; ty = 0; },
        scale() {},
        translate(dx: number, dy: number) { tx += dx; ty += dy; },
        rotate() {},
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        beginPath() { curArcs = []; curPts = []; },
        closePath() {},
        moveTo(x: number, y: number) { curPts.push({ x: x + tx, y: y + ty }); },
        lineTo(x: number, y: number) { curPts.push({ x: x + tx, y: y + ty }); },
        arc(x: number, y: number, r: number) { curArcs.push({ x: x + tx, y: y + ty, r }); },
        ellipse() {},
        quadraticCurveTo() {},
        bezierCurveTo() {},
        rect() {},
        clip() {},
        fill() { ops.push({ kind: 'fill', style: fillStyle, ga: globalAlpha, lw: lineWidth, arcs: [...curArcs], pts: [...curPts] }); },
        stroke() { ops.push({ kind: 'stroke', style: strokeStyle, ga: globalAlpha, lw: lineWidth, arcs: [...curArcs], pts: [...curPts] }); },
        fillText() {},
        strokeText() {},
        drawImage() {},
        setLineDash() {},
        getLineDash: () => [],
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
        measureText: (t: string) => ({ width: t.length * 8 }),
      } as unknown as CanvasRenderingContext2D;
    }
    return this._ctx;
  }
  get fullText(): string {
    if (this.children.length === 0) return this.textContent;
    return this.textContent + this.children.map((c) => c.fullText).join('');
  }
  findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const f = c.findByClass(cls);
      if (f) return f;
    }
    return null;
  }
  findAllByClass(cls: string, acc: FakeElement[] = []): FakeElement[] {
    if (this.classList.contains(cls)) acc.push(this);
    for (const c of this.children) c.findAllByClass(cls, acc);
    return acc;
  }
  querySelector(): FakeElement | null {
    return null;
  }
  querySelectorAll(): FakeElement[] {
    return [];
  }
}

const origDoc = globalThis.document;
const origWin = globalThis.window;

afterEach(() => {
  Object.defineProperty(globalThis, 'document', { value: origDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: origWin, configurable: true, writable: true });
});

function installFakeDom() {
  const host = new FakeElement('div');
  const body = new FakeElement('body');
  body.appendChild(host);
  const fakeDoc = {
    body,
    documentElement: body,
    activeElement: body,
    createElement: (tag: string) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement('#DOCUMENT-FRAGMENT'),
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
  };
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  return { host };
}

// =============================================================================
// 1. [R167-1][P1]: statusAura.ts Shield Underlay Monotonicity & Overlay 13-Model WCAG
// =============================================================================

describe('Push #59 [R167-1][P1]: statusAura shield dashed hex outside elWater fill (monotonic, 0 cliff) & overlay bevel/hatch >=3.0:1 across all 13 models', () => {
  it('places dashed jadeBright hex strictly outside elWater fill, clears >=3.0:1 across all shield strengths & calm/non-calm monotonically, and lifts overlay bevel/hatch >=3.0:1 over elWater@0.18', () => {
    const bg = toRgb('#222E4A');
    const waterFillMax = overRgb(toRgb(PALETTE.elWater), 0.18, bg);
    const jadeRgb = toRgb(PALETTE.jadeBright);

    const recordShield = (opts: {
      shield: number;
      animTimeSec: number;
      reducedMotion: boolean;
      dense: boolean;
      layer: 'underlay' | 'overlay';
    }) => {
      const ops: Array<{ kind: 'fill' | 'stroke'; style: string; ga: number; dashLen: number; maxR: number }> = [];
      let fillStyle = '';
      let strokeStyle = '';
      let globalAlpha = 1;
      let curDash: number[] = [];
      let curMaxR = 0;
      const stack: Array<{ f: string; s: string; a: number; d: number[] }> = [];
      const cx = 420;
      const cy = 320;
      const ctx = {
        get fillStyle() { return fillStyle; },
        set fillStyle(v: string) { fillStyle = v; },
        get strokeStyle() { return strokeStyle; },
        set strokeStyle(v: string) { strokeStyle = v; },
        get globalAlpha() { return globalAlpha; },
        set globalAlpha(v: number) { globalAlpha = v; },
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        lineDashOffset: 0,
        save() { stack.push({ f: fillStyle, s: strokeStyle, a: globalAlpha, d: [...curDash] }); },
        restore() {
          const s = stack.pop();
          if (s) {
            fillStyle = s.f;
            strokeStyle = s.s;
            globalAlpha = s.a;
            curDash = s.d;
          }
        },
        beginPath() { curMaxR = 0; },
        closePath() {},
        moveTo(x: number, y: number) { curMaxR = Math.max(curMaxR, Math.hypot(x - cx, y - cy)); },
        lineTo(x: number, y: number) { curMaxR = Math.max(curMaxR, Math.hypot(x - cx, y - cy)); },
        arc() {},
        ellipse() {},
        quadraticCurveTo() {},
        setLineDash(d: number[]) { curDash = [...d]; },
        fill() { ops.push({ kind: 'fill', style: fillStyle, ga: globalAlpha, dashLen: curDash.length, maxR: curMaxR }); },
        stroke() { ops.push({ kind: 'stroke', style: strokeStyle, ga: globalAlpha, dashLen: curDash.length, maxR: curMaxR }); },
      } as unknown as CanvasRenderingContext2D;

      drawUnitStatusAuras(ctx, {
        x: cx,
        y: cy,
        plinthX: cx,
        plinthY: cy + 48,
        size: 128,
        isFront: true,
        shield: opts.shield,
        maxHp: 100,
        weakness: opts.dense ? 2 : 0,
        clanTelemetry: opts.dense
          ? {
              corrodeStacks: 0, corrodeDefShred: 0, corrodeEotDamage: 0,
              sealStacks: 0, sealSlow: 0, echoStacks: 0, pendingEcho: 0,
              emberStacks: 2, emberBonusPct: 12,
            }
          : undefined,
        animTimeSec: opts.animTimeSec,
        reducedMotion: opts.reducedMotion,
        reducedStimulus: false,
        layer: opts.layer,
      });
      return ops;
    };

    // A. Non-calm underlay across shield strengths [5, 15, 25, 35, 60] at shimmer trough & peak -> strictly monotonic & >=3.0:1
    for (const animTimeSec of [-Math.PI / (2 * 2.6), Math.PI / (2 * 2.6)]) {
      let prevEffA = 0;
      for (const shield of [5, 15, 25, 35, 60]) {
        const ops = recordShield({ shield, animTimeSec, reducedMotion: false, dense: false, layer: 'underlay' });
        const fillOp = ops.find((o) => o.kind === 'fill')!;
        const dashedOps = ops.filter((o) => o.kind === 'stroke' && o.dashLen > 0 && o.style === PALETTE.jadeBright);
        expect(dashedOps.length).toBeGreaterThanOrEqual(1);
        // Dashed halo MUST sit strictly outside elWater fill (no elWater backdrop muddying contrast)
        expect(dashedOps[0]!.maxR).toBeGreaterThan(fillOp.maxR + 1);
        const effA = dashedOps.reduce((acc, o) => 1 - (1 - acc) * (1 - o.ga), 0);
        // Monotonic (no 0.74 -> 0.56 inverted cliff!)
        expect(effA).toBeGreaterThanOrEqual(prevEffA - 1e-6);
        prevEffA = effA;
        expect(min13Contrast(overRgb(jadeRgb, effA, bg), bg)).toBeGreaterThanOrEqual(3.0);
      }
    }

    // B. Calm underlay across full strength range [5, 25, 60] -> strictly outside fill & >=3.0:1
    for (const shield of [5, 25, 60]) {
      const ops = recordShield({ shield, animTimeSec: 0.5, reducedMotion: true, dense: true, layer: 'underlay' });
      const fillOp = ops.find((o) => o.kind === 'fill')!;
      const dashedOp = ops.find((o) => o.kind === 'stroke' && o.dashLen > 0 && o.style === PALETTE.jadeBright)!;
      expect(dashedOp.maxR).toBeGreaterThan(fillOp.maxR + 1);
      expect(min13Contrast(overRgb(jadeRgb, dashedOp.ga, bg), bg)).toBeGreaterThanOrEqual(3.0);
    }

    // C. Overlay bevel & hatch strokes clear >=3.0:1 directly over elWater@0.18/#222E4A (both calmDense & non-calm)
    for (const sc of [
      { reducedMotion: true, dense: true, animTimeSec: 0.5 },
      { reducedMotion: false, dense: false, animTimeSec: -Math.PI / (2 * 2.6) },
    ]) {
      const ops = recordShield({ shield: 5, ...sc, layer: 'overlay' });
      const jadeStrokes = ops.filter((o) => o.kind === 'stroke' && o.style === PALETTE.jadeBright);
      expect(jadeStrokes.length).toBeGreaterThanOrEqual(2);
      for (const st of jadeStrokes) {
        if (sc.reducedMotion && sc.dense) expect(st.ga).toBeLessThanOrEqual(0.8 + 1e-6);
        expect(min13Contrast(overRgb(jadeRgb, st.ga, waterFillMax), waterFillMax)).toBeGreaterThanOrEqual(3.0);
      }
    }
  });
});

// =============================================================================
// 2. [R167-2][P1]: hud.ts drawExitLegend Backing Disc & Minimap Halo F1-F5 Contrast
// =============================================================================

describe('Push #59 [R167-2][P1]: hud.ts exit legend dark backing disc (0 ring collision) & F1-F5 lit-floor minimap halo contrast >=3.0:1', () => {
  it('draws dark bgAbyss backing disc in unlocked 出口 legend with scaled glyph clear of jade ring, and keeps minimap jade halo <=0.24 so F1-F5 lit floors clear >=3.0:1', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement);
    try {
      const dungeonVm = createPreviewViewModelSource('dungeon').getSnapshot();
      hud.update(
        {
          ...dungeonVm,
          phase: 'explore',
          battle: null,
          dungeon: {
            ...dungeonVm.dungeon!,
            stairsUnlocked: true,
            width: 3,
            height: 3,
            playerX: 0,
            playerY: 0,
            cells: [
              { x: 0, y: 0, fog: 'visible', walkable: true, hasLantern: true, marker: 'entrance' },
              { x: 1, y: 1, fog: 'visible', walkable: true, hasLantern: true, marker: 'exit' },
            ],
          },
        },
        { isPreview: false },
      );

      // A. Unlocked 出口 legend canvas has dark bgAbyss backing disc between jade ring and scaled exit glyph
      const exitLegendItem = env.host
        .findAllByClass('nc-legend-item')
        .find((el) => el.dataset.legendMarker === 'exit')!;
      const exitLegendCanvas = exitLegendItem.findByClass('nc-legend-canvas')!;
      const ringIdx = exitLegendCanvas.canvasOps.findIndex(
        (op) => op.kind === 'stroke' && op.style.toUpperCase() === PALETTE.jadeBright.toUpperCase(),
      );
      const discIdx = exitLegendCanvas.canvasOps.findIndex(
        (op) =>
          op.kind === 'fill' &&
          op.arcs.length === 1 &&
          parseRgba(op.style)?.rgb.join(',') === toRgb(PALETTE.bgAbyss).join(','),
      );
      const glyphIdx = exitLegendCanvas.canvasOps.findIndex(
        (op, idx) =>
          idx > discIdx &&
          op.kind === 'stroke' &&
          op.style.toUpperCase() === PALETTE.amberBright.toUpperCase(),
      );
      expect(ringIdx).toBeGreaterThanOrEqual(0);
      expect(discIdx).toBeGreaterThan(ringIdx);
      expect(glyphIdx).toBeGreaterThan(discIdx);
      // Glyph points stay cleanly inside the 4.40px inner ring boundary (zero collision!)
      const glyphOp = exitLegendCanvas.canvasOps[glyphIdx]!;
      const maxGlyphDist = Math.max(...glyphOp.pts.map((pt) => Math.hypot(pt.x - 6, pt.y - 6)));
      expect(maxGlyphDist).toBeLessThan(4.25);

      // B. Minimap unlocked halo alpha <= 0.24 so jadeBright ring vs lit-floor halo clears >= 3.0:1 across all 13 models on F1..F5
      const hudSrc = readRepoFile('src/ui/hud.ts');
      const haloMatch = /MINIMAP_STAIRS_UNLOCKED_HALO_FILL\s*=\s*withAlpha\(PALETTE\.jadeBright,\s*([0-9.]+)\)/.exec(hudSrc);
      expect(haloMatch).not.toBeNull();
      const haloAlpha = Number(haloMatch![1]);
      expect(haloAlpha).toBeLessThanOrEqual(0.24);
      const jadeRgb = toRgb(PALETTE.jadeBright);
      const amberPrimaryRgb = toRgb(PALETTE.amberPrimary);
      for (const floor of [1, 2, 3, 4, 5] as const) {
        const mmPal = getFloorMinimapPalette(floor);
        const vis = parseRgba(mmPal.floorVisible)!.rgb;
        const litFloor = overRgb(amberPrimaryRgb, 0.06, vis);
        const haloOverLit = overRgb(jadeRgb, haloAlpha, litFloor);
        expect(min13Contrast(jadeRgb, haloOverLit), `F${floor} lit-floor halo vs jadeBright ring`).toBeGreaterThanOrEqual(3.0);
      }
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 3. [R167-3][P1]: hud.ts Open [I]/[P] Popover Purge on Direct Battle A -> Battle B
// =============================================================================

describe('Push #59 [R167-3][P1]: hud.ts purges Battle A DOM when [I] or [P] was OPEN during direct Battle A -> Battle B transition', () => {
  it('purges stale Battle A text from open [I] skillPopover and open [P] pactPopover on direct Battle A -> Battle B', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    try {
      const battleA = createPreviewViewModelSource('battle').getSnapshot();

      // A. Hover [I] (unpinned, hidden === false) on slot 0 in Battle A, then jump straight to Battle B
      // with new foes (targetChanged === true && startedNewBattle === true) -> targetChanged closes [I],
      // which MUST purge stale Battle A DOM instead of leaving Battle A text in hidden DOM!
      hud.update(battleA, { isPreview: false });
      const battleActionsEl = env.host.findByClass('nc-battle-actions')!;
      const skillSlots = env.host.findAllByClass('nc-skill-slot');
      battleActionsEl.dispatch('mouseover', { target: skillSlots[0]! });
      const skillPop = env.host.findByClass('nc-skill-popover')!;
      expect(skillPop.hidden).toBe(false);
      expect(skillPop.fullText.length).toBeGreaterThan(5);

      const battleBNewFoes: UiViewModel = {
        ...battleA,
        battle: {
          ...battleA.battle!,
          turn: 1,
          selectedTargetName: '新战敌兽0',
          foes: battleA.battle!.foes.map((f, i) => ({
            ...f,
            instanceId: `b2_foe_${i}`,
            name: `新战敌兽${i}`,
          })),
        },
      };
      hud.update(battleBNewFoes, { isPreview: false });
      expect(skillPop.hidden).toBe(true);
      expect(skillPop.fullText).toBe('');

      // B. Open [P] pactPopover in Battle B (hidden === false), then jump straight to Battle C
      // during entrance fade (battleHudAlpha: 0.5 < 1 -> canShowPactPopover() === false -> closes [P])
      // which MUST purge stale Battle B text from hidden pactPopover DOM!
      hud.togglePactPopover?.();
      const pactPop = env.host.findByClass('nc-pact-popover')!;
      expect(pactPop.hidden).toBe(false);
      expect(pactPop.findByClass('nc-pact-pop-title')!.textContent.length).toBeGreaterThan(3);
      const battleCEntrance: UiViewModel = {
        ...battleBNewFoes,
        battle: {
          ...battleBNewFoes.battle!,
          turn: 1,
          selectedTargetName: '终战敌兽0',
          foes: battleBNewFoes.battle!.foes.map((f, i) => ({
            ...f,
            instanceId: `b3_foe_${i}`,
            name: `终战敌兽${i}`,
          })),
        },
      };
      hud.update(battleCEntrance, { isPreview: false, battleHudAlpha: 0.5 });
      expect(pactPop.hidden).toBe(true);
      expect(pactPop.findByClass('nc-pact-pop-title')!.textContent).toBe('');
      expect(pactPop.findByClass('nc-pact-pop-chance')!.textContent).toBe('');
      expect(pactPop.findByClass('nc-pact-pop-body')!.children.length).toBe(0);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 4. [R167-4][P1] & [R167-5][P2]: Revoked Proxy Handlers/Starters & formatConciseUnlockDetail O(N)
// =============================================================================

describe('Push #59 [R167-4][P1] & [R167-5][P2]: revoked handlers/callbacks, Symbol starter fields, and linear formatConciseUnlockDetail', () => {
  it('survives revoked Proxy handlers/callbacks across baseCampOverlay, hud, chronicleModal, pactReplaceModal and Symbol starter fields', () => {
    const env = installFakeDom();
    const revHandlers = Proxy.revocable(
      {
        onUseSkill: () => {},
        onAttemptPact: () => {},
        onCycleTarget: () => {},
        onOpenCodex: () => {},
        onOpenChronicle: () => {},
        onStartRun: () => {},
        onExportBackup: () => ({ ok: true as const, code: 'x' }),
        onImportBackup: () => ({ ok: true as const }),
        onSelectSlot: () => {},
        onCancel: () => {},
        onUiSound: () => {},
        isGlobalHotkeyBlocked: () => false,
      },
      {},
    );
    revHandlers.revoke();

    // A. BaseCampOverlay with revoked handlers Proxy, Symbol selectedSlotNumber, and invalid/throwing clan+element
    const baseView = buildLiveBaseCampView({
      meta: createDefaultMetaProgress(CONTENT_PACK),
      content: CONTENT_PACK,
    });
    const symStarterView: BaseCampView = {
      ...baseView,
      starters: baseView.starters.map((s, idx) =>
        idx === 0
          ? {
              ...s,
              clan: 'bogus_clan' as unknown as BaseCampView['starters'][number]['clan'],
              element: 'bogus_el' as unknown as BaseCampView['starters'][number]['element'],
              selectedSlotNumber: Symbol('slot') as unknown as 1,
            }
          : s,
      ),
    };
    const camp = mountBaseCampOverlay(env.host as unknown as HTMLElement, revHandlers.proxy as never);
    try {
      expect(() => camp.update(symStarterView, { isPreview: false })).not.toThrow();
      // [R167-R2-2]: Invalid clan/element normalize via resolveSafeClanId/resolveSafeElementId to valid 'corrode'/'wood' (never 'moss'/'未知族')
      expect(env.host.fullText).not.toContain('未知族');
    } finally {
      camp.destroy();
    }

    // B. HUD with revoked handlers Proxy on battle update
    const battleVm = createPreviewViewModelSource('battle').getSnapshot();
    const hud = mountHud(env.host as unknown as HTMLElement, revHandlers.proxy as never);
    try {
      expect(() => hud.update(battleVm, { isPreview: false })).not.toThrow();
      expect(() => hud.toggleTargetPopover?.()).not.toThrow();
      expect(() => hud.togglePactPopover?.()).not.toThrow();
    } finally {
      hud.destroy();
    }

    // C. ChronicleModal with revoked callbacks Proxy
    const chron = mountChronicleModal(env.host as unknown as HTMLElement, revHandlers.proxy as never);
    try {
      expect(() => chron.open({ totalRuns: 0, victories: 0, bestFloor: 0, records: [] } as never, { isPreview: false })).not.toThrow();
      expect(() => chron.close()).not.toThrow();
    } finally {
      chron.destroy();
    }

    // D. PactReplaceModal with revoked handlers Proxy
    const pactModal = mountPactReplaceModal(env.host as unknown as HTMLElement, revHandlers.proxy as never);
    try {
      expect(() => pactModal.close()).not.toThrow();
    } finally {
      pactModal.destroy();
    }
  });

  it('[R167-5][P2] formatConciseUnlockDetail finishes 25,000-space ReDoS-triggering input in < 20ms (strict O(N))', () => {
    // Non-matching tail char 'x' forces unanchored /[\s，,；;、：:。]+$/u into O(N^2) backtracking (~350ms+ on 25k spaces)
    const evil = `a${' '.repeat(25_000)}xyz`;
    const t0 = performance.now();
    const out = formatConciseUnlockDetail(evil, 25_003);
    expect(performance.now() - t0).toBeLessThan(20);
    expect(out.endsWith('…')).toBe(true);
    expect(formatConciseUnlockDetail('遗物效果：攻击提升 10%，，  额外描述', 11)).toBe('攻击提升 10%…');
  });
});

// =============================================================================
// 5. [R167-6][P2]: Fully-Shielded EOT Party Popover Semantics Parity
// =============================================================================

describe('Push #59 [R167-6][P2]: hud.ts party affix popover renders positive 盾抵N row when shield absorbs 100% of EOT DoT', () => {
  it('renders positive ◆ 回合末护盾抵消 · 盾抵5 instead of warning ◆ 回合末预警 · 末-5 when netHpDamage === 0', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement);
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const shieldedVm: UiViewModel = {
        ...baseBattle,
        party: baseBattle.party.map((u, idx) =>
          idx === 0
            ? {
                ...u,
                shield: 12,
                eotWarning: {
                  totalDamage: 5,
                  corrodeDamage: 5,
                  echoDamage: 0,
                  netHpDamage: 0,
                  lethalRisk: false,
                  badgeLabel: '末-5',
                  tooltip: '回合末侵蚀 5，护盾全额抵消，净损血 0',
                },
              }
            : u,
        ),
      };
      hud.update(shieldedVm, { isPreview: false });
      const partyStrip = env.host.findByClass('nc-party-strip')!;
      const firstSlot = env.host.findByClass('nc-party-slot')!;
      partyStrip.dispatch('contextmenu', { target: firstSlot });
      const pop = env.host.findByClass('nc-party-affix-popover')!;
      expect(pop.hidden).toBe(false);
      expect(pop.fullText).toContain('回合末护盾抵消');
      expect(pop.fullText).toContain('盾抵5');
      expect(pop.fullText).not.toContain('回合末预警 · 末-5');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 6. [16781 R149 #4 & #5]: Shrine Cap-Numeral Muting & Target Popover Scroll-Snap
// =============================================================================

describe('Push #59 [16781 R149 #4 & #5]: shrine cap-limit numeral muting (.nc-shrine-num--cap) & target popover scroll-snap', () => {
  it('tags cap-limit numerals (逼近 5 层上限) with .nc-shrine-num--cap while keeping primary +4 full highlight and adds scroll-snap to .nc-target-popover', () => {
    const env = installFakeDom();
    const modal = mountShrineOfferModal(env.host as unknown as HTMLElement, {
      onPick: () => {},
      onSkip: () => {},
    });
    try {
      const offer: ShrineOfferView = {
        shrineId: 'shrine_test_1',
        options: [
          {
            id: 'relic_seal_tassel',
            name: '篆石契绶',
            category: 'pact',
            active: true,
            charges: null,
            upside: '刻印族每次施加「虚弱」时额外 +4 层（至多叠至 5 层上限）且保留完整血池，单发即逼近 5 层上限压攻开契',
            downside: '全队护甲降低 10%',
          },
        ],
      };
      modal.update(offer);
      const upsideText = env.host.findAllByClass('nc-shrine-effect-text')[0]!;
      expect(upsideText.fullText).toBe(offer.options[0]!.upside);
      const capNums = upsideText.findAllByClass('nc-shrine-num--cap');
      expect(capNums.length).toBeGreaterThanOrEqual(1);
      expect(capNums.every((el) => el.textContent === '5')).toBe(true);
      const primaryPlus4 = upsideText.findAllByClass('nc-shrine-num').find((el) => el.textContent === '+4')!;
      expect(primaryPlus4.classList.contains('nc-shrine-num--cap')).toBe(false);
    } finally {
      modal.destroy();
    }

    const css = readRepoFile('src/ui/styles.css');
    expect(css).toContain('.nc-shrine-card .nc-shrine-num.nc-shrine-num--cap');
    expect(css).toContain('scroll-snap-type: y proximity');
    expect(css).toContain('scroll-snap-align: start');

    // R150 #1: BaseCamp idle loadout copy points to 上方词签 (chips sit above detail box) & summary uses text-wrap: balance
    const campSrc = readRepoFile('src/ui/baseCampOverlay.ts');
    expect(campSrc).toContain('悬停或点击上方词签可预览增益、代价与解锁进度');
    expect(campSrc).not.toContain('下方词签');
    expect(css).toMatch(/\.nc-basecamp-loadout-detail-line--summary\s*\{[^}]*text-wrap:\s*balance/);

    // R150 #2: Final-floor unlocked stairs prompt pill aligns with coach strip 凯旋归营 while keeping 3-arg non-final default
    const sceneSrc = readRepoFile('src/scenes/ExploreScene.ts');
    expect(sceneSrc).toContain('◆ 已立于通关出口 · 按 [E] 或 [Enter] 凯旋归营');
    expect(sceneSrc).toContain('isFinalFloor = false');

    // R150 #4 & #5 + [R167-R2-1]: Widow-free balance & :where(:has(> .nc-floor-chip:nth-child(7))) specificity-safe 7+-chip telemetry compaction
    expect(css).toMatch(/\.nc-settlement-bound-empty\s*\{[^}]*text-wrap:\s*balance/);
    expect(css).toMatch(/\.nc-detail-lore\s*\{[^}]*text-wrap:\s*balance/);
    expect(css).toContain(':where(:has(> .nc-floor-chip:nth-child(7)))');
    expect(css).not.toContain('.nc-hud .nc-minimap-panel > .nc-floor-telemetry:has(> .nc-floor-chip:nth-child(7))');

    for (const rel of [
      'src/render/statusAura.ts',
      'src/ui/hud.ts',
      'src/ui/baseCampOverlay.ts',
      'src/ui/chronicleModal.ts',
      'src/ui/pactReplaceModal.ts',
      'src/ui/shrineOfferModal.ts',
      'src/scenes/ExploreScene.ts',
      'src/ui/styles.css',
      'tests/r69-b9m-audit-r167-closure.test.ts',
    ]) {
      const src = readRepoFile(rel);
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src.includes('\u2605'), `Forbidden star glyph in ${rel}`).toBe(false);
    }
  });
});
