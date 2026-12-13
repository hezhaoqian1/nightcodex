import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel, UnitView } from '../src/ui/viewModel';

interface ListenerEntry {
  readonly type: string;
  readonly listener: (ev: unknown) => void;
}

class FakeElement {
  public readonly tagName: string;
  public className = '';
  public textContent = '';
  public title = '';
  public type = '';
  public value = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollHeight = 120;
  public clientHeight = 130;
  public scrollTop = 0;
  public isConnected = true;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly children: FakeElement[] = [];
  public parentElement: FakeElement | null = null;
  public readonly attrs = new Map<string, string>();
  public readonly listeners: ListenerEntry[] = [];
  private readonly docRef: { activeElement: unknown; body: FakeElement };

  constructor(tag: string, docRef: { activeElement: unknown; body: FakeElement }) {
    this.tagName = tag.toUpperCase();
    this.docRef = docRef;
    if (this.tagName === 'BUTTON' || this.tagName === 'INPUT') {
      this.tabIndex = 0;
    }
  }

  public get parentNode(): FakeElement | null {
    return this.parentElement;
  }

  public get classList() {
    const self = this;
    return {
      add(...tokens: string[]) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        for (const t of tokens) if (t) set.add(t);
        self.className = Array.from(set).join(' ');
      },
      remove(...tokens: string[]) {
        const drop = new Set(tokens);
        self.className = self.className
          .split(/\s+/)
          .filter((t) => t && !drop.has(t))
          .join(' ');
      },
      toggle(token: string, force?: boolean) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        const next = force !== undefined ? force : !set.has(token);
        if (next) set.add(token);
        else set.delete(token);
        self.className = Array.from(set).join(' ');
        return next;
      },
      contains(token: string) {
        return self.className.split(/\s+/).includes(token);
      },
    };
  }

  public getContext(): null {
    return null;
  }

  public getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  public append(...nodes: FakeElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child);
      if (idx >= 0) child.parentElement.children.splice(idx, 1);
    }
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentElement) {
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'class') this.className = value;
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = value;
    }
    if (name === 'tabindex') {
      const n = Number(value);
      if (Number.isFinite(n)) this.tabIndex = n;
    }
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) if (c.contains(target)) return true;
    return false;
  }

  public closest(selector: string): FakeElement | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cls !== null && cur.classList.contains(cls)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public focus(): void {
    this.docRef.activeElement = this;
  }

  public blur(): void {
    if (this.docRef.activeElement === this) {
      this.docRef.activeElement = this.docRef.body;
    }
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((l) => l.type === type && l.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatch(
    type: string,
    extra: Record<string, unknown> = {},
  ): { defaultPrevented: boolean; propagationStopped: boolean; immediateStopped: boolean } {
    let defaultPrevented = false;
    let propagationStopped = false;
    let immediateStopped = false;
    const ev = {
      type,
      target: this,
      currentTarget: this,
      detail: 0,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {
        propagationStopped = true;
      },
      stopImmediatePropagation() {
        propagationStopped = true;
        immediateStopped = true;
      },
      get defaultPrevented() {
        return defaultPrevented;
      },
      ...extra,
    };
    let cur: FakeElement | null = this;
    while (cur !== null && !propagationStopped) {
      for (const l of [...cur.listeners]) {
        if (l.type === type) {
          l.listener(ev);
          if (immediateStopped) break;
        }
      }
      cur = cur.parentElement;
    }
    return { defaultPrevented, propagationStopped, immediateStopped };
  }

  public click(): { defaultPrevented: boolean; propagationStopped: boolean; immediateStopped: boolean } {
    return this.dispatch('click', { detail: 1 });
  }

  public findAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.findAll(pred, out);
    return out;
  }

  public findByClass(cls: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(cls))[0] ?? null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const selectors = selector.split(',').map((s) => s.trim());
    const out: FakeElement[] = [];
    for (const s of selectors) {
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(s);
      if (m) {
        for (const el of this.findAll((e) => e.classList.contains(m[1]!))) {
          if (!out.includes(el)) out.push(el);
        }
        continue;
      }
      const attrMatch = /^\[([a-zA-Z0-9_-]+)=["']([^"']+)["']\]/.exec(s);
      if (attrMatch) {
        const attrName = attrMatch[1]!;
        const attrVal = attrMatch[2]!;
        for (const el of this.findAll((e) => e.getAttribute(attrName) === attrVal)) {
          if (!out.includes(el)) out.push(el);
        }
      }
    }
    return out;
  }
}

const origWindow = (globalThis as { window?: unknown }).window;
const origDocument = (globalThis as { document?: unknown }).document;
const origRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
const origCaf = (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
const origNode = (globalThis as { Node?: unknown }).Node;
const origElement = (globalThis as { Element?: unknown }).Element;
const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
const origHTMLCanvasElement = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;

function installDom() {
  const docRef: { activeElement: unknown; body: FakeElement } = {
    activeElement: null,
    body: null as unknown as FakeElement,
  };
  const docBody = new FakeElement('body', docRef);
  docRef.body = docBody;
  docRef.activeElement = docBody;
  const host = new FakeElement('div', docRef);
  docBody.appendChild(host);

  const store = new Map<string, string>();
  const docListeners: ListenerEntry[] = [];
  const winListeners: ListenerEntry[] = [];
  const rafQueue = new Map<number, () => void>();
  let nextRafId = 1;

  const docObj = {
    body: docBody,
    documentElement: docBody,
    visibilityState: 'visible',
    get activeElement() {
      return docRef.activeElement;
    },
    set activeElement(v: unknown) {
      docRef.activeElement = v;
    },
    createElement: (tag: string) => new FakeElement(tag, docRef),
    getElementById: () => null,
    querySelectorAll: (sel: string) => docBody.querySelectorAll(sel),
    addEventListener: (type: string, listener: (ev: unknown) => void) => {
      docListeners.push({ type, listener });
    },
    removeEventListener: (type: string, listener: (ev: unknown) => void) => {
      const idx = docListeners.findIndex((l) => l.type === type && l.listener === listener);
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };

  const winObj = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: '?new=1&seed=3' },
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
    addEventListener: (type: string, listener: (ev: unknown) => void) => {
      winListeners.push({ type, listener });
    },
    removeEventListener: (type: string, listener: (ev: unknown) => void) => {
      const idx = winListeners.findIndex((l) => l.type === type && l.listener === listener);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    matchMedia: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  };

  Object.defineProperty(globalThis, 'document', { value: docObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: winObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    value: (cb: () => void) => {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.set(id, cb);
      return id;
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    value: (id: number) => {
      rafQueue.delete(id);
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });

  const flushRaf = (): void => {
    const pending = Array.from(rafQueue.entries());
    rafQueue.clear();
    for (const [, cb] of pending) cb();
  };

  const dispatchWindowKeyDown = (key: string, extra: Record<string, unknown> = {}) => {
    let defaultPrevented = false;
    let propagationStopped = false;
    let immediateStopped = false;
    const code =
      typeof extra.code === 'string'
        ? extra.code
        : key.length === 1 && /[a-z]/i.test(key)
          ? `Key${key.toUpperCase()}`
          : key;
    const ev = {
      type: 'keydown',
      key,
      code,
      target: docRef.activeElement ?? docBody,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {
        propagationStopped = true;
      },
      stopImmediatePropagation() {
        propagationStopped = true;
        immediateStopped = true;
      },
      get defaultPrevented() {
        return defaultPrevented;
      },
      ...extra,
    };
    for (const l of [...winListeners]) {
      if (l.type === 'keydown') {
        l.listener(ev);
        if (immediateStopped) break;
      }
    }
    return { defaultPrevented, propagationStopped, immediateStopped };
  };

  return { host, docBody, docObj, flushRaf, dispatchWindowKeyDown };
}

afterEach(() => {
  const restore = (key: string, val: unknown) => {
    if (val === undefined) delete (globalThis as Record<string, unknown>)[key];
    else Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
  };
  restore('window', origWindow);
  restore('document', origDocument);
  restore('requestAnimationFrame', origRaf);
  restore('cancelAnimationFrame', origCaf);
  restore('Node', origNode);
  restore('Element', origElement);
  restore('HTMLElement', origHTMLElement);
  restore('HTMLButtonElement', origHTMLButtonElement);
  restore('HTMLCanvasElement', origHTMLCanvasElement);
});

function makeBossVm(foeCount: 1 | 2): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  const baseFoe = base.battle!.foes[0]!;
  const boss: UnitView = {
    ...baseFoe,
    instanceId: 'boss_kiln',
    name: '窑烬兽',
    row: 'front',
    hp: 180,
    maxHp: 220,
    shield: 36,
    isBoss: true,
  };
  const add: UnitView = {
    ...baseFoe,
    instanceId: 'add_back',
    name: '炭哨兽',
    row: 'back',
    hp: 65,
    maxHp: 65,
    shield: 0,
    isBoss: false,
  };
  return {
    ...base,
    battle: {
      ...base.battle!,
      isBoss: true,
      hasExplicitTarget: true,
      selectedTargetName: boss.name,
      selectedTargetRow: 'front',
      foes: foeCount === 1 ? [boss] : [boss, add],
      binding: {
        ...base.battle!.binding!,
        targetInstanceId: boss.instanceId,
        targetName: boss.name,
      },
    },
  };
}

function findBattleStep(seed: number): { preState: RunState; triggerDir: Direction } {
  let st = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
  });
  const d = st.dungeon;
  const enc = d.encounters.find((e) => !e.resolved)!;
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  const dirs: Array<{ dir: Direction; dx: number; dy: number }> = [
    { dir: 'up', dx: 0, dy: -1 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'right', dx: 1, dy: 0 },
  ];
  let pathDirs: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (cur.x === enc.pos.x && cur.y === enc.pos.y) {
      pathDirs = cur.path;
      break;
    }
    for (const entry of dirs) {
      const nx = cur.x + entry.dx;
      const ny = cur.y + entry.dy;
      const k = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(k)
      ) {
        seen.add(k);
        q.push({ x: nx, y: ny, path: [...cur.path, entry.dir] });
      }
    }
  }
  for (const dir of pathDirs) {
    const next = step(st, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') return { preState: st, triggerDir: dir };
    st = next;
  }
  throw new Error('Failed to trigger battle');
}

describe('R128-Play-1 [P1]: pure-keyboard ArrowUp/ArrowDown/PageUp/PageDown vertical scroll for open [T] target popover', () => {
  it('1. scrolls multi-foe overflowing Boss [T] popover via ArrowDown/ArrowUp/PageDown/PageUp from BODY without stealing focus and syncs ↓ 下滑更多 / --reached live', () => {
    const env = installDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      hud.update(makeBossVm(2));
      env.dispatchWindowKeyDown('t');

      const targetPop = env.host.findByClass('nc-target-popover')!;
      const scrollCue = targetPop.findByClass('nc-target-pop-scroll-cue')!;
      expect(targetPop.hidden).toBe(false);
      expect(env.docObj.activeElement).toBe(env.docBody);
      expect(scrollCue.title).toContain('↑/↓');

      // Exact R128-Play-1 720p Boss dimensions: clientHeight=130, scrollHeight=247 (117px below fold)
      targetPop.clientHeight = 130;
      targetPop.scrollHeight = 247;
      targetPop.scrollTop = 0;
      env.flushRaf();
      expect(scrollCue.hidden).toBe(false);
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(false);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(true);

      // 1st ArrowDown from BODY scrolls smoothly down and keeps BODY focus
      const d1 = env.dispatchWindowKeyDown('ArrowDown');
      expect(d1.defaultPrevented).toBe(true);
      expect(d1.propagationStopped).toBe(true);
      expect(targetPop.scrollTop).toBeGreaterThan(0);
      expect(targetPop.scrollTop).toBeLessThan(117);
      expect(env.docObj.activeElement).toBe(env.docBody);

      // 2nd ArrowDown reaches bottom (117) and IMMEDIATELY syncs --reached & clears --overflow
      const d2 = env.dispatchWindowKeyDown('ArrowDown');
      expect(d2.defaultPrevented).toBe(true);
      expect(targetPop.scrollTop).toBe(117);
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(true);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(false);
      expect(env.docObj.activeElement).toBe(env.docBody);

      // Held-key repeat (repeat: true) on ArrowUp / ArrowDown / PageDown / PageUp MUST continue scrolling from BODY
      const holdUp = env.dispatchWindowKeyDown('ArrowUp', { repeat: true });
      expect(holdUp.defaultPrevented, 'held ArrowUp repeat must scroll and preventDefault').toBe(true);
      expect(targetPop.scrollTop).toBe(58);
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(false);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(true);

      const holdDown = env.dispatchWindowKeyDown('ArrowDown', { repeat: true });
      expect(holdDown.defaultPrevented, 'held ArrowDown repeat must scroll and preventDefault').toBe(true);
      expect(targetPop.scrollTop).toBe(117);

      const holdPageUp = env.dispatchWindowKeyDown('PageUp', { repeat: true });
      expect(holdPageUp.defaultPrevented, 'held PageUp repeat must scroll and preventDefault').toBe(true);
      expect(targetPop.scrollTop).toBe(6);

      const holdPageDown = env.dispatchWindowKeyDown('PageDown', { repeat: true });
      expect(holdPageDown.defaultPrevented, 'held PageDown repeat must scroll and preventDefault').toBe(true);
      expect(targetPop.scrollTop).toBe(117);

      // Multi-foe coexistence: ArrowRight switches tab (resetting scrollTop=0), while held repeat on horizontal tab is repeat-gated
      const titleEl = targetPop.findByClass('nc-target-pop-title')!;
      expect(titleEl.textContent).toBe('窑烬兽');
      expect(env.dispatchWindowKeyDown('ArrowRight', { repeat: true }).defaultPrevented).toBe(false);
      expect(titleEl.textContent).toBe('窑烬兽');
      expect(env.dispatchWindowKeyDown('ArrowRight').defaultPrevented).toBe(true);
      expect(titleEl.textContent).toBe('炭哨兽');
      expect(targetPop.scrollTop).toBe(0);
      expect(env.dispatchWindowKeyDown('Home').defaultPrevented).toBe(true);
      expect(titleEl.textContent).toBe('窑烬兽');

      // Out-of-range scrollTop clamping BEFORE step delta (negative overscroll & shrunken viewport overflow)
      targetPop.scrollTop = -200;
      expect(env.dispatchWindowKeyDown('ArrowDown').defaultPrevented).toBe(true);
      expect(targetPop.scrollTop, 'negative scrollTop must clamp to 0 before stepping down').toBe(59);

      targetPop.scrollTop = 500;
      expect(env.dispatchWindowKeyDown('ArrowUp').defaultPrevented).toBe(true);
      expect(targetPop.scrollTop, 'overshot scrollTop must clamp to maxScroll (117) before stepping up').toBe(58);

      // Non-BODY target-UI focus (targetPopover, targetInspectBtn, targetBtn, and tab inside targetPopTabs with ZERO double-scroll)
      targetPop.scrollTop = 0;
      env.docObj.activeElement = targetPop;
      expect(env.dispatchWindowKeyDown('ArrowDown', { target: targetPop }).defaultPrevented).toBe(true);
      expect(targetPop.scrollTop).toBe(59);

      const tabs = targetPop.findAll((el) => el.classList.contains('nc-target-pop-tab'));
      tabs[0]!.focus();
      const tabDown = tabs[0]!.dispatch('keydown', { key: 'ArrowDown' });
      expect(tabDown.defaultPrevented).toBe(true);
      expect(tabDown.propagationStopped).toBe(true);
      // Even if a synthetic environment still dispatched the already-prevented event to window, it must NOT double-scroll
      expect(targetPop.scrollTop).toBe(117);
      expect(env.docObj.activeElement).toBe(tabs[0]);

      const inspectBtn = env.host.findByClass('nc-target-inspect-btn')!;
      env.docObj.activeElement = inspectBtn;
      expect(env.dispatchWindowKeyDown('ArrowUp', { target: inspectBtn }).defaultPrevented).toBe(true);
      expect(targetPop.scrollTop).toBe(58);

      const targetCycleBtn = env.host.findByClass('nc-battle-action-btn--target')!;
      env.docObj.activeElement = targetCycleBtn;
      expect(env.dispatchWindowKeyDown('ArrowUp', { target: targetCycleBtn }).defaultPrevented).toBe(true);
      expect(targetPop.scrollTop).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('2. works on solo Boss (livingFoes === 1, targetPopSwitcher hidden) including End/Home vertical jumps, and no-ops when popover does not overflow', () => {
    const env = installDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      hud.update(makeBossVm(1));
      env.dispatchWindowKeyDown('t');

      const targetPop = env.host.findByClass('nc-target-popover')!;
      const switcher = targetPop.findByClass('nc-target-pop-switcher')!;
      expect(targetPop.hidden).toBe(false);
      expect(switcher.hidden).toBe(true);

      // Non-overflowing popover -> ArrowDown does NOT hijack
      targetPop.clientHeight = 130;
      targetPop.scrollHeight = 128;
      targetPop.scrollTop = 0;
      expect(env.dispatchWindowKeyDown('ArrowDown').defaultPrevented).toBe(false);

      // Overflowing solo Boss -> ArrowDown, End, Home, ArrowUp all work cleanly
      targetPop.scrollHeight = 247;
      env.flushRaf();
      expect(env.dispatchWindowKeyDown('ArrowDown').defaultPrevented).toBe(true);
      expect(targetPop.scrollTop).toBeGreaterThan(0);

      expect(env.dispatchWindowKeyDown('End').defaultPrevented).toBe(true);
      expect(targetPop.scrollTop).toBe(117);

      expect(env.dispatchWindowKeyDown('Home').defaultPrevented).toBe(true);
      expect(targetPop.scrollTop).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('3. ExploreScene + mountHud live battle integration: [T] -> ArrowDown scrolls popover while [J] still casts and [Esc] closes & resets scrollTop', () => {
    const env = installDom();
    const uiContainer = env.host;
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as {
      create: () => void;
      update: (time: number, delta: number) => void;
      runState: RunState | null;
      battleEntrance: { isActive: () => boolean };
      dispatch: (input: unknown) => void;
      dispose: () => void;
    };

    try {
      scene.create();
      const { preState, triggerDir } = findBattleStep(3);
      const dirToCode: Record<Direction, string> = {
        up: 'KeyW',
        down: 'KeyS',
        left: 'KeyA',
        right: 'KeyD',
      };
      scene.runState = preState;
      env.dispatchWindowKeyDown(dirToCode[triggerDir].slice(3).toLowerCase(), {
        code: dirToCode[triggerDir],
      });
      expect(scene.runState?.phase).toBe('battle');

      env.dispatchWindowKeyDown(' ', { code: 'Space' });
      scene.update(1016, 16.67);
      expect(scene.battleEntrance.isActive()).toBe(false);

      const targetPop = uiContainer.findByClass('nc-target-popover')!;
      targetPop.clientHeight = 130;
      targetPop.scrollHeight = 247;
      targetPop.scrollTop = 0;

      env.dispatchWindowKeyDown('t');
      expect(targetPop.hidden).toBe(false);

      const downRes = env.dispatchWindowKeyDown('ArrowDown', { code: 'ArrowDown' });
      expect(downRes.defaultPrevented).toBe(true);
      expect(targetPop.scrollTop).toBeGreaterThan(0);
      expect(env.docObj.activeElement).toBe(env.docBody);

      // [Esc] closes open scrolled [T] popover & resets scrollTop to 0
      env.dispatchWindowKeyDown('Escape', { code: 'Escape' });
      expect(targetPop.hidden).toBe(true);
      expect(targetPop.scrollTop).toBe(0);

      // Re-open [T] & scroll -> [J] still dispatches battle skill immediately AND auto-closes [T] (R130-Play-1)
      env.dispatchWindowKeyDown('t');
      expect(targetPop.hidden).toBe(false);
      env.dispatchWindowKeyDown('ArrowDown', { code: 'ArrowDown' });
      expect(targetPop.scrollTop).toBeGreaterThan(0);
      const dispatchSpy = vi.spyOn(scene, 'dispatch');
      env.dispatchWindowKeyDown('j', { code: 'KeyJ' });
      expect(dispatchSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'use_skill', skillIndex: 0 }),
      );
      expect(targetPop.hidden).toBe(true);
      expect(targetPop.scrollTop).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('4. enforces non-hijack safety guards (closed popover, zero-FSL [T] open, external input/button, battleLogDrawer, mixerOpen, blocking dialog, modifiers, IME/Process, hostile getter)', () => {
    const env = installDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      hud.update(makeBossVm(2));
      const targetPop = env.host.findByClass('nc-target-popover')!;
      let geomReads = 0;
      let backingScrollHeight = 247;
      let backingClientHeight = 130;
      Object.defineProperty(targetPop, 'scrollHeight', {
        configurable: true,
        get() {
          geomReads += 1;
          return backingScrollHeight;
        },
        set(v: number) {
          backingScrollHeight = v;
        },
      });
      Object.defineProperty(targetPop, 'clientHeight', {
        configurable: true,
        get() {
          geomReads += 1;
          return backingClientHeight;
        },
        set(v: number) {
          backingClientHeight = v;
        },
      });
      targetPop.scrollTop = 0;

      // Closed popover -> ignored
      expect(env.dispatchWindowKeyDown('ArrowDown').defaultPrevented).toBe(false);
      expect(targetPop.scrollTop).toBe(0);

      // Opening [T] MUST incur 0 synchronous scrollHeight/clientHeight reads (r69-b8h zero-FSL invariant)
      geomReads = 0;
      env.dispatchWindowKeyDown('t');
      expect(geomReads, 'opening [T] must not perform synchronous layout reads before rAF').toBe(0);

      // External editable input -> ignored
      const extInput = document.createElement('input') as unknown as FakeElement;
      env.docBody.appendChild(extInput);
      env.docObj.activeElement = extInput;
      expect(env.dispatchWindowKeyDown('ArrowDown', { target: extInput }).defaultPrevented).toBe(false);
      expect(targetPop.scrollTop).toBe(0);

      // External button -> ignored
      const extBtn = document.createElement('button') as unknown as FakeElement;
      env.docBody.appendChild(extBtn);
      env.docObj.activeElement = extBtn;
      expect(env.dispatchWindowKeyDown('ArrowDown', { target: extBtn }).defaultPrevented).toBe(false);
      expect(targetPop.scrollTop).toBe(0);

      // Focus inside battleLogDrawer -> ignored
      const battleLogDrawer = env.host.findByClass('nc-battle-log-drawer')!;
      env.docObj.activeElement = battleLogDrawer;
      expect(env.dispatchWindowKeyDown('ArrowDown', { target: battleLogDrawer }).defaultPrevented).toBe(false);
      expect(targetPop.scrollTop).toBe(0);

      // Blocking [role="dialog"] modal open -> ignored
      const modal = document.createElement('div') as unknown as FakeElement;
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      env.docBody.appendChild(modal);
      env.docObj.activeElement = env.docBody;
      expect(env.dispatchWindowKeyDown('ArrowDown').defaultPrevented).toBe(false);
      expect(targetPop.scrollTop).toBe(0);
      modal.remove();

      // Modifiers (Ctrl/Alt/Meta) & IME (isComposing / Process) -> ignored
      env.docObj.activeElement = env.docBody;
      expect(env.dispatchWindowKeyDown('ArrowDown', { ctrlKey: true }).defaultPrevented).toBe(false);
      expect(env.dispatchWindowKeyDown('ArrowDown', { altKey: true }).defaultPrevented).toBe(false);
      expect(env.dispatchWindowKeyDown('ArrowDown', { metaKey: true }).defaultPrevented).toBe(false);
      expect(env.dispatchWindowKeyDown('ArrowDown', { isComposing: true }).defaultPrevented).toBe(false);
      expect(env.dispatchWindowKeyDown('Process', { code: 'ArrowDown' }).defaultPrevented).toBe(false);
      expect(targetPop.scrollTop).toBe(0);

      // mixerOpen === true -> ArrowDown ignored
      const mixerBtn = env.host.findByClass('nc-audio-mixer-toggle')!;
      mixerBtn.click();
      expect(env.dispatchWindowKeyDown('ArrowDown').defaultPrevented).toBe(false);
      expect(env.dispatchWindowKeyDown('ArrowDown', { repeat: true }).defaultPrevented).toBe(false);
      expect(targetPop.scrollTop).toBe(0);
      // Close mixer & re-open [T]
      mixerBtn.click();
      env.dispatchWindowKeyDown('t');

      // Hostile throwing scrollHeight getter -> must NOT throw and returns false
      Object.defineProperty(targetPop, 'scrollHeight', {
        configurable: true,
        get() {
          throw new Error('hostile scrollHeight');
        },
      });
      expect(() => env.dispatchWindowKeyDown('ArrowDown')).not.toThrow();
      expect(env.dispatchWindowKeyDown('ArrowDown').defaultPrevented).toBe(false);
    } finally {
      hud.destroy();
    }
  });
});
