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
import {
  createRun,
  step,
  type Direction,
  type Input,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import type { HudController } from '../src/ui/hud';
import type { UiViewModel } from '../src/ui/viewModel';

interface ExploreSceneR102Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  hud: HudController | null;
  audio: { isMuted(): boolean };
  codexModal: { isOpen(): boolean; close?(): void; destroy?(): void } | null;
  battleEntrance: BattleEntranceDirector;
  bufferedBattleEntranceAction: unknown;
  heldMoveDirs: Array<{ readonly code: string; readonly dir: Direction }>;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  update(time: number, delta: number): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  skipBattleEntrance(redrawNow?: boolean): void;
  cycleBattleTarget(): void;
  handleStagePointerDown(pointer: unknown): void;
  refreshViewModel(): void;
  create(): void;
  dispose(): void;
}

const DIR_TO_KEY: Readonly<Record<Direction, string>> = {
  right: 'ArrowRight',
  left: 'ArrowLeft',
  down: 'ArrowDown',
  up: 'ArrowUp',
};

const EXPLORE_MOVEMENT_CODES = [
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
] as const;

const UNRELATED_NON_SKIP_CODES = [
  { code: 'KeyM', key: 'm' },
  { code: 'KeyX', key: 'x' },
  { code: 'KeyZ', key: 'z' },
  { code: 'KeyC', key: 'c' },
  { code: 'KeyE', key: 'e' },
  { code: 'KeyR', key: 'r' },
  { code: 'KeyI', key: 'i' },
  { code: 'KeyB', key: 'b' },
  { code: 'Digit0', key: '0' },
] as const;

const FORBIDDEN_TERMS_RE =
  /野兽|收服|驯兽|捕兽|精灵|捕获|捕捉|抓捕|图鉴|道馆|训练家|训练师/;

interface TrackedKeyEvent {
  readonly event: KeyboardEvent;
  readonly isDefaultPrevented: () => boolean;
}

function makeTrackedKey(
  code: string,
  opts?: { readonly key?: string; readonly repeat?: boolean; readonly shiftKey?: boolean },
): TrackedKeyEvent {
  let prevented = false;
  const event = {
    code,
    key: opts?.key ?? code,
    repeat: opts?.repeat === true,
    shiftKey: opts?.shiftKey === true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    get defaultPrevented() {
      return prevented;
    },
    target: null,
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {},
    stopImmediatePropagation() {},
  } as unknown as KeyboardEvent;
  return {
    event,
    isDefaultPrevented: () => prevented,
  };
}

function findThreeActiveSkillStarter(): string {
  const sp = CONTENT_PACK.species.find((s) => {
    const activeSkills = s.skillIds
      .map((id) => CONTENT_PACK.skills.find((sk) => sk.id === id))
      .filter((sk) => sk !== undefined && sk.trigger === 'active');
    return activeSkills.length >= 3;
  });
  return sp?.id ?? 'echo_eave';
}

function findTwoActiveSkillStarter(): string {
  const sp = CONTENT_PACK.species.find((s) => {
    const activeSkills = s.skillIds
      .map((id) => CONTENT_PACK.skills.find((sk) => sk.id === id))
      .filter((sk) => sk !== undefined && sk.trigger === 'active');
    return activeSkills.length === 2;
  });
  if (!sp) throw new Error('No 2-active-skill species found');
  return sp.id;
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
  public hidden = false;
  private _className = '';
  public readonly dataset: Record<string, string | undefined> = {};
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev?: unknown) => void>>();

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this._className = val;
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
    this.attrs.set(name, value);
    if (name === 'class') this._className = value;
  }
  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  public removeAttribute(name: string): void {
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

function extractCssMediaBlocks(css: string, headerLiteral: string): string[] {
  const blocks: string[] = [];
  let cursor = 0;
  while (cursor < css.length) {
    const idx = css.indexOf(headerLiteral, cursor);
    if (idx < 0) break;
    const braceStart = css.indexOf('{', idx + headerLiteral.length);
    if (braceStart < 0) break;
    let depth = 0;
    let end = braceStart;
    for (let i = braceStart; i < css.length; i += 1) {
      const ch = css[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    blocks.push(css.slice(braceStart + 1, end));
    cursor = end + 1;
  }
  return blocks;
}

describe('R102 [R102-Play-1][P1] & [R102-Play-4][P2] — Battle Entrance Movement-Inertia Guard, Skip-Hint Clearance & Tooltip Copy', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origDocument = (globalThis as { document?: unknown }).document;
  const origNode = (globalThis as { Node?: unknown }).Node;
  const origElement = (globalThis as { Element?: unknown }).Element;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
  const origHTMLCanvasElement = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;

  function installGlobals(): {
    readonly fireWindowKey: (
      code: string,
      opts?: { readonly key?: string; readonly repeat?: boolean; readonly shiftKey?: boolean },
    ) => TrackedKeyEvent;
  } {
    const store = new Map<string, string>();
    const winListeners = new Map<string, Array<(ev: unknown) => void>>();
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

    return {
      fireWindowKey: (code, opts) => {
        const tracked = makeTrackedKey(code, opts);
        for (const fn of [...(winListeners.get('keydown') ?? [])]) {
          fn(tracked.event);
        }
        return tracked;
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
  });

  function enterBattle(
    scene: ExploreSceneR102Access,
    opts?: { readonly isBoss?: boolean; readonly starterParty?: readonly StarterCreatureSpec[] },
  ): void {
    const isBoss = opts?.isBoss === true;
    const { preState, triggerDir } = findEncounterApproach(3, opts?.starterParty);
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
  }

  it('[R102-Play-1] ignores all 8 inertial exploration movement keys (Arrow/WASD) across alert/wipe/early-arrive in both normal and Boss battles without aborting entrance or leaking movement', () => {
    installGlobals();

    for (const isBoss of [false, true] as const) {
      for (const targetPhase of ['alert', 'wipe', 'arrive'] as const) {
        const scene = new ExploreScene() as unknown as ExploreSceneR102Access;
        try {
          enterBattle(scene, { isBoss });
          let t = 1000;
          let guard = 0;
          while (scene.battleEntrance.getSnapshot().phase !== targetPhase && guard < 80) {
            scene.update(t, 16.67);
            t += 16.67;
            guard += 1;
          }
          expect(scene.battleEntrance.getSnapshot().phase).toBe(targetPhase);
          expect(scene.battleEntrance.isInputLocked()).toBe(true);

          const tickBefore = scene.runState!.tick;
          const skipSpy = vi.spyOn(scene, 'skipBattleEntrance');
          const dispatchSpy = vi.spyOn(scene, 'dispatch');

          for (const code of EXPLORE_MOVEMENT_CODES) {
            const tracked = makeTrackedKey(code);
            scene.onKeyDown(tracked.event);
            expect(
              tracked.isDefaultPrevented(),
              `${code} during locked ${targetPhase} prevents browser scroll`,
            ).toBe(true);
            expect(
              scene.battleEntrance.isActive(),
              `${code} must NOT abort ${isBoss ? 'boss' : 'normal'} entrance (${targetPhase})`,
            ).toBe(true);
            expect(
              scene.battleEntrance.isInputLocked(),
              `${code} must NOT unlock ${isBoss ? 'boss' : 'normal'} entrance (${targetPhase})`,
            ).toBe(true);

            // [P2-1] Held repeat ({ repeat: true }) on Arrow/WASD also calls preventDefault() and never skips
            const trackedRepeat = makeTrackedKey(code, { repeat: true });
            scene.onKeyDown(trackedRepeat.event);
            expect(
              trackedRepeat.isDefaultPrevented(),
              `${code} repeat during locked ${targetPhase} prevents browser scroll`,
            ).toBe(true);
            expect(
              scene.battleEntrance.isActive(),
              `${code} repeat must NOT abort ${isBoss ? 'boss' : 'normal'} entrance (${targetPhase})`,
            ).toBe(true);
            expect(
              scene.battleEntrance.isInputLocked(),
              `${code} repeat must NOT unlock ${isBoss ? 'boss' : 'normal'} entrance (${targetPhase})`,
            ).toBe(true);
          }

          expect(skipSpy).not.toHaveBeenCalled();
          expect(dispatchSpy).not.toHaveBeenCalled();
          expect(scene.runState!.tick).toBe(tickBefore);
          expect(scene.heldMoveDirs.length).toBe(0);
          expect(scene.bufferedBattleEntranceAction).toBeNull();

          // Explicit Space still skips cleanly immediately after inertial movement taps
          scene.onKeyDown(makeTrackedKey('Space').event);
          expect(skipSpy).toHaveBeenCalledTimes(1);
          expect(scene.battleEntrance.isActive()).toBe(false);
          expect(scene.battleEntrance.isInputLocked()).toBe(false);
          expect(scene.runState!.tick).toBe(tickBefore);
        } finally {
          scene.dispose();
        }
      }
    }
  });

  it('[R102-Play-1] ignores unrelated non-battle/non-skip keys (KeyM/KeyX/KeyZ/KeyC/KeyE/KeyR/KeyI/KeyB/Digit0) via real window dispatch without skipping entrance, muting audio, opening codex, or restarting', () => {
    const env = installGlobals();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR102Access;

    try {
      scene.create();
      enterBattle(scene, { isBoss: true });

      const tickBefore = scene.runState!.tick;
      const skipSpy = vi.spyOn(scene, 'skipBattleEntrance');
      const dispatchSpy = vi.spyOn(scene, 'dispatch');
      expect(scene.audio.isMuted()).toBe(false);
      expect(scene.codexModal?.isOpen()).toBe(false);

      for (const { code, key } of UNRELATED_NON_SKIP_CODES) {
        env.fireWindowKey(code, { key });
        expect(
          scene.battleEntrance.isActive(),
          `${code} must NOT abort locked Boss entrance`,
        ).toBe(true);
        expect(
          scene.battleEntrance.isInputLocked(),
          `${code} must keep entrance input-locked`,
        ).toBe(true);
      }

      expect(skipSpy).not.toHaveBeenCalled();
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(scene.runState!.tick).toBe(tickBefore);
      expect(scene.audio.isMuted()).toBe(false);
      expect(scene.codexModal?.isOpen()).toBe(false);
      expect(scene.bufferedBattleEntranceAction).toBeNull();

      // Unbound KeyL on a 2-active-skill starter also stays ignored without aborting entrance
      const twoSkillScene = new ExploreScene() as unknown as ExploreSceneR102Access;
      try {
        enterBattle(twoSkillScene, {
          starterParty: [
            { speciesId: findTwoActiveSkillStarter() },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
        });
        expect(twoSkillScene.currentVm.battle?.activeSkills?.[2]).toBeUndefined();
        twoSkillScene.onKeyDown(makeTrackedKey('KeyL', { key: 'l' }).event);
        expect(twoSkillScene.battleEntrance.isActive()).toBe(true);
        expect(twoSkillScene.battleEntrance.isInputLocked()).toBe(true);
      } finally {
        twoSkillScene.dispose();
      }

      // After explicit Enter skip, global hotkeys (KeyM mute) resume normally
      env.fireWindowKey('Enter', { key: 'Enter' });
      expect(skipSpy).toHaveBeenCalledTimes(1);
      expect(scene.battleEntrance.isInputLocked()).toBe(false);
      env.fireWindowKey('KeyM', { key: 'm' });
      expect(scene.audio.isMuted()).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('[R102-Play-1] preserves explicit skip keys, Tab/Q target cycling (buffered in alert/wipe, forwarded in arrive), and buffered battle keys ([J]/[K]/[L]/[1-3]/[P]/[F])', () => {
    installGlobals();

    // 1. Explicit skip keys skip cleanly with 0 turns consumed
    for (const code of ['Space', 'Enter', 'NumpadEnter', 'Escape'] as const) {
      const scene = new ExploreScene() as unknown as ExploreSceneR102Access;
      try {
        enterBattle(scene, { isBoss: false });
        const tickBefore = scene.runState!.tick;
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        scene.onKeyDown(makeTrackedKey(code).event);
        expect(scene.battleEntrance.isActive(), `${code} skips entrance`).toBe(false);
        expect(scene.battleEntrance.isInputLocked(), `${code} unlocks entrance`).toBe(false);
        scene.update(1016, 16.67);
        expect(dispatchSpy).not.toHaveBeenCalled();
        expect(scene.runState!.tick).toBe(tickBefore);
      } finally {
        scene.dispose();
      }
    }

    // 2. [P2-1] Tab/Q during alert & wipe buffer { kind: 'tab' } cleanly (0 sync shift, 1 shift on update())
    for (const targetPhase of ['alert', 'wipe'] as const) {
      for (const code of ['Tab', 'KeyQ'] as const) {
        const scene = new ExploreScene() as unknown as ExploreSceneR102Access;
        try {
          enterBattle(scene, { isBoss: false });
          let t = 1000;
          let guard = 0;
          while (scene.battleEntrance.getSnapshot().phase !== targetPhase && guard < 80) {
            scene.update(t, 16.67);
            t += 16.67;
            guard += 1;
          }
          expect(scene.battleEntrance.getSnapshot().phase).toBe(targetPhase);
          expect(scene.battleEntrance.isInputLocked()).toBe(true);
          expect(scene.selectedTargetIndex).toBe(0);

          const tickBefore = scene.runState!.tick;
          scene.onKeyDown(makeTrackedKey(code).event);
          expect(scene.battleEntrance.isActive(), `${code} in ${targetPhase} skips`).toBe(false);
          expect(scene.selectedTargetIndex, `${code} in ${targetPhase} does not blindly shift sync`).toBe(0);

          scene.update(t, 16.67);
          // For echo_eave (`rowTarget='back'`) facing front+back foes, 1st flushed Tab locks front 0 ([R105-Play-1])
          expect(scene.selectedTargetIndex, `${code} in ${targetPhase} locks front 0 once on update()`).toBe(0);
          expect(scene.hasManualTargetSelection).toBe(true);
          expect(scene.runState!.tick).toBe(tickBefore);
        } finally {
          scene.dispose();
        }
      }
    }

    // 3. Tab/Q during early arrive skips AND forwards cycleBattleTarget immediately
    for (const code of ['Tab', 'KeyQ'] as const) {
      const scene = new ExploreScene() as unknown as ExploreSceneR102Access;
      try {
        enterBattle(scene, { isBoss: false });
        let t = 1000;
        let guard = 0;
        while (scene.battleEntrance.getSnapshot().phase !== 'arrive' && guard < 80) {
          scene.update(t, 16.67);
          t += 16.67;
          guard += 1;
        }
        expect(scene.battleEntrance.getSnapshot().phase).toBe('arrive');
        expect(scene.battleEntrance.isInputLocked()).toBe(true);
        expect(scene.selectedTargetIndex).toBe(0);
        scene.onKeyDown(makeTrackedKey(code).event);
        expect(scene.battleEntrance.isActive()).toBe(false);
        expect(scene.selectedTargetIndex).toBe(0);
        expect(scene.hasManualTargetSelection).toBe(true);
        scene.onKeyDown(makeTrackedKey(code).event);
        expect(scene.selectedTargetIndex).toBe(1);
        expect(scene.hasManualTargetSelection).toBe(true);
      } finally {
        scene.dispose();
      }
    }

    // 4. [P2-1] Buffer-preservation invariant: KeyJ skips+buffers -> accidental ArrowRight/KeyW/KeyM/KeyX before update() leaves buffer intact & flushes once cleanly
    for (const isBoss of [false, true] as const) {
      const scene = new ExploreScene() as unknown as ExploreSceneR102Access;
      try {
        enterBattle(scene, { isBoss });
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        scene.onKeyDown(makeTrackedKey('KeyJ').event);
        expect(scene.battleEntrance.isActive()).toBe(false);
        expect(scene.bufferedBattleEntranceAction).toMatchObject({ kind: 'skill', skillIndex: 0 });
        expect(dispatchSpy).not.toHaveBeenCalled();

        for (const strayCode of ['ArrowRight', 'KeyW', 'KeyM', 'KeyX'] as const) {
          scene.onKeyDown(makeTrackedKey(strayCode).event);
        }
        expect(
          scene.bufferedBattleEntranceAction,
          `${isBoss ? 'boss' : 'normal'} buffer must stay intact after stray keys before update()`,
        ).toMatchObject({ kind: 'skill', skillIndex: 0 });
        expect(dispatchSpy).not.toHaveBeenCalled();

        scene.update(1016, 16.67);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({ type: 'use_skill', skillIndex: 0 });
      } finally {
        scene.dispose();
      }
    }

    // Also while locked: a pre-buffered action is never cleared by ignored inertial/unrelated keys
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR102Access;
      try {
        enterBattle(scene, { isBoss: false });
        scene.bufferedBattleEntranceAction = { kind: 'skill', skillIndex: 0 };
        for (const strayCode of ['ArrowRight', 'KeyW', 'KeyM', 'KeyX'] as const) {
          scene.onKeyDown(makeTrackedKey(strayCode).event);
        }
        expect(scene.battleEntrance.isInputLocked()).toBe(true);
        expect(scene.bufferedBattleEntranceAction).toEqual({ kind: 'skill', skillIndex: 0 });
      } finally {
        scene.dispose();
      }
    }

    // 5. Buffered tactical battle keys ([J], [K], [L] if 3-skill starter exists, [2], [P], [F]) skip & flush on next update()
    const threeSkillStarter: readonly StarterCreatureSpec[] = [
      { speciesId: findThreeActiveSkillStarter() },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ];
    for (const keyCase of [
      { code: 'KeyJ', expectedType: 'use_skill', requiresThirdSkill: false },
      { code: 'KeyK', expectedType: 'use_skill', requiresThirdSkill: false },
      { code: 'KeyL', expectedType: 'use_skill', requiresThirdSkill: true },
      { code: 'Digit2', expectedType: 'switch_active', requiresThirdSkill: false },
      { code: 'KeyP', expectedType: 'attempt_pact', requiresThirdSkill: false },
      { code: 'KeyF', expectedType: 'flee', requiresThirdSkill: false },
    ] as const) {
      const scene = new ExploreScene() as unknown as ExploreSceneR102Access;
      try {
        enterBattle(scene, { starterParty: threeSkillStarter });
        if (keyCase.requiresThirdSkill && scene.currentVm.battle?.activeSkills?.[2] === undefined) {
          continue;
        }
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        scene.onKeyDown(makeTrackedKey(keyCase.code).event);
        expect(scene.battleEntrance.isActive(), `${keyCase.code} skips entrance`).toBe(false);
        expect(dispatchSpy).not.toHaveBeenCalled();
        scene.update(1016, 16.67);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({ type: keyCase.expectedType });
      } finally {
        scene.dispose();
      }
    }
  });

  it('[R102-Play-4] updates .nc-entrance-skip-hint tooltip copy to reflect real single-press skip-and-cast behavior', () => {
    installGlobals();

    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR102Access;
    try {
      scene.create();
      const skipHint = uiContainer.findByClass('nc-entrance-skip-hint');
      expect(skipHint).not.toBeNull();
      expect(skipHint!.title).toBe(
        '按 [Space] / [Enter] / [Esc] 或点击立刻跳过入场；直接按招式键可跳过并立即出招',
      );
      expect(skipHint!.title).not.toContain('再次按招式键');
      expect(skipHint!.title).not.toMatch(FORBIDDEN_TERMS_RE);
    } finally {
      scene.dispose();
    }
  });

  it('[R102-Play-4] lifts .nc-entrance-skip-hint to bottom: 152px at <=780px (and 146px at 1024x720, 132px at <=680px) while keeping 960x640..1920x1080 clearances clean', () => {
    // CSS breakpoint clearance across 960x640, 1024x720, 1280x720, and 1920x1080
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');

    // <=780px (1280x720): bottom: 152px clears 18-20+ relic bottom-dock (12+124=136px -> 16px clearance)
    const h780Blocks = extractCssMediaBlocks(css, '@media (max-height: 780px)');
    expect(h780Blocks.length).toBeGreaterThan(0);
    const skipHintH780Match = h780Blocks
      .map((blk) => /\.nc-entrance-skip-hint\s*\{([^}]*)\}/.exec(blk))
      .find((m) => m !== null);
    expect(skipHintH780Match, 'Missing .nc-entrance-skip-hint rule inside @media (max-height: 780px)').not.toBeUndefined();
    expect(skipHintH780Match![1]).toMatch(/\bbottom\s*:\s*152px\s*;/);

    // <=1120px compact (1024x720): bottom: 146px clears 6+124=130px bottom-dock by 16px
    const w1120Blocks = extractCssMediaBlocks(css, '@media (max-width: 1120px), (max-height: 680px)');
    const skipHintW1120Match = w1120Blocks
      .map((blk) => /\.nc-entrance-skip-hint\s*\{([^}]*)\}/.exec(blk))
      .find((m) => m !== null);
    expect(skipHintW1120Match, 'Missing .nc-entrance-skip-hint rule inside <=1120px compact block').not.toBeUndefined();
    expect(skipHintW1120Match![1]).toMatch(/\bbottom\s*:\s*146px\s*;/);

    // Trailing <=680px (1024x640 / 960x640): bottom: 132px clears compact 98-112px bottom-dock
    const h680Blocks = extractCssMediaBlocks(css, '@media (max-height: 680px)');
    const skipHintH680Match = h680Blocks
      .map((blk) => /\.nc-entrance-skip-hint\s*\{([^}]*)\}/.exec(blk))
      .find((m) => m !== null);
    expect(skipHintH680Match, 'Missing .nc-entrance-skip-hint rule inside trailing @media (max-height: 680px)').not.toBeUndefined();
    expect(skipHintH680Match![1]).toMatch(/\bbottom\s*:\s*132px\s*;/);

    // [P2-1] Cascade ordering: @media (max-width: 1120px), (max-height: 680px) (146px) MUST strictly precede trailing @media (max-height: 680px) (132px)
    const idxCompactW1120 = css.lastIndexOf('@media (max-width: 1120px), (max-height: 680px)');
    const idxTrailingH680 = css.lastIndexOf('@media (max-height: 680px)');
    expect(idxCompactW1120).toBeGreaterThan(-1);
    expect(idxTrailingH680).toBeGreaterThan(idxCompactW1120);

    // 1920x1080 (>=1440px & >=781px) & base & cascade order remain intact
    expect(css).toMatch(
      /@media\s*\(min-width:\s*1440px\)\s*and\s*\(min-height:\s*781px\)[\s\S]*?\.nc-hud\s*>\s*\.nc-entrance-skip-hint\s*\{[\s\S]*?bottom:\s*192px;/,
    );
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);
  });

  it('[R102-1][P1] arms Boss same-frame skip guard on explicit skip keys, skip-hint pill click, canvas skip click, and arrive Tab/Q/onCycleTarget so rapid 2nd presses buffer instead of blindly executing Turn 1', () => {
    installGlobals();

    // 1. Explicit skip keys on Boss battle: single press runs 0 actions on update(); same-frame 2nd Space/Enter/KeyJ/KeyF/KeyP buffers until update()
    for (const skipCode of ['Space', 'Enter', 'NumpadEnter', 'Escape'] as const) {
      // 1a. Single press runs 0 actions on update()
      {
        const scene = new ExploreScene() as unknown as ExploreSceneR102Access;
        try {
          enterBattle(scene, { isBoss: true });
          const dispatchSpy = vi.spyOn(scene, 'dispatch');
          scene.onKeyDown(makeTrackedKey(skipCode).event);
          expect(scene.battleEntrance.isActive(), `Boss ${skipCode} skips`).toBe(false);
          scene.update(1016, 16.67);
          expect(dispatchSpy, `Boss single ${skipCode} consumes 0 turns`).not.toHaveBeenCalled();
        } finally {
          scene.dispose();
        }
      }

      // 1b. Same-frame 2nd action key after explicit Boss skip buffers safely until update()
      for (const followCase of [
        { code: 'Space', expectedType: 'use_skill' },
        { code: 'Enter', expectedType: 'use_skill' },
        { code: 'KeyJ', expectedType: 'use_skill' },
        { code: 'KeyF', expectedType: 'flee' },
        { code: 'KeyP', expectedType: 'attempt_pact' },
      ] as const) {
        const scene = new ExploreScene() as unknown as ExploreSceneR102Access;
        try {
          enterBattle(scene, { isBoss: true });
          const tickBefore = scene.runState!.tick;
          const dispatchSpy = vi.spyOn(scene, 'dispatch');

          scene.onKeyDown(makeTrackedKey(skipCode).event);
          expect(scene.battleEntrance.isActive()).toBe(false);
          expect(dispatchSpy).not.toHaveBeenCalled();

          // Same-frame 2nd press on Boss MUST be guarded synchronously (0 sync dispatch)
          scene.onKeyDown(makeTrackedKey(followCase.code).event);
          expect(
            dispatchSpy,
            `Boss ${skipCode} + same-frame ${followCase.code} must NOT dispatch synchronously`,
          ).toHaveBeenCalledTimes(0);
          expect(scene.runState!.tick).toBe(tickBefore);

          // Next update() dispatches buffered follow-up ONCE cleanly
          scene.update(1016, 16.67);
          expect(dispatchSpy).toHaveBeenCalledTimes(1);
          expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({ type: followCase.expectedType });
        } finally {
          scene.dispose();
        }
      }
    }

    // 2. HUD skip-hint pill click (onSkipBattleEntrance) on Boss battle
    {
      const uiContainer = new FakeEl('div');
      const scene = new ExploreScene({
        uiContainer: uiContainer as unknown as HTMLElement,
      }) as unknown as ExploreSceneR102Access;
      try {
        scene.create();
        enterBattle(scene, { isBoss: true });
        const skipHint = uiContainer.findByClass('nc-entrance-skip-hint')!;
        expect(skipHint).not.toBeNull();
        const dispatchSpy = vi.spyOn(scene, 'dispatch');

        // Single pill click skips cleanly, 0 actions on update()
        skipHint.dispatch('click');
        expect(scene.battleEntrance.isActive()).toBe(false);
        scene.update(1016, 16.67);
        expect(dispatchSpy).not.toHaveBeenCalled();

        // Pill click + same-frame KeyJ on Boss guards synchronous execution and flushes on update()
        enterBattle(scene, { isBoss: true });
        dispatchSpy.mockClear();
        const tickBefore = scene.runState!.tick;
        skipHint.dispatch('click');
        expect(scene.battleEntrance.isActive()).toBe(false);
        scene.onKeyDown(makeTrackedKey('KeyJ').event);
        expect(dispatchSpy, 'Boss pill skip + same-frame KeyJ must NOT execute sync').toHaveBeenCalledTimes(0);
        expect(scene.runState!.tick).toBe(tickBefore);
        scene.update(2016, 16.67);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({ type: 'use_skill', skillIndex: 0 });
      } finally {
        scene.dispose();
      }
    }

    // 3. Canvas skip click (handleStagePointerDown) on Boss battle
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR102Access;
      try {
        enterBattle(scene, { isBoss: true });
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        const tickBefore = scene.runState!.tick;

        scene.handleStagePointerDown({
          x: 640,
          y: 360,
          button: 0,
          rightButtonDown: () => false,
          event: { target: null },
        });
        expect(scene.battleEntrance.isActive()).toBe(false);
        expect(dispatchSpy).not.toHaveBeenCalled();

        scene.onKeyDown(makeTrackedKey('KeyF').event);
        expect(dispatchSpy, 'Boss canvas skip + same-frame KeyF must NOT execute sync').toHaveBeenCalledTimes(0);
        expect(scene.runState!.tick).toBe(tickBefore);

        scene.update(1016, 16.67);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({ type: 'flee' });
      } finally {
        scene.dispose();
      }
    }

    // 4. Boss `arrive` immediate Tab/Q AND HUD onCycleTarget forward target cycle ONCE and still guard same-frame KeyJ
    for (const mode of ['Tab', 'KeyQ', 'hud-click'] as const) {
      const uiContainer = new FakeEl('div');
      const scene = new ExploreScene({
        uiContainer: uiContainer as unknown as HTMLElement,
      }) as unknown as ExploreSceneR102Access;
      try {
        scene.create();
        enterBattle(scene, { isBoss: true });
        // Ensure >=2 living foes so target cycling is observable & HUD target button is wired
        const b = scene.runState!.battle!;
        if (b.enemies.length < 2) {
          const clone = { ...b.enemies[0]!, uid: 'boss_minion_r102' };
          scene.runState = {
            ...scene.runState!,
            battle: { ...b, enemies: [...b.enemies, clone] },
          };
          scene.refreshViewModel();
        }
        let t = 1000;
        let guard = 0;
        while (scene.battleEntrance.getSnapshot().phase !== 'arrive' && guard < 80) {
          scene.update(t, 16.67);
          t += 16.67;
          guard += 1;
        }
        expect(scene.battleEntrance.getSnapshot().phase).toBe('arrive');
        expect(scene.battleEntrance.isInputLocked()).toBe(true);
        expect(scene.selectedTargetIndex).toBe(0);

        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        const tickBefore = scene.runState!.tick;

        if (mode === 'hud-click') {
          const targetBtn = uiContainer.findByClass('nc-battle-action-btn--target')!;
          expect(targetBtn).not.toBeNull();
          targetBtn.dispatch('click');
        } else {
          scene.onKeyDown(makeTrackedKey(mode).event);
        }

        expect(scene.battleEntrance.isActive(), `Boss arrive ${mode} skips`).toBe(false);
        expect(scene.hasManualTargetSelection, `Boss arrive ${mode} immediately forwards target lock`).toBe(true);
        expect(scene.selectedTargetIndex, `Boss arrive ${mode} locks front Boss 0 ([R105-Play-1])`).toBe(0);

        // Same-frame KeyJ after Boss arrive Tab/Q/onCycleTarget MUST be guarded synchronously!
        scene.onKeyDown(makeTrackedKey('KeyJ').event);
        expect(
          dispatchSpy,
          `Boss arrive ${mode} + same-frame KeyJ must NOT dispatch synchronously`,
        ).toHaveBeenCalledTimes(0);
        expect(scene.runState!.tick).toBe(tickBefore);

        scene.update(t, 16.67);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({ type: 'use_skill', skillIndex: 0 });
      } finally {
        scene.dispose();
      }
    }
  });

  it('[R102-2][P1] prevents same-frame Tab/Q & HUD onCycleTarget double target-cycle / snap-back during alert & wipe on both normal and Boss battles', () => {
    installGlobals();

    const ensureTwoLivingFoes = (scene: ExploreSceneR102Access): void => {
      const b = scene.runState!.battle!;
      if (b.enemies.filter((e) => e.hp > 0).length < 2) {
        const clone = { ...b.enemies[0]!, uid: 'foe_pair_r102_2' };
        scene.runState = {
          ...scene.runState!,
          battle: { ...b, enemies: [b.enemies[0]!, clone] },
        };
        scene.refreshViewModel();
      } else if (b.enemies.length > 2) {
        scene.runState = {
          ...scene.runState!,
          battle: { ...b, enemies: b.enemies.slice(0, 2) },
        };
        scene.refreshViewModel();
      }
    };

    for (const isBoss of [false, true] as const) {
      for (const targetPhase of ['alert', 'wipe'] as const) {
        for (const trigger of ['Tab', 'KeyQ', 'hud-click'] as const) {
          const uiContainer = new FakeEl('div');
          const scene = new ExploreScene({
            uiContainer: uiContainer as unknown as HTMLElement,
          }) as unknown as ExploreSceneR102Access;
          try {
            scene.create();
            enterBattle(scene, { isBoss });
            ensureTwoLivingFoes(scene);
            let t = 1000;
            let guard = 0;
            while (scene.battleEntrance.getSnapshot().phase !== targetPhase && guard < 80) {
              scene.update(t, 16.67);
              t += 16.67;
              guard += 1;
            }
            expect(scene.battleEntrance.getSnapshot().phase).toBe(targetPhase);
            expect(scene.battleEntrance.isInputLocked()).toBe(true);
            expect(scene.selectedTargetIndex).toBe(0);

            const cycleSpy = vi.spyOn(scene, 'cycleBattleTarget');
            const targetBtn = uiContainer.findByClass('nc-battle-action-btn--target')!;
            expect(targetBtn).not.toBeNull();

            const fireOnce = (): void => {
              if (trigger === 'hud-click') {
                targetBtn.dispatch('click');
              } else {
                scene.onKeyDown(makeTrackedKey(trigger).event);
              }
            };

            // Press 1 during alert/wipe: skips entrance & buffers { kind: 'tab' } (0 sync cycles)
            fireOnce();
            expect(scene.battleEntrance.isActive()).toBe(false);
            expect(cycleSpy).toHaveBeenCalledTimes(0);
            expect(scene.selectedTargetIndex).toBe(0);

            // Same-frame Press 2: normal flushes ONCE sync (1 lock -> idx 0, manual=true); boss guards sync (0 calls -> manual=false)
            fireOnce();
            expect(
              cycleSpy,
              `${isBoss ? 'boss' : 'normal'} ${targetPhase} ${trigger} 2nd same-frame press`,
            ).toHaveBeenCalledTimes(isBoss ? 0 : 1);
            expect(scene.hasManualTargetSelection).toBe(!isBoss);
            expect(scene.selectedTargetIndex).toBe(0);

            // Next update(): total cycleBattleTarget calls MUST be exactly 1 (locked on 0, ZERO double-cycle onto 1!)
            scene.update(t, 16.67);
            expect(
              cycleSpy,
              `${isBoss ? 'boss' : 'normal'} ${targetPhase} ${trigger} must cycle exactly ONCE across same-frame double-press + update()`,
            ).toHaveBeenCalledTimes(1);
            expect(
              scene.hasManualTargetSelection,
              `${isBoss ? 'boss' : 'normal'} ${targetPhase} ${trigger} locks front target on single flush`,
            ).toBe(true);
            expect(
              scene.selectedTargetIndex,
              `${isBoss ? 'boss' : 'normal'} ${targetPhase} ${trigger} must stay locked on 0 with 0 double-cycle`,
            ).toBe(0);
          } finally {
            scene.dispose();
          }
        }
      }
    }
  });
});
