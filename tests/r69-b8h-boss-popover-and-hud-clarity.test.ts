/**
 * R69-B8H — Push #27 Live 16781 R125 Top-1 / Top-4 / Top-5 Closure
 *
 * Covers:
 * 1. Top-1 [P1] (`09b-boss-target-popover`, 1280x720 & 1920x1080):
 *    - Preserves `@media (max-height: 780px)` `.nc-target-popover` `max-height: 132px` (`FOE_BACK_SLOTS` clearance)
 *      while compacting internal vertical cadence (`padding: 3px 8px 4px`, `gap: 2px`, head/stats/intent/badge/boss
 *      `line-height: 1.15`) so `✦ 镇守阶段` first line clears the 130px fold cleanly without occlusion.
 *    - Places a zero-occlusion, zero-FSL top-bar inline overflow cue (`.nc-target-pop-scroll-cue`, `↓ 下滑更多`)
 *      in `.nc-target-pop-head` + `.nc-target-popover--overflow` dashed amber bottom border (zero negative `bottom`,
 *      zero `scrollHeight` shift during scroll via `.nc-target-pop-scroll-cue--reached`), synced on rAF, passive scroll,
 *      and `window.resize` with deduplicated DOM writes, `destroyed`/`completedSync` guards, and NaN/hostile-getter safety.
 * 2. Top-4 [P3] (`09-boss-battle`, 1280x720):
 *    - Marks `.nc-slot-status-row--crowded` when a living battle party slot displays >= 4 status/charge/switch/EOT badges,
 *      splitting `slot.chargeText` into `.nc-charge-prefix` (`充`) + `.nc-charge-ext` (`能 `) + `.nc-charge-val` (`N/M`)
 *      so `chargeText.textContent` stays verbatim `充能 N/M` (`r51` parity) while `@media (max-height: 780px)` collapses
 *      `.nc-charge-ext` to `sr-only` (`充4/4`) to recover ~18-22px right-edge safety buffer.
 * 3. Top-5 [P3] (`09-boss-battle`, 1280x720 & 1920x1080):
 *    - Applies `.nc-hp-text--low` (`#F59A8B`, >= 7.0:1 Normal / >= 5.8:1 P/D/T CVD on `#192238`, `font-weight: 700`)
 *      on critical HP (`<= 30%`, `12/90 · 危`) and `.nc-hp-text--fainted` on `0 HP` (`已退场`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel, UnitView } from '../src/ui/viewModel';

type Listener = (ev?: Record<string, unknown>) => void;

class FakeEl {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public title = '';
  public type = '';
  public readonly listenerOpts = new Map<string, Array<{ fn: Listener; opts: unknown }>>();
  public hiddenWrites = 0;
  private _hidden = false;
  public get hidden(): boolean {
    return this._hidden;
  }
  public set hidden(v: boolean) {
    this.hiddenWrites += 1;
    this._hidden = Boolean(v);
  }
  public disabled = false;
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollLeft = 0;
  public scrollHeight = 120;
  public clientHeight = 120;
  public scrollWidth = 120;
  public clientWidth = 120;
  public isConnected = true;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public parentElement: FakeEl | null = null;
  public readonly attributes = new Map<string, string>();
  public readonly listeners = new Map<string, Set<Listener>>();
  private _text = '';
  public readonly classList = {
    add: (...names: string[]) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const n of names) if (n) s.add(n);
      this.className = Array.from(s).join(' ');
    },
    remove: (...names: string[]) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const n of names) s.delete(n);
      this.className = Array.from(s).join(' ');
    },
    toggle: (name: string, force?: boolean) => {
      const s = new Set(this.className.split(/\s+/).filter(Boolean));
      const next = force ?? !s.has(name);
      if (next) s.add(name);
      else s.delete(name);
      this.className = Array.from(s).join(' ');
      return next;
    },
    contains: (name: string) => this.className.split(/\s+/).includes(name),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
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
    }
    this.children.length = 0;
  }

  get firstChild(): FakeEl | null {
    return this.children[0] ?? null;
  }

  appendChild(child: FakeEl): FakeEl {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child: FakeEl, ref: FakeEl | null): FakeEl {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.parentElement = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, child);
    else this.children.push(child);
    return child;
  }

  removeChild(child: FakeEl): FakeEl {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
    child.parentElement = null;
    return child;
  }

  replaceChildren(...nodes: FakeEl[]): void {
    this._text = '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }

  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }

  addEventListener(type: string, fn: Listener, opts?: unknown): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
    let arr = this.listenerOpts.get(type);
    if (!arr) {
      arr = [];
      this.listenerOpts.set(type, arr);
    }
    arr.push({ fn, opts });
  }

  removeEventListener(type: string, fn: Listener, opts?: unknown): void {
    const arr = this.listenerOpts.get(type);
    if (arr) {
      const targetCap = Boolean(opts);
      const idx = arr.findIndex((entry) => entry.fn === fn && Boolean(entry.opts) === targetCap);
      if (idx >= 0) {
        arr.splice(idx, 1);
        if (!arr.some((entry) => entry.fn === fn)) {
          this.listeners.get(type)?.delete(fn);
        }
        return;
      }
      // Mirror m5 FakeEl capture-coercion mismatch semantics: mismatched 3rd arg fails to remove!
      return;
    }
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(type: string, ev: Record<string, unknown> = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn({
        type,
        target: this,
        currentTarget: this,
        preventDefault: () => {},
        stopPropagation: () => {},
        ...ev,
      });
    }
  }

  click(): void {
    this.dispatchEvent('click');
  }

  focus(): void {
    // no-op
  }

  blur(): void {
    // no-op
  }

  contains(other: unknown): boolean {
    let cur = other as FakeEl | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  closest(selector: string): FakeEl | null {
    let cur: FakeEl | null = this;
    while (cur) {
      if (selector === '[hidden]' && cur.hidden) return cur;
      if (selector.startsWith('.') && cur.classList.contains(selector.slice(1))) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  getBoundingClientRect(): DOMRect {
    return {
      left: 0,
      top: 0,
      right: 120,
      bottom: 40,
      width: 120,
      height: 40,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    };
  }

  getContext(): CanvasRenderingContext2D | null {
    return {
      save: () => {},
      restore: () => {},
      clearRect: () => {},
      fillRect: () => {},
      strokeRect: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      ellipse: () => {},
      rect: () => {},
      fill: () => {},
      stroke: () => {},
      clip: () => {},
      translate: () => {},
      scale: () => {},
      rotate: () => {},
      setTransform: () => {},
      drawImage: () => {},
      fillText: () => {},
      strokeText: () => {},
      measureText: (t: string) => ({ width: t.length * 8 } as TextMetrics),
      createLinearGradient: () => ({ addColorStop: () => {} } as unknown as CanvasGradient),
      createRadialGradient: () => ({ addColorStop: () => {} } as unknown as CanvasGradient),
      setLineDash: () => {},
    } as unknown as CanvasRenderingContext2D;
  }

  findByClass(cls: string): FakeEl | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }

  findAllByClass(cls: string, out: FakeEl[] = []): FakeEl[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const c of this.children) c.findAllByClass(cls, out);
    return out;
  }
}

interface FakeDomEnv {
  readonly host: FakeEl;
  readonly flushRafs: () => number;
  readonly pendingRafCount: () => number;
  readonly dispatchWindowEvent: (type: string) => void;
  readonly cleanup: () => void;
}

function installFakeDom(): FakeDomEnv {
  const host = new FakeEl('div');
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;

  const docListeners = new Map<string, Set<Listener>>();
  const winListeners = new Map<string, Set<Listener>>();
  const rafQueue = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;

  const raf = (cb: FrameRequestCallback): number => {
    const id = nextRafId;
    nextRafId += 1;
    rafQueue.set(id, cb);
    return id;
  };
  const caf = (id: number): void => {
    rafQueue.delete(id);
  };

  const doc = {
    body: host,
    activeElement: null as FakeEl | null,
    createElement: (tag: string) => new FakeEl(tag),
    addEventListener: (type: string, fn: Listener) => {
      let s = docListeners.get(type);
      if (!s) {
        s = new Set();
        docListeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      docListeners.get(type)?.delete(fn);
    },
    querySelectorAll: () => [],
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    requestAnimationFrame: raf,
    cancelAnimationFrame: caf,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    addEventListener: (type: string, fn: Listener) => {
      let s = winListeners.get(type);
      if (!s) {
        s = new Set();
        winListeners.set(type, s);
      }
      s.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      winListeners.get(type)?.delete(fn);
    },
  };

  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).requestAnimationFrame = raf;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = caf;

  return {
    host,
    flushRafs(): number {
      const entries = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of entries) cb(16);
      return entries.length;
    },
    pendingRafCount(): number {
      return rafQueue.size;
    },
    dispatchWindowEvent(type: string): void {
      const set = winListeners.get(type);
      if (!set) return;
      for (const fn of Array.from(set)) fn({ type });
    },
    cleanup(): void {
      rafQueue.clear();
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
      if (prevRaf === undefined) delete (globalThis as Record<string, unknown>).requestAnimationFrame;
      else (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
      if (prevCaf === undefined) delete (globalThis as Record<string, unknown>).cancelAnimationFrame;
      else (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCaf;
    },
  };
}

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlocks(css: string, headerRe: RegExp): Array<{ readonly body: string }> {
  const results: Array<{ readonly body: string }> = [];
  const re = new RegExp(headerRe.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const startBrace = css.indexOf('{', m.index + m[0].length);
    if (startBrace < 0) continue;
    let depth = 0;
    let endBrace = -1;
    for (let i = startBrace; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          endBrace = i;
          break;
        }
      }
    }
    if (endBrace > startBrace) {
      results.push({ body: css.slice(startBrace + 1, endBrace) });
    }
  }
  return results;
}

function parseHexRgb(hex: string): readonly [number, number, number] {
  const h = hex.replace('#', '');
  return [
    Number.parseInt(h.slice(0, 2), 16),
    Number.parseInt(h.slice(2, 4), 16),
    Number.parseInt(h.slice(4, 6), 16),
  ];
}

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function relLum(rgb: readonly [number, number, number]): number {
  return 0.2126 * srgbToLinear(rgb[0]) + 0.7152 * srgbToLinear(rgb[1]) + 0.0722 * srgbToLinear(rgb[2]);
}

function contrastRatio(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const l1 = relLum(a);
  const l2 = relLum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const MACHADO_MATRICES: Record<string, readonly [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]]> = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
};

function simulateCvd(
  rgb: readonly [number, number, number],
  kind: 'protanopia' | 'deuteranopia' | 'tritanopia',
): readonly [number, number, number] {
  const m = MACHADO_MATRICES[kind]!;
  const clamp255 = (x: number): number => Math.max(0, Math.min(255, Math.round(x)));
  return [
    clamp255(m[0][0] * rgb[0] + m[0][1] * rgb[1] + m[0][2] * rgb[2]),
    clamp255(m[1][0] * rgb[0] + m[1][1] * rgb[1] + m[1][2] * rgb[2]),
    clamp255(m[2][0] * rgb[0] + m[2][1] * rgb[1] + m[2][2] * rgb[2]),
  ];
}

let activeEnv: FakeDomEnv | null = null;
afterEach(() => {
  activeEnv?.cleanup();
  activeEnv = null;
});

describe('[R69-B8H] Push #27 Live 16781 R125 Top-1 / Top-4 / Top-5 Closure', () => {
  it('1. [Top-1][P1]: preserves <=132px 720p clearance with compact vertical cadence, zero-occlusion top-bar overflow cue + dashed bottom edge, passive scroll, resize sync, and write dedup', () => {
    const css = stripCssComments(readWorkspaceFile('src/ui/styles.css'));
    const body780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    const mh780 = /\.nc-target-popover\s*\{[^}]*max-height:\s*(\d+)px[^}]*padding:\s*3px\s+8px\s+4px[^}]*gap:\s*2px/s.exec(
      body780,
    );
    expect(mh780, '720p .nc-target-popover must keep <=132px max-height with tight 3px 8px 4px / 2px cadence').not.toBeNull();
    expect(Number(mh780![1])).toBeLessThanOrEqual(132);
    expect(body780).toMatch(/\.nc-target-pop-head\s*\{[^}]*padding-bottom:\s*2px[^}]*line-height:\s*1\.15/s);
    expect(body780).toMatch(/\.nc-target-pop-stats\s*\{[^}]*padding:\s*1px\s+6px[^}]*line-height:\s*1\.15/s);
    expect(body780).toMatch(/\.nc-target-pop-intent\s*\{[^}]*padding:\s*2px\s+6px[^}]*line-height:\s*1\.15/s);
    expect(body780).toMatch(/\.nc-target-pop-boss\s*\{[^}]*padding:\s*2px\s+5px[^}]*line-height:\s*1\.15/s);

    // Zero negative bottom / zero sticky overlay masking Boss stage text ([R127-B8H P1-1/P1-2])
    const cueRuleMatch = /\.nc-target-pop-scroll-cue\s*\{([^}]*)\}/.exec(css);
    expect(cueRuleMatch, 'Missing .nc-target-pop-scroll-cue rule').not.toBeNull();
    expect(cueRuleMatch![1]).toMatch(/pointer-events:\s*none/);
    expect(cueRuleMatch![1]).not.toMatch(/position:\s*sticky/);
    expect(cueRuleMatch![1]).not.toMatch(/bottom:\s*-/);
    expect(body780).not.toMatch(/\.nc-target-pop-scroll-cue\s*\{[^}]*bottom:\s*-/s);
    expect(css).toMatch(/\.nc-target-pop-scroll-cue--reached\s*\{[^}]*visibility:\s*hidden/s);
    expect(css).toMatch(/\.nc-target-popover--overflow\s*\{[^}]*border-bottom-style:\s*dashed/s);

    activeEnv = installFakeDom();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(snap);

      const targetPop = activeEnv.host.findByClass('nc-target-popover')!;
      const targetPopHead = targetPop.findByClass('nc-target-pop-head')!;
      const scrollCue = targetPopHead.findByClass('nc-target-pop-scroll-cue');
      expect(scrollCue, 'Top-bar .nc-target-pop-scroll-cue must live inside .nc-target-pop-head').not.toBeNull();
      expect(scrollCue!.hidden).toBe(true);
      expect(scrollCue!.textContent).toContain('下滑更多');

      // Verify passive scroll listener registration ([R127-B8H P2-1])
      const scrollEntries = targetPop.listenerOpts.get('scroll') ?? [];
      expect(scrollEntries.length).toBe(1);
      expect((scrollEntries[0]!.opts as { passive?: boolean } | undefined)?.passive).toBe(true);

      // Simulate 720p Boss popover overflow (230px scrollHeight inside 130px clientHeight = 132px - 2px border)
      targetPop.scrollHeight = 230;
      targetPop.clientHeight = 130;
      targetPop.scrollTop = 0;

      // Track zero synchronous scrollHeight/clientHeight read inside click handler before rAF!
      const targetBtn = activeEnv.host.findByClass('nc-target-inspect-btn')!;
      targetBtn.click();
      expect(targetPop.hidden).toBe(false);
      // Before rAF fires, cue stays hidden (deferred via rAF for 0 Write->Read FSL)
      expect(scrollCue!.hidden).toBe(true);
      expect(activeEnv.pendingRafCount()).toBeGreaterThan(0);

      // Flush rAF -> cue activates because 230 - 0 - 130 = 100 > 6
      activeEnv.flushRafs();
      expect(scrollCue!.hidden, 'Overflowing target popover must reveal top-bar scroll cue').toBe(false);
      expect(scrollCue!.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(false);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(true);

      // Redundant steady scroll near top must NOT write scrollCue.hidden repeatedly (write dedup)
      const writesBeforeSteadyScroll = scrollCue!.hiddenWrites;
      targetPop.scrollTop = 12;
      targetPop.dispatchEvent('scroll');
      targetPop.scrollTop = 24;
      targetPop.dispatchEvent('scroll');
      expect(scrollCue!.hiddenWrites).toBe(writesBeforeSteadyScroll);

      // Scroll to bottom -> removes --overflow & sets --reached WITHOUT toggling hidden (0.0px scrollHeight shift!)
      targetPop.scrollTop = 98;
      targetPop.dispatchEvent('scroll');
      expect(scrollCue!.hidden, 'Scrolling to bottom keeps layout box stable (zero scrollHeight oscillation)').toBe(false);
      expect(scrollCue!.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(true);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(false);

      // Scroll back up -> cue and dashed bottom border re-activate
      targetPop.scrollTop = 10;
      targetPop.dispatchEvent('scroll');
      expect(scrollCue!.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(false);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(true);

      // Window resize 720p -> 1080p (clientHeight 130 -> 240, no longer overflowing) clears cue via resize rAF!
      targetPop.clientHeight = 240;
      targetPop.scrollTop = 0;
      activeEnv.dispatchWindowEvent('resize');
      activeEnv.flushRafs();
      expect(scrollCue!.hidden, 'Resizing to non-overflowing viewport must hide scroll cue').toBe(true);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(false);

      // Window resize back 1080p -> 720p (clientHeight 240 -> 130) restores cue via resize rAF!
      targetPop.clientHeight = 130;
      activeEnv.dispatchWindowEvent('resize');
      activeEnv.flushRafs();
      expect(scrollCue!.hidden, 'Resizing back to overflowing 720p viewport must restore scroll cue').toBe(false);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(true);

      // Hostile/NaN scrollHeight getter fails closed (hides cue without throwing)
      targetPop.scrollHeight = Number.NaN;
      expect(() => targetPop.dispatchEvent('scroll')).not.toThrow();
      expect(scrollCue!.hidden).toBe(true);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(false);

      // Closing popover hides cue, clears overflow class, and cancels pending rAFs
      targetPop.scrollHeight = 230;
      targetPop.scrollTop = 0;
      targetBtn.click(); // toggle close
      expect(targetPop.hidden).toBe(true);
      expect(scrollCue!.hidden).toBe(true);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(false);
    } finally {
      hud.destroy();
    }
    const targetPopAfterDestroy = activeEnv.host.findByClass('nc-target-popover');
    if (targetPopAfterDestroy) {
      expect(targetPopAfterDestroy.listeners.get('scroll')?.size ?? 0).toBe(0);
    }
  });

  it('2. [Top-4][P3]: marks >=4-badge battle party slot as .nc-slot-status-row--crowded with sr-only .nc-charge-ext at <=780px while keeping verbatim chargeText "充能 N/M"', () => {
    const css = stripCssComments(readWorkspaceFile('src/ui/styles.css'));
    const body780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/)
      .map((b) => b.body)
      .join('\n');
    expect(body780, '720p must visually collapse .nc-charge-ext inside crowded battle status row to render 充4/4').toMatch(
      /\.nc-hud--battle\s+\.nc-slot-status-row--crowded\s+\.nc-charge-ext\s*\{[^}]*width:\s*1px[^}]*clip:\s*rect\(0,\s*0,\s*0,\s*0\)/s,
    );

    activeEnv = installFakeDom();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      const crowdedParty: readonly UnitView[] = snap.party.map((u, i) =>
        i === 0
          ? {
              ...u,
              hp: 60,
              maxHp: 90,
              charge: 4,
              maxCharge: 4,
              eotWarning: {
                corrodeDamage: 4,
                echoDamage: 0,
                totalDamage: 4,
                netHpDamage: 4,
                lethalRisk: false,
                badgeLabel: '末-4',
                tooltip: '回合末侵蚀 -4',
              },
              statuses: [
                { id: 'corrode', label: '侵蚀', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' },
                { id: 'ember', label: '残薪', shortLabel: '烬', stacks: 2, duration: 2, tone: 'ember' },
              ],
            }
          : i === 1
            ? {
                ...u,
                hp: 80,
                maxHp: 90,
                charge: 1,
                maxCharge: 4,
                eotWarning: undefined,
                statuses: [],
              }
            : {
                ...u,
                hp: 0,
                maxHp: 90,
                charge: 0,
                maxCharge: 4,
                eotWarning: undefined,
                statuses: [],
              },
      );
      const vm: UiViewModel = {
        ...snap,
        party: crowdedParty,
      };
      hud.update(vm);

      const statusRows = activeEnv.host.findAllByClass('nc-slot-status-row');
      expect(statusRows.length).toBeGreaterThanOrEqual(3);
      // Slot 0 has charge + eot + corrode + ember = 4 visible badges -> crowded!
      expect(statusRows[0]!.classList.contains('nc-slot-status-row--crowded')).toBe(true);
      const chargeExt0 = statusRows[0]!.findByClass('nc-charge-ext');
      expect(chargeExt0, 'chargeText must split .nc-charge-ext ("能 ") for 720p crowded compaction').not.toBeNull();
      expect(chargeExt0!.textContent).toBe('能 ');
      // Verbatim textContent preserves r51 contract ("充能 4/4")
      expect(statusRows[0]!.textContent).toContain('充能 4/4');

      // Slot 1 has only 1 badge (charge) -> NOT crowded, verbatim "充能 1/4"
      expect(statusRows[1]!.classList.contains('nc-slot-status-row--crowded')).toBe(false);
      expect(statusRows[1]!.textContent).toContain('充能 1/4');

      // Slot 2 is fainted -> NOT crowded
      expect(statusRows[2]!.classList.contains('nc-slot-status-row--crowded')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('3. [Top-5][P3]: highlights critical HP (<=30%, "· 危") with WCAG AA/AAA + CVD-safe .nc-hp-text--low (#F59A8B) and distinguishes fainted HP (.nc-hp-text--fainted)', () => {
    const css = stripCssComments(readWorkspaceFile('src/ui/styles.css'));
    const lowMatch = /\.nc-hp-text--low\s*\{([^}]*)\}/.exec(css);
    expect(lowMatch, 'Missing .nc-hp-text--low rule in styles.css').not.toBeNull();
    const colorMatch = /color:\s*(#[0-9a-fA-F]{6})/.exec(lowMatch![1]!);
    expect(colorMatch, '.nc-hp-text--low must specify explicit high-contrast coral-amber hex').not.toBeNull();
    expect(lowMatch![1]).toMatch(/font-weight:\s*700/);
    expect(css).toMatch(/\.nc-hp-text--fainted\s*\{[^}]*color:\s*var\(--nc-text-muted\)/);

    const fg = parseHexRgb(colorMatch![1]!);
    const bgPanel = parseHexRgb('#192238');
    expect(contrastRatio(fg, bgPanel), 'Normal contrast >= 6.0:1').toBeGreaterThanOrEqual(6.0);
    for (const kind of ['protanopia', 'deuteranopia', 'tritanopia'] as const) {
      expect(
        contrastRatio(simulateCvd(fg, kind), simulateCvd(bgPanel, kind)),
        `${kind} CVD contrast >= 5.0:1`,
      ).toBeGreaterThanOrEqual(5.0);
    }

    activeEnv = installFakeDom();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      const vm: UiViewModel = {
        ...snap,
        party: snap.party.map((u, i) =>
          i === 0
            ? { ...u, hp: 12, maxHp: 90 }
            : i === 1
              ? { ...u, hp: 70, maxHp: 90 }
              : { ...u, hp: 0, maxHp: 90 },
        ),
      };
      hud.update(vm);
      const hpTexts = activeEnv.host.findAllByClass('nc-hp-text');
      expect(hpTexts[0]!.textContent).toBe('12/90 · 危');
      expect(hpTexts[0]!.classList.contains('nc-hp-text--low')).toBe(true);
      expect(hpTexts[1]!.textContent).toBe('70/90');
      expect(hpTexts[1]!.classList.contains('nc-hp-text--low')).toBe(false);
      expect(hpTexts[1]!.classList.contains('nc-hp-text--fainted')).toBe(false);
      expect(hpTexts[2]!.textContent).toBe('0/90 · 已退场');
      expect(hpTexts[2]!.classList.contains('nc-hp-text--fainted')).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('4. Hard redlines across all R69-B8H modified files (zero forbidden terms, >=12px, zero pure black/white, balanced braces)', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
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
    expect(css.indexOf('@media (max-height: 660px)')).toBeGreaterThan(
      css.lastIndexOf('@media (max-height: 780px)'),
    );

    for (const rel of ['src/ui/hud.ts', 'src/ui/styles.css'] as const) {
      const src = readWorkspaceFile(rel);
      const cleaned = rel.endsWith('.css') ? stripCssComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      expect(cleaned, `Forbidden ★ in ${rel}`).not.toContain('★');
      if (rel.endsWith('.ts')) {
        expect(src).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
        expect(src).not.toMatch(/\.innerHTML\b/);
        expect(src).not.toMatch(/\bMath\.random\b/);
      }
    }
  });
});
