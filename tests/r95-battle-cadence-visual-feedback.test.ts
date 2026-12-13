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
import {
  BATTLE_TURN_CADENCE_REDUCED_SEC,
  BATTLE_TURN_CADENCE_SEC,
  ExploreScene,
  type DeferredBattleTurnAction,
} from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type Direction,
  type Input,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { mountHud, type HudController } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

interface ExploreSceneR95Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  hud: HudController | null;
  battleEntrance: BattleEntranceDirector;
  battleTurnCadenceRemainingSec: number;
  deferredBattleTurnAction: DeferredBattleTurnAction | null;
  lastDispatchedBattleTurnAction: DeferredBattleTurnAction | null;
  baseCampOpen: boolean;
  reducedMotion: boolean;
  cleanedUp: boolean;
  codexModal: { isOpen(): boolean; close?(): void; destroy?(): void } | null;
  settlementOverlay: { isOpen(): boolean; update?(): void; close?(): void; destroy?(): void } | null;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  handleWindowBlur(): void;
  handleVisibilityChange(): void;
  toggleMotionMode(): void;
  update(time: number, delta: number): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  refreshViewModel(): void;
  clearDeferredBattleTurnAction(resetCadence?: boolean): void;
  teardownResources(disposeAudio: boolean): void;
  create(): void;
  dispose(): void;
}

const DIR_TO_KEY: Readonly<Record<Direction, string>> = {
  right: 'ArrowRight',
  left: 'ArrowLeft',
  down: 'ArrowDown',
  up: 'ArrowUp',
};

function makeKey(code: string, repeat = false, shiftKey = false): KeyboardEvent {
  return {
    code,
    key: code,
    repeat,
    shiftKey,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {},
  } as unknown as KeyboardEvent;
}

function findEncounterApproach(
  seed: number,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
): { readonly preState: RunState; readonly triggerDir: Direction } {
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  let st = createRun(seed, {
    starterParty,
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
    if (next.phase === 'battle') {
      return { preState: st, triggerDir: dir };
    }
    st = next;
  }
  throw new Error('Failed to reach battle trigger step');
}

class FakeEl {
  public readonly tagName: string;
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public readonly style: Record<string, string> = {};
  public textContent = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public rectReads = 0;
  public domWrites = 0;
  public blurCalls = 0;
  public focusCalls = 0;
  private _className = '';
  private readonly rawDataset: Record<string, string | undefined> = {};
  public readonly dataset: Record<string, string | undefined>;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev?: unknown) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    this.dataset = new Proxy(this.rawDataset, {
      set: (target, prop, value) => {
        this.domWrites += 1;
        target[String(prop)] = String(value);
        return true;
      },
      deleteProperty: (target, prop) => {
        this.domWrites += 1;
        delete target[String(prop)];
        return true;
      },
    });
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this.domWrites += 1;
    this._className = val;
  }

  public readonly classList = {
    contains: (cls: string) => this._className.split(/\s+/).includes(cls),
    add: (...classes: string[]) => {
      this.domWrites += 1;
      const set = new Set(this._className.split(/\s+/).filter(Boolean));
      for (const c of classes) set.add(c);
      this._className = [...set].join(' ');
    },
    remove: (...classes: string[]) => {
      this.domWrites += 1;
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

  public blur(): void {
    this.blurCalls += 1;
  }

  public focus(): void {
    this.focusCalls += 1;
  }

  public append(...nodes: FakeEl[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  public appendChild<T extends FakeEl>(node: T): T {
    node.parentNode = this;
    this.children.push(node);
    return node;
  }

  public replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public setAttribute(name: string, value: string): void {
    this.domWrites += 1;
    this.attrs.set(name, value);
    if (name === 'class') this._className = value;
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.domWrites += 1;
    this.attrs.delete(name);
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

  public querySelectorAll(): FakeEl[] {
    return [];
  }

  public getBoundingClientRect() {
    this.rectReads += 1;
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  public findAllByClass(cls: string, out: FakeEl[] = []): FakeEl[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const child of this.children) {
      child.findAllByClass(cls, out);
    }
    return out;
  }

  public findByClass(cls: string): FakeEl | null {
    return this.findAllByClass(cls)[0] ?? null;
  }
}

class BareStubEl {
  public readonly tagName: string;
  public readonly children: BareStubEl[] = [];
  public readonly style: Record<string, string> = {};
  public className = '';
  public textContent = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public width = 0;
  public height = 0;
  // Intentionally omit `dataset`, `classList`, `setAttribute`, `removeAttribute` on battleActions test
  public readonly dataset?: Record<string, string | undefined>;
  public readonly classList?: {
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    toggle: (c: string, f?: boolean) => boolean;
    contains: (c: string) => boolean;
  };
  public setAttribute?: (k: string, v: string) => void;
  public removeAttribute?: (k: string) => void;

  constructor(tag: string, stripOps = false) {
    this.tagName = tag.toUpperCase();
    if (!stripOps) {
      this.dataset = {};
      this.classList = {
        contains: (cls: string) => this.className.split(/\s+/).includes(cls),
        add: (...classes: string[]) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of classes) set.add(c);
          this.className = [...set].join(' ');
        },
        remove: (...classes: string[]) => {
          const rem = new Set(classes);
          this.className = this.className
            .split(/\s+/)
            .filter((c) => c && !rem.has(c))
            .join(' ');
        },
        toggle: (cls: string, force?: boolean) => {
          const has = this.classList!.contains(cls);
          const next = force ?? !has;
          if (next) this.classList!.add(cls);
          else this.classList!.remove(cls);
          return next;
        },
      };
      this.setAttribute = () => {};
      this.removeAttribute = () => {};
    }
  }

  public appendChild<T extends BareStubEl>(node: T): T {
    this.children.push(node);
    return node;
  }
  public replaceChildren(...nodes: BareStubEl[]): void {
    this.children.length = 0;
    this.children.push(...nodes);
  }
  public remove(): void {}
  public getContext(): null {
    return null;
  }
  public addEventListener(): void {}
  public removeEventListener(): void {}
}

function stepFrames(scene: ExploreSceneR95Access, totalMs: number, stepMs = 20): void {
  const frames = Math.floor(totalMs / stepMs);
  let t = 2000;
  for (let i = 0; i < frames; i += 1) {
    scene.update(t, stepMs);
    t += stepMs;
  }
  const rem = totalMs - frames * stepMs;
  if (rem > 0.001) {
    scene.update(t, rem);
  }
}

describe('R95 — Battle 180ms Cadence Lock Visual Readiness Feedback', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origDocument = (globalThis as { document?: unknown }).document;
  const origNode = (globalThis as { Node?: unknown }).Node;
  const origElement = (globalThis as { Element?: unknown }).Element;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
  const origHTMLCanvasElement = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;

  let fakeVisibilityState: 'visible' | 'hidden' = 'visible';

  function installGlobals(): { readonly activeElementRef: { current: FakeEl | null } } {
    fakeVisibilityState = 'visible';
    const activeElementRef: { current: FakeEl | null } = { current: null };
    const store = new Map<string, string>();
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
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const fakeDoc = {
      body: new FakeEl('body'),
      get activeElement() {
        return activeElementRef.current;
      },
      get visibilityState() {
        return fakeVisibilityState;
      },
      createElement: (tag: string) => new FakeEl(tag),
      getElementById: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as { document?: unknown }).document = fakeDoc;
    (globalThis as { Node?: unknown }).Node = FakeEl;
    (globalThis as { Element?: unknown }).Element = FakeEl;
    (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeEl;
    (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = FakeEl;
    (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = FakeEl;
    return { activeElementRef };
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
  });

  function enterUnlockedBattle(scene: ExploreSceneR95Access, seed = 3): void {
    const { preState, triggerDir } = findEncounterApproach(seed);
    scene.runState = preState;
    scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
    scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
    expect(scene.runState?.phase).toBe('battle');
    stepFrames(scene, 1100, 20);
    expect(scene.battleEntrance.isActive()).toBe(false);
    expect(scene.battleEntrance.isInputLocked()).toBe(false);
    const b = scene.runState!.battle!;
    scene.runState = {
      ...scene.runState!,
      party: {
        ...scene.runState!.party,
        members: scene.runState!.party.members.map((m) => ({
          ...m,
          hp: Math.max(m.hp, 200),
          maxHp: Math.max(m.maxHp, 200),
        })),
      },
      battle: {
        ...b,
        enemies: b.enemies.map((e) => ({ ...e, hp: 250, maxHp: 250 })),
      },
    };
    scene.refreshViewModel();
    expect(scene.runState!.battle!.turn).toBe(1);
    expect(scene.battleTurnCadenceRemainingSec).toBe(0);
  }

  it('HudController.setBattleCadenceLocked toggles data-cadence-locked + .is-cadence-locked on transition only, never disables buttons or shifts focus, performs 0 reflow reads, and clears on non-battle/outro/destroy', () => {
    const { activeElementRef } = installGlobals();
    const host = new FakeEl('div');
    const hud = mountHud(host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      expect(typeof hud.setBattleCadenceLocked).toBe('function');

      const { preState, triggerDir } = findEncounterApproach(3);
      const battleState = step(preState, { type: 'move', dir: triggerDir }, CONTENT_PACK);
      const battleVm = projectRunStateToViewModel(battleState, { content: CONTENT_PACK });
      const exploreVm = projectRunStateToViewModel(preState, { content: CONTENT_PACK });

      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });

      const battleActions = host.findByClass('nc-battle-actions');
      expect(battleActions).not.toBeNull();
      const actionBtns = battleActions!.findAllByClass('nc-battle-action-btn');
      const skillBtn0 = actionBtns.find((b) => b.dataset.skillSlot === '0')!;
      const skillBtn1 = actionBtns.find((b) => b.dataset.skillSlot === '1')!;
      expect(skillBtn0).toBeDefined();
      expect(skillBtn1).toBeDefined();
      expect(skillBtn0.disabled).toBe(false);
      const disabledBeforeLock = actionBtns.map((b) => b.disabled);

      // Simulate focus on skillBtn0 before locking
      activeElementRef.current = skillBtn0;
      const writesBeforeLock = battleActions!.domWrites;
      const rectReadsBefore = battleActions!.rectReads;

      // 1. Transition false -> true sets attribute, sweep parity ('a'), and class without disabling or blurring
      hud.setBattleCadenceLocked!(true);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);
      expect(battleActions!.classList.contains('is-cadence-locked--alt')).toBe(false);
      expect(battleActions!.dataset.cadenceLocked).toBe('true');
      expect(battleActions!.getAttribute('data-cadence-locked')).toBe('true');
      expect(battleActions!.dataset.cadenceSweep).toBe('a');
      expect(battleActions!.getAttribute('data-cadence-sweep')).toBe('a');
      expect(battleActions!.domWrites).toBeGreaterThan(writesBeforeLock);
      expect(battleActions!.rectReads).toBe(rectReadsBefore);
      expect(actionBtns.map((b) => b.disabled)).toEqual(disabledBeforeLock);
      expect(skillBtn0.disabled).toBe(false);
      expect(skillBtn0.blurCalls).toBe(0);
      expect(activeElementRef.current).toBe(skillBtn0);

      // 2. Repeated setBattleCadenceLocked(true) / (true, 'a') performs 0 redundant DOM writes
      const writesAfterFirstLock = battleActions!.domWrites;
      hud.setBattleCadenceLocked!(true);
      hud.setBattleCadenceLocked!(true, 'a');
      expect(battleActions!.domWrites).toBe(writesAfterFirstLock);

      // 2b. Switching parity 'a' -> 'b' while locked toggles only alt class + sweep attr (0 reflow, 0 redundant writes on repeat)
      hud.setBattleCadenceLocked!(true, 'b');
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);
      expect(battleActions!.classList.contains('is-cadence-locked--alt')).toBe(true);
      expect(battleActions!.dataset.cadenceSweep).toBe('b');
      expect(battleActions!.getAttribute('data-cadence-sweep')).toBe('b');
      expect(battleActions!.rectReads).toBe(rectReadsBefore);
      const writesAfterParityB = battleActions!.domWrites;
      hud.setBattleCadenceLocked!(true, 'b');
      hud.setBattleCadenceLocked!(true);
      expect(battleActions!.domWrites).toBe(writesAfterParityB);

      // 3. Normal live-battle hud.update preserves active cadence lock and parity
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);
      expect(battleActions!.classList.contains('is-cadence-locked--alt')).toBe(true);
      expect(battleActions!.dataset.cadenceLocked).toBe('true');
      expect(battleActions!.dataset.cadenceSweep).toBe('b');

      // 4. Transition true -> false cleanly clears both lock and parity attributes & classes
      const writesBeforeUnlock = battleActions!.domWrites;
      hud.setBattleCadenceLocked!(false);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(false);
      expect(battleActions!.classList.contains('is-cadence-locked--alt')).toBe(false);
      expect(battleActions!.dataset.cadenceLocked).toBeUndefined();
      expect(battleActions!.dataset.cadenceSweep).toBeUndefined();
      expect(battleActions!.getAttribute('data-cadence-locked')).toBeNull();
      expect(battleActions!.getAttribute('data-cadence-sweep')).toBeNull();
      expect(battleActions!.domWrites).toBeGreaterThan(writesBeforeUnlock);
      expect(battleActions!.rectReads).toBe(rectReadsBefore);

      // 5. Repeated setBattleCadenceLocked(false) performs 0 redundant DOM writes
      const writesAfterUnlock = battleActions!.domWrites;
      hud.setBattleCadenceLocked!(false);
      hud.setBattleCadenceLocked!(false);
      expect(battleActions!.domWrites).toBe(writesAfterUnlock);

      // 6. Leaving live battle / entering outro / entering preview / entrance alpha < 1 automatically clears lock
      //    Each transition verifies non-vacuous locked=true BEFORE triggering auto-clear!
      hud.setBattleCadenceLocked!(true);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);
      expect(battleActions!.getAttribute('data-cadence-locked')).toBe('true');
      hud.update(battleVm, { isPreview: false, inBattleOutro: true, battleHudAlpha: 1 });
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(false);
      expect(battleActions!.getAttribute('data-cadence-locked')).toBeNull();
      expect(battleActions!.getAttribute('data-cadence-sweep')).toBeNull();

      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });
      hud.setBattleCadenceLocked!(true);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);
      expect(battleActions!.getAttribute('data-cadence-locked')).toBe('true');
      hud.update(battleVm, { isPreview: true, battleHudAlpha: 1 });
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(false);
      expect(battleActions!.dataset.cadenceLocked).toBeUndefined();
      expect(battleActions!.getAttribute('data-cadence-locked')).toBeNull();

      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });
      hud.setBattleCadenceLocked!(true);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);
      expect(battleActions!.getAttribute('data-cadence-locked')).toBe('true');
      hud.update(exploreVm, { isPreview: false });
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(false);
      expect(battleActions!.dataset.cadenceLocked).toBeUndefined();

      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });
      hud.setBattleCadenceLocked!(true);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);
      expect(battleActions!.getAttribute('data-cadence-locked')).toBe('true');
      hud.setBattleHudAlpha!(0.4);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(false);
      expect(battleActions!.getAttribute('data-cadence-locked')).toBeNull();

      // 7. destroy() clears lock and ignores later calls safely
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });
      hud.setBattleCadenceLocked!(true);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);
      expect(battleActions!.getAttribute('data-cadence-locked')).toBe('true');
      hud.destroy();
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(false);
      expect(battleActions!.dataset.cadenceLocked).toBeUndefined();
      expect(battleActions!.getAttribute('data-cadence-locked')).toBeNull();
      expect(battleActions!.getAttribute('data-cadence-sweep')).toBeNull();
      expect(() => hud.setBattleCadenceLocked!(true)).not.toThrow();
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('HudController.setBattleCadenceLocked is safe on bare/minimal DOM stubs lacking dataset, classList, setAttribute, and removeAttribute', () => {
    installGlobals();
    let battleActionsNode: BareStubEl | null = null;
    const bareDoc = {
      body: new BareStubEl('body'),
      visibilityState: 'visible',
      createElement: (tag: string) => new BareStubEl(tag),
      getElementById: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as { document?: unknown }).document = bareDoc;
    (globalThis as { HTMLElement?: unknown }).HTMLElement = BareStubEl;
    (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = BareStubEl;
    (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = BareStubEl;

    const host = new BareStubEl('div');
    const hud = mountHud(host as unknown as HTMLElement);
    try {
      const findBattleActions = (node: BareStubEl): BareStubEl | null => {
        if (node.className.split(/\s+/).includes('nc-battle-actions')) return node;
        for (const c of node.children) {
          const hit = findBattleActions(c);
          if (hit) return hit;
        }
        return null;
      };
      battleActionsNode = findBattleActions(host);
      expect(battleActionsNode).not.toBeNull();

      // Strip dataset, classList, setAttribute, removeAttribute to simulate barest stub
      const bare = battleActionsNode as unknown as Record<string, unknown>;
      delete bare.dataset;
      delete bare.classList;
      delete bare.setAttribute;
      delete bare.removeAttribute;

      expect(() => hud.setBattleCadenceLocked!(true)).not.toThrow();
      expect(battleActionsNode!.className.split(/\s+/)).toContain('is-cadence-locked');

      expect(() => hud.setBattleCadenceLocked!(false)).not.toThrow();
      expect(battleActionsNode!.className.split(/\s+/)).not.toContain('is-cadence-locked');
    } finally {
      hud.destroy();
    }
  });

  it('HudController.setBattleCadenceLocked and destroy() survive frozen/throwing dataset, classList, setAttribute, and removeAttribute stubs without aborting teardown', () => {
    installGlobals();
    const host = new FakeEl('div');
    const hud = mountHud(host as unknown as HTMLElement);
    const battleActions = host.findByClass('nc-battle-actions');
    expect(battleActions).not.toBeNull();
    expect(host.children.length).toBeGreaterThan(0);

    // Lock cleanly first, then poison dataset (frozen), classList, setAttribute & removeAttribute
    hud.setBattleCadenceLocked!(true, 'a');
    expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);

    Object.defineProperty(battleActions!, 'dataset', {
      value: Object.freeze({ cadenceLocked: 'true', cadenceSweep: 'a' }),
      configurable: true,
    });
    Object.defineProperty(battleActions!, 'classList', {
      value: {
        contains: () => {
          throw new Error('throwing classList.contains');
        },
        add: () => {
          throw new Error('throwing classList.add');
        },
        remove: () => {
          throw new Error('throwing classList.remove');
        },
        toggle: () => {
          throw new Error('throwing classList.toggle');
        },
      },
      configurable: true,
    });
    battleActions!.setAttribute = () => {
      throw new Error('throwing setAttribute');
    };
    battleActions!.removeAttribute = () => {
      throw new Error('throwing removeAttribute');
    };

    // Parity switch, unlock, re-lock, and destroy() must NEVER throw or abort DOM teardown
    expect(() => hud.setBattleCadenceLocked!(true, 'b')).not.toThrow();
    expect(() => hud.setBattleCadenceLocked!(false)).not.toThrow();
    expect(() => hud.setBattleCadenceLocked!(true, 'a')).not.toThrow();
    expect(() => hud.destroy()).not.toThrow();
    // Crucial: root.remove() & relicToastLayer.remove() ran to completion (host detached cleanly!)
    expect(host.children.length).toBe(0);
  });

  it('ExploreScene arms visual cadence lock on battle action, keeps buttons clickable for distinct follow-up chaining, does 0 per-frame churn, and unlocks at 180ms (or 80ms in reducedMotion)', () => {
    installGlobals();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR95Access;

    try {
      scene.create();
      enterUnlockedBattle(scene, 3);

      const battleActions = uiContainer.findByClass('nc-battle-actions');
      expect(battleActions).not.toBeNull();
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(false);
      expect(battleActions!.getAttribute('data-cadence-locked')).toBeNull();

      const skillBtns = uiContainer.findAllByClass('nc-battle-action-btn');
      const skillBtn0 = skillBtns.find((el) => el.dataset.skillSlot === '0')!;
      const skillBtn1 = skillBtns.find((el) => el.dataset.skillSlot === '1')!;
      expect(skillBtn0.disabled).toBe(false);
      expect(skillBtn1).toBeDefined();

      const cadenceSpy = vi.spyOn(scene.hud!, 'setBattleCadenceLocked');

      // 1. Dispatch [J] -> arms 180ms cadence & immediately locks visual indicator with sweep parity 'a'
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);
      expect(battleActions!.classList.contains('is-cadence-locked--alt')).toBe(false);
      expect(battleActions!.dataset.cadenceLocked).toBe('true');
      expect(battleActions!.getAttribute('data-cadence-locked')).toBe('true');
      expect(battleActions!.dataset.cadenceSweep).toBe('a');
      expect(battleActions!.getAttribute('data-cadence-sweep')).toBe('a');
      expect(skillBtn0.disabled).toBe(false);
      expect(cadenceSpy).toHaveBeenCalledTimes(1);
      expect(cadenceSpy).toHaveBeenLastCalledWith(true, 'a');

      // 2. Stepping frames inside 180ms causes 0 redundant HUD calls or DOM writes on battleActions;
      //    accidental repeat [J] bounce inside <=45ms is STILL absorbed!
      const writesMidLock = battleActions!.domWrites;
      stepFrames(scene, 40, 20);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(0.14, 3);
      expect(cadenceSpy).toHaveBeenCalledTimes(1);
      expect(battleActions!.domWrites).toBe(writesMidLock);

      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);

      stepFrames(scene, 60, 20);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(0.08, 3);
      expect(cadenceSpy).toHaveBeenCalledTimes(1);
      expect(battleActions!.domWrites).toBe(writesMidLock);

      // 3. Cadence reaches 0 at 180ms -> unlocks visual indicator cleanly with 1 transition call
      stepFrames(scene, 80, 20);
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(false);
      expect(battleActions!.classList.contains('is-cadence-locked--alt')).toBe(false);
      expect(battleActions!.dataset.cadenceLocked).toBeUndefined();
      expect(battleActions!.dataset.cadenceSweep).toBeUndefined();
      expect(battleActions!.getAttribute('data-cadence-locked')).toBeNull();
      expect(battleActions!.getAttribute('data-cadence-sweep')).toBeNull();
      expect(cadenceSpy).toHaveBeenCalledTimes(2);
      expect(cadenceSpy).toHaveBeenLastCalledWith(false);

      // Idle frames after unlock trigger 0 extra calls
      stepFrames(scene, 100, 20);
      expect(cadenceSpy).toHaveBeenCalledTimes(2);

      // 4. Distinct [J] -> [K] button click chaining during active lock switches sweep parity
      //    with ZERO wasted same-tick unlock->relock DOM churn, then unlocks after [K]'s cadence
      skillBtn0.dispatch('click');
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);
      const parityBeforeFlush = battleActions!.dataset.cadenceSweep;
      expect(parityBeforeFlush === 'a' || parityBeforeFlush === 'b').toBe(true);

      stepFrames(scene, 80, 20);
      expect(skillBtn1.disabled).toBe(false);
      skillBtn1.dispatch('click');
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.deferredBattleTurnAction).not.toBeNull();
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);

      // Spy on exact calls & class removals across the chained flush tick
      cadenceSpy.mockClear();
      const removeClassSpy = vi.spyOn(battleActions!.classList, 'remove');
      const removeAttrSpy = vi.spyOn(battleActions!, 'removeAttribute');

      // At 180ms: [K] flushes (turn 3 -> 4) and switches parity in a single transition call (NO intermediate false!)
      stepFrames(scene, 100, 20);
      expect(scene.runState!.battle!.turn).toBe(4);
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);
      const parityAfterFlush = battleActions!.dataset.cadenceSweep;
      expect(parityAfterFlush === 'a' || parityAfterFlush === 'b').toBe(true);
      expect(parityAfterFlush).not.toBe(parityBeforeFlush);
      expect(battleActions!.getAttribute('data-cadence-sweep')).toBe(parityAfterFlush);
      expect(battleActions!.classList.contains('is-cadence-locked--alt')).toBe(
        parityAfterFlush === 'b',
      );
      expect(cadenceSpy.mock.calls).toEqual([[true, parityAfterFlush]]);
      expect(
        removeClassSpy.mock.calls.some((args) => args.includes('is-cadence-locked')),
      ).toBe(false);
      expect(
        removeAttrSpy.mock.calls.some((args) => args[0] === 'data-cadence-locked'),
      ).toBe(false);

      // Chaining a 3rd distinct action ([J]) flips parity back cleanly without unlock/relock churn
      cadenceSpy.mockClear();
      stepFrames(scene, 60, 20);
      skillBtn0.dispatch('click');
      expect(scene.deferredBattleTurnAction).not.toBeNull();
      stepFrames(scene, 120, 20);
      expect(scene.runState!.battle!.turn).toBe(5);
      expect(battleActions!.dataset.cadenceSweep).toBe(parityBeforeFlush);
      expect(cadenceSpy.mock.calls).toEqual([[true, parityBeforeFlush]]);

      // After final chained action's 180ms expires: cleanly unlocked
      stepFrames(scene, 180, 20);
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(false);
      expect(battleActions!.classList.contains('is-cadence-locked--alt')).toBe(false);
      expect(battleActions!.getAttribute('data-cadence-locked')).toBeNull();
      expect(battleActions!.getAttribute('data-cadence-sweep')).toBeNull();

      // 5. Reduced motion honors 80ms visual cadence lock window
      scene.toggleMotionMode();
      expect(scene.reducedMotion).toBe(true);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_REDUCED_SEC, 4);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);

      stepFrames(scene, 40, 20);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(true);

      stepFrames(scene, 40, 20);
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(battleActions!.classList.contains('is-cadence-locked')).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('ExploreScene never leaves cadence lock stuck across clearDeferredBattleTurnAction(true), flee/phase exit, modal/basecamp open, blur, visibilitychange(hidden), restart, dispose(), and prototype stubs', () => {
    installGlobals();

    const makeScene = () => {
      const uiContainer = new FakeEl('div');
      const scene = new ExploreScene({
        uiContainer: uiContainer as unknown as HTMLElement,
      }) as unknown as ExploreSceneR95Access;
      scene.create();
      enterUnlockedBattle(scene, 3);
      const battleActions = uiContainer.findByClass('nc-battle-actions')!;
      scene.onKeyDown(makeKey('KeyJ'));
      expect(battleActions.classList.contains('is-cadence-locked')).toBe(true);
      expect(battleActions.dataset.cadenceLocked).toBe('true');
      return { scene, battleActions };
    };

    // 1. Direct clearDeferredBattleTurnAction(true)
    {
      const { scene, battleActions } = makeScene();
      try {
        scene.clearDeferredBattleTurnAction(true);
        expect(battleActions.classList.contains('is-cadence-locked')).toBe(false);
        expect(battleActions.getAttribute('data-cadence-locked')).toBeNull();
      } finally {
        scene.dispose();
      }
    }

    // 2. [F] flee / exiting battle phase
    {
      const { scene, battleActions } = makeScene();
      try {
        scene.onKeyDown(makeKey('KeyF'));
        expect(scene.runState!.phase).toBe('explore');
        expect(battleActions.classList.contains('is-cadence-locked')).toBe(false);
        expect(battleActions.dataset.cadenceLocked).toBeUndefined();
      } finally {
        scene.dispose();
      }
    }

    // 3. Opening modal (codex / settlement / baseCamp)
    {
      const { scene, battleActions } = makeScene();
      try {
        scene.codexModal = { isOpen: () => true, close: () => {}, destroy: () => {} };
        scene.update(2016, 16);
        expect(battleActions.classList.contains('is-cadence-locked')).toBe(false);
        expect(battleActions.getAttribute('data-cadence-locked')).toBeNull();
      } finally {
        scene.dispose();
      }
    }

    {
      const { scene, battleActions } = makeScene();
      try {
        scene.settlementOverlay = { isOpen: () => true, update: () => {}, close: () => {}, destroy: () => {} };
        scene.refreshViewModel();
        expect(battleActions.classList.contains('is-cadence-locked')).toBe(false);
        expect(battleActions.getAttribute('data-cadence-locked')).toBeNull();
      } finally {
        scene.dispose();
      }
    }

    {
      const { scene, battleActions } = makeScene();
      try {
        scene.baseCampOpen = true;
        scene.update(2016, 16);
        expect(battleActions.classList.contains('is-cadence-locked')).toBe(false);
        expect(battleActions.getAttribute('data-cadence-locked')).toBeNull();
      } finally {
        scene.dispose();
      }
    }

    // 4. window.blur and visibilitychange(hidden)
    {
      const { scene, battleActions } = makeScene();
      try {
        scene.handleWindowBlur();
        expect(battleActions.classList.contains('is-cadence-locked')).toBe(false);
        expect(battleActions.dataset.cadenceLocked).toBeUndefined();
      } finally {
        scene.dispose();
      }
    }

    {
      const { scene, battleActions } = makeScene();
      try {
        fakeVisibilityState = 'hidden';
        scene.handleVisibilityChange();
        expect(battleActions.classList.contains('is-cadence-locked')).toBe(false);
        expect(battleActions.dataset.cadenceLocked).toBeUndefined();
      } finally {
        scene.dispose();
      }
    }

    // 5. restart & dispose()
    {
      const { scene, battleActions } = makeScene();
      try {
        scene.dispatch({ type: 'restart' });
        expect(battleActions.classList.contains('is-cadence-locked')).toBe(false);
        expect(battleActions.getAttribute('data-cadence-locked')).toBeNull();
      } finally {
        scene.dispose();
      }
    }

    {
      const { scene, battleActions } = makeScene();
      scene.dispose();
      expect(battleActions.classList.contains('is-cadence-locked')).toBe(false);
      expect(battleActions.dataset.cadenceLocked).toBeUndefined();
    }

    // 6. Bare Object.create(ExploreScene.prototype) stub safety
    {
      const stub = Object.create(ExploreScene.prototype) as unknown as ExploreSceneR95Access;
      stub.cleanedUp = false;
      expect(() => stub.clearDeferredBattleTurnAction(true)).not.toThrow();
      stub.cleanedUp = true;
      expect(() => stub.teardownResources(false)).not.toThrow();
    }
  });

  it('CSS contract in src/ui/styles.css defines dual GPU-only sweep keyframes (-a/-b), avoids non-GPU paint transitions & coach-pulse box-shadow overrides, and provides calm non-animated reduced-motion overrides', () => {
    const rawCss = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

    expect(css).toContain('.nc-battle-actions.is-cadence-locked');
    expect(css).toContain('[data-cadence-locked="true"]');
    expect(css).toMatch(
      /@keyframes\s+nc-battle-cadence-sweep-a\s*\{[\s\S]*?scaleX\(1\)[\s\S]*?scaleX\(0\)/,
    );
    expect(css).toMatch(
      /@keyframes\s+nc-battle-cadence-sweep-b\s*\{[\s\S]*?scaleX\(1\)[\s\S]*?scaleX\(0\)/,
    );
    expect(css).toMatch(/nc-battle-cadence-sweep-a\s+180ms/);
    expect(css).toMatch(
      /\.nc-battle-actions\.is-cadence-locked\.is-cadence-locked--alt::before[\s\S]*?\[data-cadence-locked="true"\]\[data-cadence-sweep="b"\]::before\s*\{[^}]*animation-name:\s*nc-battle-cadence-sweep-b/,
    );

    // No main-thread border-top-color/opacity transition on .nc-battle-actions
    const battleActionsBlock = /(?:^|\})\s*\.nc-battle-actions\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(battleActionsBlock.length).toBeGreaterThan(0);
    expect(battleActionsBlock).not.toMatch(/\btransition\s*:/);

    // No box-shadow override on .nc-battle-action-btn during cadence lock (preserves .nc-btn--coach-pulse glow & GPU-only opacity)
    const lockedBtnBlock =
      /\.nc-battle-actions\.is-cadence-locked\s+\.nc-battle-action-btn:not\(:disabled\)[\s\S]*?\{([^}]*)\}/.exec(
        css,
      )?.[1] ?? '';
    expect(lockedBtnBlock).toMatch(/opacity\s*:/);
    expect(lockedBtnBlock).not.toMatch(/box-shadow\s*:/);

    // Reduced-motion calm non-animated overrides cover both default and alt (-b) sweeps
    expect(css).toMatch(
      /\[data-nc-motion="reduced"\][\s\S]*?\.nc-battle-actions\.is-cadence-locked::before[\s\S]*?\.nc-battle-actions\.is-cadence-locked\.is-cadence-locked--alt::before[\s\S]*?animation:\s*none/,
    );
    expect(css).toMatch(
      /\[data-motion="reduced"\][\s\S]*?\.nc-battle-actions\.is-cadence-locked::before[\s\S]*?\.nc-battle-actions\.is-cadence-locked\.is-cadence-locked--alt::before[\s\S]*?animation:\s*none/,
    );
    expect(css).toMatch(
      /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)[\s\S]*?\.nc-battle-actions\.is-cadence-locked::before[\s\S]*?\.nc-battle-actions\.is-cadence-locked\.is-cadence-locked--alt::before[\s\S]*?animation:\s*none/,
    );

    // Zero backdrop-filter: blur(...) and zero pure white/black hex
    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);
    expect(rawCss).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
  });
});
