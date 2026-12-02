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
  type SimEvent,
  type StarterCreatureSpec,
} from '../src/sim/index';
import type { UiViewModel } from '../src/ui/viewModel';

interface ExploreSceneR42Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  battleEntrance: BattleEntranceDirector;
  bufferedBattleEntranceAction: unknown;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  baseCampOpen: boolean;
  codexModal: { isOpen(): boolean; open?(c: unknown): void; close?(): void } | null;
  chronicleModal: { isOpen(): boolean } | null;
  shrineOfferModal: { isOpen(): boolean } | null;
  sanctuaryModal: { isOpen(): boolean } | null;
  vaultOfferModal: { isOpen(): boolean } | null;
  altarOfferModal: { isOpen(): boolean } | null;
  eliteTrialModal: { isOpen(): boolean } | null;
  pactReplaceModal: { isOpen(): boolean } | null;
  settlementOverlay: { isOpen(): boolean } | null;
  pactReplacedMemberName: string | null;
  exploreLeadSwapWhisper: string | null;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  update(time: number, delta: number): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  refreshViewModel(): void;
  readSnapshot(): UiViewModel;
  skipBattleEntrance(): void;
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

function makeKey(code: string, repeat = false): KeyboardEvent {
  return {
    code,
    key: code,
    repeat,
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
  let path: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      path = cur.path;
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
  for (const dir of path) {
    const next = step(st, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') {
      return { preState: st, triggerDir: dir };
    }
    st = next;
  }
  throw new Error('Failed to reach battle trigger step');
}

function findThreeActiveSkillStarter(): string {
  const sp = CONTENT_PACK.species.find((s) => {
    const activeSkills = s.skillIds
      .map((id) => CONTENT_PACK.skills.find((sk) => sk.id === id))
      .filter((sk) => sk !== undefined && sk.trigger === 'active');
    return activeSkills.length >= 3;
  });
  if (!sp) {
    return 'echo_eave';
  }
  return sp.id;
}

class FakeEl {
  public readonly tagName: string;
  public readonly children: FakeEl[] = [];
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public className = '';
  public textContent = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev?: unknown) => void>>();
  public getContext(): null {
    return null;
  }
  public blur(): void {}
  public focus(): void {}
  public readonly classList = {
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
      const has = this.classList.contains(cls);
      const next = force ?? !has;
      if (next) this.classList.add(cls);
      else this.classList.remove(cls);
      return next;
    },
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  append(...nodes: FakeEl[]): void {
    this.children.push(...nodes);
  }
  appendChild<T extends FakeEl>(node: T): T {
    this.children.push(node);
    return node;
  }
  replaceChildren(...nodes: FakeEl[]): void {
    this.children.length = 0;
    this.children.push(...nodes);
  }
  remove(): void {}
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'class') this.className = value;
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  addEventListener(type: string, fn: (ev?: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev?: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  dispatch(type: string, ev: unknown = {}): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(ev);
    }
  }
  querySelectorAll(): FakeEl[] {
    return [];
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  findByClass(cls: string): FakeEl | null {
    if (this.classList.contains(cls)) return this;
    for (const child of this.children) {
      const hit = child.findByClass(cls);
      if (hit !== null) return hit;
    }
    return null;
  }
  findAllByClass(cls: string, out: FakeEl[] = []): FakeEl[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const child of this.children) {
      child.findAllByClass(cls, out);
    }
    return out;
  }
}

describe('R42 Feel Fixes — 1-Slot Battle Entrance Input Buffer & Stale Battle Whisper Cleanup', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origDocument = (globalThis as { document?: unknown }).document;
  const origNode = (globalThis as { Node?: unknown }).Node;
  const origElement = (globalThis as { Element?: unknown }).Element;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
  const origHTMLCanvasElement = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;

  function installGlobals(withFakeDom = false): void {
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
    if (withFakeDom) {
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
    } else if (typeof (globalThis as { HTMLElement?: unknown }).HTMLElement === 'undefined') {
      class MockHTMLElement {}
      class MockHTMLButtonElement extends MockHTMLElement {}
      (globalThis as { HTMLElement?: unknown }).HTMLElement = MockHTMLElement;
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = MockHTMLButtonElement;
    }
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
    scene: ExploreSceneR42Access,
    seed = 3,
    starterParty?: readonly StarterCreatureSpec[],
  ): void {
    const { preState, triggerDir } = findEncounterApproach(seed, starterParty);
    scene.runState = preState;
    scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
    scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
    expect(scene.runState?.phase).toBe('battle');
    expect(scene.battleEntrance.isActive()).toBe(true);
    expect(scene.battleEntrance.isInputLocked()).toBe(true);
  }

  // ===========================================================================
  // Fix 1: 1-Slot Battle Input Buffer During Battle Entrance
  // ===========================================================================

  describe('Fix 1 — 1-Slot Battle Input Buffer During Battle Entrance', () => {
    it('buffers a single [J] press during battle entrance (alert/wipe/arrive) and executes skill 0 ONCE on update() without requiring a second keypress', () => {
      installGlobals();
      for (const targetPhase of ['alert', 'wipe', 'arrive'] as const) {
        const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
        try {
          enterBattle(scene, 3);
          let t = 1000;
          let guard = 0;
          while (scene.battleEntrance.getSnapshot().phase !== targetPhase && guard < 80) {
            scene.update(t, 16.67);
            t += 16.67;
            guard += 1;
          }
          expect(scene.battleEntrance.getSnapshot().phase).toBe(targetPhase);
          expect(scene.battleEntrance.isInputLocked()).toBe(true);

          const tickAtEnter = scene.runState!.tick;
          const dispatchSpy = vi.spyOn(scene, 'dispatch');

          // Single [J] press during entrance lockout: must NOT execute synchronously inside onKeyDown
          scene.onKeyDown(makeKey('KeyJ'));
          expect(scene.runState!.tick).toBe(tickAtEnter);
          expect(dispatchSpy).not.toHaveBeenCalled();

          // Very next update() tick executes the buffered [J] skill immediately!
          scene.update(t, 16.67);
          t += 16.67;
          expect(dispatchSpy).toHaveBeenCalledTimes(1);
          expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({
            type: 'use_skill',
            skillIndex: scene.currentVm.battle?.activeSkills?.[0]?.skillIndex ?? 0,
          });
          expect(scene.runState!.tick).toBeGreaterThan(tickAtEnter);

          // Subsequent update() ticks MUST NOT re-fire the buffered action
          const tickAfterFlush = scene.runState!.tick;
          scene.update(t, 16.67);
          scene.update(t + 16.67, 16.67);
          expect(dispatchSpy).toHaveBeenCalledTimes(1);
          expect(scene.runState!.tick).toBe(tickAfterFlush);
        } finally {
          scene.dispose();
        }
      }
    });

    it('buffers and executes [K], [L], [2] (switch), [P] (pact), [F] (flee), and [Tab] (during alert/wipe) in ONE keypress', () => {
      installGlobals();
      const threeSkillSpecies = findThreeActiveSkillStarter();
      const starters: readonly StarterCreatureSpec[] = [
        { speciesId: threeSkillSpecies },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ];

      // [K] -> skill slot 1
      {
        const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
        try {
          enterBattle(scene, 3, starters);
          const expectedSkillIdx = scene.currentVm.battle!.activeSkills![1]!.skillIndex;
          const dispatchSpy = vi.spyOn(scene, 'dispatch');
          scene.onKeyDown(makeKey('KeyK'));
          expect(dispatchSpy).not.toHaveBeenCalled();
          scene.update(1016, 16.67);
          expect(dispatchSpy).toHaveBeenCalledTimes(1);
          expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({
            type: 'use_skill',
            skillIndex: expectedSkillIdx,
          });
        } finally {
          scene.dispose();
        }
      }

      // [L] -> skill slot 2 (when 3rd active skill exists)
      {
        const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
        try {
          enterBattle(scene, 3, starters);
          const thirdSlot = scene.currentVm.battle?.activeSkills?.[2];
          if (thirdSlot !== undefined) {
            const dispatchSpy = vi.spyOn(scene, 'dispatch');
            scene.onKeyDown(makeKey('KeyL'));
            expect(dispatchSpy).not.toHaveBeenCalled();
            scene.update(1016, 16.67);
            expect(dispatchSpy).toHaveBeenCalledTimes(1);
            expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({
              type: 'use_skill',
              skillIndex: thirdSlot.skillIndex,
            });
          }
        } finally {
          scene.dispose();
        }
      }

      // [2] -> switch_active memberIndex 1
      {
        const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
        try {
          enterBattle(scene, 3, starters);
          const dispatchSpy = vi.spyOn(scene, 'dispatch');
          scene.onKeyDown(makeKey('Digit2'));
          expect(dispatchSpy).not.toHaveBeenCalled();
          scene.update(1016, 16.67);
          expect(dispatchSpy).toHaveBeenCalledTimes(1);
          expect(dispatchSpy.mock.calls[0]?.[0]).toEqual({ type: 'switch_active', memberIndex: 1 });
          expect(scene.runState!.party.activeIndex).toBe(1);
        } finally {
          scene.dispose();
        }
      }

      // [P] -> attempt_pact
      {
        const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
        try {
          enterBattle(scene, 3, starters);
          const dispatchSpy = vi.spyOn(scene, 'dispatch');
          scene.onKeyDown(makeKey('KeyP'));
          expect(dispatchSpy).not.toHaveBeenCalled();
          scene.update(1016, 16.67);
          expect(dispatchSpy).toHaveBeenCalledTimes(1);
          expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({ type: 'attempt_pact' });
        } finally {
          scene.dispose();
        }
      }

      // [F] -> flee
      {
        const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
        try {
          enterBattle(scene, 3, starters);
          const dispatchSpy = vi.spyOn(scene, 'dispatch');
          scene.onKeyDown(makeKey('KeyF'));
          expect(dispatchSpy).not.toHaveBeenCalled();
          scene.update(1016, 16.67);
          expect(dispatchSpy).toHaveBeenCalledTimes(1);
          expect(dispatchSpy.mock.calls[0]?.[0]).toEqual({ type: 'flee' });
          expect(scene.runState!.phase).toBe('explore');
        } finally {
          scene.dispose();
        }
      }

      // [Tab] during alert -> does NOT blindly shift synchronously, then shifts target on next update()
      {
        const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
        try {
          enterBattle(scene, 3, starters);
          expect(scene.battleEntrance.getSnapshot().phase).toBe('alert');
          expect(scene.runState!.battle!.enemies.filter((e) => e.hp > 0).length).toBeGreaterThanOrEqual(2);
          const tickBefore = scene.runState!.tick;
          scene.onKeyDown(makeKey('Tab'));
          expect(scene.selectedTargetIndex).toBe(0);
          scene.update(1016, 16.67);
          expect(scene.selectedTargetIndex).toBe(1);
          expect(scene.hasManualTargetSelection).toBe(true);
          expect(scene.runState!.tick).toBe(tickBefore);
        } finally {
          scene.dispose();
        }
      }
    });

    it('enforces 1-slot latest-wins overwrite, ignores event.repeat, flushes on exact natural unlock tick, and clears slot BEFORE execution (re-entrancy safe)', () => {
      installGlobals();
      const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
      try {
        enterBattle(scene, 3);
        const tickAtEnter = scene.runState!.tick;

        // 1. Hold repeat during entrance MUST be ignored (no buffer, no skip)
        scene.onKeyDown(makeKey('KeyJ', true));
        expect(scene.battleEntrance.isInputLocked()).toBe(true);
        expect(scene.bufferedBattleEntranceAction).toBeNull();

        // 2. When lockout stays active across ticks until natural unlock, buffered action waits and fires on EXACT unlock tick
        scene.bufferedBattleEntranceAction = { kind: 'skill', skillIndex: 0 };
        // Latest-wins overwrite while locked (simulate 1-slot replacement before unlock)
        scene.bufferedBattleEntranceAction = { kind: 'switch', memberIndex: 1 };

        let slotWasClearedBeforeDispatch = false;
        const origDispatch = scene.dispatch.bind(scene);
        const dispatchSpy = vi.spyOn(scene, 'dispatch').mockImplementation((input, isRep, carry) => {
          slotWasClearedBeforeDispatch = scene.bufferedBattleEntranceAction === null;
          origDispatch(input, isRep, carry);
        });

        let t = 1000;
        let guard = 0;
        while (scene.battleEntrance.isInputLocked() && guard < 100) {
          scene.update(t, 16.67);
          t += 16.67;
          guard += 1;
          if (scene.battleEntrance.isInputLocked()) {
            expect(dispatchSpy).not.toHaveBeenCalled();
            expect(scene.runState!.tick).toBe(tickAtEnter);
          }
        }

        // On exact unlock tick, ONLY the latest buffered action ({ kind: 'switch', memberIndex: 1 }) fired!
        expect(scene.battleEntrance.isInputLocked()).toBe(false);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(dispatchSpy.mock.calls[0]?.[0]).toEqual({ type: 'switch_active', memberIndex: 1 });
        expect(slotWasClearedBeforeDispatch).toBe(true);
        expect(scene.bufferedBattleEntranceAction).toBeNull();
      } finally {
        scene.dispose();
      }
    });

    it('clears the buffered action on Escape, opening any modal, leaving battle, restart, and dispose()', () => {
      installGlobals();

      // 1. Escape before update() cancels buffered [J]
      {
        const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
        try {
          enterBattle(scene, 3);
          const dispatchSpy = vi.spyOn(scene, 'dispatch');
          scene.onKeyDown(makeKey('KeyJ'));
          expect(scene.bufferedBattleEntranceAction).not.toBeNull();
          scene.onKeyDown(makeKey('Escape'));
          expect(scene.bufferedBattleEntranceAction).toBeNull();
          scene.update(1016, 16.67);
          expect(dispatchSpy).not.toHaveBeenCalled();
        } finally {
          scene.dispose();
        }
      }

      // 2. Escape pressed directly during locked entrance leaves buffer null
      {
        const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
        try {
          enterBattle(scene, 3);
          const dispatchSpy = vi.spyOn(scene, 'dispatch');
          scene.onKeyDown(makeKey('Escape'));
          expect(scene.bufferedBattleEntranceAction).toBeNull();
          scene.update(1016, 16.67);
          expect(dispatchSpy).not.toHaveBeenCalled();
        } finally {
          scene.dispose();
        }
      }

      // 3. Opening any blocking modal clears buffer and prevents execution on update()
      const modalFields = [
        'codexModal',
        'chronicleModal',
        'shrineOfferModal',
        'sanctuaryModal',
        'vaultOfferModal',
        'altarOfferModal',
        'eliteTrialModal',
        'pactReplaceModal',
        'settlementOverlay',
      ] as const;
      for (const field of modalFields) {
        const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
        try {
          enterBattle(scene, 3);
          const dispatchSpy = vi.spyOn(scene, 'dispatch');
          scene.onKeyDown(makeKey('KeyJ'));
          expect(scene.bufferedBattleEntranceAction).not.toBeNull();
          (scene as unknown as Record<string, unknown>)[field] = {
            isOpen: () => true,
            close: () => {},
            destroy: () => {},
          };
          scene.update(1016, 16.67);
          expect(dispatchSpy).not.toHaveBeenCalled();
          expect(scene.bufferedBattleEntranceAction).toBeNull();
        } finally {
          scene.dispose();
        }
      }

      // 4. BaseCamp open clears buffer
      {
        const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
        try {
          enterBattle(scene, 3);
          const dispatchSpy = vi.spyOn(scene, 'dispatch');
          scene.onKeyDown(makeKey('KeyJ'));
          scene.baseCampOpen = true;
          scene.update(1016, 16.67);
          expect(dispatchSpy).not.toHaveBeenCalled();
          expect(scene.bufferedBattleEntranceAction).toBeNull();
        } finally {
          scene.dispose();
        }
      }

      // 5. Leaving battle (phase !== 'battle') clears buffer
      {
        const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
        try {
          enterBattle(scene, 3);
          const dispatchSpy = vi.spyOn(scene, 'dispatch');
          scene.onKeyDown(makeKey('KeyJ'));
          scene.runState = { ...scene.runState!, phase: 'explore', battle: null };
          scene.update(1016, 16.67);
          expect(dispatchSpy).not.toHaveBeenCalled();
          expect(scene.bufferedBattleEntranceAction).toBeNull();
        } finally {
          scene.dispose();
        }
      }

      // 6. Restart clears buffer
      {
        const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
        try {
          enterBattle(scene, 3);
          scene.onKeyDown(makeKey('KeyJ'));
          expect(scene.bufferedBattleEntranceAction).not.toBeNull();
          scene.dispatch({ type: 'restart' });
          expect(scene.bufferedBattleEntranceAction).toBeNull();
        } finally {
          scene.dispose();
        }
      }

      // 7. dispose() / teardownResources() clears buffer
      {
        const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
        enterBattle(scene, 3);
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.bufferedBattleEntranceAction).not.toBeNull();
        scene.dispose();
        expect(scene.bufferedBattleEntranceAction).toBeNull();
      }
    });

    it('buffers HUD skill button click during battle entrance and executes on next update()', () => {
      installGlobals(true);
      const uiContainer = new FakeEl('div');
      const scene = new ExploreScene({
        uiContainer: uiContainer as unknown as HTMLElement,
      }) as unknown as ExploreSceneR42Access;
      try {
        scene.create();
        enterBattle(scene, 3);
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        const skillBtns = uiContainer
          .findAllByClass('nc-battle-action-btn')
          .filter((el) => el.dataset.skillSlot === '0');
        expect(skillBtns.length).toBeGreaterThan(0);

        // Clicking skill button 0 during entrance lockout buffers instead of swallowing
        skillBtns[0]!.dispatch('click');
        expect(dispatchSpy).not.toHaveBeenCalled();
        scene.update(1016, 16.67);
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({ type: 'use_skill' });
      } finally {
        scene.dispose();
      }
    });
  });

  // ===========================================================================
  // Fix 2: Clear Stale Battle Whisper Upon Returning to Explore
  // ===========================================================================

  describe('Fix 2 — Clear Stale Battle Whisper Upon Returning to Explore', () => {
    it('replaces stale shield_broken / combat-only whisper on battle -> explore victory with concise Chinese explore/victory summary', () => {
      installGlobals();
      const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
      try {
        const baseExplore = createRun(3, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          content: CONTENT_PACK,
        });

        // Case A: Finishing blow broke shield + killed enemy + full HP (no heal_resolved) -> previously stuck on "#15 护盾碎裂！破绽大开"!
        const shieldBreakWinEvents: readonly SimEvent[] = [
          {
            type: 'attack_resolved',
            actorUid: baseExplore.party.members[0]!.uid,
            targetUid: 'enemy_0',
            skillId: 'echo_slash',
            damage: 14,
            blockedByShield: 6,
            relation: 'neutral',
            isCrit: false,
          },
          { type: 'shield_broken', targetUid: 'enemy_0' },
          { type: 'unit_fainted', uid: 'enemy_0', side: 'enemy' },
          { type: 'phase_changed', from: 'battle', to: 'explore' },
        ];
        scene.runState = {
          ...baseExplore,
          tick: 15,
          phase: 'explore',
          battle: null,
          lastEvents: shieldBreakWinEvents,
        };
        scene.refreshViewModel();
        const winLineNoHeal = scene.currentVm.latestEventLine ?? '';
        expect(winLineNoHeal).not.toContain('护盾碎裂');
        expect(winLineNoHeal).not.toContain('破绽大开');
        expect(winLineNoHeal).toContain('#15');
        expect(winLineNoHeal).toContain('胜出脱战');
        expect(winLineNoHeal).not.toMatch(FORBIDDEN_TERMS_RE);

        // Case B: Finishing blow broke shield + post-battle recovery heal_resolved (+9 and +5 -> +14)
        const shieldBreakWinWithHealEvents: readonly SimEvent[] = [
          {
            type: 'heal_resolved',
            actorUid: baseExplore.party.members[0]!.uid,
            targetUid: baseExplore.party.members[0]!.uid,
            amount: 99, // mid-turn combat heal BEFORE unit_fainted must NOT inflate post-battle recovery!
            resultingHp: 40,
          },
          { type: 'shield_broken', targetUid: 'enemy_0' },
          { type: 'unit_fainted', uid: 'enemy_0', side: 'enemy' },
          {
            type: 'heal_resolved',
            actorUid: baseExplore.party.members[0]!.uid,
            targetUid: baseExplore.party.members[0]!.uid,
            amount: 9,
            resultingHp: 32,
          },
          {
            type: 'heal_resolved',
            actorUid: baseExplore.party.members[1]!.uid,
            targetUid: baseExplore.party.members[1]!.uid,
            amount: 5,
            resultingHp: 28,
          },
          { type: 'phase_changed', from: 'battle', to: 'explore' },
        ];
        scene.runState = {
          ...baseExplore,
          tick: 15,
          phase: 'explore',
          battle: null,
          lastEvents: shieldBreakWinWithHealEvents,
        };
        scene.refreshViewModel();
        const winLineWithHeal = scene.currentVm.latestEventLine ?? '';
        expect(winLineWithHeal).not.toContain('护盾碎裂');
        expect(winLineWithHeal).not.toContain('破绽大开');
        expect(winLineWithHeal).toContain('#15');
        expect(winLineWithHeal).toContain('胜出脱战');
        expect(winLineWithHeal).toContain('+14');
        expect(winLineWithHeal).not.toContain('99');
        expect(winLineWithHeal).not.toMatch(FORBIDDEN_TERMS_RE);
      } finally {
        scene.dispose();
      }
    });

    it('clears stale combat-only whispers lingering during explore (without phase_changed) and updates HUD whisper bar cleanly', () => {
      installGlobals(true);
      const uiContainer = new FakeEl('div');
      const scene = new ExploreScene({
        uiContainer: uiContainer as unknown as HTMLElement,
      }) as unknown as ExploreSceneR42Access;
      try {
        scene.create();
        const baseExplore = createRun(3, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          content: CONTENT_PACK,
        });

        const staleCombatCases: readonly (readonly SimEvent[])[] = [
          [{ type: 'shield_broken', targetUid: 'enemy_0' }],
          [{ type: 'weakness_applied', targetUid: 'enemy_0', stacks: 2, totalWeakness: 4 }],
          [
            {
              type: 'status_damage',
              targetUid: 'enemy_0',
              statusId: 'corrode',
              stacks: 2,
              damage: 6,
              blockedByShield: 0,
              remainingHp: 10,
            },
          ],
          [
            { type: 'shield_broken', targetUid: 'enemy_0' },
            {
              type: 'moved',
              dir: 'right',
              from: { x: 1, y: 1 },
              to: { x: 2, y: 1 },
              floor: 1,
            },
          ],
        ];

        const whisperBar = uiContainer.findByClass('nc-whisper-bar');
        expect(whisperBar).not.toBeNull();

        for (const events of staleCombatCases) {
          scene.runState = {
            ...baseExplore,
            tick: 22,
            phase: 'explore',
            battle: null,
            lastEvents: events,
          };
          scene.refreshViewModel();
          const text = scene.currentVm.latestEventLine ?? '';
          expect(text).not.toContain('护盾碎裂');
          expect(text).not.toContain('破绽大开');
          expect(text).not.toContain('破绽叠加');
          expect(text).not.toContain('侵蚀发作');
          expect(whisperBar!.textContent).not.toContain('护盾碎裂');
        }
      } finally {
        scene.dispose();
      }
    });

    it('preserves battle-phase shield_broken whispers AND high-priority post-battle/explore whispers (boss_defeated, pact_resolved, fled, moved, pending offers)', () => {
      installGlobals();
      const scene = new ExploreScene() as unknown as ExploreSceneR42Access;
      try {
        // 1. During active battle: shield_broken whisper MUST remain intact!
        enterBattle(scene, 3);
        const enemyUid = scene.runState!.battle!.enemies[0]!.uid;
        scene.runState = {
          ...scene.runState!,
          tick: 15,
          lastEvents: [{ type: 'shield_broken', targetUid: enemyUid }],
        };
        scene.refreshViewModel();
        expect(scene.currentVm.latestEventLine ?? '').toContain('护盾碎裂！破绽大开');

        const baseExplore = createRun(3, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          content: CONTENT_PACK,
        });

        // 2. pact_resolved on battle -> explore MUST be preserved (with pactReplacedMemberName if set)
        scene.pactReplacedMemberName = '苔蚀兽';
        scene.runState = {
          ...baseExplore,
          tick: 18,
          phase: 'explore',
          battle: null,
          lastEvents: [
            { type: 'shield_broken', targetUid: 'enemy_0' },
            {
              type: 'pact_resolved',
              speciesId: 'echo_eave',
              succeeded: true,
              chanceBp: 8500,
              enraged: false,
            },
            { type: 'phase_changed', from: 'battle', to: 'explore' },
          ],
        };
        scene.refreshViewModel();
        expect(scene.currentVm.latestEventLine ?? '').toContain('结契成功');
        expect(scene.currentVm.latestEventLine ?? '').toContain('已替换「苔蚀兽」');
        scene.pactReplacedMemberName = null;

        // 3. fled on battle -> explore MUST be preserved
        scene.runState = {
          ...baseExplore,
          tick: 19,
          phase: 'explore',
          battle: null,
          lastEvents: [
            { type: 'fled', succeeded: true, hostilityDelta: 8 },
            { type: 'phase_changed', from: 'battle', to: 'explore' },
          ],
        };
        scene.refreshViewModel();
        expect(scene.currentVm.latestEventLine ?? '').toContain('撤退脱战');

        // 4. boss_defeated on battle -> explore MUST be preserved
        scene.runState = {
          ...baseExplore,
          tick: 20,
          phase: 'explore',
          battle: null,
          lastEvents: [
            { type: 'shield_broken', targetUid: 'boss_0' },
            {
              type: 'boss_defeated',
              bossUid: 'boss_0',
              archetypeId: 'f3_abyss',
              floor: 3,
              finalPhase: 2,
              outcome: 'slain',
              partyHealAmount: 20,
              relicRewardGranted: false,
            },
            { type: 'phase_changed', from: 'battle', to: 'explore' },
          ],
        };
        scene.refreshViewModel();
        expect(scene.currentVm.latestEventLine ?? '').toContain('伏诛退散');

        // 5. Normal explore moved whisper MUST be preserved
        scene.runState = {
          ...baseExplore,
          tick: 21,
          phase: 'explore',
          battle: null,
          lastEvents: [
            {
              type: 'moved',
              dir: 'right',
              from: { x: 2, y: 2 },
              to: { x: 3, y: 2 },
              floor: 1,
            },
          ],
        };
        scene.refreshViewModel();
        expect(scene.currentVm.latestEventLine ?? '').toContain('向东行至 (3, 2)');
      } finally {
        scene.dispose();
      }
    });

    it('plays a real battle to victory via ExploreScene.dispatch and verifies zero stale combat whispers on return to explore and subsequent moves', () => {
      installGlobals(true);
      const uiContainer = new FakeEl('div');
      const scene = new ExploreScene({
        uiContainer: uiContainer as unknown as HTMLElement,
      }) as unknown as ExploreSceneR42Access;
      try {
        scene.create();
        enterBattle(scene, 3);
        // Set enemies to 1 HP + 1 shield so the finishing [J] strike breaks shield AND wins the battle in 1 turn!
        const b = scene.runState!.battle!;
        scene.runState = {
          ...scene.runState!,
          battle: {
            ...b,
            enemies: b.enemies.map((e, i) =>
              i === 0 ? { ...e, hp: 1, shield: 1 } : { ...e, hp: 0, shield: 0 },
            ),
          },
        };
        scene.refreshViewModel();

        // Single buffered [J] during battle entrance -> next update() executes finishing blow!
        scene.onKeyDown(makeKey('KeyJ'));
        scene.update(1016, 16.67);

        expect(scene.runState!.phase).toBe('explore');
        expect(scene.runState!.battle).toBeNull();
        expect(scene.runState!.lastEvents.some((ev) => ev.type === 'shield_broken')).toBe(true);

        const whisperBar = uiContainer.findByClass('nc-whisper-bar');
        expect(whisperBar).not.toBeNull();
        const postWinLine = scene.currentVm.latestEventLine ?? '';
        expect(postWinLine).not.toContain('护盾碎裂');
        expect(postWinLine).not.toContain('破绽大开');
        expect(postWinLine).toContain('胜出脱战');
        expect(postWinLine).not.toMatch(FORBIDDEN_TERMS_RE);
        expect(whisperBar!.textContent).toBe(postWinLine);

        // Walking across dungeon afterwards updates whisper cleanly to movement text, zero combat text lingering
        const d = scene.runState!.dungeon;
        const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
          { dir: 'right', dx: 1, dy: 0 },
          { dir: 'left', dx: -1, dy: 0 },
          { dir: 'down', dx: 0, dy: 1 },
          { dir: 'up', dx: 0, dy: -1 },
        ];
        const openDir = dirs.find((entry) => {
          const nx = d.playerPos.x + entry.dx;
          const ny = d.playerPos.y + entry.dy;
          return (
            nx >= 0 &&
            ny >= 0 &&
            nx < d.width &&
            ny < d.height &&
            d.tiles[ny * d.width + nx] !== 'wall' &&
            !d.encounters.some((enc) => !enc.resolved && enc.pos.x === nx && enc.pos.y === ny)
          );
        });
        if (openDir !== undefined) {
          scene.dispatch({ type: 'move', dir: openDir.dir });
          const afterMoveLine = scene.currentVm.latestEventLine ?? '';
          expect(afterMoveLine).not.toContain('护盾碎裂');
          expect(afterMoveLine).not.toContain('破绽大开');
          expect(whisperBar!.textContent).not.toContain('护盾碎裂');
        }
      } finally {
        scene.dispose();
      }
    });
  });
});
