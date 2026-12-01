import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { CodexView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Instrumented Headless DOM Harness
// =============================================================================

interface MetricsHooks {
  detailScrollHeight: number;
  detailClientHeight: number;
  detailLayoutReads: number;
}

class FakeNode {
  public readonly children: FakeElement[] = [];
  public parentNode: FakeNode | null = null;
  public isConnected = true;

  public contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.isConnected = false;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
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
    this.isConnected = false;
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public value = '';
  public placeholder = '';
  public title = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  public readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  public readonly listenerOptions: Array<{ type: string; options: unknown }> = [];

  private _className = '';
  private _textContent = '';
  private readonly hooks: MetricsHooks;

  public constructor(tag: string, hooks: MetricsHooks) {
    super();
    this.tagName = tag.toUpperCase();
    this.hooks = hooks;
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this._className = val;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) {
        if (t) this.classList.toggle(t, true);
      }
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) {
        if (t) this.classList.toggle(t, false);
      }
    },
    toggle: (token: string, force?: boolean) => {
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this._className = list.join(' ');
      return want;
    },
    contains: (token: string) => this._className.split(/\s+/).filter(Boolean).includes(token),
  };

  public get scrollHeight(): number {
    if (this._className.includes('nc-codex-detail-pane')) {
      this.hooks.detailLayoutReads += 1;
      return this.hooks.detailScrollHeight;
    }
    return 0;
  }

  public get clientHeight(): number {
    if (this._className.includes('nc-codex-detail-pane')) {
      this.hooks.detailLayoutReads += 1;
      return this.hooks.detailClientHeight;
    }
    return 0;
  }

  public setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  public addEventListener(
    type: string,
    fn: (...args: unknown[]) => void,
    options?: unknown,
  ): void {
    this.listenerOptions.push({ type, options });
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  public removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  public dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of [...set]) {
      fn(ev);
    }
  }
  public focus(): void {}
  public blur(): void {}
  public select(): void {}
  public scrollIntoView(): void {}
  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '.nc-codex-card' && cur.classList.contains('nc-codex-card')) {
        return cur;
      }
      if (selector === 'button[data-species-id]' && cur.tagName === 'BUTTON' && cur.dataset.speciesId) {
        return cur;
      }
      cur = cur.parentNode instanceof FakeElement ? cur.parentNode : null;
    }
    return null;
  }
  public querySelectorAll(): FakeElement[] {
    return [];
  }
  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 120,
      bottom: 36,
      width: 120,
      height: 36,
      toJSON: () => ({}),
    };
  }
  public getContext(): CanvasRenderingContext2D {
    const noop = (): void => {};
    return {
      save: noop,
      restore: noop,
      setTransform: noop,
      resetTransform: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      clearRect: noop,
      fillRect: noop,
      strokeRect: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      arc: noop,
      ellipse: noop,
      rect: noop,
      roundRect: noop,
      fill: noop,
      stroke: noop,
      clip: noop,
      fillText: noop,
      strokeText: noop,
      drawImage: noop,
      setLineDash: noop,
      measureText: (t: string) => ({ width: t.length * 8 }) as TextMetrics,
      createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
      createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    } as unknown as CanvasRenderingContext2D;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) {
      out.push(...c.findAll(pred));
    }
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly hooks: MetricsHooks;
  readonly pendingRafs: Map<number, () => void>;
  readonly windowListeners: Map<string, Set<(...args: unknown[]) => void>>;
  readonly getRafRequestedCount: () => number;
  readonly getRafCancelledCount: () => number;
  readonly resetRafCounters: () => void;
  readonly flushNextRaf: () => boolean;
  readonly setRafAvailable: (available: boolean) => void;
  readonly dispatchWindowResize: () => void;
  readonly restore: () => void;
}

const GLOBAL_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'HTMLCanvasElement',
] as const;

function installTestDom(): InstalledDom {
  const g = globalThis as Record<string, unknown>;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const hooks: MetricsHooks = {
    detailScrollHeight: 640,
    detailClientHeight: 240,
    detailLayoutReads: 0,
  };
  const host = new FakeElement('div', hooks);
  const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const pendingRafs = new Map<number, () => void>();
  let nextRafId = 1;
  let rafRequestedCount = 0;
  let rafCancelledCount = 0;

  const requestAnimationFrameImpl = (cb: () => void): number => {
    rafRequestedCount += 1;
    const id = nextRafId++;
    pendingRafs.set(id, cb);
    return id;
  };
  const cancelAnimationFrameImpl = (id: number): void => {
    rafCancelledCount += 1;
    pendingRafs.delete(id);
  };

  const winObj: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    requestAnimationFrame: requestAnimationFrameImpl,
    cancelAnimationFrame: cancelAnimationFrameImpl,
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
  };

  const docObj = {
    body: host,
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag, hooks),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const setGlobal = (key: string, val: unknown): void => {
    Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
  };
  setGlobal('Node', FakeNode);
  setGlobal('Element', FakeElement);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeElement);
  setGlobal('HTMLInputElement', FakeElement);
  setGlobal('HTMLCanvasElement', FakeElement);
  setGlobal('document', docObj);
  setGlobal('window', winObj);

  return {
    host,
    hooks,
    pendingRafs,
    windowListeners,
    getRafRequestedCount: () => rafRequestedCount,
    getRafCancelledCount: () => rafCancelledCount,
    resetRafCounters: () => {
      rafRequestedCount = 0;
      rafCancelledCount = 0;
    },
    flushNextRaf: () => {
      const next = pendingRafs.entries().next();
      if (next.done) return false;
      const [id, cb] = next.value;
      pendingRafs.delete(id);
      cb();
      return true;
    },
    setRafAvailable: (available: boolean) => {
      if (available) {
        winObj.requestAnimationFrame = requestAnimationFrameImpl;
        winObj.cancelAnimationFrame = cancelAnimationFrameImpl;
      } else {
        winObj.requestAnimationFrame = undefined;
        winObj.cancelAnimationFrame = undefined;
      }
    },
    dispatchWindowResize: () => {
      for (const fn of [...(windowListeners.get('resize') ?? [])]) {
        fn();
      }
    },
    restore: () => {
      for (const [key, desc] of saved.entries()) {
        if (desc === undefined) {
          delete g[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

function makeTwoEntryCodex(): CodexView {
  return {
    totalSpecies: 2,
    discoveredCount: 2,
    boundSpeciesCount: 1,
    completionPct: 50,
    globalBonusSummary: '全员 +2%',
    entries: [
      {
        speciesId: 'echo_eave',
        name: '檐鸣兽',
        clan: 'echo',
        element: 'metal',
        rarity: 'common',
        discovered: true,
        boundCount: 1,
        habitatLabel: '第 1 层',
        floors: [1],
        signatureAffixes: [],
        weaknessNote: '畏火',
        lore: '栖于残檐之下的鸣兽。',
        bondHint: '叠虚弱后按 [P] 结契。',
      },
      {
        speciesId: 'ember_candle',
        name: '残烛灵',
        clan: 'ember',
        element: 'fire',
        rarity: 'uncommon',
        discovered: true,
        boundCount: 0,
        habitatLabel: '第 2 层',
        floors: [2],
        signatureAffixes: [],
        weaknessNote: '畏水',
        lore: '守在古坛阶前的孤火灵兽。',
        bondHint: '压低气血后按 [P] 结契。',
      },
    ],
  };
}

// =============================================================================
// CSS Cascade Evaluator for `.nc-relic-popover` Media Queries
// =============================================================================

interface MatchedRule {
  readonly selector: string;
  readonly specificity: number;
  readonly order: number;
  readonly maxHeightPx: number;
}

function mediaQueryMatches(query: string, width: number, height: number): boolean {
  // Comma-separated media query list (logical OR)
  const branches = query.split(',');
  for (const rawBranch of branches) {
    const branch = rawBranch.trim();
    if (!branch) continue;
    // Feature conditions joined by `and` (logical AND)
    const clauses = branch.split(/\band\b/i);
    let allMatch = true;
    for (const clause of clauses) {
      const m = /\(\s*(min|max)-(width|height)\s*:\s*(\d+)px\s*\)/i.exec(clause);
      if (!m) {
        allMatch = false;
        break;
      }
      const bound = m[1]!.toLowerCase();
      const axis = m[2]!.toLowerCase();
      const px = Number.parseInt(m[3]!, 10);
      const val = axis === 'width' ? width : height;
      const ok = bound === 'max' ? val <= px : val >= px;
      if (!ok) {
        allMatch = false;
        break;
      }
    }
    if (allMatch) return true;
  }
  return false;
}

function computeRelicPopoverMaxHeightPx(
  rawCss: string,
  viewport: { readonly width: number; readonly height: number },
  mode: 'battle' | 'explore',
): number {
  const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');
  const matched: MatchedRule[] = [];
  let order = 0;

  const inspectBlock = (blockText: string): void => {
    const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
    let m: RegExpExecArray | null;
    while ((m = ruleRe.exec(blockText)) !== null) {
      const selectorList = m[1]!.split(',').map((s) => s.trim());
      const body = m[2]!;
      const mh = /max-height:\s*(\d+)px/i.exec(body);
      if (!mh) continue;
      const maxHeightPx = Number.parseInt(mh[1]!, 10);
      for (const sel of selectorList) {
        if (sel === '.nc-relic-popover') {
          matched.push({ selector: sel, specificity: 10, order: order++, maxHeightPx });
        } else if (
          mode === 'explore' &&
          sel.replace(/\s+/g, ' ') === '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover'
        ) {
          matched.push({ selector: sel, specificity: 40, order: order++, maxHeightPx });
        }
      }
    }
  };

  let idx = 0;
  while (idx < css.length) {
    const mediaIdx = css.indexOf('@media', idx);
    if (mediaIdx < 0) {
      inspectBlock(css.slice(idx));
      break;
    }
    if (mediaIdx > idx) {
      inspectBlock(css.slice(idx, mediaIdx));
    }
    const openBrace = css.indexOf('{', mediaIdx);
    if (openBrace < 0) break;
    const query = css.slice(mediaIdx + '@media'.length, openBrace).trim();
    let depth = 0;
    let closeBrace = openBrace;
    for (let j = openBrace; j < css.length; j += 1) {
      if (css[j] === '{') depth += 1;
      else if (css[j] === '}') {
        depth -= 1;
        if (depth === 0) {
          closeBrace = j;
          break;
        }
      }
    }
    if (mediaQueryMatches(query, viewport.width, viewport.height)) {
      inspectBlock(css.slice(openBrace + 1, closeBrace));
    }
    idx = closeBrace + 1;
  }

  matched.sort((a, b) => a.specificity - b.specificity || a.order - b.order);
  const winner = matched[matched.length - 1];
  if (!winner) {
    throw new Error(`No matching .nc-relic-popover max-height rule for ${mode} at ${viewport.width}x${viewport.height}`);
  }
  return winner.maxHeightPx;
}

function extractLastMediaBlock(css: string, headerRe: RegExp): string {
  const globalRe = new RegExp(headerRe.source, headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`);
  let lastIdx = -1;
  let match: RegExpExecArray | null;
  while ((match = globalRe.exec(css)) !== null) {
    lastIdx = match.index;
  }
  if (lastIdx < 0) return '';
  const open = css.indexOf('{', lastIdx);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  return '';
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// Bug #4 (P1): codexModal.ts Zero Forced Synchronous Layout Thrash & Scroll Coalescing
// =============================================================================

describe('R14 Bug #4 (P1): codexModal.ts rAF-coalesced detail scroll cue (0 sync reflow on open/render & scroll)', () => {
  it('performs 0 synchronous layout reads on modal.open(), card switch, and re-open, deferring to 1 coalesced rAF', () => {
    activeDom = installTestDom();
    const codex = makeTwoEntryCodex();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    // 1. Opening the modal must NOT synchronously read scrollHeight/clientHeight after DOM writes
    activeDom.hooks.detailLayoutReads = 0;
    activeDom.resetRafCounters();
    modal.open(codex);

    expect(
      activeDom.hooks.detailLayoutReads,
      'modal.open() must trigger 0 synchronous layout reads after renderDetailPanel DOM mutations',
    ).toBe(0);
    expect(activeDom.getRafRequestedCount()).toBe(1);
    expect(activeDom.getRafCancelledCount()).toBe(0);
    expect(activeDom.pendingRafs.size).toBe(1);

    // Flushing that single rAF performs 1 sync pass (scrollHeight + clientHeight = 2 reads) and sets the cue
    const detailPane = activeDom.host.findByClass('nc-codex-detail-pane')!;
    expect(detailPane).not.toBeNull();
    expect(activeDom.flushNextRaf()).toBe(true);
    expect(activeDom.hooks.detailLayoutReads).toBe(2);
    expect(activeDom.pendingRafs.size).toBe(0);
    expect(detailPane.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(true);

    // 2. Switching cards triggers renderDetailPanel() -> 0 sync reads, 1 queued rAF
    const cards = activeDom.host.findAll((el) => el.classList.contains('nc-codex-card'));
    expect(cards.length).toBe(2);
    const grid =
      activeDom.host.findByClass('nc-codex-sections') ??
      activeDom.host.findByClass('nc-codex-grid')!;

    activeDom.hooks.detailLayoutReads = 0;
    activeDom.resetRafCounters();
    activeDom.hooks.detailScrollHeight = 180; // Fits within 240 -> cue should clear on next frame
    grid.dispatch('click', { target: cards[1] });

    expect(
      activeDom.hooks.detailLayoutReads,
      'switching detail card must perform 0 synchronous layout reads',
    ).toBe(0);
    expect(activeDom.getRafRequestedCount()).toBe(1);
    expect(activeDom.getRafCancelledCount()).toBe(0);
    expect(activeDom.flushNextRaf()).toBe(true);
    expect(activeDom.hooks.detailLayoutReads).toBe(2);
    expect(detailPane.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(false);

    // 3. Closing & re-opening unchanged codex also defers via rAF with 0 synchronous layout reads
    modal.close();
    activeDom.hooks.detailLayoutReads = 0;
    activeDom.resetRafCounters();
    activeDom.hooks.detailScrollHeight = 640;
    modal.open(codex);

    expect(activeDom.hooks.detailLayoutReads).toBe(0);
    expect(activeDom.getRafRequestedCount()).toBe(1);
    expect(activeDom.flushNextRaf()).toBe(true);
    expect(activeDom.hooks.detailLayoutReads).toBe(2);
    expect(detailPane.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(true);

    modal.destroy();
  });

  it('coalesces 15 rapid scroll events into 0 synchronous layout reads and 1 rAF (0 cancelAnimationFrame churn) and cleans up on destroy', () => {
    activeDom = installTestDom();
    const codex = makeTwoEntryCodex();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    modal.open(codex);
    expect(activeDom.flushNextRaf()).toBe(true);

    const detailPane = activeDom.host.findByClass('nc-codex-detail-pane')!;
    expect(detailPane.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(true);
    expect(
      detailPane.listenerOptions.some(
        (entry) =>
          entry.type === 'scroll' &&
          typeof entry.options === 'object' &&
          entry.options !== null &&
          (entry.options as { passive?: boolean }).passive === true,
      ),
    ).toBe(true);

    // Burst 15 scroll events down to the bottom within a single frame
    activeDom.hooks.detailLayoutReads = 0;
    activeDom.resetRafCounters();
    for (let i = 1; i <= 15; i += 1) {
      detailPane.scrollTop = Math.round((400 * i) / 15);
      detailPane.dispatch('scroll');
    }

    expect(
      activeDom.hooks.detailLayoutReads,
      '15 rapid scroll events must trigger 0 synchronous layout reads',
    ).toBe(0);
    expect(activeDom.getRafRequestedCount()).toBe(1);
    expect(activeDom.getRafCancelledCount()).toBe(0);
    expect(activeDom.pendingRafs.size).toBe(1);

    // Single coalesced rAF syncs layout once (2 reads) and clears has-more-below at bottom
    expect(activeDom.flushNextRaf()).toBe(true);
    expect(activeDom.hooks.detailLayoutReads).toBe(2);
    expect(activeDom.pendingRafs.size).toBe(0);
    expect(detailPane.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(false);

    // Scrolling back up also coalesces cleanly; closing cancels pending rAF
    activeDom.hooks.detailLayoutReads = 0;
    activeDom.resetRafCounters();
    detailPane.scrollTop = 0;
    detailPane.dispatch('scroll');
    detailPane.dispatch('scroll');
    expect(activeDom.hooks.detailLayoutReads).toBe(0);
    expect(activeDom.getRafRequestedCount()).toBe(1);
    expect(activeDom.pendingRafs.size).toBe(1);

    modal.close();
    expect(activeDom.pendingRafs.size).toBe(0);
    expect(activeDom.getRafCancelledCount()).toBe(1);

    // Scroll events while closed trigger 0 reads and 0 rAFs
    activeDom.hooks.detailLayoutReads = 0;
    activeDom.resetRafCounters();
    detailPane.dispatch('scroll');
    expect(activeDom.hooks.detailLayoutReads).toBe(0);
    expect(activeDom.getRafRequestedCount()).toBe(0);

    // destroy() removes both the scroll listener and window resize listener
    modal.destroy();
    expect(detailPane.listeners.get('scroll')?.size ?? 0).toBe(0);
    expect(activeDom.windowListeners.get('resize')?.size ?? 0).toBe(0);

    // Fallback: when requestAnimationFrame is unavailable, open() & scroll still sync synchronously
    activeDom.setRafAvailable(false);
    const fallbackModal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    activeDom.hooks.detailScrollHeight = 640;
    activeDom.hooks.detailClientHeight = 240;
    fallbackModal.open(codex);
    const fallbackPane = activeDom.host.findByClass('nc-codex-detail-pane')!;
    expect(fallbackPane.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(true);

    fallbackPane.scrollTop = 400;
    fallbackPane.dispatch('scroll');
    expect(fallbackPane.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(false);
    fallbackModal.destroy();
  });
});

// =============================================================================
// Bug #5 (P1): Cross-Team CSS Cascade Conflict on `.nc-relic-popover` at 661px-680px
// =============================================================================

describe('R14 Bug #5 (P1): .nc-relic-popover explore vs battle CSS cascade across 661px-680px', () => {
  it('caps explore-mode .nc-relic-popover <= 180px inside @media (max-height: 680px) while keeping battle at 122px and preserving Track J 660px rule', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');

    const idx780 = stripped.lastIndexOf('@media (max-height: 780px)');
    const idx680 = stripped.lastIndexOf('@media (max-height: 680px)');
    expect(idx780).toBeGreaterThan(-1);
    expect(idx680).toBeGreaterThan(idx780);

    const block680 = extractLastMediaBlock(stripped, /@media\s*\(\s*max-height:\s*680px\s*\)/);
    expect(block680).toMatch(/\.nc-relic-popover\s*\{[^}]*max-height:\s*122px/);

    const exploreCap680 =
      /\.nc-binding-bar\[hidden\]\s*\+\s*\.nc-bottom-dock\s+\.nc-relic-popover\s*\{[^}]*max-height:\s*(\d+)px/i.exec(
        block680,
      );
    expect(
      exploreCap680,
      '@media (max-height: 680px) must explicitly cap explore-mode .nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover',
    ).not.toBeNull();
    expect(Number.parseInt(exploreCap680![1]!, 10)).toBeLessThanOrEqual(180);

    // Verify true CSS cascade across every viewport height bracket
    // 1. 661px-680px gap (previously regressed explore mode to 220px!)
    expect(computeRelicPopoverMaxHeightPx(css, { width: 1280, height: 670 }, 'battle')).toBe(122);
    expect(
      computeRelicPopoverMaxHeightPx(css, { width: 1280, height: 670 }, 'explore'),
    ).toBeLessThanOrEqual(180);
    expect(computeRelicPopoverMaxHeightPx(css, { width: 1024, height: 680 }, 'battle')).toBe(122);
    expect(
      computeRelicPopoverMaxHeightPx(css, { width: 1024, height: 680 }, 'explore'),
    ).toBeLessThanOrEqual(180);

    // 2. <= 660px compact viewport (Track J + R24 harmony)
    expect(computeRelicPopoverMaxHeightPx(css, { width: 1024, height: 640 }, 'battle')).toBe(122);
    expect(
      computeRelicPopoverMaxHeightPx(css, { width: 1024, height: 640 }, 'explore'),
    ).toBeLessThanOrEqual(180);

    // 3. 720p (681px-780px, R58-AuditFix caps explore popover at 196px to clear 3-row 11-mode minimap) & 1080p (> 780px)
    expect(computeRelicPopoverMaxHeightPx(css, { width: 1280, height: 720 }, 'battle')).toBe(144);
    expect(computeRelicPopoverMaxHeightPx(css, { width: 1280, height: 720 }, 'explore')).toBe(196);
    expect(computeRelicPopoverMaxHeightPx(css, { width: 1920, height: 1080 }, 'battle')).toBe(145);
    expect(computeRelicPopoverMaxHeightPx(css, { width: 1920, height: 1080 }, 'explore')).toBe(220);
  });
});

// =============================================================================
// Bug #6 (P2): Disabled [P] Pact Button Label vs Tooltip Contradiction
// =============================================================================

describe('R14 Bug #6 (P2): hud.ts disabled [P] pact button label, tooltip, and conditionPill consistency', () => {
  function makeBattleVm(): UiViewModel {
    const snap = createPreviewViewModelSource('battle').getSnapshot();
    if (!snap.battle || !snap.battle.binding) {
      throw new Error('Expected preview battle snapshot with binding');
    }
    return snap;
  }

  it('keeps [P] button label, tooltip, pactSlot title, and conditionPill consistent when active ally is fainted AND attemptsRemaining === 0', () => {
    activeDom = installTestDom();
    const baseVm = makeBattleVm();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });

    // Case 1: Fainted active ally + attemptsRemaining === 0 + conditionMet === true
    const faintedAndExhaustedMetVm: UiViewModel = {
      ...baseVm,
      battle: {
        ...baseVm.battle!,
        allies: baseVm.battle!.allies.map((a) => (a.isActive ? { ...a, hp: 0 } : a)),
        binding: {
          ...baseVm.battle!.binding!,
          conditionMet: true,
          bondConditionLabel: '敌方虚弱 ≥ 1',
          attemptsRemaining: 0,
          maxAttempts: 3,
        },
      },
    };
    hud.update(faintedAndExhaustedMetVm, { isPreview: false });

    const pactSlot = activeDom.host.findByClass('nc-pact-slot')!;
    const pactBtn = activeDom.host.findByClass('nc-battle-action-btn--pact')!;
    const condPill = activeDom.host.findByClass('nc-condition-pill')!;

    expect(pactBtn.disabled).toBe(true);
    expect(pactSlot.classList.contains('nc-pact-slot--disabled')).toBe(true);
    expect(pactBtn.textContent).toBe('[P] 结契次数耗尽');
    expect(
      pactBtn.title,
      'tooltip must match exhausted-attempts button copy rather than advising switch-to-pact',
    ).toContain('次数已耗尽');
    expect(pactBtn.title).not.toContain('主战已倒下');
    expect(pactBtn.title).not.toContain('切换存活夜兽后再结契');
    expect(pactSlot.title).toBe(pactBtn.title);
    expect(condPill.textContent).toContain('✓ 条件达成');
    expect(
      condPill.textContent,
      'conditionPill must not append misleading switch-to-pact advice when attemptsRemaining <= 0',
    ).not.toContain('需先换存活主战');

    // Case 2: Fainted active ally + attemptsRemaining === 0 + conditionMet === false
    const faintedAndExhaustedUnmetVm: UiViewModel = {
      ...faintedAndExhaustedMetVm,
      battle: {
        ...faintedAndExhaustedMetVm.battle!,
        binding: {
          ...faintedAndExhaustedMetVm.battle!.binding!,
          conditionMet: false,
        },
      },
    };
    hud.update(faintedAndExhaustedUnmetVm, { isPreview: false });

    expect(pactBtn.disabled).toBe(true);
    expect(pactBtn.textContent).toBe('[P] 结契次数耗尽');
    expect(pactBtn.title).toContain('次数已耗尽');
    expect(pactBtn.title).not.toContain('主战已倒下');
    expect(pactSlot.title).toBe(pactBtn.title);

    // Case 3: Fainted active ally + attemptsRemaining > 0 + conditionMet === true (preserves switch-first copy)
    const faintedWithAttemptsVm: UiViewModel = {
      ...faintedAndExhaustedMetVm,
      battle: {
        ...faintedAndExhaustedMetVm.battle!,
        binding: {
          ...faintedAndExhaustedMetVm.battle!.binding!,
          conditionMet: true,
          attemptsRemaining: 2,
        },
      },
    };
    hud.update(faintedWithAttemptsVm, { isPreview: false });

    expect(pactBtn.disabled).toBe(true);
    expect(pactBtn.textContent).toBe('[P] 需先换阵');
    expect(pactBtn.title).toContain('主战已倒下');
    expect(pactBtn.title).toContain('切换存活夜兽后再结契');
    expect(pactSlot.title).toBe(pactBtn.title);
    expect(condPill.textContent).toContain('需先换存活主战');

    // Case 4: Zero forbidden terms in modified UI sources
    for (const rel of ['src/ui/codexModal.ts', 'src/ui/styles.css', 'src/ui/hud.ts'] as const) {
      const src = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
      expect(findForbiddenTerm(src), `${rel} must contain zero forbidden terms`).toBeNull();
    }

    hud.destroy();
  });
});
