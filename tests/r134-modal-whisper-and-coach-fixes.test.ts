import fs from 'node:fs';
import path from 'node:path';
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
import { findForbiddenTerm } from '../src/data/index';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import { resolveBossBattleDeathCause } from '../src/sim/battle/combat';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type RunState,
  type TileKind,
} from '../src/sim/index';
import { mountHud, type HudController } from '../src/ui/hud';
import {
  buildDefeatPostmortemTip,
  createLiveViewModelSource,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
}

// =============================================================================
// Minimal Headless DOM Harness (tracks getComputedStyle for 0-LT verification)
// =============================================================================

type ListenerEntry = {
  readonly type: string;
  readonly fn: (ev: unknown) => void;
};

class FakeEl {
  public readonly tagName: string;
  public nodeType = 1;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public value = '';
  public tabIndex = 0;
  public scrollTop = 0;
  public scrollLeft = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public scrollWidth = 0;
  public clientWidth = 0;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public parentNode: FakeEl | null = null;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> & {
    setProperty: (k: string, v: string) => void;
    removeProperty: (k: string) => void;
  };
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeEl[] = [];
  public readonly listeners: ListenerEntry[] = [];
  private _textContent = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const t of tokens) if (t) set.add(t);
      this.className = [...set].join(' ');
    },
    remove: (...tokens: string[]): void => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean));
      for (const t of tokens) set.delete(t);
      this.className = [...set].join(' ');
    },
    toggle: (token: string, force?: boolean): boolean => {
      const has = this.hasToken(token);
      const next = force !== undefined ? force : !has;
      if (next) this.classList.add(token);
      else this.classList.remove(token);
      return next;
    },
    contains: (token: string): boolean => this.hasToken(token),
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    const styleObj: Record<string, string> & {
      setProperty: (k: string, v: string) => void;
      removeProperty: (k: string) => void;
    } = Object.assign({} as Record<string, string>, {
      setProperty(k: string, v: string) {
        styleObj[k] = v;
      },
      removeProperty(k: string) {
        delete styleObj[k];
      },
    });
    this.style = styleObj;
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
    return true;
  }

  public get parentElement(): FakeEl | null {
    return this.parentNode;
  }

  public hasToken(token: string): boolean {
    return this.className.split(/\s+/).filter(Boolean).includes(token);
  }

  public appendChild<T extends FakeEl>(child: T): T {
    if (child.parentNode && child.parentNode !== this) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    if (!this.children.includes(child)) {
      this.children.push(child);
    }
    child.parentNode = this;
    return child;
  }

  public replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.push({ type, fn });
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((l) => l.type === type && l.fn === fn);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatchClick(): void {
    const ev = {
      target: this,
      currentTarget: this,
      preventDefault: () => {},
      stopPropagation: () => {},
    };
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') entry.fn(ev);
    }
  }

  public contains(other: unknown): boolean {
    let cur = other as FakeEl | null | undefined;
    while (cur != null) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public closest(sel: string): FakeEl | null {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (sel === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') {
        return cur;
      }
      if (sel.startsWith('.') && cur.hasToken(sel.slice(1))) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public getContext(): null {
    return null;
  }

  public focus(): void {}
  public blur(): void {}

  public getBoundingClientRect(): {
    left: number;
    top: number;
    width: number;
    height: number;
    right: number;
    bottom: number;
  } {
    return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  }

  public findByClass(token: string): FakeEl | null {
    if (this.hasToken(token)) return this;
    for (const c of this.children) {
      const found = c.findByClass(token);
      if (found !== null) return found;
    }
    return null;
  }

  public querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (node: FakeEl): void => {
      if (sel === '[role="dialog"]' && node.getAttribute('role') === 'dialog') {
        out.push(node);
      } else if (sel.startsWith('.') && node.hasToken(sel.slice(1))) {
        out.push(node);
      }
      for (const c of node.children) walk(c);
    };
    for (const c of this.children) walk(c);
    return out;
  }
}

interface InstalledBrowserHarness {
  readonly cleanup: () => void;
  readonly body: FakeEl;
  readonly getComputedStyleCalls: () => number;
  readonly resetComputedStyleCalls: () => void;
}

function installBrowserHarness(): InstalledBrowserHarness {
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const prevGetComputedStyle = (globalThis as { getComputedStyle?: unknown }).getComputedStyle;
  const prevRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  const prevCancelRaf = (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;

  const root = new FakeEl('html');
  const body = new FakeEl('body');
  root.appendChild(body);
  let computedStyleCalls = 0;
  const fakeGetComputedStyle = (el: unknown): { display: string; visibility: string } => {
    computedStyleCalls += 1;
    const fe = el as FakeEl | null | undefined;
    return {
      display: fe?.hidden || fe?.style.display === 'none' ? 'none' : 'block',
      visibility: fe?.style.visibility === 'hidden' ? 'hidden' : 'visible',
    };
  };

  const doc = {
    documentElement: root,
    body,
    activeElement: body,
    createElement: (tag: string) => new FakeEl(tag),
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const memStore = new Map<string, string>();
  const storage = {
    getItem: (k: string) => memStore.get(k) ?? null,
    setItem: (k: string, v: string) => {
      memStore.set(k, String(v));
    },
    removeItem: (k: string) => {
      memStore.delete(k);
    },
    clear: () => {
      memStore.clear();
    },
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: '' },
    document: doc,
    localStorage: storage,
    getComputedStyle: fakeGetComputedStyle,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: (_cb: () => void) => 1,
    cancelAnimationFrame: () => {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  (globalThis as { document?: unknown }).document = doc;
  (globalThis as { window?: unknown }).window = win;
  (globalThis as { localStorage?: unknown }).localStorage = storage;
  (globalThis as { getComputedStyle?: unknown }).getComputedStyle = fakeGetComputedStyle;
  (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame =
    win.requestAnimationFrame;
  (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame =
    win.cancelAnimationFrame;

  return {
    body,
    getComputedStyleCalls: () => computedStyleCalls,
    resetComputedStyleCalls: () => {
      computedStyleCalls = 0;
    },
    cleanup: () => {
      if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
      else (globalThis as { window?: unknown }).window = prevWin;
      if (prevStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
      else (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
      if (prevGetComputedStyle === undefined) {
        delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle;
      } else {
        (globalThis as { getComputedStyle?: unknown }).getComputedStyle = prevGetComputedStyle;
      }
      if (prevRaf === undefined) {
        delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
      } else {
        (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = prevRaf;
      }
      if (prevCancelRaf === undefined) {
        delete (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
      } else {
        (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = prevCancelRaf;
      }
    },
  };
}

// =============================================================================
// Sim / Battle Helpers
// =============================================================================

function descendToFloor(initial: RunState, targetFloor: number, content: ContentPack): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const unlocked: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
      },
    };
    state = step(unlocked, { type: 'descend' }, content);
  }
  return state;
}

function stepIntoEncounter(
  state: RunState,
  targetEncounter: EncounterNode,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const approachDirs: readonly {
    readonly dx: number;
    readonly dy: number;
    readonly dir: Direction;
  }[] = [
    { dx: 0, dy: 1, dir: 'up' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: -1, dy: 0, dir: 'right' },
  ];
  const spot = approachDirs.find((d) => {
    const x = targetEncounter.pos.x + d.dx;
    const y = targetEncounter.pos.y + d.dy;
    return (
      x >= 0 &&
      x < state.dungeon.width &&
      y >= 0 &&
      y < state.dungeon.height &&
      state.dungeon.tiles[y * state.dungeon.width + x] !== 'wall' &&
      !state.dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
    );
  });
  if (spot === undefined) {
    throw new Error(`No open adjacent tile found for encounter ${targetEncounter.id}`);
  }
  const staged: RunState = {
    ...state,
    dungeon: {
      ...state.dungeon,
      playerPos: {
        x: targetEncounter.pos.x + spot.dx,
        y: targetEncounter.pos.y + spot.dy,
      },
      encounters: state.dungeon.encounters.map((e) =>
        e.id === targetEncounter.id ? e : { ...e, resolved: true },
      ),
    },
  };
  const entered = step(staged, { type: 'move', dir: spot.dir }, content);
  if (entered.phase !== 'battle' || entered.battle === null) {
    throw new Error(`Expected battle phase after stepping into ${targetEncounter.id}`);
  }
  return entered;
}

function enter3FAbyssBossBattle(
  starterParty: readonly { readonly speciesId: string }[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
): RunState {
  for (let seed = 1; seed <= 300; seed += 1) {
    const run = createRun(seed, {
      starterParty: [...starterParty],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const floor3 = descendToFloor(run, 3, CONTENT_PACK);
    const bossEnc = floor3.dungeon.encounters.find(
      (e) => !e.resolved && e.tier === 'boss' && e.speciesId === 'corrode_abyss',
    );
    if (bossEnc !== undefined) {
      return stepIntoEncounter(floor3, bossEnc, CONTENT_PACK);
    }
  }
  throw new Error('Expected deterministic seed with 3F corrode_abyss boss encounter');
}

function buildExploreRunWithCorridor(seed = 20270159): RunState {
  const base = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const width = 10;
  const height = 7;
  const tiles: TileKind[] = Array.from({ length: width * height }, (_, idx) => {
    const x = idx % width;
    const y = Math.floor(idx / width);
    return x === 0 || y === 0 || x === width - 1 || y === height - 1 ? 'wall' : 'floor';
  });
  const dungeon: DungeonFloor = {
    ...base.dungeon,
    width,
    height,
    tiles,
    visible: Array.from({ length: width * height }, () => true),
    explored: Array.from({ length: width * height }, () => true),
    playerPos: { x: 2, y: 3 },
    stairsPos: { x: 8, y: 3 },
    stairsUnlocked: true,
    encounters: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: [],
    secretRooms: [],
  };
  return {
    ...base,
    dungeon,
  };
}

let activeHarness: InstalledBrowserHarness | null = null;
afterEach(() => {
  activeHarness?.cleanup();
  activeHarness = null;
});

// =============================================================================
// Defect 1: [R134-Play-1][P1] Pure-UI modals hide & restore .nc-whisper-bar
// =============================================================================

describe('[R134-Play-1][P1] Pure-UI modals (codex, chronicle, pact_replace) hide & restore .nc-whisper-bar with 0 full HUD rebuilds', () => {
  it('mountHud.syncModalOverlayVisibility hides and restores .nc-whisper-bar (including --warn/--saved classes) with 0 getComputedStyle reads and respects VM-blocking modals', () => {
    activeHarness = installBrowserHarness();
    const container = new FakeEl('div');
    activeHarness.body.appendChild(container);
    const hud = mountHud(container as unknown as HTMLElement, {});

    try {
      expect(typeof hud.syncModalOverlayVisibility).toBe('function');

      const baseVm = projectRunStateToViewModel(buildExploreRunWithCorridor(), {
        content: CONTENT_PACK,
      });
      const warnVm: UiViewModel = {
        ...baseVm,
        saveNotice: { tone: 'warn', text: '存档写入受阻，请勿刷新页面。' },
      };

      hud.update(warnVm);
      const whisperBar = container.findByClass('nc-whisper-bar')!;
      expect(whisperBar).not.toBeNull();
      expect(whisperBar.hidden).toBe(false);
      expect(whisperBar.textContent).toBe('存档写入受阻，请勿刷新页面。');
      expect(whisperBar.className).toBe('nc-whisper-bar nc-whisper-bar--warn');

      // Explicit boolean true -> hides immediately with ZERO getComputedStyle calls (0 LT)
      activeHarness.resetComputedStyleCalls();
      hud.syncModalOverlayVisibility!(true);
      expect(activeHarness.getComputedStyleCalls()).toBe(0);
      expect(whisperBar.hidden).toBe(true);
      expect(whisperBar.textContent).toBe('');
      expect(whisperBar.title).toBe('');
      expect(whisperBar.getAttribute('aria-label')).toBeNull();
      expect(whisperBar.className).toBe('nc-whisper-bar');

      // Explicit boolean false -> restores exact cached warn whisper & class with ZERO getComputedStyle calls
      hud.syncModalOverlayVisibility!(false);
      expect(activeHarness.getComputedStyleCalls()).toBe(0);
      expect(whisperBar.hidden).toBe(false);
      expect(whisperBar.textContent).toBe('存档写入受阻，请勿刷新页面。');
      expect(whisperBar.title).toBe('存档写入受阻，请勿刷新页面。');
      expect(whisperBar.getAttribute('aria-label')).toBe('存档写入受阻，请勿刷新页面。');
      expect(whisperBar.className).toBe('nc-whisper-bar nc-whisper-bar--warn');

      // When a VM-blocking modal (base_camp) is active, syncModalOverlayVisibility(false) keeps whisper hidden
      hud.update({ ...warnVm, phase: 'base_camp' });
      expect(whisperBar.hidden).toBe(true);
      hud.syncModalOverlayVisibility!(true);
      hud.syncModalOverlayVisibility!(false);
      expect(whisperBar.hidden).toBe(true);
      expect(whisperBar.textContent).toBe('');

      // Restore normal explore -> whisper comes back; then omitted-arg fallback detects visible [role="dialog"]
      hud.update(warnVm);
      expect(whisperBar.hidden).toBe(false);
      const extDlg = new FakeEl('div');
      extDlg.setAttribute('role', 'dialog');
      container.appendChild(extDlg);
      hud.syncModalOverlayVisibility!();
      expect(whisperBar.hidden).toBe(true);
      extDlg.hidden = true;
      hud.syncModalOverlayVisibility!();
      expect(whisperBar.hidden).toBe(false);
      expect(whisperBar.textContent).toBe('存档写入受阻，请勿刷新页面。');

      // Safe no-op after destroy
      hud.destroy();
      expect(() => hud.syncModalOverlayVisibility!(true)).not.toThrow();
      expect(() => hud.syncModalOverlayVisibility!(false)).not.toThrow();
    } finally {
      hud.destroy();
    }
  });

  it('ExploreScene hides .nc-whisper-bar immediately when codexModal, chronicleModal, or pactReplaceModal opens and restores it on close without calling hud.update()', () => {
    activeHarness = installBrowserHarness();
    const uiContainer = new FakeEl('div');
    activeHarness.body.appendChild(uiContainer);

    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      dispatch(input: { type: 'move'; dir: Direction }): void;
      refreshViewModel(): void;
      toggleCodex(): void;
      openChronicle(): void;
      requestAttemptPact(): void;
      runState: RunState | null;
      baseCampOpen: boolean;
      hud: HudController | null;
      codexModal: { isOpen(): boolean; close(): void } | null;
      chronicleModal: { isOpen(): boolean; close(): void } | null;
      pactReplaceModal: { isOpen(): boolean; close(): void } | null;
    };

    try {
      scene.create();
      scene.runState = buildExploreRunWithCorridor(20270159);
      scene.refreshViewModel();

      // Move once so a real explore whisper is displayed in .nc-whisper-bar
      scene.dispatch({ type: 'move', dir: 'right' });
      const whisperBar = uiContainer.findByClass('nc-whisper-bar')!;
      expect(whisperBar).not.toBeNull();
      expect(whisperBar.hidden).toBe(false);
      const exploreWhisper = whisperBar.textContent;
      expect(exploreWhisper.length).toBeGreaterThan(0);

      // Spy on hud.update so we prove coldCodex/chronicle/pactReplace open/close trigger 0 heavy full HUD rebuilds
      const hudUpdateSpy = vi.spyOn(scene.hud!, 'update');
      activeHarness.resetComputedStyleCalls();

      // 1) Codex open -> hides whisper immediately; 0 hud.update(); 0 getComputedStyle
      scene.toggleCodex();
      expect(scene.codexModal?.isOpen()).toBe(true);
      expect(whisperBar.hidden).toBe(true);
      expect(whisperBar.textContent).toBe('');
      expect(hudUpdateSpy).toHaveBeenCalledTimes(0);
      expect(activeHarness.getComputedStyleCalls()).toBe(0);

      // Codex close via toggleCodex() -> restores whisper immediately; 0 hud.update()
      scene.toggleCodex();
      expect(scene.codexModal?.isOpen()).toBe(false);
      expect(whisperBar.hidden).toBe(false);
      expect(whisperBar.textContent).toBe(exploreWhisper);
      expect(hudUpdateSpy).toHaveBeenCalledTimes(0);

      // Codex open + close via modal's own close() (Escape/X/backdrop path -> onClose) -> hides & restores
      scene.toggleCodex();
      expect(whisperBar.hidden).toBe(true);
      scene.codexModal!.close();
      expect(whisperBar.hidden).toBe(false);
      expect(whisperBar.textContent).toBe(exploreWhisper);
      expect(hudUpdateSpy).toHaveBeenCalledTimes(0);

      // 2) Chronicle open -> hides whisper immediately; close -> restores; 0 hud.update()
      scene.openChronicle();
      expect(scene.chronicleModal?.isOpen()).toBe(true);
      expect(whisperBar.hidden).toBe(true);
      expect(whisperBar.textContent).toBe('');
      expect(hudUpdateSpy).toHaveBeenCalledTimes(0);

      scene.chronicleModal!.close();
      expect(scene.chronicleModal?.isOpen()).toBe(false);
      expect(whisperBar.hidden).toBe(false);
      expect(whisperBar.textContent).toBe(exploreWhisper);
      expect(hudUpdateSpy).toHaveBeenCalledTimes(0);

      // 3) Codex opened while baseCamp is open -> closing Codex MUST NOT leak whisper over baseCamp
      scene.baseCampOpen = true;
      scene.refreshViewModel();
      expect(whisperBar.hidden).toBe(true);
      hudUpdateSpy.mockClear();
      scene.toggleCodex();
      expect(scene.codexModal?.isOpen()).toBe(true);
      expect(whisperBar.hidden).toBe(true);
      scene.codexModal!.close();
      expect(scene.codexModal?.isOpen()).toBe(false);
      expect(whisperBar.hidden).toBe(true);
      expect(whisperBar.textContent).toBe('');
      expect(hudUpdateSpy).toHaveBeenCalledTimes(0);
      scene.baseCampOpen = false;

      // 4) Pact Replace modal in battle (full 3-member party, pact condition met)
      const battleRun = enter3FAbyssBossBattle([
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);
      const pactReadyBattle: RunState = {
        ...battleRun,
        battle: {
          ...battleRun.battle!,
          isBoss: false,
          bossState: undefined,
          enemies: [
            {
              ...battleRun.battle!.enemies[1]!,
              hp: 40,
              maxHp: 40,
              shield: 0,
            },
          ],
          pactTargetUid: battleRun.battle!.enemies[1]!.uid,
          pactFactors: {
            ...battleRun.battle!.pactFactors!,
            conditionMet: true,
            chanceBp: 4300,
          },
        },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: battleRun.party.members[0]!.uid,
            targetUid: battleRun.battle!.enemies[1]!.uid,
            skillId: 'echo_toll',
            damage: 12,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
        ],
      };
      scene.runState = pactReadyBattle;
      scene.refreshViewModel();

      expect(whisperBar.hidden).toBe(false);
      const battleWhisper = whisperBar.textContent;
      expect(battleWhisper.length).toBeGreaterThan(0);

      hudUpdateSpy.mockClear();
      activeHarness.resetComputedStyleCalls();
      scene.requestAttemptPact();
      expect(scene.pactReplaceModal?.isOpen()).toBe(true);
      expect(whisperBar.hidden).toBe(true);
      expect(whisperBar.textContent).toBe('');
      expect(hudUpdateSpy).toHaveBeenCalledTimes(0);
      expect(activeHarness.getComputedStyleCalls()).toBe(0);

      // Cancel pact_replace via its cancel button (triggers onCancel) -> restores battle whisper immediately
      const cancelBtn = uiContainer.findByClass('nc-pact-replace-cancel');
      expect(cancelBtn).not.toBeNull();
      cancelBtn!.dispatchClick();
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      expect(whisperBar.hidden).toBe(false);
      expect(whisperBar.textContent).toBe(battleWhisper);
      expect(hudUpdateSpy).toHaveBeenCalledTimes(0);
    } finally {
      scene.dispose();
    }
  });

  it('[R134-RT P1-1] closing VM-driven modals (shrineOfferModal, sanctuaryModal, settlementOverlay) via refreshViewModel() immediately restores .nc-whisper-bar with reward/choice/restart confirmation whispers', () => {
    activeHarness = installBrowserHarness();
    const uiContainer = new FakeEl('div');
    activeHarness.body.appendChild(uiContainer);

    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      refreshViewModel(): void;
      runState: RunState | null;
      shrineOfferModal: { isOpen(): boolean } | null;
      sanctuaryModal: { isOpen(): boolean } | null;
      settlementOverlay: { isOpen(): boolean } | null;
      saveNotice: { readonly tone: 'saved' | 'warn'; readonly text: string } | null;
    };

    try {
      scene.create();
      const baseExplore = buildExploreRunWithCorridor(20270160);
      const relic0 = CONTENT_PACK.relics[0]!.id;
      const relic1 = CONTENT_PACK.relics[1]!.id;
      const sanctuaryRun: RunState = {
        ...baseExplore,
        sanctuaryMode: true,
        dungeon: {
          ...baseExplore.dungeon,
          sanctuaries: [
            {
              id: 'sanc_r134',
              pos: { x: 2, y: 3 },
              used: false,
            },
          ],
        },
      };

      const whisperBar = uiContainer.findByClass('nc-whisper-bar')!;
      expect(whisperBar).not.toBeNull();

      // 1) Open shrineOfferModal -> whisper hidden; close shrineOfferModal with reward event -> whisper IMMEDIATELY visible
      scene.runState = {
        ...sanctuaryRun,
        pendingShrineOffer: { shrineId: 'shrine_r134', relicIds: [relic0, relic1] },
      };
      scene.refreshViewModel();
      expect(scene.shrineOfferModal?.isOpen()).toBe(true);
      expect(whisperBar.hidden).toBe(true);

      scene.runState = {
        ...sanctuaryRun,
        tick: sanctuaryRun.tick + 1,
        pendingShrineOffer: null,
        lastEvents: [
          { type: 'shrine_claimed', shrineId: 'shrine_r134', pos: { x: 2, y: 3 } },
          { type: 'moved', dir: 'right', from: { x: 2, y: 3 }, to: { x: 3, y: 3 }, floor: 1 },
        ],
      };
      scene.refreshViewModel();
      expect(scene.shrineOfferModal?.isOpen()).toBe(false);
      expect(whisperBar.hidden).toBe(false);
      expect(whisperBar.textContent.length).toBeGreaterThan(0);

      // 2) Chained modal transition: shrineOfferModal closes into sanctuaryModal -> whisper STAYS hidden,
      //    then closing sanctuaryModal with sanctuary_resolved event IMMEDIATELY restores whisper!
      scene.runState = {
        ...sanctuaryRun,
        tick: sanctuaryRun.tick + 2,
        pendingShrineOffer: { shrineId: 'shrine_r134_b', relicIds: [relic0, relic1] },
      };
      scene.refreshViewModel();
      expect(scene.shrineOfferModal?.isOpen()).toBe(true);
      expect(whisperBar.hidden).toBe(true);

      scene.runState = {
        ...sanctuaryRun,
        tick: sanctuaryRun.tick + 3,
        pendingShrineOffer: null,
        pendingSanctuaryId: 'sanc_r134',
      };
      scene.refreshViewModel();
      expect(scene.shrineOfferModal?.isOpen()).toBe(false);
      expect(scene.sanctuaryModal?.isOpen()).toBe(true);
      expect(whisperBar.hidden).toBe(true);

      scene.runState = {
        ...sanctuaryRun,
        tick: sanctuaryRun.tick + 4,
        pendingSanctuaryId: undefined,
        lastEvents: [
          {
            type: 'sanctuary_resolved',
            sanctuaryId: 'sanc_r134',
            choice: 'kindle',
            hostilityDelta: -8,
          },
        ],
      };
      scene.refreshViewModel();
      expect(scene.sanctuaryModal?.isOpen()).toBe(false);
      expect(whisperBar.hidden).toBe(false);
      expect(whisperBar.textContent.length).toBeGreaterThan(0);

      // 3) Open settlementOverlay (gameover) -> whisper hidden; restart into explore with notice -> whisper IMMEDIATELY visible
      scene.runState = {
        ...sanctuaryRun,
        tick: sanctuaryRun.tick + 5,
        phase: 'gameover',
        party: {
          ...sanctuaryRun.party,
          members: sanctuaryRun.party.members.map((m) => ({ ...m, hp: 0 })),
        },
        stats: {
          ...sanctuaryRun.stats,
          deathFloor: 1,
          deathCause: 'party_defeated',
        },
        lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
      };
      scene.refreshViewModel();
      expect(scene.settlementOverlay?.isOpen()).toBe(true);
      expect(whisperBar.hidden).toBe(true);

      scene.saveNotice = { tone: 'saved', text: '已开启新一轮潜行' };
      scene.runState = {
        ...baseExplore,
        tick: sanctuaryRun.tick + 6,
        phase: 'explore',
      };
      scene.refreshViewModel();
      expect(scene.settlementOverlay?.isOpen()).toBe(false);
      expect(whisperBar.hidden).toBe(false);
      expect(whisperBar.textContent).toBe('已开启新一轮潜行');
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Defect 2A: [R134-Play-2][P2] Sole surviving ally coach strip omits [1/2/3]
// =============================================================================

describe('[R134-Play-2][P2] Sole surviving ally coach strip omits impossible [1/2/3] swap advice', () => {
  function makeCorrodeBossScenario(
    modifyMembers: (members: readonly CreatureInstance[]) => readonly CreatureInstance[],
  ): { readonly state: RunState; readonly vm: UiViewModel } {
    const base = enter3FAbyssBossBattle([
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);
    const boss = base.battle!.enemies[0]!;
    const brokenEnemies = base.battle!.enemies.map((e, idx) =>
      idx === 0 ? { ...e, shield: 0 } : e,
    );
    const members = modifyMembers(base.party.members);
    const state: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 0,
        members,
      },
      battle: {
        ...base.battle!,
        enemies: brokenEnemies,
        enemyShieldBroken: true,
        brokenEnemyUids: [boss.uid],
        bossState: base.battle!.bossState
          ? { ...base.battle!.bossState, charge: null }
          : undefined,
      },
    };
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    return { state, vm };
  }

  it('preserves [1/2/3] 换阵止损 when at least one living bench ally exists', () => {
    const { state, vm } = makeCorrodeBossScenario((members) =>
      members.map((m, idx) =>
        idx === 0
          ? { ...m, hp: m.maxHp, statuses: [{ id: 'corrode', stacks: 3, duration: 2 }] }
          : m,
      ),
    );
    const hint = resolveBossBattleTacticalHint(state, vm, CONTENT_PACK);
    expect(hint).not.toBeNull();
    expect(hint!.stepTag).toBe('镇守腐毒');
    expect(hint!.text).toBe(
      '当前主战身中 3 层「腐蚀」，回合末将受重创并削甲，注意回复、叠盾或按 [1/2/3] 换阵止损！',
    );
    assertCleanPlayerCopy(hint!.text, 'multi-alive corrode coach');
  });

  it('omits [1/2/3] and 换阵 when active ally is the sole survivor (all bench allies hp <= 0, 1-member party, or sparse/null/NaN bench)', () => {
    // Case 1: 3-member party, slots 1 & 2 fainted (hp === 0), active has 3 corrode stacks
    const faintedBench = makeCorrodeBossScenario((members) =>
      members.map((m, idx) =>
        idx === 0
          ? { ...m, hp: 30, maxHp: 100, statuses: [{ id: 'corrode', stacks: 3, duration: 2 }] }
          : { ...m, hp: 0, shield: 0 },
      ),
    );
    const soleHint3 = resolveBossBattleTacticalHint(
      faintedBench.state,
      faintedBench.vm,
      CONTENT_PACK,
    );
    expect(soleHint3).not.toBeNull();
    expect(soleHint3!.stepTag).toBe('镇守腐毒');
    expect(soleHint3!.text).not.toContain('[1/2/3]');
    expect(soleHint3!.text).not.toContain('换阵');
    expect(soleHint3!.text).toContain('3 层「腐蚀」');
    expect(soleHint3!.text).toMatch(/回复|叠盾/);
    assertCleanPlayerCopy(soleHint3!.text, 'sole-survivor 3-slot corrode coach');

    // Case 2: 1-member party with 2 corrode stacks at <= 35% HP
    const oneMember = makeCorrodeBossScenario((members) => [
      { ...members[0]!, hp: 30, maxHp: 100, statuses: [{ id: 'corrode', stacks: 2, duration: 2 }] },
    ]);
    const soleHint1 = resolveBossBattleTacticalHint(oneMember.state, oneMember.vm, CONTENT_PACK);
    expect(soleHint1).not.toBeNull();
    expect(soleHint1!.stepTag).toBe('镇守腐毒');
    expect(soleHint1!.text).not.toContain('[1/2/3]');
    expect(soleHint1!.text).not.toContain('换阵');
    expect(soleHint1!.text).toContain('2 层「腐蚀」');
    assertCleanPlayerCopy(soleHint1!.text, 'sole-survivor 1-slot corrode coach');

    // Case 3: null / NaN / sparse bench slots
    const hostileBench = makeCorrodeBossScenario((members) => {
      const sparse: CreatureInstance[] = [];
      sparse[0] = {
        ...members[0]!,
        hp: 30,
        maxHp: 100,
        statuses: [{ id: 'corrode', stacks: 3, duration: 2 }],
      };
      sparse[1] = null as unknown as CreatureInstance;
      sparse[2] = { ...members[2]!, hp: Number.NaN };
      return sparse;
    });
    const hostileHint = resolveBossBattleTacticalHint(
      hostileBench.state,
      hostileBench.vm,
      CONTENT_PACK,
    );
    expect(hostileHint).not.toBeNull();
    expect(hostileHint!.stepTag).toBe('镇守腐毒');
    expect(hostileHint!.text).not.toContain('[1/2/3]');
    expect(hostileHint!.text).not.toContain('换阵');

    // Case 4: empty party -> null guard safety
    const emptyPartyState: RunState = {
      ...oneMember.state,
      party: { ...oneMember.state.party, members: [], activeIndex: 0 },
    };
    expect(() => resolveBossBattleTacticalHint(emptyPartyState, oneMember.vm, CONTENT_PACK)).not.toThrow();
    expect(resolveBossBattleTacticalHint(emptyPartyState, oneMember.vm, CONTENT_PACK)).toBeNull();
  });
});

// =============================================================================
// Defect 2B: [R134-Play-2][P2] Slain Boss + surviving adds / DOT postmortem
// =============================================================================

describe('[R134-Play-2][P2] Boss already slain postmortem attribution & non-contradictory advice', () => {
  it('resolveBossBattleDeathCause preserves living Boss attribution, but does NOT overwrite real killer or DOT when Boss is already slain (hp <= 0)', () => {
    const bossBattle = enter3FAbyssBossBattle([{ speciesId: 'echo_eave' }]);
    const bossLead = bossBattle.battle!.enemies[0]!;
    const escort = bossBattle.battle!.enemies[1]!;

    // Control: Boss ALIVE -> still credits Boss lead
    expect(
      resolveBossBattleDeathCause(true, [bossLead, escort], escort.speciesId, bossLead.uid),
    ).toBe('corrode_abyss');

    // Boss SLAIN (hp: 0), escort kills player -> credits escort, NOT dead Boss
    const deadBoss: CreatureInstance = { ...bossLead, hp: 0, shield: 0 };
    expect(
      resolveBossBattleDeathCause(true, [deadBoss, escort], escort.speciesId, deadBoss.uid),
    ).toBe('corrode_rust');

    // Boss SLAIN (hp: 0), corrode DOT kills player -> preserves 'corrode', NOT dead Boss
    expect(
      resolveBossBattleDeathCause(true, [deadBoss, escort], 'corrode', deadBoss.uid),
    ).toBe('corrode');

    // Boss SLAIN (hp: 0), generic 'party_defeated' with living add -> attributes to living add
    expect(
      resolveBossBattleDeathCause(true, [deadBoss, escort], 'party_defeated', deadBoss.uid),
    ).toBe('corrode_rust');

    // Boss SLAIN (hp: 0), generic 'party_defeated' with NO living add -> preserves 'party_defeated'
    expect(
      resolveBossBattleDeathCause(
        true,
        [deadBoss, { ...escort, hp: 0 }],
        'party_defeated',
        deadBoss.uid,
      ),
    ).toBe('party_defeated');
  });

  it('real 3F Abyss Boss battle: when Boss is already slain and surviving escort lands the killing blow, deathCause and postmortem do NOT blame the dead Boss or advise 打断蓄力', () => {
    const bossBattle = enter3FAbyssBossBattle([{ speciesId: 'echo_eave' }]);
    const bossLead = bossBattle.battle!.enemies[0]!;
    const escort = bossBattle.battle!.enemies[1]!;
    const activeAlly = bossBattle.party.members[0]!;

    // Stage: Boss lead already slain (hp=0), escort (corrode_rust) alive & fastest with lethal attack
    const stagedBattle: RunState = {
      ...bossBattle,
      party: {
        ...bossBattle.party,
        activeIndex: 0,
        members: [{ ...activeAlly, hp: 1, shield: 0, def: 0, spd: 1, statuses: [] }],
      },
      battle: {
        ...bossBattle.battle!,
        enemies: [
          { ...bossLead, hp: 0, shield: 0, spd: 2 },
          { ...escort, hp: Math.max(20, escort.hp), atk: 200, spd: 99, charge: 0 },
        ],
      },
    };

    let current: RunState = stagedBattle;
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
    source.getSnapshot(); // observes boss battle where boss is already dead (hp=0) and escort is alive

    const gameover = step(stagedBattle, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, CONTENT_PACK);
    expect(gameover.phase).toBe('gameover');
    expect(gameover.stats.deathCause).toBe('corrode_rust');
    expect(gameover.stats.deathCause).not.toBe('corrode_abyss');

    current = gameover;
    const settledVm = source.getSnapshot();
    expect(settledVm.settlement).not.toBeNull();
    expect(settledVm.settlement!.deathCauseName).toBe('锈蚀兽');
    expect(settledVm.settlement!.deathCauseName).not.toContain('渊蚀兽');

    const tip = settledVm.settlement!.defeatPostmortem ?? '';
    expect(tip.length).toBeGreaterThan(0);
    expect(tip.length).toBeLessThanOrEqual(65);
    expect(tip).toContain('镇守虽已击破');
    expect(tip).toContain('锈蚀兽');
    expect(tip).not.toContain('打断蓄力');
    expect(tip).not.toContain('渊蚀兽');
    assertCleanPlayerCopy(tip, 'slain-boss escort-kill postmortem');
  });

  it('same-turn Boss kill + residual corrode DOT gameover does NOT attribute deathCause to slain Boss or advise 打断蓄力', () => {
    const bossBattle = enter3FAbyssBossBattle([{ speciesId: 'echo_eave' }]);
    const bossLead = bossBattle.battle!.enemies[0]!;
    const escort = bossBattle.battle!.enemies[1]!;

    // Snapshot observes turn right before Boss dies (Boss still hp > 0 in lastBattleEnemies)
    const preKillBattle: RunState = {
      ...bossBattle,
      battle: {
        ...bossBattle.battle!,
        enemies: [
          { ...bossLead, hp: 5, shield: 0 },
          { ...escort, hp: 40, shield: 0 },
        ],
      },
    };
    const sameTurnGameover: RunState = {
      ...preKillBattle,
      tick: preKillBattle.tick + 1,
      phase: 'gameover',
      battle: null,
      party: {
        ...preKillBattle.party,
        members: preKillBattle.party.members.map((m) => ({ ...m, hp: 0 })),
      },
      stats: {
        ...preKillBattle.stats,
        maxFloorReached: 3,
        deathFloor: 3,
        deathCause: 'corrode',
      },
      lastEvents: [
        { type: 'unit_fainted', uid: bossLead.uid, side: 'enemy' },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };

    let current: RunState = preKillBattle;
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
    source.getSnapshot();
    current = sameTurnGameover;
    const settledVm = source.getSnapshot();

    expect(settledVm.settlement?.deathCauseName).toBe('侵蚀余毒 · 锈蚀兽');
    expect(settledVm.settlement?.deathCauseName).not.toContain('渊蚀兽');
    const tip = settledVm.settlement?.defeatPostmortem ?? '';
    expect(tip).toContain('镇守虽已击破');
    expect(tip).not.toContain('打断蓄力');
    expect(tip.length).toBeLessThanOrEqual(65);
    assertCleanPlayerCopy(tip, 'same-turn slain-boss corrode-dot postmortem');
  });

  it('live Boss defeat after player already interrupted Boss charge(s) with 0 unleashed ultimates omits contradictory 打断蓄力 advice, while uninterrupted/ultimate Boss defeats preserve existing tips', () => {
    const bossBattle = enter3FAbyssBossBattle([{ speciesId: 'echo_eave' }]);
    const bossLead = bossBattle.battle!.enemies[0]!;
    const escort = bossBattle.battle!.enemies[1]!;

    // Turn 3: player interrupted abyss_deluge charge; boss still alive
    const interruptedTurn: RunState = {
      ...bossBattle,
      tick: bossBattle.tick + 1,
      battle: {
        ...bossBattle.battle!,
        turn: 3,
        enemies: [
          { ...bossLead, hp: 55, shield: 0 },
          { ...escort, hp: 30, shield: 0 },
        ],
      },
      lastEvents: [
        {
          type: 'boss_charge_interrupted',
          bossUid: bossLead.uid,
          ultimateId: 'abyss_deluge',
          reason: 'shield_break',
          selfDamage: 20,
          weaknessApplied: 1,
          vulnerableApplied: 1,
        },
      ],
    };

    // Turn 4: player dies to corrode DOT (NOT boss_ultimate)
    const corrodeLoss: RunState = {
      ...interruptedTurn,
      tick: interruptedTurn.tick + 1,
      phase: 'gameover',
      battle: null,
      party: {
        ...interruptedTurn.party,
        members: interruptedTurn.party.members.map((m) => ({ ...m, hp: 0 })),
      },
      stats: {
        ...interruptedTurn.stats,
        maxFloorReached: 3,
        deathFloor: 3,
        deathCause: 'corrode_abyss',
      },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    };

    let current: RunState = interruptedTurn;
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
    source.getSnapshot();
    current = corrodeLoss;
    const interruptedVm = source.getSnapshot();
    const interruptedTip = interruptedVm.settlement?.defeatPostmortem ?? '';
    expect(interruptedTip.length).toBeGreaterThan(0);
    expect(interruptedTip.length).toBeLessThanOrEqual(65);
    expect(interruptedTip).not.toContain('打断蓄力');
    expect(interruptedTip).toContain('渊蚀兽');
    assertCleanPlayerCopy(interruptedTip, 'interrupted-boss attrition postmortem');

    // Control: buildDefeatPostmortemTip with bossAlreadySlain=false & 0 interrupts preserves existing f3_abyss tip
    const standardBossTip = buildDefeatPostmortemTip({
      outcome: 'defeat',
      floorReached: 3,
      battlesWon: 5,
      pactsAttempted: 2,
      pactsSucceeded: 1,
      relicsCollected: 3,
      deathCauseName: '渊蚀兽',
      wasBossDefeat: true,
      bossArchetypeId: 'f3_abyss',
      codexBoundCount: 5,
    });
    expect(standardBossTip).toContain('打断蓄力');

    // Control: direct bossAlreadySlain=true with boss name passed in deathCauseName never contradicts itself
    const slainBossNameSafe = buildDefeatPostmortemTip({
      outcome: 'defeat',
      floorReached: 3,
      battlesWon: 5,
      pactsAttempted: 2,
      pactsSucceeded: 1,
      relicsCollected: 3,
      deathCauseName: '渊蚀兽',
      wasBossDefeat: true,
      bossArchetypeId: 'f3_abyss',
      bossAlreadySlain: true,
      codexBoundCount: 5,
    });
    expect(slainBossNameSafe).not.toBeNull();
    expect(slainBossNameSafe!).toContain('镇守虽已击破');
    expect(slainBossNameSafe!).not.toContain('渊蚀兽');
    expect(slainBossNameSafe!).not.toContain('打断蓄力');
    expect(slainBossNameSafe!.length).toBeLessThanOrEqual(65);
    assertCleanPlayerCopy(slainBossNameSafe!, 'direct bossAlreadySlain fallback');
  });
});

// =============================================================================
// Static Anchor & Redline Guardrails
// =============================================================================

describe('R134 static anchor & zero-literal-star guardrails', () => {
  it('preserves critical ExploreScene static anchors and contains zero literal star characters in touched production files', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(WORKTREE_ROOT, 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const dispatchIdx = sceneSrc.indexOf('private dispatch(');
    expect(dispatchIdx).toBeGreaterThan(-1);
    expect(sceneSrc.slice(dispatchIdx, dispatchIdx + 500)).toContain(
      'this.boundOutroUnitIds.clear();',
    );

    const onUseSkillIdx = sceneSrc.indexOf('onUseSkill: (skillIndex: number) => {');
    expect(onUseSkillIdx).toBeGreaterThan(-1);
    expect(sceneSrc.slice(onUseSkillIdx, onUseSkillIdx + 700)).toContain(
      'settlementOverlay?.isOpen()',
    );

    const openIdx = sceneSrc.indexOf('this.pactReplaceModal.open({');
    expect(openIdx).toBeGreaterThan(-1);
    const openSlice = sceneSrc.slice(Math.max(0, openIdx - 600), openIdx + 450);
    expect(openSlice).toContain('targetAlreadyInCodex');
    expect(openSlice).toContain('this.currentVm.codex.entries');

    const touchedFiles = [
      'src/scenes/ExploreScene.ts',
      'src/ui/hud.ts',
      'src/scenes/sceneHelpers.ts',
      'src/sim/battle/combat.ts',
      'src/ui/liveAdapter.ts',
    ];
    for (const relPath of touchedFiles) {
      const content = fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
      expect(content, `${relPath} must not contain literal U+2605`).not.toContain('\u2605');
    }
  });
});
