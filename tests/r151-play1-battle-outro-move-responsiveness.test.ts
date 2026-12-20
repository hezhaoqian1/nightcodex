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
  canBufferPostBattleExitMove,
  canFastFinishBattleOutroForExploreMove,
  hasActiveBattleOutroState,
  resolveExploreMoveKey,
} from '../src/scenes/exploreSceneHelpers';
import { isBattleOutroBlockedKey } from '../src/scenes/sceneHelpers';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type Input,
  type Point,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

interface ExploreSceneR151Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  isPreview: boolean;
  baseCampOpen: boolean;
  battleEntrance: BattleEntranceDirector;
  battleOutroView: BattleView | null;
  battleOutroRemainingSec: number;
  boundOutroUnitIds: Set<string>;
  battleTurnCadenceRemainingSec: number;
  deferredBattleTurnAction: unknown;
  bufferedBattleEntranceAction: unknown;
  pendingPostBattleExitMoveDir?: Direction | null;
  heldMoveDirs: Array<{ readonly code: string; readonly dir: Direction }>;
  heldMoveCooldownSec: number;
  pendingBossCeremonies: Array<{
    readonly isVictoryCeremony?: boolean;
    remainingSec: number;
    run: () => void;
  }>;
  codexModal: { isOpen(): boolean; open?(): void; close?(): void } | null;
  chronicleModal: { isOpen(): boolean; open?(): void; close?(): void } | null;
  shrineOfferModal: { isOpen(): boolean } | null;
  sanctuaryModal: { isOpen(): boolean } | null;
  vaultOfferModal: { isOpen(): boolean } | null;
  altarOfferModal: { isOpen(): boolean } | null;
  eliteTrialModal: { isOpen(): boolean } | null;
  settlementOverlay: { isOpen(): boolean } | null;
  baseCampOverlay: { isOpen(): boolean } | null;
  pactReplaceModal: { isOpen(): boolean } | null;
  create(): void;
  dispose(): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  update(time: number, delta: number): void;
  refreshViewModel(): void;
  canInteractWithExploreStage(): boolean;
  handleWindowBlur(ev?: Event): void;
  clearBufferedBattleEntranceAction(): void;
  clearBufferedAndArmBossSkipGuard(): void;
  clearDeferredBattleTurnAction(resetCadence?: boolean): void;
  bufferBattleEntranceAction(action: unknown): void;
  dispatchOrDeferInteractiveBattleAction(action: unknown): void;
  runUpdateTick(dtSec: number): void;
}

class FakeEl {
  public readonly tagName: string;
  public _className = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public value = '';
  public tabIndex = -1;
  public style: Record<string, string> = {};
  public dataset: Record<string, string> = {};
  public children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  private _text = '';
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

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._text = val;
    this.children = [];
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
  public querySelectorAll(): FakeEl[] {
    return [];
  }
  public getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  public findByClass(cls: string): FakeEl | null {
    if (this.classList.contains(cls)) return this;
    for (const child of this.children) {
      const hit = child.findByClass(cls);
      if (hit !== null) return hit;
    }
    return null;
  }
}

interface InstalledTestEnv {
  readonly restore: () => void;
}

let activeEnv: InstalledTestEnv | null = null;

function installTestEnv(search = '?seed=15101'): InstalledTestEnv {
  activeEnv?.restore();
  const origWindow = (globalThis as { window?: unknown }).window;
  const origDocument = (globalThis as { document?: unknown }).document;
  const origLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const origNode = (globalThis as { Node?: unknown }).Node;
  const origElement = (globalThis as { Element?: unknown }).Element;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
  const origHTMLCanvasElement = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;

  const storage = new Map<string, string>();
  const localStorageMock = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, v);
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
  };

  (globalThis as { window?: unknown }).window = {
    location: { search, href: `http://127.0.0.1:16780/${search}`, pathname: '/', hash: '' },
    history: { state: null, replaceState: () => {} },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    localStorage: localStorageMock,
  };
  (globalThis as { document?: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
    activeElement: null,
    hidden: false,
    visibilityState: 'visible',
    body: new FakeEl('body'),
  };
  (globalThis as { localStorage?: unknown }).localStorage = localStorageMock;
  (globalThis as { Node?: unknown }).Node = FakeEl;
  (globalThis as { Element?: unknown }).Element = FakeEl;
  (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeEl;
  (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = FakeEl;
  (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = FakeEl;

  const restore = (): void => {
    (globalThis as { window?: unknown }).window = origWindow;
    (globalThis as { document?: unknown }).document = origDocument;
    (globalThis as { localStorage?: unknown }).localStorage = origLocalStorage;
    (globalThis as { Node?: unknown }).Node = origNode;
    (globalThis as { Element?: unknown }).Element = origElement;
    (globalThis as { HTMLElement?: unknown }).HTMLElement = origHTMLElement;
    (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = origHTMLButtonElement;
    (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = origHTMLCanvasElement;
    if (activeEnv?.restore === restore) {
      activeEnv = null;
    }
  };
  activeEnv = { restore };
  return activeEnv;
}

afterEach(() => {
  activeEnv?.restore();
});

const DIR_DELTAS: Readonly<Record<Direction, Point>> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

const DIR_TO_CODES: Readonly<Record<Direction, readonly [string, string]>> = {
  up: ['KeyW', 'ArrowUp'],
  down: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
};

const DIR_TO_KEYS: Readonly<Record<Direction, readonly [string, string]>> = {
  up: ['w', 'ArrowUp'],
  down: ['s', 'ArrowDown'],
  left: ['a', 'ArrowLeft'],
  right: ['d', 'ArrowRight'],
};

function makeKey(
  code: string,
  opts?: { readonly repeat?: boolean; readonly key?: string; readonly shiftKey?: boolean },
): { readonly event: KeyboardEvent; readonly isDefaultPrevented: () => boolean } {
  let prevented = false;
  const event = {
    code,
    key: opts?.key ?? code,
    repeat: opts?.repeat ?? false,
    shiftKey: opts?.shiftKey ?? false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {
      prevented = true;
      (event as { defaultPrevented: boolean }).defaultPrevented = true;
    },
  } as unknown as KeyboardEvent;
  return {
    event,
    isDefaultPrevented: () => prevented,
  };
}

function findWalkableDirection(state: RunState, excludeEncounterTiles = true): Direction {
  const { width, height, tiles, playerPos, encounters } = state.dungeon;
  const dirs: readonly Direction[] = ['right', 'left', 'down', 'up'];
  for (const dir of dirs) {
    const delta = DIR_DELTAS[dir];
    const nx = playerPos.x + delta.x;
    const ny = playerPos.y + delta.y;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    const tile = tiles[ny * width + nx];
    if (tile === 'wall') continue;
    if (state.dungeon.traps?.some((trap) => !trap.triggered && trap.pos.x === nx && trap.pos.y === ny)) {
      continue;
    }
    if (
      excludeEncounterTiles &&
      encounters.some((enc) => !enc.resolved && enc.pos.x === nx && enc.pos.y === ny)
    ) {
      continue;
    }
    // Confirm step() actually advances playerPos without entering battle or opening modal
    const probe = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (
      probe.phase === 'explore' &&
      (probe.dungeon.playerPos.x !== playerPos.x || probe.dungeon.playerPos.y !== playerPos.y) &&
      probe.pendingShrineOffer == null &&
      probe.pendingBattleReward == null &&
      probe.pendingSanctuaryId == null &&
      probe.pendingVaultId == null &&
      probe.pendingAltarId == null &&
      probe.pendingEliteTrialId == null
    ) {
      return dir;
    }
  }
  throw new Error('Could not find clean walkable explore direction from current playerPos');
}

function findEncounterApproach(
  seed: number,
  opts?: { readonly isBoss?: boolean; readonly starterParty?: readonly StarterCreatureSpec[] },
): { readonly preState: RunState; readonly triggerDir: Direction } {
  const wantBoss = opts?.isBoss === true;
  const baseRun = createRun(seed, {
    starterParty: opts?.starterParty ?? [{ speciesId: 'ember_candle' }],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const run: RunState = wantBoss
    ? {
        ...baseRun,
        floor: 3,
        dungeon: {
          ...baseRun.dungeon,
          floorIndex: 3,
          isBossFloor: true,
          encounters: baseRun.dungeon.encounters.map((e) =>
            !e.resolved ? { ...e, tier: 'boss' as const, speciesId: 'corrode_abyss' } : e,
          ),
        },
      }
    : baseRun;
  const { width, height, tiles, encounters, playerPos } = run.dungeon;
  const targetEnc = encounters.find(
    (enc) => !enc.resolved && (wantBoss ? enc.tier === 'boss' : enc.tier === 'common'),
  );
  if (!targetEnc) {
    throw new Error(`No ${wantBoss ? 'boss' : 'common'} encounter found for seed ${seed}`);
  }
  const dirs: readonly Direction[] = ['up', 'down', 'left', 'right'];
  for (const dir of dirs) {
    const d = DIR_DELTAS[dir];
    const fromX = targetEnc.pos.x - d.x;
    const fromY = targetEnc.pos.y - d.y;
    if (fromX < 0 || fromY < 0 || fromX >= width || fromY >= height) continue;
    if (tiles[fromY * width + fromX] === 'wall') continue;
    const preState: RunState = {
      ...run,
      dungeon: {
        ...run.dungeon,
        playerPos: { x: fromX, y: fromY },
      },
    };
    const next = step(preState, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle !== null && next.battle.isBoss === wantBoss) {
      return { preState, triggerDir: dir };
    }
  }
  // Fallback: place player adjacent to targetEnc from original start if needed
  const fallbackPre: RunState = {
    ...run,
    dungeon: { ...run.dungeon, playerPos: { ...playerPos } },
  };
  throw new Error(`Could not position adjacent to encounter at (${targetEnc.pos.x},${targetEnc.pos.y}) from (${fallbackPre.dungeon.playerPos.x},${fallbackPre.dungeon.playerPos.y})`);
}

function makeLethalBattleState(
  seed: number,
  opts?: { readonly partyCount?: number; readonly withBattleReward?: boolean },
): RunState {
  const starterParty: readonly StarterCreatureSpec[] =
    (opts?.partyCount ?? 1) >= 3
      ? [
          { speciesId: 'ember_candle' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'echo_eave' },
        ]
      : [{ speciesId: 'ember_candle' }];
  const { preState, triggerDir } = findEncounterApproach(seed, {
    isBoss: opts?.withBattleReward === true,
    starterParty,
  });
  const battleBase = step(preState, { type: 'move', dir: triggerDir }, CONTENT_PACK);
  if (battleBase.phase !== 'battle' || battleBase.battle === null) {
    throw new Error('Expected battle state');
  }
  const boostedMembers = battleBase.party.members.map((m, idx) =>
    idx === 0 ? { ...m, hp: 240, maxHp: 240, atk: 200, spd: 95 } : { ...m, hp: Math.max(40, m.hp) },
  );
  const enemy0 = battleBase.battle.enemies[0]!;
  return {
    ...battleBase,
    party: {
      ...battleBase.party,
      activeIndex: 0,
      members: boostedMembers,
    },
    battle: {
      ...battleBase.battle,
      ...(opts?.withBattleReward === true && battleBase.battle.bossState !== undefined
        ? {
            bossState: {
              ...battleBase.battle.bossState,
              phase: battleBase.battle.bossState.maxPhases,
            },
          }
        : {}),
      enemies: [
        {
          ...enemy0,
          hp: 1,
          maxHp: Math.max(40, enemy0.maxHp),
          shield: 0,
          spd: 1,
        },
      ],
    },
  };
}

// =============================================================================
// 1. Pure Helper Contract Tests (exploreSceneHelpers + sceneHelpers)
// =============================================================================

describe('[R150-Play-1] Pure battle-outro / post-battle move responsiveness helpers', () => {
  it('resolveExploreMoveKey maps all 8 WASD/Arrow codes, supports empty-code key fallbacks, and fails closed on prototype/non-move inputs', () => {
    expect(resolveExploreMoveKey('KeyW')).toEqual({ code: 'KeyW', dir: 'up' });
    expect(resolveExploreMoveKey('KeyS')).toEqual({ code: 'KeyS', dir: 'down' });
    expect(resolveExploreMoveKey('KeyA')).toEqual({ code: 'KeyA', dir: 'left' });
    expect(resolveExploreMoveKey('KeyD')).toEqual({ code: 'KeyD', dir: 'right' });
    expect(resolveExploreMoveKey('ArrowUp')).toEqual({ code: 'ArrowUp', dir: 'up' });
    expect(resolveExploreMoveKey('ArrowDown')).toEqual({ code: 'ArrowDown', dir: 'down' });
    expect(resolveExploreMoveKey('ArrowLeft')).toEqual({ code: 'ArrowLeft', dir: 'left' });
    expect(resolveExploreMoveKey('ArrowRight')).toEqual({ code: 'ArrowRight', dir: 'right' });

    // Empty/missing code falls back to event.key cleanly with canonical code
    expect(resolveExploreMoveKey('', 'w')).toEqual({ code: 'KeyW', dir: 'up' });
    expect(resolveExploreMoveKey('', 'W')).toEqual({ code: 'KeyW', dir: 'up' });
    expect(resolveExploreMoveKey('', 'a')).toEqual({ code: 'KeyA', dir: 'left' });
    expect(resolveExploreMoveKey('', 's')).toEqual({ code: 'KeyS', dir: 'down' });
    expect(resolveExploreMoveKey('', 'd')).toEqual({ code: 'KeyD', dir: 'right' });
    expect(resolveExploreMoveKey(undefined, 'ArrowRight')).toEqual({
      code: 'ArrowRight',
      dir: 'right',
    });

    // Non-empty non-move code does NOT misread unrelated key
    expect(resolveExploreMoveKey('KeyJ', 'd')).toBeNull();
    expect(resolveExploreMoveKey('Digit1', '1')).toBeNull();
    expect(resolveExploreMoveKey('Space', ' ')).toBeNull();
    expect(resolveExploreMoveKey('__proto__', 'toString')).toBeNull();
    expect(resolveExploreMoveKey('', '__proto__')).toBeNull();
    expect(resolveExploreMoveKey(null, null)).toBeNull();
  });

  it('canFastFinishBattleOutroForExploreMove & canBufferPostBattleExitMove enforce strict fail-closed guards', () => {
    expect(
      canFastFinishBattleOutroForExploreMove({
        isPreview: false,
        phase: 'explore',
        isRepeat: false,
        isBattleEntranceLocked: false,
        isAnyModalOrPendingChoiceOpen: false,
      }),
    ).toBe(true);

    // Every single guard blocks fail-closed
    expect(
      canFastFinishBattleOutroForExploreMove({
        isPreview: true,
        phase: 'explore',
        isRepeat: false,
        isBattleEntranceLocked: false,
        isAnyModalOrPendingChoiceOpen: false,
      }),
    ).toBe(false);
    expect(
      canFastFinishBattleOutroForExploreMove({
        isPreview: false,
        phase: 'battle',
        isRepeat: false,
        isBattleEntranceLocked: false,
        isAnyModalOrPendingChoiceOpen: false,
      }),
    ).toBe(false);
    expect(
      canFastFinishBattleOutroForExploreMove({
        isPreview: false,
        phase: 'explore',
        isRepeat: true,
        isBattleEntranceLocked: false,
        isAnyModalOrPendingChoiceOpen: false,
      }),
    ).toBe(false);
    expect(
      canFastFinishBattleOutroForExploreMove({
        isPreview: false,
        phase: 'explore',
        isRepeat: false,
        isBattleEntranceLocked: true,
        isAnyModalOrPendingChoiceOpen: false,
      }),
    ).toBe(false);
    expect(
      canFastFinishBattleOutroForExploreMove({
        isPreview: false,
        phase: 'explore',
        isRepeat: false,
        isBattleEntranceLocked: false,
        isAnyModalOrPendingChoiceOpen: true,
      }),
    ).toBe(false);

    // Throwing getter fails closed
    const hostileCtx = Object.defineProperty({}, 'phase', {
      get() {
        throw new Error('hostile');
      },
    }) as unknown as Parameters<typeof canFastFinishBattleOutroForExploreMove>[0];
    expect(canFastFinishBattleOutroForExploreMove(hostileCtx)).toBe(false);

    // Post-battle exit move buffer guard
    expect(
      canBufferPostBattleExitMove({
        isPreview: false,
        phase: 'battle',
        hasActiveBattle: true,
        isRepeat: false,
        isBattleEntranceLocked: false,
        isAnyModalOrPendingChoiceOpen: false,
        hasQueuedBattleExitAction: true,
      }),
    ).toBe(true);
    expect(
      canBufferPostBattleExitMove({
        isPreview: false,
        phase: 'battle',
        hasActiveBattle: true,
        isRepeat: false,
        isBattleEntranceLocked: true,
        isAnyModalOrPendingChoiceOpen: false,
        hasQueuedBattleExitAction: true,
      }),
    ).toBe(false);
    expect(
      canBufferPostBattleExitMove({
        isPreview: false,
        phase: 'battle',
        hasActiveBattle: true,
        isRepeat: false,
        isBattleEntranceLocked: false,
        isAnyModalOrPendingChoiceOpen: false,
        hasQueuedBattleExitAction: false,
      }),
    ).toBe(false);
    expect(
      canBufferPostBattleExitMove({
        isPreview: false,
        phase: 'battle',
        hasActiveBattle: true,
        isRepeat: true,
        isBattleEntranceLocked: false,
        isAnyModalOrPendingChoiceOpen: false,
        hasQueuedBattleExitAction: true,
      }),
    ).toBe(false);
    expect(canBufferPostBattleExitMove(hostileCtx as unknown as Parameters<typeof canBufferPostBattleExitMove>[0])).toBe(
      false,
    );

    // hasActiveBattleOutroState
    expect(hasActiveBattleOutroState(0.5, false)).toBe(true);
    expect(hasActiveBattleOutroState(0, true)).toBe(true);
    expect(hasActiveBattleOutroState(0, false)).toBe(false);
    expect(hasActiveBattleOutroState(-0.1, false)).toBe(false);
    expect(hasActiveBattleOutroState(Number.NaN, false)).toBe(false);
    expect(hasActiveBattleOutroState(Number.POSITIVE_INFINITY, false)).toBe(false);
  });

  it('isBattleOutroBlockedKey blocks battle switch keys (Digit1-3 / Numpad1-3) alongside combat keys while leaving WASD/Arrows unblocked', () => {
    for (const blocked of [
      'Space',
      'Enter',
      'NumpadEnter',
      'KeyJ',
      'KeyK',
      'KeyL',
      'KeyP',
      'KeyF',
      'Tab',
      'KeyQ',
      'Digit1',
      'Digit2',
      'Digit3',
      'Numpad1',
      'Numpad2',
      'Numpad3',
    ]) {
      expect(isBattleOutroBlockedKey(blocked), `${blocked} must be blocked during battle outro`).toBe(
        true,
      );
    }
    for (const allowed of [
      'KeyW',
      'KeyA',
      'KeyS',
      'KeyD',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'Escape',
    ]) {
      expect(isBattleOutroBlockedKey(allowed), `${allowed} must NOT be blocked by outro key list`).toBe(
        false,
      );
    }
  });
});

// =============================================================================
// 2. Real ExploreScene End-to-End Responsiveness & Guard Tests
// =============================================================================

describe('[R150-Play-1] ExploreScene post-battle outro & flee movement responsiveness', () => {
  it('fresh non-repeat WASD/Arrow during active victory battleOutroRemainingSec > 0 fast-finishes outro, flushes boss victory ceremony, restores minimap, and moves 1 tile with 0 swallowed keys (including key-only fallback & orphaned battleOutroView)', () => {
    installTestEnv('?seed=15102');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR151Access;

    try {
      scene.create();
      const lethalBattle = makeLethalBattleState(15102);

      // Verify both WASD code, Arrow code, AND empty-code event.key fallback
      for (const mode of ['wasd', 'arrow', 'key_fallback'] as const) {
        scene.runState = lethalBattle;
        scene.refreshViewModel();
        scene.dispatch({ type: 'use_skill', skillIndex: 0 });

        expect(scene.runState!.phase).toBe('explore');
        expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.5);
        expect(scene.battleOutroView).not.toBeNull();
        expect(scene.canInteractWithExploreStage()).toBe(false);

        const minimapPanel = uiContainer.findByClass('nc-minimap-panel');
        expect(minimapPanel?.hidden).toBe(true);

        const posBefore = { ...scene.runState!.dungeon.playerPos };
        const tickBefore = scene.runState!.tick;
        const moveDir = findWalkableDirection(scene.runState!);
        const expectedPos: Point = {
          x: posBefore.x + DIR_DELTAS[moveDir].x,
          y: posBefore.y + DIR_DELTAS[moveDir].y,
        };

        let victoryFlushed = false;
        scene.pendingBossCeremonies.push({
          isVictoryCeremony: true,
          remainingSec: 0.4,
          run: () => {
            victoryFlushed = true;
          },
        });

        const keySpec =
          mode === 'wasd'
            ? makeKey(DIR_TO_CODES[moveDir][0])
            : mode === 'arrow'
              ? makeKey(DIR_TO_CODES[moveDir][1])
              : makeKey('', { key: DIR_TO_KEYS[moveDir][0] });

        scene.onKeyDown(keySpec.event);
        expect(keySpec.isDefaultPrevented(), `${mode} prevents browser scroll`).toBe(true);
        expect(scene.battleOutroRemainingSec, `${mode} fast-finishes outro`).toBe(0);
        expect(scene.battleOutroView, `${mode} clears battleOutroView`).toBeNull();
        expect(scene.boundOutroUnitIds.size).toBe(0);
        expect(victoryFlushed, `${mode} flushes pending victory ceremony`).toBe(true);
        expect(scene.runState!.dungeon.playerPos, `${mode} executes exact 1-tile move`).toEqual(
          expectedPos,
        );
        expect(scene.runState!.tick, `${mode} advances exactly 1 tick (0 double-step)`).toBe(
          tickBefore + 1,
        );
        expect(scene.canInteractWithExploreStage()).toBe(true);
        expect(minimapPanel?.hidden).toBe(false);

        // Matching keyup cleans heldMoveDirs cleanly (even for key-only fallback!)
        const upSpec =
          mode === 'wasd'
            ? makeKey(DIR_TO_CODES[moveDir][0])
            : mode === 'arrow'
              ? makeKey(DIR_TO_CODES[moveDir][1])
              : makeKey('', { key: DIR_TO_KEYS[moveDir][0] });
        scene.onKeyUp(upSpec.event);
        expect(scene.heldMoveDirs.length, `${mode} releases heldMoveDirs cleanly`).toBe(0);

        // Subsequent update frame must NOT double-step
        scene.update(1016, 16.67);
        expect(scene.runState!.dungeon.playerPos).toEqual(expectedPos);
        expect(scene.runState!.tick).toBe(tickBefore + 1);
      }

      // Pact-victory outro (extended 0.82s-1.18s with boundOutroUnitIds) also fast-finishes cleanly on fresh Arrow press
      {
        scene.runState = lethalBattle;
        scene.refreshViewModel();
        scene.dispatch({ type: 'use_skill', skillIndex: 0 });
        expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.5);
        scene.battleOutroRemainingSec = 1.18;
        scene.boundOutroUnitIds.add('foe_pacted_1');
        const pactDir = findWalkableDirection(scene.runState!);
        const posBeforePactMove = { ...scene.runState!.dungeon.playerPos };
        scene.onKeyDown(makeKey(DIR_TO_CODES[pactDir][1]).event);
        scene.onKeyUp(makeKey(DIR_TO_CODES[pactDir][1]).event);
        expect(scene.battleOutroRemainingSec).toBe(0);
        expect(scene.battleOutroView).toBeNull();
        expect(scene.boundOutroUnitIds.size).toBe(0);
        expect(scene.runState!.dungeon.playerPos).toEqual({
          x: posBeforePactMove.x + DIR_DELTAS[pactDir].x,
          y: posBeforePactMove.y + DIR_DELTAS[pactDir].y,
        });
      }

      // Orphaned battleOutroView with battleOutroRemainingSec === 0 is also cleaned on fresh move
      scene.battleOutroView = { turn: 1 } as unknown as BattleView;
      scene.battleOutroRemainingSec = 0;
      expect(scene.canInteractWithExploreStage()).toBe(false);
      const orphanDir = findWalkableDirection(scene.runState!);
      const posBeforeOrphan = { ...scene.runState!.dungeon.playerPos };
      scene.onKeyDown(makeKey(DIR_TO_CODES[orphanDir][0]).event);
      scene.onKeyUp(makeKey(DIR_TO_CODES[orphanDir][0]).event);
      expect(scene.battleOutroView).toBeNull();
      expect(scene.canInteractWithExploreStage()).toBe(true);
      expect(scene.runState!.dungeon.playerPos).toEqual({
        x: posBeforeOrphan.x + DIR_DELTAS[orphanDir].x,
        y: posBeforeOrphan.y + DIR_DELTAS[orphanDir].y,
      });
    } finally {
      scene.dispose();
    }
  });

  it('immediate WASD/Arrow after [F] flee (both direct and queued during battleEntrance) AND after queued killing blow during 180ms cadence executes cleanly with 0 swallowed keys and 0 false moves on failed/non-lethal/modal exits', () => {
    installTestEnv('?seed=15103');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR151Access;

    try {
      scene.create();

      // 1. Direct [F] flee in unlocked live battle -> immediate WASD moves cleanly
      {
        const { preState, triggerDir } = findEncounterApproach(15103);
        const liveBattle = step(preState, { type: 'move', dir: triggerDir }, CONTENT_PACK);
        scene.runState = liveBattle;
        scene.battleEntrance.reset();
        scene.refreshViewModel();

        scene.onKeyDown(makeKey('KeyF').event);
        expect(scene.runState!.phase).toBe('explore');
        expect(scene.battleOutroRemainingSec).toBe(0);

        const dir = findWalkableDirection(scene.runState!);
        const before = { ...scene.runState!.dungeon.playerPos };
        scene.onKeyDown(makeKey(DIR_TO_CODES[dir][0]).event);
        scene.onKeyUp(makeKey(DIR_TO_CODES[dir][0]).event);
        expect(scene.runState!.dungeon.playerPos).toEqual({
          x: before.x + DIR_DELTAS[dir].x,
          y: before.y + DIR_DELTAS[dir].y,
        });
      }

      // 2. Fast [F] during locked normal battleEntrance -> immediate WASD before update() -> next update() flees AND steps 1 tile (0 swallowed key!)
      {
        const { preState, triggerDir } = findEncounterApproach(15103);
        scene.runState = preState;
        scene.refreshViewModel();
        scene.dispatch({ type: 'move', dir: triggerDir });
        expect(scene.runState!.phase).toBe('battle');
        expect(scene.battleEntrance.isInputLocked()).toBe(true);

        // Press [F] to skip entrance & queue flee
        scene.onKeyDown(makeKey('KeyF').event);
        expect(scene.battleEntrance.isInputLocked()).toBe(false);
        expect(scene.runState!.phase).toBe('battle');

        // Predict walkable direction after flee
        const postFleeProbe = step(scene.runState!, { type: 'flee' }, CONTENT_PACK);
        const dir = findWalkableDirection(postFleeProbe);
        const expectedPos: Point = {
          x: postFleeProbe.dungeon.playerPos.x + DIR_DELTAS[dir].x,
          y: postFleeProbe.dungeon.playerPos.y + DIR_DELTAS[dir].y,
        };

        // Immediately press Arrow key before next rAF tick
        const arrowEv = makeKey(DIR_TO_CODES[dir][1]);
        scene.onKeyDown(arrowEv.event);
        expect(arrowEv.isDefaultPrevented()).toBe(true);

        // Next update() flushes flee AND executes the buffered 1-tile move cleanly
        scene.update(1016, 16.67);
        expect(scene.runState!.phase).toBe('explore');
        expect(scene.runState!.dungeon.playerPos).toEqual(expectedPos);
        expect(scene.heldMoveDirs.length).toBe(0);

        // No extra step on following frame
        const tickAfter = scene.runState!.tick;
        scene.update(1033, 16.67);
        expect(scene.runState!.tick).toBe(tickAfter);
      }

      // 3. Queued killing blow during 180ms battleTurnCadence -> immediate WASD -> cadence flush wins AND steps 1 tile!
      {
        const lethalBattle = makeLethalBattleState(15103);
        scene.runState = lethalBattle;
        scene.battleEntrance.reset();
        scene.refreshViewModel();

        // Simulate active 180ms turn cadence window with queued killing blow
        scene.battleTurnCadenceRemainingSec = 0.08;
        scene.deferredBattleTurnAction = { kind: 'skill', skillIndex: 0 };

        const postKillProbe = step(lethalBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
        expect(postKillProbe.phase).toBe('explore');
        const dir = findWalkableDirection(postKillProbe);
        const expectedPos: Point = {
          x: postKillProbe.dungeon.playerPos.x + DIR_DELTAS[dir].x,
          y: postKillProbe.dungeon.playerPos.y + DIR_DELTAS[dir].y,
        };

        // Player presses WASD during the last 80ms of cadence
        scene.onKeyDown(makeKey(DIR_TO_CODES[dir][0]).event);
        expect(scene.runState!.phase).toBe('battle');

        // Cadence expires across 2x50ms rAF ticks (MAX_DELTA_SEC = 0.05s) -> killing blow resolves -> buffered move fast-finishes outro and moves 1 tile
        scene.update(2050, 50);
        scene.update(2100, 50);
        expect(scene.runState!.phase).toBe('explore');
        expect(scene.battleOutroRemainingSec).toBe(0);
        expect(scene.battleOutroView).toBeNull();
        expect(scene.runState!.dungeon.playerPos).toEqual(expectedPos);
      }

      // 4. Guard: queued non-lethal battle action or failed Boss flee DISCARDS buffered move (0 accidental steps!)
      {
        const { preState, triggerDir } = findEncounterApproach(15103, { isBoss: true });
        scene.runState = preState;
        scene.refreshViewModel();
        scene.dispatch({ type: 'move', dir: triggerDir });
        expect(scene.runState!.phase).toBe('battle');
        expect(scene.runState!.battle?.isBoss).toBe(true);

        // Press [F] on Boss entrance -> queued flee will FAIL (Boss cannot be fled)
        scene.onKeyDown(makeKey('KeyF').event);
        scene.onKeyDown(makeKey('KeyD').event);
        scene.update(3016, 16.67);
        expect(scene.runState!.phase).toBe('battle');
        expect(scene.pendingPostBattleExitMoveDir ?? null).toBeNull();
      }

      // 5. Guard: Escape and window blur cancel any pending post-battle exit move
      {
        const lethalBattle = makeLethalBattleState(15103);
        scene.runState = lethalBattle;
        scene.battleEntrance.reset();
        scene.refreshViewModel();
        scene.battleTurnCadenceRemainingSec = 0.08;
        scene.deferredBattleTurnAction = { kind: 'skill', skillIndex: 0 };

        const postKillProbe = step(lethalBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
        const dir = findWalkableDirection(postKillProbe);
        scene.onKeyDown(makeKey(DIR_TO_CODES[dir][0]).event);
        expect(scene.pendingPostBattleExitMoveDir).toBe(dir);
        scene.onKeyDown(makeKey('Escape').event);
        expect(scene.pendingPostBattleExitMoveDir).toBeNull();

        scene.battleTurnCadenceRemainingSec = 0.08;
        scene.deferredBattleTurnAction = { kind: 'skill', skillIndex: 0 };
        scene.onKeyDown(makeKey(DIR_TO_CODES[dir][0]).event);
        expect(scene.pendingPostBattleExitMoveDir).toBe(dir);
        scene.handleWindowBlur();
        expect(scene.pendingPostBattleExitMoveDir).toBeNull();
      }

      // 6. Guard: Boss killing blow opening pendingBattleReward DISCARDS buffered move (reward modal blocks movement!)
      {
        const bossLethal = makeLethalBattleState(15103, { withBattleReward: true });
        scene.runState = { ...bossLethal, battleRewardMode: true };
        scene.battleEntrance.reset();
        scene.refreshViewModel();
        scene.battleTurnCadenceRemainingSec = 0.08;
        scene.deferredBattleTurnAction = { kind: 'skill', skillIndex: 0 };

        const posBefore = { ...scene.runState!.dungeon.playerPos };
        scene.onKeyDown(makeKey('KeyD').event);
        expect(scene.pendingPostBattleExitMoveDir).toBe('right');
        scene.update(4050, 50);
        scene.update(4100, 50);
        expect(scene.runState!.phase).toBe('explore');
        expect(scene.runState!.pendingBattleReward).not.toBeNull();
        expect(scene.runState!.dungeon.playerPos).toEqual(posBefore);
        expect(scene.pendingPostBattleExitMoveDir).toBeNull();
      }
    } finally {
      scene.dispose();
    }
  });

  it('blocks held/repeat movement keys (repeat: true), combat/switch keys (KeyJ/K/L/P/F/Space/Enter/Tab/Digit1-3/Numpad1-3), and stale heldMoveDirs during battleOutroRemainingSec > 0', () => {
    installTestEnv('?seed=15104');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR151Access;

    try {
      scene.create();
      const lethal3Party = makeLethalBattleState(15104, { partyCount: 3 });
      scene.runState = lethal3Party;
      scene.refreshViewModel();
      scene.dispatch({ type: 'use_skill', skillIndex: 0 });

      expect(scene.runState!.phase).toBe('explore');
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.5);
      expect(scene.battleOutroView).not.toBeNull();
      expect(scene.runState!.party.activeIndex).toBe(0);

      const tickAtKill = scene.runState!.tick;
      const posAtKill = { ...scene.runState!.dungeon.playerPos };
      const hashAtKill = stateHash(scene.runState!);

      // 1. All 8 movement keys with repeat: true MUST NOT dismiss outro or move
      for (const code of [
        'KeyW',
        'KeyA',
        'KeyS',
        'KeyD',
        'ArrowUp',
        'ArrowDown',
        'ArrowLeft',
        'ArrowRight',
      ]) {
        const rep = makeKey(code, { repeat: true });
        scene.onKeyDown(rep.event);
        expect(rep.isDefaultPrevented(), `${code} repeat prevents scroll`).toBe(true);
        expect(scene.battleOutroRemainingSec, `${code} repeat preserves outro`).toBeGreaterThan(0.5);
        expect(scene.battleOutroView, `${code} repeat preserves outroView`).not.toBeNull();
        expect(scene.runState!.tick).toBe(tickAtKill);
        expect(scene.runState!.dungeon.playerPos).toEqual(posAtKill);
      }

      // 2. Combat & battle-switch keys (including valid living bench slots Digit2/Digit3/Numpad2/Numpad3!) MUST NOT cancel outro, swap lead, or move
      for (const code of [
        'KeyJ',
        'KeyK',
        'KeyL',
        'KeyP',
        'KeyF',
        'Space',
        'Enter',
        'NumpadEnter',
        'Tab',
        'KeyQ',
        'Digit1',
        'Digit2',
        'Digit3',
        'Numpad1',
        'Numpad2',
        'Numpad3',
      ]) {
        const k = makeKey(code);
        scene.onKeyDown(k.event);
        expect(scene.battleOutroRemainingSec, `${code} must preserve outro`).toBeGreaterThan(0.5);
        expect(scene.battleOutroView, `${code} must preserve outroView`).not.toBeNull();
        expect(scene.runState!.party.activeIndex, `${code} must not swap lead during outro`).toBe(0);
        expect(scene.runState!.tick, `${code} must not advance tick during outro`).toBe(tickAtKill);
        expect(stateHash(scene.runState!)).toBe(hashAtKill);
      }

      // 3. Stale heldMoveDirs inside update() MUST NOT move while battleOutroRemainingSec > 0
      scene.heldMoveDirs.push({ code: 'KeyD', dir: 'right' });
      scene.heldMoveCooldownSec = 0;
      scene.update(1016, 16.67);
      expect(scene.runState!.tick).toBe(tickAtKill);
      expect(scene.runState!.dungeon.playerPos).toEqual(posAtKill);
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.4);
    } finally {
      scene.dispose();
    }
  });

  it('preserves R102 battle-entrance inertial movement guard for both code and key-only fallback WASD/Arrows', () => {
    installTestEnv('?seed=15105');
    const scene = new ExploreScene() as unknown as ExploreSceneR151Access;

    try {
      const { preState, triggerDir } = findEncounterApproach(15105);
      scene.runState = preState;
      scene.refreshViewModel();
      scene.dispatch({ type: 'move', dir: triggerDir });

      expect(scene.runState!.phase).toBe('battle');
      expect(scene.battleEntrance.isInputLocked()).toBe(true);
      const tickBefore = scene.runState!.tick;

      for (const ev of [
        makeKey('KeyW'),
        makeKey('ArrowRight'),
        makeKey('', { key: 'd' }),
        makeKey('', { key: 'ArrowUp' }),
        makeKey('', { key: 's', repeat: true }),
      ]) {
        scene.onKeyDown(ev.event);
        expect(ev.isDefaultPrevented()).toBe(true);
        expect(scene.battleEntrance.isInputLocked()).toBe(true);
        expect(scene.pendingPostBattleExitMoveDir ?? null).toBeNull();
        expect(scene.runState!.tick).toBe(tickBefore);
      }
    } finally {
      scene.dispose();
    }
  });

  it('BLOCKS WASD/Arrow from dismissing battleOutroRemainingSec or moving whenever ANY modal/offer/settlement/preview/non-explore state is active', () => {
    installTestEnv('?seed=15106');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR151Access;

    try {
      scene.create();
      const baseLethal = makeLethalBattleState(15106);
      scene.runState = baseLethal;
      scene.refreshViewModel();
      scene.dispatch({ type: 'use_skill', skillIndex: 0 });
      expect(scene.runState!.phase).toBe('explore');
      const cleanExploreState = scene.runState!;
      const cleanOutroView = scene.battleOutroView!;
      const validDir = findWalkableDirection(cleanExploreState);
      const validCode = DIR_TO_CODES[validDir][0];

      interface GuardCase {
        readonly name: string;
        readonly setup: () => () => void;
      }

      const guardCases: readonly GuardCase[] = [
        {
          name: 'pendingBattleReward',
          setup: () => {
            scene.runState = {
              ...cleanExploreState,
              battleRewardMode: true,
              pendingBattleReward: {
                encounterId: 'enc_boss_1',
                source: 'boss',
                relicIds: [CONTENT_PACK.relics[0]!.id],
              },
            };
            return () => {};
          },
        },
        {
          name: 'pendingShrineOffer',
          setup: () => {
            scene.runState = {
              ...cleanExploreState,
              pendingShrineOffer: {
                shrineId: 'shrine_1',
                relicIds: [CONTENT_PACK.relics[0]!.id],
              },
            };
            return () => {};
          },
        },
        {
          name: 'pendingSanctuaryId',
          setup: () => {
            scene.runState = {
              ...cleanExploreState,
              sanctuaryMode: true,
              pendingSanctuaryId: 'sanctuary_1',
            };
            return () => {};
          },
        },
        {
          name: 'pendingVaultId',
          setup: () => {
            scene.runState = {
              ...cleanExploreState,
              vaultMode: true,
              pendingVaultId: 'vault_1',
            };
            return () => {};
          },
        },
        {
          name: 'pendingAltarId',
          setup: () => {
            scene.runState = {
              ...cleanExploreState,
              altarMode: true,
              pendingAltarId: 'altar_1',
            };
            return () => {};
          },
        },
        {
          name: 'pendingEliteTrialId',
          setup: () => {
            scene.runState = {
              ...cleanExploreState,
              eliteTrialMode: true,
              pendingEliteTrialId: 'trial_1',
            };
            return () => {};
          },
        },
        {
          name: 'settlementOverlay open',
          setup: () => {
            const orig = scene.settlementOverlay;
            scene.settlementOverlay = { isOpen: () => true };
            return () => {
              scene.settlementOverlay = orig;
            };
          },
        },
        {
          name: 'baseCampOpen',
          setup: () => {
            scene.baseCampOpen = true;
            return () => {
              scene.baseCampOpen = false;
            };
          },
        },
        {
          name: 'codexModal open',
          setup: () => {
            const orig = scene.codexModal;
            scene.codexModal = { isOpen: () => true };
            return () => {
              scene.codexModal = orig;
            };
          },
        },
        {
          name: 'chronicleModal open',
          setup: () => {
            const orig = scene.chronicleModal;
            scene.chronicleModal = { isOpen: () => true };
            return () => {
              scene.chronicleModal = orig;
            };
          },
        },
        {
          name: 'pactReplaceModal open',
          setup: () => {
            const orig = scene.pactReplaceModal;
            scene.pactReplaceModal = { isOpen: () => true };
            return () => {
              scene.pactReplaceModal = orig;
            };
          },
        },
        {
          name: 'isPreview === true',
          setup: () => {
            scene.isPreview = true;
            return () => {
              scene.isPreview = false;
            };
          },
        },
        {
          name: 'phase === victory',
          setup: () => {
            scene.runState = { ...cleanExploreState, phase: 'victory' };
            return () => {};
          },
        },
        {
          name: 'phase === gameover',
          setup: () => {
            scene.runState = { ...cleanExploreState, phase: 'gameover' };
            return () => {};
          },
        },
      ];

      for (const tc of guardCases) {
        scene.runState = cleanExploreState;
        scene.battleOutroView = cleanOutroView;
        scene.battleOutroRemainingSec = 0.6;
        const teardown = tc.setup();
        try {
          const tickBefore = scene.runState!.tick;
          const posBefore = { ...scene.runState!.dungeon.playerPos };

          scene.onKeyDown(makeKey(validCode).event);
          expect(
            scene.battleOutroRemainingSec,
            `${tc.name}: WASD must NOT dismiss battleOutroRemainingSec`,
          ).toBe(0.6);
          expect(scene.battleOutroView, `${tc.name}: WASD must NOT clear battleOutroView`).toBe(
            cleanOutroView,
          );
          expect(scene.runState!.tick, `${tc.name}: WASD must NOT advance tick`).toBe(tickBefore);
          expect(scene.runState!.dungeon.playerPos, `${tc.name}: WASD must NOT move`).toEqual(
            posBefore,
          );
        } finally {
          teardown();
        }
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. Static Redline & All 14 Protected ExploreScene Anchors Guard
// =============================================================================

describe('[R150-Play-1] Static hygiene & all 14 protected ExploreScene anchors guard', () => {
  it('preserves all 14 ExploreScene protected anchors, zero literal star chars, zero redlines, and zero deep sim imports', () => {
    const helpersPath = path.resolve(process.cwd(), 'src/scenes/exploreSceneHelpers.ts');
    const sceneHelpersPath = path.resolve(process.cwd(), 'src/scenes/sceneHelpers.ts');
    const scenePath = path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts');
    const testPath = path.resolve(
      process.cwd(),
      'tests/r151-play1-battle-outro-move-responsiveness.test.ts',
    );

    const helpersSrc = fs.readFileSync(helpersPath, 'utf8');
    const sceneHelpersSrc = fs.readFileSync(sceneHelpersPath, 'utf8');
    const sceneSrc = fs.readFileSync(scenePath, 'utf8');
    const testSrc = fs.readFileSync(testPath, 'utf8');

    const literalStar = '\u2605';
    const suppressRe = new RegExp(`@ts-${'ignore'}|@ts-${'expect-error'}|eslint-${'disable'}`);
    const mathRandomRe = new RegExp(`\\bMath\\.${'random'}\\s*\\(`);
    const shadowBlurRe = new RegExp(`\\bshadow${'Blur'}\\s*=`);

    for (const [name, src] of [
      ['exploreSceneHelpers.ts', helpersSrc],
      ['sceneHelpers.ts', sceneHelpersSrc],
      ['ExploreScene.ts', sceneSrc],
      ['r151-play1-battle-outro-move-responsiveness.test.ts', testSrc],
    ] as const) {
      expect(src, `${name} must not contain literal star`).not.toContain(literalStar);
      expect(src, `${name} must not contain TS/ESLint suppressions`).not.toMatch(suppressRe);
      expect(src, `${name} must not call Math.random`).not.toMatch(mathRandomRe);
      expect(src, `${name} must not assign shadowBlur`).not.toMatch(shadowBlurRe);
    }

    expect(helpersSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?!index['"])/);
    expect(sceneHelpersSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?!index['"])/);
    expect(sceneSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?!index['"])/);

    // All 14 protected ExploreScene anchors
    expect(sceneSrc).toContain('mono12WidthCache.clear()');
    expect(sceneSrc).toContain('stageTextWidthCache.clear()');
    expect(sceneSrc).toContain('foeTrailHpByUid.clear()');
    expect(sceneSrc).toContain('foeTrailToneByUid.clear()');
    expect(sceneSrc).toContain('boundOutroUnitIds.clear()');
    expect(sceneSrc).toContain('railSpriteCache.clear()');
    expect(sceneSrc).toContain('altarBurst');
    expect(sceneSrc).toContain('lastResolvedBattleRef = null');
    expect(sceneSrc).not.toContain('secretRoomMode === false');
    expect(sceneSrc).toContain('this.vfx.clear(true);');
    expect(sceneSrc).toContain("window.removeEventListener('contextmenu', this.handleWindowBlur)");
    expect(sceneSrc).toContain('chronicleModal?.destroy()');
    expect(sceneSrc.match(/(?<!\bslot)\.width = 0/g)).toHaveLength(1);
    expect(sceneSrc.match(/(?<!\bslot)\.height = 0/g)).toHaveLength(1);

    // [P0-2 / P2-2d] Protected static-window anchors in ExploreScene.ts
    const dispatchStart = sceneSrc.indexOf('private dispatch(');
    expect(dispatchStart).toBeGreaterThan(-1);
    const boundClearIdx = sceneSrc.indexOf('this.boundOutroUnitIds.clear();', dispatchStart);
    expect(boundClearIdx).toBeGreaterThan(dispatchStart);
    expect(boundClearIdx - dispatchStart).toBeLessThanOrEqual(470);
    expect(sceneSrc.slice(dispatchStart, dispatchStart + 500)).toContain(
      'this.boundOutroUnitIds.clear();',
    );

    const flushDeferredIdx = sceneSrc.indexOf('this.flushDeferredBattleTurnAction();');
    expect(flushDeferredIdx).toBeGreaterThan(0);
    const flushDeferredSlice = sceneSrc.slice(flushDeferredIdx, flushDeferredIdx + 700);
    expect(flushDeferredSlice).toContain("typeof this.shrineOfferModal?.isOpen === 'function'");
    expect(flushDeferredSlice).not.toContain('shrineOfferModal?.isOpen?.()');
  });
});

// =============================================================================
// 4. [R153] Red-Team R1 Regression Guards (2 P0 / 2 P1 / 2 P2)
// =============================================================================

describe('[R153][R150-Play-1] Red-Team R1 regression guards (bare stubs, fail-closed guards, lifecycle resets & stale heldMoveDirs)', () => {
  it('[P0-1a] dispatch() stays safe on bare Object.create(ExploreScene.prototype) stubs when battleOutroView & boundOutroUnitIds are undefined', () => {
    installTestEnv('?seed=15301');
    const lethalBattle = makeLethalBattleState(15301);

    const bareEmpty = Object.create(ExploreScene.prototype) as Record<string, unknown>;
    expect(() =>
      (bareEmpty['dispatch'] as (input: Input) => void)({ type: 'use_skill', skillIndex: 0 }),
    ).not.toThrow();

    const dispatchStub = Object.create(ExploreScene.prototype) as Record<string, unknown>;
    dispatchStub['isPreview'] = false;
    dispatchStub['runState'] = lethalBattle;
    dispatchStub['currentVm'] = { phase: 'battle', battle: null };
    dispatchStub['battleOutroRemainingSec'] = 0;
    // Deliberately leave battleOutroView & boundOutroUnitIds undefined
    dispatchStub['persistProgressAfterStep'] = vi.fn();
    dispatchStub['updatePresentationState'] = vi.fn();
    dispatchStub['refreshViewModel'] = vi.fn();
    dispatchStub['observeFunnelStep'] = vi.fn();
    dispatchStub['triggerFeedbackForStep'] = vi.fn();
    dispatchStub['syncAmbience'] = vi.fn();
    dispatchStub['redrawStage'] = vi.fn();
    expect(() =>
      (dispatchStub['dispatch'] as (input: Input) => void)({ type: 'use_skill', skillIndex: 0 }),
    ).not.toThrow();
    expect((dispatchStub['runState'] as RunState).tick).toBeGreaterThan(lethalBattle.tick);
  });

  it('[P0-1b] onKeyDown() stays safe on bare Object.create(ExploreScene.prototype) stubs for WASD in battle and Escape in explore', () => {
    installTestEnv('?seed=15301');
    const lethalBattle = makeLethalBattleState(15301);
    const postKillExplore = step(lethalBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(postKillExplore.phase).toBe('explore');

    // WASD in battle with deferred/buffered actions & battleOutroView undefined
    const keyBattleStub = Object.create(ExploreScene.prototype) as Record<string, unknown>;
    keyBattleStub['runState'] = lethalBattle;
    expect(() =>
      (keyBattleStub['onKeyDown'] as (ev: KeyboardEvent) => void)(makeKey('KeyD').event),
    ).not.toThrow();
    expect(keyBattleStub['pendingPostBattleExitMoveDir']).toBeUndefined();

    // Escape in explore with battleOutroView & vfx undefined
    const keyExploreStub = Object.create(ExploreScene.prototype) as Record<string, unknown>;
    keyExploreStub['runState'] = postKillExplore;
    expect(() =>
      (keyExploreStub['onKeyDown'] as (ev: KeyboardEvent) => void)(makeKey('Escape').event),
    ).not.toThrow();
  });

  it('[P0-1c] runUpdateTick() deferred/buffered lethal flush on bare Object.create(ExploreScene.prototype) stubs never dispatches {type:"move",dir:undefined}', () => {
    installTestEnv('?seed=15301');
    const lethalBattle = makeLethalBattleState(15301);
    const postKillExplore = step(lethalBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(postKillExplore.phase).toBe('explore');

    const makeBareUpdateStub = (state: RunState): {
      readonly stub: Record<string, unknown>;
      readonly dispatched: Input[];
    } => {
      const dispatched: Input[] = [];
      const stub = Object.create(ExploreScene.prototype) as Record<string, unknown>;
      stub['runState'] = state;
      stub['currentVm'] = { phase: state.phase, battle: null };
      stub['playerWallBump'] = null;
      stub['shrineBurst'] = null;
      stub['trapBurst'] = null;
      stub['tideSurgeBurst'] = null;
      stub['altarBurst'] = null;
      stub['secretRevealBurst'] = null;
      stub['encounterGlides'] = new Map();
      stub['foeTrailHpByUid'] = new Map();
      stub['foeTrailToneByUid'] = new Map();
      stub['foeTrailHoldRemainingSecByUid'] = new Map();
      stub['battleEntrance'] = {
        isActive: () => false,
        isInputLocked: () => false,
        update: () => false,
        getSnapshot: () => ({
          active: false,
          phase: 'idle',
          inputLocked: false,
          renderScene: 'battle',
          hudAlpha: 1,
          elapsedMs: 0,
        }),
      };
      stub['vfx'] = {
        getActiveEffectCount: () => 0,
        getActiveParticleCount: () => 0,
        update: () => {},
        clear: () => {},
      };
      stub['bossStageDirector'] = { isActive: () => false, update: () => {} };
      stub['pendingBossCeremonies'] = [];
      stub['scratchIdleRedrawArgs'] = {};
      stub['redrawStage'] = vi.fn();
      // Deliberately leave pendingPostBattleExitMoveDir, isPreview, battleOutroView, battleOutroRemainingSec undefined
      stub['dispatch'] = vi.fn((input: Input) => {
        dispatched.push(input);
        if (input.type === 'use_skill' || input.type === 'flee') {
          stub['runState'] = postKillExplore;
          stub['currentVm'] = { phase: 'explore', battle: null };
        }
      });
      return { stub, dispatched };
    };

    const { stub: deferredStub, dispatched: deferredDispatched } = makeBareUpdateStub(lethalBattle);
    deferredStub['battleTurnCadenceRemainingSec'] = 0.01;
    deferredStub['deferredBattleTurnAction'] = { kind: 'skill', skillIndex: 0 };
    expect(() =>
      (deferredStub['runUpdateTick'] as (dtSec: number) => void)(0.05),
    ).not.toThrow();
    expect(deferredDispatched).toHaveLength(1);
    expect(deferredDispatched[0]?.type).toBe('use_skill');
    expect(
      deferredDispatched.some(
        (inp) => inp.type === 'move' && (inp as { dir?: unknown }).dir === undefined,
      ),
    ).toBe(false);

    const { stub: bufferedStub, dispatched: bufferedDispatched } = makeBareUpdateStub(lethalBattle);
    bufferedStub['bufferedBattleEntranceAction'] = { kind: 'flee' };
    expect(() =>
      (bufferedStub['runUpdateTick'] as (dtSec: number) => void)(0.016),
    ).not.toThrow();
    expect(bufferedDispatched).toHaveLength(1);
    expect(bufferedDispatched[0]?.type).toBe('flee');
    expect(
      bufferedDispatched.some(
        (inp) => inp.type === 'move' && (inp as { dir?: unknown }).dir === undefined,
      ),
    ).toBe(false);
  });

  it('[P1-2] canFastFinishBattleOutroForExploreMove & canBufferPostBattleExitMove strictly fail closed on omitted (undefined) and non-boolean (1, "yes", 0, "", null, {}) fields', () => {
    const validOutro = {
      isPreview: false,
      phase: 'explore' as const,
      isRepeat: false,
      isBattleEntranceLocked: false,
      isAnyModalOrPendingChoiceOpen: false,
    };
    expect(canFastFinishBattleOutroForExploreMove(validOutro)).toBe(true);

    const validBuffer = {
      isPreview: false,
      phase: 'battle' as const,
      hasActiveBattle: true,
      isRepeat: false,
      isBattleEntranceLocked: false,
      isAnyModalOrPendingChoiceOpen: false,
      hasQueuedBattleExitAction: true,
    };
    expect(canBufferPostBattleExitMove(validBuffer)).toBe(true);

    const badValues: readonly unknown[] = [undefined, 1, 'yes', 0, '', null, {}];
    const strictFalseFields = [
      'isPreview',
      'isRepeat',
      'isBattleEntranceLocked',
      'isAnyModalOrPendingChoiceOpen',
    ] as const;

    for (const field of strictFalseFields) {
      for (const bad of badValues) {
        const mutatedOutro: Record<string, unknown> = { ...validOutro };
        if (bad === undefined) {
          delete mutatedOutro[field];
        } else {
          mutatedOutro[field] = bad;
        }
        expect(
          canFastFinishBattleOutroForExploreMove(
            mutatedOutro as unknown as Parameters<typeof canFastFinishBattleOutroForExploreMove>[0],
          ),
          `canFastFinishBattleOutroForExploreMove must reject ${field}=${String(bad)}`,
        ).toBe(false);

        const mutatedBuffer: Record<string, unknown> = { ...validBuffer };
        if (bad === undefined) {
          delete mutatedBuffer[field];
        } else {
          mutatedBuffer[field] = bad;
        }
        expect(
          canBufferPostBattleExitMove(
            mutatedBuffer as unknown as Parameters<typeof canBufferPostBattleExitMove>[0],
          ),
          `canBufferPostBattleExitMove must reject ${field}=${String(bad)}`,
        ).toBe(false);
      }
    }
  });

  it('[P1-1] clears pendingPostBattleExitMoveDir across all 5 queued-action lifecycle paths (overwrite by switch/tab, clearDeferredBattleTurnAction, clearBufferedBattleEntranceAction, clearBufferedAndArmBossSkipGuard)', () => {
    installTestEnv('?seed=15302');
    const scene = new ExploreScene() as unknown as ExploreSceneR151Access;

    try {
      const battle3 = makeLethalBattleState(15302, { partyCount: 3 });
      scene.runState = battle3;
      scene.battleEntrance.reset();
      scene.refreshViewModel();

      // 1. Overwriting queued deferred skill with switch via dispatchOrDeferInteractiveBattleAction clears pendingPostBattleExitMoveDir
      scene.battleTurnCadenceRemainingSec = 0.08;
      scene.deferredBattleTurnAction = { kind: 'skill', skillIndex: 0 };
      scene.onKeyDown(makeKey('KeyD').event);
      expect(scene.pendingPostBattleExitMoveDir).toBe('right');
      scene.dispatchOrDeferInteractiveBattleAction({ kind: 'switch', memberIndex: 1 });
      expect(scene.deferredBattleTurnAction).toEqual({ kind: 'switch', memberIndex: 1 });
      expect(scene.pendingPostBattleExitMoveDir).toBeNull();

      // 2. clearDeferredBattleTurnAction(false) and clearDeferredBattleTurnAction(true) both clear pendingPostBattleExitMoveDir
      scene.battleTurnCadenceRemainingSec = 0.08;
      scene.deferredBattleTurnAction = { kind: 'skill', skillIndex: 0 };
      scene.onKeyDown(makeKey('KeyA').event);
      expect(scene.pendingPostBattleExitMoveDir).toBe('left');
      scene.clearDeferredBattleTurnAction(false);
      expect(scene.pendingPostBattleExitMoveDir).toBeNull();

      scene.battleTurnCadenceRemainingSec = 0.08;
      scene.deferredBattleTurnAction = { kind: 'skill', skillIndex: 0 };
      scene.onKeyDown(makeKey('KeyW').event);
      expect(scene.pendingPostBattleExitMoveDir).toBe('up');
      scene.clearDeferredBattleTurnAction(true);
      expect(scene.pendingPostBattleExitMoveDir).toBeNull();

      // 3. Overwriting bufferedBattleEntranceAction with switch or tab clears pendingPostBattleExitMoveDir
      scene.bufferedBattleEntranceAction = { kind: 'flee' };
      scene.onKeyDown(makeKey('KeyS').event);
      expect(scene.pendingPostBattleExitMoveDir).toBe('down');
      scene.bufferBattleEntranceAction({ kind: 'switch', memberIndex: 1 });
      expect(scene.bufferedBattleEntranceAction).toEqual({ kind: 'switch', memberIndex: 1 });
      expect(scene.pendingPostBattleExitMoveDir).toBeNull();

      scene.bufferedBattleEntranceAction = { kind: 'flee' };
      scene.onKeyDown(makeKey('KeyD').event);
      expect(scene.pendingPostBattleExitMoveDir).toBe('right');
      scene.bufferBattleEntranceAction({ kind: 'tab' });
      expect(scene.bufferedBattleEntranceAction).toEqual({ kind: 'tab' });
      expect(scene.pendingPostBattleExitMoveDir).toBeNull();

      // 4. clearBufferedBattleEntranceAction() clears pendingPostBattleExitMoveDir
      scene.bufferedBattleEntranceAction = { kind: 'flee' };
      scene.onKeyDown(makeKey('KeyD').event);
      expect(scene.pendingPostBattleExitMoveDir).toBe('right');
      scene.clearBufferedBattleEntranceAction();
      expect(scene.pendingPostBattleExitMoveDir).toBeNull();

      // 5. clearBufferedAndArmBossSkipGuard() clears pendingPostBattleExitMoveDir
      scene.bufferedBattleEntranceAction = { kind: 'flee' };
      scene.onKeyDown(makeKey('KeyD').event);
      expect(scene.pendingPostBattleExitMoveDir).toBe('right');
      scene.clearBufferedAndArmBossSkipGuard();
      expect(scene.pendingPostBattleExitMoveDir).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('[P2-1] clears stale heldMoveDirs during active battle outro and locked battleEntrance so they never survive outro expiry and auto-walk', () => {
    installTestEnv('?seed=15303');
    const scene = new ExploreScene() as unknown as ExploreSceneR151Access;

    try {
      // 1. Stale heldMoveDirs present during active battle outro must be cleared immediately and NOT auto-walk after outro expires
      const lethalBattle = makeLethalBattleState(15303);
      scene.runState = lethalBattle;
      scene.battleEntrance.reset();
      scene.refreshViewModel();
      scene.dispatch({ type: 'use_skill', skillIndex: 0 });
      expect(scene.runState!.phase).toBe('explore');
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.5);

      const dir = findWalkableDirection(scene.runState!);
      const posAtKill = { ...scene.runState!.dungeon.playerPos };
      const tickAtKill = scene.runState!.tick;

      scene.heldMoveDirs.push({ code: DIR_TO_CODES[dir][0], dir });
      scene.heldMoveCooldownSec = 0;

      // Single tick while outro is active clears stale heldMoveDirs immediately
      scene.update(1016, 16.67);
      expect(scene.heldMoveDirs.length).toBe(0);
      expect(scene.runState!.tick).toBe(tickAtKill);
      expect(scene.runState!.dungeon.playerPos).toEqual(posAtKill);

      // Tick past full outro expiry (~1.2s in 50ms steps) -> zero auto-walk after outro completes
      for (let i = 1; i <= 30; i += 1) {
        scene.update(1016 + i * 50, 50);
      }
      expect(scene.battleOutroRemainingSec).toBe(0);
      expect(scene.battleOutroView).toBeNull();
      expect(scene.runState!.tick).toBe(tickAtKill);
      expect(scene.runState!.dungeon.playerPos).toEqual(posAtKill);

      // 2. Stale heldMoveDirs present during locked battleEntrance is also cleared by update()
      const { preState, triggerDir } = findEncounterApproach(15303);
      scene.runState = preState;
      scene.refreshViewModel();
      scene.dispatch({ type: 'move', dir: triggerDir });
      expect(scene.runState!.phase).toBe('battle');
      expect(scene.battleEntrance.isInputLocked()).toBe(true);

      scene.heldMoveDirs.push({ code: 'KeyD', dir: 'right' });
      scene.heldMoveCooldownSec = 0;
      scene.update(5016, 16.67);
      expect(scene.heldMoveDirs.length).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});
