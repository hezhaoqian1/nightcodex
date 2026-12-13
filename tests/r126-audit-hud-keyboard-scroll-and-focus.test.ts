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
import { createRun, step, type CreatureInstance, type Direction, type RunState } from '../src/sim/index';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleEventView, UiViewModel, UnitView } from '../src/ui/viewModel';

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
  public scrollHeight = 0;
  public clientHeight = 0;
  public scrollTop = 0;
  public isConnected = true;
  public blurCalls = 0;
  public focusCalls = 0;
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
    for (const c of this.children) {
      // Simulate real browser behavior: detaching the focused element resets document.activeElement to body
      if (this.docRef.activeElement === c || c.contains(this.docRef.activeElement)) {
        this.docRef.activeElement = this.docRef.body;
      }
      c.parentElement = null;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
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
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      delete this.dataset[camel];
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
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
    this.focusCalls += 1;
    this.docRef.activeElement = this;
    this.dispatch('focusin', { target: this });
  }

  public blur(): void {
    this.blurCalls += 1;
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
      relatedTarget: null,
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

  public click(detail = 1): { defaultPrevented: boolean; propagationStopped: boolean; immediateStopped: boolean } {
    return this.dispatch('click', { detail });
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
      }
    }
    return out;
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly docBody: FakeElement;
  readonly docObj: { activeElement: unknown; body: FakeElement };
  readonly flushRaf: () => void;
  readonly dispatchWindowKeyDown: (
    key: string,
    extra?: Record<string, unknown>,
  ) => { defaultPrevented: boolean; propagationStopped: boolean; immediateStopped: boolean };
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

function installDom(): InstalledDom {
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

  const requestAnimationFrame = (cb: () => void): number => {
    const id = nextRafId;
    nextRafId += 1;
    rafQueue.set(id, cb);
    return id;
  };
  const cancelAnimationFrame = (id: number): void => {
    rafQueue.delete(id);
  };

  Object.defineProperty(globalThis, 'document', { value: docObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: winObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    value: requestAnimationFrame,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    value: cancelAnimationFrame,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });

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
    if (val === undefined) {
      delete (globalThis as Record<string, unknown>)[key];
    } else {
      Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
    }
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

function makeThreeFoeBattleVm(overrides?: {
  readonly turn?: number;
  readonly frontHp?: number;
  readonly back1Hp?: number;
  readonly hasExplicitTarget?: boolean;
  readonly recentEvents?: readonly BattleEventView[];
}): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  const baseFoe = base.battle!.foes[0]!;
  const foe0: UnitView = {
    ...baseFoe,
    instanceId: 'foe_front_1',
    name: '玄甲前兽',
    row: 'front',
    hp: overrides?.frontHp ?? 90,
    maxHp: 120,
    isBoss: true,
  };
  const foe1: UnitView = {
    ...baseFoe,
    instanceId: 'foe_back_2',
    name: '裂雾蚀兽',
    row: 'back',
    hp: overrides?.back1Hp ?? 75,
    maxHp: 90,
    isBoss: false,
  };
  const foe2: UnitView = {
    ...baseFoe,
    instanceId: 'foe_back_3',
    name: '孤灯哨兽',
    row: 'back',
    hp: 64,
    maxHp: 85,
    isBoss: false,
  };
  return {
    ...base,
    battle: {
      ...base.battle!,
      turn: overrides?.turn ?? 1,
      isBoss: true,
      hasExplicitTarget: overrides?.hasExplicitTarget ?? true,
      selectedTargetName: foe0.name,
      selectedTargetRow: foe0.row,
      foes: [foe0, foe1, foe2],
      recentEvents: overrides?.recentEvents ?? base.battle!.recentEvents,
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
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('No encounter');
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

function makeEnemy(
  template: CreatureInstance,
  overrides: {
    readonly uid: string;
    readonly speciesId: string;
    readonly row: 'front' | 'back';
    readonly hp?: number;
  },
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === overrides.speciesId)!;
  const maxHp = Math.max(overrides.hp ?? 70, sp.baseStats.maxHp);
  return {
    ...template,
    uid: overrides.uid,
    speciesId: sp.id,
    clan: sp.clan,
    element: sp.element,
    row: overrides.row,
    hp: overrides.hp ?? maxHp,
    maxHp,
    shield: 0,
    weakness: 0,
    statuses: [],
    skillIds: sp.skillIds,
  };
}

describe('Audit a347843b HUD fixes (#1 keyboard nav & tab focus retention, #2 scrollTop reset, #5b [H] filter keyboard focus)', () => {
  it('1. [P1 #1a] allows ArrowRight/ArrowLeft/Home/End from BODY and targetPopover without stealing BODY focus, blocks external interactive controls, and preserves tab focus across replaceChildren VM refresh', () => {
    const env = installDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
      onUiSound: vi.fn(),
    });

    try {
      hud.update(makeThreeFoeBattleVm({ frontHp: 90 }));
      const targetPop = env.host.findByClass('nc-target-popover')!;
      const tabsWrap = targetPop.findByClass('nc-target-pop-tabs')!;
      const titleEl = targetPop.findByClass('nc-target-pop-title')!;
      const getTabs = () => tabsWrap.findAll((el) => el.classList.contains('nc-target-pop-tab'));

      // Closed popover -> ArrowRight ignored
      env.docObj.activeElement = env.docBody;
      expect(env.dispatchWindowKeyDown('ArrowRight').defaultPrevented).toBe(false);

      // Open [T] with focus on BODY -> ArrowRight switches tab immediately while keeping focus on BODY
      env.dispatchWindowKeyDown('t');
      expect(targetPop.hidden).toBe(false);
      expect(titleEl.textContent).toBe('玄甲前兽');
      expect(env.docObj.activeElement).toBe(env.docBody);

      const r1 = env.dispatchWindowKeyDown('ArrowRight');
      expect(r1.defaultPrevented).toBe(true);
      expect(r1.propagationStopped).toBe(true);
      expect(titleEl.textContent).toBe('裂雾蚀兽');
      expect(env.docObj.activeElement, 'BODY focus must stay on BODY so [J]/[K]/[L] stay live').toBe(env.docBody);

      // Clicking/focusing targetPopover body itself also permits ArrowRight without dropping nav
      env.docObj.activeElement = targetPop;
      const r2 = env.dispatchWindowKeyDown('ArrowRight', { target: targetPop });
      expect(r2.defaultPrevented).toBe(true);
      expect(titleEl.textContent).toBe('孤灯哨兽');
      expect(env.docObj.activeElement).toBe(targetPop);

      // Home/End/ArrowLeft all work from BODY
      env.docObj.activeElement = env.docBody;
      expect(env.dispatchWindowKeyDown('Home').defaultPrevented).toBe(true);
      expect(titleEl.textContent).toBe('玄甲前兽');
      expect(env.dispatchWindowKeyDown('End').defaultPrevented).toBe(true);
      expect(titleEl.textContent).toBe('孤灯哨兽');
      expect(env.dispatchWindowKeyDown('ArrowLeft').defaultPrevented).toBe(true);
      expect(titleEl.textContent).toBe('裂雾蚀兽');

      // External editable <input> and external unrelated <button> MUST NOT be hijacked
      const extInput = document.createElement('input') as unknown as FakeElement;
      env.docBody.appendChild(extInput);
      env.docObj.activeElement = extInput;
      expect(env.dispatchWindowKeyDown('ArrowRight', { target: extInput }).defaultPrevented).toBe(false);
      expect(titleEl.textContent).toBe('裂雾蚀兽');

      const extBtn = document.createElement('button') as unknown as FakeElement;
      env.docBody.appendChild(extBtn);
      env.docObj.activeElement = extBtn;
      expect(env.dispatchWindowKeyDown('ArrowRight', { target: extBtn }).defaultPrevented).toBe(false);
      expect(titleEl.textContent).toBe('裂雾蚀兽');

      // Focus inside .nc-target-pop-tabs MUST survive live hud.update() replaceChildren() rebuild!
      const tabsBeforeRefresh = getTabs();
      tabsBeforeRefresh[1]!.focus();
      expect(env.docObj.activeElement).toBe(tabsBeforeRefresh[1]);
      hud.update(makeThreeFoeBattleVm({ back1Hp: 52 }));
      const tabsAfterRefresh = getTabs();
      expect(tabsAfterRefresh[1] === tabsBeforeRefresh[1]).toBe(false);
      expect(
        env.docObj.activeElement === tabsAfterRefresh[1],
        'syncTargetPopover replaceChildren must restore focus to active tab when focus was inside tabs',
      ).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('2. [P1 #1b] ExploreScene + mountHud live battle integration: [T] -> [Tab] -> ArrowRight/ArrowLeft -> [J] -> [Esc] works with ZERO manual .focus() injection', () => {
    const env = installDom();
    const uiContainer = env.host;
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as {
      create: () => void;
      update: (time: number, delta: number) => void;
      runState: RunState | null;
      currentVm: UiViewModel | null;
      selectedTargetIndex: number;
      hasManualTargetSelection: boolean;
      battleEntrance: { isActive: () => boolean };
      refreshViewModel: () => void;
      onKeyDown: (ev: KeyboardEvent) => void;
      onKeyUp: (ev: KeyboardEvent) => void;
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

      const tpl = scene.runState!.battle!.enemies[0]!;
      scene.runState = {
        ...scene.runState!,
        battle: {
          ...scene.runState!.battle!,
          enemies: [
            makeEnemy(tpl, { uid: 'foe_live_front', speciesId: 'corrode_rust', row: 'front', hp: 90 }),
            makeEnemy(tpl, { uid: 'foe_live_back', speciesId: 'seal_slip', row: 'back', hp: 80 }),
          ],
        },
      };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      // Skip battle entrance cleanly so HUD alpha reaches 1
      env.dispatchWindowKeyDown(' ', { code: 'Space' });
      scene.update(1016, 16.67);
      expect(scene.battleEntrance.isActive()).toBe(false);

      const targetPop = uiContainer.findByClass('nc-target-popover')!;
      const titleEl = targetPop.findByClass('nc-target-pop-title')!;
      const frontName = scene.currentVm!.battle!.foes[0]!.name;
      const backName = scene.currentVm!.battle!.foes[1]!.name;

      // Press [T] without any manual .focus() -> opens popover with activeElement still on BODY
      expect(env.docObj.activeElement).toBe(env.docBody);
      env.dispatchWindowKeyDown('t');
      expect(targetPop.hidden).toBe(false);
      expect(titleEl.textContent).toBe(frontName);
      expect(env.docObj.activeElement).toBe(env.docBody);

      // Press [Tab] -> ExploreScene intercepts Tab for target lock/cycle, NEVER focuses tabs
      env.dispatchWindowKeyDown('Tab', { code: 'Tab' });
      expect(env.docObj.activeElement).toBe(env.docBody);
      expect(scene.hasManualTargetSelection).toBe(true);
      if (scene.selectedTargetIndex === 0) {
        // First-press front lock (back-snipe unit): second [Tab] cycles to back (1)
        env.dispatchWindowKeyDown('Tab', { code: 'Tab' });
      }
      expect(scene.selectedTargetIndex).toBe(1);
      expect(env.docObj.activeElement).toBe(env.docBody);
      expect(titleEl.textContent).toBe(backName);

      // Now ArrowRight / ArrowLeft directly switch [T] inspected enemy with ZERO manual .focus()
      const arrowRightRes = env.dispatchWindowKeyDown('ArrowRight', { code: 'ArrowRight' });
      expect(arrowRightRes.defaultPrevented).toBe(true);
      expect(titleEl.textContent).toBe(frontName);
      expect(env.docObj.activeElement).toBe(env.docBody);

      const arrowLeftRes = env.dispatchWindowKeyDown('ArrowLeft', { code: 'ArrowLeft' });
      expect(arrowLeftRes.defaultPrevented).toBe(true);
      expect(titleEl.textContent).toBe(backName);
      expect(env.docObj.activeElement).toBe(env.docBody);

      // Press [Esc] while [T] is open -> closes [T] popover cleanly
      env.dispatchWindowKeyDown('Escape', { code: 'Escape' });
      expect(targetPop.hidden).toBe(true);

      // Re-open [T], then press [J] -> ExploreScene STILL dispatches skill immediately AND auto-closes [T]
      env.dispatchWindowKeyDown('t');
      expect(targetPop.hidden).toBe(false);
      const dispatchSpy = vi.spyOn(scene, 'dispatch');
      env.dispatchWindowKeyDown('j', { code: 'KeyJ' });
      expect(dispatchSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'use_skill', skillIndex: 0 }),
      );
      expect(targetPop.hidden).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('3. [P1 #2] resets targetPopover.scrollTop to 0 and restores ↓ 下滑更多 / --overflow cue on tab switch and close, while preserving scrollTop on same-target refresh', () => {
    const env = installDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      hud.update(makeThreeFoeBattleVm({ frontHp: 90 }));
      env.dispatchWindowKeyDown('t');

      const targetPop = env.host.findByClass('nc-target-popover')!;
      const scrollCue = targetPop.findByClass('nc-target-pop-scroll-cue')!;
      const tabsWrap = targetPop.findByClass('nc-target-pop-tabs')!;
      const getTabs = () => tabsWrap.findAll((el) => el.classList.contains('nc-target-pop-tab'));

      // Simulate 720p overflowing popover (scrollHeight=220, clientHeight=132)
      targetPop.scrollHeight = 220;
      targetPop.clientHeight = 132;
      targetPop.scrollTop = 0;
      env.flushRaf();
      expect(scrollCue.hidden).toBe(false);
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(false);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(true);

      // User scrolls to bottom -> --reached set, --overflow cleared
      targetPop.scrollTop = 90;
      targetPop.dispatch('scroll');
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(true);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(false);

      // Same-target VM refresh (HP tick) MUST preserve scrollTop while user is reading
      hud.update(makeThreeFoeBattleVm({ frontHp: 75 }));
      env.flushRaf();
      expect(targetPop.scrollTop).toBe(90);

      // Switch to next overflowing foe tab via ArrowRight -> MUST reset scrollTop = 0 & restore overflow cue!
      env.dispatchWindowKeyDown('ArrowRight');
      env.flushRaf();
      expect(targetPop.scrollTop).toBe(0);
      expect(scrollCue.hidden).toBe(false);
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(false);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(true);

      // Scroll down again, then pointer-click tab 0 -> MUST reset scrollTop = 0 & restore overflow cue!
      targetPop.scrollTop = 88;
      targetPop.dispatch('scroll');
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(false);
      getTabs()[0]!.click(1);
      env.flushRaf();
      expect(targetPop.scrollTop).toBe(0);
      expect(scrollCue.classList.contains('nc-target-pop-scroll-cue--reached')).toBe(false);
      expect(targetPop.classList.contains('nc-target-popover--overflow')).toBe(true);

      // Scroll down again, then close popover -> MUST reset scrollTop = 0
      targetPop.scrollTop = 88;
      env.dispatchWindowKeyDown('Escape');
      expect(targetPop.hidden).toBe(true);
      expect(targetPop.scrollTop).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('4. [P2 #5b] [H] battle-log filter pills preserve focus on keyboard activation (detail === 0) while blurring pointer clicks (detail > 0)', () => {
    const env = installDom();
    const hud = mountHud(env.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
      onUiSound: vi.fn(),
    });

    try {
      const sampleEvents: readonly BattleEventView[] = [
        {
          id: 'ev_hit',
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_front_1',
          value: 14,
          effectiveness: 'neutral',
          label: '命中 14',
          turn: 1,
        },
        {
          id: 'ev_break',
          kind: 'shield_break',
          sourceId: 'ally_1',
          targetId: 'foe_front_1',
          value: null,
          effectiveness: null,
          label: '护盾击破',
          turn: 1,
        },
      ];
      hud.update(makeThreeFoeBattleVm({ recentEvents: sampleEvents }));
      env.dispatchWindowKeyDown('h');

      const drawer = env.host.findByClass('nc-battle-log-drawer')!;
      expect(drawer.hidden).toBe(false);
      const filterBtns = drawer.findAll((el) => el.classList.contains('nc-battle-log-filter'));
      expect(filterBtns).toHaveLength(2);
      const allBtn = filterBtns[0]!;
      const keyBtn = filterBtns[1]!;

      // Keyboard activation (detail === 0): MUST toggle filter AND retain focus on keyBtn!
      keyBtn.focus();
      keyBtn.blurCalls = 0;
      keyBtn.click(0);
      expect(keyBtn.getAttribute('aria-pressed')).toBe('true');
      expect(keyBtn.blurCalls, 'keyboard activation must NOT blur filter button').toBe(0);
      expect(env.docObj.activeElement, 'keyboard activation must keep focus on filter pill').toBe(keyBtn);

      // Keyboard activation back to 全部 -> retains focus on allBtn
      allBtn.focus();
      allBtn.blurCalls = 0;
      allBtn.click(0);
      expect(allBtn.getAttribute('aria-pressed')).toBe('true');
      expect(allBtn.blurCalls).toBe(0);
      expect(env.docObj.activeElement).toBe(allBtn);

      // Pointer click (detail === 1) -> STILL blurs back to BODY so battle hotkeys never trap focus
      keyBtn.focus();
      keyBtn.blurCalls = 0;
      keyBtn.click(1);
      expect(keyBtn.getAttribute('aria-pressed')).toBe('true');
      expect(keyBtn.blurCalls).toBeGreaterThanOrEqual(1);
      expect(env.docObj.activeElement).toBe(env.docBody);
    } finally {
      hud.destroy();
    }
  });
});
