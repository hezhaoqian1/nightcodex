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
import { isBattleOutroBlockedKey } from '../src/scenes/sceneHelpers';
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

interface ExploreSceneR97Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  hud: HudController | null;
  battleEntrance: BattleEntranceDirector;
  battleOutroRemainingSec: number;
  isPreview: boolean;
  codexModal: { isOpen(): boolean; close?(): void; destroy?(): void } | null;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  update(time: number, delta: number): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  redrawStage(): void;
  refreshViewModel(): void;
  syncBattleEntranceSkipHint(): void;
  isNormalBattleEntrance(): boolean;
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

function makeKey(
  code: string,
  opts?: { readonly repeat?: boolean; readonly shiftKey?: boolean; readonly target?: unknown },
): KeyboardEvent {
  return {
    code,
    key: code,
    repeat: opts?.repeat === true,
    shiftKey: opts?.shiftKey === true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    target: opts?.target ?? null,
    preventDefault() {},
  } as unknown as KeyboardEvent;
}

function findEncounterApproach(
  seed = 3,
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
    if (next.phase === 'battle') return { preState: st, triggerDir: dir };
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
  public disabled = false;
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public rectReads = 0;
  public domWrites = 0;
  public blurCalls = 0;
  public throwOnBlur = false;
  private _hidden = false;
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

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this.domWrites += 1;
    this._hidden = Boolean(val);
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
    if (this.throwOnBlur) {
      throw new Error('throwing blur');
    }
  }
  public focus(): void {}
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

describe('R97 [R96-Play-Feel-1] R2 — Snappier Normal-Battle Entrance Fast-Skip UX, Boss Same-Frame Guard, Outro NumpadEnter & Zero-Overlap Skip Hint', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origDocument = (globalThis as { document?: unknown }).document;
  const origNode = (globalThis as { Node?: unknown }).Node;
  const origElement = (globalThis as { Element?: unknown }).Element;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
  const origHTMLCanvasElement = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;

  function installGlobals(): void {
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
      visibilityState: 'visible',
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

  function enterBattle(scene: ExploreSceneR97Access, isBoss = false): void {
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
    scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
    scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
    expect(scene.runState?.phase).toBe('battle');
    expect(scene.runState?.battle?.isBoss).toBe(isBoss);
    expect(scene.battleEntrance.isActive()).toBe(true);
    expect(scene.battleEntrance.isInputLocked()).toBe(true);
  }

  it('[P1-2] real two-press state machine: rapid 2nd [J] on normal battle flushes once immediately (single redraw/event, 0 double-fire), while real rapid 2nd [J]/[K] on Boss battle is guarded until next update()', () => {
    installGlobals();

    // 1. Normal battle: REAL 1st [J] -> REAL 2nd [J] -> REAL 3rd [J] (zero private field mutations!)
    {
      const uiContainer = new FakeEl('div');
      const scene = new ExploreScene({
        uiContainer: uiContainer as unknown as HTMLElement,
      }) as unknown as ExploreSceneR97Access;
      try {
        scene.create();
        enterBattle(scene, false);
        // Keep foes alive so turn stays in battle across cadence check
        const b = scene.runState!.battle!;
        scene.runState = {
          ...scene.runState!,
          battle: { ...b, enemies: b.enemies.map((e) => ({ ...e, hp: 250, maxHp: 250 })) },
        };
        scene.refreshViewModel();

        const tickBefore = scene.runState!.tick;
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        const redrawSpy = vi.spyOn(scene, 'redrawStage');

        // Real 1st [J]: skips entrance & buffers skill 0 (0 sync dispatch, <=1 sync redraw)
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.battleEntrance.isActive()).toBe(false);
        expect(scene.battleEntrance.isInputLocked()).toBe(false);
        expect(dispatchSpy).toHaveBeenCalledTimes(0);
        expect(scene.runState!.tick).toBe(tickBefore);
        expect(redrawSpy.mock.calls.length).toBeLessThanOrEqual(1);

        // Real 2nd [J] (same frame, before update()): immediately flushes skill 0 ONCE with <=1 sync redraw!
        redrawSpy.mockClear();
        scene.onKeyDown(makeKey('KeyJ'));
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({ type: 'use_skill', skillIndex: 0 });
        expect(scene.runState!.tick).toBeGreaterThan(tickBefore);
        expect(redrawSpy.mock.calls.length).toBeLessThanOrEqual(1);

        // Real 3rd [J] (same frame): absorbed by R45 180ms cadence guard (0 surprise 2nd attack!)
        const tickAfterTurn1 = scene.runState!.tick;
        scene.onKeyDown(makeKey('KeyJ'));
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(scene.runState!.tick).toBe(tickAfterTurn1);

        // Next update() tick MUST NOT double-fire the already-flushed action
        scene.update(1016, 16.67);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(scene.runState!.tick).toBe(tickAfterTurn1);
      } finally {
        scene.dispose();
      }
    }

    // 2. Boss battle: REAL 1st [J] -> REAL rapid same-frame 2nd [J] (and [K] latest-wins) MUST NOT execute synchronously!
    {
      const uiContainer = new FakeEl('div');
      const scene = new ExploreScene({
        uiContainer: uiContainer as unknown as HTMLElement,
      }) as unknown as ExploreSceneR97Access;
      try {
        scene.create();
        enterBattle(scene, true);
        const tickBefore = scene.runState!.tick;
        const skill1Idx = scene.currentVm.battle?.activeSkills?.[1]?.skillIndex ?? 1;
        const dispatchSpy = vi.spyOn(scene, 'dispatch');

        // Real 1st [J] during locked Boss entrance: skips cleanly & buffers skill 0 (0 sync dispatch)
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.battleEntrance.isActive()).toBe(false);
        expect(scene.battleEntrance.isInputLocked()).toBe(false);
        expect(dispatchSpy).toHaveBeenCalledTimes(0);
        expect(scene.runState!.tick).toBe(tickBefore);

        // Real rapid same-frame 2nd [J] on Boss: GUARDED from blind synchronous execution!
        scene.onKeyDown(makeKey('KeyJ'));
        expect(dispatchSpy).toHaveBeenCalledTimes(0);
        expect(scene.runState!.tick).toBe(tickBefore);

        // Real same-frame [K] overwrite on Boss: still guarded synchronously, updates 1-slot buffer (latest-wins)
        scene.onKeyDown(makeKey('KeyK'));
        expect(dispatchSpy).toHaveBeenCalledTimes(0);
        expect(scene.runState!.tick).toBe(tickBefore);

        // Next update() clears same-frame guard and flushes latest buffered [K] ONCE!
        scene.update(1016, 16.67);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({
          type: 'use_skill',
          skillIndex: skill1Idx,
        });
        expect(scene.runState!.tick).toBeGreaterThan(tickBefore);
      } finally {
        scene.dispose();
      }
    }

    // 3. Boss battle: REAL 1st [J] -> REAL same-frame [Escape] cancels buffered action (0 dispatches on update())
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR97Access;
      try {
        enterBattle(scene, true);
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        scene.onKeyDown(makeKey('KeyJ'));
        scene.onKeyDown(makeKey('Escape'));
        scene.update(1016, 16.67);
        expect(dispatchSpy).not.toHaveBeenCalled();
      } finally {
        scene.dispose();
      }
    }

    // 4. Real HUD skill button rapid double-click: normal flushes on 2nd click; boss guards 2nd click until update()
    for (const isBoss of [false, true] as const) {
      const uiContainer = new FakeEl('div');
      const scene = new ExploreScene({
        uiContainer: uiContainer as unknown as HTMLElement,
      }) as unknown as ExploreSceneR97Access;
      try {
        scene.create();
        enterBattle(scene, isBoss);
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        const skillBtn0 = uiContainer
          .findAllByClass('nc-battle-action-btn')
          .find((el) => el.dataset.skillSlot === '0')!;
        expect(skillBtn0).toBeDefined();

        // 1st click skips & buffers (0 sync dispatch)
        skillBtn0.dispatch('click');
        expect(dispatchSpy).toHaveBeenCalledTimes(0);

        // 2nd same-frame click: normal executes immediately (1); boss stays guarded (0) until update()
        skillBtn0.dispatch('click');
        expect(dispatchSpy).toHaveBeenCalledTimes(isBoss ? 0 : 1);

        scene.update(1016, 16.67);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
      } finally {
        scene.dispose();
      }
    }
  });

  it('[P1-3] blocks NumpadEnter in BATTLE_OUTRO_BLOCKED_KEY_CODES during victory outro, skips cleanly on Space/Enter/NumpadEnter/Escape, and maps NumpadEnter to skill 0 after unlock', () => {
    expect(isBattleOutroBlockedKey('NumpadEnter')).toBe(true);

    installGlobals();
    // 1. Active battle outro swallows NumpadEnter so double-tapping a killing blow never leaks explore `interact`
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR97Access;
      try {
        const { preState } = findEncounterApproach(3);
        scene.runState = preState;
        scene.refreshViewModel();
        scene.battleOutroRemainingSec = 0.45;
        const dispatchSpy = vi.spyOn(scene, 'dispatch');

        scene.onKeyDown(makeKey('NumpadEnter'));
        expect(dispatchSpy).not.toHaveBeenCalled();
        expect(scene.battleOutroRemainingSec).toBe(0.45);
      } finally {
        scene.dispose();
      }
    }

    // 2. Explicit skip keys skip cleanly with 0 turns consumed; NumpadEnter executes skill 0 once unlocked
    for (const skipCode of ['Space', 'Enter', 'NumpadEnter', 'Escape'] as const) {
      const scene = new ExploreScene() as unknown as ExploreSceneR97Access;
      try {
        enterBattle(scene, false);
        const tickBefore = scene.runState!.tick;
        const dispatchSpy = vi.spyOn(scene, 'dispatch');

        scene.onKeyDown(makeKey(skipCode));
        expect(scene.battleEntrance.isActive(), `${skipCode} skips entrance`).toBe(false);
        expect(scene.battleEntrance.isInputLocked(), `${skipCode} unlocks input`).toBe(false);
        expect(scene.runState!.tick).toBe(tickBefore);

        scene.update(1016, 16.67);
        expect(dispatchSpy).not.toHaveBeenCalled();

        if (skipCode === 'NumpadEnter') {
          scene.onKeyDown(makeKey('NumpadEnter'));
          expect(dispatchSpy).toHaveBeenCalledTimes(1);
          expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({ type: 'use_skill', skillIndex: 0 });
        }
      } finally {
        scene.dispose();
      }
    }
  });

  it('[P1-1][P2-1][P2-2] docks .nc-entrance-skip-hint in the unobstructed bottom-right bay (0px overlap with minimap & relic toast), enforces CSS specificity/redlines, guards preview/destroyed/blur, and performs 0 per-frame DOM writes/reflows', () => {
    installGlobals();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR97Access;

    try {
      scene.create();
      expect(typeof scene.hud?.setBattleEntranceSkipHint).toBe('function');

      const root = uiContainer.findByClass('nc-hud')!;
      const skipHint = uiContainer.findByClass('nc-entrance-skip-hint');
      expect(skipHint, 'HUD must mount .nc-entrance-skip-hint button').not.toBeNull();
      // [P2-1]: Standalone class (does NOT inherit .nc-btn hover specificity/paint transition leak)
      expect(skipHint!.classList.contains('nc-btn')).toBe(false);
      expect(skipHint!.hidden).toBe(true);
      expect(root.classList.contains('nc-hud--entrance-skip-open')).toBe(false);
      expect(skipHint!.textContent).toContain('[Space]');
      expect(skipHint!.textContent).toContain('跳过');
      expect(skipHint!.textContent).not.toMatch(FORBIDDEN_TERMS_RE);
      expect(skipHint!.title).not.toMatch(FORBIDDEN_TERMS_RE);

      // 1. Entering normal battle shows skip hint across alert -> wipe -> early arrive with 0 per-frame writes/reflows
      enterBattle(scene, false);
      expect(skipHint!.hidden).toBe(false);
      expect(root.classList.contains('nc-hud--entrance-skip-open')).toBe(true);
      expect(skipHint!.getAttribute('data-entrance-skip-hint')).toBe('visible');
      expect(skipHint!.getAttribute('data-entrance-boss')).toBeNull();

      const writesDuringLock = skipHint!.domWrites;
      const rectsBefore = skipHint!.rectReads;
      for (let i = 0; i < 32; i += 1) {
        scene.update(1000 + i * 20, 20);
      }
      expect(scene.battleEntrance.isInputLocked()).toBe(true);
      expect(skipHint!.hidden).toBe(false);
      expect(skipHint!.domWrites).toBe(writesDuringLock);
      expect(skipHint!.rectReads).toBe(rectsBefore);

      // 2. [P2-2]: Preview mode guards onSkipBattleEntrance click
      scene.isPreview = true;
      skipHint!.dispatch('click');
      expect(scene.battleEntrance.isActive()).toBe(true);
      scene.isPreview = false;

      // 3. [P2-2]: Throwing blur() on skip hint does not abort click skipping
      const tickBeforeClick = scene.runState!.tick;
      skipHint!.throwOnBlur = true;
      expect(() => skipHint!.dispatch('click')).not.toThrow();
      skipHint!.throwOnBlur = false;
      expect(skipHint!.blurCalls).toBeGreaterThanOrEqual(1);
      expect(scene.battleEntrance.isActive()).toBe(false);
      expect(scene.battleEntrance.isInputLocked()).toBe(false);
      expect(skipHint!.hidden).toBe(true);
      expect(root.classList.contains('nc-hud--entrance-skip-open')).toBe(false);
      expect(skipHint!.getAttribute('data-entrance-skip-hint')).toBeNull();
      expect(scene.runState!.tick).toBe(tickBeforeClick);

      // 4. Natural unlock at 820ms hides the pill cleanly (while active === true for banner fade)
      enterBattle(scene, false);
      expect(skipHint!.hidden).toBe(false);
      for (let i = 0; i < 41; i += 1) {
        scene.update(2000 + i * 20, 20);
      }
      expect(scene.battleEntrance.isActive()).toBe(true);
      expect(scene.battleEntrance.isInputLocked()).toBe(false);
      expect(skipHint!.hidden).toBe(true);
      expect(root.classList.contains('nc-hud--entrance-skip-open')).toBe(false);

      // 5. Boss entrance tags data-entrance-boss="true" and hides cleanly on Space skip
      enterBattle(scene, true);
      expect(skipHint!.hidden).toBe(false);
      expect(skipHint!.getAttribute('data-entrance-boss')).toBe('true');
      scene.onKeyDown(makeKey('Space'));
      expect(scene.battleEntrance.isActive()).toBe(false);
      expect(skipHint!.hidden).toBe(true);
      expect(skipHint!.getAttribute('data-entrance-boss')).toBeNull();

      // 6. Opening a modal hides the skip hint on next update()
      enterBattle(scene, false);
      expect(skipHint!.hidden).toBe(false);
      scene.codexModal = { isOpen: () => true, close: () => {}, destroy: () => {} };
      scene.update(3000, 20);
      expect(skipHint!.hidden).toBe(true);
      scene.codexModal = null;
    } finally {
      scene.dispose();
    }

    // 7. [P1-1] + [P2-1] CSS docking, specificity, media order & redlines
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const baseMatch = /(?:^|\n)\.nc-entrance-skip-hint\s*\{([^}]*)\}/.exec(css);
    expect(baseMatch, 'Missing standalone .nc-entrance-skip-hint CSS rule').not.toBeNull();
    const baseBlock = baseMatch![1]!;
    // Docked to bottom-right bay (NEVER top-right over minimap/relic-toast!)
    expect(baseBlock).not.toMatch(/\btop\s*:/);
    expect(baseBlock).toMatch(/\bbottom\s*:\s*170px/);
    expect(baseBlock).toMatch(/\bright\s*:\s*var\(--nc-safe-pad\)/);
    expect(baseBlock).toMatch(/\btransition\s*:\s*none/);
    // 961-1439px x >=781px synergy relic panel clearance (f5714b5d P2 polish)
    expect(css).toMatch(
      /@media\s*\(min-width:\s*961px\)\s*and\s*\(max-width:\s*1439px\)\s*and\s*\(min-height:\s*781px\)[\s\S]*?\.nc-hud\s*>\s*\.nc-entrance-skip-hint\s*\{\s*bottom:\s*192px;\s*\}/,
    );
    expect(css).toContain('.nc-entrance-skip-hint:hover:not(:disabled)');
    expect(css).toContain('.nc-entrance-skip-hint:focus-visible');
    expect(css).toContain('.nc-hud--entrance-skip-open .nc-coach-strip--battle');
    expect(css).toContain('.nc-entrance-skip-hint[hidden]');
    // Media query ordering across styles.css: last max-height: 780px appears strictly BEFORE first max-height: 660px
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);
    // Zero forbidden tokens in skip-hint CSS rules
    expect(baseBlock).not.toMatch(/100vh|#000\b|#fff\b|blur\(/i);
  });

  it('[P2-2] remains safe on bare Object.create(ExploreScene.prototype) stubs, post-destroy clicks, and frozen/throwing HUD DOM stubs', () => {
    installGlobals();

    // 1. Bare Object.create(ExploreScene.prototype) stub safety
    const stub = Object.create(ExploreScene.prototype) as ExploreSceneR97Access;
    expect(() => stub.isNormalBattleEntrance()).not.toThrow();
    expect(stub.isNormalBattleEntrance()).toBe(false);
    expect(() => stub.syncBattleEntranceSkipHint()).not.toThrow();

    // 2. HUD setBattleEntranceSkipHint, post-destroy click guard, and frozen/throwing DOM resilience
    const host = new FakeEl('div');
    const onSkip = vi.fn();
    const hud = mountHud(host as unknown as HTMLElement, { onSkipBattleEntrance: onSkip });
    const skipHint = host.findByClass('nc-entrance-skip-hint');
    expect(skipHint).not.toBeNull();

    const { preState, triggerDir } = findEncounterApproach(3);
    const battleState = step(preState, { type: 'move', dir: triggerDir }, CONTENT_PACK);
    const battleVm = projectRunStateToViewModel(battleState, { content: CONTENT_PACK });

    hud.update(battleVm, { isPreview: false, battleHudAlpha: 0 });
    hud.setBattleEntranceSkipHint!(true, false);
    expect(skipHint!.hidden).toBe(false);

    const writesAfterShow = skipHint!.domWrites;
    hud.setBattleEntranceSkipHint!(true, false);
    expect(skipHint!.domWrites).toBe(writesAfterShow);

    // Poison dataset/classList/attributes and confirm hide + destroy still succeed cleanly
    Object.defineProperty(skipHint!, 'dataset', {
      value: Object.freeze({ entranceSkipHint: 'visible' }),
      configurable: true,
    });
    Object.defineProperty(skipHint!, 'classList', {
      value: {
        contains: () => {
          throw new Error('throwing classList');
        },
        add: () => {
          throw new Error('throwing classList');
        },
        remove: () => {
          throw new Error('throwing classList');
        },
        toggle: () => {
          throw new Error('throwing classList');
        },
      },
      configurable: true,
    });
    skipHint!.setAttribute = () => {
      throw new Error('throwing setAttribute');
    };
    skipHint!.removeAttribute = () => {
      throw new Error('throwing removeAttribute');
    };

    expect(() => hud.setBattleEntranceSkipHint!(false)).not.toThrow();
    expect(() => hud.destroy()).not.toThrow();
    expect(host.children.length).toBe(0);
    expect(() => hud.setBattleEntranceSkipHint!(true)).not.toThrow();
    // [P2-2]: stale click dispatch after destroy must NOT invoke onSkipBattleEntrance
    skipHint!.dispatch('click');
    expect(onSkip).not.toHaveBeenCalled();
  });
});
