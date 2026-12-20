import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import {
  disposeCreatureCaches,
  drawCreature,
  releaseCreatureContextCache,
  releaseCreatureTransientCaches,
  renderCreatureToCanvas,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import {
  disposeTileCaches,
  drawCorridorDepthPass,
  drawDungeonTile,
  drawDungeonViewport,
  drawPlayerToken,
  releaseTileContextCaches,
  releaseTileFloorCache,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../src/render/tiles';
import { mountCodexModal } from '../src/ui/codexModal';
import type { CodexEntryView, CodexView } from '../src/ui/viewModel';

// =============================================================================
// Instrumented Headless DOM + Canvas2D + rAF Harness
// =============================================================================

interface SpyCanvas2D {
  readonly ctx: CanvasRenderingContext2D;
  drawCount: number;
  clearRectCalls: number;
  linearGradCalls: number;
  radialGradCalls: number;
  saveDepth: number;
  reset(): void;
}

function createSpyCanvas2D(): SpyCanvas2D {
  const spy: SpyCanvas2D = {
    drawCount: 0,
    clearRectCalls: 0,
    linearGradCalls: 0,
    radialGradCalls: 0,
    saveDepth: 0,
    reset() {
      spy.drawCount = 0;
      spy.clearRectCalls = 0;
      spy.linearGradCalls = 0;
      spy.radialGradCalls = 0;
    },
    ctx: {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      save() {
        spy.saveDepth += 1;
      },
      restore() {
        spy.saveDepth -= 1;
      },
      translate() {},
      scale() {},
      rotate() {},
      setTransform() {},
      resetTransform() {},
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      setLineDash() {},
      clearRect() {
        spy.clearRectCalls += 1;
      },
      fillRect() {
        spy.drawCount += 1;
      },
      strokeRect() {
        spy.drawCount += 1;
      },
      drawImage() {
        spy.drawCount += 1;
      },
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      clip() {},
      fill() {
        spy.drawCount += 1;
      },
      stroke() {
        spy.drawCount += 1;
      },
      fillText() {
        spy.drawCount += 1;
      },
      strokeText() {
        spy.drawCount += 1;
      },
      measureText: (text: string) => ({ width: text.length * 7 }),
      createLinearGradient() {
        spy.linearGradCalls += 1;
        return { addColorStop() {} };
      },
      createRadialGradient() {
        spy.radialGradCalls += 1;
        return { addColorStop() {} };
      },
    } as unknown as CanvasRenderingContext2D,
  };
  return spy;
}

interface ListenerRecord {
  readonly type: string;
  readonly listener: (ev: unknown) => void;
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
  private _width = 0;
  private _height = 0;
  public maxWidth = 0;
  public maxHeight = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerRecord[] = [];
  public canvasSpy: SpyCanvas2D | null = null;
  public forceNullContext = false;
  public forceUndefinedContext = false;
  private _className = '';
  private _textContent = '';

  public constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    if (this.tagName === 'CANVAS') {
      this._width = 300;
      this._height = 150;
    }
  }

  public get width(): number {
    return this._width;
  }

  public set width(val: number) {
    this._width = val;
    if (val > this.maxWidth) {
      this.maxWidth = val;
    }
  }

  public get height(): number {
    return this._height;
  }

  public set height(val: number) {
    this._height = val;
    if (val > this.maxHeight) {
      this.maxHeight = val;
    }
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this._className = val;
  }

  public get classList() {
    const tokens = (): string[] => this._className.split(/\s+/).filter(Boolean);
    return {
      add: (...items: string[]) => {
        const set = new Set(tokens());
        for (const t of items) if (t) set.add(t);
        this._className = Array.from(set).join(' ');
      },
      remove: (...items: string[]) => {
        const drop = new Set(items);
        this._className = tokens()
          .filter((t) => !drop.has(t))
          .join(' ');
      },
      contains: (token: string) => tokens().includes(token),
      toggle: (token: string, force?: boolean) => {
        const list = tokens();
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

  public addEventListener(
    type: string,
    listener: (ev: unknown) => void,
    capture?: boolean | object,
  ): void {
    this.listeners.push({
      type,
      listener,
      capture: typeof capture === 'boolean' ? capture : false,
    });
  }

  public removeEventListener(
    type: string,
    listener: (ev: unknown) => void,
    capture?: boolean | object,
  ): void {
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
        } else if (selector === 'canvas' && child.tagName === 'CANVAS') {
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
      if (this.forceUndefinedContext) {
        return undefined as unknown as CanvasRenderingContext2D | null;
      }
      if (this.forceNullContext || forceGlobalNullCanvasContext) {
        return null;
      }
      if (!this.canvasSpy) {
        this.canvasSpy = createSpyCanvas2D();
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

  public countSubtreeNodes(): number {
    let count = 1;
    for (const c of this.children) {
      count += c.countSubtreeNodes();
    }
    return count;
  }
}

let activeHostRef: FakeElement | null = null;
let activeDocRef: { activeElement: FakeElement | null } | null = null;
let forceGlobalNullCanvasContext = false;

interface InstalledEnv {
  readonly host: FakeElement;
  readonly createdCanvases: FakeElement[];
  readonly pendingRafs: Map<number, FrameRequestCallback>;
  readonly doc: {
    activeElement: FakeElement | null;
    createElement(tag: string): FakeElement;
  };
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

function installFakeEnv(opts?: { readonly forceNullCanvasContext?: boolean }): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  forceGlobalNullCanvasContext = opts?.forceNullCanvasContext === true;
  const host = new FakeElement('div');
  const createdCanvases: FakeElement[] = [];
  const pendingRafs = new Map<number, FrameRequestCallback>();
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
    requestAnimationFrame: (cb: FrameRequestCallback): number => {
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number): void => {
      pendingRafs.delete(id);
    },
  };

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
    doc,
    flushAllRafFrames(maxSteps = 40): number {
      let frames = 0;
      while (pendingRafs.size > 0 && frames < maxSteps) {
        const batch = Array.from(pendingRafs.entries());
        pendingRafs.clear();
        for (const [, cb] of batch) {
          cb(16);
        }
        frames += 1;
      }
      return frames;
    },
    restore(): void {
      forceGlobalNullCanvasContext = false;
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

function buildSmallDungeonView(
  floor: number,
  opts?: { readonly patrolCount?: number; readonly playerX?: number; readonly playerY?: number },
): DungeonRenderView {
  const width = 9;
  const height = 7;
  const cells: DungeonRenderCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const isWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      cells.push({
        x,
        y,
        walkable: !isWall,
        fog: 'visible',
        marker: x === 2 && y === 2 ? 'exit' : x === 6 && y === 2 ? 'boss' : 'none',
        hasLantern: (x === 4 && y === 1) || (x === 3 && y === 3),
      });
    }
  }
  const patrolLanterns =
    opts?.patrolCount !== undefined && opts.patrolCount > 0
      ? Array.from({ length: opts.patrolCount }, (_, i) => ({
          x: 1 + (i % (width - 2)),
          y: 1 + (Math.floor(i / (width - 2)) % (height - 2)),
          lightRadius: 3,
        }))
      : undefined;
  return {
    floor,
    width,
    height,
    playerX: opts?.playerX ?? 4,
    playerY: opts?.playerY ?? 3,
    cells,
    ...(patrolLanterns !== undefined ? { patrolLanterns } : {}),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  disposeTileCaches();
  disposeCreatureCaches();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. Codex 255-Canvas & 1,980-DOM-Node Leak Governance
// =============================================================================

describe('[R3-1] Codex modal releases all 255 canvases & card/detail DOM nodes after close while preserving O(1) sync reopen & visual/a11y fidelity', () => {
  it('reclaims all 255 canvases (width=0, height=0) and ~1,980 DOM nodes across 5 open/close cycles and rebuilds cleanly with filters & focus intact', () => {
    vi.useFakeTimers();
    activeEnv = installFakeEnv();
    const codexView = buildFull84CodexView();
    const expectedCanvasesOpen = codexView.entries.length * 3 + 3;
    expect(expectedCanvasesOpen).toBe(255);

    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    const skeletonNodeCount = activeEnv.host.countSubtreeNodes();
    expect(activeEnv.host.querySelectorAll('canvas')).toHaveLength(0);

    try {
      for (let cycle = 1; cycle <= 5; cycle += 1) {
        modal.open(codexView);
        expect(modal.isOpen()).toBe(true);

        // Flush deferred rAF portrait batches so all 84 cards + detail pane are painted (255 canvases)
        activeEnv.flushAllRafFrames();
        const openCanvases = activeEnv.host.querySelectorAll('canvas');
        expect(openCanvases).toHaveLength(expectedCanvasesOpen);
        expect(openCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);
        expect(activeEnv.host.countSubtreeNodes()).toBeGreaterThan(skeletonNodeCount + 1200);

        // Close Codex -> idle release timer runs on next macrotask turn
        modal.close();
        expect(modal.isOpen()).toBe(false);
        expect(activeEnv.pendingRafs.size).toBe(0);

        vi.runOnlyPendingTimers();

        // ZERO connected canvases, ZERO leaked card/detail DOM nodes, ZERO non-zero backing stores
        expect(activeEnv.host.querySelectorAll('canvas')).toHaveLength(0);
        expect(activeEnv.host.countSubtreeNodes()).toBe(skeletonNodeCount);
        const nonZeroCanvases = activeEnv.createdCanvases.filter(
          (c) => c.width > 0 || c.height > 0,
        );
        expect(nonZeroCanvases, `Cycle ${cycle} must zero every Codex canvas`).toHaveLength(0);

        // update() while closed after release must NOT recreate DOM or canvases
        modal.update(codexView);
        expect(activeEnv.host.querySelectorAll('canvas')).toHaveLength(0);
        expect(activeEnv.host.countSubtreeNodes()).toBe(skeletonNodeCount);
      }

      // Apply search + floor filter, close & release, then reopen -> filters, searchQuery, accessibility & selection all preserved!
      modal.open(codexView);
      const modalEl = activeEnv.host.findByClass('nc-codex-modal')!;
      expect(modalEl.getAttribute('role')).toBe('dialog');
      expect(modalEl.getAttribute('aria-modal')).toBe('true');

      const filterBar = activeEnv.host.findByClass('nc-codex-filters')!;
      const floor1Chip = activeEnv.host
        .findAll((el) => el.dataset.filterKind === 'floor' && el.dataset.filterValue === '1')[0]!;
      filterBar.dispatch('click', { target: floor1Chip });
      const cardsFloor1 = activeEnv.host.findAllByClass('nc-codex-card');
      expect(cardsFloor1.length).toBeGreaterThan(0);
      expect(cardsFloor1.length).toBeLessThan(codexView.entries.length);

      // Type a search query matching a subset of Floor 1 species (use shared character from a Floor 1 clan/element)
      const searchInput = activeEnv.host.findByClass('nc-codex-search-input')!;
      searchInput.value = '第 1 层';
      searchInput.dispatch('input');
      const cardsFiltered = activeEnv.host.findAllByClass('nc-codex-card');
      expect(cardsFiltered.length).toBeGreaterThanOrEqual(2);

      // Select second card before closing
      const targetSpeciesId = cardsFiltered[1]!.dataset.speciesId!;
      const grid =
        activeEnv.host.findByClass('nc-codex-sections') ??
        activeEnv.host.findByClass('nc-codex-grid')!;
      grid.dispatch('click', { target: cardsFiltered[1]! });
      expect(activeEnv.host.findByClass('nc-codex-card--selected')?.dataset.speciesId).toBe(targetSpeciesId);

      // Close + release + reopen
      modal.close();
      vi.runOnlyPendingTimers();
      expect(activeEnv.host.querySelectorAll('canvas')).toHaveLength(0);

      modal.open(codexView);
      expect(searchInput.value).toBe('第 1 层');
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(cardsFiltered.length);
      expect(activeEnv.host.findByClass('nc-codex-card--selected')?.dataset.speciesId).toBe(targetSpeciesId);
      expect(activeEnv.host.findByClass('nc-codex-detail-pane')!.querySelectorAll('canvas')).toHaveLength(3);
      expect(modalEl.contains(activeEnv.doc.activeElement)).toBe(true);
    } finally {
      modal.destroy();
    }
  });

  it('supports synchronous releaseClosedCache() (no-op when open, immediate cleanup when closed) and preserves synchronous O(1) close->open', () => {
    vi.useFakeTimers();
    activeEnv = installFakeEnv();
    const codexView = buildFull84CodexView();
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    const skeletonNodeCount = activeEnv.host.countSubtreeNodes();

    try {
      modal.open(codexView);
      activeEnv.flushAllRafFrames();
      const firstCard = activeEnv.host.findAllByClass('nc-codex-card')[0]!;
      const canvasCountAfterOpen = activeEnv.createdCanvases.length;

      // Calling releaseClosedCache() while OPEN must be a strict no-op
      modal.releaseClosedCache?.();
      expect(activeEnv.host.querySelectorAll('canvas')).toHaveLength(255);

      // Immediate synchronous close -> open cancels pending release timer and keeps O(1) DOM/canvas reuse
      modal.close();
      modal.open(codexView);
      vi.runOnlyPendingTimers();
      expect(activeEnv.host.findAllByClass('nc-codex-card')[0]).toBe(firstCard);
      expect(activeEnv.createdCanvases.length).toBe(canvasCountAfterOpen);

      // Explicit releaseClosedCache() while CLOSED immediately zeroes & detaches synchronously without timers
      modal.close();
      modal.releaseClosedCache?.();
      expect(activeEnv.host.querySelectorAll('canvas')).toHaveLength(0);
      expect(activeEnv.host.countSubtreeNodes()).toBe(skeletonNodeCount);
      expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);

      // Idempotent second call + clean reopen after explicit release (R69-B9C: Frame-0 mounts <=24 sync, rAF hydrates all 84)
      modal.releaseClosedCache?.();
      modal.open(codexView);
      activeEnv.flushAllRafFrames();
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(codexView.entries.length);
    } finally {
      modal.destroy();
    }
  });

  it('zeroes canvas dimensions when getContext("2d") returns null AND drops per-card & detail creature gradient caches on live contexts immediately', () => {
    // Phase A: null 2D context must zero every allocated canvas backing store
    activeEnv = installFakeEnv({ forceNullCanvasContext: true });
    const codexView = buildFull84CodexView();
    const nullCtxModal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      nullCtxModal.open(codexView);
      const leaked = activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0);
      expect(leaked).toHaveLength(0);
    } finally {
      nullCtxModal.destroy();
    }
    activeEnv.restore();

    // Phase B: live 2D contexts execute drawCreature() + releaseCreatureContextCache(ctx) for both card & detail portraits
    activeEnv = installFakeEnv({ forceNullCanvasContext: false });
    disposeCreatureCaches();
    const liveModal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      liveModal.open(codexView);
      const firstCard = activeEnv.host.findAllByClass('nc-codex-card')[0]!;
      const firstEntry = codexView.entries.find((e) => e.speciesId === firstCard.dataset.speciesId)!;
      expect(firstEntry.discovered || firstEntry.boundCount > 0).toBe(true);

      const cardPortrait = firstCard.findByClass('nc-codex-card-stage')!.querySelectorAll('canvas')[0]!;
      expect(cardPortrait.width).toBe(64);
      expect(cardPortrait.canvasSpy).not.toBeNull();
      expect(cardPortrait.canvasSpy!.linearGradCalls + cardPortrait.canvasSpy!.radialGradCalls).toBeGreaterThan(0);

      const detailPortrait = activeEnv.host
        .findByClass('nc-detail-portrait-frame')!
        .querySelectorAll('canvas')[0]!;
      expect(detailPortrait.width).toBe(96);
      expect(detailPortrait.canvasSpy).not.toBeNull();
      expect(detailPortrait.canvasSpy!.linearGradCalls + detailPortrait.canvasSpy!.radialGradCalls).toBeGreaterThan(0);

      // Re-drawing the identical creature spec/size onto each static portrait ctx MUST rebuild gradients,
      // proving drawEntryCreature() released its transient gradientCacheByCtx entry immediately.
      const spec: CreatureRenderSpec = {
        speciesId: firstEntry.speciesId,
        clan: firstEntry.clan,
        element: firstEntry.element,
        affixes: firstEntry.signatureAffixes.map((a) => a.id),
        isBoss: firstEntry.rarity === 'boss',
        undiscovered: false,
        facing: 'right',
      };
      cardPortrait.canvasSpy!.reset();
      drawCreature(cardPortrait.canvasSpy!.ctx, spec, 32, 32, 64, 0);
      expect(cardPortrait.canvasSpy!.linearGradCalls + cardPortrait.canvasSpy!.radialGradCalls).toBeGreaterThan(0);

      detailPortrait.canvasSpy!.reset();
      drawCreature(detailPortrait.canvasSpy!.ctx, spec, 48, 48, 96, 0);
      expect(detailPortrait.canvasSpy!.linearGradCalls + detailPortrait.canvasSpy!.radialGradCalls).toBeGreaterThan(0);
    } finally {
      liveModal.destroy();
    }
  });

  it('handles close->destroy timer races, missing setTimeout fallback, mid-rAF-batch close->release->reopen, and closed update(mutatedCodex) before & after timer flush', () => {
    vi.useFakeTimers();
    activeEnv = installFakeEnv();
    const codexView = buildFull84CodexView();

    // 1. close() -> destroy() -> vi.runOnlyPendingTimers() must be cleanly cancelled with zero errors or leaks
    const raceModal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    raceModal.open(codexView);
    raceModal.close();
    raceModal.destroy();
    expect(() => vi.runOnlyPendingTimers()).not.toThrow();
    expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);

    // 2. close() mid-rAF-batch -> timer flush zeroes partial painted & unpainted canvases -> reopen paints all cleanly
    const modal = mountCodexModal(activeEnv.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    const skeletonNodeCount = activeEnv.host.countSubtreeNodes();
    try {
      modal.open(codexView);
      expect(activeEnv.pendingRafs.size).toBeGreaterThanOrEqual(1);
      // Close immediately on Frame 0 (only first 20 cards drawn, 64 still queued in rAF)
      modal.close();
      expect(activeEnv.pendingRafs.size).toBe(0);
      vi.runOnlyPendingTimers();
      expect(activeEnv.host.querySelectorAll('canvas')).toHaveLength(0);
      expect(activeEnv.host.countSubtreeNodes()).toBe(skeletonNodeCount);
      expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);

      // Reopen after mid-batch release -> Frame 0 draws first 20 sync and rAF finishes all 84
      modal.open(codexView);
      expect(activeEnv.pendingRafs.size).toBeGreaterThanOrEqual(1);
      activeEnv.flushAllRafFrames();
      expect(activeEnv.host.querySelectorAll('canvas')).toHaveLength(codexView.entries.length * 3 + 3);

      // 3a. close() -> update(mutatedCodex) BEFORE timer flush -> open(mutatedCodex) reflects updated count
      const mutated1: CodexView = {
        ...codexView,
        boundSpeciesCount: codexView.boundSpeciesCount + 1,
        entries: codexView.entries.map((entry, idx) =>
          idx === 12 ? { ...entry, discovered: true, boundCount: 1 } : entry,
        ),
      };
      modal.close();
      modal.update(mutated1);
      modal.open(mutated1);
      expect(activeEnv.host.findByClass('nc-codex-counts')!.textContent).toContain(
        `${mutated1.boundSpeciesCount}/${mutated1.totalSpecies}`,
      );

      // 3b. close() -> timer flush -> update(mutatedCodex2) while closed keeps 0 canvases -> open(mutatedCodex2) renders updated data
      const mutated2: CodexView = {
        ...mutated1,
        boundSpeciesCount: mutated1.boundSpeciesCount + 1,
        entries: mutated1.entries.map((entry, idx) =>
          idx === 13 ? { ...entry, discovered: true, boundCount: 1 } : entry,
        ),
      };
      modal.close();
      vi.runOnlyPendingTimers();
      expect(activeEnv.host.querySelectorAll('canvas')).toHaveLength(0);
      modal.update(mutated2);
      expect(activeEnv.host.querySelectorAll('canvas')).toHaveLength(0);
      modal.open(mutated2);
      expect(activeEnv.host.findByClass('nc-codex-counts')!.textContent).toContain(
        `${mutated2.boundSpeciesCount}/${mutated2.totalSpecies}`,
      );

      // 4. Synchronous fallback when globalThis.setTimeout is unavailable
      const savedSetTimeout = Object.getOwnPropertyDescriptor(globalThis, 'setTimeout');
      Object.defineProperty(globalThis, 'setTimeout', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      try {
        modal.close();
        expect(activeEnv.host.querySelectorAll('canvas')).toHaveLength(0);
        expect(activeEnv.host.countSubtreeNodes()).toBe(skeletonNodeCount);
      } finally {
        if (savedSetTimeout !== undefined) {
          Object.defineProperty(globalThis, 'setTimeout', savedSetTimeout);
        }
      }
      modal.open(mutated2);
      activeEnv.flushAllRafFrames();
      expect(activeEnv.host.findAllByClass('nc-codex-card')).toHaveLength(mutated2.entries.length);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. Creature Renderer Bounded Cache & Scratch Canvas Governance
// =============================================================================

describe('[R3-2] creatures.ts bounded scratch canvas, per-context cache release & one-shot cleanup', () => {
  const sampleSpec: CreatureRenderSpec = {
    speciesId: 'ember_brazier',
    clan: 'ember',
    element: 'fire',
    isBoss: true,
    facing: 'left',
  };

  it('releases per-context gradients via releaseCreatureContextCache() without disturbing other live contexts', () => {
    disposeCreatureCaches();
    const ctxA = createSpyCanvas2D();
    const ctxB = createSpyCanvas2D();

    drawCreature(ctxA.ctx, sampleSpec, 100, 100, 128, 0);
    drawCreature(ctxB.ctx, sampleSpec, 100, 100, 128, 0);
    expect(ctxA.linearGradCalls + ctxA.radialGradCalls).toBeGreaterThan(0);
    expect(ctxB.linearGradCalls + ctxB.radialGradCalls).toBeGreaterThan(0);

    ctxA.reset();
    ctxB.reset();
    // Both hit cache -> 0 new gradients
    drawCreature(ctxA.ctx, sampleSpec, 100, 100, 128, 0.2);
    drawCreature(ctxB.ctx, sampleSpec, 100, 100, 128, 0.2);
    expect(ctxA.linearGradCalls + ctxA.radialGradCalls).toBe(0);
    expect(ctxB.linearGradCalls + ctxB.radialGradCalls).toBe(0);

    // Release ONLY ctxA -> ctxA rebuilds gradients while ctxB stays hot with 0 rebuilds
    releaseCreatureContextCache(ctxA.ctx);
    drawCreature(ctxA.ctx, sampleSpec, 100, 100, 128, 0.4);
    drawCreature(ctxB.ctx, sampleSpec, 100, 100, 128, 0.4);
    expect(ctxA.linearGradCalls + ctxA.radialGradCalls).toBeGreaterThan(0);
    expect(ctxB.linearGradCalls + ctxB.radialGradCalls).toBe(0);
  });

  it('releases sharedFlashScratch cleanly via releaseCreatureTransientCaches(), preserves live stageCtx gradients, caps huge flash dimensions, and handles null 2D context without leaking', () => {
    activeEnv = installFakeEnv();
    disposeCreatureCaches();

    const stage = createSpyCanvas2D();
    // 1. Warm stage.ctx directly with a non-flash draw first
    drawCreature(stage.ctx, sampleSpec, 120, 120, 128, 0);
    expect(stage.linearGradCalls + stage.radialGradCalls).toBeGreaterThan(0);

    // 2. Trigger hit-flash to spawn sharedFlashScratch
    drawCreature(stage.ctx, { ...sampleSpec, hitFlash: 0.75 }, 120, 120, 128, 0);
    expect(activeEnv.createdCanvases).toHaveLength(1);
    const scratch1 = activeEnv.createdCanvases[0]!;
    expect(scratch1.width).toBeGreaterThan(0);
    expect(scratch1.height).toBeGreaterThan(0);

    // 3. Transient release zeroes scratch canvas WITHOUT wiping live stage.ctx gradient cache
    releaseCreatureTransientCaches();
    expect(scratch1.width).toBe(0);
    expect(scratch1.height).toBe(0);

    stage.reset();
    drawCreature(stage.ctx, sampleSpec, 120, 120, 128, 0.2);
    expect(stage.linearGradCalls + stage.radialGradCalls).toBe(0);

    // Pathological oversized hit-flash (> 1024px) falls back to vector flash without spawning an oversized offscreen canvas
    const canvasesBeforeHuge = activeEnv.createdCanvases.length;
    drawCreature(stage.ctx, { ...sampleSpec, hitFlash: 0.9 }, 512, 512, 1400, 0);
    expect(activeEnv.createdCanvases.length).toBe(canvasesBeforeHuge);
    expect(stage.saveDepth).toBe(0);

    // Null 2D context during hit-flash zeroes scratch canvas cleanly
    activeEnv.restore();
    activeEnv = installFakeEnv({ forceNullCanvasContext: true });
    drawCreature(stage.ctx, { ...sampleSpec, hitFlash: 0.8 }, 120, 120, 128, 0);
    expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);

    // renderCreatureToCanvas zeroes canvas before throwing when 2D context is unavailable
    expect(() => renderCreatureToCanvas(sampleSpec, 64, 0)).toThrow(/2D rendering context/);
    expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
  });

  it('drops transient gradient cache immediately inside renderCreatureToCanvas()', () => {
    activeEnv = installFakeEnv();
    disposeCreatureCaches();

    const canvas = renderCreatureToCanvas(sampleSpec, 96, 0) as unknown as FakeElement;
    expect(canvas.width).toBe(96);
    expect(canvas.height).toBe(96);
    const spy = canvas.canvasSpy!;
    expect(spy.linearGradCalls + spy.radialGradCalls).toBeGreaterThan(0);

    // Because renderCreatureToCanvas evicted its transient gradient cache on return,
    // drawing again onto the same ctx rebuilds gradients rather than pinning them indefinitely.
    spy.reset();
    drawCreature(spy.ctx, sampleSpec, 48, 48, 96, 0);
    expect(spy.linearGradCalls + spy.radialGradCalls).toBeGreaterThan(0);
  });

  it('falls back cleanly to vector hit-flash when minimal document lacks createElement or scratch canvas lacks getContext', () => {
    disposeCreatureCaches();
    const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    try {
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: {
          visibilityState: 'visible',
          addEventListener: () => {},
          removeEventListener: () => {},
        },
      });
      const spy = createSpyCanvas2D();
      expect(() =>
        drawCreature(
          spy.ctx,
          { ...sampleSpec, hitFlash: 0.8 },
          64,
          64,
          84,
          0,
        ),
      ).not.toThrow();
      expect(spy.drawCount).toBeGreaterThan(0);
      expect(spy.saveDepth).toBe(0);

      // Sub-scenario 2: document.createElement returns a stub canvas WITHOUT .getContext ->
      // tryDrawWithSourceAtopFlash falls back cleanly AND zeroes stub canvas;
      // renderCreatureToCanvas throws the normalized error (not raw TypeError) AND zeroes stub canvas.
      disposeCreatureCaches();
      const stubCanvases: Array<{ width: number; height: number }> = [];
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: {
          createElement: () => {
            const stub = { width: 0, height: 0 };
            stubCanvases.push(stub);
            return stub;
          },
        },
      });
      const spy2 = createSpyCanvas2D();
      expect(() =>
        drawCreature(
          spy2.ctx,
          { ...sampleSpec, hitFlash: 0.8 },
          64,
          64,
          84,
          0,
        ),
      ).not.toThrow();
      expect(spy2.drawCount).toBeGreaterThan(0);
      expect(spy2.saveDepth).toBe(0);
      expect(stubCanvases).toHaveLength(1);
      expect(stubCanvases[0]!.width).toBe(0);
      expect(stubCanvases[0]!.height).toBe(0);

      expect(() => renderCreatureToCanvas(sampleSpec, 64, 0)).toThrow(
        'Failed to acquire 2D rendering context for creature canvas.',
      );
      expect(stubCanvases).toHaveLength(2);
      expect(stubCanvases[1]!.width).toBe(0);
      expect(stubCanvases[1]!.height).toBe(0);
    } finally {
      if (savedDoc) {
        Object.defineProperty(globalThis, 'document', savedDoc);
      } else {
        delete (globalThis as Record<string, unknown>).document;
      }
    }
  });
});

// =============================================================================
// 3. Tile Renderer Bounded Caches, Floor Release & Zero-Leak Failure Guards
// =============================================================================

describe('[R3-3] tiles.ts bounded oldest-key eviction, floor cache release & zero-leak failure guards', () => {
  it('releaseTileFloorCache() zeroes static dungeon & vignette canvases while preserving the 128x128 lantern glow sprite, and disposeTileCaches() zeroes all', () => {
    activeEnv = installFakeEnv();
    disposeTileCaches();

    const stage = createSpyCanvas2D();
    const view1 = buildSmallDungeonView(1);
    drawDungeonViewport(stage.ctx, view1, VIEWPORT.width, VIEWPORT.height, 0);
    expect(stage.saveDepth).toBe(0);

    const glowSprites = activeEnv.createdCanvases.filter((c) => c.width === 128 && c.height === 128);
    const largeCanvases = activeEnv.createdCanvases.filter((c) => c.width >= VIEWPORT.width);
    expect(glowSprites).toHaveLength(1);
    expect(largeCanvases.length).toBeGreaterThanOrEqual(2); // static dungeon + viewport vignette

    // Floor release drops multi-MB static dungeon & vignette backing stores while keeping 128x128 glow sprite warm
    releaseTileFloorCache();
    for (const c of largeCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
    expect(glowSprites[0]!.width).toBe(128);
    expect(glowSprites[0]!.height).toBe(128);

    // Next floor redraws cleanly and reuses the warm glow sprite (no duplicate 128x128 glow canvas!)
    const view2 = buildSmallDungeonView(2);
    drawDungeonViewport(stage.ctx, view2, VIEWPORT.width, VIEWPORT.height, 0.25);
    expect(
      activeEnv.createdCanvases.filter((c) => c.maxWidth === 128 && c.maxHeight === 128),
    ).toHaveLength(1);

    // Full disposeTileCaches() zeroes EVERY tile offscreen canvas including glow sprite
    disposeTileCaches();
    expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);

    // Partial/SSR stub canvas without .getContext method must never throw in staticCanvas,
    // getLanternGlowSprite, or drawViewportVignette, and must zero every allocated stub canvas
    activeEnv.restore();
    activeEnv = null;
    const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const noCtxStubs: Array<{ width: number; height: number }> = [];
    try {
      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        writable: true,
        value: {
          createElement: () => {
            const stub = { width: 0, height: 0 };
            noCtxStubs.push(stub);
            return stub;
          },
        },
      });
      disposeTileCaches();
      const liveStage = createSpyCanvas2D();
      expect(() =>
        drawDungeonViewport(
          liveStage.ctx,
          buildSmallDungeonView(3, { patrolCount: 8 }),
          VIEWPORT.width,
          VIEWPORT.height,
          0.3,
        ),
      ).not.toThrow();
      expect(liveStage.drawCount).toBeGreaterThan(0);
      expect(liveStage.saveDepth).toBe(0);
      expect(noCtxStubs.length).toBeGreaterThanOrEqual(3);
      expect(noCtxStubs.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
    } finally {
      if (savedDoc) {
        Object.defineProperty(globalThis, 'document', savedDoc);
      } else {
        delete (globalThis as Record<string, unknown>).document;
      }
      disposeTileCaches();
    }
  });

  it('evicts single oldest entries instead of full cache.clear() in tile & player-cloak gradient caches and supports releaseTileContextCaches()', () => {
    disposeTileCaches();
    const ctxA = createSpyCanvas2D();
    const ctxB = createSpyCanvas2D();

    // Fill playerCloakGradByCtx past cap 16 (17 distinct sizes stepped by 4px -> 17 distinct keys)
    for (let i = 0; i <= 16; i += 1) {
      drawPlayerToken(ctxA.ctx, 64, 64, 20 + i * 4, 0);
    }
    drawPlayerToken(ctxB.ctx, 64, 64, 48, 0);

    // Pre-threshold survivors (size 24 = i=1 and size 80 = i=15) AND latest (size 84 = i=16) MUST still hit cache!
    // (Under old full cache.clear(), i=16 wiped 20..80 so size 24 & 80 would miss.)
    ctxA.reset();
    drawPlayerToken(ctxA.ctx, 64, 64, 24, 0);
    drawPlayerToken(ctxA.ctx, 64, 64, 80, 0);
    drawPlayerToken(ctxA.ctx, 64, 64, 84, 0);
    expect(ctxA.linearGradCalls).toBe(0);

    // Oldest entry (size 20) WAS evicted -> rebuilds once
    drawPlayerToken(ctxA.ctx, 64, 64, 20, 0);
    expect(ctxA.linearGradCalls).toBe(1);

    // Fill tileLinearGradByCtx past cap 256 via varied wall tile sizes (3 gradients/size x 86 sizes = 258 > 256)
    for (let i = 0; i < 86; i += 1) {
      drawDungeonTile(
        ctxA.ctx,
        { floor: 1, gridX: 0, gridY: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
        0,
        0,
        24 + i * 2,
        0,
      );
    }
    // Pre-threshold survivor (i=83 -> size 190) AND latest (i=85 -> size 194) MUST hit cache (0 new linear gradients!)
    // (Under old full cache.clear(), i=85 wiped i=0..84 so size 190 would rebuild 3 gradients.)
    ctxA.reset();
    drawDungeonTile(
      ctxA.ctx,
      { floor: 1, gridX: 0, gridY: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      0,
      0,
      24 + 83 * 2,
      0,
    );
    drawDungeonTile(
      ctxA.ctx,
      { floor: 1, gridX: 0, gridY: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      0,
      0,
      24 + 85 * 2,
      0,
    );
    expect(ctxA.linearGradCalls).toBe(0);

    // Oldest tile size (i=0 -> size 24) WAS evicted -> rebuilds all 3 wall linear gradients (falsifies disabled eviction!)
    drawDungeonTile(
      ctxA.ctx,
      { floor: 1, gridX: 0, gridY: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      0,
      0,
      24,
      0,
    );
    expect(ctxA.linearGradCalls).toBe(3);

    // releaseTileContextCaches(ctxA) clears ONLY ctxA while leaving ctxB cached
    releaseTileContextCaches(ctxA.ctx);
    ctxB.reset();
    drawPlayerToken(ctxB.ctx, 64, 64, 48, 0);
    expect(ctxB.linearGradCalls).toBe(0);

    ctxA.reset();
    drawPlayerToken(ctxA.ctx, 64, 64, 84, 0);
    expect(ctxA.linearGradCalls).toBe(1);
  });

  it('exercises live incremental static patching, >75% dirty abort path, reused-canvas lost-context zeroing & recovery, and CORRIDOR_DEPTH_KEY_CACHES oldest-key eviction', () => {
    // 1. Cold null-context guard: 0 non-zero canvases leaked
    activeEnv = installFakeEnv({ forceNullCanvasContext: true });
    disposeTileCaches();

    const stage = createSpyCanvas2D();
    drawDungeonViewport(stage.ctx, buildSmallDungeonView(3, { patrolCount: 120 }), VIEWPORT.width, VIEWPORT.height, 0.5);
    expect(stage.saveDepth).toBe(0);
    expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);

    // 2. Live incremental static patch + >75% dirty abort path + 120 patrol lanterns
    activeEnv.restore();
    activeEnv = installFakeEnv();
    disposeTileCaches();

    const v1 = buildSmallDungeonView(3, { patrolCount: 120, playerX: 3, playerY: 3 });
    drawDungeonViewport(stage.ctx, v1, VIEWPORT.width, VIEWPORT.height, 0);
    expect(stage.saveDepth).toBe(0);

    const staticCanvas = activeEnv.createdCanvases.find((c) => c.width > VIEWPORT.width)!;
    const vignetteCanvas = activeEnv.createdCanvases.find(
      (c) => c.width === VIEWPORT.width && c.height === VIEWPORT.height,
    )!;
    expect(staticCanvas).toBeDefined();
    expect(vignetteCanvas).toBeDefined();
    const canvasCountAfterV1 = activeEnv.createdCanvases.length;

    // 2a. Small 2-tile fog/marker delta -> hits tryIncrementalStaticPatch() in place (clearRect > 0, 0 new canvases!)
    const v2: DungeonRenderView = {
      ...v1,
      playerX: 4,
      cells: v1.cells.map((cell) => {
        if (cell.x === 5 && cell.y === 3) {
          return { ...cell, fog: 'explored' as const };
        }
        if (cell.x === 4 && cell.y === 2) {
          return { ...cell, marker: 'relic' as const };
        }
        return cell;
      }),
    };
    staticCanvas.canvasSpy!.reset();
    drawDungeonViewport(stage.ctx, v2, VIEWPORT.width, VIEWPORT.height, 0.2);
    expect(activeEnv.createdCanvases.length).toBe(canvasCountAfterV1);
    expect(staticCanvas.canvasSpy!.clearRectCalls).toBeGreaterThan(0);
    expect(staticCanvas.canvasSpy!.drawCount).toBeGreaterThan(0);
    expect(staticCanvas.canvasSpy!.saveDepth).toBe(0);
    expect(stage.saveDepth).toBe(0);

    // 2b. Flip ONLY 13 dominating-set cells (20.6% <= 40% pre-check!) whose cardinal neighbor fan-out
    // dirties 57/63 (90.5% > 75% and > 16) cells -> enters try { dirtyDrawCells.push(...) }, aborts at >75%,
    // executes finally { dirtyDrawCells.length = 0 }, and falls back to full rebuild on the same canvas.
    const v3: DungeonRenderView = {
      ...v2,
      cells: v2.cells.map((cell) =>
        (cell.x + 2 * cell.y) % 5 === 0
          ? { ...cell, fog: cell.fog === 'visible' ? ('explored' as const) : ('visible' as const) }
          : cell,
      ),
    };
    const trackedCellArrays = new Map<unknown[], { count: number; sawWall: boolean; sawExplored: boolean }>();
    const origArrayPush = Array.prototype.push;
    const arrayPushSpy = vi.spyOn(Array.prototype, 'push').mockImplementation(function (
      this: unknown[],
      ...items: unknown[]
    ): number {
      for (const item of items) {
        if (
          typeof item === 'object' &&
          item !== null &&
          'fog' in item &&
          'walkable' in item &&
          'marker' in item
        ) {
          const rec = trackedCellArrays.get(this) ?? { count: 0, sawWall: false, sawExplored: false };
          rec.count += 1;
          const cellItem = item as DungeonRenderCell;
          if (!cellItem.walkable) rec.sawWall = true;
          if (cellItem.fog === 'explored') rec.sawExplored = true;
          trackedCellArrays.set(this, rec);
        }
      }
      return origArrayPush.apply(this, items);
    });
    staticCanvas.canvasSpy!.reset();
    try {
      drawDungeonViewport(stage.ctx, v3, VIEWPORT.width, VIEWPORT.height, 0.4);
    } finally {
      arrayPushSpy.mockRestore();
    }
    const dirtyDrawEntries = [...trackedCellArrays.entries()].filter(
      ([, rec]) =>
        rec.sawWall &&
        rec.sawExplored &&
        rec.count > Math.floor(v3.cells.length * 0.75) &&
        rec.count > 16 &&
        rec.count < v3.cells.length,
    );
    expect(dirtyDrawEntries).toHaveLength(1);
    expect(dirtyDrawEntries[0]![1].count).toBe(57);
    // Proves try/finally actually ran and emptied dirtyDrawCells after the >75% abort
    expect(dirtyDrawEntries[0]![0]).toHaveLength(0);
    expect(activeEnv.createdCanvases.length).toBe(canvasCountAfterV1);
    expect(staticCanvas.canvasSpy!.clearRectCalls).toBe(0);
    expect(staticCanvas.canvasSpy!.drawCount).toBeGreaterThan(0);
    expect(staticCanvas.canvasSpy!.saveDepth).toBe(0);
    expect(stage.saveDepth).toBe(0);

    // 2c. Reused static canvas whose getContext('2d') starts returning `undefined` on a same-floor delta
    // MUST NOT crash tryIncrementalStaticPatch and MUST zero the orphaned backing store cleanly
    staticCanvas.forceUndefinedContext = true;
    stage.reset();
    const v4: DungeonRenderView = {
      ...v3,
      cells: v3.cells.map((cell) => (cell.x === 3 && cell.y === 3 ? { ...cell, marker: 'relic' as const } : cell)),
    };
    expect(() =>
      drawDungeonViewport(stage.ctx, v4, VIEWPORT.width, VIEWPORT.height, 0.5),
    ).not.toThrow();
    expect(staticCanvas.width).toBe(0);
    expect(staticCanvas.height).toBe(0);
    expect(stage.drawCount).toBeGreaterThan(0);
    expect(stage.saveDepth).toBe(0);

    // Cold static canvas whose getContext('2d') returns `undefined` also zeroes backing store and never blits blank offscreen canvas
    disposeTileCaches();
    const origCreate = activeEnv.doc.createElement.bind(activeEnv.doc);
    const createSpy = vi.spyOn(activeEnv.doc, 'createElement').mockImplementation((tag: string) => {
      const el = origCreate(tag);
      if (tag.toLowerCase() === 'canvas') {
        el.forceUndefinedContext = true;
      }
      return el;
    });
    try {
      stage.reset();
      expect(() =>
        drawDungeonViewport(stage.ctx, buildSmallDungeonView(1), VIEWPORT.width, VIEWPORT.height, 0.55),
      ).not.toThrow();
      expect(stage.saveDepth).toBe(0);
      expect(stage.drawCount).toBeGreaterThan(0);
      expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
    } finally {
      createSpy.mockRestore();
    }

    // Re-prime static & vignette canvases for the null-context transition test below
    drawDungeonViewport(stage.ctx, v1, VIEWPORT.width, VIEWPORT.height, 0.58);
    const liveStaticCanvas = activeEnv.createdCanvases.find((c) => c.width > VIEWPORT.width)!;
    const liveVignetteCanvas = activeEnv.createdCanvases.find(
      (c) => c.width === VIEWPORT.width && c.height === VIEWPORT.height,
    )!;
    expect(liveStaticCanvas).toBeDefined();
    expect(liveVignetteCanvas).toBeDefined();

    // 3. Reused-canvas lost-context (getContext('2d') -> null) during floor transition zeroes BOTH old static & vignette canvases and falls back cleanly
    liveStaticCanvas.forceNullContext = true;
    liveVignetteCanvas.forceNullContext = true;
    stage.reset();
    drawDungeonViewport(stage.ctx, buildSmallDungeonView(2), VIEWPORT.width, VIEWPORT.height, 0.6);
    expect(liveStaticCanvas.width).toBe(0);
    expect(liveStaticCanvas.height).toBe(0);
    expect(liveVignetteCanvas.width).toBe(0);
    expect(liveVignetteCanvas.height).toBe(0);
    expect(stage.drawCount).toBeGreaterThan(0);
    expect(stage.saveDepth).toBe(0);

    // Recovery: next floor allocates fresh static & vignette canvases cleanly and disposeTileCaches() zeroes all
    drawDungeonViewport(stage.ctx, buildSmallDungeonView(4), VIEWPORT.width, VIEWPORT.height, 0.8);
    expect(activeEnv.createdCanvases.filter((c) => c.width >= VIEWPORT.width).length).toBeGreaterThanOrEqual(2);
    disposeTileCaches();
    expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);

    // 4. CORRIDOR_DEPTH_KEY_CACHES single-entry oldest-key eviction across >32 distinct tileSize values (0 Map.clear()!)
    const corridorCells: DungeonRenderCell[] = [
      { x: 0, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 1, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: 0, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 0, y: 1, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: 1, walkable: true, fog: 'hidden', marker: 'none', hasLantern: false },
      { x: 0, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 1, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      { x: 2, y: 2, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
    ];
    const corridorCtx = createSpyCanvas2D();
    const mapClearSpy = vi.spyOn(Map.prototype, 'clear');
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const numericDeletes = (): number[] =>
      mapDeleteSpy.mock.calls
        .map((args) => args[0])
        .filter((k): k is number => typeof k === 'number');
    try {
      for (let i = 0; i < 36; i += 1) {
        drawCorridorDepthPass(corridorCtx.ctx, corridorCells, corridorCells, 3, 3, null, 0, 0, 24 + i * 2, 1);
      }
      expect(mapClearSpy).not.toHaveBeenCalled();
      // Isolates CORRIDOR_DEPTH_KEY_CACHES numeric tsKey deletions from tileLinearGradByCtx string-key deletions!
      expect(numericDeletes()).toEqual([240, 260, 280, 300]);

      // Pre-threshold survivor tileSize=32 (tsKey=320, i=4) AND latest tileSize=94 (tsKey=940, i=35)
      // MUST hit CORRIDOR_DEPTH_KEY_CACHES with 0 new numeric evictions!
      drawCorridorDepthPass(corridorCtx.ctx, corridorCells, corridorCells, 3, 3, null, 0, 0, 32, 1);
      expect(numericDeletes()).toEqual([240, 260, 280, 300]);

      corridorCtx.reset();
      drawCorridorDepthPass(corridorCtx.ctx, corridorCells, corridorCells, 3, 3, null, 0, 0, 94, 1);
      expect(corridorCtx.linearGradCalls).toBe(0);
      expect(numericDeletes()).toEqual([240, 260, 280, 300]);

      // Oldest tileSize=24 (tsKey=240) was evicted -> re-inserting evicts the exact next oldest key tsKey=320
      drawCorridorDepthPass(corridorCtx.ctx, corridorCells, corridorCells, 3, 3, null, 0, 0, 24, 1);
      expect(numericDeletes()).toEqual([240, 260, 280, 300, 320]);
    } finally {
      mapClearSpy.mockRestore();
      mapDeleteSpy.mockRestore();
    }
  });
});

// =============================================================================
// 4. Hard Redlines & Static Hygiene Across Owned Files
// =============================================================================

describe('[R3-4] Hard redlines & static governance checks across owned files', () => {
  const OWNED_FILES = [
    'src/ui/codexModal.ts',
    'src/render/creatures.ts',
    'src/render/tiles.ts',
  ] as const;

  it('enforces zero any, @ts-ignore, @ts-expect-error, eslint-disable, Math.random, shadowBlur, pure #FFF/#000, and forbidden terms', () => {
    for (const relPath of OWNED_FILES) {
      const src = fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
      expect(findForbiddenTerm(src), `${relPath} forbidden term`).toBeNull();
      expect(src, `${relPath} @ts-ignore`).not.toContain('@ts-ignore');
      expect(src, `${relPath} @ts-expect-error`).not.toContain('@ts-expect-error');
      expect(src, `${relPath} eslint-disable`).not.toContain('eslint-disable');
      expect(src, `${relPath} Math.random`).not.toContain('Math.random(');
      expect(src, `${relPath} shadowBlur`).not.toContain('shadowBlur');
      expect(src, `${relPath} explicit any`).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
      expect(src, `${relPath} pure white/black hex`).not.toMatch(
        /['"`]#(?:FFF(?:FFF)?|000(?:000)?)['"`]/i,
      );
    }
  });

  it('enforces single-entry oldest-key eviction in tiles.ts gradient & corridor caches and MAX_PATROL_LANTERN_POOL cap', () => {
    const tilesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/tiles.ts'), 'utf8');
    expect(tilesSrc).toContain('MAX_PATROL_LANTERN_POOL');
    expect(tilesSrc).toContain('export function releaseTileFloorCache(');
    expect(tilesSrc).toContain('export function releaseTileContextCaches(');
    expect(tilesSrc).toContain('dirtyDrawCells.length = 0;');

    const creaturesSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/creatures.ts'), 'utf8');
    expect(creaturesSrc).toContain('MAX_FLASH_SCRATCH_DIM');
    expect(creaturesSrc).toContain('export function releaseCreatureContextCache(');
    expect(creaturesSrc).toContain('export function releaseCreatureTransientCaches(');

    const codexSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/codexModal.ts'), 'utf8');
    expect(codexSrc).toContain('releaseCreatureContextCache(');
    expect(codexSrc).toContain('function releaseClosedResources(');
    expect(codexSrc).toContain('releaseClosedCache');
  });
});
