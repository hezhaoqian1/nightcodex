import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { PALETTE, withAlpha } from '../src/render/palette';
import { createRun } from '../src/sim/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { CodexEntryView, CodexView } from '../src/ui/viewModel';

interface RecordedSegment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly strokeStyle: string;
  readonly lineWidth: number;
}

interface RecordedArc {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly op: 'stroke' | 'fill';
  readonly style: string;
  readonly lineWidth: number;
}

interface SpyCanvasCtx {
  ctx: CanvasRenderingContext2D;
  saveCount: number;
  restoreCount: number;
  minSaveDepth: number;
  maxShadowBlur: number;
  setLineDashCalls: number;
  gradientCalls: number;
  textCalls: number;
  nonFiniteCount: number;
  whiteStyleCount: number;
  readonly segments: RecordedSegment[];
  readonly arcs: RecordedArc[];
  readonly strokeRects: Array<{
    readonly x: number;
    readonly y: number;
    readonly w: number;
    readonly h: number;
    readonly strokeStyle: string;
    readonly lineWidth: number;
  }>;
  reset(): void;
}

function isPureWhite(style: unknown): boolean {
  if (typeof style !== 'string') return false;
  const s = style.trim().toLowerCase().replace(/\s+/g, '');
  return s === '#fff' || s === '#ffffff' || s === 'rgb(255,255,255)' || s.startsWith('rgba(255,255,255,');
}

function createMinimapSpyCtx(): SpyCanvasCtx {
  interface CtxState {
    strokeStyle: string;
    fillStyle: string;
    lineWidth: number;
    globalAlpha: number;
    shadowBlur: number;
    lineCap: string;
    lineJoin: string;
  }

  let state: CtxState = {
    strokeStyle: '#000000',
    fillStyle: '#000000',
    lineWidth: 1,
    globalAlpha: 1,
    shadowBlur: 0,
    lineCap: 'butt',
    lineJoin: 'miter',
  };
  const stateStack: CtxState[] = [];
  let saveDepth = 0;

  let curX = 0;
  let curY = 0;
  let pendingSegments: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  let pendingArcs: Array<{ x: number; y: number; radius: number }> = [];

  const spy: SpyCanvasCtx = {
    ctx: null as unknown as CanvasRenderingContext2D,
    saveCount: 0,
    restoreCount: 0,
    minSaveDepth: 0,
    maxShadowBlur: 0,
    setLineDashCalls: 0,
    gradientCalls: 0,
    textCalls: 0,
    nonFiniteCount: 0,
    whiteStyleCount: 0,
    segments: [],
    arcs: [],
    strokeRects: [],
    reset() {
      this.saveCount = 0;
      this.restoreCount = 0;
      this.minSaveDepth = 0;
      this.maxShadowBlur = 0;
      this.setLineDashCalls = 0;
      this.gradientCalls = 0;
      this.textCalls = 0;
      this.nonFiniteCount = 0;
      this.whiteStyleCount = 0;
      this.segments.length = 0;
      this.arcs.length = 0;
      this.strokeRects.length = 0;
      stateStack.length = 0;
      saveDepth = 0;
      pendingSegments = [];
      pendingArcs = [];
    },
  };

  const checkFinite = (...nums: number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        spy.nonFiniteCount += 1;
      }
    }
  };

  const ctx = {
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v: string) {
      state.strokeStyle = v;
      if (isPureWhite(v)) spy.whiteStyleCount += 1;
    },
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v: string) {
      state.fillStyle = v;
      if (isPureWhite(v)) spy.whiteStyleCount += 1;
    },
    get lineWidth() {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite(v);
      state.lineWidth = v;
    },
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite(v);
      state.globalAlpha = v;
    },
    get shadowBlur() {
      return state.shadowBlur;
    },
    set shadowBlur(v: number) {
      checkFinite(v);
      state.shadowBlur = v;
      if (v > spy.maxShadowBlur) spy.maxShadowBlur = v;
    },
    get lineCap() {
      return state.lineCap;
    },
    set lineCap(v: string) {
      state.lineCap = v;
    },
    get lineJoin() {
      return state.lineJoin;
    },
    set lineJoin(v: string) {
      state.lineJoin = v;
    },
    save() {
      spy.saveCount += 1;
      saveDepth += 1;
      stateStack.push({ ...state });
    },
    restore() {
      spy.restoreCount += 1;
      saveDepth -= 1;
      if (saveDepth < spy.minSaveDepth) spy.minSaveDepth = saveDepth;
      const popped = stateStack.pop();
      if (popped) state = popped;
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
      checkFinite(a, b, c, d, e, f);
    },
    clearRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
      spy.strokeRects.push({
        x,
        y,
        w,
        h,
        strokeStyle: state.strokeStyle,
        lineWidth: state.lineWidth,
      });
    },
    beginPath() {
      pendingSegments = [];
      pendingArcs = [];
    },
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite(x, y);
      curX = x;
      curY = y;
    },
    lineTo(x: number, y: number) {
      checkFinite(x, y);
      pendingSegments.push({ x0: curX, y0: curY, x1: x, y1: y });
      curX = x;
      curY = y;
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      checkFinite(cpx, cpy, x, y);
      curX = x;
      curY = y;
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      checkFinite(cp1x, cp1y, cp2x, cp2y, x, y);
      curX = x;
      curY = y;
    },
    arc(x: number, y: number, radius: number, startAngle: number, endAngle: number) {
      checkFinite(x, y, radius, startAngle, endAngle);
      pendingArcs.push({ x, y, radius });
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ) {
      checkFinite(x, y, rx, ry, rot, sa, ea);
    },
    rect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    stroke() {
      for (const seg of pendingSegments) {
        spy.segments.push({
          ...seg,
          strokeStyle: state.strokeStyle,
          lineWidth: state.lineWidth,
        });
      }
      for (const a of pendingArcs) {
        spy.arcs.push({
          ...a,
          op: 'stroke',
          style: state.strokeStyle,
          lineWidth: state.lineWidth,
        });
      }
    },
    fill() {
      for (const a of pendingArcs) {
        spy.arcs.push({
          ...a,
          op: 'fill',
          style: state.fillStyle,
          lineWidth: state.lineWidth,
        });
      }
    },
    translate(x: number, y: number) {
      checkFinite(x, y);
    },
    rotate(a: number) {
      checkFinite(a);
    },
    scale(x: number, y: number) {
      checkFinite(x, y);
    },
    clip() {},
    setLineDash(segments?: readonly number[]) {
      if (segments && segments.length > 0) {
        spy.setLineDashCalls += 1;
      }
    },
    createLinearGradient() {
      spy.gradientCalls += 1;
      return { addColorStop() {} };
    },
    createRadialGradient() {
      spy.gradientCalls += 1;
      return { addColorStop() {} };
    },
    fillText() {
      spy.textCalls += 1;
    },
    strokeText() {
      spy.textCalls += 1;
    },
    measureText(txt: string) {
      return { width: txt.length * 10 };
    },
  } as unknown as CanvasRenderingContext2D;

  spy.ctx = ctx;
  return spy;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public readonly children: FakeElement[] = [];

  public appendChild<T extends FakeElement>(child: T): T {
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
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public value = '';
  public placeholder = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 200;
  public clientHeight = 200;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  public canvasSpy: SpyCanvasCtx | null = null;
  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string): boolean => this.className.split(/\s+/).filter(Boolean).includes(token),
  };
  private _textContent = '';

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    this.children.length = 0;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }

  public dispatch(type: string, event: Record<string, unknown> = {}): void {
    const arr = this.listeners.get(type) ?? [];
    for (const fn of [...arr]) {
      fn({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...event });
    }
  }

  public focus(): void {}
  public blur(): void {}
  public scrollIntoView(): void {}
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public closest(selector: string): FakeElement | null {
    let cur: FakeNode | null = this;
    while (cur instanceof FakeElement) {
      if (selector === 'button[data-species-id]' && cur.tagName === 'BUTTON' && cur.dataset.speciesId !== undefined) {
        return cur;
      }
      if (selector === 'button[data-relic-id]' && cur.tagName === 'BUTTON' && cur.dataset.relicId !== undefined) {
        return cur;
      }
      if (selector.startsWith('.') && cur.classList.contains(selector.slice(1))) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public getContext(type: string): CanvasRenderingContext2D | null {
    if (type !== '2d') return null;
    if (this.canvasSpy === null) {
      this.canvasSpy = createMinimapSpyCtx();
    }
    return this.canvasSpy.ctx;
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

const GLOBAL_DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
] as const;

interface InstalledDom {
  readonly host: FakeElement;
  readonly windowObj: {
    innerWidth: number;
    innerHeight: number;
    devicePixelRatio: number;
    readonly listeners: Array<{ type: string; fn: (ev: unknown) => void }>;
  };
  readonly restore: () => void;
}

function installFakeDom(width = 1280, height = 720): InstalledDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_DOM_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const windowListeners: Array<{ type: string; fn: (ev: unknown) => void }> = [];
  const fakeDocument = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const fakeWindow = {
    innerWidth: width,
    innerHeight: height,
    devicePixelRatio: 1,
    listeners: windowListeners,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener(type: string, fn: (ev: unknown) => void) {
      windowListeners.push({ type, fn });
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const idx = windowListeners.findIndex((l) => l.type === type && l.fn === fn);
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLInputElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  return {
    host: new FakeElement('div'),
    windowObj: fakeWindow,
    restore() {
      for (const key of GLOBAL_DOM_KEYS) {
        const desc = prev.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

/**
 * Measures CJK-equivalent character width at 12px (`--nc-fs-xs`).
 * Fullwidth CJK glyphs and fullwidth punctuation count as 1.0; ASCII/digits/halfwidth symbols count as 0.55.
 */
function measureCjkEquivalentChars(text: string): number {
  let total = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const isFullwidth =
      (code >= 0x3000 && code <= 0x9fff) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef);
    total += isFullwidth ? 1.0 : 0.55;
  }
  return total;
}

let activeDom: InstalledDom | null = null;
afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

describe('R22 Codex Acquired Banner Single-Line + Explore Minimap Framing & Empty-Relic Cue', () => {
  it('Task 1: keeps Codex bound acquired banner strictly <= 22 CJK-equivalent chars (single-line at 1280x720) across all 48 species & fallback habitat while preserving full detail tooltip and floor pill', () => {
    activeDom = installFakeDom(1280, 720);
    const previewCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;

    // Bind every species (including long multi-floor & boss habitat labels) plus a synthetic fallback entry
    const boundEntries: CodexEntryView[] = previewCodex.entries.map((e, idx) => ({
      ...e,
      discovered: true,
      boundCount: idx === 0 ? 12 : 1,
    }));
    const fallbackEntry: CodexEntryView = {
      ...boundEntries[0]!,
      speciesId: 'synthetic_fallback_beast',
      name: '幽墟验影',
      habitatLabel: undefined,
      boundCount: 3,
    };
    const allBoundCodex: CodexView = {
      ...previewCodex,
      boundSpeciesCount: boundEntries.length + 1,
      discoveredCount: boundEntries.length + 1,
      totalSpecies: boundEntries.length + 1,
      entries: [...boundEntries, fallbackEntry],
    };

    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    modal.open(allBoundCodex);

    const cards = activeDom.host.findAll((el) => el.classList.contains('nc-codex-card'));
    expect(cards.length).toBe(allBoundCodex.entries.length);
    const grid =
      activeDom.host.findByClass('nc-codex-sections') ??
      activeDom.host.findByClass('nc-codex-grid')!;

    for (const card of cards) {
      grid.dispatch('click', { target: card });
      const boundStrip = activeDom.host.findByClass('nc-codex-acq-box--compact');
      expect(boundStrip, `bound strip missing for ${card.dataset.speciesId}`).not.toBeNull();
      const text = boundStrip!.textContent;
      const cjkEquiv = measureCjkEquivalentChars(text);
      expect(
        cjkEquiv,
        `banner "${text}" (${cjkEquiv.toFixed(2)} CJK equiv) for ${card.dataset.speciesId} must stay <= 22 CJK equiv (264px <= 296px)`,
      ).toBeLessThanOrEqual(22);
      expect(text).toContain('✓ ');
      expect(text).toContain('已入谱');
      expect(text).toContain('生效下局共鸣');
      expect(text).not.toContain('已永久入谱');
      expect(text).not.toContain('持续生效下局共鸣');
      expect(boundStrip!.title).toContain('共鸣');
      expect(findForbiddenTerm(text)).toBeNull();
      expect(findForbiddenTerm(boundStrip!.title)).toBeNull();

      const entry = allBoundCodex.entries.find((e) => e.speciesId === card.dataset.speciesId);
      if (entry?.habitatLabel) {
        const floorPill = activeDom.host.findByClass('nc-detail-pill--floor');
        expect(floorPill?.textContent).toBe(`出没 · ${entry.habitatLabel}`);
      }
    }

    modal.destroy();
  });

  it('Task 2A: renders architectural sumi-ink corner L-brackets, amber survey accents, and concentric player beacon ring on Explore Room-1 minimap with strict Canvas2D hygiene across viewports', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);

    const liveRun = createRun(20261128, {
      starterParty: [
        { speciesId: 'echo_eaves' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    const liveVm = projectRunStateToViewModel(liveRun, { content: CONTENT_PACK });

    const viewports: ReadonlyArray<{ readonly w: number; readonly h: number; readonly mmW: number; readonly mmH: number }> = [
      { w: 1280, h: 720, mmW: 164, mmH: 126 },
      { w: 1024, h: 640, mmW: 152, mmH: 112 },
      { w: 1920, h: 1080, mmW: 208, mmH: 160 },
    ];

    const expectedCornerOuter = PALETTE.borderStrong;
    const expectedCornerAmber = withAlpha(PALETTE.amberPrimary, 0.62);
    const expectedBeaconRing = withAlpha(PALETTE.amberBright, 0.50);

    const mmCanvas = activeDom.host.findByClass('nc-minimap-canvas');
    expect(mmCanvas).not.toBeNull();

    for (const vp of viewports) {
      activeDom.windowObj.innerWidth = vp.w;
      activeDom.windowObj.innerHeight = vp.h;
      mmCanvas!.canvasSpy?.reset();
      hud.update(liveVm, { isPreview: false });

      const spy = mmCanvas!.canvasSpy;
      expect(spy, `minimap spy missing at ${vp.w}x${vp.h}`).not.toBeNull();

      // Guardrails: balanced save/restore, finite geometry, zero shadowBlur/setLineDash/gradients/#FFFFFF/text
      expect(spy!.saveCount).toBe(spy!.restoreCount);
      expect(spy!.minSaveDepth).toBeGreaterThanOrEqual(0);
      expect(spy!.nonFiniteCount).toBe(0);
      expect(spy!.maxShadowBlur).toBe(0);
      expect(spy!.setLineDashCalls).toBe(0);
      expect(spy!.gradientCalls).toBe(0);
      expect(spy!.whiteStyleCount).toBe(0);
      expect(spy!.textCalls).toBe(0);

      // 1. Crisp 1px PALETTE.borderStrong L-bracket corner ticks near all 4 viewport corners
      const outerCornerSegs = spy!.segments.filter(
        (s) => s.strokeStyle === expectedCornerOuter && s.lineWidth === 1,
      );
      expect(outerCornerSegs.length).toBeGreaterThanOrEqual(8);
      const nearTL = outerCornerSegs.some((s) => s.x0 <= 12 && s.y0 <= 12 && s.x1 <= 12 && s.y1 <= 12);
      const nearTR = outerCornerSegs.some((s) => s.x0 >= vp.mmW - 12 && s.y0 <= 12);
      const nearBL = outerCornerSegs.some((s) => s.x0 <= 12 && s.y0 >= vp.mmH - 12);
      const nearBR = outerCornerSegs.some((s) => s.x0 >= vp.mmW - 12 && s.y0 >= vp.mmH - 12);
      expect(nearTL && nearTR && nearBL && nearBR, `all 4 corner L-brackets required at ${vp.w}x${vp.h}`).toBe(true);

      // 2. Subtle 1px amber survey accents (`withAlpha(PALETTE.amberPrimary, 0.45)`)
      const amberSurveySegs = spy!.segments.filter(
        (s) => s.strokeStyle === expectedCornerAmber && s.lineWidth === 1,
      );
      expect(amberSurveySegs.length).toBeGreaterThanOrEqual(8);

      // 3. Concentric outer beacon ring around the player diamond (`withAlpha(PALETTE.amberBright, 0.32)`)
      const haloFill = spy!.arcs.find(
        (a) => a.op === 'fill' && a.style === withAlpha(PALETTE.amberPrimary, 0.28),
      );
      const beaconRing = spy!.arcs.find(
        (a) => a.op === 'stroke' && a.style === expectedBeaconRing && a.lineWidth === 1,
      );
      expect(haloFill, `player halo fill missing at ${vp.w}x${vp.h}`).toBeDefined();
      expect(beaconRing, `player outer beacon ring missing at ${vp.w}x${vp.h}`).toBeDefined();
      expect(beaconRing!.x).toBeCloseTo(haloFill!.x, 3);
      expect(beaconRing!.y).toBeCloseTo(haloFill!.y, 3);
      expect(beaconRing!.radius).toBeGreaterThan(haloFill!.radius);
    }

    // Legend player icon (`withHalo = false`) must NOT draw the large outer beacon ring inside 12x12 canvas
    const legendCanvases = activeDom.host.findAll((el) => el.classList.contains('nc-legend-canvas'));
    expect(legendCanvases.length).toBeGreaterThan(0);
    const playerLegendSpy = legendCanvases[0]!.canvasSpy;
    expect(playerLegendSpy).not.toBeNull();
    expect(playerLegendSpy!.saveCount).toBe(playerLegendSpy!.restoreCount);
    expect(
      playerLegendSpy!.arcs.some((a) => a.op === 'stroke' && a.style === expectedBeaconRing),
    ).toBe(false);

    hud.destroy();
  });

  it('Task 2B: shows a subtle empty-relic exploration cue on 0 relics and restores clean count + clears tooltip when relics are collected', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const exploreSnap = createPreviewViewModelSource('dungeon').getSnapshot();

    // 1. Empty state (0 relics)
    hud.update({ ...exploreSnap, relics: [] }, { isPreview: false });
    const relicPanel = activeDom.host.findByClass('nc-relic-panel');
    const relicTitle = activeDom.host.findByClass('nc-relic-title');
    const relicCount = activeDom.host.findByClass('nc-relic-count');
    const relicList = activeDom.host.findByClass('nc-relic-list');

    expect(relicPanel?.classList.contains('nc-relic-panel--empty')).toBe(true);
    expect(relicList?.hidden).toBe(true);
    expect(relicTitle?.textContent).toBe('遗物栏');
    expect(relicCount?.textContent).toBe('0 件 · 探古坛');
    expect(relicPanel?.title).toContain('古坛');
    expect(relicPanel?.getAttribute('aria-label') ?? '').toContain('0 件');
    expect(relicPanel?.getAttribute('aria-label') ?? '').toContain('古坛');
    expect(findForbiddenTerm(relicCount?.textContent ?? '')).toBeNull();
    expect(findForbiddenTerm(relicPanel?.title ?? '')).toBeNull();
    expect(findForbiddenTerm(relicPanel?.getAttribute('aria-label') ?? '')).toBeNull();

    // 2. Non-empty state (1 relic collected)
    const oneRelic = {
      id: CONTENT_PACK.relics[0]!.id,
      name: CONTENT_PACK.relics[0]!.name,
      category: CONTENT_PACK.relics[0]!.category,
      upside: CONTENT_PACK.relics[0]!.upsideSummary,
      downside: CONTENT_PACK.relics[0]!.downsideSummary,
      charges: null,
      active: true,
    };
    hud.update({ ...exploreSnap, relics: [oneRelic] }, { isPreview: false });
    expect(relicPanel?.classList.contains('nc-relic-panel--empty')).toBe(false);
    expect(relicList?.hidden).toBe(false);
    expect(relicCount?.textContent).toBe('1 件');
    expect(relicPanel?.title).toBe('');
    expect(relicPanel?.getAttribute('aria-label') ?? '').toContain('1 件');

    // 3. Returning to 0 relics cleanly restores empty cue & tooltip
    hud.update({ ...exploreSnap, relics: [] }, { isPreview: false });
    expect(relicPanel?.classList.contains('nc-relic-panel--empty')).toBe(true);
    expect(relicCount?.textContent).toBe('0 件 · 探古坛');
    expect(relicPanel?.title).toContain('古坛');

    hud.destroy();
  });

  it('Task 3 Guardrails: src/ui/codexModal.ts and src/ui/hud.ts remain free of Math.random, #FFFFFF, shadowBlur, inline setLineDash, sub-12px fonts, and forbidden terms', () => {
    const ownedFiles = ['src/ui/codexModal.ts', 'src/ui/hud.ts'] as const;
    for (const rel of ownedFiles) {
      const src = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(src, `${rel} must not use Math.random`).not.toContain('Math.random');
      expect(src, `${rel} must not use pure white #FFFFFF`).not.toMatch(/#(?:fff|ffffff)\b/i);
      expect(src, `${rel} must not use shadowBlur`).not.toContain('shadowBlur');
      expect(src, `${rel} must not use inline setLineDash([...])`).not.toMatch(/setLineDash\(\s*\[/);
      expect(src, `${rel} must not specify sub-12px font sizes`).not.toMatch(/\b(?:[0-9]|1[01])px\b.*font|font.*\b(?:[0-9]|1[01])px\b/i);
      expect(findForbiddenTerm(src), `${rel} forbidden term check`).toBeNull();
    }
  });
});
