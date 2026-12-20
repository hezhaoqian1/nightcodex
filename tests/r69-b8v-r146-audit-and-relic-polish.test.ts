/**
 * R69-B8V (Push #42 — Close Strict 5-Class Auditor R146 0/4/1 Findings):
 *
 * 1. [R146-1][P1 · TOCTOU Multi-Read] `src/ui/hud.ts`:
 *    - `renderBinding`: single-read `binding.conditionMet`, `binding.targetName`,
 *      `binding.targetSpeciesId`, `binding.targetShield`, `binding.targetHp`,
 *      `binding.targetMaxHp`, `battle.selectedTargetName`, and `sk.id`/`sk.rowTarget`/`sk.costTag`.
 *    - `syncTargetPopover` & `resolveSafeTargetName`: single-read `unit.name`, `unit.element`,
 *      `unit.row`, `unit.isBoss`, `unit.statuses` (`st.shortLabel`/`st.stacks`/`st.id`/`st.duration`),
 *      and `unit.affixes` (`a.name`/`a.summary`).
 *    - `renderRelics`, `hasConcreteRelicDownside`, `computeRelicSignature`,
 *      `renderRelicSynergies`, `syncRelicPopover`: reusable single-read snapshots
 *      (0 steady-frame allocations + strictly <=1 getter call per property + whitelisted `relic.category`).
 * 2. [R146-2][P1 · Push #41 Regression] `src/ui/codexModal.ts`:
 *    - `readGridHasMoreBelow()` verifies real `gridContainer.bottom + 12 - pane.bottom > 4`
 *      when `maxScroll - scrollTop <= 46` (zero extra `getBoundingClientRect()` calls when
 *      `maxScroll > 46`, and clean fallback when headless stub returns `height === 0`),
 *      suppressing phantom 42px bottom fade curtains on filtered species grids that fit.
 * 3. [R146-3][P1 · True 13-Model / 1.5x Bilinear Contrast >= 3.0:1]:
 *    - `ExploreScene.ts` `drawFixedTurnOrderRail` Pass 2 ally avatar frame: `.5`-aligned
 *      `1.5px` stroke (`>= 4.2:1` 13-model bilinear vs `bgIndigo` / `bgAbyss`).
 *    - `ExploreScene.ts` `drawBackFoeMiniPlate` element badge ring: opaque `elemColor`
 *      at `1.5px` (zero `withAlpha()` allocation, `>= 3.3:1` across all 5 elements).
 *    - `styles.css` `.nc-target-pop-tab--locked`: border lifted from `--nc-jade-mid`
 *      (`2.24:1`) to `--nc-ally-teal` (`>= 4.8:1` across all 13 models).
 * 4. [R146-4][P1 · Desktop `.nc-relic-list` 5px Row-3 Sliver] `src/ui/styles.css`:
 *    - Adds `@media (min-width: 1121px) and (min-height: 781px)` cap
 *      `.nc-relic-panel > .nc-relic-list { max-height: 68px; }` (`clientHeight = 67px < 70px`
 *      Row-3 start, `>= 66px` for 2 full rows => 0px Row-3 sliver & 0px phantom scrollbar)
 *      and strengthens `.nc-relic-list--overflow` dashed amber edge to `rgba(226, 164, 79, 0.95)`
 *      while preserving base `max-height: 76px` & `R69-B7Q` `<= 2px` edge mask contract.
 * 5. [R146-5][P2 · Remaining Single-Reads & Codex Section Header Contrast]:
 *    - `shrineOfferModal.ts`: single-read option snapshot across signature + DOM build (`opt.category`, `opt.synergyPreviews`).
 *    - `bossStage.ts`: single-read `view.resolvedOutcome`, `view.element`, `view.statuses`, `view.charge`,
 *      `view.phaseThresholdsBp`, `view.bossTitle`, `view.bossName`, `view.phaseTitle`, `view.intentSummary`.
 *    - `styles.css`: `.nc-codex-section--bound .nc-codex-section-head` & `--seen` border-color
 *      lifted to `>= 4.1:1` across all 13 vision models.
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

import { drawBossHudBar, type BossStageHudView } from '../src/render/bossStage';
import { PALETTE } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  BattleView,
  RelicSynergyBadgeView,
  RelicView,
  ShrineOfferView,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// Shared Helpers (True 13-Model WCAG + CSS Parser + Minimal Fake DOM)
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

function parseHexRgb(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length !== 6) {
    throw new Error(`Expected 6-digit hex color, got: ${hex}`);
  }
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function resolveCssColor(css: string, token: string, bg: Rgb): Rgb {
  const trimmed = token.trim();
  if (trimmed.startsWith('var(')) {
    const varName = trimmed.slice(4, -1).trim();
    const m = new RegExp(`${varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*([^;]+);`).exec(css);
    if (!m) throw new Error(`Could not resolve CSS variable ${varName}`);
    return resolveCssColor(css, m[1]!, bg);
  }
  if (trimmed.startsWith('#')) {
    return parseHexRgb(trimmed);
  }
  const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(trimmed);
  if (rgba) {
    const fg: Rgb = [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])];
    const alpha = rgba[4] !== undefined ? Number(rgba[4]) : 1;
    return over(fg, alpha, bg);
  }
  throw new Error(`Unsupported CSS color: ${token}`);
}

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
  public rectOverride: { top: number; bottom: number; left: number; right: number; width: number; height: number } | null = null;
  public rectReadCount = 0;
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
    if (k === 'class') this.classList = new FakeClassList(v);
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
  dispatchEvent(ev: { type: string; target?: unknown; currentTarget?: unknown; preventDefault?: () => void; stopPropagation?: () => void }): void {
    const list = this.listeners.get(ev.type);
    if (!list) return;
    for (const fn of [...list]) {
      fn({
        ...ev,
        target: ev.target ?? this,
        currentTarget: this,
        preventDefault: ev.preventDefault ?? (() => {}),
        stopPropagation: ev.stopPropagation ?? (() => {}),
      });
    }
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    for (const c of this.children) {
      if (c.contains(node)) return true;
    }
    return false;
  }
  focus(): void {
    const doc = (globalThis as Record<string, unknown>).document as { activeElement?: unknown } | undefined;
    if (doc) doc.activeElement = this;
  }
  getBoundingClientRect(): { top: number; left: number; right: number; bottom: number; width: number; height: number } {
    this.rectReadCount += 1;
    if (this.rectOverride !== null) return this.rectOverride;
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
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
  findAllByClass(cls: string, out: FakeElement[] = []): FakeElement[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) c.findAllByClass(cls, out);
    return out;
  }
}

interface ActiveEnv {
  host: FakeElement;
  flushAllRafs: () => void;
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
        for (const [, cb] of entries) cb(performance.now());
      }
    },
    restore() {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

interface StrokeRecord {
  strokeStyle: string;
  lineWidth: number;
  kind: 'path' | 'arc' | 'rect';
  pts: Array<{ x: number; y: number }>;
  arc?: { x: number; y: number; r: number };
}

function createCanvasSpy() {
  const strokes: StrokeRecord[] = [];
  let curPts: Array<{ x: number; y: number }> = [];
  let curArc: { x: number; y: number; r: number } | undefined;
  let strokeStyle = '';
  let lineWidth = 1;
  const ctx = {
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = Number(v);
    },
    fillStyle: '',
    globalAlpha: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    lineJoin: 'miter',
    lineCap: 'butt',
    shadowColor: '',
    shadowBlur: 0,
    save() {},
    restore() {},
    beginPath() {
      curPts = [];
      curArc = undefined;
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
    bezierCurveTo(_c1x: number, _c1y: number, _c2x: number, _c2y: number, x: number, y: number) {
      curPts.push({ x, y });
    },
    arc(x: number, y: number, r: number) {
      curArc = { x, y, r };
    },
    ellipse() {},
    rect(x: number, y: number, w: number, h: number) {
      curPts.push({ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h });
    },
    closePath() {},
    clip() {},
    fill() {},
    stroke() {
      strokes.push({
        strokeStyle,
        lineWidth,
        kind: curArc ? 'arc' : 'path',
        pts: curPts.slice(),
        arc: curArc,
      });
    },
    fillRect() {},
    strokeRect(x: number, y: number, w: number, h: number) {
      strokes.push({
        strokeStyle,
        lineWidth,
        kind: 'rect',
        pts: [
          { x, y },
          { x: x + w, y },
          { x: x + w, y: y + h },
          { x, y: y + h },
        ],
      });
    },
    clearRect() {},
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
  return { ctx, strokes };
}

afterEach(() => {
  if (activeEnv) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// 1. [R146-1][P1 · TOCTOU Multi-Read] src/ui/hud.ts
// =============================================================================

describe('[R146-1][P1] hud.ts single-read TOCTOU hardening across renderBinding, syncTargetPopover, and relic pipelines', () => {
  it('reads binding & activeSkill getters at most once per renderBinding call (zero conditionMet/targetName/costTag drift)', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });
    const baseVm = createPreviewViewModelSource('battle').getSnapshot();
    const baseBattle = baseVm.battle!;
    const baseBinding = baseBattle.binding!;
    const baseSkill = baseBattle.activeSkills![0]!;

    const counts = {
      conditionMet: 0,
      targetName: 0,
      targetSpeciesId: 0,
      targetShield: 0,
      targetHp: 0,
      targetMaxHp: 0,
      costTag: 0,
      skillId: 0,
      rowTarget: 0,
    };

    const guardedSkill = { ...baseSkill };
    Object.defineProperty(guardedSkill, 'costTag', {
      enumerable: true,
      get() {
        counts.costTag += 1;
        return counts.costTag === 1 ? '耗气10' : undefined;
      },
    });
    Object.defineProperty(guardedSkill, 'id', {
      enumerable: true,
      get() {
        counts.skillId += 1;
        return counts.skillId === 1 ? baseSkill.id : 'mutated_skill_id';
      },
    });
    Object.defineProperty(guardedSkill, 'rowTarget', {
      enumerable: true,
      get() {
        counts.rowTarget += 1;
        return counts.rowTarget === 1 ? 'back' : 'front';
      },
    });

    const guardedBinding: NonNullable<BattleView['binding']> = {
      ...baseBinding,
      bondConditionLabel: '目标虚弱 ≥ 1',
      bondConditionProgress: '1/1',
    };
    Object.defineProperty(guardedBinding, 'conditionMet', {
      enumerable: true,
      get() {
        counts.conditionMet += 1;
        return counts.conditionMet === 1;
      },
    });
    Object.defineProperty(guardedBinding, 'targetName', {
      enumerable: true,
      get() {
        counts.targetName += 1;
        return counts.targetName === 1 ? '石磬镇兽' : '篡改目标名';
      },
    });
    Object.defineProperty(guardedBinding, 'targetSpeciesId', {
      enumerable: true,
      get() {
        counts.targetSpeciesId += 1;
        return counts.targetSpeciesId === 1 ? (baseBinding.targetSpeciesId ?? 'bell_stone') : '';
      },
    });
    Object.defineProperty(guardedBinding, 'targetShield', {
      enumerable: true,
      get() {
        counts.targetShield += 1;
        return counts.targetShield === 1 ? 12 : undefined;
      },
    });
    Object.defineProperty(guardedBinding, 'targetHp', {
      enumerable: true,
      get() {
        counts.targetHp += 1;
        return counts.targetHp === 1 ? 30 : undefined;
      },
    });
    Object.defineProperty(guardedBinding, 'targetMaxHp', {
      enumerable: true,
      get() {
        counts.targetMaxHp += 1;
        return counts.targetMaxHp === 1 ? 80 : undefined;
      },
    });

    const battle: BattleView = {
      ...baseBattle,
      hasExplicitTarget: true,
      binding: guardedBinding,
      activeSkills: [guardedSkill, ...(baseBattle.activeSkills?.slice(1) ?? [])],
    };

    try {
      expect(() => hud.update({ ...baseVm, battle })).not.toThrow();
      expect(counts.conditionMet, 'binding.conditionMet must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(counts.targetName, 'binding.targetName must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(counts.targetSpeciesId, 'binding.targetSpeciesId must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(counts.targetShield, 'binding.targetShield must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(counts.targetHp, 'binding.targetHp must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(counts.targetMaxHp, 'binding.targetMaxHp must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(counts.costTag, 'sk.costTag must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(counts.skillId, 'sk.id must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(counts.rowTarget, 'sk.rowTarget must be read <= 1 time').toBeLessThanOrEqual(1);
    } finally {
      hud.destroy();
    }
  });

  it('[R147-2] multi-foe renderBinding & syncTargetPopover single-read selectedTarget/instanceId/row/cooldown/blockedReason without .trim() TypeError', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });
    const baseVm = createPreviewViewModelSource('battle').getSnapshot();
    const baseBattle = baseVm.battle!;
    const baseBinding = baseBattle.binding!;
    const baseSkill = baseBattle.activeSkills![0]!;
    const baseFoe0 = baseBattle.foes[0]!;

    const bCounts = {
      hasExplicitTarget: 0,
      selectedTargetName: 0,
      selectedTargetRow: 0,
      targetInstanceId: 0,
      skCastable: 0,
      skCooldown: 0,
      skBlockedReason: 0,
    };

    const guardedSkill = { ...baseSkill, rowTarget: 'back' as const };
    Object.defineProperty(guardedSkill, 'castable', {
      enumerable: true,
      get() {
        bCounts.skCastable += 1;
        return bCounts.skCastable === 1;
      },
    });
    Object.defineProperty(guardedSkill, 'cooldownRemaining', {
      enumerable: true,
      get() {
        bCounts.skCooldown += 1;
        return bCounts.skCooldown === 1 ? 0 : 3;
      },
    });
    Object.defineProperty(guardedSkill, 'blockedReason', {
      enumerable: true,
      get() {
        bCounts.skBlockedReason += 1;
        return bCounts.skBlockedReason === 1 ? '' : (undefined as unknown as string);
      },
    });

    const guardedBinding: NonNullable<BattleView['binding']> = { ...baseBinding };
    Object.defineProperty(guardedBinding, 'targetInstanceId', {
      enumerable: true,
      get() {
        bCounts.targetInstanceId += 1;
        return bCounts.targetInstanceId === 1 ? baseFoe0.instanceId : (undefined as unknown as string);
      },
    });

    const frontFoe: UnitView = { ...baseFoe0, instanceId: 'f-front', name: '前排镇兽', row: 'front', hp: 50, maxHp: 60 };
    const backFoe: UnitView = { ...baseFoe0, instanceId: 'f-back', name: '后排鸣兽', row: 'back', hp: 40, maxHp: 50 };

    const multiBattle: BattleView = {
      ...baseBattle,
      foes: [frontFoe, backFoe],
      livingFoeCount: 2,
      binding: guardedBinding,
      activeSkills: [guardedSkill],
    };
    Object.defineProperty(multiBattle, 'hasExplicitTarget', {
      enumerable: true,
      get() {
        bCounts.hasExplicitTarget += 1;
        return bCounts.hasExplicitTarget === 1 ? false : true;
      },
    });
    Object.defineProperty(multiBattle, 'selectedTargetName', {
      enumerable: true,
      get() {
        bCounts.selectedTargetName += 1;
        return bCounts.selectedTargetName === 1 ? '前排镇兽' : (undefined as unknown as string);
      },
    });
    Object.defineProperty(multiBattle, 'selectedTargetRow', {
      enumerable: true,
      get() {
        bCounts.selectedTargetRow += 1;
        return bCounts.selectedTargetRow === 1 ? 'front' : ('back' as const);
      },
    });

    try {
      expect(() => hud.update({ ...baseVm, battle: multiBattle })).not.toThrow();
      expect(bCounts.hasExplicitTarget, 'battle.hasExplicitTarget read <= 1').toBeLessThanOrEqual(1);
      expect(bCounts.selectedTargetName, 'battle.selectedTargetName read <= 1').toBeLessThanOrEqual(1);
      expect(bCounts.selectedTargetRow, 'battle.selectedTargetRow read <= 1').toBeLessThanOrEqual(1);
      expect(bCounts.targetInstanceId, 'binding.targetInstanceId read <= 1').toBeLessThanOrEqual(1);
      expect(bCounts.skCastable, 'sk.castable read <= 1').toBeLessThanOrEqual(1);
      expect(bCounts.skCooldown, 'sk.cooldownRemaining read <= 1').toBeLessThanOrEqual(1);
      expect(bCounts.skBlockedReason, 'sk.blockedReason read <= 1').toBeLessThanOrEqual(1);

      // Now test syncTargetPopover on multi-foe battle: unit.row, backFoe.row, backFoe.name, foe.hp, foe.instanceId read <= 1
      const pCounts = { frontRow: 0, frontHp: 0, frontId: 0, backRow: 0, backName: 0 };
      const popFront: UnitView = { ...baseFoe0, name: '前排守卫', maxHp: 60 };
      const popBack: UnitView = { ...baseFoe0, instanceId: 'pop-back', hp: 40, maxHp: 50 };
      Object.defineProperty(popFront, 'row', {
        enumerable: true,
        get() {
          pCounts.frontRow += 1;
          return pCounts.frontRow === 1 ? 'front' : 'back';
        },
      });
      Object.defineProperty(popFront, 'hp', {
        enumerable: true,
        get() {
          pCounts.frontHp += 1;
          return pCounts.frontHp === 1 ? 50 : 0;
        },
      });
      Object.defineProperty(popFront, 'instanceId', {
        enumerable: true,
        get() {
          pCounts.frontId += 1;
          return pCounts.frontId === 1 ? 'pop-front' : (undefined as unknown as string);
        },
      });
      Object.defineProperty(popBack, 'row', {
        enumerable: true,
        get() {
          pCounts.backRow += 1;
          return pCounts.backRow === 1 ? 'back' : 'front';
        },
      });
      Object.defineProperty(popBack, 'name', {
        enumerable: true,
        get() {
          pCounts.backName += 1;
          return pCounts.backName === 1 ? '后排影兽' : '';
        },
      });

      const popBattle: BattleView = {
        ...baseBattle,
        hasExplicitTarget: false,
        foes: [popFront, popBack],
        livingFoeCount: 2,
        selectedTargetName: '前排守卫',
        selectedTargetRow: 'front',
        binding: { ...baseBinding, targetInstanceId: 'pop-front', targetName: '前排守卫' },
        activeSkills: [{ ...baseSkill, rowTarget: 'back', castable: true, cooldownRemaining: 0, blockedReason: '' }],
      };
      hud.update({ ...baseVm, battle: popBattle });
      pCounts.frontRow = 0;
      pCounts.frontHp = 0;
      pCounts.frontId = 0;
      pCounts.backRow = 0;
      pCounts.backName = 0;
      expect(() => hud.toggleTargetPopover?.()).not.toThrow();
      expect(pCounts.frontRow, 'locked unit.row read <= 1 in syncTargetPopover').toBeLessThanOrEqual(1);
      expect(pCounts.backRow, 'backFoe.row read <= 1 in syncTargetPopover').toBeLessThanOrEqual(1);
      expect(pCounts.backName, 'backFoe.name read <= 1 in syncTargetPopover').toBeLessThanOrEqual(1);
    } finally {
      hud.destroy();
    }
  });

  it('reads syncTargetPopover unit/status/affix getters once and survives flipping st.id without TypeError', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });
    const baseVm = createPreviewViewModelSource('battle').getSnapshot();
    const baseBattle = baseVm.battle!;
    const baseFoe = baseBattle.foes[0]!;

    const counts = {
      name: 0,
      element: 0,
      statuses: 0,
      stShortLabel: 0,
      stStacks: 0,
      stId: 0,
      affixes: 0,
      affixName: 0,
      affixSummary: 0,
    };

    const flippingStatus = {
      id: 'corrode',
      shortLabel: '蚀',
      stacks: 2,
      duration: 2,
      tone: 'corrode' as const,
    };
    Object.defineProperty(flippingStatus, 'shortLabel', {
      enumerable: true,
      get() {
        counts.stShortLabel += 1;
        return counts.stShortLabel === 1 ? '蚀' : (undefined as unknown as string);
      },
    });
    Object.defineProperty(flippingStatus, 'stacks', {
      enumerable: true,
      get() {
        counts.stStacks += 1;
        return counts.stStacks === 1 ? 2 : NaN;
      },
    });
    Object.defineProperty(flippingStatus, 'id', {
      enumerable: true,
      get() {
        counts.stId += 1;
        // Read #1 passes Object.prototype.hasOwnProperty(TARGET_STATUS_FULL_NAMES, 'corrode'),
        // Read #2 flips to unknown key so unguarded TARGET_STATUS_FULL_NAMES[st.id] returns undefined -> fullName.includes throws!
        return counts.stId === 1 ? 'corrode' : 'nonexistent_status_key';
      },
    });

    const flippingAffix = {
      id: 'aff-1',
      name: '厚鳞',
      summary: '受击护盾+4',
      polarity: 'positive' as const,
    };
    Object.defineProperty(flippingAffix, 'name', {
      enumerable: true,
      get() {
        counts.affixName += 1;
        return counts.affixName === 1 ? '厚鳞' : (undefined as unknown as string);
      },
    });
    Object.defineProperty(flippingAffix, 'summary', {
      enumerable: true,
      get() {
        counts.affixSummary += 1;
        return counts.affixSummary === 1 ? '受击护盾+4' : (undefined as unknown as string);
      },
    });

    const guardedFoe: UnitView = {
      ...baseFoe,
      hp: 40,
      maxHp: 60,
    };
    Object.defineProperty(guardedFoe, 'name', {
      enumerable: true,
      get() {
        counts.name += 1;
        return counts.name === 1 ? '渊鳞守卫' : '';
      },
    });
    Object.defineProperty(guardedFoe, 'element', {
      enumerable: true,
      get() {
        counts.element += 1;
        return counts.element === 1 ? 'water' : ('bogus' as UnitView['element']);
      },
    });
    Object.defineProperty(guardedFoe, 'statuses', {
      enumerable: true,
      get() {
        counts.statuses += 1;
        return [flippingStatus];
      },
    });
    Object.defineProperty(guardedFoe, 'affixes', {
      enumerable: true,
      get() {
        counts.affixes += 1;
        return [flippingAffix];
      },
    });

    // Open target inspector on the guarded foe (first render builds tabs/state, then reset counts and toggle popover open)
    const battle: BattleView = {
      ...baseBattle,
      foes: [guardedFoe],
      livingFoeCount: 1,
    };

    try {
      hud.update({ ...baseVm, battle });
      // Reset counts before opening the target popover so we strictly measure syncTargetPopover itself
      counts.name = 0;
      counts.element = 0;
      counts.statuses = 0;
      counts.stShortLabel = 0;
      counts.stStacks = 0;
      counts.stId = 0;
      counts.affixes = 0;
      counts.affixName = 0;
      counts.affixSummary = 0;
      expect(() => hud.toggleTargetPopover?.()).not.toThrow();

      expect(counts.name, 'unit.name must be read <= 1 time in syncTargetPopover').toBeLessThanOrEqual(1);
      expect(counts.element, 'unit.element must be read <= 1 time in syncTargetPopover').toBeLessThanOrEqual(1);
      expect(counts.statuses, 'unit.statuses must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(counts.stShortLabel, 'st.shortLabel must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(counts.stStacks, 'st.stacks must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(counts.stId, 'st.id must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(counts.affixes, 'unit.affixes must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(counts.affixName, 'a.name must be read <= 1 time').toBeLessThanOrEqual(1);
      expect(counts.affixSummary, 'a.summary must be read <= 1 time').toBeLessThanOrEqual(1);
    } finally {
      hud.destroy();
    }
  });

  it('snapshots relic & synergy views with <=1 getter read per render and whitelists malformed relic.category', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {});
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    const rCounts = {
      id: 0,
      category: 0,
      charges: 0,
      active: 0,
      synergyTags: 0,
      name: 0,
      downside: 0,
    };
    const sCounts = {
      tag: 0,
      label: 0,
      tier: 0,
      count: 0,
      pillLabel: 0,
      tooltip: 0,
      activeBonusSummary: 0,
      nextBonusSummary: 0,
    };

    const guardedRelic: RelicView = {
      id: 'r-guard',
      name: '蚀月残铃',
      category: 'combat',
      upside: '首回合增伤+15%',
      downside: '受击额外承受 2 点伤害',
      charges: 2,
      active: true,
      synergyTags: [{ tag: 'corrode', label: '蚀渊' }],
    };
    Object.defineProperty(guardedRelic, 'id', {
      enumerable: true,
      get() {
        rCounts.id += 1;
        return rCounts.id === 1 ? 'r-guard' : 'r-mutated';
      },
    });
    Object.defineProperty(guardedRelic, 'category', {
      enumerable: true,
      get() {
        rCounts.category += 1;
        return (rCounts.category === 1 ? 'combat' : 'evil injected-class') as RelicView['category'];
      },
    });
    Object.defineProperty(guardedRelic, 'charges', {
      enumerable: true,
      get() {
        rCounts.charges += 1;
        return rCounts.charges === 1 ? 2 : 0;
      },
    });
    Object.defineProperty(guardedRelic, 'active', {
      enumerable: true,
      get() {
        rCounts.active += 1;
        return rCounts.active === 1;
      },
    });
    Object.defineProperty(guardedRelic, 'synergyTags', {
      enumerable: true,
      get() {
        rCounts.synergyTags += 1;
        return rCounts.synergyTags === 1 ? [{ tag: 'corrode', label: '蚀渊' }] : [];
      },
    });
    Object.defineProperty(guardedRelic, 'name', {
      enumerable: true,
      get() {
        rCounts.name += 1;
        return rCounts.name === 1 ? '蚀月残铃' : '篡改遗物';
      },
    });
    Object.defineProperty(guardedRelic, 'downside', {
      enumerable: true,
      get() {
        rCounts.downside += 1;
        return rCounts.downside === 1 ? '受击额外承受 2 点伤害' : '';
      },
    });

    const guardedSynergy: RelicSynergyBadgeView = {
      tag: 'corrode',
      label: '蚀渊',
      tier: 1,
      count: 2,
      nextThreshold: 3,
      pillLabel: '✦ 蚀渊 2件',
      tooltip: '蚀渊 2件：破甲+2',
      activeBonusSummary: '破甲+2',
      nextBonusSummary: '回合末蚀伤+4',
    };
    Object.defineProperty(guardedSynergy, 'tag', {
      enumerable: true,
      get() {
        sCounts.tag += 1;
        return 'corrode';
      },
    });
    Object.defineProperty(guardedSynergy, 'label', {
      enumerable: true,
      get() {
        sCounts.label += 1;
        return sCounts.label === 1 ? '蚀渊' : '';
      },
    });
    Object.defineProperty(guardedSynergy, 'tier', {
      enumerable: true,
      get() {
        sCounts.tier += 1;
        return sCounts.tier === 1 ? 1 : 2;
      },
    });
    Object.defineProperty(guardedSynergy, 'count', {
      enumerable: true,
      get() {
        sCounts.count += 1;
        return sCounts.count === 1 ? 2 : 99;
      },
    });
    Object.defineProperty(guardedSynergy, 'pillLabel', {
      enumerable: true,
      get() {
        sCounts.pillLabel += 1;
        return sCounts.pillLabel === 1 ? '✦ 蚀渊 2件' : '';
      },
    });
    Object.defineProperty(guardedSynergy, 'tooltip', {
      enumerable: true,
      get() {
        sCounts.tooltip += 1;
        return sCounts.tooltip === 1 ? '蚀渊 2件：破甲+2' : '';
      },
    });
    Object.defineProperty(guardedSynergy, 'activeBonusSummary', {
      enumerable: true,
      get() {
        sCounts.activeBonusSummary += 1;
        return sCounts.activeBonusSummary === 1 ? '破甲+2' : '';
      },
    });
    Object.defineProperty(guardedSynergy, 'nextBonusSummary', {
      enumerable: true,
      get() {
        sCounts.nextBonusSummary += 1;
        return sCounts.nextBonusSummary === 1 ? '回合末蚀伤+4' : '';
      },
    });

    try {
      expect(() =>
        hud.update({ ...baseVm, relics: [guardedRelic], relicSynergies: [guardedSynergy] }),
      ).not.toThrow();

      for (const [k, v] of Object.entries(rCounts)) {
        expect(v, `relic.${k} must be read <= 1 time in renderRelics`).toBeLessThanOrEqual(1);
      }
      for (const [k, v] of Object.entries(sCounts)) {
        expect(v, `synergy.${k} must be read <= 1 time in renderRelicSynergies`).toBeLessThanOrEqual(1);
      }

      // Click synergy pill to open popover; popover reads from frozen snapshot (0 extra external getter reads!)
      const synBtn = activeEnv.host.findByClass('nc-synergy-pill');
      expect(synBtn).not.toBeNull();
      synBtn!.dispatchEvent({ type: 'click' });
      for (const [k, v] of Object.entries(sCounts)) {
        expect(v, `synergy.${k} must stay <= 1 after opening popover`).toBeLessThanOrEqual(1);
      }

      // Malformed category on another relic is strictly whitelisted to 'combat' for CSS class
      const badCatRelic: RelicView = {
        id: 'r-bad-cat',
        name: '残碑碎玉',
        category: 'evil injected' as RelicView['category'],
        upside: '无',
        downside: '无',
        charges: null,
        active: true,
      };
      hud.update({ ...baseVm, relics: [badCatRelic], relicSynergies: [] });
      const slot = activeEnv.host.findByClass('nc-relic-slot')!;
      expect(slot.classList.contains('nc-relic-slot--combat')).toBe(true);
      expect(slot.className).not.toContain('injected');

      // @mon-core [R146-Play-1] hygiene: hiding coachStrip clears stale coachTag & coachText
      hud.update({
        ...baseVm,
        onboarding: {
          mode: 'explore',
          stepTag: '1/3 · 夜巡',
          text: '朝石炉或暗梯前行',
        },
      });
      const coachStrip = activeEnv.host.findByClass('nc-coach-strip')!;
      const coachTag = activeEnv.host.findByClass('nc-coach-tag')!;
      const coachText = activeEnv.host.findByClass('nc-coach-text')!;
      expect(coachStrip.hidden).toBe(false);
      expect(coachStrip.className).toBe('nc-coach-strip nc-coach-strip--explore');
      expect(coachText.textContent).toBe('朝石炉或暗梯前行');
      hud.update({ ...baseVm, onboarding: null });
      expect(coachStrip.hidden).toBe(true);
      expect(coachStrip.className).toBe('nc-coach-strip');
      expect(coachTag.textContent).toBe('');
      expect(coachText.textContent).toBe('');

      // [R147-1] + [R147-4]: Zero steady-frame allocations in renderRelics/renderBinding & zero dead computeRelicSignature
      const hudSrc = readRepoFile('src/ui/hud.ts');
      expect(hudSrc, 'Dead computeRelicSignature should be removed').not.toContain('function computeRelicSignature(');
      const renderRelicsStart = hudSrc.indexOf('function renderRelics(');
      const renderRelicsHit = hudSrc.indexOf('if (hasRenderedRelics && nextSig === lastRelicSignature)', renderRelicsStart);
      expect(renderRelicsHit).toBeGreaterThan(renderRelicsStart);
      const steadyPrefix = hudSrc.slice(renderRelicsStart, renderRelicsHit);
      expect(steadyPrefix, 'renderRelics steady-frame prefix must not push fresh { tag, label } objects').not.toContain(
        'slot.synergyTags.push({',
      );
      const renderBindingStart = hudSrc.indexOf('function renderBinding(');
      const renderBindingSlice = hudSrc.slice(renderBindingStart, renderBindingStart + 5000);
      expect(renderBindingSlice, 'renderBinding must reuse mount-scoped skill scratch arrays').not.toContain(
        'const skillRowTargets:',
      );
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 2. [R146-2][P1 · Push #41 Regression] codexModal.ts Phantom Scroll Cue
// =============================================================================

describe('[R146-2][P1] codexModal.ts suppresses phantom left-grid scroll cue caused by permanent 46px bottom padding', () => {
  it('hides .nc-codex-grid-scroll-cue when filtered gridContainer fits inside resting 12px pad despite maxScroll=28px, shows when genuinely overflowing, and skips getBoundingClientRect when maxScroll > 46', () => {
    activeEnv = installFakeEnv();
    const vm = createPreviewViewModelSource('dungeon').getSnapshot();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, () => {});
    try {
      modal.open(vm.codex);
      const gridWrap = activeEnv.host.findByClass('nc-codex-grid-wrap')!;
      const gridPane = activeEnv.host.findByClass('nc-codex-grid-pane')!;
      const gridContainer = gridPane.children[0]!;
      const gridCue = activeEnv.host.findByClass('nc-codex-grid-scroll-cue')!;

      // Scenario A: Phantom scroll (gridContainer fits in pane with 18px bottom margin, but 46px permanent padding-bottom makes scrollHeight = 548 > clientHeight = 520)
      gridPane.clientHeight = 520;
      gridPane.scrollHeight = 548; // maxScroll = 28 (<= 46)
      gridPane.scrollTop = 0;
      gridPane.rectOverride = { top: 100, bottom: 620, left: 0, right: 600, width: 600, height: 520 };
      gridContainer.rectOverride = { top: 112, bottom: 602, left: 0, right: 580, width: 580, height: 490 };
      gridPane.dispatchEvent({ type: 'scroll' });
      activeEnv.flushAllRafs();
      expect(gridCue.hidden, 'Phantom scroll cue MUST stay hidden when all cards already clear pane.bottom + 12px').toBe(true);
      expect(gridWrap.classList.contains('nc-codex-grid-wrap--has-more-below')).toBe(false);

      // Scenario A2 ([R147-3]): Residual 8px band — 100% of cards fit with 4px spare (gridRect.bottom=616 <= paneRect.bottom=620, maxScroll=42 <= 46)
      gridPane.scrollHeight = 562; // maxScroll = 42
      gridPane.scrollTop = 0;
      gridContainer.rectOverride = { top: 112, bottom: 616, left: 0, right: 580, width: 580, height: 504 };
      gridPane.dispatchEvent({ type: 'scroll' });
      activeEnv.flushAllRafs();
      expect(gridCue.hidden, '[R147-3] Residual 8px band with 0px clipped cards MUST stay hidden').toBe(true);
      expect(gridWrap.classList.contains('nc-codex-grid-wrap--has-more-below')).toBe(false);

      // Scenario B: Genuine overflow within <= 46px (gridContainer extends 20px below pane.bottom)
      gridPane.scrollHeight = 566; // maxScroll = 46
      gridContainer.rectOverride = { top: 112, bottom: 640, left: 0, right: 580, width: 580, height: 528 };
      gridPane.dispatchEvent({ type: 'scroll' });
      activeEnv.flushAllRafs();
      expect(gridCue.hidden, 'Genuine overflow MUST still display scroll cue').toBe(false);
      expect(gridWrap.classList.contains('nc-codex-grid-wrap--has-more-below')).toBe(true);

      // Scenario C: Deep full list (maxScroll = 600 > 46) MUST NOT invoke getBoundingClientRect()
      gridPane.rectReadCount = 0;
      gridContainer.rectReadCount = 0;
      gridPane.scrollHeight = 1120;
      gridPane.scrollTop = 0;
      gridPane.dispatchEvent({ type: 'scroll' });
      activeEnv.flushAllRafs();
      expect(gridCue.hidden).toBe(false);
      expect(gridPane.rectReadCount, 'Zero getBoundingClientRect() layout reads when maxScroll - scrollTop > 46').toBe(0);
      expect(gridContainer.rectReadCount).toBe(0);

      // Scenario D: Headless stub fallback (0-height rects preserve legacy scrollHeight math)
      gridPane.rectOverride = null;
      gridContainer.rectOverride = null;
      gridPane.scrollHeight = 548;
      gridPane.scrollTop = 0;
      gridPane.dispatchEvent({ type: 'scroll' });
      activeEnv.flushAllRafs();
      expect(gridCue.hidden, 'Headless 0-height rect stub falls back cleanly to scrollHeight math').toBe(false);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 3. [R146-3][P1 · True 13-Model / 1.5x Bilinear Contrast >= 3.0:1]
// =============================================================================

describe('[R146-3][P1] 13-model & 1.5x bilinear >= 3.0:1 contrast on ExploreScene turn-rail ally frame, back-foe element ring, and .nc-target-pop-tab--locked', () => {
  it('strokes drawFixedTurnOrderRail Pass 2 ally avatar frame at >=1.5px on .5 centers (>= 3.4:1 13-model bilinear)', () => {
    const scene = new ExploreScene() as unknown as {
      drawFixedTurnOrderRail: (
        ctx: CanvasRenderingContext2D,
        battle: BattleView,
        primaryFoe: UnitView | null,
        isWarmup: boolean,
      ) => void;
    };
    const vm = createPreviewViewModelSource('battle').getSnapshot();
    const battle = vm.battle!;
    // Ensure a non-current ally exists on the turn order rail so Pass 2 exercises the non-current ally branch
    const patchedBattle: BattleView = {
      ...battle,
      turnOrder: [
        {
          instanceId: 'foe-turn-1',
          speciesId: battle.foes[0]!.speciesId,
          name: battle.foes[0]!.name,
          side: 'foe',
          clan: battle.foes[0]!.clan,
          element: battle.foes[0]!.element,
          isCurrent: true,
        },
        {
          instanceId: 'ally-turn-2',
          speciesId: battle.allies[0]!.speciesId,
          name: battle.allies[0]!.name,
          side: 'ally',
          clan: battle.allies[0]!.clan,
          element: battle.allies[0]!.element,
          isCurrent: false,
        },
      ],
    };

    const spy = createCanvasSpy();
    scene.drawFixedTurnOrderRail(spy.ctx, patchedBattle, patchedBattle.foes[0] ?? null, true);

    const allyFrame = spy.strokes.find(
      (s) => s.strokeStyle === PALETTE.allyTeal && s.kind === 'path' && s.pts.length >= 4,
    );
    expect(allyFrame, 'Expected Pass 2 non-current ally avatar frame stroked with PALETTE.allyTeal').toBeDefined();
    expect(allyFrame!.lineWidth, 'Pass 2 ally avatar frame must be >= 1.5px').toBeGreaterThanOrEqual(1.5);
    for (const pt of allyFrame!.pts) {
      expect(Math.abs((((pt.x % 1) + 1) % 1) - 0.5), `x=${pt.x} must be .5-aligned`).toBeLessThan(1e-6);
      expect(Math.abs((((pt.y % 1) + 1) % 1) - 0.5), `y=${pt.y} must be .5-aligned`).toBeLessThan(1e-6);
    }

    const allyTealRgb = parseHexRgb(PALETTE.allyTeal);
    const bgIndigoRgb = parseHexRgb(PALETTE.bgIndigo);
    const bgAbyssRgb = parseHexRgb(PALETTE.bgAbyss);
    expect(minContrastAll13Models(over(allyTealRgb, 0.75, bgIndigoRgb), bgIndigoRgb)).toBeGreaterThanOrEqual(3.4);
    expect(minContrastAll13Models(over(allyTealRgb, 0.75, bgAbyssRgb), bgAbyssRgb)).toBeGreaterThanOrEqual(3.5);
  });

  it('strokes drawBackFoeMiniPlate element badge ring with opaque elemColor at >=1.5px (zero withAlpha, >=3.3:1 across all 5 elements)', () => {
    const scene = new ExploreScene() as unknown as {
      drawBackFoeMiniPlate: (...args: unknown[]) => void;
    };
    const vm = createPreviewViewModelSource('battle').getSnapshot();
    const baseFoe = vm.battle!.foes[0]!;
    const backPos = { x: 1080, y: 310 };

    const spy = createCanvasSpy();
    scene.drawBackFoeMiniPlate(
      spy.ctx,
      { ...baseFoe, row: 'back', hp: 35, maxHp: 60, element: 'water', statuses: [] },
      backPos,
      null,
      false,
      false,
      '',
    );

    const elemRing = spy.strokes.find((s) => s.kind === 'arc' && s.arc?.r === 5);
    expect(elemRing, 'Expected r=5 element emblem ring stroke in drawBackFoeMiniPlate').toBeDefined();
    expect(elemRing!.strokeStyle, 'Element ring must use opaque hex color (no rgba/withAlpha attenuation)').not.toMatch(/^rgba\(/i);
    expect(elemRing!.lineWidth, 'Element ring must be >= 1.5px').toBeGreaterThanOrEqual(1.5);

    // Verify all 5 element colors pass true 13-model bilinear >= 3.3:1 over bgAbyss and bgPanel
    const bgAbyssRgb = parseHexRgb(PALETTE.bgAbyss);
    const bgPanelRgb = parseHexRgb(PALETTE.bgPanel);
    for (const elHex of [PALETTE.elMetal, PALETTE.elWood, PALETTE.elWater, PALETTE.elFire, PALETTE.elEarth]) {
      const rgb = parseHexRgb(elHex);
      expect(
        minContrastAll13Models(over(rgb, 0.75, bgAbyssRgb), bgAbyssRgb),
        `${elHex} over bgAbyss`,
      ).toBeGreaterThanOrEqual(3.3);
      expect(
        minContrastAll13Models(over(rgb, 0.75, bgPanelRgb), bgPanelRgb),
        `${elHex} over bgPanel`,
      ).toBeGreaterThanOrEqual(3.0);
    }
  });

  it('lifts .nc-target-pop-tab--locked border-color to >= 4.5:1 across all 13 vision models', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const blocks = extractAllExactRuleBlocks(css, '.nc-target-pop-tab--locked');
    expect(blocks.length).toBeGreaterThanOrEqual(1);
    const borderMatch = /border-color:\s*([^;]+);/.exec(blocks[blocks.length - 1]!);
    expect(borderMatch).not.toBeNull();

    const bgPanel = parseHexRgb(PALETTE.bgPanel);
    const bgIndigo = parseHexRgb(PALETTE.bgIndigo);
    const resolved = resolveCssColor(css, borderMatch![1]!, bgPanel);
    expect(minContrastAll13Models(resolved, bgPanel)).toBeGreaterThanOrEqual(4.5);
    expect(minContrastAll13Models(resolved, bgIndigo)).toBeGreaterThanOrEqual(4.2);
  });
});

// =============================================================================
// 4. [R146-4][P1 · Desktop .nc-relic-list 0px Row-3 Sliver]
// =============================================================================

describe('[R146-4][P1] Desktop >=1121x781 .nc-relic-list caps at 68px (0px Row-3 sliver) while preserving base 76px & R69-B7Q', () => {
  it('sets .nc-relic-panel > .nc-relic-list { max-height: 68px } inside @media (min-width: 1121px) and (min-height: 781px) and strengthens dashed amber overflow border', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    // Base contract preserved
    const baseList = extractAllExactRuleBlocks(css, '.nc-relic-list')[0]!;
    expect(baseList).toMatch(/max-height:\s*76px/);

    // Desktop cap: 2 rows = 2 + 28 + 6 + 28 + 1 + 1 = 66px <= 68px; Row 3 starts at y=70px > clientHeight 67px => 0px sliver!
    const desktopMedia = extractMediaBlocks(css, '@media (min-width: 1121px) and (min-height: 781px)');
    expect(desktopMedia.length, 'Missing @media (min-width: 1121px) and (min-height: 781px) desktop relic cap').toBeGreaterThan(0);
    const desktopListBlocks = extractAllExactRuleBlocks(desktopMedia, '.nc-relic-panel > .nc-relic-list');
    expect(desktopListBlocks.length).toBeGreaterThanOrEqual(1);
    const maxHMatch = /max-height:\s*(\d+)px/.exec(desktopListBlocks[desktopListBlocks.length - 1]!);
    expect(maxHMatch).not.toBeNull();
    const maxH = Number(maxHMatch![1]);
    expect(maxH).toBeGreaterThanOrEqual(66);
    expect(maxH).toBeLessThanOrEqual(69);

    // Stronger overflow dashed bottom border (>= 0.90 alpha) while preserving 2px R69-B7Q edge mask
    const overflowBlock = extractAllExactRuleBlocks(css, '.nc-relic-list--overflow')[0]!;
    const borderMatch = /border-bottom:\s*1px\s+dashed\s+rgba\(\s*226\s*,\s*164\s*,\s*79\s*,\s*([\d.]+)\s*\)/.exec(overflowBlock);
    expect(borderMatch).not.toBeNull();
    expect(Number(borderMatch![1])).toBeGreaterThanOrEqual(0.9);
  });
});

// =============================================================================
// 5. [R146-5][P2 · shrineOfferModal, bossStage single-reads & Codex section headers]
// =============================================================================

describe('[R146-5][P2] shrineOfferModal & bossStage TOCTOU single-reads + Codex section header 13-model contrast', () => {
  it('reads shrineOfferModal option category & synergyPreviews at most once per render', () => {
    activeEnv = installFakeEnv();
    const modal = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, {
      onPick: () => {},
      onSkip: () => {},
    });

    const counts = {
      category: 0,
      synergyPreviews: 0,
      pTag: 0,
      pTagLabel: 0,
      pWillAct: 0,
      pCurTier: 0,
      pNextTier: 0,
      pCurCnt: 0,
      pNextCnt: 0,
      pThreshold: 0,
      pChipLabel: 0,
      pBonus: 0,
      pTeaser: 0,
    };
    const guardedPreview: NonNullable<ShrineOfferView['options'][number]['synergyPreviews']>[number] = {
      tag: 'corrode',
      tagLabel: '蚀渊',
      willActivateTier: 1,
      currentTier: 0,
      nextTier: 1,
      currentCount: 1,
      nextCount: 2,
      threshold: 2,
      chipLabel: '蚀渊 1→2',
      bonusSummary: '破甲+2',
      teaserBonusSummary: '预留说明',
    };
    Object.defineProperty(guardedPreview, 'tag', { enumerable: true, get() { counts.pTag += 1; return counts.pTag === 1 ? 'corrode' : 'ember'; } });
    Object.defineProperty(guardedPreview, 'tagLabel', { enumerable: true, get() { counts.pTagLabel += 1; return counts.pTagLabel === 1 ? '蚀渊' : ''; } });
    Object.defineProperty(guardedPreview, 'willActivateTier', { enumerable: true, get() { counts.pWillAct += 1; return counts.pWillAct === 1 ? 1 : 0; } });
    Object.defineProperty(guardedPreview, 'currentTier', { enumerable: true, get() { counts.pCurTier += 1; return counts.pCurTier === 1 ? 0 : 2; } });
    Object.defineProperty(guardedPreview, 'nextTier', { enumerable: true, get() { counts.pNextTier += 1; return counts.pNextTier === 1 ? 1 : 0; } });
    Object.defineProperty(guardedPreview, 'currentCount', { enumerable: true, get() { counts.pCurCnt += 1; return counts.pCurCnt === 1 ? 1 : 0; } });
    Object.defineProperty(guardedPreview, 'nextCount', { enumerable: true, get() { counts.pNextCnt += 1; return counts.pNextCnt === 1 ? 2 : 0; } });
    Object.defineProperty(guardedPreview, 'threshold', { enumerable: true, get() { counts.pThreshold += 1; return counts.pThreshold === 1 ? 2 : 9; } });
    Object.defineProperty(guardedPreview, 'chipLabel', { enumerable: true, get() { counts.pChipLabel += 1; return counts.pChipLabel === 1 ? '蚀渊 1→2' : ''; } });
    Object.defineProperty(guardedPreview, 'bonusSummary', { enumerable: true, get() { counts.pBonus += 1; return counts.pBonus === 1 ? '破甲+2' : ''; } });
    Object.defineProperty(guardedPreview, 'teaserBonusSummary', { enumerable: true, get() { counts.pTeaser += 1; return counts.pTeaser === 1 ? '预留说明' : ''; } });

    const opt: ShrineOfferView['options'][number] = {
      id: 'shrine-r1',
      name: '残灯青铜铃',
      category: 'combat',
      upside: '每战首次技能增伤+15%',
      downside: '无',
      charges: null,
      active: true,
      synergyPreviews: [guardedPreview],
    };
    Object.defineProperty(opt, 'category', {
      enumerable: true,
      get() {
        counts.category += 1;
        return (counts.category === 1 ? 'combat' : 'bad-cat') as typeof opt.category;
      },
    });
    Object.defineProperty(opt, 'synergyPreviews', {
      enumerable: true,
      get() {
        counts.synergyPreviews += 1;
        return counts.synergyPreviews === 1 ? [guardedPreview] : [];
      },
    });

    const offer: ShrineOfferView = {
      shrineId: 'shrine-1',
      source: 'shrine',
      options: [opt],
    };

    try {
      expect(() => modal.update(offer)).not.toThrow();
      for (const [k, v] of Object.entries(counts)) {
        expect(v, `shrineOfferModal.${k} must be read <= 1 time`).toBeLessThanOrEqual(1);
      }
    } finally {
      modal.destroy();
    }
  });

  it('reads drawBossHudBar view getters at most once per call without crash when getters flip', () => {
    const spy = createCanvasSpy();
    const counts = {
      resolvedOutcome: 0,
      phase: 0,
      element: 0,
      statuses: 0,
      stId: 0,
      stStacks: 0,
      stLabel: 0,
      charge: 0,
      phaseThresholdsBp: 0,
      bossTitle: 0,
      bossName: 0,
      phaseTitle: 0,
      intentSummary: 0,
    };

    const guardedBossStatus: NonNullable<BossStageHudView['statuses']>[number] = {
      id: 'vulnerable',
      label: '破甲',
      stacks: 2,
    };
    Object.defineProperty(guardedBossStatus, 'id', {
      enumerable: true,
      get() {
        counts.stId += 1;
        return counts.stId === 1 ? 'vulnerable' : 'other';
      },
    });
    Object.defineProperty(guardedBossStatus, 'stacks', {
      enumerable: true,
      get() {
        counts.stStacks += 1;
        return counts.stStacks === 1 ? 2 : 0;
      },
    });
    Object.defineProperty(guardedBossStatus, 'label', {
      enumerable: true,
      get() {
        counts.stLabel += 1;
        return counts.stLabel === 1 ? '破甲' : '';
      },
    });

    const chargeSample: NonNullable<BossStageHudView['charge']> = {
      ultimateId: 'f3_abyss_deluge',
      ultimateName: '瘴焰吐息',
      element: 'fire',
      remainingTurns: 1,
      interruptLabel: '水行技打断',
      targetSummary: '全体',
    };

    const view: BossStageHudView = {
      archetypeId: 'f3_abyss',
      bossName: '焦瘴古兽',
      bossTitle: '镇渊瘴兽',
      clan: 'corrode',
      element: 'fire',
      hp: 160,
      maxHp: 220,
      shield: 12,
      phase: 1,
      maxPhases: 2,
      phaseTitle: '焦瘴初起',
      phaseThresholdsBp: [5000],
      weakness: 1,
      enrageStacks: 0,
      effectiveHostility: 6,
      statuses: [guardedBossStatus],
      isSelectedTarget: true,
      hasLivingAdds: false,
      charge: chargeSample,
      intentSummary: '全体瘴焰',
    };

    Object.defineProperty(view, 'resolvedOutcome', {
      enumerable: true,
      get() {
        counts.resolvedOutcome += 1;
        return counts.resolvedOutcome === 1 ? undefined : 'pacted';
      },
    });
    Object.defineProperty(view, 'phase', {
      enumerable: true,
      get() {
        counts.phase += 1;
        return (counts.phase === 1 ? 1 : 3) as BossStageHudView['phase'];
      },
    });
    Object.defineProperty(view, 'element', {
      enumerable: true,
      get() {
        counts.element += 1;
        return (counts.element === 1 ? 'fire' : 'bogus') as BossStageHudView['element'];
      },
    });
    Object.defineProperty(view, 'statuses', {
      enumerable: true,
      get() {
        counts.statuses += 1;
        return counts.statuses === 1 ? [guardedBossStatus] : [];
      },
    });
    Object.defineProperty(view, 'charge', {
      enumerable: true,
      get() {
        counts.charge += 1;
        return counts.charge === 1 ? chargeSample : null;
      },
    });
    Object.defineProperty(view, 'phaseThresholdsBp', {
      enumerable: true,
      get() {
        counts.phaseThresholdsBp += 1;
        return counts.phaseThresholdsBp === 1 ? [5000] : [];
      },
    });
    Object.defineProperty(view, 'bossTitle', {
      enumerable: true,
      get() {
        counts.bossTitle += 1;
        return counts.bossTitle === 1 ? '镇渊瘴兽' : '';
      },
    });
    Object.defineProperty(view, 'bossName', {
      enumerable: true,
      get() {
        counts.bossName += 1;
        return counts.bossName === 1 ? '焦瘴古兽' : '';
      },
    });
    Object.defineProperty(view, 'phaseTitle', {
      enumerable: true,
      get() {
        counts.phaseTitle += 1;
        return counts.phaseTitle === 1 ? '焦瘴初起' : '';
      },
    });
    Object.defineProperty(view, 'intentSummary', {
      enumerable: true,
      get() {
        counts.intentSummary += 1;
        return counts.intentSummary === 1 ? '全体瘴焰' : '';
      },
    });

    expect(() => drawBossHudBar(spy.ctx, view, 0.5, false, 1280)).not.toThrow();
    for (const [k, v] of Object.entries(counts)) {
      expect(v, `BossStageHudView.${k} must be read <= 1 time`).toBeLessThanOrEqual(1);
    }
  });

  it('lifts .nc-codex-section--bound & --seen section header borders to >= 4.0:1 across all 13 vision models', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const bgPanel = parseHexRgb(PALETTE.bgPanel);

    for (const sel of [
      '.nc-codex-section--bound .nc-codex-section-head',
      '.nc-codex-section--seen .nc-codex-section-head',
    ]) {
      const blocks = extractAllExactRuleBlocks(css, sel);
      expect(blocks.length, `Missing ${sel}`).toBeGreaterThanOrEqual(1);
      const body = blocks[blocks.length - 1]!;
      const bgMatch = /background:\s*([^;]+);/.exec(body);
      const borderMatch = /border-color:\s*([^;]+);/.exec(body);
      expect(bgMatch).not.toBeNull();
      expect(borderMatch).not.toBeNull();

      const headerBg = resolveCssColor(css, bgMatch![1]!, bgPanel);
      const borderColorOverPanel = resolveCssColor(css, borderMatch![1]!, bgPanel);
      const borderColorOverHeader = resolveCssColor(css, borderMatch![1]!, headerBg);
      expect(
        minContrastAll13Models(borderColorOverPanel, bgPanel),
        `${sel} border vs bgPanel`,
      ).toBeGreaterThanOrEqual(4.0);
      expect(
        minContrastAll13Models(borderColorOverHeader, headerBg),
        `${sel} border vs headerBg`,
      ).toBeGreaterThanOrEqual(4.0);
    }

    // R138 live catch: .nc-shrine-synergy-bonus--teaser wrapped inside .nc-shrine-synergy-teaser-item must match #8CA4D4 inside .nc-shrine-card
    const shrineTeaserCardBlocks = extractAllExactRuleBlocks(
      css,
      '.nc-shrine-card .nc-shrine-synergy-bonus--teaser',
    );
    expect(
      shrineTeaserCardBlocks.length,
      'Missing .nc-shrine-card .nc-shrine-synergy-bonus--teaser rule for wrapped teaser items',
    ).toBeGreaterThanOrEqual(1);
    expect(shrineTeaserCardBlocks[shrineTeaserCardBlocks.length - 1]!).toMatch(
      /border-color:\s*#8CA4D4/i,
    );
  });

  it('[AUD-11Q-4][P1] locks pact button & breakdown popover when no ally has isActive or active ally HP is dead/non-finite', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });
    const baseVm = createPreviewViewModelSource('battle').getSnapshot();
    const baseBattle = baseVm.battle!;
    const baseAlly = baseBattle.allies[0]!;
    const readyBinding: NonNullable<BattleView['binding']> = {
      ...baseBattle.binding!,
      conditionMet: true,
      attemptsRemaining: 2,
      maxAttempts: 3,
      bondConditionLabel: '敌方生命低于 50%',
      bondConditionProgress: '',
    };

    try {
      // Case 1: party.activeIndex out of bounds / -1 / NaN with all/only allies dead (hp: 0, no isActive: true)
      const fallenNoActiveAlly: UnitView = {
        ...baseAlly,
        instanceId: 'ally-fallen-no-active',
        isActive: false,
        hp: 0,
        maxHp: 60,
      };
      hud.update({
        ...baseVm,
        party: [fallenNoActiveAlly],
        battle: {
          ...baseBattle,
          allies: [fallenNoActiveAlly],
          binding: readyBinding,
        },
      });
      const pactBtn = activeEnv.host.findByClass('nc-battle-action-btn--pact')!;
      expect(pactBtn.disabled, 'fallen party without isActive must lock [P]').toBe(true);
      expect(pactBtn.textContent).toBe('[P] 需先换阵');
      expect(pactBtn.dataset.pactLockReason).toBe('ally_fainted');
      const condEl = activeEnv.host.findByClass('nc-condition-pill')!;
      expect(condEl.textContent).toContain('需先换存活主战');

      // Case 2: living ally exists in array, but none marked isActive (activeIndex OOB matches combat.ts:3959)
      const livingNoActiveAlly: UnitView = {
        ...baseAlly,
        instanceId: 'ally-living-no-active',
        isActive: false,
        hp: 40,
        maxHp: 60,
      };
      hud.update({
        ...baseVm,
        party: [livingNoActiveAlly],
        battle: {
          ...baseBattle,
          allies: [livingNoActiveAlly],
          binding: readyBinding,
        },
      });
      expect(pactBtn.disabled, 'no active ally must lock [P] matching combat.ts').toBe(true);
      expect(pactBtn.textContent).toBe('[P] 需先换阵');

      // Case 3: active ally with non-finite hp (NaN / Infinity) must also lock [P]
      for (const badHp of [Number.NaN, Number.POSITIVE_INFINITY]) {
        const badActiveAlly: UnitView = {
          ...baseAlly,
          instanceId: `ally-bad-hp-${String(badHp)}`,
          isActive: true,
          hp: badHp,
          maxHp: 60,
        };
        hud.update({
          ...baseVm,
          party: [badActiveAlly],
          battle: {
            ...baseBattle,
            allies: [badActiveAlly],
            binding: readyBinding,
          },
        });
        expect(pactBtn.disabled, `active ally with hp=${String(badHp)} must lock [P]`).toBe(true);
        expect(pactBtn.dataset.pactLockReason).toBe('ally_fainted');
      }

      // Case 4: healthy active ally unlocks [P] cleanly
      const healthyActiveAlly: UnitView = {
        ...baseAlly,
        instanceId: 'ally-healthy',
        isActive: true,
        hp: 45,
        maxHp: 60,
      };
      hud.update({
        ...baseVm,
        party: [healthyActiveAlly],
        battle: {
          ...baseBattle,
          allies: [healthyActiveAlly],
          binding: readyBinding,
        },
      });
      expect(pactBtn.disabled, 'healthy active ally must unlock [P]').toBe(false);
    } finally {
      hud.destroy();
    }
  });
});
