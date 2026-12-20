import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { getFloorMinimapPalette, type FloorNumber } from '../src/render/floorThemes';
import { ELEMENT_LABELS, PALETTE, hexToRgb, withAlpha } from '../src/render/palette';
import { createRun, type RelicSynergyTag } from '../src/sim/index';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import { createPreviewBaseCampView } from '../src/ui/baseCampView';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  CodexEntryView,
  CodexView,
  DungeonView,
  MinimapCellView,
  RelicOfferSynergyPreview,
  RelicSynergyBadgeView,
  ShrineOfferView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// CSS & WCAG 2.1 AA + Machado CVD Contrast Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

const WORKTREE_ROOT = path.resolve(__dirname, '..');

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractStandaloneRuleBlock(css: string, selector: string): string {
  const escaped = escapeRegExp(selector);
  const re = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`);
  return re.exec(css)?.[1] ?? '';
}

function toRgb(hex: string): Rgb {
  const { r, g, b } = hexToRgb(hex);
  return [r, g, b];
}

function resolveCssHexVar(css: string, varName: string): Rgb {
  const re = new RegExp(`${escapeRegExp(varName)}\\s*:\\s*(#[0-9a-fA-F]{6})`);
  const match = re.exec(css);
  expect(match, `Missing CSS var ${varName}`).not.toBeNull();
  return toRgb(match![1]!);
}

function blendRgbaOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}

function linearizeChannel(c255: number): number {
  const s = Math.max(0, Math.min(255, c255)) / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function delinearizeChannel(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function simulateProtanopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.152286 * rl + 1.052583 * gl - 0.204868 * bl),
    delinearizeChannel(0.114503 * rl + 0.786281 * gl + 0.099216 * bl),
    delinearizeChannel(-0.003882 * rl - 0.048116 * gl + 1.051998 * bl),
  ];
}

function simulateDeuteranopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.367322 * rl + 0.860646 * gl - 0.227968 * bl),
    delinearizeChannel(0.280085 * rl + 0.672501 * gl + 0.047413 * bl),
    delinearizeChannel(-0.01182 * rl + 0.04294 * gl + 0.968881 * bl),
  ];
}

function expectWcagAllModes(fg: Rgb, bg: Rgb, minRatio: number, label: string): void {
  expect(contrastRatio(fg, bg), `${label} normal`).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateProtanopia(fg), simulateProtanopia(bg)),
    `${label} protanopia`,
  ).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateDeuteranopia(fg), simulateDeuteranopia(bg)),
    `${label} deuteranopia`,
  ).toBeGreaterThanOrEqual(minRatio);
}

// =============================================================================
// Instrumented Headless DOM + Canvas2D + rAF Harness
// =============================================================================

interface RecordedCanvasOp {
  readonly kind: 'fillRect' | 'arc' | 'fill' | 'stroke';
  readonly fillStyle: string;
  readonly strokeStyle: string;
  readonly x?: number;
  readonly y?: number;
  readonly r?: number;
}

interface SpyCanvasContext {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedCanvasOp[];
  drawCount: number;
  reset(): void;
}

function createSpyCanvasCtx(): SpyCanvasContext {
  const ops: RecordedCanvasOp[] = [];
  const state: { fillStyle: string; strokeStyle: string } = {
    fillStyle: '',
    strokeStyle: '',
  };
  let lastArc: { x: number; y: number; r: number } | null = null;
  const spy: SpyCanvasContext = {
    ops,
    drawCount: 0,
    reset() {
      ops.length = 0;
      spy.drawCount = 0;
      lastArc = null;
    },
    ctx: {
      get fillStyle() {
        return state.fillStyle;
      },
      set fillStyle(v: string) {
        state.fillStyle = String(v);
      },
      get strokeStyle() {
        return state.strokeStyle;
      },
      set strokeStyle(v: string) {
        state.strokeStyle = String(v);
      },
      globalAlpha: 1,
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      save() {},
      restore() {},
      translate() {},
      scale() {},
      rotate() {},
      setTransform() {},
      setLineDash() {},
      clearRect() {},
      fillRect(x: number, y: number) {
        spy.drawCount += 1;
        ops.push({
          kind: 'fillRect',
          fillStyle: state.fillStyle,
          strokeStyle: state.strokeStyle,
          x,
          y,
        });
      },
      strokeRect() {
        spy.drawCount += 1;
      },
      drawImage() {
        spy.drawCount += 1;
      },
      beginPath() {
        lastArc = null;
      },
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc(x: number, y: number, r: number) {
        lastArc = { x, y, r };
        ops.push({
          kind: 'arc',
          fillStyle: state.fillStyle,
          strokeStyle: state.strokeStyle,
          x,
          y,
          r,
        });
      },
      ellipse() {},
      rect() {},
      clip() {},
      fill() {
        spy.drawCount += 1;
        ops.push({
          kind: 'fill',
          fillStyle: state.fillStyle,
          strokeStyle: state.strokeStyle,
          ...(lastArc !== null ? { x: lastArc.x, y: lastArc.y, r: lastArc.r } : {}),
        });
      },
      stroke() {
        spy.drawCount += 1;
        ops.push({
          kind: 'stroke',
          fillStyle: state.fillStyle,
          strokeStyle: state.strokeStyle,
        });
      },
      fillText() {
        spy.drawCount += 1;
      },
      strokeText() {
        spy.drawCount += 1;
      },
      measureText(t: string) {
        return { width: t.length * 7 };
      },
      createLinearGradient() {
        return { addColorStop() {} };
      },
      createRadialGradient() {
        return { addColorStop() {} };
      },
    } as unknown as CanvasRenderingContext2D,
  };
  return spy;
}

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public value = '';
  public placeholder = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public canvasSpy: SpyCanvasContext | null = null;
  public domWriteCount = 0;
  private _className = '';
  private _textContent = '';

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    if (this.tagName === 'CANVAS') {
      this.width = 300;
      this.height = 150;
    }
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this.domWriteCount += 1;
    this._className = val;
  }

  public get classList() {
    const getTokens = () => this._className.split(/\s+/).filter(Boolean);
    return {
      add: (...tokens: string[]) => {
        this.domWriteCount += 1;
        const set = new Set(getTokens());
        for (const t of tokens) if (t) set.add(t);
        this._className = Array.from(set).join(' ');
      },
      remove: (...tokens: string[]) => {
        this.domWriteCount += 1;
        const drop = new Set(tokens);
        this._className = getTokens()
          .filter((t) => !drop.has(t))
          .join(' ');
      },
      contains: (token: string) => getTokens().includes(token),
      toggle: (token: string, force?: boolean) => {
        this.domWriteCount += 1;
        const list = getTokens();
        const has = list.includes(token);
        const want = force === undefined ? !has : Boolean(force);
        if (want && !has) list.push(token);
        if (!want && has) list.splice(list.indexOf(token), 1);
        this._className = list.join(' ');
        return want;
      },
    };
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.domWriteCount += 1;
    this._textContent = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === activeHostRef) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.domWriteCount += 1;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, listener: (ev: unknown) => void, capture?: boolean | object): void {
    this.listeners.push({
      type,
      listener,
      capture: typeof capture === 'boolean' ? capture : false,
    });
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void, capture?: boolean | object): void {
    const cap = typeof capture === 'boolean' ? capture : false;
    const idx = this.listeners.findIndex(
      (l) => l.type === type && l.listener === listener && l.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatch(type: string, extra?: Record<string, unknown>): void {
    const ev = {
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {},
      ...(extra ?? {}),
    };
    for (const l of [...this.listeners]) {
      if (l.type === type) l.listener(ev);
    }
  }

  public click(): void {
    if (!this.disabled) this.dispatch('click');
  }

  public focus(): void {
    if (activeDocRef) activeDocRef.activeElement = this;
  }

  public blur(): void {
    if (activeDocRef && activeDocRef.activeElement === this) activeDocRef.activeElement = null;
  }

  public scrollIntoView(): void {}

  public getClientRects(): unknown[] {
    return this.hidden ? [] : [{ width: 80, height: 24 }];
  }

  public contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === 'button[data-filter-kind]' && cur.tagName === 'BUTTON' && cur.dataset.filterKind) {
        return cur;
      }
      if (selector === 'button[data-species-id]' && cur.tagName === 'BUTTON' && cur.dataset.speciesId) {
        return cur;
      }
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) {
        return cur;
      }
      if (selector.startsWith('.') && cur.classList.contains(selector.slice(1))) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (selector.startsWith('.') && child.classList.contains(selector.slice(1))) {
          out.push(child);
        } else if (selector === 'button' && child.tagName === 'BUTTON') {
          out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && kind === '2d') {
      if (!this.canvasSpy) {
        this.canvasSpy = createSpyCanvasCtx();
      }
      return this.canvasSpy.ctx;
    }
    return null;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (pred(node)) out.push(node);
      for (const c of node.children) visit(c);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }
}

let activeHostRef: FakeElement | null = null;
let activeDocRef: { activeElement: FakeElement | null } | null = null;

interface InstalledEnv {
  readonly host: FakeElement;
  readonly createdCanvases: FakeElement[];
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly cancelledRafIds: number[];
  flushOneRafFrame(): number;
  flushAllRafFrames(maxSteps?: number): number;
  restore(): void;
}

const DOM_KEYS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

let activeEnv: InstalledEnv | null = null;

function installFakeEnv(opts?: { readonly omitRaf?: boolean }): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  const createdCanvases: FakeElement[] = [];
  const pendingRafs = new Map<number, FrameRequestCallback>();
  const cancelledRafIds: number[] = [];
  let nextRafId = 1;

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      const el = new FakeElement(tag);
      if (el.tagName === 'CANVAS') {
        createdCanvases.push(el);
      }
      return el;
    },
    addEventListener(): void {},
    removeEventListener(): void {},
  };

  const win: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(): void {},
    removeEventListener(): void {},
    matchMedia: () => ({ matches: false }),
  };

  if (!opts?.omitRaf) {
    win.requestAnimationFrame = (cb: FrameRequestCallback): number => {
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    };
    win.cancelAnimationFrame = (id: number): void => {
      if (pendingRafs.delete(id)) {
        cancelledRafIds.push(id);
      }
    };
  }

  activeHostRef = host;
  activeDocRef = doc;

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    createdCanvases,
    pendingRafs,
    cancelledRafIds,
    flushOneRafFrame(): number {
      const batch = Array.from(pendingRafs.entries());
      pendingRafs.clear();
      for (const [, cb] of batch) {
        cb(16);
      }
      return batch.length;
    },
    flushAllRafFrames(maxSteps = 40): number {
      let frames = 0;
      while (pendingRafs.size > 0 && frames < maxSteps) {
        this.flushOneRafFrame();
        frames += 1;
      }
      return frames;
    },
    restore(): void {
      activeHostRef = null;
      activeDocRef = null;
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

function buildFull84CodexView(): CodexView {
  const entries: CodexEntryView[] = CONTENT_PACK.species.map((sp, i) => ({
    speciesId: sp.id,
    name: sp.name,
    clan: sp.clan,
    element: sp.element,
    rarity: sp.rarity,
    discovered: i < 30,
    boundCount: i < 12 ? 1 : 0,
    habitatLabel: `第 ${(i % 5) + 1} 层`,
    floors: [(i % 5) + 1],
    minFloor: (i % 5) + 1,
    lore: sp.description,
    bondHint: null,
    signatureAffixes: [],
  }));
  return {
    entries,
    boundSpeciesCount: 12,
    totalSpecies: entries.length,
    discoveredCount: 30,
    completionPct: Math.round((12 / entries.length) * 100),
    globalBonusSummary: '全员属性 +1.4%',
  };
}

function getCardPortraitCanvas(card: FakeElement): FakeElement | null {
  const stage = card.findByClass('nc-codex-card-stage');
  return stage?.findAll((el) => el.tagName === 'CANVAS')[0] ?? null;
}

// =============================================================================
// [R65-B1][P1 Perf] Codex Incremental rAF Portrait Batching
// =============================================================================

describe('[R65-B1][P1 Perf] Codex first-open draws first 20 portraits synchronously and defers remaining offscreen cards in rAF batches with clean cancellation', () => {
  it('draws exactly the first 20 visible cards synchronously on open, finishes all remaining cards across 10-12/frame rAF batches, and cancels rAF cleanly on close/filter/destroy', () => {
    activeEnv = installFakeEnv();
    const codexView = buildFull84CodexView();
    expect(codexView.entries.length).toBeGreaterThanOrEqual(60);

    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      // Frame 0: open full Codex (R69-B9C caps immediate sync DOM cards to 24, hydrating remaining 60 in rAF)
      modal.open(codexView);
      const cards = activeEnv.host.findAllByClass('nc-codex-card');
      expect(cards).toHaveLength(24);

      // First 20 visible cards MUST be drawn synchronously on Frame 0 (zero blank above-the-fold!)
      const drawnAtFrame0 = cards.filter((card) => {
        const p = getCardPortraitCanvas(card);
        return p !== null && (p.canvasSpy?.drawCount ?? 0) > 0 && p.width > 0;
      });
      expect(drawnAtFrame0.length).toBe(20);
      for (let i = 0; i < 20; i += 1) {
        const p = getCardPortraitCanvas(cards[i]!)!;
        expect(p.canvasSpy?.drawCount ?? 0, `Above-fold card ${i} must be drawn synchronously`).toBeGreaterThan(0);
        expect(p.width).toBeGreaterThan(0);
      }
      // Immediate cards beyond index 20 MUST NOT have been drawn on Frame 0 (eliminates 81-99ms LongTask!)
      for (let i = 20; i < cards.length; i += 1) {
        const p = getCardPortraitCanvas(cards[i]!)!;
        expect(p.canvasSpy?.drawCount ?? 0, `Offscreen card ${i} must defer portrait draw`).toBe(0);
        expect(p.style.width).toBe('64px');
        expect(p.style.height).toBe('64px');
      }

      // 1 rAF tick draws 10-12 cards (4 deferred immediate portraits + 6 newly hydrated cards, not all at once!)
      expect(activeEnv.pendingRafs.size).toBeGreaterThanOrEqual(1);
      activeEnv.flushOneRafFrame();
      const cardsAfterFrame1 = activeEnv.host.findAllByClass('nc-codex-card');
      const drawnAfterFrame1 = cardsAfterFrame1.filter((card) => (getCardPortraitCanvas(card)?.canvasSpy?.drawCount ?? 0) > 0);
      const deltaFrame1 = drawnAfterFrame1.length - drawnAtFrame0.length;
      expect(deltaFrame1).toBeGreaterThanOrEqual(10);
      expect(deltaFrame1).toBeLessThanOrEqual(12);

      // Closing mid-batch cancels pending portrait rAF cleanly (ZERO rAF leaks!)
      modal.close();
      expect(activeEnv.pendingRafs.size).toBe(0);
      const drawnWhileClosed = activeEnv.host
        .findAllByClass('nc-codex-card')
        .filter((card) => (getCardPortraitCanvas(card)?.canvasSpy?.drawCount ?? 0) > 0).length;

      // Reopening with identical signature preserves O(1) DOM cards AND resumes remaining offscreen cards/portraits!
      modal.open(codexView);
      expect(activeEnv.host.findAllByClass('nc-codex-card')[0]).toBe(cards[0]);
      expect(activeEnv.pendingRafs.size).toBeGreaterThanOrEqual(1);

      const framesToFinish = activeEnv.flushAllRafFrames();
      expect(framesToFinish).toBeGreaterThanOrEqual(3);
      expect(activeEnv.pendingRafs.size).toBe(0);
      const allHydratedCards = activeEnv.host.findAllByClass('nc-codex-card');
      expect(allHydratedCards).toHaveLength(codexView.entries.length);
      const drawnAfterFinish = allHydratedCards.filter((card) => (getCardPortraitCanvas(card)?.canvasSpy?.drawCount ?? 0) > 0);
      expect(drawnAfterFinish.length).toBe(codexView.entries.length);
      expect(drawnAfterFinish.length).toBeGreaterThan(drawnWhileClosed);

      // Reopening after all cards are drawn schedules ZERO extra portrait rAFs and does 0 redraws
      const drawCountCard0 = getCardPortraitCanvas(cards[0]!)!.canvasSpy!.drawCount;
      modal.close();
      modal.open(codexView);
      expect(getCardPortraitCanvas(cards[0]!)!.canvasSpy!.drawCount).toBe(drawCountCard0);
    } finally {
      modal.destroy();
      expect(activeEnv.pendingRafs.size).toBe(0);
    }
  });

  it('completes synchronously when requestAnimationFrame is unavailable or <= 20 cards match, and cancels mid-flight batch on destroy()', () => {
    // 1. No requestAnimationFrame -> synchronous draw of all cards
    activeEnv = installFakeEnv({ omitRaf: true });
    const codexView = buildFull84CodexView();
    const syncModal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      syncModal.open(codexView);
      const cards = activeEnv.host.findAllByClass('nc-codex-card');
      expect(cards.every((c) => (getCardPortraitCanvas(c)?.canvasSpy?.drawCount ?? 0) > 0)).toBe(true);
    } finally {
      syncModal.destroy();
    }
    activeEnv.restore();

    // 2. With rAF available, destroy() mid-flight cancels pending rAF and zeroes all canvases
    activeEnv = installFakeEnv();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    modal.open(codexView);
    expect(activeEnv.pendingRafs.size).toBeGreaterThanOrEqual(1);
    modal.destroy();
    expect(activeEnv.pendingRafs.size).toBe(0);
    expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
  });
});

// =============================================================================
// [R65-B2][P1 UX] BaseCamp Post-Run Harvest Strip Zero "未启封" Contradiction
// =============================================================================

describe('[R65-B2][P1 UX] BaseCamp post-run harvest strip displays ✦ 新入谱 immediately with zero 未启封 contradiction', () => {
  it('renders ✦ 新入谱 on harvest cards at t=0ms even in full-motion live mode while preserving staggered reveal classes and callbacks', () => {
    vi.useFakeTimers();
    activeEnv = installFakeEnv();
    const onCardReveal = vi.fn();
    const onUnlockHighlight = vi.fn();
    const view = createPreviewBaseCampView();

    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onCardReveal,
      onUnlockHighlight,
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });
    try {
      ctrl.update(view, { isPreview: false, reducedMotion: false });
      const harvestCards = activeEnv.host.findAllByClass('nc-basecamp-harvest-card');
      const harvestTags = activeEnv.host.findAllByClass('nc-basecamp-harvest-tag');
      expect(harvestCards.length).toBe(2);
      expect(harvestTags.length).toBe(2);

      // Even at t=0ms, zero harvest tag says "未启封" while roster card beneath says "✦ 新解锁 · 可选"
      for (const tag of harvestTags) {
        expect(tag.textContent).toBe('✦ 新入谱');
        expect(tag.textContent).not.toContain('未启封');
      }
      expect(activeEnv.host.textContent).not.toContain('未启封');

      // Existing r28 staggered reveal class & callback contracts stay 100% intact
      expect(harvestCards[0]!.classList.contains('nc-basecamp-harvest-card--sealed')).toBe(true);
      vi.advanceTimersByTime(260);
      expect(harvestCards[0]!.classList.contains('nc-basecamp-harvest-card--revealed')).toBe(true);
      expect(onCardReveal).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(260);
      expect(harvestCards[1]!.classList.contains('nc-basecamp-harvest-card--revealed')).toBe(true);
      expect(onCardReveal).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(220);
      expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
    } finally {
      ctrl.destroy();
    }
  });
});

// =============================================================================
// [R65-B3][P1 Readability] Cross-Element Skill Badge + 0->1 Teaser Fallback + HUD Prototype Guard
// =============================================================================

describe('[R65-B3][P1] Cross-element skill WuXing indicator, Shrine 0->1 teaser fallback & HUD own-property guards', () => {
  it('shows skill element badge in .nc-skill-popover for all skills and compact ·土 cross-element tag on Metal echo_eave [K] 余音震律 button without tagging same-element [J] 檐铃惊夜', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
    });
    try {
      const run = createRun(65001, {
        starterParty: [
          { speciesId: 'echo_eave' }, // metal: echo_bell (metal), echo_shatter (earth!)
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
      });
      const baseVm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
      const previewBattle = createPreviewViewModelSource('battle').getSnapshot();
      const vm: UiViewModel = {
        ...previewBattle,
        phase: 'battle',
        party: baseVm.party,
        battle: {
          ...previewBattle.battle!,
          allies: baseVm.party,
          activeSkills: [
            {
              id: 'echo_bell',
              name: '檐铃惊夜',
              keyHint: 'J',
              skillIndex: 0,
              rowTarget: 'back',
              castable: true,
              description: '金行越排技',
            },
            {
              id: 'echo_shatter',
              name: '余音震律',
              keyHint: 'K',
              skillIndex: 1,
              costTag: '能2',
              castable: true,
              description: '土行群攻技',
            },
          ],
        },
      };

      hud.update(vm, { isPreview: false, battleHudAlpha: 1 });
      const skillBtns = activeEnv.host.findAll(
        (el) => el.tagName === 'BUTTON' && el.dataset.skillSlot !== undefined,
      );
      // Same-element [J] echo_bell (metal on metal) keeps clean label without cross-element suffix
      expect(skillBtns[0]!.textContent).not.toContain('·金');
      expect(skillBtns[0]!.dataset.crossElement).toBeUndefined();

      // Cross-element [K] echo_shatter (earth on metal) shows compact .nc-skill-el-tag (·土) + data-cross-element="earth"
      const crossTag = skillBtns[1]!.findByClass('nc-skill-el-tag');
      expect(crossTag).not.toBeNull();
      expect(crossTag!.textContent).toBe('·土');
      expect(crossTag!.classList.contains('nc-skill-el-tag--earth')).toBe(true);
      expect(skillBtns[1]!.textContent).toContain('·土');
      expect(skillBtns[1]!.dataset.crossElement).toBe('earth');
      expect(skillBtns[1]!.title).toContain('土行');

      // Steady frame -> 0 DOM writes on skill buttons
      skillBtns[0]!.domWriteCount = 0;
      skillBtns[1]!.domWriteCount = 0;
      hud.update(vm, { isPreview: false, battleHudAlpha: 1 });
      expect(skillBtns[0]!.domWriteCount).toBe(0);
      expect(skillBtns[1]!.domWriteCount).toBe(0);

      // Skill popover ALWAYS shows element badge (金行 for slot 0, 土行 for slot 1)
      expect(hud.cycleSkillInspect!()).toBe(0);
      const popBadges = activeEnv.host.findByClass('nc-skill-pop-badges')!;
      const elBadge0 = popBadges.findByClass('nc-skill-pop-badge--el');
      expect(elBadge0).not.toBeNull();
      expect(elBadge0!.textContent).toBe('金行');
      expect(elBadge0!.classList.contains('nc-skill-pop-badge--el-metal')).toBe(true);

      expect(hud.cycleSkillInspect!()).toBe(1);
      const elBadge1 = popBadges.findByClass('nc-skill-pop-badge--el');
      expect(elBadge1).not.toBeNull();
      expect(elBadge1!.textContent).toBe('土行');
      expect(elBadge1!.classList.contains('nc-skill-pop-badge--el-earth')).toBe(true);

      // [R65-B AUD P2-1] Blocked cross-element skill button renders ·土 BEFORE trailing ✕ (never ✕·土)
      const blockedCrossVm: UiViewModel = {
        ...vm,
        battle: {
          ...vm.battle!,
          activeSkills: [
            {
              ...vm.battle!.activeSkills![0]!,
            },
            {
              ...vm.battle!.activeSkills![1]!,
              castable: false,
              blockedReason: '需 2 充能',
            },
          ],
        },
      };
      hud.update(blockedCrossVm, { isPreview: false, battleHudAlpha: 1 });
      expect(skillBtns[1]!.textContent).toContain('·土 ✕');
      expect(skillBtns[1]!.textContent.endsWith(' ✕')).toBe(true);
      expect(skillBtns[1]!.textContent).not.toContain('✕·土');

      // [R65-B AUD P1-2] Back-row + cost + element skill (e.g. echo_snap [K] 断弦绝响) uses concise
      // 越排·锁后 badge and compact <=1120px popover badge spacing so 4-char title clears >=88px at 1024x640
      const crowdedBackCostVm: UiViewModel = {
        ...vm,
        battle: {
          ...vm.battle!,
          activeSkills: [
            {
              id: 'echo_bell',
              name: '檐铃惊夜',
              keyHint: 'J',
              skillIndex: 0,
              rowTarget: 'back',
              castable: true,
              description: '金行越排技',
            },
            {
              id: 'echo_snap',
              name: '断弦绝响',
              keyHint: 'K',
              skillIndex: 1,
              rowTarget: 'back',
              costTag: '鸣×2',
              castable: true,
              description: '火行越排重击',
            },
          ],
        },
      };
      hud.update(crowdedBackCostVm, { isPreview: false, battleHudAlpha: 1 });
      // Inspect slot 1 (currently on slot 1 from earlier cycle; refresh via close+cycle)
      expect(hud.cycleSkillInspect!()).toBeNull();
      expect(hud.cycleSkillInspect!()).toBe(0);
      expect(hud.cycleSkillInspect!()).toBe(1);
      const backBadgeCrowded = popBadges.findByClass('nc-skill-pop-badge--back');
      expect(backBadgeCrowded).not.toBeNull();
      expect(backBadgeCrowded!.textContent).toBe('越排·锁后');

      // CSS WCAG AA >= 4.5:1 check for all 5 WuXing skill popover element badges + <=1120px compact badges
      const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
      const compact1024Match = /@media\s*\(min-width:\s*961px\)\s*and\s*\(max-width:\s*1120px\)\s*\{([\s\S]*?)\n\}/.exec(
        css,
      );
      expect(compact1024Match, 'Missing 961-1120px media query').not.toBeNull();
      expect(compact1024Match![1]).toMatch(/\.nc-skill-pop-badges[\s\S]*gap:\s*3px/);
      expect(compact1024Match![1]).toMatch(/\.nc-skill-pop-badge\s*\{[^}]*padding:\s*0\s+3px/);

      const inkDeep = resolveCssHexVar(css, '--nc-ink-deep');
      for (const el of ['metal', 'wood', 'water', 'fire', 'earth'] as const) {
        const rule = extractStandaloneRuleBlock(css, `.nc-skill-pop-badge--el-${el}`);
        expect(rule.length, `Missing .nc-skill-pop-badge--el-${el} CSS rule`).toBeGreaterThan(0);
        const fg = resolveCssHexVar(css, `--nc-el-${el}`);
        expectWcagAllModes(fg, inkDeep, 4.5, `.nc-skill-pop-badge--el-${el}`);
      }
    } finally {
      hud.destroy();
    }
  });

  it('renders 2件：... teaser on synthetic/preview Shrine 0->1 cards even when nextTier is omitted (undefined)', () => {
    activeEnv = installFakeEnv();
    const modal = mountShrineOfferModal(activeEnv.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    try {
      const syntheticOffer: ShrineOfferView = {
        shrineId: 'shrine_06b_no_next_tier',
        source: 'shrine',
        options: [
          {
            id: 'rel_06b_sustain',
            name: '青苔药瓢',
            category: 'dungeon',
            upside: '过层回复 +12%',
            downside: '直伤 -5%',
            charges: null,
            active: true,
            synergyPreviews: [
              {
                tag: 'sustain' as RelicSynergyTag,
                tagLabel: '续命',
                currentCount: 0,
                nextCount: 1,
                currentTier: 0,
                nextTier: undefined as unknown as 0,
                willActivateTier: null,
                threshold: 2,
                chipLabel: '续命 0→1（差1共鸣）',
                bonusSummary: '',
              } satisfies RelicOfferSynergyPreview,
            ],
          },
          {
            id: 'rel_06b_explicit',
            name: '古契符印',
            category: 'pact',
            upside: '结契率 +8%',
            downside: '护盾 -4',
            charges: null,
            active: true,
            synergyPreviews: [
              {
                tag: 'bond' as RelicSynergyTag,
                tagLabel: '灵契',
                currentCount: 0,
                nextCount: 1,
                currentTier: 0,
                nextTier: undefined as unknown as 0,
                willActivateTier: null,
                threshold: 2,
                chipLabel: '灵契 0→1（差1共鸣）',
                bonusSummary: '',
                teaserBonusSummary: '结契率 +7%',
              } satisfies RelicOfferSynergyPreview,
            ],
          },
        ],
      };

      modal.update(syntheticOffer);
      const teasers = activeEnv.host.findAllByClass('nc-shrine-synergy-bonus--teaser');
      expect(teasers).toHaveLength(2);
      expect(teasers[0]!.textContent).toBe('2件：命中回血 +2% · 过层休整 +8%');
      expect(teasers[1]!.textContent).toBe('2件：结契率 +7%');

      // [R65-B AUD P2-2 + 06b visual catch]:
      // 1) 1->1 already-owned duplicate (nextTier: 0, currentCount: 1, nextCount: 1) MUST NOT render a 2件 teaser
      // 2) 0->1 preview carrying bonusSummary (06b Card [3] 过层回血 +6%) MUST render 2件：过层回血 +6%
      const edgeOffer: ShrineOfferView = {
        shrineId: 'shrine_r65b_p2_2_edges',
        source: 'elite',
        options: [
          {
            id: 'rel_dup_1_to_1',
            name: '已藏锈印',
            category: 'combat',
            upside: '已持有同名遗物',
            downside: '无',
            charges: null,
            active: true,
            synergyPreviews: [
              {
                tag: 'corrode' as RelicSynergyTag,
                tagLabel: '蚀渊',
                currentCount: 1,
                nextCount: 1,
                currentTier: 0,
                nextTier: 0,
                willActivateTier: null,
                threshold: 2,
                chipLabel: '蚀渊 1→1（已持有）',
                bonusSummary: '',
              } satisfies RelicOfferSynergyPreview,
            ],
          },
          {
            id: 'rel_06b_bonus_summary',
            name: '回春药囊',
            category: 'dungeon',
            upside: '过层回血 +6%',
            downside: '无',
            charges: null,
            active: true,
            synergyPreviews: [
              {
                tag: 'sustain' as RelicSynergyTag,
                tagLabel: '续命',
                currentCount: 0,
                nextCount: 1,
                currentTier: 0,
                nextTier: undefined as unknown as 0,
                willActivateTier: null,
                threshold: 2,
                chipLabel: '续命 0→1（差1共鸣）',
                bonusSummary: '过层回血 +6%',
              } satisfies RelicOfferSynergyPreview,
            ],
          },
        ],
      };
      modal.update(edgeOffer);
      const edgeTeasers = activeEnv.host.findAllByClass('nc-shrine-synergy-bonus--teaser');
      expect(edgeTeasers).toHaveLength(1);
      expect(edgeTeasers[0]!.dataset.synergyTag).toBe('sustain');
      expect(edgeTeasers[0]!.textContent).toBe('2件：过层回血 +6%');
    } finally {
      modal.destroy();
    }
  });

  it('[R63-1] guards CLAN_LABELS and ELEMENT_LABELS own-property lookups in hud.ts so prototype keys never throw or leak function text', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {});
    try {
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const poisonedAlly: UnitView = {
        ...baseVm.party[0]!,
        clan: 'toString' as unknown as UnitView['clan'],
        element: 'constructor' as unknown as UnitView['element'],
      };
      const poisonedVm: UiViewModel = {
        ...baseVm,
        party: [poisonedAlly],
        battle: {
          ...baseVm.battle!,
          allies: [poisonedAlly],
          binding: {
            ...baseVm.battle!.binding!,
            targetElement: 'valueOf' as unknown as UnitView['element'],
          },
        },
      };

      expect(() => hud.update(poisonedVm, { isPreview: false })).not.toThrow();
      const slot = activeEnv.host.findByClass('nc-party-slot')!;
      expect(slot.textContent).not.toContain('function');
      expect(slot.textContent).not.toContain('undefined');
      const targetMeta = activeEnv.host.findByClass('nc-binding-target-meta')!;
      expect(targetMeta.textContent).not.toContain('function');
      expect(targetMeta.textContent).not.toContain('undefined');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// [R65-B4][P2 Visual Polish] Minimap 1F Lantern Luminance, Dark Backing Disc & 6-Synergy Overflow Cue
// =============================================================================

describe('[R65-B4][P2] Minimap 1F lantern monotonicity (0.06), dark marker backing discs (0.88) & 6-synergy overflow affordance', () => {
  it('restores 1F minimap wallVisible > floorLantern > floorVisible monotonicity with alpha 0.06 and draws dark 0.88 backing discs behind room markers', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      // 1. Luminance monotonicity math on 1F
      const wallVisRgb = toRgb(PALETTE.inkWash);
      const floorVisRgb = toRgb(PALETTE.bgElevated);
      const lantern06Rgb = blendRgbaOver(toRgb(PALETTE.amberPrimary), 0.06, floorVisRgb);
      expect(relativeLuminance(wallVisRgb)).toBeGreaterThan(relativeLuminance(lantern06Rgb));
      expect(relativeLuminance(lantern06Rgb)).toBeGreaterThan(relativeLuminance(floorVisRgb));

      // 2. Runtime 1F minimap uses 0.06 lantern fill (not 0.22) and draws 0.88 backing disc behind encounter/boss/vault/relic/sanctuary/altar/elite/secret/trap
      const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();
      const cells: MinimapCellView[] = [
        { x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 1, y: 0, walkable: true, fog: 'visible', marker: 'encounter', hasLantern: true },
        { x: 2, y: 0, walkable: true, fog: 'visible', marker: 'boss', hasLantern: false },
        { x: 3, y: 0, walkable: true, fog: 'visible', marker: 'vault', hasLantern: false },
        { x: 4, y: 0, walkable: true, fog: 'visible', marker: 'relic', hasLantern: false },
        { x: 0, y: 1, walkable: true, fog: 'visible', marker: 'trap', hasLantern: false },
        { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'sanctuary', hasLantern: false },
        { x: 2, y: 1, walkable: true, fog: 'visible', marker: 'altar', hasLantern: false },
        { x: 3, y: 1, walkable: true, fog: 'visible', marker: 'elite', hasLantern: false },
        { x: 4, y: 1, walkable: true, fog: 'visible', marker: 'secret', hasLantern: false },
      ];
      const d1: DungeonView = {
        ...baseVm.dungeon,
        floor: 1,
        width: 6,
        height: 4,
        playerX: 1,
        playerY: 2,
        cells,
      };
      hud.update({ ...baseVm, phase: 'explore', battle: null, dungeon: d1 }, { isPreview: false });

      const mmCanvas = activeEnv.host.findByClass('nc-minimap-canvas')!;
      const spy = mmCanvas.canvasSpy!;
      const fillRectStyles = new Set(
        spy.ops.filter((o) => o.kind === 'fillRect').map((o) => o.fillStyle),
      );
      expect(fillRectStyles.has(withAlpha(PALETTE.amberPrimary, 0.06))).toBe(true);
      expect(fillRectStyles.has(withAlpha(PALETTE.amberPrimary, 0.22))).toBe(false);

      const expectedBackingF1 = withAlpha(getFloorMinimapPalette(1).bg, 0.88);
      const backingDiscsF1 = spy.ops.filter(
        (o) => o.kind === 'fill' && o.fillStyle === expectedBackingF1 && o.r !== undefined && o.r > 4,
      );
      expect(backingDiscsF1.length).toBe(9);

      // 3. Floors 2-5 backing disc contrast >= 3.0:1 across Normal/Prot/Deut over bright wallVisible (including trap!)
      const markerColors: readonly [string, string][] = [
        ['encounter', PALETTE.foeOchre],
        ['boss', PALETTE.dangerCoral],
        ['trap', PALETTE.dangerCoral],
        ['vault', PALETTE.amberBright],
        ['relic', PALETTE.jadeBright],
        ['sanctuary', PALETTE.allyTeal],
        ['altar', PALETTE.weaknessViolet],
        ['elite', PALETTE.foeOchre],
        ['secret', PALETTE.jadeBright],
      ];
      for (const floor of [2, 3, 4, 5] as FloorNumber[]) {
        spy.reset();
        hud.update(
          { ...baseVm, phase: 'explore', battle: null, dungeon: { ...d1, floor } },
          { isPreview: false },
        );
        const mm = getFloorMinimapPalette(floor);
        const expectedBacking = withAlpha(mm.bg, 0.88);
        const discs = spy.ops.filter(
          (o) => o.kind === 'fill' && o.fillStyle === expectedBacking && o.r !== undefined && o.r > 4,
        );
        expect(discs.length, `Floor ${floor} must draw 9 dark backing discs`).toBe(9);

        const discOverWall = blendRgbaOver(toRgb(mm.bg), 0.88, toRgb(mm.wallVisible));
        for (const [name, colorHex] of markerColors) {
          expectWcagAllModes(toRgb(colorHex), discOverWall, 3.0, `F${floor} ${name} marker over backing disc`);
        }
      }
    } finally {
      hud.destroy();
    }
  });

  it('toggles memoized .nc-synergy-strip--overflow when >= 5 synergies are active with pure-CSS scroll cue and 0 steady-frame writes', () => {
    activeEnv = installFakeEnv();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const makeSyn = (i: number): RelicSynergyBadgeView => ({
        tag: (['corrode', 'seal', 'echo', 'ember', 'bond', 'sustain'][i % 6] as RelicSynergyTag),
        label: ['蚀渊', '刻印', '幽鸣', '残薪', '灵契', '续命'][i % 6]!,
        count: 2,
        tier: 1,
        nextThreshold: 3,
        pillLabel: `✦ ${['蚀渊', '刻印', '幽鸣', '残薪', '灵契', '续命'][i % 6]!} 2件`,
        activeBonusSummary: '测试加成 +5%',
        nextBonusSummary: null,
        tooltip: '测试共鸣',
      });
      const sixSynergies = Array.from({ length: 6 }, (_, i) => makeSyn(i));
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const strip = activeEnv.host.findByClass('nc-synergy-strip')!;

      // 4 synergies: --dense ON, --overflow OFF
      hud.update({ ...baseVm, relicSynergies: sixSynergies.slice(0, 4) }, { isPreview: false });
      expect(strip.classList.contains('nc-synergy-strip--dense')).toBe(true);
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);

      // 6 synergies: --dense ON, --overflow ON
      const sixVm = { ...baseVm, relicSynergies: sixSynergies };
      hud.update(sixVm, { isPreview: false });
      expect(strip.classList.contains('nc-synergy-strip--dense')).toBe(true);
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(true);

      // Steady frame -> 0 DOM writes on strip
      strip.domWriteCount = 0;
      hud.update(sixVm, { isPreview: false });
      expect(strip.domWriteCount).toBe(0);

      // Drop below 5 -> removes --overflow
      hud.update({ ...baseVm, relicSynergies: sixSynergies.slice(0, 3) }, { isPreview: false });
      expect(strip.classList.contains('nc-synergy-strip--overflow')).toBe(false);

      // [R65-B AUD P2-3] CSS overflow affordance uses visible mask-image right-edge fade over child pills (zero blur, zero transition, zero occluded background-image)
      const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
      const overflowRule = extractStandaloneRuleBlock(css, '.nc-synergy-strip--overflow');
      expect(overflowRule.length, 'Missing .nc-synergy-strip--overflow CSS rule').toBeGreaterThan(0);
      expect(overflowRule).toMatch(/mask-image:\s*linear-gradient\(/i);
      expect(overflowRule).toMatch(/-webkit-mask-image:\s*linear-gradient\(/i);
      expect(overflowRule).not.toMatch(/background-image:/i);
      expect(overflowRule).not.toMatch(/backdrop-filter/i);
      expect(overflowRule).not.toMatch(/\btransition\b/i);
    } finally {
      hud.destroy();
    }
  });

  it('enforces all hard redlines across modified UI files and styles.css', () => {
    const ownedFiles = [
      'src/ui/codexModal.ts',
      'src/ui/baseCampOverlay.ts',
      'src/ui/hud.ts',
      'src/ui/shrineOfferModal.ts',
      'src/ui/styles.css',
    ];
    for (const rel of ownedFiles) {
      const src = readWorkspaceFile(rel);
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `Pure #FFF/#000 in ${rel}`).not.toMatch(/#(?:ffffff|fff|000000|000)\b/i);
      if (rel.endsWith('.ts')) {
        expect(src, `Math.random in ${rel}`).not.toContain('Math.random');
        expect(src, `shadowBlur in ${rel}`).not.toContain('shadowBlur');
      }
    }
    const css = readWorkspaceFile('src/ui/styles.css');
    expect(css).not.toMatch(/backdrop-filter:\s*blur\(/i);
    expect(css.lastIndexOf('@media (max-height: 780px)')).toBeLessThan(
      css.indexOf('@media (max-height: 660px)'),
    );
    let depth = 0;
    for (const ch of stripComments(css)) {
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      expect(depth).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);
  });
});
