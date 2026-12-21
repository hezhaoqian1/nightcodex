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
import type { BattleEntranceDirector } from '../src/render/battleEntrance';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  BATTLE_OUTRO_CONFIRM_GUARD_REDUCED_SEC,
  BATTLE_OUTRO_CONFIRM_GUARD_SEC,
  advanceBattleOutroElapsedSec,
  canFastFinishBattleOutroForExploreConfirm,
  canFastFinishBattleOutroForPointerClick,
  computeBaseBattleOutroDurationSec,
  computeCalmBattleOutroClampSec,
  hasUsableExploreInteractTargetAtPlayer,
  resolveBattleOutroKeyDecision,
  resolveBattleOutroKeyPress,
  resolveExploreConfirmOutroAction,
  resolveExploreInteractKey,
  shouldPreserveBossVictoryOnOutroDismiss,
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

interface ExploreSceneR166Access {
  runState: RunState | null;
  currentVm: UiViewModel;
  isPreview: boolean;
  baseCampOpen: boolean;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  battleEntrance: BattleEntranceDirector;
  battleOutroView: BattleView | null;
  battleOutroRemainingSec: number;
  battleOutroElapsedSec: number;
  boundOutroUnitIds: Set<string>;
  battleTurnCadenceRemainingSec: number;
  deferredBattleTurnAction: unknown;
  bufferedBattleEntranceAction: unknown;
  pendingPostBattleExitMoveDir: Direction | 'interact' | null;
  pendingBossCeremonies: Array<{
    readonly isVictoryCeremony?: boolean;
    remainingSec: number;
    run: () => void;
  }>;
  audio: { stopAllSfx?: () => void } | null;
  bossStageDirector: { reset: () => void; isActive: () => boolean };
  game: { canvas: unknown };
  codexModal: { isOpen(): boolean } | null;
  chronicleModal: { isOpen(): boolean } | null;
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
  handleStagePointerDown(pointer: unknown): void;
  update(time: number, delta: number): void;
  runUpdateTick(dtSec: number): void;
  refreshViewModel(): void;
  canInteractWithExploreStage(): boolean;
  handleWindowBlur(ev?: Event): void;
  clearBufferedBattleEntranceAction(): void;
  clearBufferedAndArmBossSkipGuard(): void;
  clearDeferredBattleTurnAction(resetCadence?: boolean): void;
  bufferBattleEntranceAction(action: unknown): void;
  dispatchOrDeferInteractiveBattleAction(action: unknown): void;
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

function installTestEnv(search = '?seed=16601'): InstalledTestEnv {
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
  const { width, height, tiles, encounters } = run.dungeon;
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
  throw new Error(`Could not position adjacent to encounter at (${targetEnc.pos.x},${targetEnc.pos.y})`);
}

function makeLethalBattleState(
  seed: number,
  opts?: {
    readonly partyCount?: number;
    readonly withBattleReward?: boolean;
    readonly onStairs?: boolean;
  },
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
  let dungeon = battleBase.dungeon;
  if (opts?.onStairs === true) {
    dungeon = {
      ...dungeon,
      playerPos: { ...dungeon.stairsPos },
      stairsUnlocked: true,
    };
  }
  return {
    ...battleBase,
    dungeon,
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

function advanceMs(scene: ExploreSceneR166Access, totalMs: number, startTimeMs = 1000): number {
  let remaining = totalMs;
  let now = startTimeMs;
  while (remaining > 0) {
    const stepMs = Math.min(50, remaining);
    now += stepMs;
    scene.update(now, stepMs);
    remaining -= stepMs;
  }
  return now;
}

// =============================================================================
// 1. Pure Helper Contract & Red-Team Hardening Tests (exploreSceneHelpers.ts)
// =============================================================================

describe('[R166-Play-OutroFeel] Pure battle-outro snappiness helpers', () => {
  it('exports bounded impact-confirmation guard constants (0 < reduced < full <= 0.24)', () => {
    expect(BATTLE_OUTRO_CONFIRM_GUARD_SEC).toBeCloseTo(0.22, 6);
    expect(BATTLE_OUTRO_CONFIRM_GUARD_REDUCED_SEC).toBeCloseTo(0.14, 6);
    expect(BATTLE_OUTRO_CONFIRM_GUARD_REDUCED_SEC).toBeGreaterThan(0);
    expect(BATTLE_OUTRO_CONFIRM_GUARD_REDUCED_SEC).toBeLessThan(BATTLE_OUTRO_CONFIRM_GUARD_SEC);
    expect(BATTLE_OUTRO_CONFIRM_GUARD_SEC).toBeLessThanOrEqual(0.24);
  });

  it('resolveExploreConfirmOutroAction & resolveExploreInteractKey handle canonical codes, empty-code fallbacks, and fail closed on battle-only/hostile keys', () => {
    expect(resolveExploreConfirmOutroAction('Space')).toBe('dismiss');
    expect(resolveExploreConfirmOutroAction('Enter')).toBe('interact');
    expect(resolveExploreConfirmOutroAction('NumpadEnter')).toBe('interact');
    expect(resolveExploreConfirmOutroAction('', ' ')).toBe('dismiss');
    expect(resolveExploreConfirmOutroAction(undefined, 'Enter')).toBe('interact');
    expect(resolveExploreConfirmOutroAction(null, ' ')).toBe('dismiss');

    // Mismatched non-empty code must NOT fall back to key
    expect(resolveExploreConfirmOutroAction('KeyJ', ' ')).toBeNull();
    expect(resolveExploreConfirmOutroAction('KeyW', 'Enter')).toBeNull();
    expect(resolveExploreConfirmOutroAction('KeyE', 'Enter')).toBeNull();
    for (const battleOnly of [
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
      'KeyI',
      '__proto__',
      'constructor',
      'toString',
    ]) {
      expect(resolveExploreConfirmOutroAction(battleOnly), `${battleOnly} -> null`).toBeNull();
    }
    expect(resolveExploreConfirmOutroAction(null, null)).toBeNull();
    expect(resolveExploreConfirmOutroAction({}, {})).toBeNull();

    // resolveExploreInteractKey
    expect(resolveExploreInteractKey('KeyE')).toBe(true);
    expect(resolveExploreInteractKey('', 'e')).toBe(true);
    expect(resolveExploreInteractKey('', 'E')).toBe(true);
    expect(resolveExploreInteractKey(undefined, 'e')).toBe(true);
    expect(resolveExploreInteractKey(null, 'E')).toBe(true);
    expect(resolveExploreInteractKey('KeyJ', 'e')).toBe(false);
    expect(resolveExploreInteractKey('Enter', 'e')).toBe(false);
    expect(resolveExploreInteractKey('Space', ' ')).toBe(false);
    expect(resolveExploreInteractKey('__proto__', 'e')).toBe(false);
    expect(resolveExploreInteractKey('', '__proto__')).toBe(false);
    expect(resolveExploreInteractKey(null, null)).toBe(false);
  });

  it('canFastFinishBattleOutroForExploreConfirm enforces impact guard beat, battle-only blocking, strict booleans, throwing getters & revoked Proxy fail-closed', () => {
    const baseCtx = {
      isPreview: false,
      phase: 'explore' as const,
      isRepeat: false,
      isBattleEntranceLocked: false,
      isAnyModalOrPendingChoiceOpen: false,
      hasActiveBattleOutro: true,
      outroElapsedSec: BATTLE_OUTRO_CONFIRM_GUARD_SEC,
      reducedMotion: false,
      code: 'Enter',
      key: 'Enter',
      hasUsableInteractTarget: true,
    };

    // Unlocks crisply at >= 0.22s full / >= 0.14s reduced:
    // - Enter/NumpadEnter -> 'interact' ONLY when hasUsableInteractTarget === true, else 'dismiss'
    // - Space -> ALWAYS 'dismiss' (never 'wait' or 'interact')
    expect(canFastFinishBattleOutroForExploreConfirm(baseCtx)).toBe('interact');
    expect(
      canFastFinishBattleOutroForExploreConfirm({ ...baseCtx, code: 'NumpadEnter', key: 'Enter' }),
    ).toBe('interact');
    expect(
      canFastFinishBattleOutroForExploreConfirm({ ...baseCtx, hasUsableInteractTarget: false }),
    ).toBe('dismiss');
    expect(
      canFastFinishBattleOutroForExploreConfirm({ ...baseCtx, hasUsableInteractTarget: undefined }),
    ).toBe('dismiss');
    expect(
      canFastFinishBattleOutroForExploreConfirm({
        ...baseCtx,
        code: 'NumpadEnter',
        key: 'Enter',
        hasUsableInteractTarget: false,
      }),
    ).toBe('dismiss');
    expect(
      canFastFinishBattleOutroForExploreConfirm({ ...baseCtx, code: 'Space', key: ' ' }),
    ).toBe('dismiss');
    expect(
      canFastFinishBattleOutroForExploreConfirm({ ...baseCtx, code: '', key: ' ' }),
    ).toBe('dismiss');
    expect(
      canFastFinishBattleOutroForExploreConfirm({
        ...baseCtx,
        code: 'Space',
        key: ' ',
        hasUsableInteractTarget: false,
      }),
    ).toBe('dismiss');
    expect(
      canFastFinishBattleOutroForExploreConfirm({
        ...baseCtx,
        reducedMotion: true,
        outroElapsedSec: BATTLE_OUTRO_CONFIRM_GUARD_REDUCED_SEC,
      }),
    ).toBe('interact');
    expect(
      canFastFinishBattleOutroForExploreConfirm({
        ...baseCtx,
        reducedMotion: true,
        outroElapsedSec: BATTLE_OUTRO_CONFIRM_GUARD_REDUCED_SEC,
        hasUsableInteractTarget: false,
      }),
    ).toBe('dismiss');

    // Strictly blocked BEFORE impact beat elapses
    for (const earlyFull of [0, 0.05, 0.14, 0.219]) {
      expect(
        canFastFinishBattleOutroForExploreConfirm({ ...baseCtx, outroElapsedSec: earlyFull }),
        `full elapsed=${earlyFull} must stay blocked`,
      ).toBeNull();
    }
    for (const earlyReduced of [0, 0.05, 0.139]) {
      expect(
        canFastFinishBattleOutroForExploreConfirm({
          ...baseCtx,
          reducedMotion: true,
          outroElapsedSec: earlyReduced,
        }),
        `reduced elapsed=${earlyReduced} must stay blocked`,
      ).toBeNull();
    }

    // Battle-only keys remain blocked even well after impact beat
    for (const battleKey of [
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
      'KeyI',
    ]) {
      expect(
        canFastFinishBattleOutroForExploreConfirm({
          ...baseCtx,
          outroElapsedSec: 0.6,
          code: battleKey,
          key: battleKey,
        }),
      ).toBeNull();
    }

    // Non-finite / negative elapsed timers fail closed
    for (const badElapsed of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -0.5, '0.5']) {
      expect(
        canFastFinishBattleOutroForExploreConfirm({
          ...baseCtx,
          outroElapsedSec: badElapsed as unknown as number,
        }),
      ).toBeNull();
    }

    // Non-boolean coerced fields & wrong phase fail closed
    const badValues: readonly unknown[] = [undefined, 1, 'yes', 0, '', null, {}];
    for (const field of [
      'isPreview',
      'isRepeat',
      'isBattleEntranceLocked',
      'isAnyModalOrPendingChoiceOpen',
      'hasActiveBattleOutro',
      'reducedMotion',
    ] as const) {
      for (const bad of badValues) {
        const mutated: Record<string, unknown> = { ...baseCtx, [field]: bad };
        if (bad === undefined) delete mutated[field];
        expect(
          canFastFinishBattleOutroForExploreConfirm(
            mutated as unknown as Parameters<typeof canFastFinishBattleOutroForExploreConfirm>[0],
          ),
          `confirm guard must reject ${field}=${String(bad)}`,
        ).toBeNull();
      }
    }
    // Hostile non-boolean hasUsableInteractTarget must fail closed (never coerce truthy to 'interact')
    for (const badInteractFlag of [1, 'yes', 0, '', null, {}]) {
      expect(
        canFastFinishBattleOutroForExploreConfirm({
          ...baseCtx,
          hasUsableInteractTarget: badInteractFlag as unknown as boolean,
        }),
        `confirm guard must reject hasUsableInteractTarget=${String(badInteractFlag)}`,
      ).toBeNull();
    }
    const throwingInteractCtx = {
      ...baseCtx,
      get hasUsableInteractTarget(): boolean {
        throw new Error('boom interact');
      },
    };
    expect(canFastFinishBattleOutroForExploreConfirm(throwingInteractCtx)).toBeNull();
    expect(canFastFinishBattleOutroForExploreConfirm({ ...baseCtx, phase: 'battle' })).toBeNull();
    expect(canFastFinishBattleOutroForExploreConfirm({ ...baseCtx, phase: 'victory' })).toBeNull();
    expect(canFastFinishBattleOutroForExploreConfirm({ ...baseCtx, phase: 'gameover' })).toBeNull();

    // Throwing getter & revoked Proxy fail closed
    const hostile = Object.defineProperty({}, 'phase', {
      get() {
        throw new Error('hostile');
      },
    }) as unknown as Parameters<typeof canFastFinishBattleOutroForExploreConfirm>[0];
    expect(canFastFinishBattleOutroForExploreConfirm(hostile)).toBeNull();

    const rev = Proxy.revocable(baseCtx, {});
    rev.revoke();
    expect(canFastFinishBattleOutroForExploreConfirm(rev.proxy)).toBeNull();
  });

  it('canFastFinishBattleOutroForPointerClick enforces strict fail-closed guards including non-booleans, throwing getters & revoked Proxy', () => {
    const valid = {
      isPreview: false,
      phase: 'explore' as const,
      hasActiveBattleOutro: true,
      isBattleEntranceLocked: false,
      isAnyModalOrPendingChoiceOpen: false,
    };
    expect(canFastFinishBattleOutroForPointerClick(valid)).toBe(true);
    expect(canFastFinishBattleOutroForPointerClick({ ...valid, isPreview: true })).toBe(false);
    expect(canFastFinishBattleOutroForPointerClick({ ...valid, phase: 'battle' })).toBe(false);
    expect(canFastFinishBattleOutroForPointerClick({ ...valid, phase: 'victory' })).toBe(false);
    expect(canFastFinishBattleOutroForPointerClick({ ...valid, hasActiveBattleOutro: false })).toBe(false);
    expect(canFastFinishBattleOutroForPointerClick({ ...valid, isBattleEntranceLocked: true })).toBe(false);
    expect(canFastFinishBattleOutroForPointerClick({ ...valid, isAnyModalOrPendingChoiceOpen: true })).toBe(
      false,
    );

    const badValues: readonly unknown[] = [undefined, 1, 'yes', 0, '', null, {}];
    for (const field of [
      'isPreview',
      'hasActiveBattleOutro',
      'isBattleEntranceLocked',
      'isAnyModalOrPendingChoiceOpen',
    ] as const) {
      for (const bad of badValues) {
        const mutated: Record<string, unknown> = { ...valid, [field]: bad };
        if (bad === undefined) delete mutated[field];
        expect(
          canFastFinishBattleOutroForPointerClick(
            mutated as unknown as Parameters<typeof canFastFinishBattleOutroForPointerClick>[0],
          ),
          `pointer guard must reject ${field}=${String(bad)}`,
        ).toBe(false);
      }
    }

    const rev = Proxy.revocable(valid, {});
    rev.revoke();
    expect(canFastFinishBattleOutroForPointerClick(rev.proxy)).toBe(false);
  });

  it('[R169-Play-Core-1] hasUsableExploreInteractTargetAtPlayer distinguishes usable landmarks from empty/spent/locked tiles and fails closed on hostile/revoked inputs', () => {
    const baseRun = createRun(16901, {
      starterParty: [{ speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
      sanctuaryMode: true,
      vaultMode: true,
      altarMode: true,
      eliteTrialMode: true,
      secretRoomMode: true,
      floorThemeMode: true,
    });
    const px = 4;
    const py = 4;
    const emptyDungeon = {
      ...baseRun.dungeon,
      playerPos: { x: px, y: py },
      stairsPos: { x: 1, y: 1 },
      stairsUnlocked: true,
      shrines: [],
      sanctuaries: [],
      vaults: [],
      altars: [],
      eliteTrials: [],
      secretRooms: [],
    };
    const emptyState: RunState = {
      ...baseRun,
      phase: 'explore',
      battle: null,
      dungeon: emptyDungeon,
      floorTheme: undefined,
    };

    // Empty ground -> false
    expect(hasUsableExploreInteractTargetAtPlayer(emptyState)).toBe(false);

    // Unlocked stairs -> true; locked stairs -> false (even if shrine shares tile, sim short-circuits on stairs)
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        dungeon: { ...emptyDungeon, stairsPos: { x: px, y: py }, stairsUnlocked: true },
      }),
    ).toBe(true);
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        dungeon: {
          ...emptyDungeon,
          stairsPos: { x: px, y: py },
          stairsUnlocked: false,
          shrines: [{ id: 'sh_1', pos: { x: px, y: py }, claimed: false }],
        },
      }),
    ).toBe(false);

    // Shrine: unclaimed -> true, claimed -> false
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        dungeon: { ...emptyDungeon, shrines: [{ id: 'sh_1', pos: { x: px, y: py }, claimed: false }] },
      }),
    ).toBe(true);
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        dungeon: { ...emptyDungeon, shrines: [{ id: 'sh_1', pos: { x: px, y: py }, claimed: true }] },
      }),
    ).toBe(false);

    // Sanctuary / Vault / Altar / EliteTrial: usable only when mode enabled AND unspent
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        sanctuaryMode: true,
        dungeon: { ...emptyDungeon, sanctuaries: [{ id: 'sc_1', pos: { x: px, y: py }, used: false }] },
      }),
    ).toBe(true);
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        sanctuaryMode: false,
        dungeon: { ...emptyDungeon, sanctuaries: [{ id: 'sc_1', pos: { x: px, y: py }, used: false }] },
      }),
    ).toBe(false);
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        sanctuaryMode: true,
        dungeon: { ...emptyDungeon, sanctuaries: [{ id: 'sc_1', pos: { x: px, y: py }, used: true }] },
      }),
    ).toBe(false);

    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        vaultMode: true,
        dungeon: { ...emptyDungeon, vaults: [{ id: 'v_1', pos: { x: px, y: py }, opened: false, alertRadius: 4 }] },
      }),
    ).toBe(true);
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        vaultMode: true,
        dungeon: { ...emptyDungeon, vaults: [{ id: 'v_1', pos: { x: px, y: py }, opened: true, alertRadius: 4 }] },
      }),
    ).toBe(false);

    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        altarMode: true,
        dungeon: {
          ...emptyDungeon,
          altars: [{ id: 'al_1', pos: { x: px, y: py }, kind: 'vitality_pact', used: false, hpCostPct: 20 }],
        },
      }),
    ).toBe(true);
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        altarMode: true,
        dungeon: {
          ...emptyDungeon,
          altars: [{ id: 'al_1', pos: { x: px, y: py }, kind: 'vitality_pact', used: true, hpCostPct: 20 }],
        },
      }),
    ).toBe(false);

    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        eliteTrialMode: true,
        dungeon: {
          ...emptyDungeon,
          eliteTrials: [
            {
              id: 'et_1',
              pos: { x: px, y: py },
              kind: 'iron_gauntlet',
              rewardKind: 'rare_relic',
              resolved: false,
            },
          ],
        },
      }),
    ).toBe(true);
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        eliteTrialMode: true,
        dungeon: {
          ...emptyDungeon,
          eliteTrials: [
            {
              id: 'et_1',
              pos: { x: px, y: py },
              kind: 'iron_gauntlet',
              rewardKind: 'rare_relic',
              resolved: true,
            },
          ],
        },
      }),
    ).toBe(false);

    // Secret room: revealed & unclaimed interior -> true; claimed -> false; adjacent unrevealed wall -> true
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        secretRoomMode: true,
        dungeon: {
          ...emptyDungeon,
          secretRooms: [
            {
              id: 'sr_1',
              crackedWallPos: { x: px + 1, y: py },
              pos: { x: px, y: py },
              chamberTiles: [{ x: px, y: py }],
              kind: 'relic_cache',
              revealed: true,
              claimed: false,
            },
          ],
        },
      }),
    ).toBe(true);
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        secretRoomMode: true,
        dungeon: {
          ...emptyDungeon,
          secretRooms: [
            {
              id: 'sr_1',
              crackedWallPos: { x: px + 1, y: py },
              pos: { x: px, y: py },
              chamberTiles: [{ x: px, y: py }],
              kind: 'relic_cache',
              revealed: true,
              claimed: true,
            },
          ],
        },
      }),
    ).toBe(false);
    const wallTiles = [...emptyDungeon.tiles];
    wallTiles[py * emptyDungeon.width + (px + 1)] = 'wall';
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        secretRoomMode: true,
        dungeon: {
          ...emptyDungeon,
          tiles: wallTiles,
          secretRooms: [
            {
              id: 'sr_2',
              crackedWallPos: { x: px + 1, y: py },
              pos: { x: px + 2, y: py },
              chamberTiles: [{ x: px + 2, y: py }],
              kind: 'relic_cache',
              revealed: false,
              claimed: false,
            },
          ],
        },
      }),
    ).toBe(true);

    // Floor theme: 1F dim hearth -> true, kindled -> false; 2F unlit brazier -> true, lit -> false
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'standard_lantern',
          turn: 1,
          courtyardHearths: [{ id: 'h_1', pos: { x: px, y: py }, state: 'dim' }],
        } as unknown as RunState['floorTheme'],
      }),
    ).toBe(true);
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'standard_lantern',
          turn: 1,
          courtyardHearths: [{ id: 'h_1', pos: { x: px, y: py }, state: 'kindled' }],
        } as unknown as RunState['floorTheme'],
      }),
    ).toBe(false);
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'stele_mist',
          turn: 1,
          steleBraziers: [{ id: 'b_1', pos: { x: px, y: py }, state: 'unlit' }],
        } as unknown as RunState['floorTheme'],
      }),
    ).toBe(true);
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'stele_mist',
          turn: 1,
          steleBraziers: [{ id: 'b_1', pos: { x: px, y: py }, state: 'lit' }],
        } as unknown as RunState['floorTheme'],
      }),
    ).toBe(false);

    // Pending offer / wrong phase / active battle -> false
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        pendingShrineOffer: { shrineId: 'sh_1', relicIds: [CONTENT_PACK.relics[0]!.id] },
        dungeon: { ...emptyDungeon, stairsPos: { x: px, y: py }, stairsUnlocked: true },
      }),
    ).toBe(false);
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        phase: 'battle',
        dungeon: { ...emptyDungeon, stairsPos: { x: px, y: py }, stairsUnlocked: true },
      }),
    ).toBe(false);

    // Hostile / null / revoked Proxy / throwing getter / sparse array -> fail closed (false), zero throws
    expect(hasUsableExploreInteractTargetAtPlayer(null)).toBe(false);
    expect(hasUsableExploreInteractTargetAtPlayer(undefined)).toBe(false);
    expect(hasUsableExploreInteractTargetAtPlayer([] as unknown as RunState)).toBe(false);
    const revState = Proxy.revocable(emptyState, {});
    revState.revoke();
    expect(() => hasUsableExploreInteractTargetAtPlayer(revState.proxy)).not.toThrow();
    expect(hasUsableExploreInteractTargetAtPlayer(revState.proxy)).toBe(false);
    const throwingDungeonState = {
      ...emptyState,
      get dungeon() {
        throw new Error('boom dungeon');
      },
    } as unknown as RunState;
    expect(hasUsableExploreInteractTargetAtPlayer(throwingDungeonState)).toBe(false);
    const throwingStairsState = {
      ...emptyState,
      dungeon: {
        ...emptyDungeon,
        get stairsPos() {
          throw new Error('boom stairs');
        },
        shrines: [{ id: 'sh_1', pos: { x: px, y: py }, claimed: false }],
      },
    } as unknown as RunState;
    expect(hasUsableExploreInteractTargetAtPlayer(throwingStairsState)).toBe(false);
    const sparseShrines = new Array(10_000_000);
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        dungeon: { ...emptyDungeon, shrines: sparseShrines },
      }),
    ).toBe(false);
  });
});

// =============================================================================
// 2. End-to-End ExploreScene Battle-Victory Outro Snappiness & Feel Tests
// =============================================================================

describe('[R166-Play-OutroFeel] ExploreScene victory outro early-dismiss & input feel', () => {
  it('blocks Space/Enter/NumpadEnter during the 220ms (140ms reduced) killing-blow anti-bleed beat, then cleanly dismisses in place (0 ticks, whisper preserved) on Space or empty/spent Enter while allowing Enter on usable landmarks and keeping battle-only keys & repeats strictly blocked', () => {
    installTestEnv('?seed=16602');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR166Access;

    try {
      scene.create();
      const baseLethal3 = makeLethalBattleState(16602, { partyCount: 3 });
      // Ensure player tile is empty explore ground (not accidentally overlapping a landmark)
      const lethal3: RunState = {
        ...baseLethal3,
        dungeon: {
          ...baseLethal3.dungeon,
          shrines: [],
          sanctuaries: [],
          vaults: [],
          altars: [],
          eliteTrials: [],
          secretRooms: [],
          stairsPos: { x: 0, y: 0 },
        },
        floorTheme: undefined,
      };

      // Part A: Full motion on empty ground — blocked at 0ms & 150ms, unlocked at 250ms (>= 220ms)
      // Space / Enter / NumpadEnter / empty-code ALL dismiss IN PLACE (0 ticks, 0 dispatch, whisper preserved!)
      const confirmCases: ReadonlyArray<{
        readonly label: string;
        readonly makeEv: () => ReturnType<typeof makeKey>;
        readonly postDismissNormalAction: 'wait' | 'interact';
      }> = [
        { label: 'Space -> dismiss in place', makeEv: () => makeKey('Space', { key: ' ' }), postDismissNormalAction: 'wait' },
        { label: 'empty-code Space -> dismiss in place', makeEv: () => makeKey('', { key: ' ' }), postDismissNormalAction: 'wait' },
        { label: 'Enter (empty tile) -> dismiss in place', makeEv: () => makeKey('Enter', { key: 'Enter' }), postDismissNormalAction: 'interact' },
        { label: 'NumpadEnter (empty tile) -> dismiss in place', makeEv: () => makeKey('NumpadEnter', { key: 'Enter' }), postDismissNormalAction: 'interact' },
        { label: 'empty-code Enter (empty tile) -> dismiss in place', makeEv: () => makeKey('', { key: 'Enter' }), postDismissNormalAction: 'interact' },
      ];

      for (const tc of confirmCases) {
        scene.reducedMotion = false;
        scene.reducedStimulus = false;
        scene.runState = lethal3;
        scene.refreshViewModel();
        scene.dispatch({ type: 'use_skill', skillIndex: 0 });

        expect(scene.runState!.phase).toBe('explore');
        expect(scene.battleOutroRemainingSec).toBeCloseTo(0.74, 4);
        expect(scene.battleOutroElapsedSec).toBe(0);
        const tickAtKill = scene.runState!.tick;
        const hashAtKill = stateHash(scene.runState!);
        const whisperAtKill = scene.currentVm.latestEventLine ?? '';
        expect(whisperAtKill.length, `${tc.label} has victory whisper`).toBeGreaterThan(0);

        // 1. At 0ms and 150ms (< 220ms): confirm key MUST stay blocked (anti-bleed)
        const early0 = tc.makeEv();
        scene.onKeyDown(early0.event);
        expect(early0.isDefaultPrevented(), `${tc.label} @0ms preventDefault`).toBe(true);
        expect(scene.battleOutroRemainingSec, `${tc.label} @0ms preserves outro`).toBeGreaterThan(0.5);
        expect(scene.runState!.tick).toBe(tickAtKill);

        const t150 = advanceMs(scene, 150, 1000);
        expect(scene.battleOutroElapsedSec).toBeCloseTo(0.15, 4);
        const early150 = tc.makeEv();
        scene.onKeyDown(early150.event);
        expect(early150.isDefaultPrevented(), `${tc.label} @150ms preventDefault`).toBe(true);
        expect(scene.battleOutroRemainingSec, `${tc.label} @150ms preserves outro`).toBeGreaterThan(0.5);
        expect(scene.runState!.tick).toBe(tickAtKill);

        // 2. Advance +100ms -> elapsed = 250ms (>= 220ms):
        advanceMs(scene, 100, t150);
        expect(scene.battleOutroElapsedSec).toBeCloseTo(0.25, 4);
        expect(scene.battleOutroRemainingSec).toBeCloseTo(0.49, 4);

        // Repeat confirm key MUST STILL stay blocked even after 250ms
        const rep = makeKey(tc.makeEv().event.code, {
          key: tc.makeEv().event.key,
          repeat: true,
        });
        scene.onKeyDown(rep.event);
        expect(scene.battleOutroRemainingSec, `${tc.label} repeat stays blocked`).toBeGreaterThan(0.4);
        expect(scene.runState!.tick).toBe(tickAtKill);

        // Battle-only keys MUST STILL stay blocked even after 250ms
        for (const battleCode of [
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
          'KeyI',
        ]) {
          scene.onKeyDown(makeKey(battleCode).event);
          expect(scene.battleOutroRemainingSec, `${battleCode} stays blocked @250ms`).toBeGreaterThan(0.4);
          expect(scene.runState!.party.activeIndex).toBe(0);
          expect(scene.runState!.tick).toBe(tickAtKill);
        }

        // Fresh confirm key at 250ms cleanly dismisses outro IN PLACE:
        // 0 ticks consumed, 0 dispatch, victory whisper preserved, boss victory ceremony flushed, minimap restored!
        let victoryFlushed = false;
        scene.pendingBossCeremonies.push({
          isVictoryCeremony: true,
          remainingSec: 0.4,
          run: () => {
            victoryFlushed = true;
          },
        });
        const minimapPanel = uiContainer.findByClass('nc-minimap-panel');
        const whisperBar = uiContainer.findByClass('nc-whisper-bar');
        expect(minimapPanel?.hidden).toBe(true);

        const dispatchSpy = vi.spyOn(scene, 'dispatch');
        const fresh = tc.makeEv();
        scene.onKeyDown(fresh.event);
        expect(fresh.isDefaultPrevented(), `${tc.label} @250ms preventDefault`).toBe(true);
        expect(dispatchSpy, `${tc.label} does NOT dispatch wait/interact during outro`).not.toHaveBeenCalled();
        dispatchSpy.mockRestore();
        expect(scene.battleOutroRemainingSec, `${tc.label} @250ms clears outro`).toBe(0);
        expect(scene.battleOutroElapsedSec, `${tc.label} @250ms resets elapsed`).toBe(0);
        expect(scene.battleOutroView, `${tc.label} @250ms clears outroView`).toBeNull();
        expect(victoryFlushed, `${tc.label} @250ms flushes victory ceremony`).toBe(true);
        expect(scene.canInteractWithExploreStage()).toBe(true);
        expect(minimapPanel?.hidden).toBe(false);
        expect(scene.runState!.tick, `${tc.label} consumes 0 explore ticks`).toBe(tickAtKill);
        expect(stateHash(scene.runState!), `${tc.label} preserves exact stateHash`).toBe(hashAtKill);
        expect(scene.currentVm.latestEventLine, `${tc.label} preserves victory whisper`).toBe(whisperAtKill);
        expect(scene.currentVm.latestEventLine ?? '', `${tc.label} no wait overwrite`).not.toContain('原地敛息等待');
        expect(scene.currentVm.latestEventLine ?? '', `${tc.label} no empty-interact overwrite`).not.toContain('无可交互地标');
        if (whisperBar) {
          expect(whisperBar.textContent, `${tc.label} DOM whisper bar preserved`).toBe(whisperAtKill);
        }

        // Subsequent press AFTER outro dismissed behaves normally in explore (Space -> wait, Enter -> interact)
        if (fresh.event.code.length > 0) {
          const postSpy = vi.spyOn(scene, 'dispatch');
          const afterEv = tc.makeEv();
          scene.onKeyDown(afterEv.event);
          expect(postSpy, `${tc.label} normal explore after dismiss`).toHaveBeenCalledWith(
            { type: tc.postDismissNormalAction },
            false,
          );
          postSpy.mockRestore();
          expect(scene.runState!.tick).toBe(tickAtKill + 1);
        }
      }

      // Part B: Standing on usable landmark (unlocked stairs / unclaimed shrine) vs spent landmark:
      // - Enter/NumpadEnter at 0ms does NOT descend/interact
      // - Enter/NumpadEnter at 250ms fast-finishes outro AND descends/interacts
      // - Space at 250ms even on unlocked stairs STILL dismisses in place (0 ticks, does NOT descend or wait!)
      // - Enter at 250ms on claimed (spent) shrine dismisses in place (0 ticks, whisper preserved!)
      {
        const lethalOnStairs = makeLethalBattleState(16602, { onStairs: true });
        scene.reducedMotion = false;
        scene.runState = lethalOnStairs;
        scene.refreshViewModel();
        scene.dispatch({ type: 'use_skill', skillIndex: 0 });
        const floorAtKill = scene.runState!.floor;

        scene.onKeyDown(makeKey('Enter', { key: 'Enter' }).event);
        expect(scene.runState!.floor).toBe(floorAtKill);
        expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.5);

        advanceMs(scene, 250, 2000);
        scene.onKeyDown(makeKey('Enter', { key: 'Enter' }).event);
        expect(scene.battleOutroRemainingSec).toBe(0);
        expect(scene.runState!.floor).toBe(floorAtKill + 1);

        // Space on unlocked stairs after 250ms dismisses in place WITHOUT descending or waiting
        scene.runState = lethalOnStairs;
        scene.refreshViewModel();
        scene.dispatch({ type: 'use_skill', skillIndex: 0 });
        const tickOnStairs = scene.runState!.tick;
        const floorOnStairs = scene.runState!.floor;
        const whisperOnStairs = scene.currentVm.latestEventLine ?? '';
        advanceMs(scene, 250, 2500);
        scene.onKeyDown(makeKey('Space', { key: ' ' }).event);
        expect(scene.battleOutroRemainingSec).toBe(0);
        expect(scene.runState!.floor).toBe(floorOnStairs);
        expect(scene.runState!.tick).toBe(tickOnStairs);
        expect(scene.currentVm.latestEventLine).toBe(whisperOnStairs);

        // Unclaimed shrine: Enter at 250ms activates shrine; claimed (spent) shrine: Enter dismisses in place
        const px = lethal3.dungeon.playerPos.x;
        const py = lethal3.dungeon.playerPos.y;
        const lethalOnUnclaimedShrine: RunState = {
          ...lethal3,
          shrineChoiceMode: true,
          dungeon: {
            ...lethal3.dungeon,
            shrines: [{ id: 'sh_r169', pos: { x: px, y: py }, claimed: false }],
          },
        };
        scene.runState = lethalOnUnclaimedShrine;
        scene.refreshViewModel();
        scene.dispatch({ type: 'use_skill', skillIndex: 0 });
        const shrineTickAtKill = scene.runState!.tick;
        advanceMs(scene, 250, 2700);
        scene.onKeyDown(makeKey('NumpadEnter', { key: 'Enter' }).event);
        expect(scene.battleOutroRemainingSec).toBe(0);
        expect(scene.runState!.tick).toBe(shrineTickAtKill + 1);
        expect(
          scene.runState!.pendingShrineOffer?.shrineId === 'sh_r169' ||
            scene.runState!.dungeon.shrines.some((s) => s.id === 'sh_r169' && s.claimed),
        ).toBe(true);

        const lethalOnClaimedShrine: RunState = {
          ...lethal3,
          dungeon: {
            ...lethal3.dungeon,
            shrines: [{ id: 'sh_r169_spent', pos: { x: px, y: py }, claimed: true }],
          },
        };
        scene.runState = lethalOnClaimedShrine;
        scene.refreshViewModel();
        scene.dispatch({ type: 'use_skill', skillIndex: 0 });
        const spentTick = scene.runState!.tick;
        const spentWhisper = scene.currentVm.latestEventLine ?? '';
        advanceMs(scene, 250, 2900);
        scene.onKeyDown(makeKey('Enter', { key: 'Enter' }).event);
        expect(scene.battleOutroRemainingSec).toBe(0);
        expect(scene.runState!.tick).toBe(spentTick);
        expect(scene.currentVm.latestEventLine).toBe(spentWhisper);
        expect(scene.currentVm.latestEventLine ?? '').not.toContain('古迹已启闭');
      }

      // Part C: Reduced motion unlocks confirm fast-finish at 150ms (>= 140ms) while still blocking at 100ms
      {
        scene.reducedMotion = true;
        scene.reducedStimulus = true;
        scene.runState = lethal3;
        scene.refreshViewModel();
        scene.dispatch({ type: 'use_skill', skillIndex: 0 });
        expect(scene.battleOutroRemainingSec).toBeGreaterThanOrEqual(0.42);
        expect(scene.battleOutroRemainingSec).toBeLessThanOrEqual(0.5);
        const tickAtKill = scene.runState!.tick;
        const whisperAtKill = scene.currentVm.latestEventLine ?? '';

        const t100 = advanceMs(scene, 100, 3000);
        scene.onKeyDown(makeKey('Space', { key: ' ' }).event);
        expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.25);
        expect(scene.runState!.tick).toBe(tickAtKill);

        advanceMs(scene, 50, t100);
        scene.onKeyDown(makeKey('Space', { key: ' ' }).event);
        expect(scene.battleOutroRemainingSec).toBe(0);
        expect(scene.battleOutroElapsedSec).toBe(0);
        expect(scene.runState!.tick).toBe(tickAtKill);
        expect(scene.currentVm.latestEventLine).toBe(whisperAtKill);
      }

      // Part D: Extended staged-pact outro (1.18s) also unlocks at 250ms, clears boundOutroUnitIds, consumes 0 ticks & preserves pact whisper
      {
        scene.reducedMotion = false;
        scene.reducedStimulus = false;
        scene.runState = lethal3;
        scene.refreshViewModel();
        scene.dispatch({ type: 'use_skill', skillIndex: 0 });
        scene.battleOutroRemainingSec = 1.18;
        scene.boundOutroUnitIds.add('foe_pacted_9');
        const tickAtKill = scene.runState!.tick;
        const whisperAtKill = scene.currentVm.latestEventLine ?? '';

        advanceMs(scene, 250, 4000);
        scene.onKeyDown(makeKey('Space', { key: ' ' }).event);
        expect(scene.battleOutroRemainingSec).toBe(0);
        expect(scene.battleOutroView).toBeNull();
        expect(scene.boundOutroUnitIds.size).toBe(0);
        expect(scene.runState!.tick).toBe(tickAtKill);
        expect(scene.currentVm.latestEventLine).toBe(whisperAtKill);
      }
    } finally {
      scene.dispose();
    }
  });

  it('primary stage canvas click cleanly fast-finishes active or orphaned battle outro in place (0 ticks, 0 blind movement, minimap restored, victory ceremony flushed) while strictly obeying modal/phase/button guards', () => {
    installTestEnv('?seed=16603');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR166Access;

    try {
      scene.create();
      const mockCanvas = { tagName: 'CANVAS' };
      scene.game = { canvas: mockCanvas };
      const stopSfxSpy = vi.fn();
      scene.audio = { stopAllSfx: stopSfxSpy };

      const lethal = makeLethalBattleState(16603);
      scene.runState = lethal;
      scene.refreshViewModel();
      scene.dispatch({ type: 'use_skill', skillIndex: 0 });

      expect(scene.runState!.phase).toBe('explore');
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.74, 4);
      expect(scene.battleOutroView).not.toBeNull();
      expect(scene.canInteractWithExploreStage()).toBe(false);

      const minimapPanel = uiContainer.findByClass('nc-minimap-panel');
      const hudRoot = uiContainer.findByClass('nc-hud');
      expect(minimapPanel?.hidden).toBe(true);
      expect(hudRoot?.dataset.battleOutro).toBe('true');

      const posBefore = { ...scene.runState!.dungeon.playerPos };
      const tickBefore = scene.runState!.tick;
      const hashBefore = stateHash(scene.runState!);

      // 1. Right-click and non-canvas DOM clicks must NOT dismiss outro
      scene.handleStagePointerDown({ x: 640, y: 360, button: 2, event: { target: mockCanvas } });
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.74, 4);

      scene.handleStagePointerDown({ x: 640, y: 360, button: 0, event: { target: { tagName: 'BUTTON' } } });
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.74, 4);

      // 2. Primary canvas left-click immediately dismisses outro in place with 0 ticks / 0 movement
      let nonBossStopCountBefore = stopSfxSpy.mock.calls.length;
      scene.handleStagePointerDown({ x: 640, y: 360, button: 0, event: { target: mockCanvas } });
      expect(scene.battleOutroRemainingSec).toBe(0);
      expect(scene.battleOutroElapsedSec).toBe(0);
      expect(scene.battleOutroView).toBeNull();
      expect(scene.boundOutroUnitIds.size).toBe(0);
      expect(scene.canInteractWithExploreStage()).toBe(true);
      expect(minimapPanel?.hidden).toBe(false);
      expect(hudRoot?.dataset.battleOutro).toBeUndefined();
      expect(scene.runState!.dungeon.playerPos).toEqual(posBefore);
      expect(scene.runState!.tick).toBe(tickBefore);
      expect(stateHash(scene.runState!)).toBe(hashBefore);
      expect(stopSfxSpy.mock.calls.length).toBeGreaterThan(nonBossStopCountBefore);

      // 3. Boss victory ceremony is FLUSHED & boss audio/director preserved on stage-click dismiss
      scene.runState = lethal;
      scene.refreshViewModel();
      scene.dispatch({ type: 'use_skill', skillIndex: 0 });
      let bossVictoryFlushed = false;
      scene.pendingBossCeremonies.push({
        isVictoryCeremony: true,
        remainingSec: 0.4,
        run: () => {
          bossVictoryFlushed = true;
        },
      });
      const resetSpy = vi.spyOn(scene.bossStageDirector, 'reset');
      stopSfxSpy.mockClear();
      scene.handleStagePointerDown({ x: 640, y: 360, button: 0, event: { target: mockCanvas } });
      expect(bossVictoryFlushed).toBe(true);
      expect(scene.battleOutroRemainingSec).toBe(0);
      expect(resetSpy).not.toHaveBeenCalled();
      expect(stopSfxSpy).not.toHaveBeenCalled();

      // 4. Orphaned battleOutroView (remainingSec === 0) is also cleaned by canvas click
      scene.battleOutroView = { turn: 1 } as unknown as BattleView;
      scene.battleOutroRemainingSec = 0;
      expect(scene.canInteractWithExploreStage()).toBe(false);
      scene.handleStagePointerDown({ x: 640, y: 360, button: 0, event: { target: mockCanvas } });
      expect(scene.battleOutroView).toBeNull();
      expect(scene.canInteractWithExploreStage()).toBe(true);

      // 5. Blocked whenever modal/pending offer/preview/non-explore is active
      const cleanState = scene.runState!;
      const cleanOutro = { turn: 1 } as unknown as BattleView;
      const blockers: ReadonlyArray<{ readonly name: string; readonly setup: () => () => void }> = [
        {
          name: 'pendingBattleReward',
          setup: () => {
            scene.runState = {
              ...cleanState,
              battleRewardMode: true,
              pendingBattleReward: {
                encounterId: 'enc_b',
                source: 'boss',
                relicIds: [CONTENT_PACK.relics[0]!.id],
              },
            };
            return () => {};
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
            scene.runState = { ...cleanState, phase: 'victory' };
            return () => {};
          },
        },
      ];
      for (const b of blockers) {
        scene.runState = cleanState;
        scene.battleOutroView = cleanOutro;
        scene.battleOutroRemainingSec = 0.6;
        const undo = b.setup();
        try {
          scene.handleStagePointerDown({ x: 640, y: 360, button: 0, event: { target: mockCanvas } });
          expect(scene.battleOutroRemainingSec, `${b.name} blocks canvas dismiss`).toBe(0.6);
          expect(scene.battleOutroView, `${b.name} keeps outroView`).toBe(cleanOutro);
        } finally {
          undo();
        }
      }
    } finally {
      scene.dispose();
    }
  });

  it('KeyE & empty-code "e"/"E" fast-finish battle outro immediately and buffer cleanly behind queued killing blow / flee with latest-wins mutual exclusion and full lifecycle resets', () => {
    installTestEnv('?seed=16604');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR166Access;

    try {
      scene.create();

      // 1. Immediate KeyE & empty-code 'e'/'E' fast-finish outro at t=0ms and descend stairs
      for (const evSpec of [
        { label: 'KeyE', ev: () => makeKey('KeyE', { key: 'e' }) },
        { label: 'empty-code e', ev: () => makeKey('', { key: 'e' }) },
        { label: 'empty-code E', ev: () => makeKey('', { key: 'E' }) },
      ]) {
        const lethalOnStairs = makeLethalBattleState(16604, { onStairs: true });
        scene.runState = lethalOnStairs;
        scene.refreshViewModel();
        scene.dispatch({ type: 'use_skill', skillIndex: 0 });
        expect(scene.battleOutroRemainingSec).toBeCloseTo(0.74, 4);
        const floorBefore = scene.runState!.floor;

        // repeat: true must NOT dismiss or interact
        const rep = makeKey(evSpec.ev().event.code, { key: evSpec.ev().event.key, repeat: true });
        scene.onKeyDown(rep.event);
        expect(scene.battleOutroRemainingSec, `${evSpec.label} repeat stays blocked`).toBeGreaterThan(0.5);
        expect(scene.runState!.floor).toBe(floorBefore);

        const fresh = evSpec.ev();
        scene.onKeyDown(fresh.event);
        expect(fresh.isDefaultPrevented(), `${evSpec.label} preventDefault`).toBe(true);
        expect(scene.battleOutroRemainingSec, `${evSpec.label} clears outro`).toBe(0);
        expect(scene.runState!.floor, `${evSpec.label} descends stairs`).toBe(floorBefore + 1);
      }

      // 2. Queued killing blow during 180ms cadence + immediate KeyE -> cadence flush kills AND executes interact (descends stairs, 0 swallowed keys!)
      {
        const lethalOnStairs = makeLethalBattleState(16604, { onStairs: true });
        const floorBefore = lethalOnStairs.floor;
        scene.runState = lethalOnStairs;
        scene.battleEntrance.reset();
        scene.refreshViewModel();
        scene.battleTurnCadenceRemainingSec = 0.08;
        scene.deferredBattleTurnAction = { kind: 'skill', skillIndex: 0 };

        const kE = makeKey('', { key: 'e' });
        scene.onKeyDown(kE.event);
        expect(kE.isDefaultPrevented()).toBe(true);
        expect(scene.pendingPostBattleExitMoveDir).toBe('interact');

        scene.update(2050, 50);
        scene.update(2100, 50);
        expect(scene.runState!.phase).toBe('explore');
        expect(scene.battleOutroRemainingSec).toBe(0);
        expect(scene.pendingPostBattleExitMoveDir).toBeNull();
        expect(scene.runState!.floor).toBe(floorBefore + 1);
      }

      // 3. Latest-wins mutual exclusion (KeyD -> KeyE -> KeyA) & all lifecycle resets
      {
        const battle3 = makeLethalBattleState(16604, { partyCount: 3 });
        scene.runState = battle3;
        scene.battleEntrance.reset();
        scene.refreshViewModel();
        scene.battleTurnCadenceRemainingSec = 0.08;
        scene.deferredBattleTurnAction = { kind: 'skill', skillIndex: 0 };

        scene.onKeyDown(makeKey('KeyD').event);
        expect(scene.pendingPostBattleExitMoveDir).toBe('right');

        scene.onKeyDown(makeKey('KeyE').event);
        expect(scene.pendingPostBattleExitMoveDir).toBe('interact');

        scene.onKeyDown(makeKey('KeyA').event);
        expect(scene.pendingPostBattleExitMoveDir).toBe('left');

        // Lifecycle clears: Escape, blur, switch overwrite, clearDeferred, clearBuffered, clearBufferedAndArmBossSkipGuard
        scene.onKeyDown(makeKey('KeyE').event);
        expect(scene.pendingPostBattleExitMoveDir).toBe('interact');
        scene.onKeyDown(makeKey('Escape').event);
        expect(scene.pendingPostBattleExitMoveDir).toBeNull();

        scene.battleTurnCadenceRemainingSec = 0.08;
        scene.deferredBattleTurnAction = { kind: 'skill', skillIndex: 0 };
        scene.onKeyDown(makeKey('KeyE').event);
        expect(scene.pendingPostBattleExitMoveDir).toBe('interact');
        scene.handleWindowBlur();
        expect(scene.pendingPostBattleExitMoveDir).toBeNull();

        scene.battleTurnCadenceRemainingSec = 0.08;
        scene.deferredBattleTurnAction = { kind: 'skill', skillIndex: 0 };
        scene.onKeyDown(makeKey('KeyE').event);
        scene.dispatchOrDeferInteractiveBattleAction({ kind: 'switch', memberIndex: 1 });
        expect(scene.pendingPostBattleExitMoveDir).toBeNull();

        scene.bufferedBattleEntranceAction = { kind: 'flee' };
        scene.onKeyDown(makeKey('KeyE').event);
        expect(scene.pendingPostBattleExitMoveDir).toBe('interact');
        scene.clearBufferedBattleEntranceAction();
        expect(scene.pendingPostBattleExitMoveDir).toBeNull();

        scene.bufferedBattleEntranceAction = { kind: 'flee' };
        scene.onKeyDown(makeKey('KeyE').event);
        expect(scene.pendingPostBattleExitMoveDir).toBe('interact');
        scene.clearBufferedAndArmBossSkipGuard();
        expect(scene.pendingPostBattleExitMoveDir).toBeNull();
      }

      // 4. Boss killing blow with pendingBattleReward discards buffered KeyE (reward modal blocks explore interact)
      {
        const bossLethal = makeLethalBattleState(16604, { withBattleReward: true, onStairs: true });
        const floorBefore = bossLethal.floor;
        scene.runState = { ...bossLethal, battleRewardMode: true };
        scene.battleEntrance.reset();
        scene.refreshViewModel();
        scene.battleTurnCadenceRemainingSec = 0.08;
        scene.deferredBattleTurnAction = { kind: 'skill', skillIndex: 0 };

        scene.onKeyDown(makeKey('KeyE').event);
        expect(scene.pendingPostBattleExitMoveDir).toBe('interact');
        scene.update(4050, 50);
        scene.update(4100, 50);
        expect(scene.runState!.phase).toBe('explore');
        expect(scene.runState!.pendingBattleReward).not.toBeNull();
        expect(scene.runState!.floor).toBe(floorBefore);
        expect(scene.pendingPostBattleExitMoveDir).toBeNull();
      }
    } finally {
      scene.dispose();
    }
  });

  it('preserves bare prototype stub safety, zero NaN battleOutroElapsedSec, zero dtSec<=0 drift, and isBattleOutroBlockedKey contract', () => {
    installTestEnv('?seed=16605');
    // Existing isBattleOutroBlockedKey contract remains 100% intact
    for (const blocked of ['Space', 'Enter', 'NumpadEnter', 'KeyJ', 'KeyK', 'KeyL', 'KeyP', 'KeyF', 'Tab', 'KeyQ', 'Digit1', 'Digit2', 'Digit3']) {
      expect(isBattleOutroBlockedKey(blocked)).toBe(true);
    }

    // Bare Object.create(ExploreScene.prototype) stub safety
    const lethal = makeLethalBattleState(16605);
    const postKill = step(lethal, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const stub = Object.create(ExploreScene.prototype) as Record<string, unknown>;
    stub['runState'] = postKill;
    stub['battleOutroRemainingSec'] = 0.5;
    // Deliberately leave battleOutroElapsedSec, vfx, audio, bossStageDirector undefined!
    expect(() =>
      (stub['onKeyDown'] as (ev: KeyboardEvent) => void)(makeKey('Space', { key: ' ' }).event),
    ).not.toThrow();
    expect(() =>
      (stub['dismissActiveBattleOutroInPlace'] as () => void)(),
    ).not.toThrow();
    expect(Number.isNaN(stub['battleOutroElapsedSec'])).toBe(false);

    // dtSec <= 0 must NOT advance battleOutroElapsedSec
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR166Access;
    try {
      scene.create();
      scene.runState = lethal;
      scene.refreshViewModel();
      scene.dispatch({ type: 'use_skill', skillIndex: 0 });
      expect(scene.battleOutroElapsedSec).toBe(0);
      scene.update(1000, 0);
      scene.update(1000, -16);
      scene.update(1000, Number.NaN);
      expect(scene.battleOutroElapsedSec).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. Static Hygiene & Protected ExploreScene Anchor Guard
// =============================================================================

describe('[R166-Play-OutroFeel] Static hygiene & protected anchor guard', () => {
  it('maintains zero star chars, zero forbidden terms, zero redlines, and all ExploreScene protected static-window anchors', () => {
    const helpersSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/exploreSceneHelpers.ts'),
      'utf8',
    );
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const testSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/r166-play-battle-outro-snappiness.test.ts'),
      'utf8',
    );

    const literalStar = '\u2605';
    for (const [name, src] of [
      ['exploreSceneHelpers.ts', helpersSrc],
      ['ExploreScene.ts', sceneSrc],
      ['r166-play-battle-outro-snappiness.test.ts', testSrc],
    ] as const) {
      expect(src, `${name} zero star char`).not.toContain(literalStar);
      expect(findForbiddenTerm(src), `${name} zero forbidden term`).toBeNull();
    }

    const dStart = sceneSrc.indexOf('private dispatch(');
    const bClear = sceneSrc.indexOf('this.boundOutroUnitIds.clear();', dStart);
    expect(dStart).toBeGreaterThan(-1);
    expect(bClear - dStart).toBeLessThanOrEqual(470);

    const fDef = sceneSrc.indexOf('this.flushDeferredBattleTurnAction();');
    const fShr = sceneSrc.indexOf("typeof this.shrineOfferModal?.isOpen === 'function'", fDef);
    expect(fDef).toBeGreaterThan(0);
    expect(fShr - fDef).toBeLessThanOrEqual(700);

    const rStart = sceneSrc.indexOf("if (input.type === 'restart' || descended)");
    const rClear = sceneSrc.indexOf('this.railSpriteCache.clear();', rStart);
    expect(rStart).toBeGreaterThan(0);
    expect(rClear - rStart).toBeLessThanOrEqual(1400);
  });
});

// =============================================================================
// 4. [R166-Play-OutroFeel] R2 Red-Team Hardening Guards (692b0bb1 P1-1/P1-2/P2-3/P2-4)
// =============================================================================

describe('[R166-Play-OutroFeel] R2 Red-Team hardening (692b0bb1)', () => {
  it('[P1-1] shouldPreserveBossVictoryOnOutroDismiss fails closed without throwing on revoked Proxies & sparse arrays across all 3 arguments', () => {
    const revArr1 = Proxy.revocable([{ isVictoryCeremony: true }], {});
    revArr1.revoke();
    const revArr2 = Proxy.revocable([{ type: 'boss_defeated' }], {});
    revArr2.revoke();
    const revBoss = Proxy.revocable({ hp: 0, maxHp: 100 }, {});
    revBoss.revoke();

    expect(() =>
      shouldPreserveBossVictoryOnOutroDismiss(revArr1.proxy, revArr2.proxy, revBoss.proxy),
    ).not.toThrow();
    expect(shouldPreserveBossVictoryOnOutroDismiss(revArr1.proxy, revArr2.proxy, revBoss.proxy)).toBe(
      false,
    );

    // Individual revoked positions never crash and still allow valid remaining positions to return true
    expect(shouldPreserveBossVictoryOnOutroDismiss(revArr1.proxy, [], null)).toBe(false);
    expect(shouldPreserveBossVictoryOnOutroDismiss([], revArr2.proxy, null)).toBe(false);
    expect(shouldPreserveBossVictoryOnOutroDismiss([], [], revBoss.proxy)).toBe(false);
    expect(
      shouldPreserveBossVictoryOnOutroDismiss(
        revArr1.proxy,
        [{ type: 'boss_defeated' }],
        revBoss.proxy,
      ),
    ).toBe(true);

    // Sparse huge array stays O(cap) and does not throw
    const sparse = new Array(10_000_000);
    expect(shouldPreserveBossVictoryOnOutroDismiss(sparse, sparse, null)).toBe(false);
  });

  it('[P1-2] resolveBattleOutroKeyDecision & resolveBattleOutroKeyPress read ctx fields strictly once (no TOCTOU), fail closed on isPreview/hasActiveBattleOutro/read-errors, and guard non-function/throwing isBlockedOutroKey', () => {
    // 1. Single-read TOCTOU guard: code, key & hasUsableInteractTarget must each be read strictly ONCE
    let codeReads = 0;
    let keyReads = 0;
    let interactTargetReads = 0;
    const toctouCtx = {
      isPreview: false,
      phase: 'explore' as const,
      isRepeat: false,
      isBattleEntranceLocked: false,
      isAnyModalOrPendingChoiceOpen: false,
      hasActiveBattleOutro: true,
      outroElapsedSec: 0.3,
      reducedMotion: false,
      get hasUsableInteractTarget() {
        interactTargetReads += 1;
        return interactTargetReads === 1 ? false : true;
      },
      get code() {
        codeReads += 1;
        return codeReads === 1 ? 'KeyJ' : 'Space';
      },
      get key() {
        keyReads += 1;
        return keyReads === 1 ? 'j' : ' ';
      },
    };
    const toctouRes = resolveBattleOutroKeyDecision(toctouCtx, isBattleOutroBlockedKey);
    expect(toctouRes).toBe('block');
    expect(codeReads).toBe(1);
    expect(keyReads).toBe(1);
    expect(interactTargetReads).toBe(1);

    let enterInteractReads = 0;
    const toctouEnterCtx = {
      isPreview: false,
      phase: 'explore' as const,
      isRepeat: false,
      isBattleEntranceLocked: false,
      isAnyModalOrPendingChoiceOpen: false,
      hasActiveBattleOutro: true,
      outroElapsedSec: 0.3,
      reducedMotion: false,
      code: 'Enter',
      key: 'Enter',
      get hasUsableInteractTarget() {
        enterInteractReads += 1;
        return enterInteractReads === 1 ? false : true;
      },
    };
    expect(resolveBattleOutroKeyDecision(toctouEnterCtx, isBattleOutroBlockedKey)).toBe('dismiss');
    expect(enterInteractReads).toBe(1);

    const throwingInteractDecisionCtx = {
      ...toctouEnterCtx,
      get hasUsableInteractTarget(): boolean {
        throw new Error('boom hasUsableInteractTarget');
      },
    };
    expect(resolveBattleOutroKeyDecision(throwingInteractDecisionCtx, isBattleOutroBlockedKey)).toBeNull();

    // 2. Fail closed (null) when isPreview !== false or hasActiveBattleOutro !== true
    const baseCtx = {
      isPreview: false,
      phase: 'explore' as const,
      isRepeat: false,
      isBattleEntranceLocked: false,
      isAnyModalOrPendingChoiceOpen: false,
      hasActiveBattleOutro: true,
      outroElapsedSec: 0.05,
      reducedMotion: false,
      code: 'Space',
      key: ' ',
    };
    expect(
      resolveBattleOutroKeyDecision({ ...baseCtx, hasActiveBattleOutro: false }, isBattleOutroBlockedKey),
    ).toBeNull();
    expect(
      resolveBattleOutroKeyDecision({ ...baseCtx, isPreview: true }, isBattleOutroBlockedKey),
    ).toBeNull();

    // 3. Throwing code/key getter (SCENE_PROP_READ_FAILED) fails closed to null
    const throwingCodeCtx = {
      ...baseCtx,
      get code(): string {
        throw new Error('boom code');
      },
    };
    expect(resolveBattleOutroKeyDecision(throwingCodeCtx, isBattleOutroBlockedKey)).toBeNull();

    const throwingKeyCtx = {
      ...baseCtx,
      code: '',
      get key(): string {
        throw new Error('boom key');
      },
    };
    expect(resolveBattleOutroKeyDecision(throwingKeyCtx, isBattleOutroBlockedKey)).toBeNull();

    // 4. Null / non-function / throwing / non-boolean isBlockedOutroKey never throws
    expect(() =>
      resolveBattleOutroKeyDecision(
        { ...baseCtx, code: 'KeyJ', key: 'j' },
        null as unknown as (c: string) => boolean,
      ),
    ).not.toThrow();
    expect(
      resolveBattleOutroKeyDecision(
        { ...baseCtx, code: 'KeyJ', key: 'j' },
        null as unknown as (c: string) => boolean,
      ),
    ).toBeNull();
    expect(
      resolveBattleOutroKeyDecision(
        { ...baseCtx, code: 'Space', key: ' ' },
        null as unknown as (c: string) => boolean,
      ),
    ).toBe('block');
    expect(
      resolveBattleOutroKeyDecision({ ...baseCtx, code: 'KeyJ', key: 'j' }, () => {
        throw new Error('predicate failed');
      }),
    ).toBeNull();
    // Non-boolean truthy return from predicate must NOT coerce to block
    expect(
      resolveBattleOutroKeyDecision(
        { ...baseCtx, code: 'KeyW', key: 'w' },
        (() => 'yes') as unknown as (c: string) => boolean,
      ),
    ).toBeNull();

    // 5. resolveBattleOutroKeyPress also guards null/throwing isBlockedOutroKey cleanly
    expect(() =>
      resolveBattleOutroKeyPress(
        'explore',
        false,
        false,
        false,
        0.05,
        false,
        'KeyJ',
        'j',
        null as unknown as (c: string) => boolean,
      ),
    ).not.toThrow();
    expect(
      resolveBattleOutroKeyPress('explore', false, false, false, 0.05, false, 'KeyJ', 'j', () => {
        throw new Error('boom');
      }),
    ).toBeNull();
  });

  it('[P2-3] empty-code Enter/Space on a focused interactive HUD <button> returns early without calling preventDefault() or dispatching to the map', () => {
    installTestEnv('?seed=16606');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR166Access;

    try {
      scene.create();
      const lethal = makeLethalBattleState(16606);
      scene.runState = lethal;
      scene.refreshViewModel();
      scene.dispatch({ type: 'use_skill', skillIndex: 0 });
      advanceMs(scene, 250, 1000);
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.3);

      const focusedBtn = new FakeEl('button');
      const tickBefore = scene.runState!.tick;
      const outroBefore = scene.battleOutroRemainingSec;

      for (const emptyKey of ['Enter', ' '] as const) {
        const keySpec = makeKey('', { key: emptyKey });
        (keySpec.event as unknown as { target: unknown }).target = focusedBtn;
        scene.onKeyDown(keySpec.event);
        expect(
          keySpec.isDefaultPrevented(),
          `focused button empty-code "${emptyKey}" must NOT preventDefault`,
        ).toBe(false);
        expect(scene.runState!.tick, `focused button "${emptyKey}" must NOT dispatch`).toBe(
          tickBefore,
        );
        expect(
          scene.battleOutroRemainingSec,
          `focused button "${emptyKey}" must NOT cancel outro`,
        ).toBeCloseTo(outroBefore, 4);
      }
    } finally {
      scene.dispose();
    }
  });

  it('[P2-4] advanceBattleOutroElapsedSec clamps finite overflow without returning Infinity, and duration helpers check strict === true on boolean flags', () => {
    // Finite overflow must clamp to prev finite base instead of Infinity
    const overflowed = advanceBattleOutroElapsedSec(Number.MAX_VALUE, Number.MAX_VALUE);
    expect(Number.isFinite(overflowed)).toBe(true);
    expect(overflowed).toBe(Number.MAX_VALUE);

    const normal = advanceBattleOutroElapsedSec(0.1, 0.05);
    expect(normal).toBeCloseTo(0.15, 6);

    // Truthy non-boolean flags (e.g. 'false', 1, {}) must NOT coerce to true
    expect(
      computeBaseBattleOutroDurationSec(
        'false' as unknown as boolean,
        'false' as unknown as boolean,
        'false' as unknown as boolean,
        'false' as unknown as boolean,
      ),
    ).toBe(0.74);
    expect(
      computeBaseBattleOutroDurationSec(
        true,
        'false' as unknown as boolean,
        1 as unknown as boolean,
        {} as unknown as boolean,
      ),
    ).toBe(0.82);

    expect(
      computeCalmBattleOutroClampSec(
        'false' as unknown as boolean,
        'false' as unknown as boolean,
        'false' as unknown as boolean,
      ),
    ).toBe(0.56);
    expect(
      computeCalmBattleOutroClampSec(
        true,
        'false' as unknown as boolean,
        1 as unknown as boolean,
      ),
    ).toBe(0.42);
  });

  it('[R169-Play-Core-1] live 16780 regression: Space during battle victory/pact outro gives adjacent chasing enemies 0 free steps and preserves victory/pact whisper verbatim', () => {
    installTestEnv('?seed=20270302');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR166Access;

    try {
      scene.create();
      const baseLethal = makeLethalBattleState(20270302, { partyCount: 3 });
      // Place a chasing elite 2 tiles away so any accidental `{ type: 'wait' }` would let it step closer
      const { width, height, tiles, playerPos } = baseLethal.dungeon;
      let chaserPos: Point | null = null;
      for (const delta of [
        { x: 2, y: 0 },
        { x: -2, y: 0 },
        { x: 0, y: 2 },
        { x: 0, y: -2 },
        { x: 1, y: 1 },
        { x: -1, y: -1 },
      ]) {
        const cx = playerPos.x + delta.x;
        const cy = playerPos.y + delta.y;
        if (cx >= 1 && cy >= 1 && cx < width - 1 && cy < height - 1 && tiles[cy * width + cx] !== 'wall') {
          chaserPos = { x: cx, y: cy };
          break;
        }
      }
      expect(chaserPos).not.toBeNull();
      const lethalWithChaser: RunState = {
        ...baseLethal,
        dungeon: {
          ...baseLethal.dungeon,
          shrines: [],
          sanctuaries: [],
          vaults: [],
          altars: [],
          eliteTrials: [],
          secretRooms: [],
          stairsPos: { x: 0, y: 0 },
          encounters: [
            ...baseLethal.dungeon.encounters,
            {
              id: 'enc_roamer_r169',
              speciesId: 'ember_candle',
              pos: chaserPos!,
              tier: 'elite',
              aiState: 'chasing',
              aggroRadius: 8,
              resolved: false,
            },
          ],
        },
        floorTheme: undefined,
      };

      // 1. Victory outro + Space at 250ms: 0 free chaser step, 0 ticks, victory whisper intact
      scene.runState = lethalWithChaser;
      scene.refreshViewModel();
      scene.dispatch({ type: 'use_skill', skillIndex: 0 });
      expect(scene.runState!.phase).toBe('explore');
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.5);

      const tickAfterKill = scene.runState!.tick;
      const hashAfterKill = stateHash(scene.runState!);
      const victoryWhisper = scene.currentVm.latestEventLine ?? '';
      expect(victoryWhisper.length).toBeGreaterThan(0);
      const chaserBefore = scene.runState!.dungeon.encounters.find((e) => e.id === 'enc_roamer_r169')!.pos;

      advanceMs(scene, 250, 5000);
      const spaceEv = makeKey('Space', { key: ' ' });
      scene.onKeyDown(spaceEv.event);
      expect(spaceEv.isDefaultPrevented()).toBe(true);
      expect(scene.battleOutroRemainingSec).toBe(0);
      expect(scene.runState!.tick).toBe(tickAfterKill);
      expect(stateHash(scene.runState!)).toBe(hashAfterKill);
      const chaserAfter = scene.runState!.dungeon.encounters.find((e) => e.id === 'enc_roamer_r169')!.pos;
      expect(chaserAfter).toEqual(chaserBefore);
      expect(scene.currentVm.latestEventLine).toBe(victoryWhisper);
      expect(scene.currentVm.latestEventLine ?? '').not.toContain('原地敛息等待');

      // 2. Pact victory outro + Space & Enter (empty tile) at 250ms: pact whisper preserved verbatim
      for (const dismissKey of [
        { code: 'Space', key: ' ' },
        { code: 'Enter', key: 'Enter' },
      ] as const) {
        scene.runState = {
          ...lethalWithChaser,
          phase: 'explore',
          battle: null,
          lastEvents: [
            {
              type: 'pact_resolved',
              speciesId: 'corrode_moss',
              succeeded: true,
              chanceBp: 9000,
              enraged: false,
            },
            { type: 'phase_changed', from: 'battle', to: 'explore' },
          ],
        };
        scene.battleOutroView = { turn: 2 } as unknown as BattleView;
        scene.battleOutroRemainingSec = 0.82;
        scene.battleOutroElapsedSec = 0;
        scene.refreshViewModel();
        const pactWhisper = scene.currentVm.latestEventLine ?? '';
        expect(pactWhisper).toContain('结契成功');
        const pactTick = scene.runState!.tick;

        advanceMs(scene, 250, 6000);
        const ev = makeKey(dismissKey.code, { key: dismissKey.key });
        scene.onKeyDown(ev.event);
        expect(ev.isDefaultPrevented()).toBe(true);
        expect(scene.battleOutroRemainingSec).toBe(0);
        expect(scene.runState!.tick).toBe(pactTick);
        expect(scene.currentVm.latestEventLine).toBe(pactWhisper);
        expect(scene.currentVm.latestEventLine ?? '').not.toContain('原地敛息等待');
        expect(scene.currentVm.latestEventLine ?? '').not.toContain('无可交互地标');
      }
    } finally {
      scene.dispose();
    }
  });

  it('[R169-Play-Core-1 R2] [P1-1] single-read TOCTOU on mode flags, single-pass secretRooms, and single .length read across all POI scans', () => {
    const baseRun = createRun(16902, {
      starterParty: [{ speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
      sanctuaryMode: true,
      vaultMode: true,
      altarMode: true,
      eliteTrialMode: true,
      secretRoomMode: true,
      floorThemeMode: true,
    });
    const px = 4;
    const py = 4;
    const emptyDungeon = {
      ...baseRun.dungeon,
      playerPos: { x: px, y: py },
      stairsPos: { x: 1, y: 1 },
      stairsUnlocked: true,
      shrines: [],
      sanctuaries: [],
      vaults: [],
      altars: [],
      eliteTrials: [],
      secretRooms: [],
    };
    const emptyState: RunState = {
      ...baseRun,
      phase: 'explore',
      battle: null,
      dungeon: emptyDungeon,
      floorTheme: undefined,
    };

    // 1. [P1-1] Mode flags on state must be read strictly ONCE (zero TOCTOU flipping false -> true)
    const modeReads = { sanctuary: 0, vault: 0, altar: 0, eliteTrial: 0 };
    const toctouModeState = {
      ...emptyState,
      dungeon: {
        ...emptyDungeon,
        sanctuaries: [{ id: 'sc_toctou', pos: { x: px, y: py }, used: false }],
        vaults: [{ id: 'v_toctou', pos: { x: px, y: py }, opened: false, alertRadius: 4 }],
        altars: [{ id: 'al_toctou', pos: { x: px, y: py }, kind: 'vitality_pact', used: false, hpCostPct: 20 }],
        eliteTrials: [
          { id: 'et_toctou', pos: { x: px, y: py }, kind: 'iron_gauntlet', rewardKind: 'rare_relic', resolved: false },
        ],
      },
      get sanctuaryMode(): boolean {
        modeReads.sanctuary += 1;
        return modeReads.sanctuary > 1;
      },
      get vaultMode(): boolean {
        modeReads.vault += 1;
        return modeReads.vault > 1;
      },
      get altarMode(): boolean {
        modeReads.altar += 1;
        return modeReads.altar > 1;
      },
      get eliteTrialMode(): boolean {
        modeReads.eliteTrial += 1;
        return modeReads.eliteTrial > 1;
      },
    } as unknown as RunState;
    expect(hasUsableExploreInteractTargetAtPlayer(toctouModeState)).toBe(false);
    expect(modeReads).toEqual({ sanctuary: 1, vault: 1, altar: 1, eliteTrial: 1 });

    // 2. [P1-1] Single-pass secretRooms (single .length read, single element read, zero grid reads when no unrevealed adjacent wall)
    let srLenReads = 0;
    let srElem0Reads = 0;
    let gridWidthReads = 0;
    let gridHeightReads = 0;
    let gridTilesReads = 0;
    const srTarget = [
      {
        id: 'sr_once',
        crackedWallPos: { x: px + 2, y: py },
        pos: { x: px + 3, y: py },
        chamberTiles: [{ x: px + 3, y: py }],
        kind: 'relic_cache' as const,
        revealed: true,
        claimed: false,
      },
    ];
    const srProxy = new Proxy(srTarget, {
      get(target, prop, receiver) {
        if (prop === 'length') srLenReads += 1;
        if (prop === '0') srElem0Reads += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
    const srDungeon = {
      ...emptyDungeon,
      secretRooms: srProxy,
      get width() {
        gridWidthReads += 1;
        return emptyDungeon.width;
      },
      get height() {
        gridHeightReads += 1;
        return emptyDungeon.height;
      },
      get tiles() {
        gridTilesReads += 1;
        return emptyDungeon.tiles;
      },
    };
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        secretRoomMode: true,
        dungeon: srDungeon as unknown as RunState['dungeon'],
      }),
    ).toBe(false);
    expect(srLenReads).toBe(1);
    expect(srElem0Reads).toBe(1);
    expect(gridWidthReads).toBe(0);
    expect(gridHeightReads).toBe(0);
    expect(gridTilesReads).toBe(0);

    // 3. [P1-1] Single .length read on POI arrays (shrines, sanctuaries, vaults, altars, eliteTrials, floorTheme nodes)
    const countLengthReads = <T,>(items: T[]): { readonly proxy: T[]; readonly getReads: () => number } => {
      let reads = 0;
      const proxy = new Proxy(items, {
        get(target, prop, receiver) {
          if (prop === 'length') reads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
      return { proxy, getReads: () => reads };
    };
    const shrinesP = countLengthReads([{ id: 'sh_far', pos: { x: 0, y: 0 }, claimed: false }]);
    const sanctuariesP = countLengthReads([{ id: 'sc_far', pos: { x: 0, y: 0 }, used: false }]);
    const vaultsP = countLengthReads([{ id: 'v_far', pos: { x: 0, y: 0 }, opened: false, alertRadius: 4 }]);
    const altarsP = countLengthReads([
      { id: 'al_far', pos: { x: 0, y: 0 }, kind: 'vitality_pact' as const, used: false, hpCostPct: 20 },
    ]);
    const trialsP = countLengthReads([
      {
        id: 'et_far',
        pos: { x: 0, y: 0 },
        kind: 'iron_gauntlet' as const,
        rewardKind: 'rare_relic' as const,
        resolved: false,
      },
    ]);
    const hearthsP = countLengthReads([{ id: 'h_far', pos: { x: 0, y: 0 }, state: 'dim' as const }]);
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        sanctuaryMode: true,
        vaultMode: true,
        altarMode: true,
        eliteTrialMode: true,
        floorThemeMode: true,
        dungeon: {
          ...emptyDungeon,
          shrines: shrinesP.proxy,
          sanctuaries: sanctuariesP.proxy,
          vaults: vaultsP.proxy,
          altars: altarsP.proxy,
          eliteTrials: trialsP.proxy,
        },
        floorTheme: {
          ruleId: 'standard_lantern',
          turn: 1,
          courtyardHearths: hearthsP.proxy,
        } as unknown as RunState['floorTheme'],
      }),
    ).toBe(false);
    expect(shrinesP.getReads()).toBe(1);
    expect(sanctuariesP.getReads()).toBe(1);
    expect(vaultsP.getReads()).toBe(1);
    expect(altarsP.getReads()).toBe(1);
    expect(trialsP.getReads()).toBe(1);
    expect(hearthsP.getReads()).toBe(1);
  });

  it('[R169-Play-Core-1 R2] [P1-2] sim interact parity for courtyardHearths, steleBraziers (>64/empty id/unsafe int) and secretRooms (id/kind/crackedWallPos/exact tiles.length)', () => {
    const baseRun = createRun(16903, {
      starterParty: [{ speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
      secretRoomMode: true,
      floorThemeMode: true,
    });
    const px = 4;
    const py = 4;
    const emptyDungeon = {
      ...baseRun.dungeon,
      playerPos: { x: px, y: py },
      stairsPos: { x: 1, y: 1 },
      stairsUnlocked: true,
      shrines: [],
      sanctuaries: [],
      vaults: [],
      altars: [],
      eliteTrials: [],
      secretRooms: [],
    };
    const emptyState: RunState = {
      ...baseRun,
      phase: 'explore',
      battle: null,
      dungeon: emptyDungeon,
      floorTheme: undefined,
    };

    // 4. [P1-2] FloorTheme parity: reject length > 64 (incl. sparse 20M with valid idx 0), empty id, unsafe integer coords
    const sparseHearths = new Array(20_000_000);
    sparseHearths[0] = { id: 'h_0', pos: { x: px, y: py }, state: 'dim' };
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'standard_lantern',
          turn: 1,
          courtyardHearths: sparseHearths,
        } as unknown as RunState['floorTheme'],
      }),
    ).toBe(false);
    const overCapBraziers = Array.from({ length: 65 }, (_, idx) => ({
      id: `b_${idx}`,
      pos: idx === 0 ? { x: px, y: py } : { x: 0, y: 0 },
      state: 'unlit',
    }));
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'stele_mist',
          turn: 1,
          steleBraziers: overCapBraziers,
        } as unknown as RunState['floorTheme'],
      }),
    ).toBe(false);
    // Empty id rejected for both hearth and brazier
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'standard_lantern',
          turn: 1,
          courtyardHearths: [{ id: '', pos: { x: px, y: py }, state: 'dim' }],
        } as unknown as RunState['floorTheme'],
      }),
    ).toBe(false);
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        floorThemeMode: true,
        floorTheme: {
          ruleId: 'stele_mist',
          turn: 1,
          steleBraziers: [{ id: '', pos: { x: px, y: py }, state: 'unlit' }],
        } as unknown as RunState['floorTheme'],
      }),
    ).toBe(false);
    // Unsafe integer coordinates rejected
    const unsafeCoord = Number.MAX_SAFE_INTEGER + 2;
    expect(
      hasUsableExploreInteractTargetAtPlayer({
        ...emptyState,
        floorThemeMode: true,
        dungeon: { ...emptyDungeon, playerPos: { x: unsafeCoord, y: py } },
        floorTheme: {
          ruleId: 'standard_lantern',
          turn: 1,
          courtyardHearths: [{ id: 'h_unsafe', pos: { x: unsafeCoord, y: py }, state: 'dim' }],
        } as unknown as RunState['floorTheme'],
      }),
    ).toBe(false);

    // 5. [P1-2] SecretRooms parity: require non-empty trimmed id, valid kind, integer crackedWallPos & pos, and exact tiles.length === width * height
    const wallTiles = [...emptyDungeon.tiles];
    wallTiles[py * emptyDungeon.width + (px + 1)] = 'wall';
    const validRevealedSr = {
      id: 'sr_valid',
      crackedWallPos: { x: px + 1, y: py },
      pos: { x: px, y: py },
      chamberTiles: [{ x: px, y: py }],
      kind: 'relic_cache' as const,
      revealed: true,
      claimed: false,
    };
    const validUnrevealedSr = {
      id: 'sr_unrev',
      crackedWallPos: { x: px + 1, y: py },
      pos: { x: px + 2, y: py },
      chamberTiles: [{ x: px + 2, y: py }],
      kind: 'lore_vault' as const,
      revealed: false,
      claimed: false,
    };
    // Blank id / invalid kind / missing crackedWallPos rejected
    for (const badSr of [
      { ...validRevealedSr, id: '   ' },
      { ...validRevealedSr, kind: 'bogus_room' },
      { ...validRevealedSr, crackedWallPos: null },
      { ...validUnrevealedSr, id: '' },
      { ...validUnrevealedSr, kind: 'bogus_room' },
    ]) {
      expect(
        hasUsableExploreInteractTargetAtPlayer({
          ...emptyState,
          secretRoomMode: true,
          dungeon: {
            ...emptyDungeon,
            tiles: wallTiles,
            secretRooms: [badSr as unknown as NonNullable<RunState['dungeon']['secretRooms']>[number]],
          },
        }),
      ).toBe(false);
    }
    // Truncated tiles & oversized/sparse tiles rejected for adjacent unrevealed wall
    const truncatedTiles = wallTiles.slice(0, emptyDungeon.width * emptyDungeon.height - 1);
    const oversizedTiles = [...wallTiles, 'floor' as const];
    const sparseTiles = [...wallTiles];
    sparseTiles.length = emptyDungeon.width * emptyDungeon.height + 50;
    for (const badTiles of [truncatedTiles, oversizedTiles, sparseTiles]) {
      expect(
        hasUsableExploreInteractTargetAtPlayer({
          ...emptyState,
          secretRoomMode: true,
          dungeon: {
            ...emptyDungeon,
            tiles: badTiles,
            secretRooms: [validUnrevealedSr],
          },
        }),
      ).toBe(false);
    }
  });

  it('[R169-Play-Core-1 R2] [P2-2] fail-closed non-null malformed/revoked dungeon.stairsPos and living-party guard', () => {
    const baseRun = createRun(16904, {
      starterParty: [{ speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const px = 4;
    const py = 4;
    const emptyDungeon = {
      ...baseRun.dungeon,
      playerPos: { x: px, y: py },
      stairsPos: { x: 1, y: 1 },
      stairsUnlocked: true,
      shrines: [],
      sanctuaries: [],
      vaults: [],
      altars: [],
      eliteTrials: [],
      secretRooms: [],
    };
    const emptyState: RunState = {
      ...baseRun,
      phase: 'explore',
      battle: null,
      dungeon: emptyDungeon,
      floorTheme: undefined,
    };

    // 6. [P2-2] Fail-closed non-null malformed / revoked dungeon.stairsPos (must NOT fall through to shrine!)
    const revStairs = Proxy.revocable({ x: 1, y: 1 }, {});
    revStairs.revoke();
    for (const badStairs of [
      revStairs.proxy,
      { x: 'bad', y: 1 },
      [],
      'stairs',
      Object.defineProperty({}, 'x', {
        get() {
          throw new Error('boom stairs x');
        },
      }),
    ]) {
      expect(
        hasUsableExploreInteractTargetAtPlayer({
          ...emptyState,
          dungeon: {
            ...emptyDungeon,
            stairsPos: badStairs as unknown as Point,
            shrines: [{ id: 'sh_under_bad_stairs', pos: { x: px, y: py }, claimed: false }],
          },
        }),
      ).toBe(false);
    }

    // 7. [P2-2] Living party member guard (matches sim/index.ts:8065 hasLivingPartyMember)
    const onUnlockedStairs = {
      ...emptyState,
      dungeon: { ...emptyDungeon, stairsPos: { x: px, y: py }, stairsUnlocked: true },
    };
    const revParty = Proxy.revocable(onUnlockedStairs.party, {});
    revParty.revoke();
    for (const badParty of [
      null,
      undefined,
      revParty.proxy,
      { ...onUnlockedStairs.party, members: [] },
      {
        ...onUnlockedStairs.party,
        members: onUnlockedStairs.party.members.map((m) => ({ ...m, hp: 0 })),
      },
      {
        ...onUnlockedStairs.party,
        members: onUnlockedStairs.party.members.map((m) => ({ ...m, hp: Number.NaN })),
      },
    ]) {
      expect(
        hasUsableExploreInteractTargetAtPlayer({
          ...onUnlockedStairs,
          party: badParty as unknown as RunState['party'],
        }),
      ).toBe(false);
    }
  });
});
