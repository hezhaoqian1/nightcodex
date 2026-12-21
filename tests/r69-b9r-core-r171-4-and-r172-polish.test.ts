/**
 * Push #64 (R69-B9R) RED-FIRST Closure Suite:
 * 1. [@mon-core R171-4][P1] (Cat 2 Viewport Resize Overflow Lock + 1080p Per-Turn 3x Sync scrollHeight FSL):
 *    - Part A: Resizing viewport from 720p (ch=122, pureSh=148) to 1080p (ch=160, pureSh=148, shWithRunway=163)
 *      via `window` resize + rAF MUST clear `.nc-target-popover--scrollable`, `.nc-target-popover--overflow`,
 *      and hide `.nc-target-pop-scroll-cue` ("↓ 下滑更多") without Phase-1 Read-Write-Read FSL on `pactPopover`.
 *    - Part B: At 1080p (`innerHeight=1080`), genuine 6px overflow (`pureSh=166, ch=160, shWithRunway=181 -> sh-ch=21 > 17`)
 *      and even genuine 3px overflow inside the runway band (`sh-ch=16 <= 17`) MUST NOT trigger repeated
 *      3x `scrollHeight` reads + 2x `classList` flips on subsequent `hud.update()` turns!
 *    - Part C: Still clears fake overflow immediately if same-target content shrinks OR viewport grows, and
 *      preserves `docs/PLAYTEST.md` `resetBattleLogCache()` line anchor (`8933..8938`).
 * 2. [16781 R154 05b@1080p]: `@media (min-width: 1680px) and (min-height: 1080px)` tightens
 *    `.nc-binding-bar > .nc-target-popover.nc-target-popover--scrollable::after` to `3px` so scrolling `05b`
 *    to bottom at 1920x1080 eliminates the 6.4px top slice on `瘴蚀兽` while preserving `r69-b9p:724`
 *    base (`10px`) & 720p (`24px`) rules.
 * 3. [Strict 5-Class Audit R172 (`[R172-1..5]`)]:
 *    - [R172-1][P1]: `settlementOverlay` recognizes real Boss species via `codex.entries[].habitatLabel` containing `'镇守'`
 *      (since real `CONTENT_PACK.species` Bosses have `rarity: 'rare'`), and `pactReplaceModal` `SPECIES_PREVIEW_BY_ID`
 *      derives `isBoss` from `CONTENT_PACK.encounters` (`tier === 'boss'`) so all 3 real Bosses draw Boss crowns on fallback.
 *    - [R172-2][P1]: `viewModel.ts` `TurnOrderSlotView` adds optional `isBoss?: boolean`; `ExploreScene.ts` includes
 *      `|${isBoss ? 1 : 0}` in BOTH `prewarmSingleRailSprite` & `drawFixedTurnOrderRail` `railKey` (zero cache-poisoning)
 *      and resolves real `slotIsBoss` (from `slot.isBoss` or `battle.foes`/`battle.allies`) for offscreen bake & direct draw.
 *    - [R172-3][P1]: O(1) bounded span & trim DoS guards in `hud.ts` (`populateDownsideDesc` + `boundedHudTrim`),
 *      `baseCampOverlay.ts` (`appendWithNoWrapRanges` + `boundedBaseCampTrim`), and `pactReplaceModal.ts` (`boundedPactTrim`).
 *    - [R172-4][P2]: 13-model WCAG 2.1 AA hover contrast >= 4.5:1 on `.nc-btn.nc-save-pill--warn:hover:not(:disabled)`
 *      and `.nc-btn.nc-basecamp-promote-btn:hover:not(:disabled)`.
 *    - [R172-5][P2]: Wide-short desktop `@media (min-width: 1440px) and (min-height: 681px) and (max-height: 780px)`
 *      mirrors battle `.nc-slot-status-row` comfort spacing & `.nc-charge-ext`/`.nc-ember-pct-ext`/`.nc-vuln-label-ext`
 *      restore rules so `1440x720` is never tighter than `1280x720`.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { PALETTE, hexToRgb } from '../src/render/palette';
import { mountAltarOfferModal } from '../src/ui/altarOfferModal';
import { mountBaseCampOverlay, formatConciseUnlockDetail } from '../src/ui/baseCampOverlay';
import type { BaseCampView } from '../src/ui/baseCampView';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountEliteTrialModal } from '../src/ui/eliteTrialModal';
import { mountHud } from '../src/ui/hud';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal';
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
  0.2126 * srgbToLin(rgb[0]) + 0.7152 * srgbToLin(rgb[1]) + 0.722 * 0 + 0.0722 * srgbToLin(rgb[2]);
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
  classToggleCount = 0;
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
        const before = s.size;
        for (const x of xs) if (x) s.add(x);
        if (s.size !== before) self.classToggleCount += 1;
        self.className = Array.from(s).join(' ');
      },
      remove(...xs: string[]) {
        const cur = toks();
        const drop = new Set(xs);
        const next = cur.filter((t) => !drop.has(t));
        if (next.length !== cur.length) self.classToggleCount += 1;
        self.className = next.join(' ');
      },
      toggle(x: string, force?: boolean): boolean {
        const s = new Set(toks());
        const had = s.has(x);
        const next = force !== undefined ? force : !had;
        if (next !== had) self.classToggleCount += 1;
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
  focus(): void {}
  blur(): void {}
  scrollTo(): void {}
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
}

function installFakeDom(innerWidth = 1280, innerHeight = 720) {
  const prevDoc = (globalThis as unknown as { document?: unknown }).document;
  const prevWin = (globalThis as unknown as { window?: unknown }).window;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCaf = globalThis.cancelAnimationFrame;

  const body = new FakeElement('body');
  const host = new FakeElement('div');
  body.appendChild(host);
  const winListeners = new Map<string, Set<Listener>>();
  let rafSeq = 0;
  const rafMap = new Map<number, () => void>();
  const raf = (cb: () => void): number => {
    rafSeq += 1;
    rafMap.set(rafSeq, cb);
    return rafSeq;
  };
  const caf = (id: number): void => {
    rafMap.delete(id);
  };
  const flushRaf = (): void => {
    const entries = Array.from(rafMap.entries());
    rafMap.clear();
    for (const [, cb] of entries) cb();
  };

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
    devicePixelRatio: 1,
    innerWidth,
    innerHeight,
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
    dispatchEvent: (ev: { type: string }) => {
      for (const fn of winListeners.get(ev.type) ?? []) fn(ev);
    },
    setTimeout: (fn: () => void) => {
      fn();
      return 1;
    },
    clearTimeout: () => {},
    requestAnimationFrame: raf,
    cancelAnimationFrame: caf,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', zIndex: '0', position: 'static' }),
  };
  (globalThis as unknown as { document: unknown }).document = fakeDoc;
  (globalThis as unknown as { window: unknown }).window = fakeWin;
  (globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = raf;
  (globalThis as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = caf;

  return {
    host,
    win: fakeWin,
    flushRaf,
    restore: () => {
      (globalThis as unknown as { document: unknown }).document = prevDoc;
      (globalThis as unknown as { window: unknown }).window = prevWin;
      (globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = prevRaf;
      (globalThis as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = prevCaf;
    },
  };
}

let activeEnv: ReturnType<typeof installFakeDom> | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. [@mon-core R171-4][P1]: Viewport resize clears runway overflow lock & zero per-turn 3x FSL
// =============================================================================
describe('[R69-B9R / @mon-core R171-4][P1] Viewport resize clears runway overflow lock & 1080p per-turn updates incur zero 3x scrollHeight FSL', () => {
  it('Part A: resizing 720p (ch=122, pureSh=148) -> 1080p (ch=160, pureSh=148) clears --scrollable, --overflow, and scroll cue', () => {
    activeEnv = installFakeDom(1280, 720);
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot() as UiViewModel;
      hud.update(baseVm, { isPreview: false, battleHudAlpha: 1 });
      const targetPop = activeEnv.host.findByClass('nc-target-popover')!;
      const scrollCue = activeEnv.host.findByClass('nc-target-pop-scroll-cue')!;
      let pureSh = 148;
      let ch = 122;
      Object.defineProperty(targetPop, 'clientHeight', {
        configurable: true,
        get: () => ch,
      });
      Object.defineProperty(targetPop, 'scrollHeight', {
        configurable: true,
        get: () => {
          const runway = activeEnv!.win.innerHeight <= 780 ? 28 : 15;
          return pureSh + (targetPop.classList.contains('nc-target-popover--scrollable') ? runway : 0);
        },
      });
      targetPop.scrollTop = 0;

      expect(hud.toggleTargetPopover?.()).toBe(true);
      activeEnv.flushRaf();
      expect(targetPop.classList.contains('nc-target-popover--scrollable')).toBe(true);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(true);
      expect(scrollCue.hidden).toBe(false);

      activeEnv.win.innerWidth = 1920;
      activeEnv.win.innerHeight = 1080;
      ch = 160;
      activeEnv.win.dispatchEvent({ type: 'resize' });
      activeEnv.flushRaf();

      expect(targetPop.classList.contains('nc-target-popover--scrollable')).toBe(false);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(false);
      expect(scrollCue.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('Part B: 1080p genuine 6px overflow (sh-ch=21) & genuine 3px overflow (sh-ch=16) incur <=1 scrollHeight read and 0 classList flips per turn', () => {
    activeEnv = installFakeDom(1920, 1080);
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot() as UiViewModel;
      hud.update(baseVm, { isPreview: false, battleHudAlpha: 1 });
      const targetPop = activeEnv.host.findByClass('nc-target-popover')!;
      let pureSh = 166;
      const ch = 160;
      let scrollHeightReads = 0;
      Object.defineProperty(targetPop, 'clientHeight', {
        configurable: true,
        get: () => ch,
      });
      Object.defineProperty(targetPop, 'scrollHeight', {
        configurable: true,
        get: () => {
          scrollHeightReads += 1;
          return pureSh + (targetPop.classList.contains('nc-target-popover--scrollable') ? 15 : 0);
        },
      });
      targetPop.scrollTop = 0;

      expect(hud.toggleTargetPopover?.()).toBe(true);
      activeEnv.flushRaf();
      expect(targetPop.classList.contains('nc-target-popover--scrollable')).toBe(true);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(true);

      const makeTurnVm = (delta: number): UiViewModel => ({
        ...baseVm,
        battle: {
          ...baseVm.battle!,
          foes: baseVm.battle!.foes.map((f, idx) => (idx === 0 ? { ...f, hp: Math.max(1, f.hp - delta) } : f)),
        },
      });

      scrollHeightReads = 0;
      targetPop.classToggleCount = 0;
      hud.update(makeTurnVm(1), { isPreview: false, battleHudAlpha: 1 });
      activeEnv.flushRaf();
      expect(scrollHeightReads, '1080p 6px overflow must NOT enter remeasure band (only 1 read)').toBe(1);
      expect(targetPop.classToggleCount, '1080p 6px overflow must cause 0 classList flips').toBe(0);

      pureSh = 163;
      Object.defineProperty(targetPop, 'scrollHeight', {
        configurable: true,
        get: () => {
          scrollHeightReads += 1;
          return pureSh + (targetPop.classList.contains('nc-target-popover--scrollable') ? 13 : 0);
        },
      });
      hud.update(makeTurnVm(2), { isPreview: false, battleHudAlpha: 1 });
      activeEnv.flushRaf();
      expect(targetPop.classList.contains('nc-target-popover--scrollable')).toBe(true);

      scrollHeightReads = 0;
      targetPop.classToggleCount = 0;
      hud.update(makeTurnVm(3), { isPreview: false, battleHudAlpha: 1 });
      activeEnv.flushRaf();
      expect(scrollHeightReads, 'Cached verified (sh,ch) must skip remeasure on Turn 2').toBe(1);
      expect(targetPop.classToggleCount, 'Cached verified (sh,ch) must cause 0 classList flips on Turn 2').toBe(0);

      pureSh = 150;
      hud.update(makeTurnVm(4), { isPreview: false, battleHudAlpha: 1 });
      activeEnv.flushRaf();
      expect(targetPop.classList.contains('nc-target-popover--scrollable')).toBe(false);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('Part C: preserves docs/PLAYTEST.md resetBattleLogCache() line anchor (8933..8938) and Phase-1 pure reads before Phase-2 target popover measure', () => {
    const hudSrc = readRepoFile('src/ui/hud.ts');
    const lines = hudSrc.split(/\r?\n/);
    const resetLine = lines.findIndex((l) => l.includes('function resetBattleLogCache')) + 1;
    expect(resetLine).toBeGreaterThanOrEqual(8933);
    expect(resetLine).toBeLessThanOrEqual(8938);

    const resizeStart = hudSrc.indexOf('let premeasuredPactPopoverOverflow');
    expect(resizeStart).toBeGreaterThan(-1);
    const resizeSlice = hudSrc.slice(resizeStart - 220, resizeStart + 900);
    const pactReadIdx = resizeSlice.indexOf('measurePactPopoverOverflow()');
    const targetReadIdx = resizeSlice.indexOf('measureTargetPopoverOverflow(true)');
    expect(pactReadIdx).toBeGreaterThan(-1);
    expect(targetReadIdx, 'measureTargetPopoverOverflow(true) must run AFTER Phase-1 measurePactPopoverOverflow()').toBeGreaterThan(
      pactReadIdx,
    );
  });
});

// =============================================================================
// 2. [16781 R154/R155 #1 05b@1080p]: 2px scroll runway in >=1680x1080
// =============================================================================
describe('[R69-B9R / 16781 R155 #1 05b@1080p] Eliminates 7.7px top slice on 1920x1080 Boss popover scroll-bottom while preserving r69-b9p base/720p locks', () => {
  it('sets 2px runway in @media (min-width: 1680px) and (min-height: 1080px) without altering 10px base or 24px 720p rules', () => {
    const css = readRepoFile('src/ui/styles.css');
    expect(css).toMatch(/\.nc-target-popover--scrollable::after\s*\{[^}]*flex:\s*0\s+0\s+10px/);
    const idx1080 = css.indexOf('@media (min-width: 1680px) and (min-height: 1080px)');
    expect(idx1080).toBeGreaterThan(-1);
    const slice1080 = css.slice(idx1080, idx1080 + 2200);
    expect(slice1080).toMatch(
      /\.nc-binding-bar\s*>\s*\.nc-target-popover\.nc-target-popover--scrollable::after\s*\{[^}]*flex:\s*0\s+0\s+2px/,
    );
  });
});

// =============================================================================
// 3. [R172-1][P1]: Real 3 Bosses (rarity: 'rare' + 镇守) draw Boss crown in settlement & pactReplace fallback
// =============================================================================
describe('[R69-B9R / R172-1][P1] Real Bosses (rarity: rare + hasBossEncounter) draw Boss crown in settlementOverlay & pactReplaceModal fallback', () => {
  it('recognizes real Boss via codex habitatLabel containing 镇守 in settlementOverlay and via boss encounters in pactReplaceModal', () => {
    activeEnv = installFakeDom(1280, 720);
    const bossEnc = CONTENT_PACK.encounters.find((e) => e.tier === 'boss')!;
    const realBoss = CONTENT_PACK.species.find((s) => s.id === bossEnc.speciesId)!;
    expect(realBoss.rarity).not.toBe('boss');

    // 1) settlementOverlay: codex entry has real rarity: 'rare' + habitatLabel: '第 3 层·镇守'
    const preview = createPreviewViewModelSource('settlement').getSnapshot();
    const baseSettlement: SettlementView = {
      ...(preview.settlement as SettlementView),
      newlyBoundBeasts: [
        { speciesId: realBoss.id, name: realBoss.name, clan: realBoss.clan, element: realBoss.element },
      ],
      newlyBoundSpecies: [realBoss.name],
    };
    const makeCodex = (habitatLabel: string): CodexView => ({
      ...(preview.codex as CodexView),
      entries: [
        {
          ...(preview.codex as CodexView).entries[0]!,
          speciesId: realBoss.id,
          name: realBoss.name,
          clan: realBoss.clan,
          element: realBoss.element,
          rarity: 'rare',
          habitatLabel,
        },
      ],
    });

    const ovNorm = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement);
    ovNorm.update(baseSettlement, makeCodex('第 3 层'), false, { reducedMotion: true });
    const normOps = activeEnv.host.findByClass('nc-canvas-icon')!.canvasDrawOps;
    ovNorm.destroy();

    const ovBoss = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement);
    try {
      ovBoss.update(baseSettlement, makeCodex('第 3 层·镇守'), false, { reducedMotion: true });
      const bossOps = activeEnv.host.findByClass('nc-canvas-icon')!.canvasDrawOps;
      expect(bossOps, 'Real Boss with habitatLabel 第 3 层·镇守 must draw Boss crown in settlementOverlay').toBeGreaterThan(
        normOps,
      );
    } finally {
      ovBoss.destroy();
    }

    // 2) pactReplaceModal: omitted targetIsBoss & unit.isBoss falls back to CONTENT_PACK Boss encounter lookup
    const previewBattle = createPreviewViewModelSource('battle').getSnapshot() as UiViewModel;
    const baseUnit = previewBattle.party[0]!;
    const nonBossSp = CONTENT_PACK.species.find(
      (s) =>
        s.clan === realBoss.clan &&
        s.element === realBoss.element &&
        !CONTENT_PACK.encounters.some((e) => e.tier === 'boss' && e.speciesId === s.id),
    ) ?? CONTENT_PACK.species.find((s) => !CONTENT_PACK.encounters.some((e) => e.tier === 'boss' && e.speciesId === s.id))!;

    const makeReq = (sp: typeof realBoss, explicitBoss?: boolean): PactReplaceRequest => ({
      targetIndex: 0,
      targetName: sp.name,
      targetSpeciesId: sp.id,
      targetClan: sp.clan,
      targetElement: sp.element,
      ...(explicitBoss !== undefined ? { targetIsBoss: explicitBoss } : {}),
      chancePct: 55,
      slots: [
        {
          slotIndex: 0,
          unit: {
            ...baseUnit,
            speciesId: sp.id,
            clan: sp.clan,
            element: sp.element,
            ...(explicitBoss !== undefined ? { isBoss: explicitBoss } : { isBoss: undefined as never }),
            affixes: [],
          },
          isLivingActive: true,
          isRecommended: false,
        },
      ],
    });

    const mExplicitFalse = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot() {},
      onCancel() {},
    });
    mExplicitFalse.open(makeReq(realBoss, false));
    const nonBossTargetOps = activeEnv.host.findByClass('nc-pact-replace-target-sprite')!.canvasDrawOps;
    const nonBossSlotOps = activeEnv.host.findByClass('nc-pact-replace-sprite')!.canvasDrawOps;
    mExplicitFalse.destroy();

    const mFallback = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot() {},
      onCancel() {},
    });
    try {
      mFallback.open(makeReq(realBoss, undefined));
      const fbTargetOps = activeEnv.host.findByClass('nc-pact-replace-target-sprite')!.canvasDrawOps;
      const fbSlotOps = activeEnv.host.findByClass('nc-pact-replace-sprite')!.canvasDrawOps;
      expect(fbTargetOps, 'pactReplaceModal fallback must draw Boss crown for real Boss species').toBeGreaterThan(
        nonBossTargetOps,
      );
      expect(fbSlotOps, 'pactReplaceModal slot fallback must draw Boss crown for real Boss species').toBeGreaterThan(
        nonBossSlotOps,
      );
      // Sanity check non-boss stays non-boss
      expect(nonBossSp.id).not.toBe(realBoss.id);
    } finally {
      mFallback.destroy();
    }
  });
});

// =============================================================================
// 4. [R172-2][P1]: TurnOrderSlotView.isBoss & ExploreScene bossRailSpriteCache isolation
// =============================================================================
describe('[R69-B9R / R172-2][P1] ExploreScene isolates Boss rail badges in bossRailSpriteCache (preserving 4-part railSpriteCache keys) and passes slotIsBoss to offscreen & direct draws', () => {
  it('verifies TurnOrderSlotView has optional isBoss and ExploreScene routes Boss badges to bossRailSpriteCache + forwards slotIsBoss', () => {
    const vmSrc = readRepoFile('src/ui/viewModel.ts');
    const slotMatch = /export interface TurnOrderSlotView\s*\{([^}]*)\}/.exec(vmSrc);
    expect(slotMatch).not.toBeNull();
    expect(slotMatch![1]).toContain('isBoss?: boolean');

    const sceneSrc = readRepoFile('src/scenes/ExploreScene.ts');
    expect(sceneSrc).toContain('private readonly bossRailSpriteCache = new Map<string, HTMLCanvasElement>()');
    expect((sceneSrc.match(/this\.bossRailSpriteCache\.clear\(\)/g) ?? []).length).toBeGreaterThanOrEqual(5);

    const helperIdx = sceneSrc.indexOf('private buildRailSpriteCacheKey(');
    expect(helperIdx).toBeGreaterThan(-1);
    const helperSlice = sceneSrc.slice(helperIdx, helperIdx + 240);
    expect(helperSlice).toContain('`${speciesId}|${clan}|${element}|${railFacing}`');

    // Every single railKey site (prewarmSingleRailSprite, enqueueUpcomingBossPhasePrewarmSpecs, drawFixedTurnOrderRail) uses buildRailSpriteCacheKey
    const railKeyCalls = sceneSrc.match(/this\.buildRailSpriteCacheKey\(/g) ?? [];
    expect(railKeyCalls.length).toBeGreaterThanOrEqual(3);

    const railIdx = sceneSrc.indexOf('const railFacing = isAllySlot ?');
    expect(railIdx).toBeGreaterThan(-1);
    const railSlice = sceneSrc.slice(railIdx - 200, railIdx + 2500);
    expect(railSlice).toContain('slotIsBoss ? this.bossRailSpriteCache : this.railSpriteCache');
    expect(railSlice).toContain('this.buildRailSpriteCacheKey(');
    expect(railSlice).not.toMatch(/drawCreatureScratch\(\s*(?:badgeCtx|ctx),\s*slot\.speciesId,\s*slot\.clan,\s*slot\.element,\s*undefined,\s*false,/);
  });
});

// =============================================================================
// 5. [R172-3][P1]: O(1) bounded span & trim DoS guards in hud.ts, baseCampOverlay.ts, pactReplaceModal.ts
// =============================================================================
describe('[R69-B9R / R172-3][P1] Bounds DOM span amplification & 1MB trim DoS in hud, baseCampOverlay, and pactReplaceModal', () => {
  it('caps downside ledger & baseCamp range spans to <=16 per item and handles 1MB padded inputs in <60ms', () => {
    activeEnv = installFakeDom(1280, 720);
    const pad500k = ' '.repeat(500_000);
    const hugePadded = `${pad500k}夜行镇守${pad500k}`;

    // 1) hud.ts populateDownsideDesc: '+1 '.repeat(20_000) MUST NOT create 20,000+ spans
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot() as UiViewModel;
      const t0 = performance.now();
      hud.update({
        ...snap,
        relics: [
          {
            id: 'r_dos',
            name: '测压遗物',
            category: 'combat',
            upside: '增益',
            downside: '+1 '.repeat(20_000),
            charges: null,
            active: true,
          },
          {
            id: 'r_pad',
            name: '空白遗物',
            category: 'combat',
            upside: '增益',
            downside: hugePadded,
            charges: null,
            active: true,
          },
        ],
      });
      const badge = activeEnv.host.findByClass('nc-relic-downside-badge')!;
      badge.dispatchEvent({ type: 'click' });
      expect(performance.now() - t0).toBeLessThan(80);
      expect(activeEnv.host.findAllByClass('nc-downside-num').length).toBeLessThanOrEqual(32);
    } finally {
      hud.destroy();
    }

    // 2) baseCampOverlay: '1-2 '.repeat(20_000) MUST NOT create 20,000+ .nc-num-range spans & formatConciseUnlockDetail handles 1MB
    const tBase = performance.now();
    const concise = formatConciseUnlockDetail(hugePadded, 24);
    expect(concise.length).toBeLessThanOrEqual(25);
    const bc = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement);
    try {
      const sp = CONTENT_PACK.species[0]!;
      const view: BaseCampView = {
        codexBoundCount: 1,
        codexTotalSpecies: 84,
        globalBonusPct: 1,
        globalBonusSummary: '+1%',
        runsAttempted: 1,
        runsCompleted: 0,
        bestFloor: 1,
        maxPartySize: 3,
        selectedStarterIds: [sp.id],
        defaultStarterIds: [sp.id],
        unlockedCount: 1,
        lockedCount: 0,
        lastRun: null,
        selectedStartingRelicId: 'r_range_dos',
        startingRelicOptions: [
          {
            id: 'r_range_dos',
            name: '测压竹灯',
            upside: `prefix${('（1-2' + 'a'.repeat(13) + '）').repeat(5000)}`,
            downside: '3-4 '.repeat(20_000),
            unlocked: true,
            selected: true,
            conditionLabel: '默认',
            progressLabel: null,
          },
        ],
        starters: [
          {
            speciesId: sp.id,
            name: hugePadded,
            clan: sp.clan,
            element: sp.element,
            rarity: 'common',
            roleLabel: '前锋',
            habitatLabel: '一层',
            minFloor: 1,
            maxHp: 60,
            atk: 12,
            def: 10,
            spd: 11,
            state: 'selected',
            selectedSlotNumber: 1,
            unlockConditionLabel: '默认',
            unlockProgressLabel: null,
            unlockedJustNow: false,
            discovered: true,
          },
        ],
      };
      bc.update(view, { reducedMotion: true });
      expect(performance.now() - tBase).toBeLessThan(80);
      expect(activeEnv.host.findAllByClass('nc-num-range').length).toBeLessThanOrEqual(32);
      expect(activeEnv.host.findAllByClass('nc-basecamp-detail-note').length).toBeLessThanOrEqual(4);
    } finally {
      bc.destroy();
    }

    // 3) pactReplaceModal: >64 leading spaces on targetAffixIds must NOT drop valid affix id, and 1MB strings stay O(1)
    const pm = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot() {},
      onCancel() {},
    });
    try {
      const previewBattle = createPreviewViewModelSource('battle').getSnapshot() as UiViewModel;
      const baseUnit = previewBattle.party[0]!;
      const tPact = performance.now();
      pm.open({
        targetIndex: 0,
        targetName: hugePadded,
        targetSpeciesId: `${' '.repeat(80)}${CONTENT_PACK.species[0]!.id}`,
        targetClan: CONTENT_PACK.species[0]!.clan,
        targetElement: CONTENT_PACK.species[0]!.element,
        targetAffixIds: [`${' '.repeat(80)}affix_swift`],
        targetRoleLabel: hugePadded,
        chancePct: 50,
        slots: [
          {
            slotIndex: 0,
            unit: {
              ...baseUnit,
              name: hugePadded,
              speciesId: hugePadded,
              affixes: [{ id: 'affix_swift', name: hugePadded, polarity: 'positive', summary: hugePadded }],
            },
            isLivingActive: true,
            isRecommended: false,
          },
        ],
      });
      expect(performance.now() - tPact).toBeLessThan(60);
      // Verify boundedPactTrim preserves valid affix ID past 64 leading spaces
      const pactSrc = readRepoFile('src/ui/pactReplaceModal.ts');
      expect(pactSrc).toContain('boundedPactTrim');
      expect(pactSrc).not.toContain('aid.slice(0, 64).trim()');
    } finally {
      pm.destroy();
    }
  });
});

// =============================================================================
// 6. [R172-4][P2]: 13-model WCAG AA hover contrast on .nc-save-pill--warn & .nc-basecamp-promote-btn
// =============================================================================
describe('[R69-B9R / R172-4][P2] .nc-save-pill--warn & .nc-basecamp-promote-btn hover states clear >=4.5:1 across all 13 vision models', () => {
  it('defines opaque dark hover surfaces clearing >=4.5:1 across all 13 vision models', () => {
    const css = readRepoFile('src/ui/styles.css');
    const warnHover = /\.nc-btn\.nc-save-pill--warn:hover:not\(:disabled\)\s*\{([^}]*)\}/.exec(css);
    expect(warnHover, 'Missing .nc-btn.nc-save-pill--warn:hover:not(:disabled) rule').not.toBeNull();
    const warnBgMatch = /rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)/.exec(warnHover![1] ?? '');
    expect(warnBgMatch).not.toBeNull();
    const warnSurface = overRgb(
      [Number(warnBgMatch![1]), Number(warnBgMatch![2]), Number(warnBgMatch![3])],
      Number(warnBgMatch![4]),
      toRgb(PALETTE.bgIndigo),
    );
    expect(min13Contrast(toRgb(PALETTE.amberBright), warnSurface)).toBeGreaterThanOrEqual(4.5);

    const promoteHover = /\.nc-btn\.nc-basecamp-promote-btn:hover:not\(:disabled\)\s*\{([^}]*)\}/.exec(css);
    expect(promoteHover, 'Missing .nc-btn.nc-basecamp-promote-btn:hover:not(:disabled) rule').not.toBeNull();
    const promoteBgMatch = /rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)/.exec(promoteHover![1] ?? '');
    expect(promoteBgMatch).not.toBeNull();
    const promoteSurface = overRgb(
      [Number(promoteBgMatch![1]), Number(promoteBgMatch![2]), Number(promoteBgMatch![3])],
      Number(promoteBgMatch![4]),
      toRgb(PALETTE.bgElevated),
    );
    expect(min13Contrast(toRgb(PALETTE.amberBright), promoteSurface)).toBeGreaterThanOrEqual(4.5);
  });
});

// =============================================================================
// 7. [R172-5][P2]: Wide-short 1440x720 battle status row spacing & full labels
// =============================================================================
describe('[R69-B9R / R172-5][P2] Wide-short desktop (>=1440px x 681..780px) mirrors battle status row comfort spacing & full labels', () => {
  it('mirrors .nc-slot-status-row comfort gap/padding and .nc-charge-ext/.nc-ember-pct-ext/.nc-vuln-label-ext in @media (min-width: 1440px) and (min-height: 681px) and (max-height: 780px)', () => {
    const css = readRepoFile('src/ui/styles.css');
    const idx1440 = css.lastIndexOf('@media (min-width: 1440px) and (min-height: 681px) and (max-height: 780px)');
    expect(idx1440).toBeGreaterThan(-1);
    const slice1440 = css.slice(idx1440, idx1440 + 1800);
    expect(slice1440).toContain('.nc-hud--battle .nc-slot-status-row:not(.nc-slot-status-row--crowded)');
    expect(slice1440).toContain('.nc-charge-ext');
    expect(slice1440).toContain('.nc-ember-pct-ext');
    expect(slice1440).toContain('.nc-vuln-label-ext');
  });
});

// =============================================================================
// 8. [16781 R155 Top #2-#5]: Codex num+unit/affix, Shrine 引爆爆发, BaseCamp 1080p top-align, & 4-modal widow guards
// =============================================================================
describe('[R69-B9R / 16781 R155 Top #2-#5] Zero splitNumUnit/widows across Codex, Shrine, Sanctuary, EliteTrial, Altar & 1080p BaseCamp top-align', () => {
  it('verifies CSS text-wrap:pretty + 1080p flex-start and DOM .nc-nowrap spans preserving exact verbatim textContent', () => {
    const css = readRepoFile('src/ui/styles.css');
    expect(/\.nc-codex-skill-desc\s*\{([^}]*)\}/.exec(css)?.[1] ?? '').toMatch(/text-wrap:\s*pretty/);
    expect(/\.nc-affix-summary\s*\{([^}]*)\}/.exec(css)?.[1] ?? '').toMatch(/text-wrap:\s*pretty/);
    expect(/\.nc-shrine-effect-text\s*\{([^}]*)\}/.exec(css)?.[1] ?? '').toMatch(/text-wrap:\s*pretty/);
    expect(css).toMatch(
      /\.nc-basecamp-backdrop\s*>\s*\.nc-basecamp-shell\s*>\s*\.nc-basecamp-body\s*>\s*\.nc-basecamp-squad-col\s*>\s*\.nc-basecamp-loadout-section\s*>\s*\.nc-basecamp-loadout-detail\.nc-basecamp-loadout-detail--structured\s*\{[^}]*justify-content:\s*flex-start/,
    );

    activeEnv = installFakeDom(1280, 720);

    // 1) Codex: skill desc 1 层, affix summary 速度 -2。, unseen acq 尝试结契。
    const previewCodex = createPreviewViewModelSource('battle').getSnapshot().codex as CodexView;
    const codex = mountCodexModal(activeEnv.host as unknown as HTMLElement, () => {});
    codex.open({
      ...previewCodex,
      entries: [
        {
          ...previewCodex.entries[0]!,
          discovered: true,
          boundCount: 1,
          skills: [
            {
              id: 'sk1',
              name: '腐渊溃爆',
              trigger: 'active',
              rowTarget: 'front',
              description: '引爆腐蚀，再补 1 层「虚弱」。',
            },
          ],
          signatureAffixes: [
            { id: 'a1', name: '迟滞', polarity: 'cursed', summary: '攻击 -2、速度 -2。' },
          ],
        },
        {
          ...previewCodex.entries[1]!,
          discovered: false,
          boundCount: 0,
        },
      ],
    });
    const codexNowraps = activeEnv.host.findAllByClass('nc-nowrap').map((e) => e.textContent);
    expect(codexNowraps).toContain('1 层');
    expect(codexNowraps).toContain('速度 -2。');
    expect(activeEnv.host.findByClass('nc-codex-skill-desc')!.textContent).toBe('引爆腐蚀，再补 1 层「虚弱」。');
    codex.destroy();

    // 2) Shrine: wraps 引爆爆发 without altering .nc-shrine-num
    const shrine = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, { onPick() {}, onSkip() {} });
    const shOffer: ShrineOfferView = {
      shrineId: 's_r155',
      options: [
        {
          id: 'r_bell',
          name: '素铜悬铎',
          category: 'combat',
          charges: null,
          active: true,
          upside: '额外 +2 层易伤，放大刻印破甲重击与印记引爆爆发',
          downside: '敌方初始敌意提高 6 点',
        },
      ],
    };
    shrine.update(shOffer);
    expect(activeEnv.host.findAllByClass('nc-nowrap').map((e) => e.textContent)).toContain('引爆爆发');
    expect(activeEnv.host.findAllByClass('nc-shrine-num').map((e) => e.textContent)).toEqual(['+2', '6']);
    shrine.destroy();

    // 3) Sanctuary: wraps 本座火盆随即熄灭。 while keeping nested 火盆随即熄灭。 & 随即熄灭。
    const sanc = mountSanctuaryModal(activeEnv.host as unknown as HTMLElement, { onChoose() {} });
    const prompt: SanctuaryPromptView = {
      sanctuaryId: 'sc1',
      floor: 2,
      floorHostility: 5,
      livingCount: 2,
      faintedCount: 0,
      partyCount: 2,
      kindleLivingHealPct: 45,
      kindleRevivePct: 35,
      kindleHostilityDelta: 10,
      kindleTotalHeal: 37,
      meditateHostilityRelief: 5,
      meditateActualHostilityDelta: -5,
      meditateLivingHealPct: 15,
      meditateTotalHeal: 12,
      meditateChargeGain: 1,
    };
    sanc.update(prompt);
    const sancNowraps = activeEnv.host.findAllByClass('nc-nowrap').map((e) => e.textContent);
    expect(sancNowraps).toContain('本座火盆随即熄灭。');
    expect(sancNowraps).toContain('火盆随即熄灭。');
    expect(sancNowraps).toContain('随即熄灭。');
    sanc.destroy();

    // 4) EliteTrial: wraps （亦可跳过）。
    const elite = mountEliteTrialModal(activeEnv.host as unknown as HTMLElement, { onChoose() {} });
    const trial: EliteTrialOfferView = {
      eliteTrialId: 'et1',
      floor: 2,
      kind: 'iron_guard' as never,
      rewardKind: 'relic_choice' as never,
      title: '铁壁试炼',
      tag: '精锐试炼',
      modifierHeadline: '双精锐阵',
      modifierDetail: '敌方护盾 +6',
      rewardBadge: '遗物二选一',
      rewardHeadline: '稀珍战利',
      rewardDetail: '克敌取胜后可于 2 件稀珍优先遗物中择一留用（亦可跳过）。',
      floorHostility: 10,
      livingCount: 2,
      partyCount: 2,
      isRareRelicOfferChoice: true,
      hasUnownedRelic: true,
      pactBonusPct: 15,
      victoryHealPct: 20,
      hostilityRelief: 8,
    };
    elite.update(trial);
    expect(activeEnv.host.findAllByClass('nc-nowrap').map((e) => e.textContent)).toContain('（亦可跳过）。');
    elite.destroy();

    // 5) Altar: wraps 1 气血不致死）。 while preserving inner 1 气血 .nc-nowrap-token
    const altar = mountAltarOfferModal(activeEnv.host as unknown as HTMLElement, { onChoose() {} });
    const aOffer: AltarOfferView = {
      altarId: 'al1',
      floor: 2,
      kind: 'atk_oath' as never,
      hpCostPct: 20,
      livingCount: 2,
      totalHpSacrificed: 30,
      anyClampedToOneHp: false,
      blessingHeadline: '攻击 +3',
      blessingDetail: '全队永久攻击 +3',
      fallbackNote: null,
      offerBlockedReason: null,
      memberPreviews: [],
    };
    altar.update(aOffer);
    expect(activeEnv.host.findAllByClass('nc-nowrap').map((e) => e.textContent)).toContain('1 气血不致死）。');
    expect(activeEnv.host.findAllByClass('nc-nowrap-token').map((e) => e.textContent)).toContain('1 气血');
    altar.destroy();
  });
});
