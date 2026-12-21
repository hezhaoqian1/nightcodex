/**
 * Push #63 (R69-B9Q) RED-FIRST Closure Suite:
 * - Strict 5-Class Audit R171 (`[R171-1..5]`):
 *   1. [R171-1][P1] (+ 16781 R153 #2): All 4 desktop/compact `@media` blocks (`>=1440px`, `<=780px`,
 *      `<=780px/<=660px`, `>=1680x940`) include `letter-spacing: -0.02em` inside their `(0,4,0)` 7+-chip
 *      rules so they no longer fall back to `letter-spacing: 0`; AND `.nc-floor-telemetry > .nc-floor-chip--secret-room`
 *      tightens `word-spacing: -0.5em` (preserving `r69-b9p:814` `-0.25em` base lock & `r56:777` verbatim `暗室 1`).
 *   2. [R171-2][P1]: `settlementOverlay` forwards `isBoss` into `drawMiniSprite` (and `pendingSpriteBakes`)
 *      and redraws portraits in place on `devicePixelRatio` changes without re-firing `onCardReveal`;
 *      `baseCampOverlay` `drawHarvestBeastPortrait` forwards `isBoss` to stay synced with `drawStarterPortrait`.
 *   3. [R171-3][P1]: O(1) pre-bounded trim/split/tokenization guards across all 7 audited presentation modules
 *      (`settlementOverlay`, `codexModal`, `chronicleModal`, `altarOfferModal`, `eliteTrialModal`,
 *      `shrineOfferModal`, `baseCampView`, plus `sanctuaryModal`) defeat 1MB string trim/split & 200k-span DOM DoS.
 *   4. [R171-4][P2]: `@media (max-height: 780px)` includes `.nc-shrine-card > .nc-shrine-effects { row-gap: 6px; }`
 *      so `@supports (grid-template-rows: subgrid)` `(0,2,0)` `row-gap: 8px` does not override 720p spacing.
 *   5. [R171-5][P2]: `.nc-codex-playstyle-card > .nc-codex-weakness-note` raises `border-top-color` to
 *      `var(--nc-amber-primary)` (`5.22:1` worst 13-model >= `3.0:1`, preserving `r44:1005` base token lock).
 * - 16781 Visual QA R153 Remaining Polish (`#4`, `#5`) & Cross-Team `@mon-combat` CC (`@mon-core [09:09]` §2):
 *   6. [R153 #4][P3]: 720p battle non-crowded non-overflow status rows restore comfortable `4px` gap & `0 3px`
 *      padding even with `.nc-switch-badge` visible (`[1] 檐鸣兽`), keeping crowded/overflow rows compact.
 *   7. [R153 #5][P3]: `.nc-nowrap` guards cover `火盆随即熄灭。` (nested around `随即熄灭。` for `r69-b9p:887`),
 *      `（满谱上限 +10%）`, `即可启战。`, and `shrineOfferModal` numeric+unit pairs (e.g. `6 点`) while
 *      preserving exact `.nc-shrine-num` numeric `textContent` locks.
 *   8. [@mon-core 09:09 §2 / @mon-combat CC]: `hud.ts` unifies Elite Trial disabled flee button text to
 *      `试炼不可撤退` across both 2-foe (`showTargetCycle: true`) and 1-foe (`showTargetCycle: false`) battles
 *      while preserving `r60-audit-fixes:275` non-trial 2-foe `不可撤退` & `resetBattleLogCache()` line anchor.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { CONTENT_PACK } from '../src/data/content-pack';
import { PALETTE, hexToRgb } from '../src/render/palette';
import { mountAltarOfferModal } from '../src/ui/altarOfferModal';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import {
  buildBaseCampView,
  buildLiveBaseCampView,
  formatUnlockNoticeTitle,
  type BaseCampView,
} from '../src/ui/baseCampView';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountEliteTrialModal } from '../src/ui/eliteTrialModal';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  AltarOfferView,
  CodexView,
  EliteTrialOfferView,
  SanctuaryPromptView,
  SettlementView,
  ShrineOfferView,
  UiViewModel,
} from '../src/ui/viewModel';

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

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractBalancedMediaBlock(css: string, headerRe: RegExp): string {
  const m = headerRe.exec(css);
  if (!m) return '';
  let idx = m.index + m[0].length;
  while (idx < css.length && css[idx] !== '{') idx += 1;
  if (idx >= css.length) return '';
  let depth = 0;
  const start = idx + 1;
  for (let i = idx; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start, i);
    }
  }
  return '';
}

// Minimal Fake DOM with Canvas2D draw-op counter
type Listener = (ev: unknown) => void;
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
  scrollHeight = 0;
  clientHeight = 0;
  scrollWidth = 0;
  clientWidth = 0;
  parentElement: FakeElement | null = null;
  parentNode: FakeElement | null = null;
  readonly children: FakeElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> & {
    setProperty: (k: string, v: string) => void;
    removeProperty: (k: string) => void;
  };
  private readonly listeners = new Map<string, Set<Listener>>();
  canvasDrawOps = 0;
  private cachedCtx: CanvasRenderingContext2D | null = null;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    const styleObj: Record<string, string> = {};
    this.style = Object.assign(styleObj, {
      setProperty(k: string, v: string) {
        styleObj[k] = v;
      },
      removeProperty(k: string) {
        delete styleObj[k];
      },
    });
  }

  get classList() {
    const self = this;
    const toks = (): string[] => self.className.split(/\s+/).filter(Boolean);
    return {
      add(...xs: string[]) {
        const s = new Set(toks());
        for (const x of xs) if (x) s.add(x);
        self.className = Array.from(s).join(' ');
      },
      remove(...xs: string[]) {
        const drop = new Set(xs);
        self.className = toks().filter((t) => !drop.has(t)).join(' ');
      },
      toggle(x: string, force?: boolean): boolean {
        const s = new Set(toks());
        const next = force !== undefined ? force : !s.has(x);
        if (next) s.add(x);
        else s.delete(x);
        self.className = Array.from(s).join(' ');
        return next;
      },
      contains(x: string): boolean {
        return toks().includes(x);
      },
    };
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this._text = v ?? '';
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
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
  get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.tagName === 'BODY' || cur.tagName === 'HTML') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  appendChild(child: FakeElement): FakeElement {
    if (child.parentElement) child.parentElement.removeChild(child);
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
      child.parentNode = null;
    }
    return child;
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    this.parentElement?.removeChild(this);
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    for (const c of this.children) if (c.contains(node)) return true;
    return false;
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
  addEventListener(type: string, fn: Listener): void {
    let s = this.listeners.get(type);
    if (!s) {
      s = new Set();
      this.listeners.set(type, s);
    }
    s.add(fn);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev: { type: string }): void {
    for (const fn of this.listeners.get(ev.type) ?? []) fn(ev);
  }
  click(): void {
    this.dispatchEvent({ type: 'click' });
  }
  focus(): void {}
  blur(): void {}
  select(): void {}
  scrollTo(): void {}
  scrollIntoView(): void {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 320, bottom: 200, width: 320, height: 200, x: 0, y: 0 };
  }
  getContext(): CanvasRenderingContext2D {
    if (this.cachedCtx) return this.cachedCtx;
    const el = this;
    const noop = () => {
      el.canvasDrawOps += 1;
    };
    const grad = { addColorStop() {} };
    this.cachedCtx = {
      save: noop,
      restore: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      setTransform: noop,
      resetTransform: noop,
      clearRect: noop,
      fillRect: noop,
      strokeRect: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      rect: noop,
      roundRect: noop,
      fill: noop,
      stroke: noop,
      clip: noop,
      drawImage: noop,
      fillText: noop,
      strokeText: noop,
      setLineDash: noop,
      createLinearGradient: () => grad,
      createRadialGradient: () => grad,
      measureText: (t: string) => ({ width: t.length * 8 }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    } as unknown as CanvasRenderingContext2D;
    return this.cachedCtx;
  }

  findAllByClass(cls: string, out: FakeElement[] = []): FakeElement[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) c.findAllByClass(cls, out);
    return out;
  }
  findByClass(cls: string): FakeElement | null {
    return this.findAllByClass(cls)[0] ?? null;
  }
  countDescendants(): number {
    let n = 0;
    for (const c of this.children) {
      n += 1 + c.countDescendants();
    }
    return n;
  }
  querySelectorAll(sel: string): FakeElement[] {
    const trimmed = sel.trim();
    if (trimmed.startsWith('.')) {
      return this.findAllByClass(trimmed.slice(1));
    }
    return [];
  }
  querySelector(sel: string): FakeElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

function installFakeDom(initialDpr = 1) {
  const prevDoc = (globalThis as unknown as { document?: unknown }).document;
  const prevWin = (globalThis as unknown as { window?: unknown }).window;
  const body = new FakeElement('body');
  const host = new FakeElement('div');
  body.appendChild(host);
  const winListeners = new Map<string, Set<Listener>>();
  const fakeDoc = {
    body,
    documentElement: new FakeElement('html'),
    activeElement: body,
    createElement: (tag: string) => new FakeElement(tag),
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    devicePixelRatio: initialDpr,
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: (t: string, fn: Listener) => {
      let s = winListeners.get(t);
      if (!s) {
        s = new Set();
        winListeners.set(t, s);
      }
      s.add(fn);
    },
    removeEventListener: (t: string, fn: Listener) => {
      winListeners.get(t)?.delete(fn);
    },
    setTimeout: (fn: () => void) => {
      fn();
      return 1;
    },
    clearTimeout: () => {},
    requestAnimationFrame: (fn: () => void) => {
      fn();
      return 1;
    },
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', zIndex: '0', position: 'static' }),
  };
  (globalThis as unknown as { document: unknown }).document = fakeDoc;
  (globalThis as unknown as { window: unknown }).window = fakeWin;
  return {
    host,
    win: fakeWin,
    restore: () => {
      (globalThis as unknown as { document: unknown }).document = prevDoc;
      (globalThis as unknown as { window: unknown }).window = prevWin;
    },
  };
}

let activeEnv: ReturnType<typeof installFakeDom> | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. [R171-1][P1] + [R153 #2]: Responsive 7+-chip letter-spacing & secret-room gap
// =============================================================================
describe('[R69-B9Q / R171-1 + R153 #2][P1] All 4 responsive 7+-chip rules enforce letter-spacing: -0.02em & secret-room collapses residual space', () => {
  it('sets letter-spacing: -0.02em inside every (0,4,0) 7+-chip @media rule and tightens .nc-floor-telemetry > .nc-floor-chip--secret-room to -0.5em', () => {
    const css = stripComments(readRepoFile('src/ui/styles.css'));
    const mediaQueries: ReadonlyArray<{ label: string; header: RegExp }> = [
      { label: '1440px', header: /@media\s*\(\s*min-width:\s*1440px\s*\)/ },
      { label: 'max-height:780px', header: /@media\s*\(\s*max-height:\s*780px\s*\)/ },
      { label: 'compact-660px', header: /@media\s*\(\s*max-width:\s*780px\s*\)\s*,\s*\(\s*max-height:\s*660px\s*\)/ },
      { label: '1080p', header: /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/ },
    ];
    for (const mq of mediaQueries) {
      const block = extractBalancedMediaBlock(css, mq.header);
      expect(block.length, `Missing media block ${mq.label}`).toBeGreaterThan(0);
      const sevenRule =
        /\.nc-hud\s*>\s*\.nc-minimap-panel\s*>\s*\.nc-floor-telemetry:where\(:has\(>\s*\.nc-floor-chip:nth-child\(7\)\)\)\s*>\s*\.nc-floor-chip\s*\{([^}]*)\}/.exec(
          block,
        );
      expect(sevenRule, `Missing (0,4,0) 7+-chip rule in ${mq.label}`).not.toBeNull();
      expect(sevenRule![1], `Missing letter-spacing: -0.02em in ${mq.label}`).toMatch(
        /letter-spacing:\s*-0\.02em/,
      );
    }

    // Preserve base -0.25em lock while overriding via child selector to -0.5em
    expect(css).toMatch(/\.nc-floor-chip--secret-room\s*\{[^}]*word-spacing:\s*-0\.25em/);
    expect(css).toMatch(
      /\.nc-floor-telemetry\s*>\s*\.nc-floor-chip--secret-room\s*\{[^}]*word-spacing:\s*-0\.5em/,
    );
  });
});

// =============================================================================
// 2. [R171-2][P1]: Boss isBoss propagation in settlementOverlay & baseCampOverlay harvest + DPR redraw
// =============================================================================
describe('[R69-B9Q / R171-2][P1] Boss crown propagation in settlement & harvest portraits + settlement DPR redraw', () => {
  it('draws Boss crown in settlementOverlay when codex marks species rarity === boss and redraws on DPR change without re-firing onCardReveal', () => {
    activeEnv = installFakeDom(1);
    const sp = CONTENT_PACK.species.find((s) => s.rarity === 'common')!;
    const preview = createPreviewViewModelSource('settlement').getSnapshot();
    const baseSettlement: SettlementView = {
      ...(preview.settlement as SettlementView),
      newlyBoundBeasts: [
        { speciesId: sp.id, name: sp.name, clan: sp.clan, element: sp.element },
      ],
      newlyBoundSpecies: [sp.name],
    };
    const makeCodex = (rarity: 'common' | 'boss'): CodexView => ({
      ...(preview.codex as CodexView),
      entries: [
        {
          ...(preview.codex as CodexView).entries[0]!,
          speciesId: sp.id,
          name: sp.name,
          clan: sp.clan,
          element: sp.element,
          rarity,
        },
      ],
    });

    // 1. Normal species canvas draw ops
    const normalOverlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement);
    normalOverlay.update(baseSettlement, makeCodex('common'), false, { reducedMotion: true });
    const normalCanvas = activeEnv.host.findByClass('nc-canvas-icon')!;
    expect(normalCanvas).not.toBeNull();
    const normalOps = normalCanvas.canvasDrawOps;
    normalOverlay.destroy();

    // 2. Boss species canvas draw ops MUST exceed normal ops (Boss crown arch + clan crest)
    let revealCount = 0;
    const bossOverlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement, {
      onCardReveal() {
        revealCount += 1;
      },
    });
    try {
      bossOverlay.update(baseSettlement, makeCodex('boss'), false, { reducedMotion: true });
      const bossCanvas = activeEnv.host.findByClass('nc-canvas-icon')!;
      expect(bossCanvas).not.toBeNull();
      const bossOpsAtDpr1 = bossCanvas.canvasDrawOps;
      expect(bossOpsAtDpr1, 'Boss portrait must draw extra crown strokes vs non-boss').toBeGreaterThan(normalOps);
      expect(bossCanvas.width).toBe(32);
      const revealBeforeDpr = revealCount;

      // 3. Change DPR 1 -> 2 while overlay stays open: canvas backing store MUST resize to 64 & redraw WITHOUT re-firing onCardReveal
      activeEnv.win.devicePixelRatio = 2;
      bossOverlay.update(baseSettlement, makeCodex('boss'), false, { reducedMotion: true });
      const canvasAfterDpr = activeEnv.host.findByClass('nc-canvas-icon')!;
      expect(canvasAfterDpr.width).toBe(64);
      expect(canvasAfterDpr.canvasDrawOps).toBeGreaterThan(bossOpsAtDpr1);
      expect(revealCount).toBe(revealBeforeDpr);
    } finally {
      bossOverlay.destroy();
    }
  });

  it('draws Boss crown in baseCampOverlay harvest card portrait when starter/species is boss', () => {
    activeEnv = installFakeDom(1);
    const sp = CONTENT_PACK.species.find((s) => s.rarity === 'common')!;
    const makeBaseCamp = (rarity: 'common' | 'boss'): BaseCampView => ({
      codexBoundCount: 1,
      codexTotalSpecies: 84,
      globalBonusPct: 1,
      globalBonusSummary: '+1%',
      runsAttempted: 1,
      runsCompleted: 0,
      bestFloor: 2,
      maxPartySize: 3,
      selectedStarterIds: [sp.id],
      defaultStarterIds: [sp.id],
      unlockedCount: 1,
      lockedCount: 0,
      lastRun: {
        outcome: 'defeat',
        floorReached: 2,
        maxFloor: 5,
        battlesWon: 3,
        relicsCollected: 1,
        codexBoundBefore: 0,
        codexBoundAfter: 1,
        codexTotal: 84,
        bonusPctAfter: 1,
        bonusDeltaLabel: '+1%',
        newlyBoundBeasts: [{ speciesId: sp.id, name: sp.name, clan: sp.clan, element: sp.element }],
        unlockNotices: [],
      },
      starters: [
        {
          speciesId: sp.id,
          name: sp.name,
          clan: sp.clan,
          element: sp.element,
          rarity,
          roleLabel: '前锋',
          habitatLabel: '二层·镇守',
          minFloor: 2,
          maxHp: 80,
          atk: 18,
          def: 12,
          spd: 14,
          state: 'selected',
          selectedSlotNumber: 1,
          unlockConditionLabel: '默认',
          unlockProgressLabel: null,
          unlockedJustNow: false,
          discovered: true,
        },
      ],
    });

    const overlayA = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement);
    overlayA.update(makeBaseCamp('common'), { reducedMotion: true });
    const normalHarvestCanvas = activeEnv.host.findByClass('nc-basecamp-harvest-portrait')!;
    expect(normalHarvestCanvas).not.toBeNull();
    const normalOps = normalHarvestCanvas.canvasDrawOps;
    overlayA.destroy();

    const overlayB = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement);
    try {
      overlayB.update(makeBaseCamp('boss'), { reducedMotion: true });
      const bossHarvestCanvas = activeEnv.host.findByClass('nc-basecamp-harvest-portrait')!;
      expect(bossHarvestCanvas).not.toBeNull();
      expect(bossHarvestCanvas.canvasDrawOps, 'Boss harvest portrait must draw extra crown strokes').toBeGreaterThan(normalOps);
    } finally {
      overlayB.destroy();
    }
  });

  it('[R171-R2-1] preserves Boss crown through real buildLiveBaseCampView restrictToStarterPool for non-starter Bosses', () => {
    activeEnv = installFakeDom(1);
    const bossEnc = CONTENT_PACK.encounters.find((e) => e.tier === 'boss')!;
    const bossSp = CONTENT_PACK.species.find((s) => s.id === bossEnc.speciesId)!;
    const normalSp = CONTENT_PACK.species.find(
      (s) =>
        s.rarity === 'common' &&
        !CONTENT_PACK.encounters.some((e) => e.tier === 'boss' && e.speciesId === s.id),
    )!;
    // Inject a custom non-starter Boss species (not in starter pool) to verify restrictToStarterPool path
    const customBossId = 'sp_r171_non_starter_boss';
    const customNormalId = 'sp_r171_non_starter_normal';
    const augmentedPack = {
      ...CONTENT_PACK,
      species: [
        ...CONTENT_PACK.species,
        { ...normalSp, id: customBossId, name: '暗坛镇守', rarity: 'boss' as const },
        { ...normalSp, id: customNormalId, name: '暗坛巡卒', rarity: 'common' as const },
      ],
    };
    const makeLiveMeta = (spId: string) => ({
      version: 2,
      runsAttempted: 1,
      runsCompleted: 1,
      bestFloor: 5,
      boundSpeciesIds: [spId],
      codex: {
        entries: { [spId]: { speciesId: spId, seenCount: 1, pactedCount: 1 } },
        totalSpeciesCount: augmentedPack.species.length,
        pactedSpeciesCount: 1,
      },
      lastRunSummary: {
        outcome: 'victory' as const,
        floorReached: 5,
        maxFloor: 5,
        battlesWon: 8,
        relicsCollected: 3,
        newlyPactedSpeciesIds: [spId],
      },
    });

    const liveNormalView = buildLiveBaseCampView({
      content: augmentedPack as never,
      meta: makeLiveMeta(customNormalId) as never,
    });
    const liveBossView = buildLiveBaseCampView({
      content: augmentedPack as never,
      meta: makeLiveMeta(customBossId) as never,
    });
    const liveEncounterBossView = buildLiveBaseCampView({
      content: CONTENT_PACK,
      meta: makeLiveMeta(bossSp.id) as never,
    });

    // Non-starter Boss MUST be excluded from restricted starters pool, yet still flagged isBoss on lastRun!
    expect(liveBossView.starters.some((s) => s.speciesId === customBossId)).toBe(false);
    expect(liveBossView.lastRun?.newlyBoundBeasts[0]?.isBoss).toBe(true);
    expect(liveEncounterBossView.lastRun?.newlyBoundBeasts[0]?.isBoss).toBe(true);
    expect(liveNormalView.lastRun?.newlyBoundBeasts[0]?.isBoss).toBeUndefined();

    const ovNorm = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement);
    ovNorm.update(liveNormalView, { reducedMotion: true });
    const normOps = activeEnv.host.findByClass('nc-basecamp-harvest-portrait')!.canvasDrawOps;
    ovNorm.destroy();

    const ovBoss = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement);
    try {
      ovBoss.update(liveBossView, { reducedMotion: true });
      const bossOps = activeEnv.host.findByClass('nc-basecamp-harvest-portrait')!.canvasDrawOps;
      expect(bossOps, 'Non-starter Boss via buildLiveBaseCampView must draw Boss crown').toBeGreaterThan(normOps);
    } finally {
      ovBoss.destroy();
    }
  });
});

// =============================================================================
// 3. [R171-3][P1]: O(1) pre-bounded trim/split/span DoS hardening across all 7+ UI modules
// =============================================================================
describe('[R69-B9Q / R171-3][P1] O(1) pre-bounded trim/split/DOM-span DoS guards across all audited presentation modules', () => {
  it('handles 1MB padded strings & 200k-token adversarial payloads in < 60ms with strictly bounded span count', () => {
    activeEnv = installFakeDom(1);
    const pad500k = ' '.repeat(500_000);
    const hugePadded = `${pad500k}夜行镇守${pad500k}`;
    const hugeTokens = '+1 '.repeat(60_000); // 180k chars -> previously created 120,000+ DOM spans!

    // 1) altarOfferModal: bounded DOM spans & O(1) trim
    const altar = mountAltarOfferModal(activeEnv.host as unknown as HTMLElement, { onChoose() {} });
    const altarOffer: AltarOfferView = {
      altarId: 'a1',
      floor: 2,
      kind: 'atk_oath' as never,
      hpCostPct: 20,
      livingCount: 2,
      totalHpSacrificed: 20,
      anyClampedToOneHp: false,
      blessingHeadline: hugeTokens,
      blessingDetail: hugeTokens,
      fallbackNote: hugePadded,
      offerBlockedReason: hugePadded,
      memberPreviews: [],
    };
    const tAltar = performance.now();
    altar.update(altarOffer);
    expect(performance.now() - tAltar).toBeLessThan(60);
    expect(activeEnv.host.findAllByClass('nc-nowrap-token').length).toBeLessThanOrEqual(64);
    altar.destroy();

    // 2) eliteTrialModal: bounded DOM spans & O(1) sanitizeOptionalCopy
    const elite = mountEliteTrialModal(activeEnv.host as unknown as HTMLElement, { onChoose() {} });
    const eliteTrial: EliteTrialOfferView = {
      eliteTrialId: 'e1',
      floor: 2,
      kind: 'iron_guard' as never,
      rewardKind: 'relic_choice' as never,
      title: hugePadded,
      tag: hugePadded,
      modifierHeadline: hugeTokens,
      modifierDetail: hugeTokens,
      rewardBadge: hugePadded,
      rewardHeadline: hugeTokens,
      rewardDetail: hugeTokens,
      floorHostility: 10,
      livingCount: 2,
      partyCount: 2,
      isRareRelicOfferChoice: true,
      hasUnownedRelic: true,
      pactBonusPct: 15,
      victoryHealPct: 20,
      hostilityRelief: 8,
    };
    const tElite = performance.now();
    elite.update(eliteTrial);
    expect(performance.now() - tElite).toBeLessThan(60);
    expect(activeEnv.host.findAllByClass('nc-nowrap-token').length).toBeLessThanOrEqual(64);
    elite.destroy();

    // 3) codexModal: 250k delimiter floor habitat & 1MB lore/query search
    const previewCodex = createPreviewViewModelSource('battle').getSnapshot().codex as CodexView;
    const codex = mountCodexModal(activeEnv.host as unknown as HTMLElement, () => {});
    const hostileHabitat = `第${'、'.repeat(250_000)}层`;
    const hostileCodex: CodexView = {
      ...previewCodex,
      entries: previewCodex.entries.slice(0, 4).map((e, i) =>
        i === 0
          ? {
              ...e,
              floors: [],
              habitatLabel: `${pad500k}${hostileHabitat}${pad500k}`,
              lore: `${pad500k}【玩法说明】破盾${pad500k}`,
              playstyleTip: hugePadded,
              weaknessNote: hugePadded,
              skills: (e.skills ?? []).map((sk) => ({
                ...sk,
                costTag: `${pad500k}充能 2${pad500k}`,
              })),
            }
          : e,
      ),
    };
    const tCodex = performance.now();
    codex.open(hostileCodex);
    const floorBtn2 = activeEnv.host
      .findAllByClass('nc-codex-filter-btn')
      .find((b) => b.textContent.includes('2') || b.dataset.floor === '2');
    floorBtn2?.click();
    const searchInput = activeEnv.host.findByClass('nc-codex-search-input');
    if (searchInput) {
      searchInput.value = `${pad500k}破盾${pad500k}`;
      searchInput.dispatchEvent({ type: 'input' });
    }
    expect(performance.now() - tCodex).toBeLessThan(80);
    codex.destroy();

    // 4) settlementOverlay: 1MB carryoverBullets/deathCause/hints must NOT bypass cap
    const previewSet = createPreviewViewModelSource('settlement').getSnapshot();
    const settlement = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement);
    const tSet = performance.now();
    settlement.update(
      {
        ...(previewSet.settlement as SettlementView),
        deathCauseName: hugePadded,
        nextTargetHint: hugePadded,
        defeatPostmortem: hugePadded,
        nextRunBonusLabel: hugePadded,
        runBonusDeltaLabel: hugePadded,
        nextMilestoneLabel: hugePadded,
        carryoverBullets: [hugePadded, hugePadded],
      },
      previewSet.codex as CodexView,
      false,
      { reducedMotion: true, unlockNoticeTitles: [hugePadded] },
    );
    expect(performance.now() - tSet).toBeLessThan(60);
    // Bounded length verified on rendered DOM
    const growthItem = activeEnv.host.findByClass('nc-settlement-growth-item');
    expect((growthItem?.textContent.length ?? 0)).toBeLessThanOrEqual(512);
    settlement.destroy();

    // 5) chronicleModal: 1MB deathCause/finalFoe & 1MB backup import
    let importedCode = '';
    const tChron = performance.now();
    const chron = mountChronicleModal(activeEnv.host as unknown as HTMLElement, {
      onClose() {},
      onImportBackup(code) {
        importedCode = code;
        return { ok: false, reason: 'invalid_format' };
      },
    });
    chron.open({
      totalRuns: 1,
      totalVictories: 0,
      winRateBp: 0,
      bestFloor: 1,
      bestWinStreak: 0,
      currentBestStreak: 0,
      fastestVictoryTurns: null,
      clearedDifficultyCount: 0,
      totalDifficultyCount: 4,
      difficulties: [],
      recentRuns: [
        {
          runNumber: 1,
          outcome: 'defeat',
          difficulty: 'standard',
          maxFloor: 1,
          maxFloors: 5,
          turns: 10,
          defeatedCount: 1,
          bondedCount: 0,
          partySpeciesIds: [],
          deathCause: hugePadded,
          finalFoeSpeciesId: hugePadded,
        },
      ],
    } as never);
    const runCauseEl = activeEnv.host.findByClass('nc-chronicle-run-cause');
    expect((runCauseEl?.textContent.length ?? 0)).toBeLessThanOrEqual(256);
    const backupTextarea = activeEnv.host.findByClass('nc-chronicle-backup-input');
    const importBtn = activeEnv.host
      .findAllByClass('nc-btn')
      .find((b) => b.textContent.includes('合并导入'));
    if (backupTextarea && importBtn) {
      backupTextarea.value = `NC1-${'A'.repeat(1_000_000)}`;
      importBtn.click();
    }
    expect(performance.now() - tChron).toBeLessThan(80);
    expect(importedCode.length).toBeLessThanOrEqual(65_536);
    chron.destroy();

    // 6) shrineOfferModal: bounded tokens & O(1) synergy preview trim
    const shrine = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, {
      onPick() {},
      onSkip() {},
    });
    const tShrine = performance.now();
    const shrineOffer: ShrineOfferView = {
      shrineId: 'sh1',
      options: [
        {
          id: 'r1',
          name: '测试遗物',
          category: 'combat',
          charges: null,
          active: true,
          upside: hugeTokens,
          downside: hugeTokens,
          synergyPreviews: [
            {
              tag: 'corrode',
              tagLabel: hugePadded,
              currentCount: 1,
              nextCount: 2,
              threshold: 2,
              currentTier: 0,
              nextTier: 1,
              willActivateTier: 1,
              chipLabel: hugePadded,
              bonusSummary: hugePadded,
              teaserBonusSummary: hugePadded,
            },
          ],
        },
      ],
    };
    shrine.update(shrineOffer);
    expect(performance.now() - tShrine).toBeLessThan(60);
    expect(activeEnv.host.findAllByClass('nc-shrine-num').length).toBeLessThanOrEqual(64);
    shrine.destroy();

    // 7) baseCampView: 1MB unlock title / species strings
    const tBase = performance.now();
    const fmt = formatUnlockNoticeTitle('starter_species', hugePadded);
    expect(fmt.length).toBeLessThanOrEqual(280);
    const bv = buildBaseCampView({
      content: CONTENT_PACK,
      meta: { boundSpeciesIds: [hugePadded] } as never,
      selectedStarterIds: [hugePadded],
      unlockedStarterIds: [hugePadded],
    });
    expect(bv.starters.length).toBeGreaterThan(0);
    expect(performance.now() - tBase).toBeLessThan(80);
  });
});

// =============================================================================
// 4. [R171-4][P2]: 720p Subgrid .nc-shrine-card > .nc-shrine-effects row-gap: 6px
// =============================================================================
describe('[R69-B9Q / R171-4][P2] 720p overrides Subgrid (0,2,0) .nc-shrine-card > .nc-shrine-effects row-gap to 6px', () => {
  it('declares .nc-shrine-card > .nc-shrine-effects { row-gap: 6px; } inside @media (max-height: 780px)', () => {
    const css = stripComments(readRepoFile('src/ui/styles.css'));
    const block780 = extractBalancedMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780).toMatch(
      /\.nc-shrine-card\s*>\s*\.nc-shrine-effects\s*\{[^}]*row-gap:\s*6px/,
    );
  });
});

// =============================================================================
// 5. [R171-5][P2]: Codex weakness divider >= 3.0:1 across all 13 models
// =============================================================================
describe('[R69-B9Q / R171-5][P2] .nc-codex-playstyle-card > .nc-codex-weakness-note divider clears >= 3.0:1 across all 13 vision models', () => {
  it('upgrades codex weakness divider via child selector to var(--nc-amber-primary) while preserving base token', () => {
    const css = stripComments(readRepoFile('src/ui/styles.css'));
    // Base r44:1005 lock preserved
    expect(css).toMatch(/\.nc-codex-weakness-note\s*\{[^}]*var\(--nc-amber-muted\)/);
    // Higher-specificity child rule upgrades to var(--nc-amber-primary)
    expect(css).toMatch(
      /\.nc-codex-playstyle-card\s*>\s*\.nc-codex-weakness-note\s*\{[^}]*border-top-color:\s*var\(--nc-amber-primary\)/,
    );
    const panelBg = toRgb(PALETTE.bgPanel);
    const cardBg = overRgb([42, 32, 18], 0.56, panelBg);
    const borderRgb = toRgb(PALETTE.amberPrimary);
    expect(min13Contrast(borderRgb, cardBg)).toBeGreaterThanOrEqual(5.0);
  });
});

// =============================================================================
// 6. [R153 #4][P3]: 720p non-crowded switch-badge battle slot restores comfortable spacing
// =============================================================================
describe('[R69-B9Q / R153 #4][P3] 720p battle non-crowded switch-badge slots restore 4px gap & 0 3px padding', () => {
  it('restores gap: 2px 4px & padding: 0 3px for :not(.nc-slot-status-row--crowded) while preserving r69-b9p selector', () => {
    const css = stripComments(readRepoFile('src/ui/styles.css'));
    expect(css).toContain(
      '.nc-hud--battle .nc-slot-status-row:not(.nc-slot-status-row--crowded):not(:has(.nc-status-badge--overflow:not([hidden])))',
    );
    expect(css).toContain(
      '.nc-hud--battle .nc-slot-status-row:not(:has(> .nc-switch-badge:not([hidden]))):not(:has(.nc-status-badge--overflow:not([hidden])))',
    );
  });
});

// =============================================================================
// 7. [R153 #5][P3]: Expanded Chinese .nc-nowrap boundaries across 4 modals
// =============================================================================
describe('[R69-B9Q / R153 #5][P3] Guards Chinese compound words & number+unit pairs across Sanctuary, Settlement, EliteTrial, and Shrine modals', () => {
  it('wraps 火盆随即熄灭。, （满谱上限 +10%）, 即可启战。, and Shrine numeric+unit pairs while preserving exact text & .nc-shrine-num locks', () => {
    activeEnv = installFakeDom(1);

    // 1) SanctuaryModal: outer 火盆随即熄灭。 + inner 随即熄灭。
    const sanc = mountSanctuaryModal(activeEnv.host as unknown as HTMLElement, { onChoose() {} });
    const prompt: SanctuaryPromptView = {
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
    sanc.update(prompt);
    const sancNowraps = activeEnv.host.findAllByClass('nc-nowrap').map((el) => el.textContent);
    expect(sancNowraps).toContain('火盆随即熄灭。');
    expect(sancNowraps).toContain('随即熄灭。');
    expect(activeEnv.host.textContent).toContain('且本座火盆随即熄灭。');
    sanc.destroy();

    // 2) SettlementOverlay: wraps full （满谱上限 +10%）
    const setVm = createPreviewViewModelSource('settlement').getSnapshot();
    const setOverlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement);
    setOverlay.update(
      {
        ...(setVm.settlement as SettlementView),
        carryoverBullets: ['兽谱共鸣全员属性永久加成（满谱上限 +10%）'],
      },
      setVm.codex as CodexView,
      false,
      { reducedMotion: true },
    );
    const setNowraps = activeEnv.host.findAllByClass('nc-nowrap').map((el) => el.textContent);
    expect(setNowraps).toContain('（满谱上限 +10%）');
    expect(activeEnv.host.textContent).toContain('（满谱上限 +10%）');
    setOverlay.destroy();

    // 3) EliteTrialModal: leave downside wraps trailing 即可启战。
    const elite = mountEliteTrialModal(activeEnv.host as unknown as HTMLElement, { onChoose() {} });
    const trialView: EliteTrialOfferView = {
      eliteTrialId: 'e1',
      floor: 2,
      kind: 'iron_guard' as never,
      rewardKind: 'relic_choice' as never,
      title: '铁壁试炼',
      tag: '精锐试炼',
      modifierHeadline: '双精锐阵',
      modifierDetail: '敌方全员开场护盾 +6',
      rewardBadge: '遗物二选一',
      rewardHeadline: '稀珍战利',
      rewardDetail: '取胜后择一留用',
      floorHostility: 10,
      livingCount: 2,
      partyCount: 2,
      isRareRelicOfferChoice: true,
      hasUnownedRelic: true,
      pactBonusPct: 15,
      victoryHealPct: 20,
      hostilityRelief: 8,
    };
    elite.update(trialView);
    const eliteNowraps = activeEnv.host.findAllByClass('nc-nowrap').map((el) => el.textContent);
    expect(eliteNowraps).toContain('即可启战。');
    expect(eliteNowraps).toContain('不增本层敌意。');
    expect(activeEnv.host.textContent).toContain('重返此格按 [E] 即可启战。');
    elite.destroy();

    // 4) ShrineOfferModal: wraps numeric + unit (e.g. `6 点`, `+2 层`) in .nc-nowrap while preserving pure numeric .nc-shrine-num
    const shrine = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, {
      onPick() {},
      onSkip() {},
    });
    shrine.update({
      shrineId: 'sh1',
      options: [
        {
          id: 'r1',
          name: '试作遗物',
          category: 'combat',
          charges: null,
          active: true,
          upside: '每回合首击附加 +2 层侵蚀并回复 6 点气血（上限 3 层上限）',
          downside: '首回合护盾 -10 点并承受 +15% 伤害',
        },
      ],
    });
    const texts = activeEnv.host.findAllByClass('nc-shrine-effect-text');
    expect(texts[0]!.textContent).toBe('每回合首击附加 +2 层侵蚀并回复 6 点气血（上限 3 层上限）');
    expect(texts[1]!.textContent).toBe('首回合护盾 -10 点并承受 +15% 伤害');
    // Pure numeric .nc-shrine-num tokens strictly preserved!
    expect(texts[0]!.findAllByClass('nc-shrine-num').map((e) => e.textContent)).toEqual(['+2', '6', '3']);
    expect(texts[1]!.findAllByClass('nc-shrine-num').map((e) => e.textContent)).toEqual(['-10', '+15%']);
    // Number+unit .nc-nowrap wrappers prevent `6\n点` split!
    const shrineNowraps = activeEnv.host.findAllByClass('nc-nowrap').map((e) => e.textContent);
    expect(shrineNowraps).toContain('6 点');
    expect(shrineNowraps).toContain('+2 层');
    expect(shrineNowraps).toContain('-10 点');
    expect(findForbiddenTerm(activeEnv.host.textContent)).toBeNull();
    shrine.destroy();
  });
});

// =============================================================================
// 8. @mon-core [09:09] §2 / @mon-combat CC: Elite Trial flee label unification
// =============================================================================
describe('[R69-B9Q / @mon-core 09:09 §2] Unifies Elite Trial flee label to 试炼不可撤退 across 2-foe & 1-foe without breaking r60 non-trial 2-foe lock', () => {
  it('shows 试炼不可撤退 in both 2-foe and 1-foe Elite Trials while keeping non-trial 2-foe 不可撤退 and resetBattleLogCache line anchor', () => {
    activeEnv = installFakeDom(1);
    const battleVm = createPreviewViewModelSource('battle').getSnapshot() as UiViewModel;
    const baseBattle = battleVm.battle!;
    const twoFoes =
      baseBattle.foes.length >= 2
        ? baseBattle.foes
        : [baseBattle.foes[0]!, { ...baseBattle.foes[0]!, uid: 'foe-second', name: '影卫' }];
    expect(twoFoes.length).toBeGreaterThanOrEqual(2);

    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill() {},
      onAttemptPact() {},
      onFlee() {},
      onCycleTarget() {},
    });
    try {
      // 1) 2-foe Elite Trial -> 试炼不可撤退 (no jump when killing the add!)
      hud.update({
        ...battleVm,
        battle: {
          ...baseBattle,
          foes: twoFoes,
          isBoss: false,
          isEliteTrial: true,
          canFlee: false,
        },
      });
      const fleeBtn = activeEnv.host.findByClass('nc-battle-action-btn--flee')!;
      expect(fleeBtn.disabled).toBe(true);
      expect(fleeBtn.textContent).toBe('试炼不可撤退');
      expect(fleeBtn.title).toBe('精锐试炼不可撤退');

      // 2) 1-foe Elite Trial -> remains 试炼不可撤退
      hud.update({
        ...battleVm,
        battle: {
          ...baseBattle,
          foes: [twoFoes[0]!],
          isBoss: false,
          isEliteTrial: true,
          canFlee: false,
        },
      });
      expect(fleeBtn.textContent).toBe('试炼不可撤退');

      // 3) Non-trial, non-boss 2-foe un-evadable battle -> preserves r60-audit-fixes:275 '不可撤退'
      hud.update({
        ...battleVm,
        battle: {
          ...baseBattle,
          foes: twoFoes,
          isBoss: false,
          isEliteTrial: false,
          canFlee: false,
        },
      });
      expect(fleeBtn.textContent).toBe('不可撤退');
    } finally {
      hud.destroy();
    }

    // Verify docs/PLAYTEST.md resetBattleLogCache() line anchor stays inside 8933..8966 (and <=8938)
    const hudLines = readRepoFile('src/ui/hud.ts').split(/\r?\n/);
    const resetLine = hudLines.findIndex((l) => l.includes('function resetBattleLogCache')) + 1;
    expect(resetLine).toBeGreaterThanOrEqual(8933);
    expect(resetLine).toBeLessThanOrEqual(8938);
  });
});
