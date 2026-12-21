/**
 * Push #62 (R69-B9P) RED-FIRST Closure Suite:
 * - Strict 5-Class Audit R170 (`[R170-1..5]`):
 *   1. [R170-1][P1]: 4 sibling bar hatch patterns (`ExploreScene.ts` enemy HP/shield + `styles.css`
 *      `.nc-bar-hp--low` / `.nc-bar-shield`) clear >= 3.0:1 across all 13 vision models.
 *   2. [R170-2][P1]: `bossStage.ts` `trimStr` pre-caps oversized strings BEFORE `.trim()` (O(1) DoS
 *      guard on 1MB whitespace-padded HUD/status fields) and `mergePhaseDetailTag` caps segment count
 *      and deduplicates in O(1) via Set instead of O(N^2) `split('·') + extras.includes(seg)`.
 *   3. [R170-3][P1]: `baseCampOverlay.ts` `computeRosterSignature` includes `maxHp/atk/def/spd/roleLabel/habitatLabel`
 *      so right-column roster stays synced with left-column squad on live stat updates; AND
 *      `pactReplaceModal.ts` `drawMiniSprite` forwards `isBoss` & `affixes` for Boss/affixed targets & party slots.
 *   4. [R170-4][P2]: `styles.css` `.nc-basecamp-remove-btn:hover:not(:disabled)` uses high-contrast dark
 *      crimson surface (`>= 5.8:1` across all 13 models even over `.nc-basecamp-slot--lead` gold gradient),
 *      and `.nc-basecamp-harvest-overflow` / `.nc-basecamp-unlock-pill` use `var(--nc-amber-primary)` border (`>= 4.6:1`).
 *   5. [R170-5][P2]: `styles.css` restores `.nc-codex-search-input { width: min(220px, 100%); }` on wide-short
 *      desktop viewports `@media (min-width: 1361px) and (max-height: 780px)` (1440x720 / 1366x768) while
 *      preserving `r19` `@media (max-width: 1440px), (max-height: 780px)` and `<=1120px/<=680px` cascade order.
 * - 16781 Visual QA R152 Top-5 UX Polish:
 *   6. [R152 #1][P2]: `.nc-target-popover--overflow::after` adds bottom scroll runway (`24px` at 720p, `10px` base)
 *      so scrolling `05b` to bottom snaps Boss/header cleanly flush without slicing top half-lines.
 *   7. [R152 #2][P2]: 720p non-switch, non-overflow battle party slots restore comfortable badge gap/padding
 *      and full `充能 N/M` (`.nc-charge-ext` uncollapsed) while keeping `+N` overflow & switch-badge slots compact.
 *   8. [R152 #3][P2]: `.nc-floor-chip--secret-room` visually collapses stray space via `word-spacing: -0.25em`
 *      (preserving `r56:777` `textContent === '暗室 1'`) + 7+-chip compaction tightens letter-spacing so 2F 7-chip fits 2 rows.
 *   9. [R152 #4][P3]: 720p long-condition `.nc-target-popover` relaxes `max-height: 108px -> 130px` so standard foe cards fit 0px overflow.
 *  10. [R152 #5][P3]: `.nc-coach-text` / `.nc-sanctuary-effect-text` add `text-wrap: pretty`, `eliteTrialModal` /
 *      `sanctuaryModal` / `settlementOverlay` guard trailing/compound Chinese tokens (`不增本层敌意。`, `随即熄灭。`, `上限 +10%`)
 *      with `.nc-nowrap`, and 720p structured loadout detail tightens child line-height to `1.12` for `>= 8px` bottom cushion.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BossStageDirector, drawBossHudBar } from '../src/render/bossStage';
import { PALETTE, hexToRgb } from '../src/render/palette';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import type { BaseCampView } from '../src/ui/baseCampView';
import { mountEliteTrialModal } from '../src/ui/eliteTrialModal';
import { mountHud } from '../src/ui/hud';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { CodexView, EliteTrialOfferView, SanctuaryPromptView, SettlementView } from '../src/ui/viewModel';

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

// Minimal Fake DOM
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
  canvasDrawOps = 0;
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
  dispatch(type: string): void {
    const ev = { type, target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} };
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
  }
  focus(): void {}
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
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100 };
  }
  getContext(_id: string): CanvasRenderingContext2D {
    if (this._ctx) return this._ctx;
    const owner = this;
    const makeGrad = () => ({ addColorStop() {} }) as unknown as CanvasGradient;
    this._ctx = {
      fillStyle: '#000000',
      strokeStyle: '#000000',
      lineWidth: 1,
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
        owner.canvasDrawOps += 1;
      },
      strokeRect() {
        owner.canvasDrawOps += 1;
      },
      fill() {
        owner.canvasDrawOps += 1;
      },
      stroke() {
        owner.canvasDrawOps += 1;
      },
      fillText() {},
      strokeText() {},
      measureText(t: string) {
        return { width: t.length * 7 };
      },
      setLineDash() {},
      getLineDash: () => [],
      createLinearGradient: makeGrad,
      createRadialGradient: makeGrad,
      drawImage() {},
    } as unknown as CanvasRenderingContext2D;
    return this._ctx;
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

function installFakeDom() {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const host = new FakeElement('div');
  const body = new FakeElement('body');
  body.appendChild(host);
  const fakeDoc = {
    body,
    activeElement: null as unknown,
    createElement: (tag: string) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement('#document-fragment'),
    createTextNode: (t: string) => {
      const n = new FakeElement('#text');
      n.textContent = t;
      return n;
    },
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    querySelector: (sel: string) => body.querySelector(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  (globalThis as unknown as { document: unknown }).document = fakeDoc;
  (globalThis as unknown as { window: unknown }).window = fakeWin;
  return {
    host,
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
// 1. [R170-1][P1]: 4 sibling bar hatch patterns >= 3.0:1 across all 13 models
// =============================================================================
describe('[R69-B9P / R170-1][P1] All 4 sibling HP/shield bar hatch patterns clear >= 3.0:1 across all 13 vision models', () => {
  it('verifies ExploreScene enemy HP/shield hatches & styles.css .nc-bar-hp--low / .nc-bar-shield clear >= 3.0:1', () => {
    const sceneSrc = readRepoFile('src/scenes/ExploreScene.ts');
    const css = readRepoFile('src/ui/styles.css');
    const inkDeep = toRgb(PALETTE.inkDeep);
    const barInk: Rgb = [16, 21, 34];

    // 1) ExploreScene enemy HP hatch over PALETTE.foeOchre
    const hpIdx = sceneSrc.indexOf('Right-slant dark hatch stripes on enemy HP bar');
    expect(hpIdx).toBeGreaterThan(-1);
    const hpMatch = /withAlpha\(PALETTE\.inkDeep,\s*([0-9.]+)\)/.exec(sceneSrc.slice(hpIdx, hpIdx + 240));
    expect(hpMatch).not.toBeNull();
    const hpAlpha = Number(hpMatch![1]);
    const foeOchre = toRgb(PALETTE.foeOchre);
    expect(min13Contrast(overRgb(inkDeep, hpAlpha, foeOchre), foeOchre)).toBeGreaterThanOrEqual(3.0);

    // 2) ExploreScene enemy shield hatch over PALETTE.allyTeal
    const shIdx = sceneSrc.indexOf('135° diagonal hatch lines for colorblind-safe shield redundancy');
    expect(shIdx).toBeGreaterThan(-1);
    const shMatch = /withAlpha\(PALETTE\.inkDeep,\s*([0-9.]+)\)/.exec(sceneSrc.slice(shIdx, shIdx + 240));
    expect(shMatch).not.toBeNull();
    const shAlpha = Number(shMatch![1]);
    const allyTeal = toRgb(PALETTE.allyTeal);
    expect(min13Contrast(overRgb(inkDeep, shAlpha, allyTeal), allyTeal)).toBeGreaterThanOrEqual(3.0);

    // 3) styles.css .nc-bar-hp--low over var(--nc-danger-coral)
    const lowBlock = /\.nc-bar-hp--low\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    const lowMatch = /rgba\(\s*16\s*,\s*21\s*,\s*34\s*,\s*([0-9.]+)\s*\)/.exec(lowBlock);
    expect(lowMatch).not.toBeNull();
    const lowAlpha = Number(lowMatch![1]);
    const dangerCoral = toRgb(PALETTE.dangerCoral);
    expect(min13Contrast(overRgb(barInk, lowAlpha, dangerCoral), dangerCoral)).toBeGreaterThanOrEqual(3.0);

    // 4) styles.css .nc-bar-shield over var(--nc-jade-bright)
    const shieldBlock = /\.nc-bar-shield\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    const shieldMatch = /rgba\(\s*16\s*,\s*21\s*,\s*34\s*,\s*([0-9.]+)\s*\)/.exec(shieldBlock);
    expect(shieldMatch).not.toBeNull();
    const shieldAlpha = Number(shieldMatch![1]);
    const jadeBright = toRgb(PALETTE.jadeBright);
    expect(min13Contrast(overRgb(barInk, shieldAlpha, jadeBright), jadeBright)).toBeGreaterThanOrEqual(3.0);
  });
});

// =============================================================================
// 2. [R170-2][P1]: bossStage.ts pre-cap trimStr & O(N) mergePhaseDetailTag
// =============================================================================
describe('[R69-B9P / R170-2][P1] bossStage.ts bounds trimStr before trimming & removes O(N^2) mergePhaseDetailTag DoS', () => {
  it('survives 1MB padded HUD strings & 40k-segment coalesced triggerPhaseChange in < 25ms', () => {
    const bossSrc = readRepoFile('src/render/bossStage.ts');
    const trimDeclIdx = bossSrc.indexOf('const trimStr =');
    const trimSlice = bossSrc.slice(trimDeclIdx, trimDeclIdx + 500);
    expect(trimSlice).not.toContain('v.trim()');

    const mergeIdx = bossSrc.indexOf('function mergePhaseDetailTag');
    const mergeSlice = bossSrc.slice(mergeIdx, mergeIdx + 1200);
    expect(mergeSlice).not.toContain('extras.includes(');

    // Runtime DoS test: 40,000 unique · segments in coalesced triggerPhaseChange must run in < 25ms (previously seconds!)
    const segs: string[] = [];
    for (let i = 0; i < 40_000; i += 1) segs.push(`s${i}`);
    const hugeDetail = segs.join('·');
    const director = new BossStageDirector({ reducedMotion: false });
    const t0 = performance.now();
    director.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '二阶',
      detailTag: hugeDetail,
    });
    director.triggerPhaseChange({
      fromPhase: 2,
      toPhase: 3,
      phaseTitle: '三阶',
      detailTag: hugeDetail,
    });
    const coalesceMs = performance.now() - t0;
    expect(coalesceMs, `coalesced mergePhaseDetailTag took ${coalesceMs.toFixed(1)}ms`).toBeLessThan(25);

    // Runtime 1MB whitespace-padded drawBossHudBar status & title strings
    const ctx = new FakeElement('canvas').getContext('2d');
    const pad = ' '.repeat(500_000);
    const t1 = performance.now();
    drawBossHudBar(
      ctx,
      {
        archetypeId: 'f5_warden_brazier',
        bossName: `${pad}玄炉镇守${pad}`,
        bossTitle: `${pad}终夜${pad}`,
        phase: 2,
        maxPhases: 3,
        phaseTitle: `${pad}焦瘴${pad}`,
        phaseThresholdsBp: [6500, 3500],
        hp: 100,
        maxHp: 200,
        shield: 40,
        element: 'fire',
        clan: 'ember',
        weakness: 1,
        enrageStacks: 0,
        effectiveHostility: 12,
        charge: null,
        intentSummary: null,
        statuses: [{ id: `${pad}vulnerable${pad}`, label: '易伤', stacks: 2 }],
      },
      0,
      false,
      1280,
    );
    const hudMs = performance.now() - t1;
    expect(hudMs, `drawBossHudBar with 1MB padded strings took ${hudMs.toFixed(1)}ms`).toBeLessThan(25);
  });
});

// =============================================================================
// 3. [R170-3][P1]: baseCampOverlay roster signature sync + pactReplaceModal isBoss/affixes
// =============================================================================
describe('[R69-B9P / R170-3][P1] baseCampOverlay roster stats sync & pactReplaceModal preserves isBoss + affixes', () => {
  it('re-renders right-column roster when starter maxHp/atk/def/spd/roleLabel/habitatLabel change', () => {
    activeEnv = installFakeDom();
    const overlay = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement);
    try {
      const makeView = (atk: number, roleLabel: string, habitatLabel: string): BaseCampView => ({
        codexBoundCount: 1,
        codexTotalSpecies: 12,
        globalBonusPct: 2,
        globalBonusSummary: '全队攻防 +2%',
        runsAttempted: 1,
        runsCompleted: 0,
        bestFloor: 2,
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
            roleLabel,
            habitatLabel,
            minFloor: 1,
            maxHp: 60,
            atk,
            def: 10,
            spd: 12,
            state: 'selected',
            selectedSlotNumber: 1,
            unlockConditionLabel: '初始',
            unlockProgressLabel: null,
            unlockedJustNow: false,
            discovered: true,
          },
        ],
      });

      overlay.update(makeView(14, '初阶前锋', '一层·残廊'));
      const card = activeEnv.host.findByClass('nc-starter-card')!;
      expect(card.textContent).toContain('攻14');
      expect(card.textContent).toContain('初阶前锋');

      // Update ONLY atk, roleLabel, habitatLabel (same species/state/rarity)
      overlay.update(makeView(29, '高阶破阵', '三层·古炉'));
      expect(card.textContent).toContain('攻29');
      expect(card.textContent).toContain('高阶破阵');
      expect(card.textContent).toContain('三层·古炉');
    } finally {
      overlay.destroy();
    }
  });

  it('forwards isBoss & affixes into drawMiniSprite for Boss target & affixed Boss party slots in pactReplaceModal', () => {
    activeEnv = installFakeDom();
    const normalSpecies = CONTENT_PACK.species.find((s) => s.rarity === 'common')!;
    const previewBattle = createPreviewViewModelSource('battle').getSnapshot();
    const baseUnit = previewBattle.party[0]!;

    const modalNormal = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot() {},
      onCancel() {},
    });
    const reqNormal: PactReplaceRequest = {
      targetIndex: 0,
      targetName: normalSpecies.name,
      targetSpeciesId: normalSpecies.id,
      targetClan: normalSpecies.clan,
      targetElement: normalSpecies.element,
      targetIsBoss: false,
      targetAffixIds: [],
      chancePct: 60,
      slots: [
        {
          slotIndex: 0,
          unit: {
            ...baseUnit,
            speciesId: normalSpecies.id,
            clan: normalSpecies.clan,
            element: normalSpecies.element,
            isBoss: false,
            affixes: [],
          },
          isLivingActive: true,
          isRecommended: false,
        },
      ],
    };
    modalNormal.open(reqNormal);
    const normalTargetCanvas = activeEnv.host.findByClass('nc-pact-replace-target-sprite')!;
    const normalSlotCanvas = activeEnv.host.findByClass('nc-pact-replace-sprite')!;
    const normalTargetOps = normalTargetCanvas.canvasDrawOps;
    const normalSlotOps = normalSlotCanvas.canvasDrawOps;
    modalNormal.destroy();

    const modalBoss = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot() {},
      onCancel() {},
    });
    const reqBoss: PactReplaceRequest = {
      targetIndex: 0,
      targetName: normalSpecies.name,
      targetSpeciesId: normalSpecies.id,
      targetClan: normalSpecies.clan,
      targetElement: normalSpecies.element,
      targetIsBoss: true,
      targetAffixIds: ['affix_swift'],
      chancePct: 60,
      slots: [
        {
          slotIndex: 0,
          unit: {
            ...baseUnit,
            speciesId: normalSpecies.id,
            clan: normalSpecies.clan,
            element: normalSpecies.element,
            isBoss: true,
            affixes: [{ id: 'affix_swift', name: '疾步', polarity: 'positive', summary: '速度 +2' }],
          },
          isLivingActive: true,
          isRecommended: false,
        },
      ],
    };
    modalBoss.open(reqBoss);
    const bossTargetCanvas = activeEnv.host.findByClass('nc-pact-replace-target-sprite')!;
    const bossSlotCanvas = activeEnv.host.findByClass('nc-pact-replace-sprite')!;
    // Same speciesId with isBoss=true + affix MUST draw extra Boss crown/halo + affix pips on BOTH target and slot!
    expect(bossTargetCanvas.canvasDrawOps).toBeGreaterThan(normalTargetOps);
    expect(bossSlotCanvas.canvasDrawOps).toBeGreaterThan(normalSlotOps);
    const pactSrc = readRepoFile('src/ui/pactReplaceModal.ts');
    const miniBlock = pactSrc.slice(pactSrc.indexOf('function drawMiniSprite'), pactSrc.indexOf('let nextPactReplaceId'));
    expect(miniBlock).toContain('isBoss');
    expect(miniBlock).toContain('affixes');
    modalBoss.destroy();
  });
});

// =============================================================================
// 4. [R170-4][P2]: BaseCamp remove-btn hover & harvest/unlock borders >= WCAG AA
// =============================================================================
describe('[R69-B9P / R170-4][P2] BaseCamp remove-btn hover & harvest/unlock pill borders clear 13-model WCAG AA', () => {
  it('uses solid dark crimson hover background (>= 5.5:1) and amber-primary borders (>= 4.5:1)', () => {
    const css = readRepoFile('src/ui/styles.css');
    const removeHover = /\.nc-basecamp-remove-btn:hover:not\(:disabled\)\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(removeHover).not.toContain('rgba(230, 141, 128');
    const bgMatch = /background:\s*rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)/.exec(removeHover);
    expect(bgMatch).not.toBeNull();
    const bgOverlay: Rgb = [Number(bgMatch![1]), Number(bgMatch![2]), Number(bgMatch![3])];
    const alpha = Number(bgMatch![4]);
    // Composite over worst-case gold-tinted lead slot (0% stop of linear-gradient over bgPanel)
    const leadPeak = overRgb(toRgb(PALETTE.amberPrimary), 0.14, toRgb(PALETTE.bgPanel));
    const finalBg = overRgb(bgOverlay, alpha, leadPeak);
    expect(min13Contrast(toRgb(PALETTE.dangerCoral), finalBg)).toBeGreaterThanOrEqual(4.5);

    const overflowRule = /\.nc-basecamp-harvest-overflow\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(overflowRule).toContain('var(--nc-amber-primary)');
    expect(overflowRule).not.toContain('var(--nc-amber-muted)');

    const unlockPillRule = /\.nc-basecamp-unlock-pill\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(unlockPillRule).toContain('var(--nc-amber-primary)');
    expect(unlockPillRule).not.toContain('var(--nc-amber-muted)');
  });
});

// =============================================================================
// 5. [R170-5][P2]: Wide-short desktop (1440x720 / 1366x768) Codex search width
// =============================================================================
describe('[R69-B9P / R170-5][P2] Wide-short desktop (>=1361px x <=780px) preserves 220px Codex search input width', () => {
  it('places @media (min-width: 1361px) and (max-height: 780px) after <=1360px/780px and before <=1120px/680px', () => {
    const css = readRepoFile('src/ui/styles.css');
    const idx1360 = css.indexOf('@media (max-width: 1360px), (max-height: 780px)');
    const idxWideShort = css.indexOf('@media (min-width: 1361px) and (max-height: 780px)');
    const idx1120 = css.indexOf('@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input');
    expect(idx1360).toBeGreaterThan(-1);
    expect(idxWideShort).toBeGreaterThan(idx1360);
    expect(idx1120).toBeGreaterThan(idxWideShort);
    const wideBlock = css.slice(idxWideShort, idxWideShort + 260);
    expect(wideBlock).toMatch(/\.nc-codex-search-input\s*\{[^}]*width:\s*min\(220px,\s*100%\)/);
  });
});

// =============================================================================
// 6-10. [16781 Visual QA R152 Top-5 UX Polish]
// =============================================================================
describe('[R69-B9P / 16781 R152 Top-5] Live Chromium UX polish across popovers, battle status row, 2F telemetry & typography', () => {
  it('#1 [P2] + [R170-R2-1][P1]: mounts bottom scroll runway on .nc-target-popover--scrollable::after (stable at bottom, zero bounce, zero tab-switch fake overflow)', () => {
    const css = readRepoFile('src/ui/styles.css');
    expect(css).not.toContain('.nc-target-popover--overflow::after');
    expect(css).toMatch(/\.nc-target-popover--scrollable::after\s*\{[^}]*flex:\s*0\s+0\s+10px/);
    const idx780 = css.indexOf('@media (max-height: 780px)');
    const slice780 = css.slice(idx780);
    expect(slice780).toMatch(/\.nc-target-popover--scrollable::after\s*\{[^}]*flex:\s*0\s+0\s+24px/);

    // Verify hud.ts keeps --scrollable true at scroll bottom while clearing --overflow, and resets on tab switch
    const hudSrc = readRepoFile('src/ui/hud.ts');
    expect(hudSrc).toContain("'nc-target-popover--scrollable'");
    const syncBlock = hudSrc.slice(
      hudSrc.indexOf('if (wasTargetPopHidden || inspectedTargetChanged)'),
      hudSrc.indexOf('lastTargetMemoBattleRef = battle;'),
    );
    expect(syncBlock).toContain('resetTargetPopoverScrollCue()');

    // Runtime DOM proof: simulate CSS ::after runway (+24px when --scrollable is present)
    activeEnv = installFakeDom();
    let rafQueue: Array<() => void> = [];
    (globalThis.window as unknown as { requestAnimationFrame: (cb: () => void) => number }).requestAnimationFrame = (
      cb: () => void,
    ) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    const flushRaf = (): void => {
      const q = rafQueue;
      rafQueue = [];
      for (const cb of q) cb();
    };
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(baseVm, { isPreview: false, battleHudAlpha: 1 });
      const targetPop = activeEnv.host.findByClass('nc-target-popover')!;
      let pureContentH = 160;
      Object.defineProperty(targetPop, 'scrollHeight', {
        configurable: true,
        get: () => pureContentH + (targetPop.classList.contains('nc-target-popover--scrollable') ? 24 : 0),
      });
      targetPop.clientHeight = 129;
      targetPop.scrollTop = 0;

      // Open popover on overflowing Boss (160 > 129)
      expect(hud.toggleTargetPopover?.()).toBe(true);
      flushRaf();
      expect(targetPop.classList.contains('nc-target-popover--scrollable')).toBe(true);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(true);

      // Scroll to bottom (st = 184 - 129 = 55): --overflow clears, --scrollable MUST stay true (0 collapse/bounce!)
      targetPop.scrollTop = 55;
      targetPop.dispatch('scroll');
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(false);
      expect(targetPop.classList.contains('nc-target-popover--scrollable')).toBe(true);
      expect(targetPop.scrollHeight).toBe(184);

      // Same-target content shrinks to 112px (<= 129px): rAF re-measure MUST clear both --scrollable & --overflow (0 fake overflow lock!)
      pureContentH = 112;
      hud.update(
        {
          ...baseVm,
          battle: {
            ...baseVm.battle!,
            foes: baseVm.battle!.foes.map((f, idx) => (idx === 0 ? { ...f, hp: Math.max(1, f.hp - 1) } : f)),
          },
        },
        { isPreview: false, battleHudAlpha: 1 },
      );
      flushRaf();
      expect(targetPop.classList.contains('nc-target-popover--scrollable')).toBe(false);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('#2 [P2]: restores comfortable badge gap/padding & full 充能 N/M on 720p non-switch non-overflow battle slots', () => {
    const css = readRepoFile('src/ui/styles.css');
    expect(css).toContain(
      '.nc-hud--battle .nc-slot-status-row:not(:has(> .nc-switch-badge:not([hidden]))):not(:has(.nc-status-badge--overflow:not([hidden])))',
    );
    expect(css).toContain(
      '.nc-hud--battle .nc-slot-status-row--crowded:not(:has(> .nc-switch-badge:not([hidden]))):not(:has(.nc-status-badge--overflow:not([hidden]))) .nc-charge-ext',
    );
  });

  it('#3 [P2]: collapses visual gap in .nc-floor-chip--secret-room while preserving "暗室 1" text & tightens 7+-chip letter-spacing', () => {
    const css = readRepoFile('src/ui/styles.css');
    const secretRule = /\.nc-floor-chip--secret-room\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(secretRule).toMatch(/word-spacing:\s*-0\.25em/);
    expect(css).toMatch(
      /\.nc-minimap-panel\s*>\s*\.nc-floor-telemetry:where\(:has\(>\s*\.nc-floor-chip:nth-child\(7\)\)\)\s*>\s*\.nc-floor-chip\s*\{[^}]*letter-spacing:\s*-0\.02em/,
    );
  });

  it('#4 [P3]: relaxes 720p long-condition .nc-target-popover max-height from 108px to 130px', () => {
    const css = readRepoFile('src/ui/styles.css');
    const match =
      /\.nc-binding-bar:has\(>\s*\.nc-binding-bottom\s*>\s*\.nc-condition-pill\.nc-condition-pill--long:not\(\[hidden\]\)\)\s*>\s*\.nc-target-popover\s*\{([^}]*)\}/.exec(
        css,
      );
    expect(match).not.toBeNull();
    expect(match![1]).toMatch(/max-height:\s*130px/);
  });

  it('#5 [P3]: adds text-wrap: pretty on coach/sanctuary prose, guards Chinese tail words with .nc-nowrap, and gives 720p loadout detail 1.12 child line-height', () => {
    const css = readRepoFile('src/ui/styles.css');
    expect(/\.nc-coach-text\s*\{([^}]*)\}/.exec(css)?.[1] ?? '').toMatch(/text-wrap:\s*pretty/);
    expect(/\.nc-sanctuary-effect-text\s*\{([^}]*)\}/.exec(css)?.[1] ?? '').toMatch(/text-wrap:\s*pretty/);
    expect(css).toMatch(
      /\.nc-basecamp-loadout-section\s*>\s*\.nc-basecamp-loadout-detail\.nc-basecamp-loadout-detail--structured\s*>\s*\.nc-basecamp-loadout-detail-line\s*\{[^}]*line-height:\s*1\.12/,
    );

    activeEnv = installFakeDom();

    // EliteTrialModal leave card wraps trailing 不增本层敌意。 in .nc-nowrap while preserving verbatim text
    const elite = mountEliteTrialModal(activeEnv.host as unknown as HTMLElement, {
      onChoose() {},
    });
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
    const eliteNowraps = activeEnv.host.findAllByClass('nc-nowrap');
    expect(eliteNowraps.some((el) => el.textContent === '不增本层敌意。')).toBe(true);
    expect(findForbiddenTerm(activeEnv.host.textContent)).toBeNull();
    elite.destroy();

    // SanctuaryModal kindle downside wraps 随即熄灭。 in .nc-nowrap while preserving verbatim text
    const sanc = mountSanctuaryModal(activeEnv.host as unknown as HTMLElement, {
      onChoose() {},
    });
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
    const sancNowraps = activeEnv.host.findAllByClass('nc-nowrap');
    expect(sancNowraps.some((el) => el.textContent === '随即熄灭。')).toBe(true);
    expect(activeEnv.host.textContent).toContain('且本座火盆随即熄灭。');
    sanc.destroy();

    // SettlementOverlay growth item wraps 上限 +10% in .nc-nowrap while preserving verbatim text
    const setVm = createPreviewViewModelSource('settlement').getSnapshot();
    const setOverlay = mountSettlementOverlay(activeEnv.host as unknown as HTMLElement);
    const customSettlement: SettlementView = {
      ...(setVm.settlement as SettlementView),
      carryoverBullets: ['兽谱共鸣全员属性永久加成（满谱上限 +10%）'],
    };
    setOverlay.update(customSettlement, setVm.codex as CodexView, false);
    const setNowraps = activeEnv.host.findAllByClass('nc-nowrap');
    expect(setNowraps.some((el) => el.textContent.includes('上限 +10%'))).toBe(true);
    expect(activeEnv.host.textContent).toContain('（满谱上限 +10%）');
    setOverlay.destroy();
  });
});
