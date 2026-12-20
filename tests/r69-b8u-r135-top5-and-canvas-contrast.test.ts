/**
 * R69-B8U (Push #41 — Close Live 16781 Visual QA R135 Top-1..5):
 *
 * 1. R135 Top #1 (Ugliest #1 — Normal foe [T] popover @ 720p ov=22px & 2.3px half-glyph chop):
 *    - `.nc-target-popover > .nc-target-pop-clan` switches to horizontal baseline-aligned flex row
 *      (`flex-direction: row; flex-wrap: wrap; align-items: baseline; gap: 2px 6px; padding: 3px 7px;`)
 *      with non-shrinking `.nc-target-pop-section-label` (`flex-shrink: 0`) and wrapping
 *      `.nc-target-pop-clan-line` (`flex: 1 1 0; min-width: 0`), plus `<=780px` compact `padding: 2px 6px`
 *      so 1F-3F normal foes drop from 152px to <=130px (ov=0, 0 half-glyph chop) while preserving
 *      base `.nc-target-pop-clan` and all locked tests.
 * 2. R135 Top #2 (Ugliest #2 — Battle Canvas 1080p 1.5x bilinear <3.0:1 strokes):
 *    - `bossStage.ts` `drawBossChargeStrip`: separates pulsing `CHARGE_TINT` fill (`baseAlpha * pulse`)
 *      from non-dimmed `.5`-aligned `1.5px` `PALETTE.dangerCoral` outer border (`baseAlpha` full opacity,
 *      clearing >=3.37:1 across all 13 vision models at worst-case 0.75 bilinear vs charge strip [39,40,59]).
 *    - `ExploreScene.ts` `drawFoePrimaryPlate` (unselected border), `drawBackFoeMiniPlate` (`已退场` dead plate),
 *      and `drawCuePill` + overflow `+N` pill: `.5`-aligned `>=1.5px` strokes with zero hot-path `withAlpha()`
 *      allocations and high-contrast `#8CA4D4` / full-opacity clan tones clearing >=3.2:1..>=3.77:1 across
 *      all 13 vision models at 0.75 bilinear.
 * 3. R135 Top #3 (Ugliest #3 — `06-codex` left species grid bottom hard-cut @ 720p & 1080p):
 *    - Adds explicit `.nc-codex-grid-scroll-cue` (`↓ 下滑浏览更多夜兽`, `aria-hidden="true"`, `pointer-events: none`,
 *      42px solid-bottom curtain `rgba(11,15,26,0.99)`) inside `.nc-codex-grid-wrap`, synced with
 *      `setGridHasMoreBelow` (zero extra layout reads, preserves `.nc-codex-grid-wrap::after` `28px` and
 *      `.nc-codex-grid-wrap > .nc-codex-grid-pane` `padding-bottom: 30px` contracts for `r69-b8g`/`r69-b8j`).
 * 4. R135 Top #4 (Global 1-2px CJK glyph-bottom clipping across all 40 screens):
 *    - Lifts base `.nc-slot-affixes > .nc-affix-chip` (`line-height: 1.38`) and `<=780px`
 *      `.nc-party-slot .nc-slot-name` (`1.32`), `.nc-slot-affixes .nc-affix-chip` (`1.38`), and
 *      `.nc-skill-popover--has-impact .nc-skill-pop-head > .nc-skill-pop-title` (`1.32`) while preserving
 *      `@media (max-height: 660px)` `line-height: 1.1` contract (`r69-b8f`).
 * 5. R135 Top #5 (`11-shrine-modal` resonance preview dashed border 2.05:1 < 3.0:1):
 *    - Lifts `.nc-shrine-synergy-row > .nc-shrine-synergy-bonus--teaser` border to `#8CA4D4`
 *      (>=5.77:1 across all 13 vision models against `--nc-bg-panel` and `--nc-ink-deep`).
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

import { findForbiddenTerm } from '../src/data/index';
import { drawBossHudBar, type BossStageHudView } from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UnitView } from '../src/ui/viewModel';

// =============================================================================
// Helpers (True 13-Model WCAG Vision + CSS Parser + Minimal Fake DOM)
// =============================================================================

const REPO_ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function normalizeSel(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

function extractAllExactRuleBlocks(css: string, targetSelector: string): string[] {
  const normTarget = normalizeSel(targetSelector);
  const results: string[] = [];
  let idx = 0;
  while (idx < css.length) {
    const open = css.indexOf('{', idx);
    if (open < 0) break;
    const header = css.slice(idx, open).trim();
    let depth = 1;
    let pos = open + 1;
    while (pos < css.length && depth > 0) {
      if (css[pos] === '{') depth += 1;
      else if (css[pos] === '}') depth -= 1;
      pos += 1;
    }
    const body = css.slice(open + 1, pos - 1);
    if (header.startsWith('@media')) {
      results.push(...extractAllExactRuleBlocks(body, targetSelector));
    } else if (!header.startsWith('@')) {
      const sels = header.split(',').map(normalizeSel);
      if (sels.includes(normTarget)) results.push(body);
    }
    idx = pos;
  }
  return results;
}

function extractMediaBlocks(css: string, mediaCondition: string): string {
  const results: string[] = [];
  let idx = 0;
  while (idx < css.length) {
    const mIdx = css.indexOf(mediaCondition, idx);
    if (mIdx < 0) break;
    const open = css.indexOf('{', mIdx);
    if (open < 0) break;
    let depth = 1;
    let pos = open + 1;
    while (pos < css.length && depth > 0) {
      if (css[pos] === '{') depth += 1;
      else if (css[pos] === '}') depth -= 1;
      pos += 1;
    }
    results.push(css.slice(open + 1, pos - 1));
    idx = pos;
  }
  return results.join('\n');
}

type Rgb = readonly [number, number, number];

function lin(c: number): number {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
function invLin(l: number): number {
  const c = Math.max(0, Math.min(1, l));
  return (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055) * 255;
}
function lum(rgb: Rgb): number {
  return 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
}
function cr(a: Rgb, b: Rgb): number {
  const l1 = lum(a);
  const l2 = lum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
function over(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}
function mulRgb(rgb: Rgb, m: readonly number[]): Rgb {
  return [
    Math.max(0, Math.min(255, rgb[0] * m[0]! + rgb[1] * m[1]! + rgb[2] * m[2]!)),
    Math.max(0, Math.min(255, rgb[0] * m[3]! + rgb[1] * m[4]! + rgb[2] * m[5]!)),
    Math.max(0, Math.min(255, rgb[0] * m[6]! + rgb[1] * m[7]! + rgb[2] * m[8]!)),
  ];
}
function mulLinearRgb(rgb: Rgb, m: readonly number[]): Rgb {
  const r = lin(rgb[0]);
  const g = lin(rgb[1]);
  const b = lin(rgb[2]);
  return [
    invLin(r * m[0]! + g * m[1]! + b * m[2]!),
    invLin(r * m[3]! + g * m[4]! + b * m[5]!),
    invLin(r * m[6]! + g * m[7]! + b * m[8]!),
  ];
}

const CVD_MATRICES: readonly (readonly number[])[] = [
  [0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998],
  [0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881],
  [1.255528, -0.076749, -0.178779, -0.078411, 0.930809, 0.147602, 0.004733, 0.691367, 0.3039],
  [0.567, 0.433, 0, 0.558, 0.442, 0, 0, 0.242, 0.758],
  [0.625, 0.375, 0, 0.7, 0.3, 0, 0, 0.3, 0.7],
  [0.95, 0.05, 0, 0, 0.433, 0.567, 0, 0.475, 0.525],
];

function minContrastAll13Models(fg: Rgb, bg: Rgb): number {
  let minVal = cr(fg, bg);
  for (const m of CVD_MATRICES) {
    minVal = Math.min(minVal, cr(mulLinearRgb(fg, m), mulLinearRgb(bg, m)));
    minVal = Math.min(minVal, cr(mulRgb(fg, m), mulRgb(bg, m)));
  }
  return minVal;
}

class FakeClassList {
  private readonly set = new Set<string>();
  constructor(initial = '') {
    for (const part of initial.split(/\s+/)) {
      if (part) this.set.add(part);
    }
  }
  add(...tokens: string[]): void {
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        return false;
      }
      this.set.add(token);
      return true;
    }
    if (force) this.set.add(token);
    else this.set.delete(token);
    return force;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
  toString(): string {
    return Array.from(this.set).join(' ');
  }
}

class FakeElement {
  public readonly tagName: string;
  public classList = new FakeClassList();
  public children: FakeElement[] = [];
  public parentElement: FakeElement | null = null;
  public attributes = new Map<string, string>();
  public style: Record<string, string> = {};
  public dataset: Record<string, string> = {};
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public value = '';
  public scrollHeight = 0;
  public clientHeight = 0;
  public scrollTop = 0;
  public width = 0;
  public height = 0;
  private _text = '';
  private readonly listeners = new Map<string, Array<(ev: unknown) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  get className(): string {
    return this.classList.toString();
  }
  set className(v: string) {
    this.classList = new FakeClassList(v);
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this._text = v ?? '';
    this.children = [];
  }
  appendChild<T extends FakeElement>(child: T): T {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  removeChild<T extends FakeElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentElement = null;
    return child;
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentElement = null;
    this.children = [];
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    this.parentElement?.removeChild(this);
  }
  setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  dispatchEvent(ev: { type: string }): void {
    for (const fn of this.listeners.get(ev.type) ?? []) fn(ev);
  }
  focus(): void {}
  getBoundingClientRect(): DOMRect {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) };
  }
  getContext(): CanvasRenderingContext2D {
    return {
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      closePath() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      clip() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
      translate() {},
      scale() {},
      rotate() {},
      setLineDash() {},
      fillText() {},
      strokeText() {},
      measureText(t: string) {
        return { width: t.length * 8 };
      },
      createLinearGradient() {
        return { addColorStop() {} };
      },
      createRadialGradient() {
        return { addColorStop() {} };
      },
      drawImage() {},
    } as unknown as CanvasRenderingContext2D;
  }
  findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }
}

interface ActiveEnv {
  host: FakeElement;
  flushAllRafs: () => void;
  dispatchWindowKeyDown: (ev: { key: string; code?: string }) => void;
  restore: () => void;
}

let activeEnv: ActiveEnv | null = null;

function installFakeEnv(): ActiveEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const host = new FakeElement('div');
  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;
  const fakeDoc = {
    createElement: (tag: string) => new FakeElement(tag),
    createTextNode: (t: string) => {
      const el = new FakeElement('#text');
      el.textContent = t;
      return el;
    },
    activeElement: null as FakeElement | null,
    body: host,
    addEventListener() {},
    removeEventListener() {},
  };
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    requestAnimationFrame(cb: FrameRequestCallback): number {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      rafQueue.delete(id);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    getComputedStyle: () => ({ paddingBottom: '12px' }),
  };
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  return {
    host,
    flushAllRafs() {
      let guard = 0;
      while (rafQueue.size > 0 && guard < 16) {
        guard += 1;
        const entries = Array.from(rafQueue.entries());
        rafQueue.clear();
        for (const [, cb] of entries) cb(16 * guard);
      }
    },
    dispatchWindowKeyDown(ev: { key: string; code?: string }) {
      const fullEv = { ...ev, preventDefault() {}, stopPropagation() {} };
      for (const fn of winListeners.get('keydown') ?? []) fn(fullEv);
    },
    restore() {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

afterEach(() => {
  if (activeEnv) {
    activeEnv.restore();
    activeEnv = null;
  }
});

interface RecordedStroke {
  strokeStyle: string;
  lineWidth: number;
  globalAlpha: number;
  pts: Array<{ x: number; y: number }>;
}

function createStrokeSpyCtx() {
  const strokes: RecordedStroke[] = [];
  const ops: Array<{ op: 'strokeRect' | 'fillRect'; x: number; y: number; w: number; h: number; style: string; lw?: number }> = [];
  let curPts: Array<{ x: number; y: number }> = [];
  const ctxObj = {
    font: '12px sans-serif',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    miterLimit: 10,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save() {},
    restore() {},
    beginPath() {
      curPts = [];
    },
    moveTo(x: number, y: number) {
      curPts.push({ x, y });
    },
    lineTo(x: number, y: number) {
      curPts.push({ x, y });
    },
    quadraticCurveTo(_cx: number, _cy: number, x: number, y: number) {
      curPts.push({ x, y });
    },
    closePath() {},
    rect() {},
    clip() {},
    arc() {},
    translate() {},
    scale() {},
    rotate() {},
    setLineDash() {},
    fill() {},
    stroke() {
      strokes.push({
        strokeStyle: this.strokeStyle,
        lineWidth: this.lineWidth,
        globalAlpha: this.globalAlpha,
        pts: [...curPts],
      });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      ops.push({ op: 'fillRect', x, y, w, h, style: this.fillStyle });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      ops.push({ op: 'strokeRect', x, y, w, h, style: this.strokeStyle, lw: this.lineWidth });
      strokes.push({
        strokeStyle: this.strokeStyle,
        lineWidth: this.lineWidth,
        globalAlpha: this.globalAlpha,
        pts: [
          { x, y },
          { x: x + w, y },
          { x: x + w, y: y + h },
          { x, y: y + h },
        ],
      });
    },
    fillText() {},
    strokeText() {},
    measureText(t: string) {
      return { width: t.length * 8 };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
  };
  return { ctx: ctxObj as unknown as CanvasRenderingContext2D, strokes, ops };
}

// =============================================================================
// 1. R135 Top #1 (Ugliest #1): Normal Foe [T] Popover Inline Clan Row @ 720p
// =============================================================================

describe('[R69-B8U #1] R135 Top #1: Inline .nc-target-pop-clan row eliminates 720p ov=22px & 2.3px half-glyph chop', () => {
  it('lays out .nc-target-popover > .nc-target-pop-clan as a baseline horizontal flex row with compact <=780px padding', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const clanRule = extractAllExactRuleBlocks(css, '.nc-target-popover > .nc-target-pop-clan').join('\n');
    expect(clanRule).toMatch(/flex-direction:\s*row/);
    expect(clanRule).toMatch(/flex-wrap:\s*wrap/);
    expect(clanRule).toMatch(/align-items:\s*baseline/);
    expect(clanRule).toMatch(/padding:\s*3px\s+7px/);

    const labelRule = extractAllExactRuleBlocks(
      css,
      '.nc-target-popover > .nc-target-pop-clan > .nc-target-pop-section-label',
    ).join('\n');
    expect(labelRule).toMatch(/flex-shrink:\s*0/);

    const lineRule = extractAllExactRuleBlocks(
      css,
      '.nc-target-popover > .nc-target-pop-clan > .nc-target-pop-clan-line',
    ).join('\n');
    expect(lineRule).toMatch(/flex:\s*1\s+1\s+0/);
    expect(lineRule).toMatch(/min-width:\s*0/);

    // [R145-2][P1]: 2nd+ clan mechanic lines wrap full-width instead of squeezing into narrow columns
    const multiLineRule = extractAllExactRuleBlocks(
      css,
      '.nc-target-popover > .nc-target-pop-clan > .nc-target-pop-clan-line:nth-of-type(n + 2)',
    ).join('\n');
    expect(multiLineRule).toMatch(/flex:\s*1\s+0\s+100%/);

    const m780 = extractMediaBlocks(css, '@media (max-height: 780px)');
    const clan780 = extractAllExactRuleBlocks(m780, '.nc-target-popover > .nc-target-pop-clan').join('\n');
    expect(clan780).toMatch(/padding:\s*2px\s+6px/);
    expect(clan780).toMatch(/line-height:\s*1\.15/);
  });
});

// =============================================================================
// 2. R135 Top #2 (Ugliest #2): Battle Canvas 1080p 1.5x Bilinear Border Contrast
// =============================================================================

describe('[R69-B8U #2] R135 Top #2: Battle & Boss Canvas strokes clear true 13-model >=3.0:1 at 1080p 1.5x bilinear', () => {
  it('strokes drawBossChargeStrip outer dangerCoral border at full baseAlpha (un-dimmed by pulse=0.70) on .5 centers >=1.5px', () => {
    const spy = createStrokeSpyCtx();
    const chargingBoss: BossStageHudView = {
      archetypeId: 'f3_abyss',
      bossName: '焦瘴古兽',
      bossTitle: '镇渊瘴兽',
      clan: 'corrode',
      element: 'fire',
      hp: 120,
      maxHp: 220,
      shield: 0,
      phase: 2,
      maxPhases: 2,
      phaseTitle: '焦瘴合围',
      phaseThresholdsBp: [5000],
      weakness: 0,
      enrageStacks: 0,
      effectiveHostility: 2,
      statuses: [],
      isSelectedTarget: true,
      hasLivingAdds: false,
      charge: {
        ultimateId: 'f3_abyss_ult',
        ultimateName: '焦瘴覆阵',
        element: 'fire',
        remainingTurns: 2,
        targetSummary: '全阵',
        interruptLabel: '再施弱即破',
        pierceShield: true,
      },
      intentSummary: '蓄力中',
    };
    // Choose time where sin(safeTime * 4.5) = -1 -> pulse = 0.70 (minimum trough!)
    const troughTime = (3 * Math.PI) / (2 * 4.5);
    drawBossHudBar(spy.ctx, chargingBoss, troughTime, false, 1280);

    const outerChargeBorder = spy.strokes.find(
      (s) =>
        s.strokeStyle === PALETTE.dangerCoral &&
        s.pts.length === 8 &&
        Math.max(...s.pts.map((p) => p.x)) - Math.min(...s.pts.map((p) => p.x)) > 400,
    );
    expect(outerChargeBorder, 'Expected full-width dangerCoral charge-strip chamfer border').toBeDefined();
    expect(outerChargeBorder!.globalAlpha).toBeCloseTo(1.0, 4);
    expect(outerChargeBorder!.lineWidth).toBeGreaterThanOrEqual(1.5);
    for (const pt of outerChargeBorder!.pts) {
      expect(Math.abs((((pt.x % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
      expect(Math.abs((((pt.y % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
    }

    // True 13-model worst-case 0.75 bilinear over charge strip [39, 40, 59] >= 3.3:1
    const chargeBg: Rgb = [39, 40, 59];
    const dangerCoral: Rgb = [230, 141, 128];
    expect(minContrastAll13Models(over(dangerCoral, 0.75, chargeBg), chargeBg)).toBeGreaterThanOrEqual(3.3);
  });

  it('[R144-1] strokes Boss HUD outer frame, HP bar border, slain phase seal & slain pill at >=1.5px on .5 centers with #8CA4D4 (13-model >=3.8:1)', () => {
    const spyLive = createStrokeSpyCtx();
    const liveBoss: BossStageHudView = {
      archetypeId: 'f3_abyss',
      bossName: '焦瘴古兽',
      bossTitle: '镇渊瘴兽',
      clan: 'corrode',
      element: 'fire',
      hp: 150,
      maxHp: 220,
      shield: 0,
      phase: 1,
      maxPhases: 2,
      phaseTitle: '焦瘴初起',
      phaseThresholdsBp: [5000],
      weakness: 0,
      enrageStacks: 0,
      effectiveHostility: 0,
      statuses: [],
      isSelectedTarget: false,
      hasLivingAdds: false,
      charge: null,
      intentSummary: '单攻前排',
    };
    drawBossHudBar(spyLive.ctx, liveBoss, 0.5, false, 1280);
    // Outer frame (width > 400, 8-pt chamfer) + HP bar strokeRect (4-pt, width > 120) both #8CA4D4 >= 1.5px on .5 centers
    const outerFrame = spyLive.strokes.find(
      (s) =>
        s.strokeStyle.toUpperCase() === '#8CA4D4' &&
        s.pts.length === 8 &&
        Math.max(...s.pts.map((p) => p.x)) - Math.min(...s.pts.map((p) => p.x)) > 400,
    );
    expect(outerFrame, 'Boss HUD outer frame must stroke #8CA4D4 on .5 centers >=1.5px').toBeDefined();
    expect(outerFrame!.lineWidth).toBeGreaterThanOrEqual(1.5);
    for (const pt of outerFrame!.pts) {
      expect(Math.abs((((pt.x % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
      expect(Math.abs((((pt.y % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
    }
    const hpBarFrame = spyLive.strokes.find(
      (s) =>
        s.strokeStyle.toUpperCase() === '#8CA4D4' &&
        s.pts.length === 4 &&
        Math.max(...s.pts.map((p) => p.x)) - Math.min(...s.pts.map((p) => p.x)) > 120,
    );
    expect(hpBarFrame, 'Boss HP bar outer frame must stroke #8CA4D4 >=1.5px').toBeDefined();
    expect(hpBarFrame!.lineWidth).toBeGreaterThanOrEqual(1.5);

    // Slain Boss: outer frame + phase seal + 已伏诛 pill + HP bar frame all #8CA4D4 >= 1.5px on .5 centers ([R144-1] + [R145-4])
    const spySlain = createStrokeSpyCtx();
    drawBossHudBar(spySlain.ctx, { ...liveBoss, hp: 0, resolvedOutcome: 'slain' }, 0.5, false, 1280);
    const brightSlain = spySlain.strokes.filter(
      (s) => s.strokeStyle.toUpperCase() === '#8CA4D4' && s.pts.length === 8,
    );
    expect(brightSlain.length).toBeGreaterThanOrEqual(3);
    for (const s of brightSlain) {
      expect(s.lineWidth).toBeGreaterThanOrEqual(1.5);
      for (const pt of s.pts) {
        expect(Math.abs((((pt.x % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
        expect(Math.abs((((pt.y % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
      }
    }
    const slainHpFrame = spySlain.strokes.find(
      (s) =>
        s.strokeStyle.toUpperCase() === '#8CA4D4' &&
        s.pts.length === 4 &&
        Math.max(...s.pts.map((p) => p.x)) - Math.min(...s.pts.map((p) => p.x)) > 120,
    );
    expect(slainHpFrame, 'Slain Boss HP bar outer frame must stroke #8CA4D4 >=1.5px (not borderSubtle)').toBeDefined();

    // [R145-4][P1] Pacted Boss: outer frame + phase seal + 已结契 pill + HP bar frame all PALETTE.jadeBright >= 1.5px (not jadeMid/borderSubtle)
    const spyPacted = createStrokeSpyCtx();
    drawBossHudBar(spyPacted.ctx, { ...liveBoss, hp: 0, resolvedOutcome: 'pacted' }, 0.5, false, 1280);
    const jadePactedChamfers = spyPacted.strokes.filter(
      (s) => s.strokeStyle === PALETTE.jadeBright && s.pts.length === 8 && s.lineWidth >= 1.5,
    );
    expect(jadePactedChamfers.length).toBeGreaterThanOrEqual(3);
    const pactedHpFrame = spyPacted.strokes.find(
      (s) =>
        s.strokeStyle === PALETTE.jadeBright &&
        s.pts.length === 4 &&
        s.lineWidth >= 1.5 &&
        Math.max(...s.pts.map((p) => p.x)) - Math.min(...s.pts.map((p) => p.x)) > 120,
    );
    expect(pactedHpFrame, 'Pacted Boss HP bar outer frame must stroke PALETTE.jadeBright >=1.5px').toBeDefined();

    const panelBg: Rgb = [25, 34, 56];
    expect(minContrastAll13Models(over([140, 164, 212], 0.75, panelBg), panelBg)).toBeGreaterThanOrEqual(3.8);
    expect(minContrastAll13Models(over([122, 212, 200], 0.75, panelBg), panelBg)).toBeGreaterThanOrEqual(3.9);
  });

  it('[R135 Top #2 + R144-2] strokes ExploreScene enemy plate, status chips, intent strip, KO back plate & dividers, turn rail, ally key badges, and clan cue pills at >=1.5px on .5 centers with 0 withAlpha', () => {
    const scene = new ExploreScene() as unknown as {
      drawEnemyStatusPlate: (...args: unknown[]) => void;
      drawBackFoeMiniPlate: (...args: unknown[]) => void;
      drawUnitClanTelemetryRibbon: (...args: unknown[]) => void;
      drawBackAllyKeyBadge: (...args: unknown[]) => void;
      drawFixedTurnOrderRail: (...args: unknown[]) => void;
    };

    const vmSnapBase = createPreviewViewModelSource('battle').getSnapshot();
    const baseFoe = vmSnapBase.battle!.foes[0]!;
    const foeUnit: UnitView = {
      ...baseFoe,
      instanceId: 'foe-1',
      name: '檐鸣兽',
      clan: 'echo',
      element: 'metal',
      side: 'foe',
      row: 'front',
      hp: 40,
      maxHp: 60,
      shield: 0,
      weakness: 0,
      statuses: [{ id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' }],
      isBoss: false,
      clanTelemetry: {
        emberStacks: 1,
        emberBonusPct: 10,
        corrodeStacks: 2,
        corrodeDefShred: 3,
        corrodeEotDamage: 5,
        sealStacks: 0,
        sealSlow: 0,
        echoStacks: 1,
        pendingEcho: 0,
      },
    };

    // 1) Unselected normal drawEnemyStatusPlate (outer frame + inline status chip + HP bar + basic intent strip)
    const spyPlate = createStrokeSpyCtx();
    scene.drawEnemyStatusPlate(
      spyPlate.ctx,
      foeUnit,
      {
        actorInstanceId: 'foe-1',
        skillId: 'strike',
        skillName: '普攻',
        kind: 'attack',
        targetRow: 'front',
        damage: 10,
        hits: 1,
        actsFirst: false,
        summary: '单攻前排',
      },
      0,
      0,
      false,
      0,
    );
    const primaryBright = spyPlate.strokes.filter((s) => s.strokeStyle.toUpperCase() === '#8CA4D4');
    // Outer frame + HP bar + basic intent strip => >= 3
    expect(primaryBright.length).toBeGreaterThanOrEqual(3);
    for (const s of primaryBright) {
      expect(s.lineWidth).toBeGreaterThanOrEqual(1.5);
      for (const pt of s.pts) {
        expect(Math.abs((((pt.x % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
        expect(Math.abs((((pt.y % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
      }
    }
    const inlineStatusChip = spyPlate.strokes.find((s) => s.strokeStyle === PALETTE.clanCorrode);
    expect(inlineStatusChip, 'Inline status chip must stroke at full opacity PALETTE.clanCorrode (no withAlpha)').toBeDefined();
    expect(inlineStatusChip!.lineWidth).toBeGreaterThanOrEqual(1.5);
    for (const pt of inlineStatusChip!.pts) {
      expect(Math.abs((((pt.x % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
      expect(Math.abs((((pt.y % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
    }

    // 1b) [R145-6][P2]: Defeated drawEnemyStatusPlate intent strip preserves 20px fillRect (r69-b8d) and under-strokes opaque 2px #8CA4D4 BEFORE R44-locked 2px borderStrong@0.86 (composited [106.5,128.7,174.2] -> >=3.67:1 outside & >=3.89:1 inside across all 13 models!)
    const spyDefeatedPlate = createStrokeSpyCtx();
    scene.drawEnemyStatusPlate(spyDefeatedPlate.ctx, { ...foeUnit, hp: 0 }, null, 0, 0, false, 0);
    expect(spyDefeatedPlate.strokes.filter((s) => s.strokeStyle.toUpperCase() === '#8CA4D4' && s.lineWidth >= 1.5).length).toBeGreaterThanOrEqual(3);
    const underStrokeIdx = spyDefeatedPlate.ops.findIndex(
      (o) => o.op === 'strokeRect' && o.lw === 2 && o.style.toUpperCase() === '#8CA4D4',
    );
    const r44StrokeIdx = spyDefeatedPlate.ops.findIndex(
      (o, idx) => idx > underStrokeIdx && o.op === 'strokeRect' && o.lw === 2 && o.style.includes('rgba('),
    );
    expect(underStrokeIdx, 'Defeated intent strip must under-stroke opaque 2px #8CA4D4').toBeGreaterThan(-1);
    expect(r44StrokeIdx, 'Defeated intent strip must layer R44 borderStrong@0.86 after opaque #8CA4D4').toBeGreaterThan(underStrokeIdx);
    const compositedKoBorder = over([101, 123, 168], 0.86, [140, 164, 212]);
    expect(minContrastAll13Models(compositedKoBorder, [18.6, 25.7, 43.8])).toBeGreaterThanOrEqual(3.6);
    expect(minContrastAll13Models(compositedKoBorder, [14.7, 20.9, 35.2])).toBeGreaterThanOrEqual(3.8);

    // 2) Knocked-out back-row mini plate (`已退场`) + live back-row divider
    const deadBackFoe: UnitView = { ...foeUnit, instanceId: 'foe-2', name: '简印兽', row: 'back', hp: 0 };
    const spyDead = createStrokeSpyCtx();
    scene.drawBackFoeMiniPlate(spyDead.ctx, deadBackFoe, BATTLE_STAGE_SLOTS.foeBack, null, false);
    const deadStroke = spyDead.strokes.find((s) => s.strokeStyle.toUpperCase() === '#8CA4D4');
    expect(deadStroke, 'Knocked-out back-row plate must stroke with #8CA4D4 (not rgba borderStrong)').toBeDefined();
    expect(deadStroke!.lineWidth).toBeGreaterThanOrEqual(1.5);
    for (const pt of deadStroke!.pts) {
      expect(Math.abs((((pt.x % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
      expect(Math.abs((((pt.y % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
    }

    const spyLiveBack = createStrokeSpyCtx();
    scene.drawBackFoeMiniPlate(spyLiveBack.ctx, { ...foeUnit, row: 'back' }, BATTLE_STAGE_SLOTS.foeBack, null, false);
    const dividerStroke = spyLiveBack.strokes.find((s) => s.pts.length === 2 && s.lineWidth >= 2.5);
    expect(dividerStroke, 'Back-row mini plate row divider must preserve R64 borderStrong@0.96 with lineWidth >= 2.5').toBeDefined();
    expect(minContrastAll13Models(over([101, 123, 168], 0.96 * (11 / 12), [14, 20, 34]), [14, 20, 34])).toBeGreaterThanOrEqual(3.2);

    // 3) Clan status cue pills (`鸣×1·引爆` / `蚀×2...` + overflow `+N`)
    const spyRibbon = createStrokeSpyCtx();
    scene.drawUnitClanTelemetryRibbon(spyRibbon.ctx, {
      unit: { ...foeUnit, side: 'ally' },
      pos: BATTLE_STAGE_SLOTS.allyFront,
      size: 96,
      isFront: true,
      slotIndex: 0,
    });
    const emberStroke = spyRibbon.strokes.find((s) => s.strokeStyle === PALETTE.clanEmber);
    const corrodeStroke = spyRibbon.strokes.find((s) => s.strokeStyle === PALETTE.clanCorrode);
    const ovStroke = spyRibbon.strokes.find((s) => s.strokeStyle.toUpperCase() === '#8CA4D4');
    expect(emberStroke, 'drawCuePill must stroke at full opacity PALETTE.clanEmber (no withAlpha)').toBeDefined();
    expect(corrodeStroke, 'drawCuePill must stroke at full opacity PALETTE.clanCorrode (no withAlpha)').toBeDefined();
    expect(ovStroke, 'Clan ribbon overflow +N pill must stroke with #8CA4D4').toBeDefined();
    for (const s of [emberStroke!, corrodeStroke!, ovStroke!]) {
      expect(s.lineWidth).toBeGreaterThanOrEqual(1.5);
      for (const pt of s.pts) {
        expect(Math.abs((((pt.x % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
        expect(Math.abs((((pt.y % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
      }
    }

    // 4) Back ally key badges (living amberPrimary + fainted borderStrong per r22 contract, pixel-aligned on .5 centers eliminating 50% AA smear)
    const spyAllyAlive = createStrokeSpyCtx();
    scene.drawBackAllyKeyBadge(spyAllyAlive.ctx, {
      unit: { ...foeUnit, side: 'ally', row: 'back', hp: 30 },
      pos: BATTLE_STAGE_SLOTS.allyBack,
      size: 72,
      isFront: false,
      slotIndex: 1,
    });
    const aliveBadge = spyAllyAlive.strokes.find((s) => s.strokeStyle === PALETTE.amberPrimary);
    expect(aliveBadge, 'Living back ally badge must stroke amberPrimary on .5 centers').toBeDefined();
    expect(aliveBadge!.lineWidth).toBe(1);
    for (const pt of aliveBadge!.pts) {
      expect(Math.abs((((pt.x % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
      expect(Math.abs((((pt.y % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
    }
    const spyAllyFaint = createStrokeSpyCtx();
    scene.drawBackAllyKeyBadge(spyAllyFaint.ctx, {
      unit: { ...foeUnit, side: 'ally', row: 'back', hp: 0 },
      pos: BATTLE_STAGE_SLOTS.allyBack,
      size: 72,
      isFront: false,
      slotIndex: 1,
    });
    // [R145-5][P2]: Fainted back-ally badge under-strokes 2px #8CA4D4 ring BEFORE r22-locked 1px borderStrong rim (combined 1080p bilinear >=3.82:1 across all 13 models!)
    const faintUnderRing = spyAllyFaint.strokes.find((s) => s.strokeStyle.toUpperCase() === '#8CA4D4' && s.lineWidth === 2);
    expect(faintUnderRing, 'Fainted back ally badge must under-stroke 2px #8CA4D4 ring').toBeDefined();
    const faintBadge = spyAllyFaint.strokes.find((s) => s.strokeStyle === PALETTE.borderStrong);
    expect(faintBadge, 'Fainted back ally badge must stroke PALETTE.borderStrong on .5 centers').toBeDefined();
    expect(faintBadge!.lineWidth).toBe(1);
    expect(spyAllyFaint.strokes.indexOf(faintUnderRing!)).toBeLessThan(spyAllyFaint.strokes.indexOf(faintBadge!));
    for (const pt of faintBadge!.pts) {
      expect(Math.abs((((pt.x % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
      expect(Math.abs((((pt.y % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
    }
    const combinedRim: Rgb = [
      (2 / 3) * 101 + (1 / 3) * 140,
      (2 / 3) * 123 + (1 / 3) * 164,
      (2 / 3) * 168 + (1 / 3) * 212,
    ];
    expect(minContrastAll13Models(combinedRim, [28, 36, 56])).toBeGreaterThanOrEqual(3.8);

    // 5) Turn order rail outer frame in normal non-boss battle -> #8CA4D4 >=1.5px on .5 centers
    const spyRail = createStrokeSpyCtx();
    const vmSnap = createPreviewViewModelSource('battle').getSnapshot();
    scene.drawFixedTurnOrderRail(spyRail.ctx, vmSnap.battle!, false);
    const railStroke = spyRail.strokes.find(
      (s) =>
        s.strokeStyle.toUpperCase() === '#8CA4D4' &&
        Math.max(...s.pts.map((p) => p.x)) - Math.min(...s.pts.map((p) => p.x)) >= 200,
    );
    expect(railStroke, 'Normal battle turn-order rail must stroke #8CA4D4 >=1.5px on .5 centers').toBeDefined();
    expect(railStroke!.lineWidth).toBeGreaterThanOrEqual(1.5);
    for (const pt of railStroke!.pts) {
      expect(Math.abs((((pt.x % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
      expect(Math.abs((((pt.y % 1) + 1) % 1) - 0.5)).toBeLessThan(1e-6);
    }

    // True 13-model 0.75 bilinear contrast assertions against battle floor [28, 36, 56]
    const battleFloor: Rgb = [28, 36, 56];
    expect(minContrastAll13Models(over([140, 164, 212], 0.75, battleFloor), battleFloor)).toBeGreaterThanOrEqual(3.5);
    expect(minContrastAll13Models(over([140, 180, 236], 0.75, battleFloor), battleFloor)).toBeGreaterThanOrEqual(4.0);
    expect(minContrastAll13Models(over([138, 199, 164], 0.75, battleFloor), battleFloor)).toBeGreaterThanOrEqual(4.0);
    expect(minContrastAll13Models(over([230, 140, 103], 0.75, battleFloor), battleFloor)).toBeGreaterThanOrEqual(3.2);
  });
});

// =============================================================================
// 2b. [R144-3][P2]: Single-read TOCTOU Hardening in pactReplaceModal & hud
// =============================================================================

describe('[R69-B8U #2b] [R144-3][P2]: Single-read snapshots on pactReplaceModal signature & hud.ts pact breakdown', () => {
  it('reads request.recommendedSlotIndex and slot.unit once per buildPactRequestSignature pass and never throws on flipping slot.unit getter', () => {
    activeEnv = installFakeEnv();
    const vmSnap = createPreviewViewModelSource('battle').getSnapshot();
    const modal = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot: () => {},
      onCancel: () => {},
    });
    try {
      let recReads = 0;
      let unitReads = 0;
      const baseUnit: UnitView = vmSnap.party[0]!;
      const slot0: Record<string, unknown> = { slotIndex: 0, isLivingActive: true, isRecommended: false };
      Object.defineProperty(slot0, 'unit', {
        enumerable: true,
        get() {
          unitReads += 1;
          return unitReads <= 2 ? baseUnit : null;
        },
      });
      const req: Record<string, unknown> = {
        targetIndex: 0,
        targetName: '苔蚀兽',
        targetSpeciesId: 'corrode_moss',
        targetClan: 'corrode',
        targetElement: 'wood',
        chancePct: 60,
        slots: [slot0],
      };
      Object.defineProperty(req, 'recommendedSlotIndex', {
        enumerable: true,
        get() {
          recReads += 1;
          return 1;
        },
      });
      expect(() => modal.open(req as unknown as PactReplaceRequest)).not.toThrow();
      // Signature reads recommendedSlotIndex once (open also reads once in recommendation -> total <= 2);
      // slot.unit is single-read per pass (signature 1 + renderSlots single unified snapshot 1 -> total <= 2, zero TypeError on flipping getter!)
      expect(recReads).toBeLessThanOrEqual(2);
      expect(unitReads).toBeLessThanOrEqual(2);
    } finally {
      modal.destroy();
    }
  });

  it('[R145-3][P1]: Digit key handler never mis-confirms -1 (Codex-only) on flipping slot.slotIndex getter & syncPactPopover single-reads all 6 binding.* strings/counts', () => {
    activeEnv = installFakeEnv();
    const vmSnap = createPreviewViewModelSource('battle').getSnapshot();
    const selectedCalls: Array<[number, number]> = [];
    const modal = mountPactReplaceModal(activeEnv.host as unknown as HTMLElement, {
      onSelectSlot: (tIdx, rIdx) => selectedCalls.push([tIdx, rIdx]),
      onCancel: () => {},
    });
    try {
      let slotIdxReads = 0;
      const slot0: Record<string, unknown> = {
        unit: vmSnap.party[0]!,
        isLivingActive: false,
        isRecommended: true,
      };
      Object.defineProperty(slot0, 'slotIndex', {
        enumerable: true,
        get() {
          slotIdxReads += 1;
          // R69-B9G ([R161-6]): Single-read frozen snapshot reads slotIndex strictly once in open()
          // (0 re-reads on Digit1/confirmSlot), so flipping to -1 on read >=2 can never occur!
          return slotIdxReads === 1 ? 0 : -1;
        },
      });
      modal.open({
        targetIndex: 0,
        targetName: '苔蚀兽',
        targetSpeciesId: 'corrode_moss',
        targetClan: 'corrode',
        targetElement: 'wood',
        chancePct: 60,
        slots: [slot0 as unknown as PactReplaceRequest['slots'][number]],
        recommendedSlotIndex: 0,
      });
      activeEnv.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      expect(slotIdxReads).toBe(1);
      expect(selectedCalls).toEqual([[0, 0]]); // NEVER calls (-1) Codex-only!

      // Negative control: if slot.slotIndex returns -1 on initial read, Digit1 MUST reject cleanly (0 calls, never Codex-only -1)
      selectedCalls.length = 0;
      const negSlot: Record<string, unknown> = {
        unit: vmSnap.party[0]!,
        isLivingActive: false,
        isRecommended: true,
        slotIndex: -1,
      };
      modal.open({
        targetIndex: 0,
        targetName: '苔蚀兽',
        targetSpeciesId: 'corrode_moss',
        targetClan: 'corrode',
        targetElement: 'wood',
        chancePct: 60,
        slots: [negSlot as unknown as PactReplaceRequest['slots'][number]],
        recommendedSlotIndex: 0,
      });
      activeEnv.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
      expect(selectedCalls.length).toBe(0);
    } finally {
      modal.destroy();
    }

    // Also verify syncPactPopover reads all 6 binding.* strings/counts strictly ONCE (delta === 1 on KeyB open, flipping to null on any 2nd read inside syncPactPopover!)
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {});
    try {
      let inPopoverPhase = false;
      const popoverCounts: Record<string, number> = {};
      const flipInPopover = (name: string, val: string | number) => ({
        enumerable: true,
        get() {
          if (!inPopoverPhase) return val;
          popoverCounts[name] = (popoverCounts[name] ?? 0) + 1;
          // Return real value ONLY on the 1st read inside syncPactPopover; any 2nd read flips to null!
          return popoverCounts[name] === 1 ? val : null;
        },
      });
      const guardedBinding: Record<string, unknown> = { ...vmSnap.battle!.binding };
      Object.defineProperties(guardedBinding, {
        targetName: flipInPopover('targetName', '檐鸣兽'),
        attemptsRemaining: flipInPopover('attemptsRemaining', 2),
        maxAttempts: flipInPopover('maxAttempts', 3),
        bondConditionLabel: flipInPopover('bondConditionLabel', '需先破盾'),
        bondConditionProgress: flipInPopover('bondConditionProgress', '1/2'),
        pactSetupHint: flipInPopover('pactSetupHint', '建议先施弱'),
      });
      const patched = {
        ...vmSnap,
        battle: { ...vmSnap.battle!, binding: guardedBinding },
      };
      expect(() => hud.update(patched as unknown as typeof vmSnap)).not.toThrow();
      inPopoverPhase = true;
      activeEnv.dispatchWindowKeyDown({ key: 'b', code: 'KeyB' });
      const pactPop = activeEnv.host.findByClass('nc-pact-popover')!;
      expect(pactPop.hidden).toBe(false);
      expect(pactPop.textContent).toContain('檐鸣兽');
      expect(pactPop.textContent).toContain('余 2/3 次');
      expect(pactPop.textContent).toContain('需先破盾');
      expect(pactPop.textContent).toContain('1/2');
      expect(pactPop.textContent).toContain('建议先施弱');
      for (const f of ['targetName', 'attemptsRemaining', 'maxAttempts', 'bondConditionLabel', 'bondConditionProgress', 'pactSetupHint']) {
        expect(popoverCounts[f], `syncPactPopover must read binding.${f} strictly once`).toBe(1);
      }
    } finally {
      hud.destroy();
    }
  });

  it('snapshots all 9 binding.breakdown fields once per syncPactPopover pass without TOCTOU re-reads', () => {
    activeEnv = installFakeEnv();
    const vm = createPreviewViewModelSource('battle').getSnapshot();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {});
    try {
      // Verify BOTH syncBindingBar (1 read per field) AND syncPactPopover when [B] popover is opened (<= 1 additional read per field, zero multi-read inside either pass!)
      const counts: Record<string, number> = {};
      const makeBoundedRead = <T>(name: string, val: T, maxReads: number) => ({
        enumerable: true,
        get(): T {
          counts[name] = (counts[name] ?? 0) + 1;
          if (counts[name]! > maxReads) {
            throw new Error(`TOCTOU re-read of breakdown.${name} (count=${counts[name]})`);
          }
          return val;
        },
      });
      const guardedBreakdown: Record<string, unknown> = {};
      Object.defineProperties(guardedBreakdown, {
        basePct: makeBoundedRead('basePct', 25, 2),
        weaknessBonusPct: makeBoundedRead('weaknessBonusPct', 20, 2),
        sameClanCount: makeBoundedRead('sameClanCount', 1, 2),
        sameClanBonusPct: makeBoundedRead('sameClanBonusPct', 8, 2),
        hostilityPenaltyPct: makeBoundedRead('hostilityPenaltyPct', 4, 2),
        floorHostility: makeBoundedRead('floorHostility', 4, 2),
        targetHostility: makeBoundedRead('targetHostility', 4, 2),
        relicAffixBonusPct: makeBoundedRead('relicAffixBonusPct', 10, 2),
        relicAffixBonusDetails: makeBoundedRead('relicAffixBonusDetails', ['符印 +10%'], 2),
      });
      const patchedVm = {
        ...vm,
        battle: {
          ...vm.battle!,
          binding: {
            ...vm.battle!.binding,
            breakdown: guardedBreakdown,
          },
        },
      };
      expect(() => hud.update(patchedVm as unknown as typeof vm)).not.toThrow();
      // Pass 1 (popover closed -> syncBindingBar only): every breakdown field read strictly once!
      for (const field of [
        'basePct',
        'weaknessBonusPct',
        'sameClanCount',
        'sameClanBonusPct',
        'hostilityPenaltyPct',
        'floorHostility',
        'targetHostility',
        'relicAffixBonusPct',
        'relicAffixBonusDetails',
      ]) {
        expect(counts[field], `syncBindingBar must read breakdown.${field} exactly once`).toBe(1);
      }
      // Pass 2 (open [B] pact popover -> syncPactPopover): every breakdown field read strictly +1 time (total === 2, 0 multi-reads!)
      activeEnv.dispatchWindowKeyDown({ key: 'b', code: 'KeyB' });
      const pactPop = activeEnv.host.findByClass('nc-pact-popover')!;
      expect(pactPop.hidden).toBe(false);
      for (const field of [
        'basePct',
        'weaknessBonusPct',
        'sameClanCount',
        'sameClanBonusPct',
        'hostilityPenaltyPct',
        'floorHostility',
        'targetHostility',
        'relicAffixBonusPct',
        'relicAffixBonusDetails',
      ]) {
        expect(counts[field], `syncPactPopover must read breakdown.${field} strictly +1 time`).toBe(2);
      }
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 3. R135 Top #3 (Ugliest #3): 06-codex Left Species Grid Solid-Bottom Scroll Cue
// =============================================================================

describe('[R69-B8U #3] R135 Top #3: 06-codex left grid explicit solid-bottom scroll cue (no unknown-card glyph hard-cut)', () => {
  it('mounts .nc-codex-grid-scroll-cue inside .nc-codex-grid-wrap, toggles hidden with has-more-below, and styles 42px solid-bottom curtain', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const cueRule = extractAllExactRuleBlocks(css, '.nc-codex-grid-scroll-cue').join('\n');
    expect(cueRule).toMatch(/position:\s*absolute/);
    expect(cueRule).toMatch(/height:\s*42px/);
    expect(cueRule).toMatch(/pointer-events:\s*none/);
    expect(cueRule).toMatch(/rgba\(\s*11,\s*15,\s*26,\s*0\.99\s*\)/);

    const cueHidden = extractAllExactRuleBlocks(css, '.nc-codex-grid-scroll-cue[hidden]').join('\n');
    expect(cueHidden).toMatch(/display:\s*none/);

    const padRule = extractAllExactRuleBlocks(
      css,
      '.nc-codex-modal .nc-codex-grid-wrap > .nc-codex-grid-pane',
    ).join('\n');
    expect(padRule).toMatch(/padding-bottom:\s*46px/);

    activeEnv = installFakeEnv();
    const codexSnap = createPreviewViewModelSource('dungeon').getSnapshot().codex;
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const gridWrap = activeEnv.host.findByClass('nc-codex-grid-wrap')!;
      const gridPane = activeEnv.host.findByClass('nc-codex-grid-pane')!;
      const gridCue = gridWrap.findByClass('nc-codex-grid-scroll-cue');
      expect(gridCue, 'Expected .nc-codex-grid-scroll-cue inside .nc-codex-grid-wrap').not.toBeNull();
      expect(gridCue!.getAttribute('aria-hidden')).toBe('true');
      expect(gridCue!.textContent).toBe('↓ 下滑浏览更多夜兽');

      gridPane.scrollHeight = 3563;
      gridPane.clientHeight = 775;
      gridPane.scrollTop = 0;
      modal.open(codexSnap);
      activeEnv.flushAllRafs();
      expect(gridCue!.hidden).toBe(false);

      // Scroll to bottom -> cue hides cleanly
      gridPane.scrollTop = 3563 - 775;
      gridPane.dispatchEvent({ type: 'scroll' });
      activeEnv.flushAllRafs();
      expect(gridCue!.hidden).toBe(true);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 4. R135 Top #4 & Top #5: Global 1-2px CJK Line-Height & 11-shrine Teaser Border
// =============================================================================

describe('[R69-B8U #4 & #5] Global 1-2px CJK line-height headroom & 11-shrine resonance teaser border >=5.7:1', () => {
  it('lifts .nc-affix-chip, <=780px .nc-slot-name/.nc-affix-chip/.nc-skill-pop-title line-heights while preserving <=660px 1.1 lock', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const baseAffix = extractAllExactRuleBlocks(css, '.nc-slot-affixes > .nc-affix-chip').join('\n');
    expect(baseAffix).toMatch(/line-height:\s*1\.38/);

    const m780 = extractMediaBlocks(css, '@media (max-height: 780px)');
    const slotName780 = extractAllExactRuleBlocks(m780, '.nc-party-slot .nc-slot-name').join('\n');
    expect(slotName780).toMatch(/line-height:\s*1\.38/);

    const identity780 = extractAllExactRuleBlocks(m780, '.nc-party-slot .nc-slot-identity').join('\n');
    expect(identity780).toMatch(/gap:\s*1px/);

    const vital780 = extractAllExactRuleBlocks(m780, '.nc-party-slot .nc-vital-block').join('\n');
    expect(vital780).toMatch(/gap:\s*1px/);

    const affix780 = extractAllExactRuleBlocks(m780, '.nc-slot-affixes > .nc-affix-chip').join('\n');
    expect(affix780).toMatch(/line-height:\s*1\.38/);

    const skillTitle780 = extractAllExactRuleBlocks(
      m780,
      '.nc-skill-popover--has-impact .nc-skill-pop-head > .nc-skill-pop-title',
    ).join('\n');
    expect(skillTitle780).toMatch(/line-height:\s*1\.4/);

    // [R145-1][P1]: <=660px MUST match (0,2,0) specificity so 1024x640 strictly restores 1.1 line-height contract
    const m660 = extractMediaBlocks(css, '@media (max-height: 660px)');
    const slotName660 = extractAllExactRuleBlocks(m660, '.nc-party-slot .nc-slot-name').join('\n');
    expect(slotName660).toMatch(/line-height:\s*1\.1/);
    const affix660 = extractAllExactRuleBlocks(m660, '.nc-slot-affixes > .nc-affix-chip').join('\n');
    expect(affix660).toMatch(/line-height:\s*1\.1/);
  });

  it('lifts .nc-shrine-synergy-row > .nc-shrine-synergy-bonus--teaser border to #8CA4D4 (>=5.7:1 across all 13 models)', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const teaserRule = extractAllExactRuleBlocks(
      css,
      '.nc-shrine-synergy-row > .nc-shrine-synergy-bonus--teaser',
    ).join('\n');
    expect(teaserRule).toMatch(/border-color:\s*#8CA4D4/i);
    expect(teaserRule).toMatch(/border-left-color:\s*#8CA4D4/i);

    const borderRgb: Rgb = [140, 164, 212];
    const panelBg: Rgb = [25, 34, 56];
    const inkDeep: Rgb = [14, 20, 34];
    expect(minContrastAll13Models(borderRgb, panelBg)).toBeGreaterThanOrEqual(5.7);
    expect(minContrastAll13Models(borderRgb, inkDeep)).toBeGreaterThanOrEqual(6.5);
  });
});

// =============================================================================
// 5. Hard Source & CSS Redlines
// =============================================================================

describe('[R69-B8U #5] Strict source & CSS redlines', () => {
  it('enforces balanced CSS braces, 780px < 660px cascade, and zero forbidden patterns', () => {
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

    for (const rel of [
      'src/render/bossStage.ts',
      'src/scenes/ExploreScene.ts',
      'src/ui/codexModal.ts',
      'src/ui/hud.ts',
      'src/ui/pactReplaceModal.ts',
      'src/ui/styles.css',
      'tests/r69-b8u-r135-top5-and-canvas-contrast.test.ts',
    ] as const) {
      const src = readRepoFile(rel);
      const cleaned = rel.endsWith('.css') ? stripCssComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      expect(cleaned, `Forbidden star glyph in ${rel}`).not.toContain('\u2605');
      if (rel.endsWith('.ts') && !rel.startsWith('tests/')) {
        expect(src).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
        expect(src).not.toMatch(/\.innerHTML\b/);
        expect(src).not.toMatch(/\bMath\.random\b/);
        expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      }
    }
  });
});
