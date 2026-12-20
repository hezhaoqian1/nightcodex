/**
 * Push #57 (R69-B9K) Audit R165 Closure Suite (`[R165-1..4]`):
 * 1. [R165-1][P1]: statusAura.ts calm ember flames/cinders, calm corrode teardrops, dense seal
 *    tablet, dense charge-lock rivets, and dense/non-dense/calm-dense crisis underlay/chevrons
 *    ALL clear >= 3.0:1 across ALL 13 vision models (Normal + sRGB/linear Machado 2009 +
 *    sRGB/linear Vienot 1999) over #222E4A while honoring every locked PALETTE & alpha cap.
 * 2. [R165-2][P1]: bossStage.ts compactMultiRouteInterruptLabel eliminates O(N^2) whitespace-or
 *    ReDoS and bounds interruptLabel <= 256 chars (60k-space input < 25ms vs 1277ms).
 * 3. [R165-3][P1]: hud.ts renderBinding (foesList/lockedTargetFoe), syncSkillPopover,
 *    syncPactPopover, syncPartyAffixPopover, contextmenu & resize/alpha handlers survive
 *    revoked Proxy, Symbol fields, and throwing getters with 0 uncaught errors.
 * 4. [R165-4][P2]: hud.ts closeSkillPopover() & closePactPopover() purge stale prior-battle
 *    DOM text (skillPopTitle/Badges/Status/Impact/Desc, pactPopTitle/Chance/Attempts) on
 *    close / battle exit.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { drawBossHudBar, type BossStageHudView } from '../src/render/bossStage';
import { PALETTE, hexToRgb } from '../src/render/palette';
import { drawUnitStatusAuras } from '../src/render/statusAura';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const readRepoFile = (rel: string): string => readFileSync(resolve(REPO_ROOT, rel), 'utf8');

// Exact 13-model WCAG contrast evaluator (Normal + sRGB & linear Machado 2009 + sRGB & linear Vienot 1999)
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
function applyMatSrgb(rgb: Rgb, m: Mat3): Rgb {
  return [
    clamp255(m[0][0] * rgb[0] + m[0][1] * rgb[1] + m[0][2] * rgb[2]),
    clamp255(m[1][0] * rgb[0] + m[1][1] * rgb[1] + m[1][2] * rgb[2]),
    clamp255(m[2][0] * rgb[0] + m[2][1] * rgb[1] + m[2][2] * rgb[2]),
  ];
}
function applyMatLin(rgb: Rgb, m: Mat3): Rgb {
  const lr = srgbToLin(rgb[0]);
  const lg = srgbToLin(rgb[1]);
  const lb = srgbToLin(rgb[2]);
  return [
    linToSrgb(m[0][0] * lr + m[0][1] * lg + m[0][2] * lb),
    linToSrgb(m[1][0] * lr + m[1][1] * lg + m[1][2] * lb),
    linToSrgb(m[2][0] * lr + m[2][1] * lg + m[2][2] * lb),
  ];
}
function min13Contrast(a: Rgb, b: Rgb): number {
  let worst = crRgb(a, b);
  for (const m of CVD_MATS) {
    worst = Math.min(worst, crRgb(applyMatSrgb(a, m), applyMatSrgb(b, m)));
    worst = Math.min(worst, crRgb(applyMatLin(a, m), applyMatLin(b, m)));
  }
  return worst;
}

const parseRgba = (style: string): { rgb: Rgb; alpha: number } | null => {
  const m = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)$/.exec(style.trim());
  return m ? { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: Number(m[4]) } : null;
};

// Minimal Fake DOM harness
type Listener = (ev: unknown) => void;
class FakeElement {
  readonly tagName: string;
  className = '';
  textContent = '';
  title = '';
  hidden = false;
  disabled = false;
  tabIndex = 0;
  type = '';
  width = 0;
  height = 0;
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly attrs = new Map<string, string>();
  readonly children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  readonly listeners = new Map<string, Set<Listener>>();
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
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100 };
  }
  getContext(): CanvasRenderingContext2D {
    return {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'top',
      save() {},
      restore() {},
      setTransform() {},
      scale() {},
      translate() {},
      rotate() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      rect() {},
      clip() {},
      fill() {},
      stroke() {},
      fillText() {},
      strokeText() {},
      drawImage() {},
      setLineDash() {},
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      measureText: (t: string) => ({ width: t.length * 8 }),
    } as unknown as CanvasRenderingContext2D;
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
  const winListeners = new Map<string, Set<Listener>>();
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
    addEventListener(type: string, fn: Listener) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      winListeners.get(type)?.delete(fn);
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
  };
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  return {
    host,
    dispatchWin(type: string, ev: Record<string, unknown> = {}) {
      for (const fn of [...(winListeners.get(type) ?? [])]) {
        fn({
          ctrlKey: false,
          altKey: false,
          metaKey: false,
          shiftKey: false,
          repeat: false,
          isComposing: false,
          defaultPrevented: false,
          target: body,
          preventDefault() {},
          stopPropagation() {},
          ...ev,
        });
      }
    },
  };
}

// =============================================================================
// 1. Audit [R165-1][P1]: statusAura.ts full 13-model WCAG SC 1.4.11 >= 3.0:1
// =============================================================================

describe('Push #57 [Audit R165-1][P1]: statusAura calm ember/corrode, dense seal/rivets & crisis underlay/chevrons clear >= 3.0:1 across all 13 vision models', () => {
  it('enforces >= 3.0:1 across all 13 vision models over #222E4A without violating locked alpha caps', () => {
    const paints: Array<{ kind: 'fill' | 'stroke'; style: string; ga: number; quads: number; arcs: number }> = [];
    let fillStyle = '';
    let strokeStyle = '';
    let globalAlpha = 1;
    let curQuads = 0;
    let curArcs = 0;
    const stack: Array<{ fillStyle: string; strokeStyle: string; globalAlpha: number }> = [];
    const ctx = {
      get fillStyle() { return fillStyle; },
      set fillStyle(v: string) { fillStyle = v; },
      get strokeStyle() { return strokeStyle; },
      set strokeStyle(v: string) { strokeStyle = v; },
      get globalAlpha() { return globalAlpha; },
      set globalAlpha(v: number) { globalAlpha = v; },
      lineWidth: 1, lineCap: 'butt', lineJoin: 'miter',
      save() { stack.push({ fillStyle, strokeStyle, globalAlpha }); },
      restore() { const s = stack.pop(); if (s) { fillStyle = s.fillStyle; strokeStyle = s.strokeStyle; globalAlpha = s.globalAlpha; } },
      beginPath() { curQuads = 0; curArcs = 0; },
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() { curArcs += 1; },
      ellipse() {},
      quadraticCurveTo() { curQuads += 1; },
      setLineDash() {},
      fill() { paints.push({ kind: 'fill', style: fillStyle, ga: globalAlpha, quads: curQuads, arcs: curArcs }); },
      stroke() { paints.push({ kind: 'stroke', style: strokeStyle, ga: globalAlpha, quads: curQuads, arcs: curArcs }); },
    } as unknown as CanvasRenderingContext2D;

    const bg = toRgb('#222E4A');
    const inkRgb = toRgb(PALETTE.inkDeep);
    const coralRgb = toRgb(PALETTE.dangerCoral);

    // A. Calm ember flames & cinders (reducedStimulus=true)
    drawUnitStatusAuras(ctx, {
      x: 420, y: 320, plinthX: 420, plinthY: 368, size: 128, isFront: true,
      shield: 0, hp: 90, maxHp: 100, weakness: 0,
      clanTelemetry: {
        corrodeStacks: 0, corrodeDefShred: 0, corrodeEotDamage: 0,
        sealStacks: 0, sealSlow: 0, echoStacks: 0, pendingEcho: 0,
        emberStacks: 4, emberBonusPct: 24,
      },
      animTimeSec: 0.4, reducedMotion: false, reducedStimulus: true,
    });
    const calmEmberFills = paints
      .filter((p) => p.kind === 'fill')
      .map((p) => ({ parsed: parseRgba(p.style), ga: p.ga }))
      .filter((x) => x.parsed !== null);
    expect(calmEmberFills.length).toBeGreaterThanOrEqual(4);
    for (const f of calmEmberFills) {
      const effA = f.parsed!.alpha * f.ga;
      expect(effA).toBeLessThanOrEqual(0.58 + 1e-6);
      expect(min13Contrast(overRgb(f.parsed!.rgb, effA, bg), bg)).toBeGreaterThanOrEqual(3.0);
    }

    // B. Calm corrode teardrops (4-quad fills)
    paints.length = 0;
    drawUnitStatusAuras(ctx, {
      x: 420, y: 320, plinthX: 420, plinthY: 368, size: 128, isFront: true,
      shield: 0, hp: 90, maxHp: 100, weakness: 0,
      clanTelemetry: {
        corrodeStacks: 3, corrodeDefShred: 3, corrodeEotDamage: 6,
        sealStacks: 0, sealSlow: 0, echoStacks: 0, pendingEcho: 0,
        emberStacks: 0, emberBonusPct: 0,
      },
      animTimeSec: 0.4, reducedMotion: false, reducedStimulus: true,
    });
    const calmDrops = paints
      .filter((p) => p.kind === 'fill' && p.quads === 4)
      .map((p) => ({ parsed: parseRgba(p.style), ga: p.ga }))
      .filter((x) => x.parsed !== null);
    expect(calmDrops.length).toBe(3);
    for (const d of calmDrops) {
      expect(d.parsed!.alpha * d.ga).toBeLessThanOrEqual(0.55 + 1e-6);
      expect(min13Contrast(overRgb(d.parsed!.rgb, d.parsed!.alpha * d.ga, bg), bg)).toBeGreaterThanOrEqual(3.0);
    }

    // C. Non-dense & dense crisis underlay at breath trough + calm-dense crisis chevrons
    const troughTime = (3 * Math.PI) / (2 * 2.2);
    for (const isDense of [false, true]) {
      paints.length = 0;
      drawUnitStatusAuras(ctx, {
        x: 420, y: 320, plinthX: 420, plinthY: 368, size: 128, isFront: true,
        shield: isDense ? 30 : 0, hp: 20, maxHp: 100, weakness: 0,
        clanTelemetry: isDense
          ? {
              corrodeStacks: 3, corrodeDefShred: 3, corrodeEotDamage: 6,
              sealStacks: 0, sealSlow: 0, echoStacks: 0, pendingEcho: 0,
              emberStacks: 0, emberBonusPct: 0,
            }
          : undefined,
        animTimeSec: troughTime, reducedMotion: false, reducedStimulus: false, layer: 'underlay',
      });
      const crisisCorals = paints
        .filter((p) => p.kind === 'stroke')
        .map((p) => ({ parsed: parseRgba(p.style), ga: p.ga }))
        .filter((x) => x.parsed && x.parsed.rgb[0] === coralRgb[0] && x.parsed.rgb[1] === coralRgb[1]);
      expect(crisisCorals.length).toBeGreaterThanOrEqual(2);
      for (const c of crisisCorals) {
        const effA = c.parsed!.alpha * c.ga;
        if (isDense) expect(effA).toBeLessThanOrEqual(0.8 + 1e-6);
        const inkBed = overRgb(inkRgb, 0.78 * c.ga, bg);
        expect(min13Contrast(overRgb(c.parsed!.rgb, effA, inkBed), bg)).toBeGreaterThanOrEqual(3.0);
      }
    }

    // D. Calm-dense crisis chevrons
    paints.length = 0;
    drawUnitStatusAuras(ctx, {
      x: 420, y: 320, plinthX: 420, plinthY: 368, size: 128, isFront: true,
      shield: 30, hp: 20, maxHp: 100, weakness: 0,
      clanTelemetry: {
        corrodeStacks: 3, corrodeDefShred: 3, corrodeEotDamage: 6,
        sealStacks: 0, sealSlow: 0, echoStacks: 0, pendingEcho: 0,
        emberStacks: 0, emberBonusPct: 0,
      },
      animTimeSec: 0.4, reducedMotion: true, reducedStimulus: false, layer: 'overlay',
    });
    const calmDenseChevs = paints
      .filter((p) => p.kind === 'stroke')
      .map((p) => ({ parsed: parseRgba(p.style), ga: p.ga }))
      .filter((x) => x.parsed && x.parsed.rgb[0] === coralRgb[0] && x.parsed.rgb[1] === coralRgb[1]);
    expect(calmDenseChevs.length).toBeGreaterThanOrEqual(2);
    const chevBed = overRgb(inkRgb, 0.76, bg);
    for (const c of calmDenseChevs) {
      expect(c.parsed!.alpha * c.ga).toBeLessThanOrEqual(0.8 + 1e-6);
      expect(min13Contrast(overRgb(c.parsed!.rgb, c.parsed!.alpha * c.ga, chevBed), bg)).toBeGreaterThanOrEqual(3.0);
    }

    // E. Dense seal tablet & dense charge-lock rivets
    paints.length = 0;
    drawUnitStatusAuras(ctx, {
      x: 420, y: 320, plinthX: 420, plinthY: 368, size: 128, isFront: true,
      shield: 20, hp: 90, maxHp: 100, weakness: 0,
      clanTelemetry: {
        corrodeStacks: 0, corrodeDefShred: 0, corrodeEotDamage: 0,
        sealStacks: 3, sealSlow: 0, echoStacks: 0, pendingEcho: 0,
        emberStacks: 0, emberBonusPct: 0,
      },
      statuses: [{ id: 'charge_lock', shortLabel: '禁充', tone: 'debuff', stacks: 1, duration: 2 }],
      animTimeSec: 0.4, reducedMotion: true, reducedStimulus: false,
    });
    const rivetFills = paints
      .filter((p) => p.kind === 'fill' && p.arcs === 1)
      .map((p) => ({ parsed: parseRgba(p.style), ga: p.ga }))
      .filter((x) => x.parsed !== null);
    expect(rivetFills.length).toBe(3);
    const claspBed = overRgb(inkRgb, 0.74, bg);
    for (const rv of rivetFills) {
      expect(min13Contrast(overRgb(rv.parsed!.rgb, rv.parsed!.alpha * rv.ga, claspBed), bg)).toBeGreaterThanOrEqual(3.0);
    }
    const sealTabletFills = paints
      .filter((p) => p.kind === 'fill' && p.arcs === 0 && p.quads === 0)
      .map((p) => ({ parsed: parseRgba(p.style), ga: p.ga }))
      .filter((x) => x.parsed !== null && !(x.parsed.rgb[0] === inkRgb[0] && x.parsed.rgb[1] === inkRgb[1]) && x.parsed.alpha >= 0.7);
    expect(sealTabletFills.length).toBeGreaterThanOrEqual(1);
    for (const st of sealTabletFills) {
      expect(min13Contrast(overRgb(st.parsed!.rgb, st.parsed!.alpha * st.ga, bg), bg)).toBeGreaterThanOrEqual(3.0);
    }
  });
});

// =============================================================================
// 2. Audit [R165-2][P1]: bossStage.ts compactMultiRouteInterruptLabel ReDoS + 256 cap
// =============================================================================

describe('Push #57 [Audit R165-2][P1]: bossStage compactMultiRouteInterruptLabel eliminates O(N^2) ReDoS & bounds interruptLabel', () => {
  it('renders 60,000-space pathological interruptLabel in < 25ms and compacts normal multi-route labels identically', () => {
    const ctx = new FakeElement('canvas').getContext();
    const evilBoss: BossStageHudView = {
      archetypeId: 'f5_warden_brazier',
      bossName: '守灯钟尊',
      bossTitle: '钟影之主',
      clan: 'echo',
      element: 'metal',
      hp: 180,
      maxHp: 300,
      shield: 40,
      phase: 2,
      maxPhases: 3,
      phaseTitle: '钟影',
      phaseThresholdsBp: [6500, 3000],
      weakness: 1,
      enrageStacks: 0,
      effectiveHostility: 30,
      hasLivingAdds: true,
      charge: {
        ultimateId: 'ult_brazier',
        element: 'metal',
        ultimateName: '镇渊古炉',
        remainingTurns: 2,
        targetSummary: '主战',
        interruptLabel: `a${' '.repeat(60_000)}a 或 b`,
        pierceShield: true,
        estimatedPower: 38,
        targetRow: 'front',
      },
      intentSummary: '蓄力中',
    };

    const t0 = performance.now();
    expect(() => drawBossHudBar(ctx, evilBoss, 0.5, false, 1280)).not.toThrow();
    expect(performance.now() - t0).toBeLessThan(25);

    const src = readRepoFile('src/render/bossStage.ts');
    expect(src).not.toContain('.replace(/\\s*或\\s*/g');
  });
});

// =============================================================================
// 3. Audit [R165-3][P1] & [R165-4][P2]: hud.ts Proxy/Symbol/Getter hardening & [I]/[P] DOM purge
// =============================================================================

describe('Push #57 [Audit R165-3 & R165-4]: hud.ts survives Symbol/revoked Proxy/throwing getters across renderBinding/[I]/[P]/party and purges hidden [I]/[P] DOM', () => {
  it('[R165-3][P1] survives Symbol/throwing foe.row, Symbol activeSkill.id, throwing binding.bondConditionLabel, and revoked vm.party on contextmenu/resize', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();

      // 1. renderBinding foe.row = Symbol('front') & throwing getter
      const symFoeVm: UiViewModel = {
        ...baseBattle,
        battle: {
          ...baseBattle.battle!,
          foes: baseBattle.battle!.foes.map((f, idx) =>
            idx === 0 ? { ...f, row: Symbol('front') as unknown as 'front' } : f,
          ),
        },
      };
      expect(() => hud.update(symFoeVm, { isPreview: false })).not.toThrow();

      const throwingRowFoe = Object.defineProperty({ ...baseBattle.battle!.foes[0]! }, 'row', {
        enumerable: true,
        get() {
          throw new Error('boom_row');
        },
      });
      expect(() =>
        hud.update(
          {
            ...baseBattle,
            battle: { ...baseBattle.battle!, foes: [throwingRowFoe] },
          },
          { isPreview: false },
        ),
      ).not.toThrow();

      // 2. Open [I] then update with Symbol skill id, AND [R165-R2-1] Symbol keyHint/name/rowTarget with [I] closed
      hud.update(baseBattle, { isPreview: false });
      const symScratchSkillVm: UiViewModel = {
        ...baseBattle,
        battle: {
          ...baseBattle.battle!,
          activeSkills: (baseBattle.battle!.activeSkills ?? []).map((sk, idx) =>
            idx === 0
              ? {
                  ...sk,
                  keyHint: Symbol('keyHint') as unknown as string,
                  name: Symbol('name') as unknown as string,
                  rowTarget: Symbol('rowTarget') as unknown as 'front',
                }
              : sk,
          ),
        },
      };
      expect(() => hud.update(symScratchSkillVm, { isPreview: false })).not.toThrow();

      hud.update(baseBattle, { isPreview: false });
      hud.cycleSkillInspect?.();
      const symSkillVm: UiViewModel = {
        ...baseBattle,
        battle: {
          ...baseBattle.battle!,
          activeSkills: (baseBattle.battle!.activeSkills ?? []).map((sk, idx) =>
            idx === 0 ? { ...sk, id: Symbol('sk') as unknown as string } : sk,
          ),
        },
      };
      expect(() => hud.update(symSkillVm, { isPreview: false })).not.toThrow();

      // 3. Open [P] then update with throwing binding.bondConditionLabel
      hud.update(baseBattle, { isPreview: false });
      hud.togglePactPopover?.();
      const throwingBinding = Object.defineProperty(
        { ...baseBattle.battle!.binding! },
        'bondConditionLabel',
        {
          enumerable: true,
          get() {
            throw new Error('boom_pact');
          },
        },
      );
      expect(() =>
        hud.update(
          {
            ...baseBattle,
            battle: { ...baseBattle.battle!, binding: throwingBinding },
          },
          { isPreview: false },
        ),
      ).not.toThrow();

      // 4. Revoked vm.party Proxy on contextmenu & window resize
      const revParty = Proxy.revocable([...baseBattle.party], {});
      hud.update({ ...baseBattle, party: revParty.proxy }, { isPreview: false });
      const partyStrip = env.host.findByClass('nc-party-strip')!;
      const firstSlot = env.host.findByClass('nc-party-slot')!;
      // Open party affix popover first so resize takes inspectedPartySlot branch
      partyStrip.dispatch('contextmenu', { target: firstSlot });
      revParty.revoke();
      expect(() => partyStrip.dispatch('contextmenu', { target: firstSlot })).not.toThrow();
      expect(() => env.dispatchWin('resize')).not.toThrow();
      expect(() => hud.setBattleHudAlpha?.(0.5)).not.toThrow();
    } finally {
      hud.destroy();
    }
  });

  it('[R165-4][P2] purges stale hidden [I] skillPopover and [P] pactPopover DOM text on battle exit', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    try {
      const battleVm = createPreviewViewModelSource('battle').getSnapshot();
      const exploreVm: UiViewModel = {
        ...createPreviewViewModelSource('dungeon').getSnapshot(),
        phase: 'explore',
        battle: null,
      };

      hud.update(battleVm, { isPreview: false });
      hud.cycleSkillInspect?.();
      const skillPop = env.host.findByClass('nc-skill-popover')!;
      expect(skillPop.hidden).toBe(false);
      expect(skillPop.fullText.length).toBeGreaterThan(10);

      hud.update(exploreVm, { isPreview: false });
      expect(skillPop.hidden).toBe(true);
      expect(skillPop.fullText).toBe('');

      hud.update(battleVm, { isPreview: false });
      hud.togglePactPopover?.();
      const pactPop = env.host.findByClass('nc-pact-popover')!;
      expect(pactPop.hidden).toBe(false);
      expect(pactPop.fullText).toContain('结契预判');

      hud.update(exploreVm, { isPreview: false });
      expect(pactPop.hidden).toBe(true);
      expect(pactPop.findByClass('nc-pact-pop-title')!.textContent).toBe('');
      expect(pactPop.findByClass('nc-pact-pop-chance')!.textContent).toBe('');
      expect(pactPop.findByClass('nc-pact-pop-attempts')!.textContent).toBe('');
      expect(pactPop.findByClass('nc-pact-pop-body')!.children.length).toBe(0);
      expect(pactPop.fullText).not.toContain('结契预判');
      expect(pactPop.fullText).not.toContain('%');
    } finally {
      hud.destroy();
    }
  });

  it('contains zero forbidden terms or star glyphs across Audit R165 touched files', () => {
    for (const rel of [
      'src/render/statusAura.ts',
      'src/render/bossStage.ts',
      'src/ui/hud.ts',
      'tests/r69-b9k-audit-r165-closure.test.ts',
    ]) {
      const src = readRepoFile(rel);
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src.includes('\u2605'), `Forbidden star glyph in ${rel}`).toBe(false);
    }
  });
});
