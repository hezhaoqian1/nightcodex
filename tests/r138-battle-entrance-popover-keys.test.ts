/**
 * [R138-Play-1][P2] Battle Entrance `hud_fade` Popover Keys (`KeyB` / `KeyT`)
 *
 * Strict TDD regression suite covering:
 * (a) During `hud_fade` (`battleEntrance.isActive() === true`, `phase === 'arrive'`,
 *     `shouldForwardTargetCycleAfterEntranceSkip(phase) === true`, `currentBattleHudAlpha < 1`,
 *     including Cold Battle Entrance Frame N where `hudAlpha === 0` and `bindingBar.hidden === true`),
 *     pressing `KeyB` (or empty-`code` fallback `{ code: '', key: 'b' }`) skips entrance
 *     (`currentBattleHudAlpha === 1`) and opens `#nc-pact-popover` in a single keypress
 *     (zero double-toggle, zero swallowed press, normal & Boss battles, both listener orders).
 * (b) Same for `KeyT` (and empty-`code` fallback `{ code: '', key: 't' }`) opening `#nc-target-popover`
 *     during `hud_fade` in a single keypress.
 * (c) During locked earlier ceremony phases (`alert` and `wipe`, where
 *     `shouldForwardTargetCycleAfterEntranceSkip === false`), `KeyB` and `KeyT` do NOT abort
 *     normal or Boss entrance ceremonies or open popovers (`[R102-Play-1]` preserved).
 * (d) During `hud_fade`, modifier keys (`ctrlKey`/`altKey`/`metaKey`/`shiftKey`), `event.repeat: true`,
 *     IME (`isComposing: true` / `key: 'Process'`), editable targets (`<input>`/`<textarea>`),
 *     interactive targets (`<button>` as `event.target` OR `document.activeElement` with `target: null`),
 *     preview mode, and open modals (`codexModal`) do NOT trigger `KeyB`/`KeyT`.
 * (e) [R138-R2 P1/P2] Pre-flight check (`canToggleBattlePopoverAfterEntranceSkip`) gates BEFORE
 *     `preventDefault()` / `skipBattleEntrance()` so `mixerOpen`, visible external `[role="dialog"]`,
 *     `battle.binding === null`, zero living foes (`KeyT`), or `hud === null` never skip entrance or
 *     consume the key; plus `KeyT` `isGlobalHotkeyBlocked('m')` parity with `KeyB`.
 * (f) Protected static anchors in `ExploreScene.ts` (including R63 `this.currentVm.codex.entries`
 *     within `[openIdx - 600, openIdx]`), zero forbidden terms, and zero literal star glyphs.
 */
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
import type { BattleEntranceDirector } from '../src/render/battleEntrance';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { shouldForwardTargetCycleAfterEntranceSkip } from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type Direction,
  type Input,
  type RunState,
} from '../src/sim/index';
import { mountHud, type HudController } from '../src/ui/hud';
import type { UiViewModel } from '../src/ui/viewModel';

interface ExploreSceneR138Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  hud: HudController | null;
  isPreview: boolean;
  codexModal: { isOpen(): boolean; open?(): void; close?(): void } | null;
  battleEntrance: BattleEntranceDirector;
  lastSyncedBattleHudAlpha: number;
  battleEntranceSameFrameSkipMode: 'none' | 'normal' | 'boss';
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  update(time: number, delta: number): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  skipBattleEntrance(redrawNow?: boolean): void;
  syncHudPresentation(battleHudAlphaOverride?: number): void;
  toggleCodex(): void;
  create(): void;
  dispose(): void;
}

const DIR_TO_KEY: Readonly<Record<Direction, string>> = {
  right: 'ArrowRight',
  left: 'ArrowLeft',
  down: 'ArrowDown',
  up: 'ArrowUp',
};

const FORBIDDEN_TERMS_RE =
  /野兽|收服|驯兽|捕兽|精灵|捕获|捕捉|抓捕|图鉴|道馆|训练家|训练师/;

interface TrackedKeyEvent {
  readonly event: KeyboardEvent;
  readonly isDefaultPrevented: () => boolean;
}

interface KeyEventOpts {
  readonly key?: string;
  readonly repeat?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly isComposing?: boolean;
  readonly target?: EventTarget | null;
}

function makeTrackedKey(code: string, opts?: KeyEventOpts): TrackedKeyEvent {
  let prevented = false;
  const resolvedKey =
    opts?.key !== undefined
      ? opts.key
      : code === 'KeyB'
        ? 'b'
        : code === 'KeyT'
          ? 't'
          : code;
  const event = {
    code,
    key: resolvedKey,
    repeat: opts?.repeat === true,
    ctrlKey: opts?.ctrlKey === true,
    altKey: opts?.altKey === true,
    metaKey: opts?.metaKey === true,
    shiftKey: opts?.shiftKey === true,
    isComposing: opts?.isComposing === true,
    target: opts?.target ?? null,
    get defaultPrevented(): boolean {
      return prevented;
    },
    preventDefault(): void {
      prevented = true;
    },
    stopPropagation(): void {},
    stopImmediatePropagation(): void {},
  } as unknown as KeyboardEvent;
  return {
    event,
    isDefaultPrevented: () => prevented,
  };
}

function findEncounterApproach(seed = 3): {
  readonly preState: RunState;
  readonly triggerDir: Direction;
} {
  const dirs: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  let st = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    rollStarterAffixes: true,
    shrineChoiceMode: true,
  });
  const d = st.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('No unresolved encounter');
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  let pathDirs: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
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
  throw new Error('Failed to reach battle trigger step');
}

function matchesSimpleSelector(el: FakeEl, rawSelector: string): boolean {
  const parts = rawSelector.split(',');
  for (const rawPart of parts) {
    const sel = rawPart.trim();
    if (sel.length === 0) continue;
    if (sel === '[role="dialog"]') {
      if (el.getAttribute('role') === 'dialog') return true;
      continue;
    }
    if (sel === '[aria-modal="true"]') {
      if (el.getAttribute('aria-modal') === 'true') return true;
      continue;
    }
    const attrMatch = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(sel);
    if (attrMatch !== null) {
      const attrName = attrMatch[1]!;
      const expected = attrMatch[2];
      const actual = el.getAttribute(attrName);
      if (expected === undefined ? actual !== null : actual === expected) {
        return true;
      }
      continue;
    }
    if (sel.startsWith('.')) {
      if (el.classList.contains(sel.slice(1))) return true;
      continue;
    }
    if (sel.startsWith('#')) {
      if (el.id === sel.slice(1)) return true;
      continue;
    }
    if (el.tagName === sel.toUpperCase()) {
      return true;
    }
  }
  return false;
}

class FakeEl {
  public readonly tagName: string;
  public readonly nodeType = 1;
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public parentElement: FakeEl | null = null;
  public ownerDocument: { body: FakeEl } | null = null;
  public readonly style: Record<string, string> = {};
  public id = '';
  public title = '';
  public disabled = false;
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public hidden = false;
  public scrollTop = 0;
  public scrollHeight = 200;
  public clientHeight = 200;
  private _text = '';
  private _className = '';
  public readonly dataset: Record<string, string | undefined> = {};
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev?: unknown) => void>>();

  constructor(tag: string, ownerDocument: { body: FakeEl } | null = null) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDocument;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._text = val ?? '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this._className = val;
  }

  public get isConnected(): boolean {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (cur === this.ownerDocument?.body) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public readonly classList = {
    contains: (cls: string) => this._className.split(/\s+/).includes(cls),
    add: (...classes: string[]) => {
      const set = new Set(this._className.split(/\s+/).filter(Boolean));
      for (const c of classes) set.add(c);
      this._className = [...set].join(' ');
    },
    remove: (...classes: string[]) => {
      const rem = new Set(classes);
      this._className = this._className
        .split(/\s+/)
        .filter((c) => c && !rem.has(c))
        .join(' ');
    },
    toggle: (cls: string, force?: boolean) => {
      const has = this.classList.contains(cls);
      const next = force ?? !has;
      if (next) this.classList.add(cls);
      else this.classList.remove(cls);
      return next;
    },
  };

  public getContext(): null {
    return null;
  }
  public blur(): void {}
  public focus(): void {}
  public append(...nodes: FakeEl[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  public appendChild<T extends FakeEl>(node: T): T {
    if (node.parentNode) {
      const idx = node.parentNode.children.indexOf(node);
      if (idx >= 0) node.parentNode.children.splice(idx, 1);
    }
    node.parentNode = this;
    node.parentElement = this;
    if (this.ownerDocument !== null) {
      node.ownerDocument = this.ownerDocument;
    }
    this.children.push(node);
    return node;
  }
  public replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }
  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
      this.parentElement = null;
    }
  }
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'class') this._className = value;
    if (name === 'id') this.id = value;
  }
  public getAttribute(name: string): string | null {
    if (name === 'id' && this.id.length > 0) return this.id;
    return this.attrs.get(name) ?? null;
  }
  public removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name === 'id') this.id = '';
  }
  public addEventListener(type: string, fn: (ev?: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  public removeEventListener(type: string, fn: (ev?: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  public dispatch(type: string, ev: unknown = {}): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(ev);
    }
  }
  public click(): void {
    this.dispatch('click', {
      target: this,
      detail: 1,
      preventDefault: () => {},
      stopPropagation: () => {},
    });
  }
  public querySelectorAll(selector = ''): FakeEl[] {
    const out: FakeEl[] = [];
    const visit = (node: FakeEl): void => {
      for (const child of node.children) {
        if (selector.length > 0 && matchesSimpleSelector(child, selector)) {
          out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }
  public closest(selector: string): FakeEl | null {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (matchesSimpleSelector(cur, selector)) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }
  public getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  public findById(id: string): FakeEl | null {
    if (this.id === id) return this;
    for (const child of this.children) {
      const found = child.findById(id);
      if (found !== null) return found;
    }
    return null;
  }
  public findByClass(cls: string): FakeEl | null {
    if (this.classList.contains(cls)) return this;
    for (const child of this.children) {
      const found = child.findByClass(cls);
      if (found !== null) return found;
    }
    return null;
  }
}

describe('[R138-Play-1][P2] Battle Entrance `hud_fade` Popover Keys (`KeyB` / `KeyT`)', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origDocument = (globalThis as { document?: unknown }).document;
  const origNode = (globalThis as { Node?: unknown }).Node;
  const origElement = (globalThis as { Element?: unknown }).Element;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
  const origHTMLCanvasElement = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;
  const origGetComputedStyle = (globalThis as { getComputedStyle?: unknown }).getComputedStyle;

  function installGlobals(): {
    readonly body: FakeEl;
    readonly winListeners: Map<string, Array<(ev: unknown) => void>>;
    readonly setActiveElement: (el: FakeEl | null) => void;
    readonly fireWindowKey: (code: string, opts?: KeyEventOpts) => TrackedKeyEvent;
    readonly reverseWindowKeydownListeners: () => void;
  } {
    const store = new Map<string, string>();
    const winListeners = new Map<string, Array<(ev: unknown) => void>>();
    const body = new FakeEl('body');
    const fakeDoc: {
      body: FakeEl;
      activeElement: FakeEl | null;
      visibilityState: string;
      createElement: (tag: string) => FakeEl;
      getElementById: (id: string) => FakeEl | null;
      querySelectorAll: (sel: string) => FakeEl[];
      addEventListener: () => void;
      removeEventListener: () => void;
    } = {
      body,
      activeElement: body,
      visibilityState: 'visible',
      createElement: (tag: string) => new FakeEl(tag, fakeDoc),
      getElementById: (id: string) => body.findById(id),
      querySelectorAll: (sel: string) => body.querySelectorAll(sel),
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    body.ownerDocument = fakeDoc;

    const computedStyleFn = (el?: unknown) => {
      const fe = el instanceof FakeEl ? el : null;
      const hidden = fe?.hidden === true;
      const display = hidden ? 'none' : fe?.style.display || 'block';
      const visibility = fe?.style.visibility || 'visible';
      return { display, visibility };
    };

    (globalThis as { window?: unknown }).window = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      location: { search: '?new=1&seed=3' },
      matchMedia: (query: string) => ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const arr = winListeners.get(type) ?? [];
        arr.push(fn);
        winListeners.set(type, arr);
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void) => {
        const arr = winListeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      getComputedStyle: computedStyleFn,
    };
    (globalThis as { document?: unknown }).document = fakeDoc;
    (globalThis as { Node?: unknown }).Node = FakeEl;
    (globalThis as { Element?: unknown }).Element = FakeEl;
    (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeEl;
    (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = FakeEl;
    (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = FakeEl;
    (globalThis as { getComputedStyle?: unknown }).getComputedStyle = computedStyleFn;

    return {
      body,
      winListeners,
      setActiveElement: (el) => {
        fakeDoc.activeElement = el;
      },
      fireWindowKey: (code, opts) => {
        const tracked = makeTrackedKey(code, opts);
        for (const fn of [...(winListeners.get('keydown') ?? [])]) {
          fn(tracked.event);
        }
        return tracked;
      },
      reverseWindowKeydownListeners: () => {
        const arr = winListeners.get('keydown');
        if (arr && arr.length > 1) {
          arr.reverse();
        }
      },
    };
  }

  afterEach(() => {
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWindow;
    if (origDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = origDocument;
    if (origNode === undefined) delete (globalThis as { Node?: unknown }).Node;
    else (globalThis as { Node?: unknown }).Node = origNode;
    if (origElement === undefined) delete (globalThis as { Element?: unknown }).Element;
    else (globalThis as { Element?: unknown }).Element = origElement;
    if (origHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else (globalThis as { HTMLElement?: unknown }).HTMLElement = origHTMLElement;
    if (origHTMLButtonElement === undefined) {
      delete (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
    } else {
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = origHTMLButtonElement;
    }
    if (origHTMLCanvasElement === undefined) {
      delete (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;
    } else {
      (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = origHTMLCanvasElement;
    }
    if (origGetComputedStyle === undefined) {
      delete (globalThis as { getComputedStyle?: unknown }).getComputedStyle;
    } else {
      (globalThis as { getComputedStyle?: unknown }).getComputedStyle = origGetComputedStyle;
    }
  });

  function setupBattleScene(opts?: { readonly isBoss?: boolean }) {
    const env = installGlobals();
    const uiContainer = new FakeEl('div', env.body.ownerDocument);
    env.body.appendChild(uiContainer);
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR138Access;
    scene.create();

    const isBoss = opts?.isBoss === true;
    const { preState, triggerDir } = findEncounterApproach(3);
    const preparedPre = isBoss
      ? {
          ...preState,
          floor: 3,
          dungeon: {
            ...preState.dungeon,
            floorIndex: 3,
            isBossFloor: true,
            encounters: preState.dungeon.encounters.map((e) =>
              !e.resolved ? { ...e, tier: 'boss' as const, speciesId: 'corrode_abyss' } : e,
            ),
          },
        }
      : preState;
    scene.runState = preparedPre;
    scene.onKeyDown(makeTrackedKey(DIR_TO_KEY[triggerDir]).event);
    scene.onKeyUp(makeTrackedKey(DIR_TO_KEY[triggerDir]).event);
    expect(scene.runState?.phase).toBe('battle');
    expect(scene.runState?.battle?.isBoss).toBe(isBoss);
    expect(scene.battleEntrance.isActive()).toBe(true);
    expect(scene.battleEntrance.isInputLocked()).toBe(true);

    return { env, uiContainer, scene };
  }

  function advanceToHudFade(scene: ExploreSceneR138Access): void {
    let t = 1000;
    let guard = 0;
    while (guard < 160) {
      const snap = scene.battleEntrance.getSnapshot();
      if (snap.active && snap.inputLocked && snap.phase === 'arrive' && snap.hudAlpha > 0.05 && snap.hudAlpha < 1) {
        break;
      }
      scene.update(t, 16.67);
      t += 16.67;
      guard += 1;
    }
    const snap = scene.battleEntrance.getSnapshot();
    expect(snap.active).toBe(true);
    expect(snap.inputLocked).toBe(true);
    expect(snap.phase).toBe('arrive');
    expect(shouldForwardTargetCycleAfterEntranceSkip(snap.phase)).toBe(true);
    expect(snap.hudAlpha).toBeGreaterThan(0.05);
    expect(snap.hudAlpha).toBeLessThan(1);
    expect(scene.lastSyncedBattleHudAlpha).toBeLessThan(1);
  }

  function advanceToPhase(scene: ExploreSceneR138Access, targetPhase: 'alert' | 'wipe'): void {
    let t = 1000;
    let guard = 0;
    while (scene.battleEntrance.getSnapshot().phase !== targetPhase && guard < 120) {
      scene.update(t, 16.67);
      t += 16.67;
      guard += 1;
    }
    const snap = scene.battleEntrance.getSnapshot();
    expect(snap.active).toBe(true);
    expect(snap.inputLocked).toBe(true);
    expect(snap.phase).toBe(targetPhase);
    expect(shouldForwardTargetCycleAfterEntranceSkip(snap.phase)).toBe(false);
  }

  it('(a) KeyB during `hud_fade` skips entrance (hudAlpha -> 1) and opens #nc-pact-popover in a single keypress (normal & Boss, both listener orders, Cold Frame N & empty-code fallback)', () => {
    for (const isBoss of [false, true] as const) {
      for (const reverseOrder of [false, true] as const) {
        const { env, uiContainer, scene } = setupBattleScene({ isBoss });
        try {
          advanceToHudFade(scene);
          if (reverseOrder) {
            env.reverseWindowKeydownListeners();
          }

          const pactPopover = uiContainer.findById('nc-pact-popover');
          const bindingBar = uiContainer.findByClass('nc-binding-bar');
          expect(pactPopover).not.toBeNull();
          expect(bindingBar).not.toBeNull();
          expect(pactPopover!.hidden).toBe(true);

          const tickBefore = scene.runState!.tick;
          const skipSpy = vi.spyOn(scene, 'skipBattleEntrance');
          const dispatchSpy = vi.spyOn(scene, 'dispatch');

          const firstPress = env.fireWindowKey('KeyB', { key: 'b' });

          expect(
            firstPress.isDefaultPrevented(),
            `isBoss=${isBoss} reverse=${reverseOrder}: KeyB must preventDefault`,
          ).toBe(true);
          expect(skipSpy).toHaveBeenCalledTimes(1);
          expect(scene.battleEntrance.isActive()).toBe(false);
          expect(scene.battleEntrance.isInputLocked()).toBe(false);
          expect(scene.lastSyncedBattleHudAlpha).toBe(1);
          expect(bindingBar!.style.pointerEvents).not.toBe('none');
          expect(
            pactPopover!.hidden,
            `isBoss=${isBoss} reverse=${reverseOrder}: #nc-pact-popover must open on 1st KeyB (zero swallow, zero double-toggle)`,
          ).toBe(false);
          expect(pactPopover!.textContent.length).toBeGreaterThan(0);
          expect(dispatchSpy).not.toHaveBeenCalled();
          expect(scene.runState!.tick).toBe(tickBefore);
          if (isBoss) {
            expect(scene.battleEntranceSameFrameSkipMode).toBe('boss');
          }

          // Second KeyB cleanly closes #nc-pact-popover (normal toggle cycle intact)
          const secondPress = env.fireWindowKey('KeyB', { key: 'b' });
          expect(secondPress.isDefaultPrevented()).toBe(true);
          expect(pactPopover!.hidden).toBe(true);
        } finally {
          scene.dispose();
        }
      }
    }

    // Empty-code fallback (`code: ''`, `key: 'b'`) + Cold Battle Entrance Frame N (`hudAlpha === 0`, `bindingBar.hidden === true`)
    const { env, uiContainer, scene } = setupBattleScene({ isBoss: false });
    try {
      advanceToHudFade(scene);
      scene.syncHudPresentation(0);
      const bindingBar = uiContainer.findByClass('nc-binding-bar')!;
      const pactPopover = uiContainer.findById('nc-pact-popover')!;
      expect(bindingBar.hidden).toBe(true);
      expect(scene.lastSyncedBattleHudAlpha).toBe(0);
      expect(scene.hud?.canToggleBattlePopoverAfterEntranceSkip?.('pact')).toBe(true);

      const fallbackPress = env.fireWindowKey('', { key: 'b' });
      expect(fallbackPress.isDefaultPrevented()).toBe(true);
      expect(scene.battleEntrance.isActive()).toBe(false);
      expect(scene.lastSyncedBattleHudAlpha).toBe(1);
      expect(bindingBar.hidden).toBe(false);
      expect(pactPopover.hidden).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('(b) KeyT during `hud_fade` skips entrance (hudAlpha -> 1) and opens #nc-target-popover in a single keypress (normal & Boss, both listener orders, Cold Frame N & empty-code fallback)', () => {
    for (const isBoss of [false, true] as const) {
      for (const reverseOrder of [false, true] as const) {
        const { env, uiContainer, scene } = setupBattleScene({ isBoss });
        try {
          advanceToHudFade(scene);
          if (reverseOrder) {
            env.reverseWindowKeydownListeners();
          }

          const targetPopover = uiContainer.findById('nc-target-popover');
          const bindingBar = uiContainer.findByClass('nc-binding-bar');
          expect(targetPopover).not.toBeNull();
          expect(bindingBar).not.toBeNull();
          expect(targetPopover!.hidden).toBe(true);

          const tickBefore = scene.runState!.tick;
          const skipSpy = vi.spyOn(scene, 'skipBattleEntrance');
          const dispatchSpy = vi.spyOn(scene, 'dispatch');

          const firstPress = env.fireWindowKey('KeyT', { key: 't' });

          expect(
            firstPress.isDefaultPrevented(),
            `isBoss=${isBoss} reverse=${reverseOrder}: KeyT must preventDefault`,
          ).toBe(true);
          expect(skipSpy).toHaveBeenCalledTimes(1);
          expect(scene.battleEntrance.isActive()).toBe(false);
          expect(scene.battleEntrance.isInputLocked()).toBe(false);
          expect(scene.lastSyncedBattleHudAlpha).toBe(1);
          expect(bindingBar!.style.pointerEvents).not.toBe('none');
          expect(
            targetPopover!.hidden,
            `isBoss=${isBoss} reverse=${reverseOrder}: #nc-target-popover must open on 1st KeyT (zero swallow, zero double-toggle)`,
          ).toBe(false);
          expect(targetPopover!.textContent.length).toBeGreaterThan(0);
          expect(dispatchSpy).not.toHaveBeenCalled();
          expect(scene.runState!.tick).toBe(tickBefore);
          if (isBoss) {
            expect(scene.battleEntranceSameFrameSkipMode).toBe('boss');
          }

          // Second KeyT cleanly closes #nc-target-popover (normal toggle cycle intact)
          const secondPress = env.fireWindowKey('KeyT', { key: 't' });
          expect(secondPress.isDefaultPrevented()).toBe(true);
          expect(targetPopover!.hidden).toBe(true);
        } finally {
          scene.dispose();
        }
      }
    }

    // Empty-code fallback (`code: ''`, `key: 't'`) + Cold Battle Entrance Frame N (`hudAlpha === 0`, `bindingBar.hidden === true`)
    const { env, uiContainer, scene } = setupBattleScene({ isBoss: false });
    try {
      advanceToHudFade(scene);
      scene.syncHudPresentation(0);
      const bindingBar = uiContainer.findByClass('nc-binding-bar')!;
      const targetPopover = uiContainer.findById('nc-target-popover')!;
      expect(bindingBar.hidden).toBe(true);
      expect(scene.lastSyncedBattleHudAlpha).toBe(0);
      expect(scene.hud?.canToggleBattlePopoverAfterEntranceSkip?.('target')).toBe(true);

      const fallbackPress = env.fireWindowKey('', { key: 't' });
      expect(fallbackPress.isDefaultPrevented()).toBe(true);
      expect(scene.battleEntrance.isActive()).toBe(false);
      expect(scene.lastSyncedBattleHudAlpha).toBe(1);
      expect(bindingBar.hidden).toBe(false);
      expect(targetPopover.hidden).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('(c) [R102-Play-1] during locked `alert` and `wipe` phases, KeyB and KeyT NEVER abort entrance ceremony or open popovers (normal & Boss)', () => {
    for (const isBoss of [false, true] as const) {
      for (const lockedPhase of ['alert', 'wipe'] as const) {
        const { env, uiContainer, scene } = setupBattleScene({ isBoss });
        try {
          advanceToPhase(scene, lockedPhase);
          const pactPopover = uiContainer.findById('nc-pact-popover')!;
          const targetPopover = uiContainer.findById('nc-target-popover')!;
          const skipSpy = vi.spyOn(scene, 'skipBattleEntrance');

          for (const [code, key] of [
            ['KeyB', 'b'],
            ['KeyT', 't'],
          ] as const) {
            const press = env.fireWindowKey(code, { key });
            expect(press.isDefaultPrevented()).toBe(false);
            expect(
              scene.battleEntrance.isActive(),
              `isBoss=${isBoss} phase=${lockedPhase} ${code} must keep entrance active`,
            ).toBe(true);
            expect(
              scene.battleEntrance.isInputLocked(),
              `isBoss=${isBoss} phase=${lockedPhase} ${code} must keep entrance input-locked`,
            ).toBe(true);
            expect(pactPopover.hidden).toBe(true);
            expect(targetPopover.hidden).toBe(true);
          }

          expect(skipSpy).not.toHaveBeenCalled();
        } finally {
          scene.dispose();
        }
      }
    }
  });

  it('(d) during `hud_fade`, modifiers, repeat, IME (isComposing/Process), <input>/<textarea>, interactive <button> (target OR activeElement), preview mode, and open modals do NOT trigger KeyB/KeyT', () => {
    const { env, uiContainer, scene } = setupBattleScene({ isBoss: false });
    try {
      advanceToHudFade(scene);
      const pactPopover = uiContainer.findById('nc-pact-popover')!;
      const targetPopover = uiContainer.findById('nc-target-popover')!;
      const skipSpy = vi.spyOn(scene, 'skipBattleEntrance');

      const inputEl = new FakeEl('input', env.body.ownerDocument);
      const textareaEl = new FakeEl('textarea', env.body.ownerDocument);
      const buttonEl = new FakeEl('button', env.body.ownerDocument);
      env.body.appendChild(inputEl);
      env.body.appendChild(textareaEl);
      env.body.appendChild(buttonEl);

      const blockedCases: ReadonlyArray<{ readonly label: string; readonly opts: KeyEventOpts }> = [
        { label: 'ctrlKey', opts: { ctrlKey: true } },
        { label: 'altKey', opts: { altKey: true } },
        { label: 'metaKey', opts: { metaKey: true } },
        { label: 'shiftKey', opts: { shiftKey: true } },
        { label: 'repeat', opts: { repeat: true } },
        { label: 'isComposing', opts: { isComposing: true } },
        { label: 'IME Process key', opts: { key: 'Process' } },
        { label: 'input target', opts: { target: inputEl as unknown as EventTarget } },
        { label: 'textarea target', opts: { target: textareaEl as unknown as EventTarget } },
        { label: 'button interactive target', opts: { target: buttonEl as unknown as EventTarget } },
      ];

      for (const tc of blockedCases) {
        for (const [code, key] of [
          ['KeyB', 'b'],
          ['KeyT', 't'],
        ] as const) {
          const press = env.fireWindowKey(code, { key, ...tc.opts });
          expect(press.isDefaultPrevented(), `${tc.label} ${code} must NOT preventDefault`).toBe(
            false,
          );
          expect(
            scene.battleEntrance.isActive(),
            `${tc.label} ${code} must NOT skip hud_fade`,
          ).toBe(true);
          expect(scene.battleEntrance.isInputLocked()).toBe(true);
          expect(pactPopover.hidden, `${tc.label} ${code} must NOT open pact popover`).toBe(true);
          expect(targetPopover.hidden, `${tc.label} ${code} must NOT open target popover`).toBe(
            true,
          );
        }
      }

      // Active element inside <input>, <textarea>, or interactive <button> even when event.target is null
      for (const [label, activeEl] of [
        ['activeElement <input>', inputEl],
        ['activeElement <textarea>', textareaEl],
        ['activeElement <button>', buttonEl],
      ] as const) {
        env.setActiveElement(activeEl);
        for (const [code, key] of [
          ['KeyB', 'b'],
          ['KeyT', 't'],
        ] as const) {
          const press = env.fireWindowKey(code, { key, target: null });
          expect(press.isDefaultPrevented(), `${label} ${code} must NOT preventDefault`).toBe(
            false,
          );
          expect(scene.battleEntrance.isActive(), `${label} ${code} must NOT skip hud_fade`).toBe(
            true,
          );
          expect(pactPopover.hidden).toBe(true);
          expect(targetPopover.hidden).toBe(true);
        }
      }
      env.setActiveElement(env.body);

      // Preview mode must NOT trigger
      scene.isPreview = true;
      expect(env.fireWindowKey('KeyB', { key: 'b' }).isDefaultPrevented()).toBe(false);
      expect(env.fireWindowKey('KeyT', { key: 't' }).isDefaultPrevented()).toBe(false);
      expect(scene.battleEntrance.isActive()).toBe(true);
      expect(pactPopover.hidden).toBe(true);
      expect(targetPopover.hidden).toBe(true);
      scene.isPreview = false;

      // Open modal (codex) must NOT trigger
      scene.toggleCodex();
      expect(scene.codexModal?.isOpen()).toBe(true);
      expect(env.fireWindowKey('KeyB', { key: 'b' }).isDefaultPrevented()).toBe(false);
      expect(env.fireWindowKey('KeyT', { key: 't' }).isDefaultPrevented()).toBe(false);
      expect(scene.battleEntrance.isActive()).toBe(true);
      expect(pactPopover.hidden).toBe(true);
      expect(targetPopover.hidden).toBe(true);
      scene.toggleCodex();
      expect(scene.codexModal?.isOpen()).toBe(false);

      expect(skipSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });

  it('(e) [R138-R2 P1/P2] pre-flight guard prevents skipBattleEntrance/preventDefault when mixerOpen, visible external [role="dialog"], battle.binding===null, zero living foes, or hud===null; and KeyT honors isGlobalHotkeyBlocked("m")', () => {
    // 1. mixerOpen === true during hud_fade
    {
      const { env, uiContainer, scene } = setupBattleScene({ isBoss: false });
      try {
        advanceToHudFade(scene);
        const mixerBtn = uiContainer.findByClass('nc-audio-mixer-toggle')!;
        expect(mixerBtn).not.toBeNull();
        // Temporarily allow opening the real mixer popover, then restore entrance lock
        const lockSpy = vi.spyOn(scene.battleEntrance, 'isInputLocked').mockReturnValue(false);
        mixerBtn.click();
        lockSpy.mockRestore();
        const mixerPopover = uiContainer.findByClass('nc-audio-mixer-popover')!;
        expect(mixerPopover.hidden).toBe(false);

        const skipSpy = vi.spyOn(scene, 'skipBattleEntrance');
        expect(scene.hud?.canToggleBattlePopoverAfterEntranceSkip?.('pact')).toBe(false);
        expect(scene.hud?.canToggleBattlePopoverAfterEntranceSkip?.('target')).toBe(false);

        for (const [code, key] of [
          ['KeyB', 'b'],
          ['KeyT', 't'],
        ] as const) {
          const press = env.fireWindowKey(code, { key });
          expect(press.isDefaultPrevented(), `mixerOpen ${code} must NOT preventDefault`).toBe(
            false,
          );
          expect(scene.battleEntrance.isActive()).toBe(true);
          expect(scene.battleEntrance.isInputLocked()).toBe(true);
        }
        expect(skipSpy).not.toHaveBeenCalled();
      } finally {
        scene.dispose();
      }
    }

    // 2. Visible external [role="dialog"] attached to document.body (outside ExploreScene modal tracking)
    {
      const { env, uiContainer, scene } = setupBattleScene({ isBoss: false });
      try {
        advanceToHudFade(scene);
        const externalDialog = new FakeEl('div', env.body.ownerDocument);
        externalDialog.setAttribute('role', 'dialog');
        externalDialog.hidden = false;
        env.body.appendChild(externalDialog);
        expect(env.body.querySelectorAll('[role="dialog"]').includes(externalDialog)).toBe(true);

        const pactPopover = uiContainer.findById('nc-pact-popover')!;
        const targetPopover = uiContainer.findById('nc-target-popover')!;
        const skipSpy = vi.spyOn(scene, 'skipBattleEntrance');

        expect(scene.hud?.canToggleBattlePopoverAfterEntranceSkip?.('pact')).toBe(false);
        expect(scene.hud?.canToggleBattlePopoverAfterEntranceSkip?.('target')).toBe(false);

        for (const [code, key] of [
          ['KeyB', 'b'],
          ['KeyT', 't'],
        ] as const) {
          const press = env.fireWindowKey(code, { key });
          expect(
            press.isDefaultPrevented(),
            `external [role="dialog"] ${code} must NOT preventDefault`,
          ).toBe(false);
          expect(scene.battleEntrance.isActive()).toBe(true);
          expect(pactPopover.hidden).toBe(true);
          expect(targetPopover.hidden).toBe(true);
        }
        expect(skipSpy).not.toHaveBeenCalled();
      } finally {
        scene.dispose();
      }
    }

    // 3. battle.binding === null during hud_fade
    {
      const { env, uiContainer, scene } = setupBattleScene({ isBoss: false });
      try {
        advanceToHudFade(scene);
        const noBindingVm: UiViewModel = {
          ...scene.currentVm,
          battle:
            scene.currentVm.battle != null
              ? {
                  ...scene.currentVm.battle,
                  binding: null,
                }
              : null,
        };
        scene.hud!.update(noBindingVm, { battleHudAlpha: scene.lastSyncedBattleHudAlpha });

        const pactPopover = uiContainer.findById('nc-pact-popover')!;
        const targetPopover = uiContainer.findById('nc-target-popover')!;
        const skipSpy = vi.spyOn(scene, 'skipBattleEntrance');

        expect(scene.hud?.canToggleBattlePopoverAfterEntranceSkip?.('pact')).toBe(false);
        expect(scene.hud?.canToggleBattlePopoverAfterEntranceSkip?.('target')).toBe(false);

        for (const [code, key] of [
          ['KeyB', 'b'],
          ['KeyT', 't'],
        ] as const) {
          const press = env.fireWindowKey(code, { key });
          expect(press.isDefaultPrevented(), `binding=null ${code} must NOT preventDefault`).toBe(
            false,
          );
          expect(scene.battleEntrance.isActive()).toBe(true);
          expect(pactPopover.hidden).toBe(true);
          expect(targetPopover.hidden).toBe(true);
        }
        expect(skipSpy).not.toHaveBeenCalled();
      } finally {
        scene.dispose();
      }
    }

    // 4. Zero living foes during hud_fade -> KeyT pre-flight returns false (no skip / no preventDefault)
    {
      const { env, uiContainer, scene } = setupBattleScene({ isBoss: false });
      try {
        advanceToHudFade(scene);
        const deadFoesVm: UiViewModel = {
          ...scene.currentVm,
          battle:
            scene.currentVm.battle != null
              ? {
                  ...scene.currentVm.battle,
                  foes: scene.currentVm.battle.foes.map((foe) => ({
                    ...foe,
                    hp: 0,
                  })),
                }
              : null,
        };
        scene.hud!.update(deadFoesVm, { battleHudAlpha: scene.lastSyncedBattleHudAlpha });

        const targetPopover = uiContainer.findById('nc-target-popover')!;
        const skipSpy = vi.spyOn(scene, 'skipBattleEntrance');

        expect(scene.hud?.canToggleBattlePopoverAfterEntranceSkip?.('target')).toBe(false);
        const press = env.fireWindowKey('KeyT', { key: 't' });
        expect(press.isDefaultPrevented()).toBe(false);
        expect(scene.battleEntrance.isActive()).toBe(true);
        expect(targetPopover.hidden).toBe(true);
        expect(skipSpy).not.toHaveBeenCalled();
      } finally {
        scene.dispose();
      }
    }

    // 5. hud === null during hud_fade -> neither KeyB nor KeyT skips or preventsDefault
    {
      const { env, scene } = setupBattleScene({ isBoss: false });
      const origHud = scene.hud;
      try {
        advanceToHudFade(scene);
        scene.hud = null;
        const skipSpy = vi.spyOn(scene, 'skipBattleEntrance');

        for (const [code, key] of [
          ['KeyB', 'b'],
          ['KeyT', 't'],
        ] as const) {
          const press = env.fireWindowKey(code, { key });
          expect(press.isDefaultPrevented(), `hud=null ${code} must NOT preventDefault`).toBe(
            false,
          );
          expect(scene.battleEntrance.isActive()).toBe(true);
        }
        expect(skipSpy).not.toHaveBeenCalled();
      } finally {
        scene.hud = origHud;
        scene.dispose();
      }
    }

    // 6. [R138-R2 P2] KeyT parity with KeyB: isGlobalHotkeyBlocked('m') === true blocks KeyT & toggleTargetPopover()
    {
      const { env, scene } = setupBattleScene({ isBoss: false });
      try {
        const vm = scene.currentVm;
        const standaloneHost = new FakeEl('div', env.body.ownerDocument);
        env.body.appendChild(standaloneHost);
        let blocked = true;
        const hud = mountHud(standaloneHost as unknown as HTMLElement, {
          isGlobalHotkeyBlocked: (k) => k === 'm' && blocked,
        });
        try {
          hud.update(vm, { battleHudAlpha: 1 });
          const targetPopover = standaloneHost.findById('nc-target-popover')!;
          expect(targetPopover.hidden).toBe(true);

          // Blocked via isGlobalHotkeyBlocked('m') -> both controller method and window KeyT stay blocked
          expect(hud.toggleTargetPopover?.()).toBe(false);
          expect(targetPopover.hidden).toBe(true);

          const blockedPress = makeTrackedKey('KeyT', { key: 't' });
          const lastListener = env.winListeners.get('keydown')?.at(-1);
          expect(lastListener).toBeDefined();
          lastListener!(blockedPress.event);
          expect(blockedPress.isDefaultPrevented()).toBe(false);
          expect(targetPopover.hidden).toBe(true);

          // Once unblocked -> KeyT toggles open cleanly
          blocked = false;
          const openPress = makeTrackedKey('KeyT', { key: 't' });
          lastListener!(openPress.event);
          expect(openPress.isDefaultPrevented()).toBe(true);
          expect(targetPopover.hidden).toBe(false);
        } finally {
          hud.destroy();
        }
      } finally {
        scene.dispose();
      }
    }
  });

  it('(f) preserves protected ExploreScene.ts static anchors (including R63 codex.entries), zero forbidden terms, and zero literal star glyphs', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const hudSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/hud.ts'), 'utf8');

    // Protected anchor: boundOutroUnitIds.clear() within dispatchStart + 500
    const dispatchStart = sceneSrc.indexOf('private dispatch(');
    expect(dispatchStart).toBeGreaterThan(-1);
    const boundClearIdx = sceneSrc.indexOf('this.boundOutroUnitIds.clear();', dispatchStart);
    expect(boundClearIdx).toBeGreaterThan(dispatchStart);
    expect(boundClearIdx - dispatchStart).toBeLessThanOrEqual(500);

    // Protected anchor: settlementOverlay?.isOpen() in onUseSkill
    const onUseSkillIdx = sceneSrc.indexOf('onUseSkill:');
    expect(onUseSkillIdx).toBeGreaterThan(-1);
    expect(sceneSrc.slice(onUseSkillIdx, onUseSkillIdx + 400)).toContain(
      'settlementOverlay?.isOpen()',
    );

    // Protected anchor: R63 canonical `this.currentVm.codex.entries` within [openIdx - 600, openIdx]
    const openIdx = sceneSrc.indexOf('pactReplaceModal.open({');
    expect(openIdx).toBeGreaterThan(-1);
    expect(sceneSrc.slice(Math.max(0, openIdx - 600), openIdx)).toContain(
      'this.currentVm.codex.entries',
    );

    // Zero forbidden terms or literal U+2605 in modified sources
    for (const [label, src] of [
      ['src/scenes/ExploreScene.ts', sceneSrc],
      ['src/ui/hud.ts', hudSrc],
    ] as const) {
      expect(src.includes('\u2605'), `${label} must not contain literal U+2605`).toBe(false);
      expect(FORBIDDEN_TERMS_RE.test(src), `${label} must not contain forbidden terms`).toBe(false);
    }
  });
});
