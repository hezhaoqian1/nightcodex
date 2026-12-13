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
  isSameBattleTurnAction,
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
import type { UiViewModel } from '../src/ui/viewModel';

interface ExploreSceneR45Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  battleEntrance: BattleEntranceDirector;
  battleTurnCadenceRemainingSec: number;
  deferredBattleTurnAction: DeferredBattleTurnAction | null;
  lastDispatchedBattleTurnAction: DeferredBattleTurnAction | null;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  baseCampOpen: boolean;
  reducedMotion: boolean;
  codexModal: { isOpen(): boolean; open?(c: unknown): void; close?(): void } | null;
  chronicleModal: { isOpen(): boolean } | null;
  shrineOfferModal: { isOpen(): boolean } | null;
  sanctuaryModal: { isOpen(): boolean } | null;
  vaultOfferModal: { isOpen(): boolean } | null;
  altarOfferModal: { isOpen(): boolean } | null;
  eliteTrialModal: { isOpen(): boolean } | null;
  pactReplaceModal: {
    isOpen(): boolean;
    open?(opts: unknown): void;
    close?(): void;
    destroy?(): void;
  } | null;
  settlementOverlay: { isOpen(): boolean } | null;
  pactFailedWhisperMode: 'none' | 'codex_retry' | 'exhausted' | 'failed';
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  handleWindowBlur(): void;
  handleVisibilityChange(): void;
  toggleMotionMode(): void;
  update(time: number, delta: number): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  refreshViewModel(): void;
  selectBattleTarget(targetIndex: number): void;
  skipBattleEntrance(): void;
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
  return sp?.id ?? 'echo_eave';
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
  findAllByClass(cls: string, out: FakeEl[] = []): FakeEl[] {
    if (this.classList.contains(cls)) out.push(this);
    for (const child of this.children) {
      child.findAllByClass(cls, out);
    }
    return out;
  }
}

function stepFrames(scene: ExploreSceneR45Access, totalMs: number, stepMs = 20): void {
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

describe('R45 — Battle Turn Double-Tap & 1-Slot Paced Cadence Deferral Guard', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origDocument = (globalThis as { document?: unknown }).document;
  const origNode = (globalThis as { Node?: unknown }).Node;
  const origElement = (globalThis as { Element?: unknown }).Element;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
  const origHTMLCanvasElement = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;

  let fakeVisibilityState: 'visible' | 'hidden' = 'visible';

  function installGlobals(withFakeDom = false): void {
    fakeVisibilityState = 'visible';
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
    } else {
      (globalThis as { document?: unknown }).document = {
        get visibilityState() {
          return fakeVisibilityState;
        },
        addEventListener: () => {},
        removeEventListener: () => {},
      };
      if (typeof (globalThis as { HTMLElement?: unknown }).HTMLElement === 'undefined') {
        class MockHTMLElement {}
        class MockHTMLButtonElement extends MockHTMLElement {}
        (globalThis as { HTMLElement?: unknown }).HTMLElement = MockHTMLElement;
        (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = MockHTMLButtonElement;
      }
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

  function enterUnlockedBattle(
    scene: ExploreSceneR45Access,
    seed = 3,
    starterParty?: readonly StarterCreatureSpec[],
  ): void {
    const { preState, triggerDir } = findEncounterApproach(seed, starterParty);
    scene.runState = preState;
    scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
    scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
    expect(scene.runState?.phase).toBe('battle');
    // Wait out full entrance cleanly and give foes sturdy HP so multi-turn tests stay in battle
    stepFrames(scene, 1100, 20);
    expect(scene.battleEntrance.isActive()).toBe(false);
    expect(scene.battleEntrance.isInputLocked()).toBe(false);
    const b = scene.runState!.battle!;
    scene.runState = {
      ...scene.runState!,
      party: {
        ...scene.runState!.party,
        members: scene.runState!.party.members.map((m) => ({ ...m, hp: Math.max(m.hp, 200), maxHp: Math.max(m.maxHp, 200) })),
      },
      battle: {
        ...b,
        enemies: b.enemies.map((e) => ({ ...e, hp: 250, maxHp: 250 })),
      },
    };
    scene.refreshViewModel();
    expect(scene.runState!.battle!.turn).toBe(1);
    expect(scene.battleTurnCadenceRemainingSec).toBe(0);
    expect(scene.deferredBattleTurnAction).toBeNull();
    expect(scene.lastDispatchedBattleTurnAction).toBeNull();
  }

  it('exports cadence timing constants (~180ms full motion, ~80ms reducedMotion)', () => {
    expect(BATTLE_TURN_CADENCE_SEC).toBeCloseTo(0.18, 4);
    expect(BATTLE_TURN_CADENCE_REDUCED_SEC).toBeCloseTo(0.08, 4);
    expect(BATTLE_TURN_CADENCE_SEC).toBeGreaterThan(0.1);
    expect(BATTLE_TURN_CADENCE_REDUCED_SEC).toBeLessThan(BATTLE_TURN_CADENCE_SEC);
  });

  it('isSameBattleTurnAction accurately distinguishes identical vs distinct battle turn actions', () => {
    expect(isSameBattleTurnAction({ kind: 'skill', skillIndex: 0 }, { kind: 'skill', skillIndex: 0 })).toBe(true);
    expect(isSameBattleTurnAction({ kind: 'skill', skillIndex: 0 }, { kind: 'skill', skillIndex: 1 })).toBe(false);
    expect(isSameBattleTurnAction({ kind: 'switch', memberIndex: 1 }, { kind: 'switch', memberIndex: 1 })).toBe(true);
    expect(isSameBattleTurnAction({ kind: 'switch', memberIndex: 1 }, { kind: 'switch', memberIndex: 2 })).toBe(false);
    expect(isSameBattleTurnAction({ kind: 'pact' }, { kind: 'pact' })).toBe(true);
    expect(isSameBattleTurnAction({ kind: 'pact' }, { kind: 'pact', codexOnly: false })).toBe(true);
    expect(isSameBattleTurnAction({ kind: 'pact', codexOnly: true }, { kind: 'pact', codexOnly: true })).toBe(true);
    expect(isSameBattleTurnAction({ kind: 'pact', codexOnly: true }, { kind: 'pact' })).toBe(false);
    expect(isSameBattleTurnAction({ kind: 'pact' }, { kind: 'pact', codexOnly: true })).toBe(false);
    expect(isSameBattleTurnAction({ kind: 'skill', skillIndex: 0 }, { kind: 'pact' })).toBe(false);
    expect(isSameBattleTurnAction({ kind: 'skill', skillIndex: 0 }, { kind: 'switch', memberIndex: 0 })).toBe(false);
    expect(isSameBattleTurnAction(null, { kind: 'skill', skillIndex: 0 })).toBe(false);
    expect(isSameBattleTurnAction({ kind: 'skill', skillIndex: 0 }, null)).toBe(false);
    expect(isSameBattleTurnAction(undefined, undefined)).toBe(false);
  });

  it('ignores held-key event.repeat === true on all battle action keys (no multi-turn machine-gunning or deferred slot pollution)', () => {
    installGlobals();
    const threeSkillSpecies = findThreeActiveSkillStarter();
    const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
    try {
      enterUnlockedBattle(scene, 3, [
        { speciesId: threeSkillSpecies },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);
      const tickBefore = scene.runState!.tick;
      const turnBefore = scene.runState!.battle!.turn;
      const targetBefore = scene.selectedTargetIndex;
      const dispatchSpy = vi.spyOn(scene, 'dispatch');

      const repeatCodes = [
        'KeyJ',
        'KeyK',
        'KeyL',
        'KeyP',
        'KeyF',
        'Digit1',
        'Digit2',
        'Digit3',
        'Space',
        'Enter',
        'Tab',
        'KeyQ',
      ] as const;
      for (const code of repeatCodes) {
        scene.onKeyDown(makeKey(code, true));
      }

      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(scene.runState!.tick).toBe(tickBefore);
      expect(scene.runState!.battle!.turn).toBe(turnBefore);
      expect(scene.selectedTargetIndex).toBe(targetBefore);
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);

      // Even during an active cadence window after Turn 1, held repeat MUST NOT overwrite or fill the deferred slot
      scene.onKeyDown(makeKey('KeyJ', false));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);
      scene.onKeyDown(makeKey('KeyJ', true));
      scene.onKeyDown(makeKey('KeyK', true));
      expect(scene.deferredBattleTurnAction).toBeNull();

      stepFrames(scene, 220, 20);
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
    } finally {
      scene.dispose();
    }
  });

  it('drops accidental same-action [J]->[J] double-tap/mash inside <=45ms bounce guard (zero surprise 2nd attack) while deferring distinct [J]->[K] chaining and allowing deliberate repeat after 180ms', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
    try {
      enterUnlockedBattle(scene, 3);
      const origDispatch = scene.dispatch.bind(scene);
      const dispatchSpy = vi.spyOn(scene, 'dispatch');
      const skill0Idx = scene.currentVm.battle?.activeSkills?.[0]?.skillIndex ?? 0;
      const skill1Idx = scene.currentVm.battle?.activeSkills?.[1]?.skillIndex ?? 1;

      // Turn 1: [J] resolves immediately (turn 1 -> 2), arms 180ms cadence, and records lastDispatchedBattleTurnAction
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill0Idx });

      // Advance 20ms (still inside 45ms same-skill bounce guard)
      stepFrames(scene, 20, 20);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(0.16, 3);

      // Accidental rapid 2nd [J] at +20ms (and frantic mash at +30ms/+40ms) MUST be cleanly DROPPED
      // (neither synchronously advances turn nor queues a surprise auto-replay attack!)
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      expect(scene.deferredBattleTurnAction).toBeNull();

      stepFrames(scene, 10, 10);
      scene.onKeyDown(makeKey('KeyJ'));
      stepFrames(scene, 10, 10);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      expect(scene.deferredBattleTurnAction).toBeNull();

      // Advance past 180ms + idle frames -> turn STAYS 2 (0 surprise kill!), and lastDispatched clears
      stepFrames(scene, 160, 20);
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();

      // Deliberate repeat [J] AFTER >= 180ms executes cleanly (turn 2 -> 3)
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(dispatchSpy).toHaveBeenCalledTimes(2);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill0Idx });

      // Deliberate DISTINCT follow-up [K] at +100ms STILL buffers in the 1-slot deferral queue!
      stepFrames(scene, 100, 20);
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(dispatchSpy).toHaveBeenCalledTimes(2);
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill1Idx });

      // Verify slot is cleared BEFORE dispatch (re-entrancy safe) on exact flush frame
      let slotClearedBeforeFlushDispatch = false;
      dispatchSpy.mockImplementation((input, isRep, carry) => {
        slotClearedBeforeFlushDispatch = scene.deferredBattleTurnAction === null;
        origDispatch(input, isRep, carry);
      });

      // Advance remaining 80ms -> reaches 180ms total -> flushes [K] ONCE (turn 3 -> 4)
      stepFrames(scene, 80, 20);
      expect(scene.runState!.battle!.turn).toBe(4);
      expect(dispatchSpy).toHaveBeenCalledTimes(3);
      expect(slotClearedBeforeFlushDispatch).toBe(true);
      expect(scene.deferredBattleTurnAction).toBeNull();
      // Turn 3's [K] resolution freshly re-armed cadence with [K] as lastDispatchedBattleTurnAction
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill1Idx });

      // Accidental follow-up [K] bounce at +40ms (<=45ms bounce guard) is dropped cleanly; extra idle frames fire 0 phantom turns
      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.deferredBattleTurnAction).toBeNull();
      stepFrames(scene, 300, 20);
      expect(scene.runState!.battle!.turn).toBe(4);
      expect(dispatchSpy).toHaveBeenCalledTimes(3);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('drops accidental duplicate [J] right after an R42 buffered battle-entrance-skip [J] flush while still deferring distinct [K]', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
    try {
      const { preState, triggerDir } = findEncounterApproach(3);
      scene.runState = preState;
      scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
      // Keep enemies alive for 2+ turns
      const b = scene.runState!.battle!;
      scene.runState = {
        ...scene.runState!,
        battle: { ...b, enemies: b.enemies.map((e) => ({ ...e, hp: 250, maxHp: 250 })) },
      };
      scene.refreshViewModel();
      expect(scene.battleEntrance.isInputLocked()).toBe(true);

      const skill0Idx = scene.currentVm.battle?.activeSkills?.[0]?.skillIndex ?? 0;
      const skill1Idx = scene.currentVm.battle?.activeSkills?.[1]?.skillIndex ?? 1;

      // 1st [J] during entrance lockout -> skips entrance & buffers Turn 1
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(1);

      // Next frame flushes Turn 1 (turn 1 -> 2) and arms full 180ms cadence with skill 0 recorded
      scene.update(1016, 16.67);
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill0Idx });

      // +40ms later (<=45ms bounce guard): accidental 2nd [J] is DROPPED cleanly (not buffered!)
      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.deferredBattleTurnAction).toBeNull();

      // +160ms more (200ms total): Turn stays 2 (no surprise 2nd [J]!)
      stepFrames(scene, 160, 20);
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();

      // Now enter a fresh battle and verify distinct [K] after entrance-skip [J] STILL defers & flushes
      const { preState: preState2, triggerDir: triggerDir2 } = findEncounterApproach(3);
      scene.runState = preState2;
      scene.refreshViewModel();
      scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir2]));
      scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir2]));
      const b2 = scene.runState!.battle!;
      scene.runState = {
        ...scene.runState!,
        battle: { ...b2, enemies: b2.enemies.map((e) => ({ ...e, hp: 250, maxHp: 250 })) },
      };
      scene.refreshViewModel();
      scene.onKeyDown(makeKey('KeyJ'));
      scene.update(2016, 16.67);
      expect(scene.runState!.battle!.turn).toBe(2);

      stepFrames(scene, 100, 20);
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill1Idx });

      stepFrames(scene, 80, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.deferredBattleTurnAction).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('enforces 1-slot latest-wins overwrite (including [J]->[K]->[J] once distinct slot is queued) and honors immediate [Tab] target switch before deferred flush', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
    try {
      enterUnlockedBattle(scene, 3);
      expect(scene.runState!.battle!.enemies.filter((e) => e.hp > 0).length).toBeGreaterThanOrEqual(2);
      const dispatchSpy = vi.spyOn(scene, 'dispatch');
      const expectedSkill0Idx = scene.currentVm.battle!.activeSkills![0]!.skillIndex;
      const expectedSkill1Idx = scene.currentVm.battle!.activeSkills![1]!.skillIndex;

      // Turn 1: [J]
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);

      // At +20ms: raw accidental [J] while queue is empty is dropped cleanly
      stepFrames(scene, 20, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).toBeNull();

      // At +40ms: deliberate distinct [K] populates the 1-slot deferral queue
      stepFrames(scene, 20, 20);
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: expectedSkill1Idx });

      // At +60ms: changing mind back to [J] while [K] is already queued overwrites the queued slot cleanly
      stepFrames(scene, 20, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: expectedSkill0Idx });

      // At +80ms: overwrite with [K] (latest-wins)
      stepFrames(scene, 20, 20);
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: expectedSkill1Idx });

      // At +100ms: [Tab] updates target immediately without being deferred
      // (for echo_eave front+back: 1st [Tab] locks 0, 2nd [Tab] shifts 0 -> 1)!
      stepFrames(scene, 20, 20);
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(1);
      expect(scene.hasManualTargetSelection).toBe(true);
      expect(scene.runState!.battle!.turn).toBe(2);

      // Advance remaining 80ms -> ONLY the latest [K] fires against newly selected targetIndex 1!
      stepFrames(scene, 80, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(dispatchSpy).toHaveBeenCalledTimes(2);
      expect(dispatchSpy.mock.calls[1]?.[0]).toMatchObject({
        type: 'use_skill',
        skillIndex: expectedSkill1Idx,
        targetIndex: 1,
      });
    } finally {
      scene.dispose();
    }
  });

  it('uses ~80ms cadence in reducedMotion, dispatches deliberate taps immediately after cadence, skips cadence on ignored actions, and never delays direct dispatch() or [F] flee', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
    try {
      enterUnlockedBattle(scene, 3);

      // 1. Deliberate tap at +200ms in full motion executes synchronously (0 delay)
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      stepFrames(scene, 200, 20);
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.deferredBattleTurnAction).toBeNull();

      // 2. Reduced motion uses 80ms cadence (drops same-action [J] at +40ms, defers distinct [K] at +40ms -> flushes at +80ms, deliberate [J] at +100ms immediate)
      scene.toggleMotionMode();
      expect(scene.reducedMotion).toBe(true);
      // Toggling into reducedMotion clamps any active 180ms cadence down to <= 80ms!
      expect(scene.battleTurnCadenceRemainingSec).toBeLessThanOrEqual(
        BATTLE_TURN_CADENCE_REDUCED_SEC + 1e-6,
      );
      stepFrames(scene, 100, 20);
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();

      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(4);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_REDUCED_SEC, 4);

      // Accidental duplicate [J] at +40ms in reducedMotion is DROPPED cleanly
      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(4);
      expect(scene.deferredBattleTurnAction).toBeNull();

      // Distinct [K] at +40ms IS deferred and flushes at +80ms
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.runState!.battle!.turn).toBe(4);
      expect(scene.deferredBattleTurnAction).not.toBeNull();

      stepFrames(scene, 40, 20);
      expect(scene.runState!.battle!.turn).toBe(5);
      expect(scene.deferredBattleTurnAction).toBeNull();

      // Deliberate tap at +100ms in reducedMotion executes synchronously
      stepFrames(scene, 100, 20);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(6);

      // 3. Direct headless dispatch() is NEVER delayed even while cadence is active
      expect(scene.battleTurnCadenceRemainingSec).toBeGreaterThan(0);
      scene.dispatch({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });
      expect(scene.runState!.battle!.turn).toBe(7);
      scene.dispatch({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });
      expect(scene.runState!.battle!.turn).toBe(8);

      // 4. Ignored action (turn does not advance, e.g., switching to already-active slot 0) does NOT arm cadence
      stepFrames(scene, 100, 20);
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      scene.onKeyDown(makeKey('Digit1'));
      expect(scene.runState!.battle!.turn).toBe(8);
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(9);

      // 5. [F] flee is immediate even during active cadence and clears any pending deferred battle action + lastDispatched
      expect(scene.battleTurnCadenceRemainingSec).toBeGreaterThan(0);
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.deferredBattleTurnAction).not.toBeNull();
      scene.onKeyDown(makeKey('KeyF'));
      expect(scene.runState!.phase).toBe('explore');
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('drops accidental HUD skill button double-click (+25ms / +40ms) while deferring distinct skill button clicks and honoring deliberate repeat after 180ms', () => {
    installGlobals(true);
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR45Access;
    try {
      scene.create();
      enterUnlockedBattle(scene, 3);
      const skillButtons = uiContainer.findAllByClass('nc-battle-action-btn');
      const skillBtn0 = skillButtons.find((el) => el.dataset.skillSlot === '0');
      const skillBtn1 = skillButtons.find((el) => el.dataset.skillSlot === '1');
      expect(skillBtn0).toBeDefined();
      expect(skillBtn1).toBeDefined();

      // 1st click resolves Turn 1 immediately
      skillBtn0!.dispatch('click');
      expect(scene.runState!.battle!.turn).toBe(2);

      // Exact R56 mouse double-click at +25ms and follow-up bounce at +40ms (<=45ms bounce guard) are cleanly DROPPED
      stepFrames(scene, 25, 25);
      skillBtn0!.dispatch('click');
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.deferredBattleTurnAction).toBeNull();

      stepFrames(scene, 15, 15);
      skillBtn0!.dispatch('click');
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.deferredBattleTurnAction).toBeNull();

      // Cadence expires -> turn STAYS 2 (no surprise kill on low-HP catch target!)
      stepFrames(scene, 160, 20);
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();

      // Deliberate 2nd click AFTER >= 180ms executes cleanly (turn 2 -> 3)
      skillBtn0!.dispatch('click');
      expect(scene.runState!.battle!.turn).toBe(3);

      // Clicking a DIFFERENT skill button ([K]) at +80ms still defers and flushes cleanly at 180ms (turn 3 -> 4)
      stepFrames(scene, 80, 20);
      skillBtn1!.dispatch('click');
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.deferredBattleTurnAction).not.toBeNull();

      stepFrames(scene, 100, 20);
      expect(scene.runState!.battle!.turn).toBe(4);
      expect(scene.deferredBattleTurnAction).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('clears deferred battle action, lastDispatchedBattleTurnAction & cadence cleanly on Escape, opening any modal, battle end, floor change, restart, blur, visibilitychange(hidden), and dispose()', () => {
    installGlobals();

    // 1. Escape cancels pending deferred turn so it never fires
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
      try {
        enterUnlockedBattle(scene, 3);
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.runState!.battle!.turn).toBe(2);
        stepFrames(scene, 60, 20);
        scene.onKeyDown(makeKey('KeyK'));
        expect(scene.deferredBattleTurnAction).not.toBeNull();
        scene.onKeyDown(makeKey('Escape'));
        expect(scene.deferredBattleTurnAction).toBeNull();
        stepFrames(scene, 200, 20);
        expect(scene.runState!.battle!.turn).toBe(2);
        expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      } finally {
        scene.dispose();
      }
    }

    // 2. Opening any blocking modal clears deferred action, lastDispatched & cadence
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
      const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
      try {
        enterUnlockedBattle(scene, 3);
        scene.onKeyDown(makeKey('KeyJ'));
        stepFrames(scene, 60, 20);
        scene.onKeyDown(makeKey('KeyK'));
        expect(scene.deferredBattleTurnAction).not.toBeNull();
        expect(scene.lastDispatchedBattleTurnAction).not.toBeNull();
        (scene as unknown as Record<string, unknown>)[field] = {
          isOpen: () => true,
          close: () => {},
          destroy: () => {},
        };
        stepFrames(scene, 200, 20);
        expect(scene.runState!.battle!.turn).toBe(2);
        expect(scene.deferredBattleTurnAction).toBeNull();
        expect(scene.battleTurnCadenceRemainingSec).toBe(0);
        expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      } finally {
        scene.dispose();
      }
    }

    // 3. BaseCamp open clears deferred action, lastDispatched & cadence
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
      try {
        enterUnlockedBattle(scene, 3);
        scene.onKeyDown(makeKey('KeyJ'));
        scene.onKeyDown(makeKey('KeyK'));
        scene.baseCampOpen = true;
        stepFrames(scene, 200, 20);
        expect(scene.runState!.battle!.turn).toBe(2);
        expect(scene.deferredBattleTurnAction).toBeNull();
        expect(scene.battleTurnCadenceRemainingSec).toBe(0);
        expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      } finally {
        scene.dispose();
      }
    }

    // 4. Battle end (finishing blow -> explore) resets cadence & lastDispatched so next battle has zero stale lock
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
      try {
        enterUnlockedBattle(scene, 3);
        const b = scene.runState!.battle!;
        scene.runState = {
          ...scene.runState!,
          battle: {
            ...b,
            enemies: b.enemies.map((e, i) => (i === 0 ? { ...e, hp: 1, shield: 0 } : { ...e, hp: 0, shield: 0 })),
          },
        };
        scene.refreshViewModel();
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.runState!.phase).toBe('explore');
        expect(scene.battleTurnCadenceRemainingSec).toBe(0);
        expect(scene.deferredBattleTurnAction).toBeNull();
        expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      } finally {
        scene.dispose();
      }
    }

    // 5. Floor change resets cadence, deferred slot & lastDispatched
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
      try {
        enterUnlockedBattle(scene, 3);
        scene.onKeyDown(makeKey('KeyJ'));
        scene.onKeyDown(makeKey('KeyK'));
        expect(scene.deferredBattleTurnAction).not.toBeNull();
        expect(scene.lastDispatchedBattleTurnAction).not.toBeNull();
        scene.runState = { ...scene.runState!, floor: scene.runState!.floor + 1, phase: 'explore', battle: null };
        scene.refreshViewModel();
        expect(scene.deferredBattleTurnAction).toBeNull();
        expect(scene.battleTurnCadenceRemainingSec).toBe(0);
        expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      } finally {
        scene.dispose();
      }
    }

    // 6. Restart resets cadence, deferred slot & lastDispatched
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
      try {
        enterUnlockedBattle(scene, 3);
        scene.onKeyDown(makeKey('KeyJ'));
        scene.onKeyDown(makeKey('KeyK'));
        expect(scene.deferredBattleTurnAction).not.toBeNull();
        expect(scene.lastDispatchedBattleTurnAction).not.toBeNull();
        scene.dispatch({ type: 'restart' });
        expect(scene.deferredBattleTurnAction).toBeNull();
        expect(scene.battleTurnCadenceRemainingSec).toBe(0);
        expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      } finally {
        scene.dispose();
      }
    }

    // 7. window.blur resets cadence, deferred slot & lastDispatched
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
      try {
        enterUnlockedBattle(scene, 3);
        scene.onKeyDown(makeKey('KeyJ'));
        scene.onKeyDown(makeKey('KeyK'));
        expect(scene.deferredBattleTurnAction).not.toBeNull();
        expect(scene.lastDispatchedBattleTurnAction).not.toBeNull();
        scene.handleWindowBlur();
        expect(scene.deferredBattleTurnAction).toBeNull();
        expect(scene.battleTurnCadenceRemainingSec).toBe(0);
        expect(scene.lastDispatchedBattleTurnAction).toBeNull();
        stepFrames(scene, 200, 20);
        expect(scene.runState!.battle!.turn).toBe(2);
      } finally {
        scene.dispose();
      }
    }

    // 8. visibilitychange (hidden) resets cadence, deferred slot & lastDispatched
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
      try {
        enterUnlockedBattle(scene, 3);
        scene.onKeyDown(makeKey('KeyJ'));
        scene.onKeyDown(makeKey('KeyK'));
        expect(scene.deferredBattleTurnAction).not.toBeNull();
        expect(scene.lastDispatchedBattleTurnAction).not.toBeNull();
        fakeVisibilityState = 'hidden';
        scene.handleVisibilityChange();
        expect(scene.deferredBattleTurnAction).toBeNull();
        expect(scene.battleTurnCadenceRemainingSec).toBe(0);
        expect(scene.lastDispatchedBattleTurnAction).toBeNull();
        stepFrames(scene, 200, 20);
        expect(scene.runState!.battle!.turn).toBe(2);
      } finally {
        scene.dispose();
      }
    }

    // 9. dispose() resets cadence, deferred slot & lastDispatched
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
      enterUnlockedBattle(scene, 3);
      scene.onKeyDown(makeKey('KeyJ'));
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.deferredBattleTurnAction).not.toBeNull();
      expect(scene.lastDispatchedBattleTurnAction).not.toBeNull();
      scene.dispose();
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
    }
  });

  function prepareDeterministicTwoFailCodexPactBattle(scene: ExploreSceneR45Access): void {
    for (let seed = 3; seed < 80; seed += 1) {
      enterUnlockedBattle(scene, seed);
      const b0 = scene.runState!.battle!;
      const enemy0 = b0.enemies[0];
      if (!enemy0) continue;
      const sp0 = CONTENT_PACK.species.find((s) => s.id === enemy0.speciesId);
      const isCommonUnconditional =
        sp0 !== undefined && (sp0.bondCondition == null || sp0.bondCondition.kind === 'none');
      if (!isCommonUnconditional) continue;

      const candidate: RunState = {
        ...scene.runState!,
        battle: {
          ...b0,
          maxPactAttempts: 3,
          pactAttempts: 0,
          enemies: b0.enemies.map((e, idx) =>
            idx === 0
              ? { ...e, hp: 250, maxHp: 250, weakness: 0, hostility: 35 }
              : { ...e, hp: 250, maxHp: 250 },
          ),
        },
      };

      const afterJ = step(candidate, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      if (afterJ.phase !== 'battle' || afterJ.battle === null) continue;

      const afterPact1 = step(
        afterJ,
        { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
        CONTENT_PACK,
      );
      const pactEv1 = afterPact1.lastEvents.find((ev) => ev.type === 'pact_resolved');
      if (
        afterPact1.phase !== 'battle' ||
        afterPact1.battle === null ||
        pactEv1 === undefined ||
        pactEv1.type !== 'pact_resolved' ||
        pactEv1.succeeded !== false ||
        afterPact1.battle.pactAttempts !== 1
      ) {
        continue;
      }

      const afterPact2 = step(
        afterPact1,
        { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
        CONTENT_PACK,
      );
      const pactEv2 = afterPact2.lastEvents.find((ev) => ev.type === 'pact_resolved');
      if (
        afterPact2.phase !== 'battle' ||
        afterPact2.battle === null ||
        pactEv2 === undefined ||
        pactEv2.type !== 'pact_resolved' ||
        pactEv2.succeeded !== false ||
        afterPact2.battle.pactAttempts !== 2
      ) {
        continue;
      }

      scene.runState = candidate;
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();
      expect(scene.runState.battle!.turn).toBe(1);
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(scene.deferredBattleTurnAction).toBeNull();
      return;
    }
    throw new Error('Failed to find deterministic 2-miss full-party [Shift+P] battle');
  }

  it('drops accidental [Shift+P]->[Shift+P] double-tap inside 180ms (zero burned 2nd pact attempt), preserves failed-pact whisper, still defers distinct [Shift+P]->[P], and allows deliberate [Shift+P] retry after 180ms', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
    try {
      prepareDeterministicTwoFailCodexPactBattle(scene);
      // Full party (3/3) so plain [P] opens pactReplaceModal, while [Shift+P] dispatches replaceSlotIndex: -1 directly.
      const openSpy = vi.fn();
      let modalOpen = false;
      scene.pactReplaceModal = {
        isOpen: () => modalOpen,
        open: (opts: unknown) => {
          modalOpen = true;
          openSpy(opts);
        },
        close: () => {
          modalOpen = false;
        },
        destroy: () => {
          modalOpen = false;
        },
      };
      const dispatchSpy = vi.spyOn(scene, 'dispatch');

      // Turn 1: [J] resolves immediately (turn 1 -> 2) and arms 180ms cadence
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);

      // +60ms: distinct [P] then overwrite with [Shift+P] inside cadence window
      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('KeyP', false, false));
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'pact' });
      scene.onKeyDown(makeKey('KeyP', false, true));
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'pact', codexOnly: true });
      expect(openSpy).not.toHaveBeenCalled();

      // +120ms (180ms total): flushes [Shift+P] codex-only pact directly without opening pactReplaceModal
      stepFrames(scene, 120, 20);
      expect(openSpy).not.toHaveBeenCalled();
      expect(scene.deferredBattleTurnAction).toBeNull();
      const pactCallsAfterFirst = dispatchSpy.mock.calls.filter(
        (call) => call[0] && (call[0] as Input).type === 'attempt_pact',
      );
      expect(pactCallsAfterFirst).toHaveLength(1);
      expect(pactCallsAfterFirst[0]?.[0]).toMatchObject({
        type: 'attempt_pact',
        replaceSlotIndex: -1,
      });

      // Deterministic miss -> unconditionally enters codex_retry mode with Turn 3, pactAttempts === 1, and failed-pact whisper!
      expect(scene.runState!.phase).toBe('battle');
      expect(scene.runState!.battle).not.toBeNull();
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.runState!.battle!.pactAttempts).toBe(1);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'pact', codexOnly: true });
      expect(scene.pactFailedWhisperMode).toBe('codex_retry');
      const failedWhisperBefore = scene.currentVm.latestEventLine ?? '';
      expect(failedWhisperBefore).toContain('结契未果');
      expect(failedWhisperBefore).toContain('Shift+P');

      // (a) +50ms & +100ms: accidental double-tap/mash of [Shift+P] during codex_retry MUST be cleanly DROPPED
      // (zero burned 2nd scarce pact attempt and preserves failed-pact whisper!)
      stepFrames(scene, 50, 25);
      scene.onKeyDown(makeKey('KeyP', false, true));
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.runState!.battle!.pactAttempts).toBe(1);
      expect(scene.pactFailedWhisperMode).toBe('codex_retry');
      expect(scene.currentVm.latestEventLine).toBe(failedWhisperBefore);
      expect(scene.deferredBattleTurnAction).toBeNull();

      stepFrames(scene, 50, 25);
      scene.onKeyDown(makeKey('KeyP', false, true));
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.runState!.battle!.pactAttempts).toBe(1);
      expect(scene.pactFailedWhisperMode).toBe('codex_retry');
      expect(scene.currentVm.latestEventLine).toBe(failedWhisperBefore);
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(openSpy).not.toHaveBeenCalled();

      // +80ms remaining (180ms total): cadence expires with ZERO phantom 2nd pact attempt!
      stepFrames(scene, 80, 20);
      expect(openSpy).not.toHaveBeenCalled();
      expect(scene.runState!.phase).toBe('battle');
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.runState!.battle!.pactAttempts).toBe(1);
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      expect(scene.pactFailedWhisperMode).toBe('codex_retry');

      // (b) Deliberate [Shift+P] AFTER >= 180ms executes cleanly (pactAttempts 1 -> 2, turn 3 -> 4, 0 modals)
      scene.onKeyDown(makeKey('KeyP', false, true));
      expect(openSpy).not.toHaveBeenCalled();
      expect(scene.runState!.phase).toBe('battle');
      expect(scene.runState!.battle!.turn).toBe(4);
      expect(scene.runState!.battle!.pactAttempts).toBe(2);
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'pact', codexOnly: true });
      expect(scene.pactFailedWhisperMode).toBe('codex_retry');

      // (c) Inside the newly armed cadence window: accidental [Shift+P] is dropped, whereas distinct plain [P]
      // IS deferred and flushes at 180ms -> opens pactReplaceModal & resets cadence + lastDispatched
      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('KeyP', false, true));
      expect(scene.deferredBattleTurnAction).toBeNull();
      scene.onKeyDown(makeKey('KeyP', false, false));
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'pact' });
      expect(openSpy).not.toHaveBeenCalled();

      stepFrames(scene, 120, 20);
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('drops accidental plain [P]->[P] and [Shift+P]->[Shift+P] on non-full (<3) party inside 180ms without burning a 2nd pact attempt', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
    try {
      prepareDeterministicTwoFailCodexPactBattle(scene);
      // Trim party to 2/3 so plain [P] dispatches directly (no pactReplaceModal) and [Shift+P] omits replaceSlotIndex
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          activeIndex: 0,
          members: scene.runState!.party.members.slice(0, 2),
        },
      };
      scene.refreshViewModel();

      // Advance Turn 1 -> 2 with [J], then wait out cadence
      scene.onKeyDown(makeKey('KeyJ'));
      stepFrames(scene, 200, 20);
      expect(scene.runState!.battle!.turn).toBe(2);

      // Plain [P] misses (pactAttempts 0 -> 1); accidental 2nd [P] at +60ms is DROPPED (0 burned 2nd attempt!)
      scene.onKeyDown(makeKey('KeyP', false, false));
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.runState!.battle!.pactAttempts).toBe(1);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'pact' });

      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('KeyP', false, false));
      expect(scene.deferredBattleTurnAction).toBeNull();

      stepFrames(scene, 140, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.runState!.battle!.pactAttempts).toBe(1);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();

      // Deliberate [Shift+P] after cadence misses (pactAttempts 1 -> 2); accidental 2nd [Shift+P] on 2/3 party is ALSO DROPPED!
      scene.onKeyDown(makeKey('KeyP', false, true));
      expect(scene.runState!.battle!.turn).toBe(4);
      expect(scene.runState!.battle!.pactAttempts).toBe(2);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'pact', codexOnly: true });

      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('KeyP', false, true));
      expect(scene.deferredBattleTurnAction).toBeNull();

      stepFrames(scene, 140, 20);
      expect(scene.runState!.battle!.turn).toBe(4);
      expect(scene.runState!.battle!.pactAttempts).toBe(2);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('respects R50-2 mode-gated pending offers (stale explore offer IDs in battle do not clear cadence; active pending reward offers do) and arms cadence on battle swap', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
    try {
      enterUnlockedBattle(scene, 3);

      // 1. Battle swap [2] advances turn, arms cadence with { kind: 'switch', memberIndex: 1 },
      // drops accidental duplicate [2] bounce, and defers distinct follow-up [J]
      scene.onKeyDown(makeKey('Digit2'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.runState!.party.activeIndex).toBe(1);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'switch', memberIndex: 1 });

      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('Digit2'));
      expect(scene.deferredBattleTurnAction).toBeNull();

      stepFrames(scene, 20, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.deferredBattleTurnAction).not.toBeNull();

      // 2. Stale explore pendingSanctuaryId/pendingVaultId/pendingAltarId/pendingEliteTrialId during battle
      // MUST NOT trigger R50-2 mode-gated modal clearing!
      scene.runState = {
        ...scene.runState!,
        sanctuaryMode: false,
        vaultMode: false,
        altarMode: false,
        eliteTrialMode: false,
        pendingSanctuaryId: 'stale-sanctuary',
        pendingVaultId: 'stale-vault',
        pendingAltarId: 'stale-altar',
        pendingEliteTrialId: 'stale-trial',
      };
      scene.refreshViewModel();
      expect(scene.deferredBattleTurnAction).not.toBeNull();
      expect(scene.battleTurnCadenceRemainingSec).toBeGreaterThan(0);

      // Cadence completes and flushes buffered [J] normally (turn 2 -> 3)
      stepFrames(scene, 120, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.deferredBattleTurnAction).toBeNull();

      // 3. Active mode-gated pendingBattleReward (battleRewardMode: true) DOES clear deferred action, lastDispatched & cadence
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.deferredBattleTurnAction).not.toBeNull();
      expect(scene.lastDispatchedBattleTurnAction).not.toBeNull();
      scene.runState = {
        ...scene.runState!,
        battleRewardMode: true,
        pendingBattleReward: {
          encounterId: 'enc-1',
          tier: 'elite',
          options: [],
        } as unknown as RunState['pendingBattleReward'],
      };
      stepFrames(scene, 200, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('R54/R56/R124 live scenario: accidental [J]->[J] bounce inside <=45ms (+40ms) does NOT surprise-kill a low-HP catch target before the player can press [P]', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
    try {
      enterUnlockedBattle(scene, 3);
      const b0 = scene.runState!.battle!;
      // Isolate foe 0 with shield=0 so probe damage matches live damage deterministically
      const probeState: RunState = {
        ...scene.runState!,
        battle: {
          ...b0,
          enemies: b0.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 250, maxHp: 250, shield: 0 } : { ...e, hp: 0, maxHp: 250, shield: 0 },
          ),
        },
      };
      const skill0Idx = scene.currentVm.battle?.activeSkills?.[0]?.skillIndex ?? 0;
      const probeAfterFirstJ = step(
        probeState,
        { type: 'use_skill', skillIndex: skill0Idx, targetIndex: 0 },
        CONTENT_PACK,
      );
      const dealtDamage = Math.max(1, 250 - (probeAfterFirstJ.battle?.enemies[0]?.hp ?? 240));
      const survivingLowHp = 2;
      scene.runState = {
        ...probeState,
        battle: {
          ...probeState.battle!,
          enemies: probeState.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: dealtDamage + survivingLowHp, maxHp: 250, shield: 0 } : e,
          ),
        },
      };
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      // Turn 1: [J] weakens catch target down to 2 HP
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.phase).toBe('battle');
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.runState!.battle!.enemies[0]!.hp).toBe(survivingLowHp);

      // +40ms accidental keyboard double-tap bounce [J] (<=45ms guard) is cleanly absorbed — target SURVIVES past 180ms!
      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).toBeNull();

      stepFrames(scene, 160, 20);
      expect(scene.runState!.phase).toBe('battle');
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.runState!.battle!.enemies[0]!.hp).toBe(survivingLowHp);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('[R60-1][P2] [J] -> [Tab] at +40ms -> [J] at +80ms queues and dispatches retargeted [J] at 180ms against foe 1 (not dropped)', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
    try {
      enterUnlockedBattle(scene, 3);
      const b0 = scene.runState!.battle!;
      expect(b0.enemies.length).toBeGreaterThanOrEqual(2);
      const foe1Uid = b0.enemies[1]!.uid;

      // Turn 1 (t=0): [J] targets foe 0 (turn 1 -> 2)
      expect(scene.selectedTargetIndex).toBe(0);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'skill', skillIndex: 0 });

      // t=+40ms: explicit [Tab] (1st locks front 0 for echo_eave, 2nd switches target 0 -> foe 1) inside cadence window
      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(1);
      expect(scene.hasManualTargetSelection).toBe(true);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();

      // t=+80ms: [J] against NEW target (foe 1) MUST be buffered in deferredBattleTurnAction, NOT dropped!
      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: 0 });

      // t=180ms: cadence expires -> buffered [J] dispatches against foe 1 (turn 2 -> 3)
      const foe1HpBeforeFlush = scene.runState!.battle!.enemies[1]!.hp;
      stepFrames(scene, 120, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.deferredBattleTurnAction).toBeNull();
      const hitFoe1 =
        scene.runState!.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.targetUid === foe1Uid,
        ) || scene.runState!.battle!.enemies[1]!.hp < foe1HpBeforeFlush;
      expect(hitFoe1).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('[R60-1][P2] [J] -> stage click on foe 1 at +40ms -> [J] at +80ms dispatches at 180ms against foe 1', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
    try {
      enterUnlockedBattle(scene, 3);
      const b0 = scene.runState!.battle!;
      expect(b0.enemies.length).toBeGreaterThanOrEqual(2);
      const foe1Uid = b0.enemies[1]!.uid;

      // Turn 1 (t=0): [J] on foe 0 (turn 1 -> 2)
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'skill', skillIndex: 0 });

      // t=+40ms: explicit stage click selects foe 1 via selectBattleTarget(1)
      stepFrames(scene, 40, 20);
      scene.selectBattleTarget(1);
      expect(scene.selectedTargetIndex).toBe(1);
      expect(scene.hasManualTargetSelection).toBe(true);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();

      // t=+80ms: [J] queues cleanly and flushes at t=180ms against foe 1
      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: 0 });

      const foe1HpBeforeFlush = scene.runState!.battle!.enemies[1]!.hp;
      stepFrames(scene, 120, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.deferredBattleTurnAction).toBeNull();
      const hitFoe1 =
        scene.runState!.lastEvents.some(
          (ev) => ev.type === 'attack_resolved' && ev.targetUid === foe1Uid,
        ) || scene.runState!.battle!.enemies[1]!.hp < foe1HpBeforeFlush;
      expect(hitFoe1).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('[R60-1][P2] [P] -> [Tab] at +40ms -> [P] at +80ms buffers and dispatches retargeted [P] against foe 1', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
    try {
      enterUnlockedBattle(scene, 3);
      const b0 = scene.runState!.battle!;
      expect(b0.enemies.length).toBeGreaterThanOrEqual(2);
      // Configure two sturdy enemies with 0% chance / high hostility and no blocking bondCondition so
      // both Turn 1 [P] (on foe 0) and Turn 2 [P] (on foe 1) stay in battle and record pact_attempted.
      const foe0Uid = b0.enemies[0]!.uid;
      const foe1Uid = b0.enemies[1]!.uid;
      scene.runState = {
        ...scene.runState!,
        floorHostility: 200,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.slice(0, 2),
        },
        battle: {
          ...b0,
          maxPactAttempts: 3,
          pactAttempts: 0,
          enemyShieldBroken: true,
          brokenEnemyUids: [foe0Uid, foe1Uid],
          enemyAdvantageHits: 5,
          enemyAdvantageHitsByUid: { [foe0Uid]: 3, [foe1Uid]: 2 },
          enemies: b0.enemies.map((e) => ({ ...e, hp: 250, maxHp: 250, shield: 0, weakness: 5 })),
        },
      };
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      // Turn 1 (t=0): [P] on foe 0 (turn 1 -> 2)
      scene.onKeyDown(makeKey('KeyP'));
      expect(scene.runState!.phase).toBe('battle');
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'pact' });

      // t=+40ms: [Tab] (1st locks front 0 for echo_eave, 2nd switches to foe 1)
      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
      scene.onKeyDown(makeKey('Tab'));
      expect(scene.selectedTargetIndex).toBe(1);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();

      // t=+80ms: [P] against foe 1 MUST buffer cleanly (NOT absorbed as duplicate bounce!)
      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('KeyP'));
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'pact' });

      // t=180ms: cadence completes -> buffered [P] fires targeting foe 1
      stepFrames(scene, 120, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(
        scene.runState!.lastEvents.some(
          (ev) => ev.type === 'pact_attempted' && ev.targetUid === foe1Uid,
        ),
      ).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('[R60-1][P2] control: clicking the SAME already-targeted foe 0 inside 180ms (even when hasManualTargetSelection was false) STILL drops duplicate [J] bounce for non-back-snipe skills', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR45Access;
    try {
      // Use non-back-snipe lead (corrode_moss) so unlocked [J] already targets front foe 0
      enterUnlockedBattle(scene, 3, [
        { speciesId: 'corrode_moss' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ]);
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(false);

      // Turn 1 (t=0): [J] on foe 0 (turn 1 -> 2)
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'skill', skillIndex: 0 });
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(false);

      // t=+20ms: player clicks foe 0 again (same target index! only hasManualTargetSelection flips false -> true)
      stepFrames(scene, 20, 20);
      scene.selectBattleTarget(0);
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'skill', skillIndex: 0 });

      // t=+40ms (<=45ms bounce guard): duplicate [J] against SAME target MUST STILL be absorbed as accidental bounce!
      stepFrames(scene, 20, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).toBeNull();

      // Past 180ms: turn stays at 2 (no surprise 2nd attack!)
      stepFrames(scene, 160, 20);
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
    } finally {
      scene.dispose();
    }
  });
});
