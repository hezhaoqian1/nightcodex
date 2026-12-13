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

interface ExploreSceneR87Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  battleEntrance: BattleEntranceDirector;
  battleTurnCadenceRemainingSec: number;
  deferredBattleTurnAction: DeferredBattleTurnAction | null;
  lastDispatchedBattleTurnAction: DeferredBattleTurnAction | null;
  lastDispatchedBattleActorUid: string | null;
  lastDispatchedPactAttemptConsumed: boolean;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  reducedMotion: boolean;
  codexModal: { isOpen(): boolean; close?(): void; destroy?(): void } | null;
  getActiveLivingBattleActorUid(state?: RunState | null): string | null;
  syncBattleTurnCadenceStateValidity(): void;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  handleWindowBlur(): void;
  handleVisibilityChange(): void;
  toggleMotionMode(): void;
  update(time: number, delta: number): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  refreshViewModel(): void;
  selectBattleTarget(targetIndex: number): void;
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

function stepFrames(scene: ExploreSceneR87Access, totalMs: number, stepMs = 20): void {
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

describe('R87 — Battle Cadence Faint Forced-Substitution & Party-Slot Switch Input Fixes', () => {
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
    scene: ExploreSceneR87Access,
    opts?: {
      readonly seed?: number;
      readonly starterParty?: readonly StarterCreatureSpec[];
      readonly ally0Hp?: number;
      readonly ally0Spd?: number;
      readonly enemyAtk?: number;
      readonly enemySpd?: number;
    },
  ): void {
    const seed = opts?.seed ?? 3;
    const { preState, triggerDir } = findEncounterApproach(seed, opts?.starterParty);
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
        activeIndex: 0,
        members: scene.runState!.party.members.map((m, idx) =>
          idx === 0
            ? {
                ...m,
                hp: opts?.ally0Hp ?? 200,
                maxHp: Math.max(m.maxHp, 200),
                shield: 0,
                charge: Math.max(m.charge, 10),
                ...(opts?.ally0Spd !== undefined ? { spd: opts.ally0Spd } : {}),
              }
            : {
                ...m,
                hp: 250,
                maxHp: 250,
                shield: 0,
                charge: Math.max(m.charge, 10),
                spd: Math.max(m.spd, 20),
              },
        ),
      },
      battle: {
        ...b,
        enemies: b.enemies.map((e, idx) => ({
          ...e,
          hp: 300,
          maxHp: 300,
          shield: 0,
          ...(idx === 0 && opts?.enemyAtk !== undefined ? { atk: opts.enemyAtk } : {}),
          ...(idx === 0 && opts?.enemySpd !== undefined ? { spd: opts.enemySpd } : {}),
        })),
      },
    };
    scene.refreshViewModel();
    expect(scene.runState!.battle!.turn).toBe(1);
    expect(scene.battleTurnCadenceRemainingSec).toBe(0);
    expect(scene.deferredBattleTurnAction).toBeNull();
    expect(scene.lastDispatchedBattleTurnAction).toBeNull();
  }

  it('[R87-Play-1] queues & dispatches [J] for the newly auto-substituted creature inside 180ms after active faint, while still dropping same-actor accidental [J] double-tap', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR87Access;
    try {
      // Ally 0 (echo_eave) has 1 HP and outspeeds enemy so Ally 0 fires [J] first, then enemy counterattack KOs Ally 0
      // and sim auto-substitutes Ally 1 (corrode_moss) on Turn 1 -> 2.
      enterUnlockedBattle(scene, {
        ally0Hp: 1,
        ally0Spd: 35,
        enemyAtk: 120,
        enemySpd: 10,
      });
      const ally0Uid = scene.runState!.party.members[0]!.uid;
      const ally1Uid = scene.runState!.party.members[1]!.uid;
      expect(ally0Uid).not.toBe(ally1Uid);

      // Turn 1: Ally 0 presses [J] -> counterattack KOs Ally 0 -> sim auto-substitutes Ally 1
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.phase).toBe('battle');
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.runState!.party.members[0]!.hp).toBeLessThanOrEqual(0);
      expect(scene.runState!.party.activeIndex).toBe(1);
      expect(scene.runState!.party.members[1]!.hp).toBeGreaterThan(0);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'skill', skillIndex: 0 });

      // +60ms inside 180ms cadence: player presses [J] for newly active Ally 1 -> MUST queue, NOT drop!
      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: 0 });
      expect(scene.lastDispatchedBattleActorUid).toBe(ally0Uid);

      // Cadence completes at 180ms -> Ally 1's [J] dispatches cleanly (turn 2 -> 3)
      stepFrames(scene, 120, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(scene.runState!.party.activeIndex).toBe(1);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'skill', skillIndex: 0 });
      expect(scene.lastDispatchedBattleActorUid).toBe(ally1Uid);

      // Control (R45/R124 intact): Ally 1 SURVIVED Turn 2, so an accidental [J] double-tap bounce at +40ms (<=45ms guard) from the SAME Ally 1 MUST still be dropped!
      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).toBeNull();

      stepFrames(scene, 160, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      expect(scene.lastDispatchedBattleActorUid).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('[R87-Play-1] HUD skill 0 button click after faint forced-substitution queues & dispatches cleanly for the substitute creature (not swallowed)', () => {
    installGlobals(true);
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR87Access;
    try {
      scene.create();
      enterUnlockedBattle(scene, {
        ally0Hp: 1,
        ally0Spd: 35,
        enemyAtk: 120,
        enemySpd: 10,
      });
      const ally0Uid = scene.runState!.party.members[0]!.uid;
      const skillBtn0 = uiContainer
        .findAllByClass('nc-battle-action-btn')
        .find((el) => el.dataset.skillSlot === '0');
      expect(skillBtn0).toBeDefined();

      // Turn 1: HUD skill 0 click -> Ally 0 faints -> Ally 1 auto-substitutes; HUD immediately shows skill 0 enabled
      skillBtn0!.dispatch('click');
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.runState!.party.activeIndex).toBe(1);
      expect(skillBtn0!.disabled).toBe(false);

      // +40ms: player clicks Ally 1's enabled HUD skill 0 button -> MUST queue & fire at 180ms
      stepFrames(scene, 40, 20);
      skillBtn0!.dispatch('click');
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: 0 });
      expect(scene.lastDispatchedBattleActorUid).toBe(ally0Uid);

      stepFrames(scene, 140, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.deferredBattleTurnAction).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('[R87-Play-1] honors [K] after faint forced-substitution in reducedMotion (80ms cadence) while preserving backward-compatible isSameBattleTurnAction export', () => {
    expect(
      isSameBattleTurnAction({ kind: 'skill', skillIndex: 1 }, { kind: 'skill', skillIndex: 1 }),
    ).toBe(true);
    expect(
      isSameBattleTurnAction({ kind: 'skill', skillIndex: 0 }, { kind: 'skill', skillIndex: 1 }),
    ).toBe(false);

    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR87Access;
    try {
      enterUnlockedBattle(scene, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'echo_eave' },
          { speciesId: 'ember_candle' },
        ],
        ally0Hp: 1,
        ally0Spd: 35,
        enemyAtk: 120,
        enemySpd: 10,
      });
      scene.toggleMotionMode();
      expect(scene.reducedMotion).toBe(true);
      const ally0Uid = scene.runState!.party.members[0]!.uid;

      const ally0Skill1Idx = scene.currentVm.battle?.activeSkills?.[1]?.skillIndex ?? 1;
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.runState!.party.activeIndex).toBe(1);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_REDUCED_SEC, 4);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'skill', skillIndex: ally0Skill1Idx });

      const ally1Skill1Idx = scene.currentVm.battle?.activeSkills?.[1]?.skillIndex ?? 1;
      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: ally1Skill1Idx });
      expect(scene.lastDispatchedBattleActorUid).toBe(ally0Uid);

      stepFrames(scene, 40, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.deferredBattleTurnAction).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('[R87-Play-2] .nc-party-slot click switches in cleanly (idle, cadence-deferred, AND re-click after faster-enemy KO preemption) while still dropping duplicate click on already-active slot', () => {
    installGlobals(true);
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR87Access;
    try {
      scene.create();
      enterUnlockedBattle(scene, {
        ally0Hp: 200,
        ally0Spd: 30,
        enemyAtk: 15,
        enemySpd: 10,
      });
      const partySlots = uiContainer.findAllByClass('nc-party-slot');
      expect(partySlots).toHaveLength(3);
      expect(partySlots[1]!.disabled).toBe(false);
      expect(partySlots[2]!.disabled).toBe(false);

      // (a) Clicking living bench slot 1 when idle switches immediately (0 -> 1, turn 1 -> 2)
      partySlots[1]!.dispatch('click');
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.runState!.party.activeIndex).toBe(1);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'switch', memberIndex: 1 });

      // (b) Control (R45 intact): accidental double-click on NOW-ACTIVE slot 1 at +40ms is dropped
      stepFrames(scene, 40, 20);
      partySlots[1]!.dispatch('click');
      expect(scene.deferredBattleTurnAction).toBeNull();

      // (c) Clicking distinct living bench slot 2 inside cadence defers & switches cleanly at 180ms (1 -> 2, turn 2 -> 3)
      partySlots[2]!.dispatch('click');
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'switch', memberIndex: 2 });
      stepFrames(scene, 140, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.runState!.party.activeIndex).toBe(2);

      // (d) Faster-enemy KO preemption: set up slow low-HP Ally 0 vs faster enemy; clicking bench slot 2
      // gets preempted when enemy KOs Ally 0 and sim auto-promotes Ally 1 (leaving slot 2 living on bench).
      // Re-clicking living bench slot 2 inside 180ms MUST queue & switch to slot 2 (NOT swallowed!).
      stepFrames(scene, 200, 20);
      const b = scene.runState!.battle!;
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          activeIndex: 0,
          members: scene.runState!.party.members.map((m, idx) =>
            idx === 0
              ? { ...m, hp: 1, maxHp: 200, shield: 0, spd: 5 }
              : { ...m, hp: 250, maxHp: 250, shield: 0, spd: 20 },
          ),
        },
        battle: {
          ...b,
          enemies: b.enemies.map((e, idx) =>
            idx === 0 ? { ...e, hp: 300, maxHp: 300, shield: 0, atk: 120, spd: 40 } : e,
          ),
        },
      };
      scene.refreshViewModel();
      const turnBeforePreempt = scene.runState!.battle!.turn;
      const ally0Uid = scene.runState!.party.members[0]!.uid;

      // Click bench slot 2 -> faster enemy KOs Ally 0 -> sim auto-promotes Ally 1 -> slot 2 still living on bench!
      partySlots[2]!.dispatch('click');
      expect(scene.runState!.battle!.turn).toBe(turnBeforePreempt + 1);
      expect(scene.runState!.party.members[0]!.hp).toBeLessThanOrEqual(0);
      expect(scene.runState!.party.activeIndex).toBe(1);
      expect(partySlots[2]!.disabled).toBe(false);
      expect(scene.lastDispatchedBattleTurnAction).toEqual({ kind: 'switch', memberIndex: 2 });

      // +60ms inside 180ms cadence: re-clicking living bench slot 2 MUST buffer & switch to slot 2!
      stepFrames(scene, 60, 20);
      partySlots[2]!.dispatch('click');
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'switch', memberIndex: 2 });
      expect(scene.lastDispatchedBattleActorUid).toBe(ally0Uid);

      stepFrames(scene, 120, 20);
      expect(scene.runState!.battle!.turn).toBe(turnBeforePreempt + 2);
      expect(scene.runState!.party.activeIndex).toBe(2);
    } finally {
      scene.dispose();
    }
  });

  it('clears lastDispatchedBattleActorUid & lastDispatchedPactAttemptConsumed alongside lastDispatchedBattleTurnAction on target change, cadence expiry, blur, visibilitychange(hidden), modal open, and dispose()', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR87Access;
    try {
      enterUnlockedBattle(scene);
      const ally0Uid = scene.runState!.party.members[0]!.uid;

      // Target change clears all three
      scene.onKeyDown(makeKey('KeyJ'));
      scene.lastDispatchedPactAttemptConsumed = true;
      expect(scene.lastDispatchedBattleActorUid).toBe(ally0Uid);
      scene.selectBattleTarget(1);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      expect(scene.lastDispatchedBattleActorUid).toBeNull();
      expect(scene.lastDispatchedPactAttemptConsumed).toBe(false);

      // Cadence expiry clears all three
      stepFrames(scene, 200, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      scene.lastDispatchedPactAttemptConsumed = true;
      expect(scene.lastDispatchedBattleActorUid).toBe(ally0Uid);
      stepFrames(scene, 200, 20);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      expect(scene.lastDispatchedBattleActorUid).toBeNull();
      expect(scene.lastDispatchedPactAttemptConsumed).toBe(false);

      // Blur clears all three
      scene.onKeyDown(makeKey('KeyJ'));
      scene.lastDispatchedPactAttemptConsumed = true;
      expect(scene.lastDispatchedBattleActorUid).toBe(ally0Uid);
      scene.handleWindowBlur();
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      expect(scene.lastDispatchedBattleActorUid).toBeNull();
      expect(scene.lastDispatchedPactAttemptConsumed).toBe(false);

      // visibilitychange(hidden) clears all three
      scene.onKeyDown(makeKey('KeyJ'));
      scene.lastDispatchedPactAttemptConsumed = true;
      expect(scene.lastDispatchedBattleActorUid).toBe(ally0Uid);
      fakeVisibilityState = 'hidden';
      scene.handleVisibilityChange();
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      expect(scene.lastDispatchedBattleActorUid).toBeNull();
      expect(scene.lastDispatchedPactAttemptConsumed).toBe(false);
      fakeVisibilityState = 'visible';

      // Modal open clears all three on next tick
      scene.onKeyDown(makeKey('KeyJ'));
      scene.lastDispatchedPactAttemptConsumed = true;
      expect(scene.lastDispatchedBattleActorUid).toBe(ally0Uid);
      scene.codexModal = { isOpen: () => true, close: () => {}, destroy: () => {} };
      stepFrames(scene, 40, 20);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      expect(scene.lastDispatchedBattleActorUid).toBeNull();
      expect(scene.lastDispatchedPactAttemptConsumed).toBe(false);
      scene.codexModal = null;

      // dispose() clears all three
      scene.onKeyDown(makeKey('KeyJ'));
      scene.lastDispatchedPactAttemptConsumed = true;
      expect(scene.lastDispatchedBattleActorUid).toBe(ally0Uid);
      scene.dispose();
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      expect(scene.lastDispatchedBattleActorUid).toBeNull();
      expect(scene.lastDispatchedPactAttemptConsumed).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('[R87-R1-P2-1/P2-2] handles Object.create stubs safely without throwing and fails closed when actor UID is null/missing', () => {
    // P2-1: Object.create(ExploreScene.prototype) stub with undefined fields
    const stub = Object.create(ExploreScene.prototype) as ExploreSceneR87Access;
    expect(stub.getActiveLivingBattleActorUid()).toBeNull();
    expect(
      stub.getActiveLivingBattleActorUid({ phase: 'battle', battle: undefined } as unknown as RunState),
    ).toBeNull();
    expect(() => stub.syncBattleTurnCadenceStateValidity()).not.toThrow();

    // P2-2: Fail-closed dedup when lastDispatchedBattleActorUid is null or current active unit has missing UID
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR87Access;
    try {
      enterUnlockedBattle(scene);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);

      // (a) Null lastDispatchedBattleActorUid fails closed -> duplicate [J] is STILL absorbed
      scene.lastDispatchedBattleActorUid = null;
      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).toBeNull();
      stepFrames(scene, 160, 20);
      expect(scene.runState!.battle!.turn).toBe(2);

      // (b) Missing/empty UID on active unit also fails closed -> duplicate [J] is STILL absorbed
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(3);
      const b = scene.runState!.battle!;
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.map((m, idx) =>
            idx === 0 ? { ...m, uid: '' } : m,
          ),
        },
        battle: b,
      };
      stepFrames(scene, 40, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).toBeNull();
      stepFrames(scene, 160, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
    } finally {
      scene.dispose();
    }
  });

  it('[R87-R1-P2-3] absorbs duplicate [P] bounce after fast-ally failed pact + retaliation KO (0 burned 2nd attempt), while still queuing [P] when prior [P] was preempted before executing', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR87Access;
    try {
      // Part A: Fast Ally 0 executes [P] -> fails (pactAttempts 0 -> 1) -> enemy retaliation KOs Ally 0 -> Ally 1 substitutes.
      // Duplicate [P] inside 180ms MUST still be absorbed so no 2nd scarce pact attempt is burned!
      enterUnlockedBattle(scene, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        ally0Hp: 1,
        ally0Spd: 40,
        enemyAtk: 120,
        enemySpd: 10,
      });
      const b0 = scene.runState!.battle!;
      const foe0Uid = b0.enemies[0]!.uid;
      scene.runState = {
        ...scene.runState!,
        floorHostility: 250,
        battle: {
          ...b0,
          maxPactAttempts: 3,
          pactAttempts: 0,
          enemyShieldBroken: true,
          brokenEnemyUids: [foe0Uid],
          enemyAdvantageHits: 5,
          enemyAdvantageHitsByUid: { [foe0Uid]: 3 },
          enemies: b0.enemies.map((e, idx) =>
            idx === 0
              ? { ...e, hp: 300, maxHp: 300, shield: 0, weakness: 5, hostility: 100, atk: 120, spd: 10 }
              : { ...e, hp: 0, maxHp: 300, shield: 0 },
          ),
        },
      };
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      scene.onKeyDown(makeKey('KeyP'));
      expect(scene.runState!.phase).toBe('battle');
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.runState!.battle!.pactAttempts).toBe(1);
      expect(scene.runState!.party.activeIndex).toBe(1);
      expect(scene.lastDispatchedPactAttemptConsumed).toBe(true);

      // Accidental duplicate [P] at +60ms MUST be absorbed!
      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('KeyP'));
      expect(scene.deferredBattleTurnAction).toBeNull();
      stepFrames(scene, 140, 20);
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.runState!.battle!.pactAttempts).toBe(1);
      expect(scene.lastDispatchedPactAttemptConsumed).toBe(false);

      // Part B: Slow Ally 0 presses [P], but faster enemy KOs Ally 0 BEFORE [P] executes (pactAttempts stays 0) -> Ally 1 substitutes.
      // Because prior [P] was preempted (lastDispatchedPactAttemptConsumed === false), pressing [P] at +60ms MUST queue & execute!
      enterUnlockedBattle(scene, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
        ally0Hp: 1,
        ally0Spd: 5,
        enemyAtk: 120,
        enemySpd: 40,
      });
      const b1 = scene.runState!.battle!;
      const foe1Uid = b1.enemies[0]!.uid;
      scene.runState = {
        ...scene.runState!,
        floorHostility: 250,
        battle: {
          ...b1,
          maxPactAttempts: 3,
          pactAttempts: 0,
          enemyShieldBroken: true,
          brokenEnemyUids: [foe1Uid],
          enemyAdvantageHits: 5,
          enemyAdvantageHitsByUid: { [foe1Uid]: 3 },
          enemies: b1.enemies.map((e, idx) =>
            idx === 0
              ? { ...e, hp: 300, maxHp: 300, shield: 0, weakness: 5, hostility: 100, atk: 120, spd: 40 }
              : { ...e, hp: 0, maxHp: 300, shield: 0 },
          ),
        },
      };
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      scene.onKeyDown(makeKey('KeyP'));
      expect(scene.runState!.phase).toBe('battle');
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.runState!.battle!.pactAttempts).toBe(0);
      expect(scene.runState!.party.activeIndex).toBe(1);
      expect(scene.lastDispatchedPactAttemptConsumed).toBe(false);

      // Pressing [P] at +60ms queues cleanly and executes at 180ms!
      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('KeyP'));
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'pact' });

      stepFrames(scene, 120, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.runState!.battle!.pactAttempts).toBe(1);
    } finally {
      scene.dispose();
    }
  });
});
