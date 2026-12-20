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
import * as exploreSceneMod from '../src/scenes/ExploreScene';
import {
  BATTLE_TURN_CADENCE_REDUCED_SEC,
  BATTLE_TURN_CADENCE_SEC,
  BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_REDUCED_SEC,
  BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_SEC,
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
import type { UiViewModel } from '../src/ui/viewModel';

interface ExploreSceneR124Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  battleEntrance: BattleEntranceDirector;
  battleTurnCadenceRemainingSec: number;
  battleTurnCadenceArmedSec?: number;
  deferredBattleTurnAction: DeferredBattleTurnAction | null;
  lastDispatchedBattleTurnAction: DeferredBattleTurnAction | null;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  reducedMotion: boolean;
  codexModal: { isOpen(): boolean; close?(): void; destroy?(): void } | null;
  pactReplaceModal: { isOpen(): boolean; close?(): void; destroy?(): void } | null;
  settlementOverlay: { isOpen(): boolean; close?(): void; destroy?(): void } | null;
  getBattleTurnSameActionBufferTailSec(actionKind?: DeferredBattleTurnAction['kind']): number;
  isWithinSameActionBufferTail?(actionKind: DeferredBattleTurnAction['kind']): boolean;
  syncBattleTurnCadenceStateValidity(): void;
  clearDeferredBattleTurnAction(resetCadence?: boolean): void;
  syncMotionStimulusMode(): void;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  handleWindowBlur(): void;
  handleVisibilityChange(): void;
  toggleMotionMode(): void;
  update(time: number, delta: number): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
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
    rollStarterAffixes: false,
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

function stepFrames(scene: ExploreSceneR124Access, totalMs: number, stepMs = 10): void {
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

describe('R124 [R123-Play-1] — Battle Cadence Same-Key Skill Buffer & Tight Double-Bounce Guard', () => {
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
    scene: ExploreSceneR124Access,
    opts?: {
      readonly starterParty?: readonly StarterCreatureSpec[];
      readonly isBoss?: boolean;
    },
  ): void {
    const { preState, triggerDir } = findEncounterApproach(3, opts?.starterParty);
    const preparedPre: RunState =
      opts?.isBoss === true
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
    stepFrames(scene, opts?.isBoss ? 1700 : 1100, 20);
    expect(scene.battleEntrance.isActive()).toBe(false);
    expect(scene.battleEntrance.isInputLocked()).toBe(false);
    const b = scene.runState!.battle!;
    scene.runState = {
      ...scene.runState!,
      party: {
        ...scene.runState!.party,
        members: scene.runState!.party.members.map((m) => ({
          ...m,
          hp: Math.max(m.hp, 300),
          maxHp: Math.max(m.maxHp, 300),
          charge: Math.max(m.charge, 20),
        })),
      },
      battle: {
        ...b,
        maxPactAttempts: 3,
        pactAttempts: 0,
        enemies: b.enemies.map((e) => ({
          ...e,
          hp: 400,
          maxHp: 400,
          shield: 0,
          weakness: 0,
        })),
      },
    };
    scene.refreshViewModel();
    expect(scene.runState!.battle!.turn).toBe(1);
    expect(scene.battleTurnCadenceRemainingSec).toBe(0);
    expect(scene.deferredBattleTurnAction).toBeNull();
  }

  it('exports R124 same-skill bounce guard & buffer tail constants while keeping locked 180ms/80ms cadence and pact tail constants intact', () => {
    expect(BATTLE_TURN_CADENCE_SEC).toBeCloseTo(0.18, 4);
    expect(BATTLE_TURN_CADENCE_REDUCED_SEC).toBeCloseTo(0.08, 4);
    expect(BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_SEC).toBeCloseTo(0.032, 4);
    expect(BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_REDUCED_SEC).toBeCloseTo(0.03, 4);

    const mod = exploreSceneMod as {
      BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_SEC?: number;
      BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_REDUCED_SEC?: number;
      BATTLE_TURN_SAME_SKILL_BUFFER_TAIL_SEC?: number;
      BATTLE_TURN_SAME_SKILL_BUFFER_TAIL_REDUCED_SEC?: number;
    };
    expect(mod.BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_SEC).toBeCloseTo(0.045, 4);
    expect(mod.BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_REDUCED_SEC).toBeCloseTo(0.04, 4);
    expect(mod.BATTLE_TURN_SAME_SKILL_BUFFER_TAIL_SEC).toBeCloseTo(0.135, 4);
    expect(mod.BATTLE_TURN_SAME_SKILL_BUFFER_TAIL_REDUCED_SEC).toBeCloseTo(0.04, 4);
    expect(
      mod.BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_SEC! + mod.BATTLE_TURN_SAME_SKILL_BUFFER_TAIL_SEC!,
    ).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);
    expect(
      mod.BATTLE_TURN_SAME_SKILL_BOUNCE_GUARD_REDUCED_SEC! +
        mod.BATTLE_TURN_SAME_SKILL_BUFFER_TAIL_REDUCED_SEC!,
    ).toBeCloseTo(BATTLE_TURN_CADENCE_REDUCED_SEC, 4);
  });

  it('buffers intentional same-key [J]->[J], [K]->[K], [L]->[L] and HUD button clicks after 45ms full / 40ms reduced bounce guard and executes ONCE on cadence expiry (including 3F Boss turns)', () => {
    installGlobals(true);
    const threeSkillStarter: readonly StarterCreatureSpec[] = [
      { speciesId: findThreeActiveSkillStarter() },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ];
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR124Access;
    try {
      scene.create();
      enterUnlockedBattle(scene, { starterParty: threeSkillStarter, isBoss: true });
      const dispatchSpy = vi.spyOn(scene, 'dispatch');
      const skill0Idx = scene.currentVm.battle!.activeSkills![0]!.skillIndex;
      const skill1Idx = scene.currentVm.battle!.activeSkills![1]!.skillIndex;

      // 1. [J]->[J] at +50ms (right after 45ms bounce guard, HUD already shows next turn) MUST buffer and execute at 180ms!
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(dispatchSpy).toHaveBeenCalledTimes(1);

      stepFrames(scene, 50, 10); // remaining = 130ms < 135ms tail
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill0Idx });

      // Extra same-key [J] press at +90ms stays 1-slot idempotent (never double-executes!)
      stepFrames(scene, 40, 10);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill0Idx });

      stepFrames(scene, 90, 10); // t = 180ms -> flushes ONCE (turn 2 -> 3)
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(dispatchSpy).toHaveBeenCalledTimes(2);
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);

      // 2. [J]->[J] at +100ms also buffers & executes ONCE (no silent drop!)
      stepFrames(scene, 100, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill0Idx });
      stepFrames(scene, 80, 20);
      expect(scene.runState!.battle!.turn).toBe(4);
      expect(dispatchSpy).toHaveBeenCalledTimes(3);

      // 3. [K]->[K] at +60ms in Boss battle buffers & executes ONCE on cadence expiry!
      stepFrames(scene, 200, 20);
      const callsBeforeK = dispatchSpy.mock.calls.length;
      const turnBeforeK = scene.runState!.battle!.turn;
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.runState!.battle!.turn).toBe(turnBeforeK + 1);
      // Clear cooldown & keep charge full (preserving cadence key) so sim executes 2nd [K]
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.map((m) => ({ ...m, charge: 20 })),
        },
        battle: {
          ...scene.runState!.battle!,
          skillCooldowns: {},
          enemies: scene.runState!.battle!.enemies.map((e) => ({
            ...e,
            statuses: [{ id: 'corrode', stacks: 3, duration: 3 }],
          })),
        },
      };
      scene.refreshViewModel();
      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.runState!.battle!.turn).toBe(turnBeforeK + 1);
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill1Idx });
      stepFrames(scene, 120, 20);
      expect(scene.runState!.battle!.turn).toBe(turnBeforeK + 2);
      expect(dispatchSpy).toHaveBeenCalledTimes(callsBeforeK + 2);
      expect(dispatchSpy.mock.calls[callsBeforeK + 1]?.[0]).toMatchObject({
        type: 'use_skill',
        skillIndex: skill1Idx,
      });

      // 4. [L]->[L] at +80ms when 3rd active skill exists
      stepFrames(scene, 200, 20);
      const skill2Slot = scene.currentVm.battle?.activeSkills?.[2];
      if (skill2Slot !== undefined) {
        const turnBeforeL = scene.runState!.battle!.turn;
        scene.onKeyDown(makeKey('KeyL'));
        expect(scene.runState!.battle!.turn).toBe(turnBeforeL + 1);
        scene.runState = {
          ...scene.runState!,
          party: {
            ...scene.runState!.party,
            members: scene.runState!.party.members.map((m) => ({ ...m, charge: 20 })),
          },
          battle: { ...scene.runState!.battle!, skillCooldowns: {} },
        };
        scene.refreshViewModel();
        stepFrames(scene, 80, 20);
        scene.onKeyDown(makeKey('KeyL'));
        expect(scene.deferredBattleTurnAction).toEqual({
          kind: 'skill',
          skillIndex: skill2Slot.skillIndex,
        });
        stepFrames(scene, 100, 20);
        expect(scene.runState!.battle!.turn).toBe(turnBeforeL + 2);
      }

      // 5. HUD skill button click at +70ms buffers cleanly & executes at 180ms
      stepFrames(scene, 200, 20);
      const skillBtn0 = uiContainer
        .findAllByClass('nc-battle-action-btn')
        .find((el) => el.dataset.skillSlot === '0');
      expect(skillBtn0).toBeDefined();
      const turnBeforeClick = scene.runState!.battle!.turn;
      skillBtn0!.dispatch('click');
      expect(scene.runState!.battle!.turn).toBe(turnBeforeClick + 1);
      stepFrames(scene, 70, 10);
      skillBtn0!.dispatch('click');
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill0Idx });
      stepFrames(scene, 110, 10);
      expect(scene.runState!.battle!.turn).toBe(turnBeforeClick + 2);

      // 6. Reduced motion (80ms): +40ms bounce stays blocked, +45ms intentional repeat buffers & fires at 80ms!
      stepFrames(scene, 200, 20);
      // Keep the battle alive through Section 6's reduced-motion buffering assertions
      // regardless of starter affix or skill damage variance.
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.map((m) => ({
            ...m,
            hp: Math.max(m.hp, 300),
            maxHp: Math.max(m.maxHp, 300),
            charge: Math.max(m.charge, 20),
          })),
        },
        battle: {
          ...scene.runState!.battle!,
          enemies: scene.runState!.battle!.enemies.map((e) => ({
            ...e,
            hp: Math.max(e.hp, 400),
            maxHp: Math.max(e.maxHp, 400),
          })),
        },
      };
      scene.refreshViewModel();
      scene.toggleMotionMode();
      expect(scene.reducedMotion).toBe(true);
      const turnBeforeRed = scene.runState!.battle!.turn;
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(turnBeforeRed + 1);
      stepFrames(scene, 40, 10);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).toBeNull();
      stepFrames(scene, 5, 5); // t = +45ms (remaining = 35ms < 40ms tail)
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill0Idx });
      stepFrames(scene, 35, 5); // t = 80ms -> flushes cleanly
      expect(scene.runState!.battle!.turn).toBe(turnBeforeRed + 2);
      expect(scene.deferredBattleTurnAction).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('still blocks accidental ultra-fast bounce (10..45ms full, <=40ms reduced), event.repeat === true, scarce [P]/[Shift+P] bounce, duplicate [2] switch, and mid-cadence reduced->full toggle bypass', () => {
    installGlobals();
    const scene = new ExploreScene() as unknown as ExploreSceneR124Access;
    try {
      enterUnlockedBattle(scene);
      const dispatchSpy = vi.spyOn(scene, 'dispatch');

      // 1. Ultra-fast [J] bounce at +10ms, +20ms, +30ms, +40ms, +45ms MUST be dropped (0 double execution!)
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(dispatchSpy).toHaveBeenCalledTimes(1);

      for (const deltaMs of [10, 10, 10, 10, 5] as const) {
        stepFrames(scene, deltaMs, deltaMs);
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.deferredBattleTurnAction).toBeNull();
      }
      stepFrames(scene, 160, 20);
      expect(scene.runState!.battle!.turn).toBe(2);
      expect(dispatchSpy).toHaveBeenCalledTimes(1);

      // 2. event.repeat === true is ALWAYS blocked even inside the +50..180ms buffer window!
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(3);
      stepFrames(scene, 80, 20);
      scene.onKeyDown(makeKey('KeyJ', true));
      scene.onKeyDown(makeKey('KeyK', true));
      scene.onKeyDown(makeKey('KeyP', true));
      scene.onKeyDown(makeKey('Digit2', true));
      expect(scene.deferredBattleTurnAction).toBeNull();
      stepFrames(scene, 120, 20);
      expect(scene.runState!.battle!.turn).toBe(3);
      expect(dispatchSpy).toHaveBeenCalledTimes(2);

      // 3. Post-flush re-arm: buffered [J] at +60ms flushes at 180ms, then immediate +25ms bounce in Turn 4 is STILL blocked!
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(4);
      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).not.toBeNull();
      stepFrames(scene, 120, 20);
      expect(scene.runState!.battle!.turn).toBe(5);
      expect(scene.battleTurnCadenceRemainingSec).toBeCloseTo(BATTLE_TURN_CADENCE_SEC, 4);
      stepFrames(scene, 25, 5);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).toBeNull();
      stepFrames(scene, 180, 20);
      expect(scene.runState!.battle!.turn).toBe(5);

      // 4. Scarce [P]->[P] keeps the full 148ms guard (+60ms and +100ms stay dropped, +160ms tail buffers)
      const bNow = scene.runState!.battle!;
      scene.runState = {
        ...scene.runState!,
        floorHostility: 250,
        party: {
          ...scene.runState!.party,
          activeIndex: 0,
          members: scene.runState!.party.members.slice(0, 2),
        },
        battle: {
          ...bNow,
          maxPactAttempts: 3,
          pactAttempts: 0,
          enemies: bNow.enemies.map((e) => ({
            ...e,
            hp: 400,
            maxHp: 400,
            shield: 0,
            weakness: 0,
            hostility: 100,
          })),
        },
      };
      scene.refreshViewModel();
      const turnBeforeP = scene.runState!.battle!.turn;
      scene.onKeyDown(makeKey('KeyP'));
      expect(scene.runState!.battle!.turn).toBe(turnBeforeP + 1);
      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('KeyP'));
      expect(scene.deferredBattleTurnAction).toBeNull();
      stepFrames(scene, 40, 20); // t = +100ms
      scene.onKeyDown(makeKey('KeyP'));
      expect(scene.deferredBattleTurnAction).toBeNull();
      stepFrames(scene, 100, 20);
      expect(scene.runState!.battle!.turn).toBe(turnBeforeP + 1);

      // 5. Duplicate switch to already-active slot [2] stays blocked even at +100ms / +160ms
      scene.onKeyDown(makeKey('Digit2'));
      expect(scene.runState!.party.activeIndex).toBe(1);
      stepFrames(scene, 100, 20);
      scene.onKeyDown(makeKey('Digit2'));
      expect(scene.deferredBattleTurnAction).toBeNull();
      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('Digit2'));
      expect(scene.deferredBattleTurnAction).toBeNull();
      stepFrames(scene, 40, 20);

      // 6. Mid-cadence reduced->full motion toggle at +10ms MUST NOT bypass the bounce guard at +20ms!
      scene.toggleMotionMode();
      expect(scene.reducedMotion).toBe(true);
      const turnBeforeToggle = scene.runState!.battle!.turn;
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(turnBeforeToggle + 1);
      stepFrames(scene, 10, 10);
      scene.toggleMotionMode();
      expect(scene.reducedMotion).toBe(false);
      stepFrames(scene, 10, 10); // only 20ms elapsed since [J]
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).toBeNull();
      stepFrames(scene, 100, 20);
      expect(scene.runState!.battle!.turn).toBe(turnBeforeToggle + 1);

      // 7. Buffered follow-up [K] when charge is insufficient / on cooldown does NOT double-spend charge,
      //    does NOT advance turn, and does NOT re-arm cadence!
      const turnBeforeNoCharge = scene.runState!.battle!.turn;
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.battle!.turn).toBe(turnBeforeNoCharge + 1);
      const activeIdxNow = scene.runState!.party.activeIndex;
      const activeMemberNow = scene.runState!.party.members[activeIdxNow]!;
      const skill1IdxNow = scene.currentVm.battle!.activeSkills![1]!.skillIndex;
      const skill1IdNow = activeMemberNow.skillIds[skill1IdxNow]!;
      scene.runState = {
        ...scene.runState!,
        party: {
          ...scene.runState!.party,
          members: scene.runState!.party.members.map((m, idx) =>
            idx === activeIdxNow ? { ...m, charge: 0 } : m,
          ),
        },
        battle: {
          ...scene.runState!.battle!,
          skillCooldowns: {
            [`${activeMemberNow.uid}:${skill1IdNow}`]: 2,
          },
        },
      };
      scene.refreshViewModel();
      const chargeBeforeFlush = scene.runState!.party.members[activeIdxNow]!.charge;
      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('KeyK'));
      expect(scene.deferredBattleTurnAction).toEqual({
        kind: 'skill',
        skillIndex: skill1IdxNow,
      });
      stepFrames(scene, 120, 20);
      expect(scene.runState!.battle!.turn).toBe(turnBeforeNoCharge + 1);
      expect(scene.runState!.party.members[activeIdxNow]!.charge).toBe(chargeBeforeFlush);
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(scene.battleTurnCadenceArmedSec ?? 0).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('preserves immediate distinct-key buffering, latest-wins overwrite, and full cleanup on Escape, battle exit, victory, gameover, restart, modal open, blur, visibilitychange, dispose(), and bare prototype stubs', () => {
    installGlobals();

    // 1. Distinct-key [K] buffers immediately even at +15ms (inside 45ms same-skill bounce guard),
    //    and [J] buffered at +60ms is overwritten by [K] at +90ms (latest-wins)
    {
      const scene = new ExploreScene() as unknown as ExploreSceneR124Access;
      try {
        enterUnlockedBattle(scene);
        const skill0Idx = scene.currentVm.battle!.activeSkills![0]!.skillIndex;
        const skill1Idx = scene.currentVm.battle!.activeSkills![1]!.skillIndex;

        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.runState!.battle!.turn).toBe(2);
        stepFrames(scene, 15, 5);
        scene.onKeyDown(makeKey('KeyK'));
        expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill1Idx });

        // Escape cancels buffered action cleanly
        scene.onKeyDown(makeKey('Escape'));
        expect(scene.deferredBattleTurnAction).toBeNull();

        // At +60ms, same-key [J] buffers, then +90ms distinct [K] overwrites -> fires ONLY [K] at 180ms
        stepFrames(scene, 45, 15); // t = 60ms
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill0Idx });
        stepFrames(scene, 30, 15); // t = 90ms
        scene.onKeyDown(makeKey('KeyK'));
        expect(scene.deferredBattleTurnAction).toEqual({ kind: 'skill', skillIndex: skill1Idx });
        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        stepFrames(scene, 90, 15); // t = 180ms
        expect(dispatchSpy).toHaveBeenCalledTimes(1);
        expect(dispatchSpy.mock.calls[0]?.[0]).toMatchObject({
          type: 'use_skill',
          skillIndex: skill1Idx,
        });
      } finally {
        scene.dispose();
      }
    }

    // 2. Cleanup on battle exit, victory, gameover, restart, modal open, blur, visibilitychange(hidden), dispose()
    const terminalPhases = ['explore', 'victory', 'gameover'] as const;
    for (const phase of terminalPhases) {
      const scene = new ExploreScene() as unknown as ExploreSceneR124Access;
      try {
        enterUnlockedBattle(scene);
        scene.onKeyDown(makeKey('KeyJ'));
        stepFrames(scene, 60, 20);
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.deferredBattleTurnAction).not.toBeNull();

        scene.runState = { ...scene.runState!, phase, battle: null };
        scene.update(4000, 20);
        expect(scene.deferredBattleTurnAction).toBeNull();
        expect(scene.battleTurnCadenceRemainingSec).toBe(0);
        expect(scene.battleTurnCadenceArmedSec ?? 0).toBe(0);
        expect(scene.lastDispatchedBattleTurnAction).toBeNull();
      } finally {
        scene.dispose();
      }
    }

    {
      const scene = new ExploreScene() as unknown as ExploreSceneR124Access;
      try {
        enterUnlockedBattle(scene);
        // Modal open clears buffered same-key [J]
        scene.onKeyDown(makeKey('KeyJ'));
        stepFrames(scene, 60, 20);
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.deferredBattleTurnAction).not.toBeNull();
        scene.codexModal = { isOpen: () => true, close: () => {}, destroy: () => {} };
        stepFrames(scene, 140, 20);
        expect(scene.runState!.battle!.turn).toBe(2);
        expect(scene.deferredBattleTurnAction).toBeNull();
        expect(scene.battleTurnCadenceRemainingSec).toBe(0);
        scene.codexModal = null;

        // Restart clears buffered same-key [J]
        scene.onKeyDown(makeKey('KeyJ'));
        stepFrames(scene, 60, 20);
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.deferredBattleTurnAction).not.toBeNull();
        scene.dispatch({ type: 'restart' });
        expect(scene.deferredBattleTurnAction).toBeNull();
        expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      } finally {
        scene.dispose();
      }
    }

    {
      const scene = new ExploreScene() as unknown as ExploreSceneR124Access;
      enterUnlockedBattle(scene);
      scene.onKeyDown(makeKey('KeyJ'));
      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.deferredBattleTurnAction).not.toBeNull();
      scene.handleWindowBlur();
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);

      scene.onKeyDown(makeKey('KeyJ'));
      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      fakeVisibilityState = 'hidden';
      scene.handleVisibilityChange();
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);

      fakeVisibilityState = 'visible';
      scene.onKeyDown(makeKey('KeyJ'));
      stepFrames(scene, 60, 20);
      scene.onKeyDown(makeKey('KeyJ'));
      scene.dispose();
      expect(scene.deferredBattleTurnAction).toBeNull();
      expect(scene.battleTurnCadenceRemainingSec).toBe(0);
      expect(scene.battleTurnCadenceArmedSec ?? 0).toBe(0);
      expect(scene.lastDispatchedBattleTurnAction).toBeNull();
    }

    // 3. Bare Object.create(ExploreScene.prototype) stub safety (never throws, never writes NaN)
    const bareStub = Object.create(ExploreScene.prototype) as ExploreSceneR124Access;
    expect(() => bareStub.getBattleTurnSameActionBufferTailSec()).not.toThrow();
    expect(bareStub.getBattleTurnSameActionBufferTailSec()).toBeCloseTo(
      BATTLE_TURN_SAME_ACTION_BUFFER_TAIL_SEC,
      4,
    );
    expect(() => bareStub.getBattleTurnSameActionBufferTailSec('skill')).not.toThrow();
    expect(bareStub.getBattleTurnSameActionBufferTailSec('skill')).toBeCloseTo(0.135, 4);
    expect(() => bareStub.getBattleTurnSameActionBufferTailSec('pact')).not.toThrow();
    expect(bareStub.getBattleTurnSameActionBufferTailSec('pact')).toBeCloseTo(0.032, 4);
    expect(() => bareStub.isWithinSameActionBufferTail?.('skill')).not.toThrow();
    expect(bareStub.isWithinSameActionBufferTail?.('skill')).toBe(false);
    expect(() => bareStub.syncBattleTurnCadenceStateValidity()).not.toThrow();
    expect(() => bareStub.clearDeferredBattleTurnAction(true)).not.toThrow();
    expect(Number.isNaN(bareStub.battleTurnCadenceRemainingSec)).toBe(false);
    expect(Number.isNaN(bareStub.battleTurnCadenceArmedSec ?? 0)).toBe(false);
  });
});
