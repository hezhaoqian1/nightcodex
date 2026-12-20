import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import {
  drawBossEntranceWarning,
  drawBossHudBar,
  formatInterruptInstruction,
  prewarmBossStageGraphics,
} from '../src/render/bossStage';
import type { BossStageHudView } from '../src/render/bossStage';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountEliteTrialModal } from '../src/ui/eliteTrialModal';
import type { EliteTrialModalView } from '../src/ui/eliteTrialModal';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type { ShrineOfferView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Isolated Fake DOM Harness (0 global leakage)
// =============================================================================

type Listener = (event: Record<string, unknown>) => void;

class FakeClassList {
  private readonly tokens = new Set<string>();
  constructor(private readonly owner: FakeElement) {}
  setFromString(raw: string): void {
    this.tokens.clear();
    for (const t of raw.split(/\s+/)) {
      if (t) this.tokens.add(t);
    }
  }
  toString(): string {
    return Array.from(this.tokens).join(' ');
  }
  add(...names: string[]): void {
    for (const n of names) if (n) this.tokens.add(n);
    this.owner._syncClassName();
  }
  remove(...names: string[]): void {
    for (const n of names) this.tokens.delete(n);
    this.owner._syncClassName();
  }
  toggle(name: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.tokens.has(name)) {
        this.tokens.delete(name);
        this.owner._syncClassName();
        return false;
      }
      this.tokens.add(name);
      this.owner._syncClassName();
      return true;
    }
    if (force) this.tokens.add(name);
    else this.tokens.delete(name);
    this.owner._syncClassName();
    return force;
  }
  contains(name: string): boolean {
    return this.tokens.has(name);
  }
}

class FakeElement {
  readonly tagName: string;
  id = '';
  hidden = false;
  disabled = false;
  tabIndex = 0;
  type = '';
  title = '';
  value = '';
  width = 0;
  height = 0;
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  parentNode: FakeElement | null = null;
  parentElement: FakeElement | null = null;
  children: FakeElement[] = [];
  dataset: Record<string, string> = {};
  style: Record<string, string | ((k: string, v: string) => void)> & {
    setProperty(k: string, v: string): void;
  } = {
    setProperty(k: string, v: string): void {
      this[k] = v;
    },
  };
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Set<Listener>>();
  readonly classList: FakeClassList;
  private _className = '';
  private _text = '';

  constructor(
    tag: string,
    private readonly hooks?: { onDomWrite?: (el: FakeElement, op: string) => void },
  ) {
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList(this);
  }

  get className(): string {
    return this._className;
  }
  set className(val: string) {
    this._className = String(val ?? '');
    this.classList.setFromString(this._className);
  }
  _syncClassName(): void {
    this._className = this.classList.toString();
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(val: string | null) {
    this._text = val == null ? '' : String(val);
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children = [];
  }

  get childNodes(): FakeElement[] {
    return this.children;
  }
  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  get lastChild(): FakeElement | null {
    return this.children[this.children.length - 1] ?? null;
  }

  appendChild<T extends FakeElement>(child: T): T {
    this.hooks?.onDomWrite?.(this, 'appendChild');
    if (child.tagName === '#DOCUMENT-FRAGMENT') {
      const moved = [...child.children];
      child.children = [];
      for (const m of moved) {
        this.appendChild(m);
      }
      return child;
    }
    if (child.parentNode) child.remove();
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  insertBefore<T extends FakeElement>(child: T, ref: FakeElement | null): T {
    if (ref === null) return this.appendChild(child);
    if (child.tagName === '#DOCUMENT-FRAGMENT') {
      const moved = [...child.children];
      child.children = [];
      for (const m of moved) {
        this.insertBefore(m, ref);
      }
      return child;
    }
    if (child.parentNode) child.remove();
    const idx = this.children.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    child.parentElement = this;
    this.children.splice(idx, 0, child);
    return child;
  }

  removeChild<T extends FakeElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
    }
    return child;
  }

  replaceChildren(...nodes: Array<FakeElement | string>): void {
    this.hooks?.onDomWrite?.(this, 'replaceChildren');
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children = [];
    this._text = '';
    for (const n of nodes) {
      if (typeof n === 'string') this._text += n;
      else this.appendChild(n);
    }
  }

  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  setAttribute(k: string, v: string): void {
    const str = String(v);
    this.attributes.set(k, str);
    if (k === 'class') this.className = str;
    if (k === 'id') this.id = str;
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = str;
    }
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  hasAttribute(k: string): boolean {
    return this.attributes.has(k);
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
    const payload = { target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...ev };
    for (const fn of [...set]) {
      fn(payload);
    }
  }
  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }
  focus(): void {}
  blur(): void {}
  scrollIntoView(): void {}
  getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 120,
      bottom: 40,
      width: 120,
      height: 40,
      toJSON: () => ({}),
    };
  }
  getContext(): CanvasRenderingContext2D {
    const grad = { addColorStop() {} };
    return {
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      fill() {},
      stroke() {},
      clip() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      fillText() {},
      strokeText() {},
      translate() {},
      scale() {},
      rotate() {},
      setTransform() {},
      resetTransform() {},
      drawImage() {},
      setLineDash() {},
      getLineDash: () => [],
      createLinearGradient: () => grad,
      createRadialGradient: () => grad,
      measureText: (txt: string) => ({ width: txt.length * 8 }),
      globalAlpha: 1,
      fillStyle: '#0E1422',
      strokeStyle: '#0E1422',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      canvas: this,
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
    for (const c of this.children) {
      c.findAllByClass(cls, out);
    }
    return out;
  }
  querySelector(sel: string): FakeElement | null {
    const clean = sel.trim().replace(/^\./, '');
    return this.findByClass(clean);
  }
  querySelectorAll(sel: string): FakeElement[] {
    const clean = sel.trim();
    if (clean.startsWith('.')) return this.findAllByClass(clean.slice(1));
    const upper = clean.toUpperCase();
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      if (node.tagName === upper) out.push(node);
      for (const c of node.children) walk(c);
    };
    walk(this);
    return out;
  }
}

interface FakeDomEnv {
  host: FakeElement;
  createdCanvases: FakeElement[];
  hooks: { onDomWrite?: (el: FakeElement, op: string) => void };
  flushAllRafs(): void;
  dispatchKeyDown(key: string, code: string): void;
  restore(): void;
}

let activeEnv: FakeDomEnv | null = null;

function installFakeDom(): FakeDomEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevCaf = (globalThis as Record<string, unknown>).cancelAnimationFrame;

  const hooks: { onDomWrite?: (el: FakeElement, op: string) => void } = {};
  const createdCanvases: FakeElement[] = [];
  const host = new FakeElement('div', hooks);
  const body = new FakeElement('body', hooks);
  body.appendChild(host);

  const windowListeners = new Map<string, Set<Listener>>();
  const documentListeners = new Map<string, Set<Listener>>();
  const rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
  let nextRafId = 1;

  const fakeDoc = {
    body,
    documentElement: body,
    activeElement: body,
    createElement: (tag: string) => {
      const el = new FakeElement(tag, hooks);
      if (tag.toLowerCase() === 'canvas') {
        createdCanvases.push(el);
      }
      return el;
    },
    createDocumentFragment: () => new FakeElement('#document-fragment', hooks),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: (type: string, fn: Listener) => {
      let set = documentListeners.get(type);
      if (!set) {
        set = new Set();
        documentListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      documentListeners.get(type)?.delete(fn);
    },
  };

  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    document: fakeDoc,
    matchMedia: () => ({ matches: false }),
    addEventListener: (type: string, fn: Listener) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: Listener) => {
      windowListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      const idx = rafQueue.findIndex((item) => item.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    },
  };

  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).requestAnimationFrame = fakeWin.requestAnimationFrame;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = fakeWin.cancelAnimationFrame;

  const env: FakeDomEnv = {
    host,
    createdCanvases,
    hooks,
    flushAllRafs() {
      let guard = 0;
      while (rafQueue.length > 0 && guard < 120) {
        guard += 1;
        const batch = rafQueue.splice(0, rafQueue.length);
        for (const item of batch) {
          item.cb(guard * 16.6);
        }
      }
    },
    dispatchKeyDown(key: string, code: string) {
      const evt = {
        type: 'keydown',
        key,
        code,
        repeat: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: body,
        preventDefault() {},
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      for (const fn of [...(windowListeners.get('keydown') ?? [])]) {
        fn(evt);
      }
    },
    restore() {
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
  activeEnv = env;
  return env;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// CSS & Contrast Helpers
// =============================================================================

const REPO_ROOT = resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return readFileSync(resolve(REPO_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlocks(css: string, headerRe: RegExp): string[] {
  const results: string[] = [];
  const re = new RegExp(headerRe.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    const braceStart = css.indexOf('{', m.index + m[0].length);
    if (braceStart < 0) break;
    let depth = 0;
    let end = -1;
    for (let i = braceStart; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    if (end > braceStart) results.push(css.slice(braceStart + 1, end));
  }
  return results;
}

function normalizeSel(sel: string): string {
  return sel.replace(/\s+/g, ' ').trim();
}

function extractExactRuleBlocks(cssText: string, exactSelector: string): string[] {
  const wanted = normalizeSel(exactSelector);
  const out: string[] = [];
  let i = 0;
  while (i < cssText.length) {
    const open = cssText.indexOf('{', i);
    if (open < 0) break;
    let depth = 1;
    let j = open + 1;
    while (j < cssText.length && depth > 0) {
      if (cssText[j] === '{') depth += 1;
      else if (cssText[j] === '}') depth -= 1;
      j += 1;
    }
    const header = cssText.slice(i, open).trim();
    const body = cssText.slice(open + 1, j - 1);
    if (header.startsWith('@')) {
      out.push(...extractExactRuleBlocks(body, exactSelector));
    } else {
      const sels = header.split(',').map(normalizeSel);
      if (sels.includes(wanted)) out.push(body);
    }
    i = j;
  }
  return out;
}

type Rgb = readonly [number, number, number];
function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}
function overRgb(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}
function srgbToLin(c: number): number {
  const s = Math.max(0, Math.min(255, c)) / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}
function relLum(rgb: Rgb): number {
  return 0.2126 * srgbToLin(rgb[0]) + 0.7152 * srgbToLin(rgb[1]) + 0.0722 * srgbToLin(rgb[2]);
}
function contrastRatioRgb(a: Rgb, b: Rgb): number {
  const la = relLum(a);
  const lb = relLum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// =============================================================================
// 1. Core [R157-3][P1]: codexModal open() mid-render rollback zeroes all canvases
// =============================================================================

describe('Push #54 [Core R157-3][P1]: codexModal open() rollback zeroes & releases all cached/detail canvases (0 GPU pixel leak)', () => {
  it('reclaims 100% of cardCacheBySpecies & detailCanvases backing stores immediately when open() throws mid-render from closed state', () => {
    vi.useFakeTimers();
    const env = installFakeDom();
    const codexA = createPreviewViewModelSource('battle').getSnapshot().codex;
    const codexB = {
      ...codexA,
      discoveredCount: codexA.discoveredCount + 1,
      globalBonusSummary: `${codexA.globalBonusSummary} · 变阵`,
    };
    const modal = mountCodexModal(env.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    try {
      // Warm open -> hydrate -> close (holds cached non-zero canvases behind idle release timer)
      modal.open(codexA);
      env.flushAllRafs();
      const nonZeroWhileOpen = env.createdCanvases.filter((c) => c.width > 0 || c.height > 0);
      expect(nonZeroWhileOpen.length).toBeGreaterThan(20);
      modal.close();

      // Re-open with changed codexB and force a mid-render DOM write throw
      let armed = true;
      let sawReplace = false;
      env.hooks.onDomWrite = (el, op) => {
        if (armed && op === 'replaceChildren' && el.classList.contains('nc-codex-sections')) {
          sawReplace = true;
        } else if (armed && sawReplace && op === 'appendChild' && el.classList.contains('nc-codex-grid')) {
          armed = false;
          throw new Error('simulated mid-render open throw');
        }
      };

      expect(() => modal.open(codexB)).toThrow('simulated mid-render open throw');
      env.hooks.onDomWrite = undefined;
      expect(modal.isOpen()).toBe(false);

      // Core [R157-3]: ZERO non-zero canvases may remain retained after rollback!
      const leakedCanvases = env.createdCanvases.filter((c) => c.width > 0 || c.height > 0);
      expect(leakedCanvases).toHaveLength(0);

      // Recovery: next open(codexA) cleanly rebuilds everything
      modal.open(codexA);
      env.flushAllRafs();
      expect(modal.isOpen()).toBe(true);
      expect(env.host.findAllByClass('nc-codex-card').length).toBeGreaterThanOrEqual(24);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. Core [R155-Play-4] / [R158-Play-2] & [R154-Play-1]: Battle outro cleanup & cross-battle [T] reset
// =============================================================================

describe('Push #54 [Core R155-Play-4 / R158-Play-2 & R154-Play-1]: HUD hides/disables empty battle action buttons on battle exit, marks outro state, and auto-closes pinned [T] across back-to-back battles', () => {
  it('[R155-Play-4 / R158-Play-2] hides & disables battleActions/skill buttons/pact/flee on battle exit and exposes nc-hud--battle-outro + data-battle-outro="true" during outro', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
      onCycleTarget: () => {},
    });
    try {
      const battleVm = createPreviewViewModelSource('battle').getSnapshot();
      const exploreVm: UiViewModel = {
        ...createPreviewViewModelSource('dungeon').getSnapshot(),
        phase: 'explore',
        battle: null,
      };
      const root = env.host.findByClass('nc-hud')!;
      const battleActions = env.host.findByClass('nc-battle-actions')!;
      const skillSlots = env.host.findAllByClass('nc-skill-slot');
      const skillBtns = env.host.findAllByClass('nc-battle-action-btn');
      const pactBtn = env.host.findByClass('nc-battle-action-btn--pact')!;
      const fleeBtn = env.host.findByClass('nc-battle-action-btn--flee')!;

      // Live battle: actions visible and populated
      hud.update(battleVm, { isPreview: false, inBattleOutro: false });
      expect(battleActions.hidden).toBe(false);
      expect(root.classList.contains('nc-hud--battle-outro')).toBe(false);
      expect(root.dataset.battleOutro).toBeUndefined();

      // Post-battle outro (phase=explore, battle=null, inBattleOutro=true):
      // NO empty enabled non-hidden skill buttons may remain!
      hud.update(exploreVm, { isPreview: false, inBattleOutro: true });
      expect(battleActions.hidden).toBe(true);
      for (const wrap of skillSlots) {
        expect(wrap.hidden).toBe(true);
      }
      for (const btn of skillBtns) {
        expect(btn.hidden).toBe(true);
        expect(btn.disabled).toBe(true);
      }
      expect(pactBtn.disabled).toBe(true);
      expect(fleeBtn.disabled).toBe(true);
      expect(root.classList.contains('nc-hud--battle-outro')).toBe(true);
      expect(root.dataset.battleOutro).toBe('true');

      // Outro finishes -> clears battle-outro marker
      hud.update(exploreVm, { isPreview: false, inBattleOutro: false });
      expect(root.classList.contains('nc-hud--battle-outro')).toBe(false);
      expect(root.dataset.battleOutro).toBeUndefined();

      // Next battle -> cleanly restores visible populated skill/pact/flee buttons
      hud.update(battleVm, { isPreview: false, inBattleOutro: false });
      expect(battleActions.hidden).toBe(false);
      expect(skillBtns[0]!.hidden).toBe(false);
      expect(skillBtns[0]!.textContent.length).toBeGreaterThan(0);
      expect(pactBtn.hidden).toBe(false);
      expect(fleeBtn.hidden).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('[R154-Play-1] purges stale hidden [T] DOM snapshot on battle exit (B1 -> explore -> B2) and refreshes cleanly on re-open', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    try {
      const battleA = createPreviewViewModelSource('battle').getSnapshot();
      const exploreVm: UiViewModel = {
        ...createPreviewViewModelSource('dungeon').getSnapshot(),
        phase: 'explore',
        battle: null,
      };
      const foeAName = '甲号旧敌兽';
      const battleAMarked: UiViewModel = {
        ...battleA,
        battle: {
          ...battleA.battle!,
          foes: battleA.battle!.foes.map((f, idx) => ({
            ...f,
            instanceId: `battle_a_foe_${idx}`,
            name: idx === 0 ? foeAName : `伴敌${idx}`,
          })),
          binding: {
            ...battleA.battle!.binding!,
            targetInstanceId: 'battle_a_foe_0',
            targetName: foeAName,
          },
        },
      };
      const targetPop = env.host.findByClass('nc-target-popover')!;

      // Battle 1: open [T], verify B1 foe snapshot is rendered
      hud.update(battleAMarked, { isPreview: false });
      env.dispatchKeyDown('t', 'KeyT');
      expect(targetPop.hidden).toBe(false);
      expect(targetPop.textContent).toContain(foeAName);

      // Battle 1 ends -> explore: [T] hides AND purges 100% of stale B1 DOM snapshot
      hud.update(exploreVm, { isPreview: false });
      expect(targetPop.hidden).toBe(true);
      expect(targetPop.textContent).not.toContain(foeAName);

      // Battle 2 starts without re-opening [T]: hidden DOM stays clean (0 B1 remnants across B2..B7)
      const battleB: UiViewModel = {
        ...battleA,
        battle: {
          ...battleA.battle!,
          turn: 1,
          foes: battleA.battle!.foes.map((f, idx) => ({
            ...f,
            instanceId: `battle_b_foe_${idx}`,
            name: `新敌兽${idx}`,
          })),
          binding: {
            ...battleA.battle!.binding!,
            targetInstanceId: 'battle_b_foe_0',
            targetName: '新敌兽0',
          },
        },
      };
      hud.update(battleB, { isPreview: false });
      expect(targetPop.hidden).toBe(true);
      expect(targetPop.textContent).not.toContain(foeAName);

      // Re-opening [T] in Battle 2 renders Battle 2's foe cleanly
      env.dispatchKeyDown('t', 'KeyT');
      expect(targetPop.hidden).toBe(false);
      expect(targetPop.textContent).toContain('新敌兽0');
      expect(targetPop.textContent).not.toContain(foeAName);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 3. Core [R155-Play-1]: Elite Trial low-HP / fainted party readiness warning
// =============================================================================

describe('Push #54 [Core R155-Play-1]: eliteTrialModal displays high-contrast low-HP / fainted party warning when retreat is locked', () => {
  function makeTrial(): EliteTrialModalView {
    return {
      eliteTrialId: 'trial_echo_1',
      floor: 2,
      kind: 'echo_duel',
      rewardKind: 'rare_relic',
      enemyPreviewNames: ['风鸣兽', '铁甲碑灵'],
    };
  }

  it('omits warning for healthy party, renders accurate fainted/low-HP warnings (updating signature cleanly), and fails closed on hostile party Proxies/sparse arrays', () => {
    const env = installFakeDom();
    const modal = mountEliteTrialModal(env.host as unknown as HTMLElement, {
      onChoose: () => {},
    });
    try {
      const trial = makeTrial();

      // 1. Healthy party (>45% HP, 0 fainted) -> no warning strip
      modal.update(trial, {
        party: [
          { name: '檐鸣兽', hp: 80, maxHp: 100 },
          { name: '苔蚀兽', hp: 70, maxHp: 100 },
          { name: '烛烬兽', hp: 60, maxHp: 100 },
        ],
      });
      expect(env.host.findByClass('nc-elite-trial-party-warning')).toBeNull();

      // 2. 1 fainted + 2 low-HP (<45%) -> warning strip renders with exact counts & retreat-locked caution
      modal.update(trial, {
        party: [
          { name: '檐鸣兽', hp: 0, maxHp: 100 },
          { name: '苔蚀兽', hp: 22, maxHp: 100 },
          { name: '烛烬兽', hp: 38, maxHp: 100 },
        ],
      });
      const warnBoth = env.host.findByClass('nc-elite-trial-party-warning');
      expect(warnBoth).not.toBeNull();
      expect(warnBoth!.getAttribute('role')).toBe('status');
      expect(warnBoth!.textContent).toContain('1 兽力竭');
      expect(warnBoth!.textContent).toContain('2 兽残血');
      expect(warnBoth!.textContent).toContain('22%');
      expect(warnBoth!.textContent).toContain('不可撤退');

      // 3. Low-HP only (0 fainted, 1 critical at 30%) -> updates live via signature
      modal.update(trial, {
        party: [
          { name: '檐鸣兽', hp: 30, maxHp: 100 },
          { name: '苔蚀兽', hp: 90, maxHp: 100 },
        ],
      });
      const warnLow = env.host.findByClass('nc-elite-trial-party-warning');
      expect(warnLow).not.toBeNull();
      expect(warnLow!.textContent).toContain('1 兽气血偏低');
      expect(warnLow!.textContent).toContain('30%');
      expect(warnLow!.textContent).not.toContain('力竭');

      // 4. Hostile inputs: revoked Proxy & 5M sparse party array fail closed in < 50ms
      const revParty = Proxy.revocable([{ name: 'a', hp: 10, maxHp: 100 }], {});
      revParty.revoke();
      expect(() =>
        modal.update(trial, {
          party: revParty.proxy as unknown as readonly { hp?: number; maxHp?: number }[],
        }),
      ).not.toThrow();

      const sparseParty = new Array(5_000_000) as Array<{ name?: string; hp?: number; maxHp?: number }>;
      sparseParty[0] = { name: '檐鸣兽', hp: 0, maxHp: 100 };
      const t0 = performance.now();
      expect(() => modal.update(trial, { party: sparseParty })).not.toThrow();
      expect(performance.now() - t0).toBeLessThan(50);
      expect(env.host.findByClass('nc-elite-trial-party-warning')?.textContent).toContain('1 兽已力竭');
    } finally {
      modal.destroy();
    }

    // ExploreScene.ts passes currentVm?.party into eliteTrialModal.update(...)
    const sceneSrc = readRepoFile('src/scenes/ExploreScene.ts');
    expect(sceneSrc).toMatch(/this\.eliteTrialModal\?\.update\(\s*effectiveEliteOffer\s*,\s*\{\s*party:\s*this\.currentVm\?\.party\s*\}\s*\)/);
  });
});

// =============================================================================
// 4. 16781 R145 Top #1, #2, #3, #5 & 07-shrine Scanability Polish
// =============================================================================

describe('Push #54 [16781 R145 Top #1/#2/#3/#5 & 07-shrine]: BaseCamp 720p Row-5 reclaim, 1080p 126px stability, 720p --long snipe reclaim, 05b 720p padding & Shrine note hierarchy', () => {
  it('[R145 Top #1 & #2] reclaims >=12px in 720p single-banner returning BaseCamp (Row-5 chips 0px clip) and raises 1080p detail floor to 126px (0px hover jump)', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const mq900 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*min-height:\s*900px\s*\)/,
    ).join('\n');
    const detail1080Stable =
      extractExactRuleBlocks(
        mq900,
        '.nc-basecamp-backdrop > .nc-basecamp-shell > .nc-basecamp-body > .nc-basecamp-squad-col > .nc-basecamp-loadout-section > .nc-basecamp-loadout-detail.nc-basecamp-loadout-detail--structured',
      ).at(-1) ?? '';
    expect(detail1080Stable).toMatch(/min-height:\s*126px/);

    const mq700 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*min-height:\s*700px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    ).join('\n');
    const retCol =
      extractExactRuleBlocks(
        mq700,
        '.nc-basecamp-shell > .nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-first-guide[hidden] ~ .nc-basecamp-body > .nc-basecamp-squad-col',
      ).at(-1) ?? '';
    expect(retCol).toMatch(/padding-top:\s*2px/);
    expect(retCol).toMatch(/gap:\s*2px/);

    const retSlots =
      extractExactRuleBlocks(
        mq700,
        '.nc-basecamp-shell > .nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-first-guide[hidden] ~ .nc-basecamp-body > .nc-basecamp-squad-col > .nc-basecamp-squad-slots',
      ).at(-1) ?? '';
    expect(retSlots).toMatch(/gap:\s*2px/);

    const retFilled =
      extractExactRuleBlocks(
        mq700,
        '.nc-basecamp-shell > .nc-basecamp-harvest:not([hidden]) ~ .nc-basecamp-first-guide[hidden] ~ .nc-basecamp-body > .nc-basecamp-squad-col > .nc-basecamp-squad-slots > .nc-basecamp-slot--filled',
      ).at(-1) ?? '';
    expect(retFilled).toMatch(/padding:\s*1px\s+8px/);
  });

  it('[R145 Top #3 & #5] collapses --snipe hint when --long wraps 720p [T] popover and tightens 720p multi-foe Boss [T] padding/gap to clear 127px fold', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const mq780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/).join('\n');

    const snipeReclaim =
      extractExactRuleBlocks(
        mq780,
        '.nc-binding-bar:has(> .nc-binding-bottom > .nc-condition-pill.nc-condition-pill--long:not([hidden])) > .nc-target-popover .nc-target-pop-switch-hint--snipe',
      ).at(-1) ?? '';
    expect(snipeReclaim).toMatch(/position:\s*absolute/);
    expect(snipeReclaim).toMatch(/clip:\s*rect\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)/);

    const boss720 =
      extractExactRuleBlocks(
        mq780,
        '.nc-binding-bar > .nc-target-popover:has(> .nc-target-pop-switcher:not([hidden])):has(> .nc-target-pop-boss:not([hidden]))',
      ).at(-1) ?? '';
    expect(boss720).toMatch(/max-height:\s*129px/);
    expect(boss720).toMatch(/padding:\s*2px\s+8px\s+3px/);
    expect(boss720).toMatch(/gap:\s*1px/);
  });

  it('[07-shrine Scanability] wraps trailing parenthetical mechanical clamp notes in .nc-shrine-effect-note while preserving full textContent, .nc-shrine-num tokens & WCAG AA contrast', () => {
    const env = installFakeDom();
    const modal = mountShrineOfferModal(env.host as unknown as HTMLElement, {
      onPick: () => {},
      onSkip: () => {},
    });
    try {
      const offer: ShrineOfferView = {
        shrineId: 'shrine_scan_1',
        options: [
          {
            id: 'relic_night_lantern',
            name: '夜巡竹灯',
            category: 'dungeon',
            upside:
              '探索视野 +1，撤退敌意增幅 -50%（撤退敌意增幅叠加钳制 -100%–+100%，视野修正钳制 -2–+3）',
            downside: '开战敌方初始敌意 +5',
            charges: null,
            active: false,
          },
          {
            id: 'relic_plain',
            name: '素心灯',
            category: 'combat',
            upside: '每战首回合获得护盾',
            downside: '战后不回复气血',
            charges: null,
            active: false,
          },
        ],
      };
      modal.update(offer);

      const effectTexts = env.host.findAllByClass('nc-shrine-effect-text');
      expect(effectTexts[0]!.textContent).toBe(offer.options[0]!.upside);
      const noteEl = effectTexts[0]!.findByClass('nc-shrine-effect-note');
      expect(noteEl).not.toBeNull();
      expect(noteEl!.textContent).toContain('钳制');
      // Main numeric tokens still wrapped in .nc-shrine-num
      const upNums = effectTexts[0]!.findAllByClass('nc-shrine-num').map((e) => e.textContent);
      expect(upNums).toContain('+1');
      expect(upNums).toContain('-50%');
      // Non-numeric relic keeps 0 .nc-shrine-num and 0 .nc-shrine-effect-note
      expect(effectTexts[2]!.findAllByClass('nc-shrine-num')).toHaveLength(0);
      expect(effectTexts[2]!.findByClass('nc-shrine-effect-note')).toBeNull();
    } finally {
      modal.destroy();
    }

    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    expect(extractExactRuleBlocks(css, '.nc-shrine-effect-note').at(-1) ?? '').toMatch(
      /color:\s*var\(--nc-text-secondary\)/,
    );
    expect(
      extractExactRuleBlocks(css, '.nc-shrine-card .nc-shrine-effect--downside .nc-shrine-num').at(
        -1,
      ) ?? '',
    ).toMatch(/color:\s*#FFD8D0/i);

    // Contrast verification on upside/downside surfaces
    const upBg = overRgb([16, 40, 48], 0.56, hexToRgb('#192238'));
    const dnBg = overRgb([50, 22, 34], 0.54, hexToRgb('#192238'));
    expect(contrastRatioRgb(hexToRgb('#B9C4D8'), upBg)).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatioRgb(hexToRgb('#B9C4D8'), dnBg)).toBeGreaterThanOrEqual(7.0);
    expect(contrastRatioRgb(hexToRgb('#FFD8D0'), overRgb([230, 141, 128], 0.18, dnBg))).toBeGreaterThanOrEqual(7.0);
  });

  it('zero findForbiddenTerm hits across all Push #54 touched files', () => {
    for (const rel of [
      'src/ui/codexModal.ts',
      'src/ui/chronicleModal.ts',
      'src/ui/hud.ts',
      'src/ui/eliteTrialModal.ts',
      'src/ui/shrineOfferModal.ts',
      'src/ui/styles.css',
      'src/render/bossStage.ts',
      'src/scenes/ExploreScene.ts',
      'tests/r69-b9h-r145-and-core-r157-ux-closure.test.ts',
    ]) {
      expect(findForbiddenTerm(readRepoFile(rel)), `Forbidden term in ${rel}`).toBeNull();
    }
  });
});

// =============================================================================
// 5. Core [R158-5][P1] & [R158-6][P1]: chronicleModal backup callback guard & bossStage revoked ctx / sparse 5e7 DoS guard
// =============================================================================

describe('Push #54 [Core R158-5 & R158-6][P1]: chronicleModal backup callbacks fail closed & bossStage survives revoked ctx and 5e7 sparse interrupt kinds without freeze', () => {
  it('[R158-5][P1] chronicleModal handleExportClick & handleImport fail closed on null, revoked Proxy, throwing getter, or direct throw from callbacks', () => {
    const env = installFakeDom();
    const revExport = Proxy.revocable({ ok: true, code: 'NC1-1-A' }, {});
    revExport.revoke();
    const revImport = Proxy.revocable({ ok: true, mode: 'merge' }, {});
    revImport.revoke();

    let exportMode: 'null' | 'revoked' | 'throwing_getter' | 'throw' | 'empty_code' = 'null';
    let importMode: 'null' | 'revoked' | 'throwing_getter' | 'throw' = 'null';

    const modal = mountChronicleModal(env.host as unknown as HTMLElement, {
      onExportBackup: () => {
        if (exportMode === 'null') return null as unknown as ReturnType<NonNullable<Parameters<typeof mountChronicleModal>[1]['onExportBackup']>>;
        if (exportMode === 'revoked') return revExport.proxy as unknown as ReturnType<NonNullable<Parameters<typeof mountChronicleModal>[1]['onExportBackup']>>;
        if (exportMode === 'throwing_getter') {
          return {
            get ok(): boolean {
              throw new Error('boom-ok');
            },
          } as unknown as ReturnType<NonNullable<Parameters<typeof mountChronicleModal>[1]['onExportBackup']>>;
        }
        if (exportMode === 'empty_code') {
          return { ok: true, code: '' } as unknown as ReturnType<NonNullable<Parameters<typeof mountChronicleModal>[1]['onExportBackup']>>;
        }
        throw new Error('export-callback-threw');
      },
      onImportBackup: () => {
        if (importMode === 'null') return null as unknown as ReturnType<NonNullable<Parameters<typeof mountChronicleModal>[1]['onImportBackup']>>;
        if (importMode === 'revoked') return revImport.proxy as unknown as ReturnType<NonNullable<Parameters<typeof mountChronicleModal>[1]['onImportBackup']>>;
        if (importMode === 'throwing_getter') {
          return {
            get ok(): boolean {
              throw new Error('boom-import-ok');
            },
          } as unknown as ReturnType<NonNullable<Parameters<typeof mountChronicleModal>[1]['onImportBackup']>>;
        }
        throw new Error('import-callback-threw');
      },
    });
    try {
      modal.open(
        {
          totalRuns: 0,
          totalVictories: 0,
          winRateBp: 0,
          bestFloor: 0,
          bestWinStreak: 0,
          currentBestStreak: 0,
          fastestVictoryTurns: null,
          clearedDifficultyCount: 0,
          totalDifficultyCount: 3,
          difficulties: [],
          recentRuns: [],
        },
        { isPreview: false },
      );

      const exportBtn = env.host.findByClass('nc-chronicle-export-btn')!;
      const importMergeBtn = env.host.findByClass('nc-chronicle-import-merge-btn')!;
      const backupInput = env.host.findByClass('nc-chronicle-backup-input')! as FakeElement & { value: string };
      const statusEl = env.host.findByClass('nc-chronicle-backup-status')!;

      for (const m of ['null', 'revoked', 'throwing_getter', 'throw', 'empty_code'] as const) {
        exportMode = m;
        expect(() => exportBtn.dispatch('click')).not.toThrow();
        expect(statusEl.classList.contains('nc-chronicle-backup-status--error')).toBe(true);
      }

      backupInput.value = 'NC1-deadbeef-payload';
      for (const m of ['null', 'revoked', 'throwing_getter', 'throw'] as const) {
        importMode = m;
        expect(() => importMergeBtn.dispatch('click')).not.toThrow();
        expect(statusEl.classList.contains('nc-chronicle-backup-status--error')).toBe(true);
      }
    } finally {
      modal.destroy();
    }
  });

  it('[R158-6][P1] bossStage hasCanvasDrawCtx/Metrics/Emblem fail closed on revoked Proxy ctx and formatInterruptInstruction bounds 5e7 sparse arrays (<50ms)', () => {
    const revCtx = Proxy.revocable({}, {});
    revCtx.revoke();
    const sampleView: BossStageHudView = {
      archetypeId: 'f3_abyss',
      bossName: '渊蚀兽',
      bossTitle: '渊蚀守坛',
      clan: 'corrode',
      element: 'water',
      hp: 200,
      maxHp: 300,
      shield: 40,
      weakness: 0,
      effectiveHostility: 20,
      enrageStacks: 0,
      statuses: [],
      phase: 1,
      maxPhases: 2,
      phaseTitle: '渊潮凝盾',
      phaseThresholdsBp: [5000],
      intentSummary: '蓄力中',
      isSelectedTarget: false,
      charge: null,
    };

    expect(() =>
      drawBossHudBar(revCtx.proxy as unknown as CanvasRenderingContext2D, sampleView, 0.5, false, 1280),
    ).not.toThrow();
    expect(() =>
      drawBossEntranceWarning(
        revCtx.proxy as unknown as CanvasRenderingContext2D,
        'f3_abyss',
        0.5,
        false,
        1280,
        720,
      ),
    ).not.toThrow();
    expect(() =>
      prewarmBossStageGraphics(revCtx.proxy as unknown as CanvasRenderingContext2D),
    ).not.toThrow();

    // Sparse 5e7 array DoS guard (previously froze ~1,307ms)
    const hugeSparse = new Array<string>(5e7);
    const t0 = performance.now();
    const resEmpty = formatInterruptInstruction(
      hugeSparse as unknown as Parameters<typeof formatInterruptInstruction>[0],
      'water',
    );
    const elapsedMs = performance.now() - t0;
    expect(resEmpty).toBe('打断：按机制反制');
    expect(elapsedMs).toBeLessThan(50);

    // Sparse array with valid index 0 still extracts quickly
    const sparseWithFirst = new Array<string>(5e7);
    sparseWithFirst[0] = 'shield_break';
    expect(
      formatInterruptInstruction(
        sparseWithFirst as unknown as Parameters<typeof formatInterruptInstruction>[0],
        'water',
      ),
    ).toBe('打断：击破护盾');

    // Revoked Proxy array fails closed without throwing
    const revKinds = Proxy.revocable(['shield_break'], {});
    revKinds.revoke();
    expect(
      formatInterruptInstruction(
        revKinds.proxy as unknown as Parameters<typeof formatInterruptInstruction>[0],
        'water',
      ),
    ).toBe('打断：按机制反制');
  });
});

// =============================================================================
// 6. Audit R162 R1 Closure: [R162-1][P1] direct Battle A->B closes [B] & runs before [T]/[I] sync; [R162-2][P2] eager detailCanvases registration
// =============================================================================

describe('Push #54 [Audit R162 R1]: direct Battle A->B closes [B] before popover sync & codexModal eagerly registers detailCanvases before draw', () => {
  it('[R162-1][P1] direct Battle A -> Battle B runs collectBattleLogEvents before [T]/[H] sync so open [T] & [H] immediately refresh to Battle B with 0 stale Battle A data', () => {
    const env = installFakeDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
      onCycleTarget: () => {},
    });
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const battleA: UiViewModel = {
        ...baseBattle,
        phase: 'battle',
        battle: {
          ...baseBattle.battle!,
          turn: 3,
          foes: baseBattle.battle!.foes.map((f, idx) => ({
            ...f,
            instanceId: `r162_foe_a_${idx}`,
            name: idx === 0 ? '甲兽' : '乙兽',
          })),
          binding: {
            ...baseBattle.battle!.binding!,
            targetInstanceId: 'r162_foe_a_0',
            targetName: '甲兽',
          },
        },
      };
      const battleB: UiViewModel = {
        ...baseBattle,
        phase: 'battle',
        battle: {
          ...baseBattle.battle!,
          turn: 1,
          foes: baseBattle.battle!.foes.map((f, idx) => ({
            ...f,
            instanceId: `r162_foe_b_${idx}`,
            name: idx === 0 ? '丙兽' : '丁兽',
          })),
          binding: {
            ...baseBattle.battle!.binding!,
            targetInstanceId: 'r162_foe_b_0',
            targetName: '丙兽',
          },
        },
      };

      hud.update(battleA, { isPreview: false });

      // Part 1: Open [T] in Battle A -> direct Battle B immediately refreshes [T] to Battle B (0 stale Battle A)
      const targetPopover = env.host.findByClass('nc-target-popover')!;
      const logDrawer = env.host.findByClass('nc-battle-log-drawer')!;

      env.dispatchKeyDown('t', 'KeyT');
      expect(targetPopover.hidden).toBe(false);
      expect(targetPopover.textContent).toContain('甲兽');

      hud.update(battleB, { isPreview: false });
      expect(targetPopover.hidden).toBe(false);
      expect(targetPopover.textContent).toContain('丙兽');
      expect(targetPopover.textContent).not.toContain('甲兽');

      // Part 2: Close [T] via Escape -> purges hidden DOM snapshot cleanly (0 Battle B text lingering)
      env.dispatchKeyDown('Escape', 'Escape');
      expect(targetPopover.hidden).toBe(true);
      expect(targetPopover.textContent).not.toContain('丙兽');

      // Part 3: Open [H] in Battle B -> direct Battle C resets log cache cleanly while staying synced
      env.dispatchKeyDown('h', 'KeyH');
      expect(logDrawer.hidden).toBe(false);
      const battleC: UiViewModel = {
        ...baseBattle,
        phase: 'battle',
        battle: {
          ...baseBattle.battle!,
          turn: 1,
          foes: baseBattle.battle!.foes.map((f, idx) => ({
            ...f,
            instanceId: `r162_foe_c_${idx}`,
            name: idx === 0 ? '戊兽' : '己兽',
          })),
          binding: {
            ...baseBattle.battle!.binding!,
            targetInstanceId: 'r162_foe_c_0',
            targetName: '戊兽',
          },
        },
      };
      hud.update(battleC, { isPreview: false });
      expect(logDrawer.hidden).toBe(false);
      expect(logDrawer.textContent).not.toContain('丙兽');
    } finally {
      hud.destroy();
    }
  });

  it('[R162-2][P2] codexModal open() rollback zeroes portraitCanvas & clanCanvas even if renderDetailPanel throws before L2686', () => {
    const env = installFakeDom();
    const modal = mountCodexModal(env.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      let armed = true;
      env.hooks.onDomWrite = (el, op) => {
        if (armed && op === 'appendChild' && el.classList.contains('nc-detail-pill')) {
          armed = false;
          throw new Error('simulated mid-renderDetailPanel throw before line 2686');
        }
      };

      expect(() => modal.open(snap.codex)).toThrow(
        'simulated mid-renderDetailPanel throw before line 2686',
      );
      env.hooks.onDomWrite = undefined;
      expect(modal.isOpen()).toBe(false);
      // portraitCanvas (96x96) & clanCanvas (16x16) were created & sized before throw;
      // ALL created canvases must be zeroed immediately by rollback!
      const leakedCanvases = env.createdCanvases.filter((c) => c.width > 0 || c.height > 0);
      expect(leakedCanvases).toHaveLength(0);
    } finally {
      modal.destroy();
    }
  });
});
