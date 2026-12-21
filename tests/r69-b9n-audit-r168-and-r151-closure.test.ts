/**
 * Push #60 (R69-B9N) RED-FIRST Closure Suite:
 * - Strict 5-Class Audit R168 (`[R168-1..6]`):
 *   1. [R168-1][P1]: All 5 dungeon POI offer modals (`altarOfferModal`, `eliteTrialModal`,
 *      `sanctuaryModal`, `shrineOfferModal`, `vaultOfferModal`) route every callback read through
 *      `try/catch` + `typeof === 'function'` helpers, surviving revoked Proxy / throwing getters.
 *   2. [R168-2][P1]: `hud.ts` `update(vm, options)` snapshots all 6 `options` fields ONCE via
 *      `isSafeHudRecord` + `safeHudProp` (zero TOCTOU multi-reads / revoked Proxy crashes) and
 *      reads `nextPartyUnits[inspectedPartySlot]` via `safeHudHasIndex`/`safeHudProp`.
 *   3. [R168-3][P1]: `bossStage.ts` `SHIELD_HATCH` raises alpha to `>= 0.56` so diagonal hatch
 *      lines over `PALETTE.jadeBright` (`#7AD4C8`) clear `>= 3.0:1` across all 13 vision models.
 *   4. [R168-4][P1]: `styles.css` extends `:where(:has(> .nc-floor-chip:nth-child(7)))` 7+-chip
 *      compaction into `@media (min-width: 1440px)`, `@media (max-height: 780px)`, and
 *      `@media (max-width: 780px), (max-height: 660px)` (1440x900, 1440x720, 1024x640 parity).
 *   5. [R168-5][P2]: `ExploreScene.ts` `drawStairsPromptPill(..., unlocked=false, isFinalFloor=true)`
 *      shows final-floor locked exit copy `'通关出口被终夜镇守封印 · 尚不可归营'`.
 *   6. [R168-6][P2] + [16781 R151 #1][P1]: Removes dead `scroll-snap-type` from `.nc-battle-log-drawer`
 *      and `.nc-pact-popover`, includes `.nc-target-pop-switcher` / `.nc-target-pop-stats` /
 *      `.nc-target-pop-affixes` in `.nc-target-popover` snap targets, and aligns `scroll-padding-top`
 *      with per-breakpoint padding so opening `05b` stays strictly at `scrollTop=0`.
 * - 16781 Visual QA R151 Top-2/#3/#4:
 *   7. R151 #2: Restores `.nc-ember-pct-ext` & `.nc-vuln-label-ext` inline on `>=1121px` 720p
 *      crowded battle slots when no `.nc-switch-badge:not([hidden])` is shown (preserving `r69-b8h/b9k/b9l`).
 *   8. R151 #3: `hud.ts` gates minimap legend `出口` unlocked jade halo on `floorTelemetry.stairsStatus`
 *      not being `'undiscovered'` or `'locked_boss'` (zero false unlocked ring on `石阶·未寻`).
 *   9. R151 #4: Adds `text-wrap: pretty`/`balance` to `.nc-altar-leave-note`, `.nc-elite-trial-*`,
 *      `.nc-settlement-growth-item`, and `.nc-codex-acq-text`.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { drawBossHudBar } from '../src/render/bossStage';
import { PALETTE, hexToRgb } from '../src/render/palette';
import { mountAltarOfferModal } from '../src/ui/altarOfferModal';
import { mountEliteTrialModal } from '../src/ui/eliteTrialModal';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type {
  AltarOfferView,
  EliteTrialOfferView,
  SanctuaryPromptView,
  ShrineOfferView,
  UiViewModel,
  VaultPromptView,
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
const parseRgba = (style: string): { rgb: Rgb; alpha: number } | null => {
  const m = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)$/.exec(style.trim());
  if (m) return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: Number(m[4]) };
  if (/^#[0-9a-fA-F]{6}$/.test(style.trim())) return { rgb: toRgb(style.trim()), alpha: 1 };
  return null;
};

// Minimal Fake DOM
type Listener = (ev: unknown) => void;
interface CanvasOp {
  readonly kind: 'fill' | 'stroke';
  readonly style: string;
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
  readonly canvasOps: CanvasOp[] = [];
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
    const payload = {
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {},
      stopImmediatePropagation() {},
      ...ev,
    };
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
      const stack: Array<{ f: string; s: string; a: number; lw: number }> = [];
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
        save() { stack.push({ f: fillStyle, s: strokeStyle, a: globalAlpha, lw: lineWidth }); },
        restore() {
          const s = stack.pop();
          if (s) {
            fillStyle = s.f;
            strokeStyle = s.s;
            globalAlpha = s.a;
            lineWidth = s.lw;
          }
        },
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
        fill() { ops.push({ kind: 'fill', style: fillStyle }); },
        stroke() { ops.push({ kind: 'stroke', style: strokeStyle }); },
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
    dispatchKey(key: string, code: string) {
      const set = winListeners.get('keydown');
      if (!set) return;
      const ev = {
        key,
        code,
        repeat: false,
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        target: body,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      for (const fn of [...set]) fn(ev);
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
  return { host, fakeWin };
}

// =============================================================================
// 1. [R168-1][P1]: All 5 Dungeon POI Offer Modals Survive Revoked Callbacks Proxy
// =============================================================================

describe('Push #60 [R168-1][P1]: all 5 dungeon POI offer modals survive revoked callbacks Proxy', () => {
  it('survives clicks and keydowns with revoked callbacks Proxy across altar, eliteTrial, sanctuary, shrine, and vault modals', () => {
    const env = installFakeDom();
    const revCb = Proxy.revocable(
      {
        onChoose: () => {},
        onPick: () => {},
        onSkip: () => {},
        onUiSound: () => {},
      },
      {},
    );
    revCb.revoke();

    // 1. AltarOfferModal
    const altar = mountAltarOfferModal(env.host as unknown as HTMLElement, revCb.proxy as never);
    try {
      const offer: AltarOfferView = {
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
      altar.update(offer);
      expect(() => env.fakeWin.dispatchKey('ArrowRight', 'ArrowRight')).not.toThrow();
      expect(() => env.fakeWin.dispatchKey('Escape', 'Escape')).not.toThrow();
      expect(() => env.host.findByClass('nc-altar-leave-btn')?.dispatch('click')).not.toThrow();
    } finally {
      altar.destroy();
    }

    // 2. EliteTrialModal
    const elite = mountEliteTrialModal(env.host as unknown as HTMLElement, revCb.proxy as never);
    try {
      const trial: EliteTrialOfferView = {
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
      elite.update(trial);
      expect(() => env.fakeWin.dispatchKey('ArrowRight', 'ArrowRight')).not.toThrow();
      expect(() => env.fakeWin.dispatchKey('Escape', 'Escape')).not.toThrow();
    } finally {
      elite.destroy();
    }

    // 3. SanctuaryModal
    const sanc = mountSanctuaryModal(env.host as unknown as HTMLElement, revCb.proxy as never);
    try {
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
      expect(() => env.fakeWin.dispatchKey('ArrowRight', 'ArrowRight')).not.toThrow();
      expect(() => env.fakeWin.dispatchKey('Escape', 'Escape')).not.toThrow();
    } finally {
      sanc.destroy();
    }

    // 4. ShrineOfferModal
    const shrine = mountShrineOfferModal(env.host as unknown as HTMLElement, revCb.proxy as never);
    try {
      const offer: ShrineOfferView = {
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
      shrine.update(offer);
      expect(() => env.fakeWin.dispatchKey('Tab', 'Tab')).not.toThrow();
      expect(() => env.fakeWin.dispatchKey('1', 'Digit1')).not.toThrow();
      expect(() => env.fakeWin.dispatchKey('Escape', 'Escape')).not.toThrow();
      expect(() => env.host.findByClass('nc-shrine-card')?.dispatch('click')).not.toThrow();
      expect(() => env.host.findByClass('nc-shrine-skip-btn')?.dispatch('click')).not.toThrow();
    } finally {
      shrine.destroy();
    }

    // 5. VaultOfferModal
    const vault = mountVaultOfferModal(env.host as unknown as HTMLElement, revCb.proxy as never);
    try {
      const offer: VaultPromptView = {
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
      vault.update(offer);
      expect(() => env.fakeWin.dispatchKey('ArrowRight', 'ArrowRight')).not.toThrow();
      expect(() => env.fakeWin.dispatchKey('Escape', 'Escape')).not.toThrow();
    } finally {
      vault.destroy();
    }
  });
});

// =============================================================================
// 2. [R168-2][P1] & [16781 R151 #3][P2]: HUD Options Single-Read Proxy Guard & Minimap Legend Undiscovered Gate
// =============================================================================

describe('Push #60 [R168-2][P1] & [R151 #3][P2]: hud.update options single-read/Proxy hardening & exit legend undiscovered gate', () => {
  it('survives revoked options Proxy, reads each options field <= 1 time per update(), survives throwing party index getter, and hides unlocked jade ring on 出口 legend when stairsStatus is undiscovered', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement);
    try {
      const battleVm = createPreviewViewModelSource('battle').getSnapshot();

      // A. Revoked options Proxy must not throw
      const revOpts = Proxy.revocable({ isPreview: false, battleHudAlpha: 1 }, {});
      revOpts.revoke();
      expect(() => hud.update(battleVm, revOpts.proxy as never)).not.toThrow();

      // B. Single-read counting options Proxy (<= 1 read per property in one update)
      const readCounts: Record<string, number> = {};
      const countedOpts = new Proxy(
        {
          isPreview: false,
          inBattleOutro: false,
          battleHudAlpha: 1,
          motionMode: 'full' as const,
          reducedStimulus: false,
          osReducedMotion: false,
        },
        {
          get(target, prop, receiver) {
            if (typeof prop === 'string') {
              readCounts[prop] = (readCounts[prop] ?? 0) + 1;
            }
            return Reflect.get(target, prop, receiver);
          },
        },
      );
      hud.update(battleVm, countedOpts);
      for (const [key, count] of Object.entries(readCounts)) {
        expect(count, `options.${key} read count must be <= 1`).toBeLessThanOrEqual(1);
      }

      // C. Throwing party index getter during inspected party slot Phase 1 read must not throw
      const partyStrip = env.host.findByClass('nc-party-strip')!;
      const firstSlot = env.host.findByClass('nc-party-slot')!;
      partyStrip.dispatch('contextmenu', { target: firstSlot });
      const hostileParty = new Proxy([...battleVm.party], {
        get(target, prop, receiver) {
          if (prop === '0') throw new Error('boom_party_0');
          return Reflect.get(target, prop, receiver);
        },
      });
      expect(() =>
        hud.update({ ...battleVm, party: hostileParty as unknown as UiViewModel['party'] }, { isPreview: false }),
      ).not.toThrow();

      // D. [R151 #3]: When floorTelemetry.stairsStatus === 'undiscovered', 出口 legend MUST NOT draw unlocked jadeBright halo ring
      const dungeonVm = createPreviewViewModelSource('dungeon').getSnapshot();
      const exitLegendItem = env.host
        .findAllByClass('nc-legend-item')
        .find((el) => el.dataset.legendMarker === 'exit')!;
      const exitLegendCanvas = exitLegendItem.findByClass('nc-legend-canvas')!;

      // First unlock (explicit unlocked telemetry) -> jade ring drawn
      hud.update(
        {
          ...dungeonVm,
          phase: 'explore',
          battle: null,
          dungeon: {
            ...dungeonVm.dungeon!,
            stairsUnlocked: true,
            floorTelemetry: {
              ...(dungeonVm.dungeon!.floorTelemetry ?? {
                exploredPct: 50,
                remainingRoamers: 2,
                discoveredUnclaimedRelics: 1,
                discoveredUnclaimedSanctuaries: 1,
                stairsLabel: '石阶·已启',
              }),
              stairsStatus: 'unlocked',
            },
          },
        },
        { isPreview: false },
      );
      expect(
        exitLegendCanvas.canvasOps.some(
          (op) => op.kind === 'stroke' && op.style.toUpperCase() === PALETTE.jadeBright.toUpperCase(),
        ),
      ).toBe(true);

      // Now switch to undiscovered (石阶·未寻, even if stairsUnlocked === true on F1) -> NO jade ring drawn!
      exitLegendCanvas.canvasOps.length = 0;
      hud.update(
        {
          ...dungeonVm,
          phase: 'explore',
          battle: null,
          dungeon: {
            ...dungeonVm.dungeon!,
            stairsUnlocked: true,
            floorTelemetry: {
              ...(dungeonVm.dungeon!.floorTelemetry ?? {
                exploredPct: 12,
                remainingRoamers: 4,
                discoveredUnclaimedRelics: 1,
                discoveredUnclaimedSanctuaries: 1,
                stairsLabel: '石阶·未寻',
              }),
              stairsStatus: 'undiscovered',
            },
          },
        },
        { isPreview: false },
      );
      expect(
        exitLegendCanvas.canvasOps.some(
          (op) => op.kind === 'stroke' && op.style.toUpperCase() === PALETTE.jadeBright.toUpperCase(),
        ),
      ).toBe(false);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 3. [R168-3][P1]: bossStage.ts SHIELD_HATCH >= 3.0:1 Across All 13 Vision Models
// =============================================================================

describe('Push #60 [R168-3][P1]: bossStage SHIELD_HATCH clears >= 3.0:1 across all 13 models over PALETTE.jadeBright', () => {
  it('strokes Boss shield bar hatch lines at >= 3.0:1 worst-case 13-model contrast over #7AD4C8', () => {
    const strokes: string[] = [];
    let fillStyle = '';
    let strokeStyle = '';
    const ctx = {
      get fillStyle() { return fillStyle; },
      set fillStyle(v: string) { fillStyle = v; },
      get strokeStyle() { return strokeStyle; },
      set strokeStyle(v: string) { strokeStyle = v; },
      globalAlpha: 1,
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'top',
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      quadraticCurveTo() {},
      rect() {},
      clip() {},
      fillRect() {},
      strokeRect() {},
      fill() {},
      stroke() { strokes.push(strokeStyle); },
      fillText() {},
      strokeText() {},
      setLineDash() {},
      measureText: (t: string) => ({ width: t.length * 7 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
    } as unknown as CanvasRenderingContext2D;

    drawBossHudBar(
      ctx,
      {
        archetypeId: 'f3_abyss',
        name: '渊蚀兽',
        title: '渊蚀守坛',
        clan: 'corrode',
        element: 'water',
        hp: 180,
        maxHp: 220,
        shield: 40,
        weakness: 0,
        enrageStacks: 0,
        effectiveHostility: 10,
        phase: 1,
        maxPhases: 2,
        phaseTitle: '渊潮凝盾',
        phaseThresholdsBp: [5000],
        statuses: [],
      } as never,
      0.5,
      true,
      1280,
    );

    const inkDeepRgb = toRgb(PALETTE.inkDeep);
    const jadeRgb = toRgb(PALETTE.jadeBright);
    const hatchStyle = strokes.find((s) => {
      const p = parseRgba(s);
      return p !== null && p.rgb[0] === inkDeepRgb[0] && p.rgb[1] === inkDeepRgb[1] && p.rgb[2] === inkDeepRgb[2] && p.alpha > 0.3 && p.alpha < 0.85;
    });
    expect(hatchStyle).toBeDefined();
    const parsed = parseRgba(hatchStyle!)!;
    const comp = overRgb(parsed.rgb, parsed.alpha, jadeRgb);
    expect(min13Contrast(comp, jadeRgb)).toBeGreaterThanOrEqual(3.0);
  });
});

// =============================================================================
// 4. [R168-4][P1], [R168-5][P2], [R168-6][P2], & [R151 #1/#2/#4]: CSS, Scroll-Snap, Copy & Redlines
// =============================================================================

describe('Push #60 [R168-4/5/6] & [16781 R151 #1/#2/#4]: responsive 7+-chip compaction, final-floor locked copy, scroll-snap fix & modal orphan-wrap balance', () => {
  it('enforces all Push #60 CSS, scroll-snap, final-floor locked stairs copy, and zero-imitation redlines', () => {
    const css = readRepoFile('src/ui/styles.css');

    // [R168-6] + [R151 #1]: Dead scroll-snap removed from battle-log-drawer & pact-popover;
    // .nc-target-popover includes .nc-target-pop-switcher/.nc-target-pop-stats/.nc-target-pop-affixes
    const drawerBlock = css.slice(css.indexOf('.nc-battle-log-drawer {'), css.indexOf('.nc-battle-log-drawer:focus-visible'));
    const pactBlock = css.slice(css.indexOf('.nc-pact-popover {'), css.indexOf('.nc-pact-popover:focus-visible'));
    expect(drawerBlock).not.toContain('scroll-snap-type');
    expect(pactBlock).not.toContain('scroll-snap-type');
    expect(css).toContain('.nc-target-popover > .nc-target-pop-switcher');
    expect(css).toContain('.nc-target-popover > .nc-target-pop-stats');
    expect(css).toContain('.nc-target-popover > .nc-target-pop-affixes');

    // [R168-4]: 7+-chip compaction present in base + 1440p + 780px + 720p + 660px + 1080p (at least 6 occurrences)
    const sevenChipMatches = css.match(/:where\(:has\(> \.nc-floor-chip:nth-child\(7\)\)\)/g) ?? [];
    expect(sevenChipMatches.length).toBeGreaterThanOrEqual(9);

    // [R151 #2]: Wide 720p (>=1121px) crowded battle slots without switchBadge keep full ember +N% & 易伤
    expect(css).toContain('.nc-slot-status-row--crowded:not(:has(> .nc-switch-badge:not([hidden]))) .nc-ember-pct-ext');
    expect(css).toContain('.nc-slot-status-row--crowded:not(:has(> .nc-switch-badge:not([hidden]))) .nc-vuln-label-ext');

    // [R151 #4]: Widow-free text-wrap on altar/elite-trial/settlement/codex modal descriptions
    expect(css).toMatch(/\.nc-altar-leave-note\s*\{[^}]*text-wrap:\s*(pretty|balance)/);
    expect(css).toMatch(/\.nc-elite-trial-reward-detail\s*\{[^}]*text-wrap:\s*(pretty|balance)/);
    expect(css).toMatch(/\.nc-elite-trial-modifier-detail\s*\{[^}]*text-wrap:\s*(pretty|balance)/);
    expect(css).toMatch(/\.nc-elite-trial-leave-note\s*\{[^}]*text-wrap:\s*(pretty|balance)/);
    expect(css).toMatch(/\.nc-settlement-growth-item\s*\{[^}]*text-wrap:\s*(pretty|balance)/);
    expect(css).toMatch(/\.nc-codex-acq-text\s*\{[^}]*text-wrap:\s*(pretty|balance)/);

    // [R168-5]: Final-floor locked stairs prompt pill uses victory-exit copy
    const sceneSrc = readRepoFile('src/scenes/ExploreScene.ts');
    expect(sceneSrc).toContain('通关出口被终夜镇守封印 · 尚不可归营');

    // Zero forbidden terms / star glyphs across all Push #60 touched files
    for (const rel of [
      'src/render/bossStage.ts',
      'src/scenes/ExploreScene.ts',
      'src/ui/altarOfferModal.ts',
      'src/ui/eliteTrialModal.ts',
      'src/ui/hud.ts',
      'src/ui/sanctuaryModal.ts',
      'src/ui/shrineOfferModal.ts',
      'src/ui/vaultOfferModal.ts',
      'src/ui/styles.css',
      'tests/r69-b9n-audit-r168-and-r151-closure.test.ts',
    ]) {
      const src = readRepoFile(rel);
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src.includes('\u2605'), `Forbidden star glyph in ${rel}`).toBe(false);
    }
  });
});
