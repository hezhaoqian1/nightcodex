/**
 * R69-B9D (Push #50 — Core [R152-5/6], [R153-3], [R153-4] & Audit R158 #3/#4/#7 Closure):
 * Strictly RED -> GREEN verification for:
 * 1. [R153-3][P1] baseCampOverlay catch rollback releases squad/loadout listeners & DOM caches,
 *    and update(null) never skips cleanup while listeners/cards remain.
 * 2. [R153-4][P1] Single-read contract in baseCampOverlay.renderLoadout + revoked-Proxy fail-closed
 *    across shrineOfferModal, hud.update, and bossStage.drawBossHudBar.
 * 3. [R152-5/6] & [R158-#3/#4] Sparse 2e7 caps + revoked-Proxy safety + cache key-length caps +
 *    renderCreatureToCanvas pixelSize cap in statusAura.ts, creatures.ts, and emblems.ts.
 * 4. [R158-#7] True 13-model WCAG SC 1.4.11 >= 3.0:1 across statusAura.drawEmberPlinthHalo
 *    (trough alpha >= 0.74 & <= 0.80, back-row lineWidth >= 1.5) and 3 styles.css borders.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { drawBossHudBar, releaseBossStageContextCaches, type BossStageHudView } from '../src/render/bossStage';
import {
  disposeCreatureCaches,
  drawCreature,
  getCreatureCacheStats,
  prewarmCreatureRenderer,
  renderCreatureToCanvas,
} from '../src/render/creatures';
import {
  disposeEmblemCaches,
  drawClanEmblem,
  getEmblemCacheStats,
} from '../src/render/emblems';
import { PALETTE } from '../src/render/palette';
import {
  drawUnitStatusAuras,
  hasVisibleStatusAura,
  type UnitStatusAuraInput,
} from '../src/render/statusAura';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import type { BaseCampView } from '../src/ui/baseCampView';
import { mountHud } from '../src/ui/hud';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type { ShrineOfferView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Fake DOM + Canvas Stubs
// =============================================================================

type Listener = (ev?: Record<string, unknown>) => void;

class FakeClassList {
  private readonly el: FakeElement;
  constructor(el: FakeElement) {
    this.el = el;
  }
  private tokens(): string[] {
    return this.el.className
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  add(...names: string[]): void {
    const s = new Set(this.tokens());
    for (const n of names) if (n) s.add(n);
    this.el.className = [...s].join(' ');
  }
  remove(...names: string[]): void {
    const rm = new Set(names);
    this.el.className = this.tokens().filter((t) => !rm.has(t)).join(' ');
  }
  contains(name: string): boolean {
    return this.tokens().includes(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force ?? !this.contains(name);
    if (next) this.add(name);
    else this.remove(name);
    return next;
  }
}

class FakeElement {
  public readonly nodeType = 1;
  public readonly tagName: string;
  public readonly ownerDocument: FakeDocument;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public title = '';
  public type = '';
  public value = '';
  public min = '';
  public max = '';
  public step = '';
  public width = 0;
  public height = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public clientWidth = 0;
  public scrollTop = 0;
  public isConnected = true;
  public parentNode: FakeElement | null = null;
  public parentElement: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly classList: FakeClassList;
  public readonly listeners = new Map<string, Listener[]>();
  private _text = '';

  constructor(tag: string, ownerDoc: FakeDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDoc;
    this.classList = new FakeClassList(this);
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this._text = v ?? '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }
  appendChild(child: FakeElement): FakeElement {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.parentElement = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }
  insertBefore(child: FakeElement, ref: FakeElement | null): FakeElement {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.parentElement = this;
    child.isConnected = this.isConnected;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, child);
    else this.children.push(child);
    return child;
  }
  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      child.isConnected = false;
    }
    return child;
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this._text = '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v));
    if (k === 'id') this.id = String(v);
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  getAttributeNames(): string[] {
    return [...this.attributes.keys()];
  }
  contains(other: unknown): boolean {
    let cur = other as FakeElement | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
  }
  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }
  getBoundingClientRect(): DOMRect {
    return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) };
  }
  getContext(): CanvasRenderingContext2D {
    return createStubCtx();
  }
  countListenersSubtree(): number {
    let n = 0;
    for (const list of this.listeners.values()) n += list.length;
    for (const c of this.children) n += c.countListenersSubtree();
    return n;
  }
  findAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    for (const c of this.children) {
      if (pred(c)) out.push(c);
      c.findAll(pred, out);
    }
    return out;
  }
  findByClass(cls: string): FakeElement | null {
    return this.findAll((e) => e.classList.contains(cls))[0] ?? null;
  }
  querySelectorAll(): FakeElement[] {
    return [];
  }
}

class FakeDocument {
  public readonly documentElement: FakeElement;
  public readonly body: FakeElement;
  public activeElement: FakeElement | null = null;
  public readonly createdElements: FakeElement[] = [];

  constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }
  createElement(tag: string): FakeElement {
    const el = new FakeElement(tag, this);
    this.createdElements.push(el);
    return el;
  }
  querySelectorAll(): FakeElement[] {
    return [];
  }
  addEventListener(): void {}
  removeEventListener(): void {}
}

function createStubCtx(strokeLog?: Array<{ strokeStyle: unknown; alpha: number; lineWidth: number }>): CanvasRenderingContext2D {
  const ctx: Record<string, unknown> = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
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
    rect() {},
    roundRect() {},
    fill() {},
    stroke() {
      strokeLog?.push({
        strokeStyle: ctx.strokeStyle,
        alpha: Number(ctx.globalAlpha),
        lineWidth: Number(ctx.lineWidth),
      });
    },
    fillRect() {},
    strokeRect() {},
    clearRect() {},
    fillText() {},
    strokeText() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    translate() {},
    rotate() {},
    scale() {},
    setTransform() {},
    getTransform() {
      return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    },
    clip() {},
    setLineDash() {},
    drawImage() {},
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    measureText(s: string) {
      return { width: String(s ?? '').length * 8 };
    },
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

class FakeOffscreenCanvas {
  public width: number;
  public height: number;
  constructor(w: number, h: number) {
    this.width = w;
    this.height = h;
  }
  getContext(): CanvasRenderingContext2D {
    return createStubCtx();
  }
}

interface InstalledEnv {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly restore: () => void;
}

function installFakeDom(opts?: { readonly withOffscreen?: boolean }): InstalledEnv {
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const g = globalThis as Record<string, unknown>;
  const saved = {
    document: g.document,
    window: g.window,
    HTMLElement: g.HTMLElement,
    OffscreenCanvas: g.OffscreenCanvas,
  };
  g.document = doc;
  g.window = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame() {
      return 1;
    },
    cancelAnimationFrame() {},
    getComputedStyle() {
      return { display: 'block', visibility: 'visible' };
    },
    matchMedia() {
      return { matches: false };
    },
  };
  g.HTMLElement = FakeElement;
  if (opts?.withOffscreen) {
    g.OffscreenCanvas = FakeOffscreenCanvas;
  }
  return {
    doc,
    host,
    restore() {
      g.document = saved.document;
      g.window = saved.window;
      g.HTMLElement = saved.HTMLElement;
      g.OffscreenCanvas = saved.OffscreenCanvas;
    },
  };
}

// =============================================================================
// 13-Model WCAG Contrast Helper
// =============================================================================

type Rgb = readonly [number, number, number];
const CVD_MATRICES: Readonly<Record<string, readonly [Rgb, Rgb, Rgb]>> = {
  normal: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  machadoP: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  machadoD: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  machadoT: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
  vienotP: [
    [0.567, 0.433, 0],
    [0.558, 0.442, 0],
    [0, 0.242, 0.758],
  ],
  vienotD: [
    [0.625, 0.375, 0],
    [0.7, 0.3, 0],
    [0, 0.3, 0.7],
  ],
  vienotT: [
    [0.95, 0.05, 0],
    [0, 0.433, 0.567],
    [0, 0.475, 0.525],
  ],
};

function srgbToLin(c: number): number {
  const n = c / 255;
  return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
}
function linToSrgb(c: number): number {
  const cl = Math.max(0, Math.min(1, c));
  const v = cl <= 0.0031308 ? cl * 12.92 : 1.055 * Math.pow(cl, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(v * 255)));
}
function relLum(rgb: Rgb): number {
  return 0.2126 * srgbToLin(rgb[0]) + 0.7152 * srgbToLin(rgb[1]) + 0.0722 * srgbToLin(rgb[2]);
}
function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relLum(a);
  const lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
function alphaOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}
function minContrast13(fg: Rgb, bg: Rgb): number {
  let minCr = Number.POSITIVE_INFINITY;
  for (const m of Object.values(CVD_MATRICES)) {
    const sFg: Rgb = [
      Math.max(0, Math.min(255, m[0][0] * fg[0] + m[0][1] * fg[1] + m[0][2] * fg[2])),
      Math.max(0, Math.min(255, m[1][0] * fg[0] + m[1][1] * fg[1] + m[1][2] * fg[2])),
      Math.max(0, Math.min(255, m[2][0] * fg[0] + m[2][1] * fg[1] + m[2][2] * fg[2])),
    ];
    const sBg: Rgb = [
      Math.max(0, Math.min(255, m[0][0] * bg[0] + m[0][1] * bg[1] + m[0][2] * bg[2])),
      Math.max(0, Math.min(255, m[1][0] * bg[0] + m[1][1] * bg[1] + m[1][2] * bg[2])),
      Math.max(0, Math.min(255, m[2][0] * bg[0] + m[2][1] * bg[1] + m[2][2] * bg[2])),
    ];
    minCr = Math.min(minCr, contrastRatio(sFg, sBg));

    const lFgIn: Rgb = [srgbToLin(fg[0]), srgbToLin(fg[1]), srgbToLin(fg[2])];
    const lBgIn: Rgb = [srgbToLin(bg[0]), srgbToLin(bg[1]), srgbToLin(bg[2])];
    const lFg: Rgb = [
      linToSrgb(m[0][0] * lFgIn[0] + m[0][1] * lFgIn[1] + m[0][2] * lFgIn[2]),
      linToSrgb(m[1][0] * lFgIn[0] + m[1][1] * lFgIn[1] + m[1][2] * lFgIn[2]),
      linToSrgb(m[2][0] * lFgIn[0] + m[2][1] * lFgIn[1] + m[2][2] * lFgIn[2]),
    ];
    const lBg: Rgb = [
      linToSrgb(m[0][0] * lBgIn[0] + m[0][1] * lBgIn[1] + m[0][2] * lBgIn[2]),
      linToSrgb(m[1][0] * lBgIn[0] + m[1][1] * lBgIn[1] + m[1][2] * lBgIn[2]),
      linToSrgb(m[2][0] * lBgIn[0] + m[2][1] * lBgIn[1] + m[2][2] * lBgIn[2]),
    ];
    minCr = Math.min(minCr, contrastRatio(lFg, lBg));
  }
  return minCr;
}

function readStylesCss(): string {
  return fs
    .readFileSync(path.resolve(process.cwd(), 'src/ui/styles.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractExactRuleBlocks(css: string, selector: string): string[] {
  const out: string[] = [];
  const re = /([^{}@]+)\{([^{}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const sels = m[1]!.split(',').map((s) => s.trim().replace(/\s+/g, ' '));
    if (sels.includes(selector.replace(/\s+/g, ' '))) {
      out.push(m[2]!);
    }
  }
  return out;
}

function parseRgba(str: string): { readonly rgb: Rgb; readonly alpha: number } | null {
  const m = /rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)/.exec(str);
  if (!m) return null;
  return {
    rgb: [Number(m[1]), Number(m[2]), Number(m[3])],
    alpha: Number(m[4]),
  };
}

let activeEnv: InstalledEnv | null = null;
afterEach(() => {
  disposeCreatureCaches();
  disposeEmblemCaches();
  activeEnv?.restore();
  activeEnv = null;
});

describe('[R69-B9D] Core [R152-5/6], [R153-3], [R153-4] & Audit R158 #3/#4/#7 closure', () => {
  it('[R153-3] baseCampOverlay catch rollback releases squad/loadout listeners & DOM caches with zero leak on mid-update throw', () => {
    activeEnv = installFakeDom();
    const overlay = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onStartRun() {},
      onToggleStarter() {},
      onSelectDifficulty() {},
      onSelectStartingRelic() {},
    });
    try {
      const baseView: BaseCampView = {
        runsAttempted: 2,
        runsCompleted: 1,
        bestFloor: 3,
        maxPartySize: 3,
        codexBoundCount: 6,
        codexTotalSpecies: 84,
        globalBonusPct: 12,
        globalBonusSummary: '测试加成',
        unlockedCount: 2,
        lockedCount: 0,
        selectedStarterIds: ['corrode_briar'],
        defaultStarterIds: ['corrode_briar'],
        starters: [
          {
            speciesId: 'corrode_briar',
            name: '苔棘',
            clan: 'corrode',
            element: 'wood',
            rarity: 'common',
            roleLabel: '侵蚀',
            habitatLabel: '第 1 层',
            minFloor: 1,
            maxHp: 80,
            atk: 20,
            def: 12,
            spd: 14,
            state: 'selected',
            selectedSlotNumber: 1,
            unlockConditionLabel: '',
            unlockProgressLabel: null,
            unlockedJustNow: false,
            discovered: true,
          },
        ],
        startingRelicOptions: [
          {
            id: 'relic_ember_hearth',
            name: '余烬火盆',
            upside: '增益',
            downside: '代价',
            unlocked: true,
            selected: true,
            conditionLabel: '',
            progressLabel: '',
          },
        ],
        difficultyOptions: [
          {
            id: 'standard',
            name: '常夜',
            description: '标准难度',
            badgeLabel: '常规',
            unlocked: true,
            selected: true,
            conditionLabel: '',
            progressLabel: '',
          },
        ],
        lastRun: null,
      };
      // Build a hostile view where squad + loadout succeed, then roster throws mid-update!
      const hostileView: Record<string, unknown> = { ...baseView };
      let startersReads = 0;
      Object.defineProperty(hostileView, 'starters', {
        configurable: true,
        enumerable: true,
        get() {
          startersReads += 1;
          if (startersReads === 1) return baseView.starters;
          throw new Error('simulated mid-render throw');
        },
      });
      // Instead throw via roster DOM append after squad & loadout already mounted listeners!
      const squadSlots = activeEnv.host.findByClass('nc-basecamp-squad-slots')!;
      const loadoutSection = activeEnv.host.findByClass('nc-basecamp-loadout-section')!;
      const rosterGrid = activeEnv.host.findByClass('nc-basecamp-roster-grid')!;
      const origAppend = rosterGrid.appendChild.bind(rosterGrid);
      rosterGrid.appendChild = () => {
        throw new Error('roster boom');
      };

      expect(() => overlay.update(baseView)).toThrow('roster boom');
      expect(overlay.isOpen()).toBe(false);
      // Rollback must have cleaned ALL squad & loadout listeners & DOM nodes immediately!
      expect(squadSlots.children).toHaveLength(0);
      expect(squadSlots.countListenersSubtree()).toBe(0);
      expect(loadoutSection.children).toHaveLength(0);
      expect(loadoutSection.countListenersSubtree()).toBe(0);

      // Restore appendChild and verify subsequent update(null) is clean
      rosterGrid.appendChild = origAppend;
      expect(() => overlay.update(null)).not.toThrow();
    } finally {
      overlay.destroy();
    }
  });

  it('[R153-4 baseCampOverlay] renderLoadout obeys strict single-read contract on relic & difficulty items', () => {
    activeEnv = installFakeDom();
    const overlay = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onStartRun() {},
      onToggleStarter() {},
      onSelectDifficulty() {},
      onSelectStartingRelic() {},
    });
    try {
      let relicIdReads = 0;
      let relicNameReads = 0;
      let diffIdReads = 0;
      const trackedRelic = {
        get id(): string {
          relicIdReads += 1;
          return 'relic_a';
        },
        get name(): string {
          relicNameReads += 1;
          return '测试遗物';
        },
        upside: '增益',
        downside: '代价',
        unlocked: true,
        selected: true,
        conditionLabel: '',
        progressLabel: '',
      };
      const trackedDiff = {
        get id(): string {
          diffIdReads += 1;
          return 'standard';
        },
        name: '常夜',
        description: '标准',
        badgeLabel: '常规',
        unlocked: true,
        selected: true,
        conditionLabel: '',
        progressLabel: '',
      };
      const view: BaseCampView = {
        runsAttempted: 1,
        runsCompleted: 0,
        bestFloor: 1,
        maxPartySize: 3,
        codexBoundCount: 1,
        codexTotalSpecies: 84,
        globalBonusPct: 0,
        globalBonusSummary: '',
        unlockedCount: 0,
        lockedCount: 0,
        selectedStarterIds: [],
        defaultStarterIds: [],
        starters: [],
        startingRelicOptions: [trackedRelic as unknown as NonNullable<BaseCampView['startingRelicOptions']>[number]],
        difficultyOptions: [trackedDiff as unknown as NonNullable<BaseCampView['difficultyOptions']>[number]],
        lastRun: null,
      };
      overlay.update(view);
      expect(relicIdReads, 'relic.id must be read at most once').toBe(1);
      expect(relicNameReads, 'relic.name must be read at most once').toBe(1);
      expect(diffIdReads, 'difficulty.id must be read at most once').toBe(1);
    } finally {
      overlay.destroy();
    }
  });

  it('[R153-4 shrine/hud/bossStage] fails closed with 0 throws on revoked Proxy inputs across shrineOfferModal, hud.update, and bossStage.drawBossHudBar', () => {
    activeEnv = installFakeDom();
    const revObj = Proxy.revocable({} as Record<string, unknown>, {});
    revObj.revoke();
    const revArr = Proxy.revocable([] as unknown[], {});
    revArr.revoke();

    // 1. shrineOfferModal
    const shrine = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, {
      onPick() {},
      onSkip() {},
    });
    try {
      const validOffer: ShrineOfferView = {
        shrineId: 'shrine_1',
        options: [
          {
            id: 'relic_a',
            name: '余烬灯',
            category: 'combat',
            upside: '+10%',
            downside: '-5%',
            charges: null,
            active: true,
          },
        ],
      };
      shrine.update(validOffer);
      expect(shrine.isOpen()).toBe(true);
      expect(() => shrine.update(revObj.proxy as unknown as ShrineOfferView)).not.toThrow();
      expect(shrine.isOpen()).toBe(false);

      shrine.update(validOffer);
      expect(shrine.isOpen()).toBe(true);
      expect(() =>
        shrine.update({ ...validOffer, options: revArr.proxy as unknown as ShrineOfferView['options'] }),
      ).not.toThrow();
      expect(shrine.isOpen()).toBe(false);

      expect(() =>
        shrine.update({
          ...validOffer,
          options: [
            {
              ...validOffer.options[0]!,
              synergyPreviews: revArr.proxy as unknown as NonNullable<
                ShrineOfferView['options'][number]['synergyPreviews']
              >,
            },
          ],
        }),
      ).not.toThrow();
    } finally {
      shrine.destroy();
    }

    // 2. hud.update
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {});
    try {
      expect(() => hud.update(revObj.proxy as unknown as UiViewModel)).not.toThrow();
      const baseVm = {
        phase: 'explore',
        dungeon: revObj.proxy,
        codex: revObj.proxy,
        party: revArr.proxy,
        relics: revArr.proxy,
        relicSynergies: revArr.proxy,
        battle: {
          foes: revArr.proxy,
          allies: revArr.proxy,
          activeSkills: revArr.proxy,
          binding: revObj.proxy,
        },
        latestEventLine: '',
      };
      expect(() => hud.update(baseVm as unknown as UiViewModel)).not.toThrow();
    } finally {
      hud.destroy();
    }

    // 3. bossStage.drawBossHudBar
    const ctx = createStubCtx();
    try {
      const hostileBoss: BossStageHudView = {
        archetypeId: 'f5_warden_brazier',
        bossName: '古碑守者',
        bossTitle: '第三层首领',
        clan: 'seal',
        element: 'earth',
        hp: 200,
        maxHp: 400,
        shield: 20,
        phase: 1,
        maxPhases: 2,
        phaseTitle: '一阶',
        weakness: 0,
        enrageStacks: 0,
        effectiveHostility: 20,
        intentSummary: '重压',
        charge: null,
        statuses: revArr.proxy as unknown as BossStageHudView['statuses'],
        phaseThresholdsBp: revArr.proxy as unknown as BossStageHudView['phaseThresholdsBp'],
      };
      expect(() => drawBossHudBar(ctx, hostileBoss, 0, false, 1280)).not.toThrow();
      expect(() =>
        drawBossHudBar(ctx, revObj.proxy as unknown as BossStageHudView, 0, false, 1280),
      ).not.toThrow();
    } finally {
      releaseBossStageContextCaches(ctx);
    }
  });

  it('[R152-5/6 & R158-#3/#4] bounds sparse 2e7 arrays, guards revoked Proxies, caps cache keys & canvas size in statusAura, creatures, and emblems', () => {
    activeEnv = installFakeDom({ withOffscreen: true });
    disposeCreatureCaches();
    disposeEmblemCaches();
    const ctx = createStubCtx();
    const revObj = Proxy.revocable({} as Record<string, unknown>, {});
    revObj.revoke();
    const revArr = Proxy.revocable([] as unknown[], {});
    revArr.revoke();

    // 1. statusAura.ts: 2e7 sparse statuses + revoked Proxy
    const sparseStatuses = new Array(20_000_000) as UnitStatusAuraInput['statuses'];
    const tAura0 = performance.now();
    expect(
      hasVisibleStatusAura({
        hp: 100,
        maxHp: 100,
        shield: 0,
        weakness: 0,
        statuses: sparseStatuses,
      }),
    ).toBe(false);
    drawUnitStatusAuras(ctx, {
      x: 100,
      y: 100,
      plinthX: 100,
      plinthY: 124,
      size: 64,
      isFront: true,
      hp: 100,
      maxHp: 100,
      shield: 0,
      weakness: 0,
      statuses: sparseStatuses,
      animTimeSec: 0,
      reducedMotion: false,
    });
    expect(performance.now() - tAura0).toBeLessThan(25);
    expect(() => hasVisibleStatusAura(revObj.proxy as unknown as UnitStatusAuraInput)).not.toThrow();
    expect(() =>
      drawUnitStatusAuras(ctx, revObj.proxy as unknown as UnitStatusAuraInput),
    ).not.toThrow();
    expect(() =>
      drawUnitStatusAuras(ctx, {
        x: 100,
        y: 100,
        plinthX: 100,
        plinthY: 124,
        size: 64,
        isFront: true,
        hp: 100,
        maxHp: 100,
        shield: 0,
        weakness: 0,
        statuses: revArr.proxy as unknown as UnitStatusAuraInput['statuses'],
        animTimeSec: 0,
        reducedMotion: false,
      }),
    ).not.toThrow();

    // 2. creatures.ts: 2e7 sparse affixes/specs/sizes + revoked Proxy + cache key-length cap + renderCreatureToCanvas size cap
    const sparseAffixes = new Array(20_000_000) as string[];
    const sparseSpecs = new Array(20_000_000);
    const sparseSizes = new Array(20_000_000) as number[];
    const tCr0 = performance.now();
    drawCreature(
      ctx,
      {
        speciesId: 'corrode_briar',
        clan: 'corrode',
        element: 'wood',
        affixes: sparseAffixes,
      },
      64,
      64,
      80,
      0,
    );
    prewarmCreatureRenderer(sparseSpecs, [64], ctx);
    prewarmCreatureRenderer(
      [{ speciesId: 'corrode_briar', clan: 'corrode', element: 'wood' }],
      sparseSizes,
      ctx,
    );
    expect(performance.now() - tCr0).toBeLessThan(25);

    expect(() =>
      drawCreature(ctx, revObj.proxy as unknown as Parameters<typeof drawCreature>[1], 64, 64, 64, 0),
    ).not.toThrow();
    expect(() =>
      prewarmCreatureRenderer(revArr.proxy as unknown as Parameters<typeof prewarmCreatureRenderer>[0], [64], ctx),
    ).not.toThrow();

    // Oversized 500KB speciesId must NOT pin memory in CREATURE_BITMAP_CACHE
    disposeCreatureCaches();
    const hugePrefix = 'y'.repeat(500_000);
    for (let i = 0; i < 4; i += 1) {
      drawCreature(
        ctx,
        { speciesId: `sp_${i}_${hugePrefix}`, clan: 'corrode', element: 'wood' },
        64,
        64,
        64,
        0,
      );
    }
    expect(getCreatureCacheStats().size, 'Oversized speciesId must bypass CREATURE_BITMAP_CACHE').toBe(0);

    // renderCreatureToCanvas caps extreme pixelSize <= 1024
    const hugeCanvas = renderCreatureToCanvas(
      { speciesId: 'corrode_briar', clan: 'corrode', element: 'wood' },
      50_000,
    );
    expect(hugeCanvas.width).toBeLessThanOrEqual(1024);
    expect(hugeCanvas.height).toBeLessThanOrEqual(1024);

    // 3. emblems.ts: Oversized 500KB options.color must NOT pin memory in EMBLEM_BITMAP_CACHE
    disposeEmblemCaches();
    const hugeComment = 'x'.repeat(500_000);
    for (let i = 0; i < 4; i += 1) {
      drawClanEmblem(ctx, 'corrode', 16, 16, 20, {
        color: `#E2A44F /*${i}_${hugeComment}*/`,
      });
    }
    expect(getEmblemCacheStats().size, 'Oversized custom color must bypass EMBLEM_BITMAP_CACHE').toBe(0);
  });

  it('[R158-#7] clears >= 3.0:1 across all 13 vision models on ember plinth rim & 3 styles.css borders', () => {
    // 1. statusAura.ts drawEmberPlinthHalo (back-row trough pulse=0: animTime = 3*PI/2 / 4.4)
    const strokes: Array<{ strokeStyle: unknown; alpha: number; lineWidth: number }> = [];
    const ctx = createStubCtx(strokes);
    const troughTime = (3 * Math.PI) / (2 * 4.4);
    drawUnitStatusAuras(ctx, {
      x: 100,
      y: 100,
      plinthX: 100,
      plinthY: 124,
      size: 64,
      isFront: false,
      hp: 100,
      maxHp: 100,
      shield: 0,
      weakness: 0,
      clanTelemetry: {
        corrodeStacks: 0,
        corrodeDefShred: 0,
        corrodeEotDamage: 0,
        sealStacks: 0,
        sealSlow: 0,
        echoStacks: 0,
        pendingEcho: 0,
        emberStacks: 3,
        emberBonusPct: 15,
      },
      animTimeSec: troughTime,
      reducedMotion: false,
      layer: 'underlay',
    });
    const emberStroke = strokes.find((s) => s.strokeStyle === PALETTE.amberPrimary);
    expect(emberStroke).toBeDefined();
    expect(emberStroke!.alpha).toBeGreaterThanOrEqual(0.739);
    expect(emberStroke!.alpha).toBeLessThanOrEqual(0.801);
    expect(emberStroke!.lineWidth).toBeGreaterThanOrEqual(1.49);
    const emberComposite = alphaOver([226, 164, 79], emberStroke!.alpha, [28, 36, 56]);
    expect(minContrast13(emberComposite, [28, 36, 56])).toBeGreaterThanOrEqual(3.0);

    // 2-4. styles.css 13-model borders
    const css = readStylesCss();
    const altarCtaBlock = extractExactRuleBlocks(
      css,
      '.nc-altar-options > .nc-altar-option--offer > .nc-altar-cta',
    ).join('\n');
    const altarCtaRgba = parseRgba(altarCtaBlock);
    expect(altarCtaRgba).not.toBeNull();
    expect(
      minContrast13(alphaOver(altarCtaRgba!.rgb, altarCtaRgba!.alpha, [34, 46, 74]), [34, 46, 74]),
    ).toBeGreaterThanOrEqual(3.0);

    const settlementHeaderBlock = extractExactRuleBlocks(
      css,
      '.nc-settlement-card > .nc-settlement-header',
    ).join('\n');
    const settlementBorderMatch = /border-bottom:\s*1px\s+solid\s+(rgba\([^)]+\))/.exec(
      settlementHeaderBlock,
    );
    expect(settlementBorderMatch).not.toBeNull();
    const settlementRgba = parseRgba(settlementBorderMatch![1]!);
    expect(settlementRgba).not.toBeNull();
    expect(
      minContrast13(alphaOver(settlementRgba!.rgb, settlementRgba!.alpha, [25, 34, 56]), [25, 34, 56]),
    ).toBeGreaterThanOrEqual(3.0);

    const lockedChipBlock = extractExactRuleBlocks(
      css,
      '.nc-basecamp-loadout-section .nc-basecamp-loadout-chips > .nc-btn.nc-basecamp-loadout-chip.nc-basecamp-loadout-chip--locked',
    ).join('\n');
    const lockedBorderMatch = /border-color:\s*(rgba\([^)]+\))/.exec(lockedChipBlock);
    expect(lockedBorderMatch).not.toBeNull();
    const lockedRgba = parseRgba(lockedBorderMatch![1]!);
    expect(lockedRgba).not.toBeNull();
    expect(
      minContrast13(alphaOver(lockedRgba!.rgb, lockedRgba!.alpha, [25, 34, 56]), [25, 34, 56]),
    ).toBeGreaterThanOrEqual(3.0);
  });

  it('[R158-P50-1] creatures.drawCreature snapshots spec once & survives revoked spec.affixes and throwing getters on direct draw', () => {
    activeEnv = installFakeDom({ withOffscreen: false });
    const ctx = createStubCtx();
    const revArr = Proxy.revocable([] as string[], {});
    revArr.revoke();

    // 1. size > 84 & no OffscreenCanvas with revoked spec.affixes
    expect(() =>
      drawCreature(
        ctx,
        {
          speciesId: 'corrode_briar',
          clan: 'corrode',
          element: 'wood',
          affixes: revArr.proxy as unknown as readonly string[],
        },
        64,
        64,
        96,
        0,
      ),
    ).not.toThrow();

    // 2. Throwing clan getter
    expect(() =>
      drawCreature(
        ctx,
        {
          speciesId: 'corrode_briar',
          get clan(): never {
            throw new Error('clan boom');
          },
          element: 'wood',
        } as unknown as Parameters<typeof drawCreature>[1],
        64,
        64,
        64,
        0,
      ),
    ).not.toThrow();

    // 3. Single-read speciesId getter (must NOT throw on 2nd read!)
    let spReads = 0;
    expect(() =>
      drawCreature(
        ctx,
        {
          get speciesId(): string {
            spReads += 1;
            if (spReads === 1) return 'corrode_briar';
            throw new Error('speciesId read twice!');
          },
          clan: 'corrode',
          element: 'wood',
        } as unknown as Parameters<typeof drawCreature>[1],
        64,
        64,
        64,
        0,
      ),
    ).not.toThrow();
    expect(spReads).toBe(1);
  });

  it('[R158-P50-2] statusAura.drawUnitStatusAuras single-reads x/y/plinthX/plinthY and guards throwing hp/plinthX getters', () => {
    const ctx = createStubCtx();
    let xReads = 0;
    expect(() =>
      drawUnitStatusAuras(ctx, {
        get x(): number {
          xReads += 1;
          if (xReads === 1) return 100;
          throw new Error('x read twice!');
        },
        y: 100,
        plinthX: 100,
        plinthY: 124,
        size: 64,
        isFront: true,
        hp: 50,
        maxHp: 100,
        shield: 10,
        weakness: 0,
        animTimeSec: 0,
        reducedMotion: false,
      } as unknown as UnitStatusAuraInput),
    ).not.toThrow();
    expect(xReads).toBe(1);

    expect(() =>
      drawUnitStatusAuras(ctx, {
        x: 100,
        y: 100,
        get plinthX(): number {
          throw new Error('plinthX boom');
        },
        plinthY: 124,
        size: 64,
        isFront: true,
        get hp(): number {
          throw new Error('hp boom');
        },
        maxHp: 100,
        shield: 10,
        weakness: 0,
        animTimeSec: 0,
        reducedMotion: false,
      } as unknown as UnitStatusAuraInput),
    ).not.toThrow();
  });

  it('[R158-P50-3] bossStage.drawBossHudBar single-reads view.hp and guards revoked view.charge & throwing scalar getters', () => {
    const ctx = createStubCtx();
    const revObj = Proxy.revocable({} as Record<string, unknown>, {});
    revObj.revoke();
    try {
      let hpReads = 0;
      expect(() =>
        drawBossHudBar(
          ctx,
          {
            archetypeId: 'f5_warden_brazier',
            bossName: '古碑守者',
            bossTitle: '终层首领',
            clan: 'seal',
            element: 'earth',
            get hp(): number {
              hpReads += 1;
              if (hpReads === 1) return 100;
              throw new Error('hp read twice!');
            },
            maxHp: 200,
            shield: 20,
            phase: 1,
            maxPhases: 2,
            phaseTitle: '一阶',
            phaseThresholdsBp: [5000],
            weakness: 0,
            enrageStacks: 0,
            effectiveHostility: 10,
            charge: revObj.proxy as unknown as BossStageHudView['charge'],
            intentSummary: '重压',
          },
          0,
          false,
          1280,
        ),
      ).not.toThrow();
      expect(hpReads).toBe(1);

      expect(() =>
        drawBossHudBar(
          ctx,
          {
            archetypeId: 'f5_warden_brazier',
            bossName: '古碑守者',
            bossTitle: '终层首领',
            clan: 'seal',
            element: 'earth',
            hp: 100,
            get maxHp(): number {
              throw new Error('maxHp boom');
            },
            shield: 0,
            phase: 1,
            maxPhases: 2,
            phaseTitle: '一阶',
            phaseThresholdsBp: [],
            weakness: 0,
            enrageStacks: 0,
            effectiveHostility: 0,
            charge: null,
            intentSummary: null,
          } as unknown as BossStageHudView,
          0,
          false,
          1280,
        ),
      ).not.toThrow();
    } finally {
      releaseBossStageContextCaches(ctx);
    }
  });

  it('[R158-P50-4/5] hud.update guards nested revoked Proxies/Symbols across party, synergies, saveNotice, battle skills/codex/foes/dungeon & single-reads saveNotice.text / onboarding.mode', () => {
    activeEnv = installFakeDom();
    const revObj = Proxy.revocable({} as Record<string, unknown>, {});
    revObj.revoke();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {});
    try {
      let saveNoticeTextReads = 0;
      let onboardingModeReads = 0;
      const hostileVm = {
        phase: 'battle',
        party: [revObj.proxy],
        relics: [revObj.proxy],
        relicSynergies: [{ tier: 1, tag: revObj.proxy, label: '', count: 2 }],
        saveNotice: {
          get text(): string {
            saveNoticeTextReads += 1;
            return '已存盘';
          },
          tone: Symbol('t'),
        },
        onboarding: {
          get mode(): string {
            onboardingModeReads += 1;
            return 'battle';
          },
          text: '首战引导',
        },
        dungeon: {
          floor: 1,
          maxFloor: 5,
          get width(): number {
            throw new Error('width boom');
          },
          height: 10,
          cells: [],
        },
        codex: {
          boundSpeciesCount: 1,
          totalSpecies: 84,
          completionPct: 1,
          entries: [revObj.proxy],
        },
        battle: {
          foes: [
            {
              instanceId: 'f1',
              speciesId: 'corrode_briar',
              get hp(): number {
                throw new Error('foe hp boom');
              },
              row: 'front',
            },
          ],
          allies: [revObj.proxy],
          activeSkills: [revObj.proxy],
          binding: {
            targetInstanceId: 'f1',
            targetSpeciesId: 'corrode_briar',
            targetName: '苔棘',
            conditionMet: false,
            get targetElement(): string {
              throw new Error('targetElement boom');
            },
          },
        },
        latestEventLine: '',
      };

      expect(() => hud.update(hostileVm as unknown as UiViewModel)).not.toThrow();
      expect(saveNoticeTextReads, 'saveNotice.text must be read at most once').toBe(1);
      expect(onboardingModeReads, 'onboarding.mode must be read at most once').toBe(1);

      // [R158-P50-R2-2] Explore phase (minimap visible!) with throwing dungeon.width/floorTelemetry/stairsUnlocked
      expect(() =>
        hud.update({
          phase: 'explore',
          party: [],
          relics: [],
          dungeon: {
            floor: 1,
            maxFloor: 5,
            turn: 1,
            playerX: 1,
            playerY: 1,
            get width(): number {
              throw new Error('minimap width boom');
            },
            height: 8,
            get floorTelemetry(): never {
              throw new Error('telemetry boom');
            },
            get stairsUnlocked(): boolean {
              throw new Error('stairs boom');
            },
            cells: [],
          },
          codex: { boundSpeciesCount: 0, totalSpecies: 84, completionPct: 0, entries: [] },
          latestEventLine: '',
        } as unknown as UiViewModel),
      ).not.toThrow();

      // [R158-P50-R3-1] Revoked Proxy values for dungeon.floorTelemetry & dungeon.floorTheme + throwing inner getters
      expect(() =>
        hud.update({
          phase: 'explore',
          party: [],
          relics: [],
          dungeon: {
            floor: 1,
            maxFloor: 5,
            turn: 2,
            playerX: 1,
            playerY: 1,
            width: 8,
            height: 8,
            floorTelemetry: revObj.proxy,
            floorTheme: revObj.proxy,
            cells: [],
          },
          codex: { boundSpeciesCount: 0, totalSpecies: 84, completionPct: 0, entries: [] },
          latestEventLine: '',
        } as unknown as UiViewModel),
      ).not.toThrow();
    } finally {
      hud.destroy();
    }
  });

  it('[R158-P50-R2-1] statusAura.drawUnitStatusAuras single-reads and guards throwing input.maxHp with shield > 0', () => {
    const ctx = createStubCtx();
    expect(() =>
      drawUnitStatusAuras(ctx, {
        x: 100,
        y: 100,
        plinthX: 100,
        plinthY: 124,
        size: 64,
        isFront: true,
        hp: 50,
        get maxHp(): number {
          throw new Error('maxHp boom');
        },
        shield: 10,
        weakness: 0,
        animTimeSec: 0,
        reducedMotion: false,
      } as unknown as UnitStatusAuraInput),
    ).not.toThrow();

    let maxHpReads = 0;
    expect(() =>
      drawUnitStatusAuras(ctx, {
        x: 100,
        y: 100,
        plinthX: 100,
        plinthY: 124,
        size: 64,
        isFront: true,
        hp: 50,
        get maxHp(): number {
          maxHpReads += 1;
          return 100;
        },
        shield: 10,
        weakness: 0,
        animTimeSec: 0,
        reducedMotion: false,
      } as unknown as UnitStatusAuraInput),
    ).not.toThrow();
    expect(maxHpReads, 'input.maxHp must be read at most once').toBe(1);
  });
});
