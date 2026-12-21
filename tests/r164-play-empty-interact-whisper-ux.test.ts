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
import {
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import * as exploreSceneHelpers from '../src/scenes/exploreSceneHelpers';
import {
  createRun,
  stateHash,
  step,
  type DungeonFloor,
  type FloorThemeRuntimeState,
  type Input,
  type Point,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { computeFloorTelemetry } from '../src/ui/floorTelemetry';
import type { UiViewModel } from '../src/ui/viewModel';

interface ExploreSceneR164Access {
  runState: RunState | null;
  currentVm: UiViewModel | null;
  exploreEmptyInteractWhisper: string | null;
  codexModal: { isOpen(): boolean; close(): void } | null;
  create(): void;
  dispose(): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  onKeyDown(ev: KeyboardEvent): void;
  refreshViewModel(): void;
  toggleCodex(): void;
  launchHubRun(options?: { ensureMeta?: boolean; seedOverride?: number }): void;
  openBaseCampFromSettlement(): void;
  rehydrateStateForRecreate(): void;
  clearTransientFloorAndBattleRefs(): void;
}

const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

function assertCleanConciseWhisper(line: string, label: string): void {
  expect(line.length, `${label}: non-empty`).toBeGreaterThan(0);
  expect(line.includes('\u2605'), `${label}: no star glyph`).toBe(false);
  expect(findForbiddenTerm(line), `${label}: forbidden term`).toBeNull();
  expect(line, `${label}: no modern slang`).not.toMatch(SLANG_RE);
  expect(line, `${label}: no English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(line, `${label}: no undefined`).not.toContain('undefined');
  expect(line, `${label}: no NaN`).not.toContain('NaN');
  const body = line.replace(/^#\d+\s+/, '');
  expect(body.length, `${label}: body <= 28 chars for 1-line whisper bar`).toBeLessThanOrEqual(28);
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

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  get className(): string {
    return this._className;
  }

  set className(val: string) {
    this._className = val;
  }

  get isConnected(): boolean {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (cur.tagName === 'BODY' || cur.tagName === 'HOST') {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  get textContent(): string {
    if (this.children.length === 0) {
      return this._text;
    }
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this._text = val;
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children = [];
  }

  get classList() {
    return {
      add: (...cls: string[]) => {
        const set = new Set(this._className.split(/\s+/).filter(Boolean));
        for (const c of cls) set.add(c);
        this._className = [...set].join(' ');
      },
      remove: (...cls: string[]) => {
        const drop = new Set(cls);
        this._className = this._className
          .split(/\s+/)
          .filter((c) => c.length > 0 && !drop.has(c))
          .join(' ');
      },
      toggle: (cls: string, force?: boolean) => {
        const set = new Set(this._className.split(/\s+/).filter(Boolean));
        const want = force ?? !set.has(cls);
        if (want) set.add(cls);
        else set.delete(cls);
        this._className = [...set].join(' ');
        return want;
      },
      contains: (cls: string) => this._className.split(/\s+/).includes(cls),
    };
  }

  appendChild(child: FakeEl): FakeEl {
    if (child.parentNode !== null) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: Array<FakeEl | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        this._text += node;
      } else {
        this.appendChild(node);
      }
    }
  }

  removeChild(child: FakeEl): FakeEl {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    for (const n of nodes) this.appendChild(n);
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  findByClass(token: string): FakeEl | null {
    if (this.classList.contains(token)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(token);
      if (hit !== null) return hit;
    }
    return null;
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }

  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }

  addEventListener(type: string, fn: (ev?: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev?: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  focus(): void {
    if (typeof document !== 'undefined') {
      (document as unknown as { activeElement: unknown }).activeElement = this;
    }
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }

  getContext(): null {
    return null;
  }
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

interface EnvHandle {
  readonly host: FakeEl;
  readonly storage: StorageLike;
  readonly winObj: Record<string, unknown>;
  readonly getWindowListenerCount: () => number;
  readonly restore: () => void;
}

function installBrowserEnv(search: string, storage: StorageLike = createMemoryStorage()): EnvHandle {
  const prevWin = (globalThis as { window?: unknown }).window;
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;

  const body = new FakeEl('body');
  const host = new FakeEl('host');
  body.appendChild(host);

  const winListeners = new Map<string, Array<(ev?: unknown) => void>>();
  const docObj = {
    body,
    documentElement: body,
    activeElement: body as unknown,
    createElement: (tag: string) => new FakeEl(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const winObj: Record<string, unknown> = {
    location: { search },
    localStorage: storage,
    document: docObj,
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
    addEventListener: (type: string, fn: (ev?: unknown) => void) => {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev?: unknown) => void) => {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };

  Object.defineProperty(globalThis, 'window', { value: winObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: docObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });

  return {
    host,
    storage,
    winObj,
    getWindowListenerCount: () => {
      let total = 0;
      for (const list of winListeners.values()) total += list.length;
      return total;
    },
    restore: () => {
      if (prevWin === undefined) delete (globalThis as { window?: unknown }).window;
      else Object.defineProperty(globalThis, 'window', { value: prevWin, configurable: true, writable: true });
      if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
      else Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true, writable: true });
      if (prevStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
      else Object.defineProperty(globalThis, 'localStorage', { value: prevStorage, configurable: true, writable: true });
    },
  };
}

function makeKeyEvent(code: string, key = ''): KeyboardEvent {
  return {
    code,
    key,
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    target: null,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    stopImmediatePropagation: vi.fn(),
  } as unknown as KeyboardEvent;
}

function buildControlledExploreRun(
  seed: number,
  options?: {
    readonly playerPos?: Point;
    readonly stairsUnlocked?: boolean;
    readonly isBossFloor?: boolean;
    readonly dungeonPatch?: Partial<DungeonFloor>;
    readonly floorTheme?: FloorThemeRuntimeState;
    readonly statePatch?: Partial<RunState>;
  },
): RunState {
  const base = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
    shrineChoiceMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    trapMode: true,
    floorThemeMode: true,
    dedupeFloorEncounters: true,
    battleRewardMode: true,
    relicSynergyMode: true,
    eliteTrialMode: true,
    altarMode: true,
    secretRoomMode: true,
  });

  const width = 11;
  const height = 7;
  const tiles = new Array<DungeonFloor['tiles'][number]>(width * height).fill('wall');
  const explored = new Array<boolean>(width * height).fill(false);
  const visible = new Array<boolean>(width * height).fill(false);
  for (let x = 1; x <= 9; x += 1) {
    const idx = 3 * width + x;
    tiles[idx] = x === 9 ? 'stairs_down' : 'floor';
    explored[idx] = true;
    visible[idx] = true;
  }

  const dungeon: DungeonFloor = {
    ...base.dungeon,
    width,
    height,
    tiles,
    explored,
    visible,
    isBossFloor: options?.isBossFloor ?? false,
    stairsUnlocked: options?.stairsUnlocked ?? true,
    playerPos: options?.playerPos ?? { x: 4, y: 3 },
    stairsPos: { x: 9, y: 3 },
    encounters: [],
    shrines: [],
    sanctuaries: [],
    vaults: [],
    altars: [],
    eliteTrials: [],
    traps: [],
    secretRooms: [],
    ...(options?.dungeonPatch ?? {}),
  };

  return {
    ...base,
    dungeon,
    ...(options?.floorTheme !== undefined ? { floorTheme: options.floorTheme } : {}),
    ...(options?.statePatch ?? {}),
  };
}

let activeEnv: EnvHandle | null = null;
let activeScene: ExploreSceneR164Access | null = null;

afterEach(() => {
  try {
    activeScene?.dispose();
  } catch {
    // Cleanup best-effort
  }
  activeScene = null;
  activeEnv?.restore();
  activeEnv = null;
});

describe('[R162-Play-1] Empty & spent-POI explore [E]/[Enter] interact whisper UX', () => {
  it('reproduces live seeds 20270217 & 20270221: pressing [E]/[Enter]/self-click on empty explore tile shows concise stairs-unlocked whisper, updates .nc-whisper-bar, preserves stateHash & save, and clears on move/lifecycle', () => {
    for (const seed of [20270217, 20270221] as const) {
      const storage = createMemoryStorage();
      activeEnv = installBrowserEnv(`?new=1&seed=${seed}`, storage);
      const winKeysBefore = Object.keys(activeEnv.winObj).sort();

      const scene = new ExploreScene({
        uiContainer: activeEnv.host as unknown as HTMLElement,
      }) as unknown as ExploreSceneR164Access;
      activeScene = scene;
      scene.create();

      const bootState = scene.runState!;
      expect(bootState.seed).toBe(seed);
      expect(bootState.phase).toBe('explore');
      expect(bootState.dungeon.stairsUnlocked).toBe(true);
      const bootStairsIdx =
        bootState.dungeon.stairsPos.y * bootState.dungeon.width +
        bootState.dungeon.stairsPos.x;
      expect(bootState.dungeon.explored[bootStairsIdx]).toBe(false);
      expect(computeFloorTelemetry(bootState.dungeon).stairsLabel).toBe('石阶·未寻');

      // Verify stateHash parity against canonical sim step on empty start tile
      const expectedAfterInteract = step(bootState, { type: 'interact' }, CONTENT_PACK);
      expect(expectedAfterInteract.lastEvents).toEqual([
        {
          type: 'interacted',
          floor: bootState.floor,
          pos: bootState.dungeon.playerPos,
        },
      ]);

      // Press [E] on empty tile -> immediate concise whisper in VM and .nc-whisper-bar!
      // Stairs are NOT yet revealed (石阶·未寻), so whisper guides player to keep exploring instead of referencing minimap stairs.
      scene.onKeyDown(makeKeyEvent('KeyE', 'e'));
      expect(stateHash(scene.runState!)).toBe(stateHash(expectedAfterInteract));

      const whisperBar = activeEnv.host.findByClass('nc-whisper-bar')!;
      expect(whisperBar).not.toBeNull();
      expect(whisperBar.hidden).toBe(false);

      const line1 = scene.currentVm?.latestEventLine ?? '';
      assertCleanConciseWhisper(line1, `seed=${seed} empty [E]`);
      expect(line1).toContain('此处无可交互地标 · 继续探索寻找通往下层石阶');
      expect(line1).not.toContain('小地图石阶');
      expect(whisperBar.textContent).toBe(line1);

      // Press [Enter] again -> tick increments and whisper responds cleanly
      scene.onKeyDown(makeKeyEvent('Enter', 'Enter'));
      const line2 = scene.currentVm?.latestEventLine ?? '';
      assertCleanConciseWhisper(line2, `seed=${seed} empty [Enter]`);
      expect(line2).toContain('此处无可交互地标 · 继续探索寻找通往下层石阶');
      expect(line2).not.toContain('小地图石阶');
      expect(line2).not.toBe(line1);
      expect(whisperBar.textContent).toBe(line2);

      // NumpadEnter -> { type: 'interact' } -> also emits crisp whisper
      scene.onKeyDown(makeKeyEvent('NumpadEnter', 'Enter'));
      const line3 = scene.currentVm?.latestEventLine ?? '';
      assertCleanConciseWhisper(line3, `seed=${seed} NumpadEnter`);
      expect(line3).toContain('此处无可交互地标 · 继续探索寻找通往下层石阶');
      expect(line3).not.toContain('小地图石阶');
      expect(line3).not.toBe(line2);
      expect(whisperBar.textContent).toBe(line3);

      // Pure-UI Codex modal hides & restores whisper bar cleanly
      scene.toggleCodex();
      expect(scene.codexModal?.isOpen()).toBe(true);
      expect(whisperBar.hidden).toBe(true);
      scene.codexModal!.close();
      expect(whisperBar.hidden).toBe(false);
      expect(whisperBar.textContent).toBe(line3);

      // Save & load round-trip strictly valid with exact stateHash parity
      const saveRes = saveRunState(scene.runState!, storage);
      expect(saveRes.ok).toBe(true);
      const loadRes = loadRunSave(storage);
      expect(loadRes.status).toBe('ok');
      if (loadRes.status === 'ok') {
        expect(stateHash(loadRes.data.state)).toBe(stateHash(scene.runState!));
      }

      // Once stairs tile is revealed on this same run (石阶·已启), [E] guides to minimap stairs
      const revealedExplored = scene.runState!.dungeon.explored.slice();
      revealedExplored[bootStairsIdx] = true;
      scene.runState = {
        ...scene.runState!,
        dungeon: {
          ...scene.runState!.dungeon,
          explored: revealedExplored,
        },
      };
      expect(computeFloorTelemetry(scene.runState.dungeon).stairsLabel).toBe('石阶·已启');
      scene.onKeyDown(makeKeyEvent('KeyE', 'e'));
      const revealedLine = scene.currentVm?.latestEventLine ?? '';
      assertCleanConciseWhisper(revealedLine, `seed=${seed} revealed empty [E]`);
      expect(revealedLine).toContain('此处无可交互地标 · 循小地图石阶可前往下层');
      expect(whisperBar.textContent).toBe(revealedLine);

      // Subsequent move clears the transient empty-interact whisper
      const beforePos = scene.runState!.dungeon.playerPos;
      for (const dir of ['right', 'left', 'down', 'up'] as const) {
        scene.dispatch({ type: 'move', dir });
        if (
          scene.runState!.dungeon.playerPos.x !== beforePos.x ||
          scene.runState!.dungeon.playerPos.y !== beforePos.y
        ) {
          break;
        }
      }
      expect(scene.exploreEmptyInteractWhisper).toBeNull();
      expect(scene.currentVm?.latestEventLine ?? '').not.toContain('此处无可交互地标');

      // Dispose clears listeners and leaks zero window keys
      scene.dispose();
      activeScene = null;
      expect(scene.exploreEmptyInteractWhisper).toBeNull();
      expect(activeEnv.getWindowListenerCount()).toBe(0);
      expect(Object.keys(activeEnv.winObj).sort()).toEqual(winKeysBefore);
      activeEnv.restore();
      activeEnv = null;
    }
  });

  it('distinguishes empty tile vs ALL 8 spent/resolved POI types under both stairsUnlocked=true and stairsUnlocked=false, and stays silent on locked stairs / pending offers / non-explore phases', () => {
    const storage = createMemoryStorage();
    activeEnv = installBrowserEnv('?new=1&seed=16401', storage);

    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneR164Access;
    activeScene = scene;
    scene.create();

    const pos: Point = { x: 4, y: 3 };

    // 1. Empty tile with stairsUnlocked=false -> directs player to landmarks or stairs
    scene.runState = buildControlledExploreRun(16401, {
      playerPos: pos,
      stairsUnlocked: false,
      isBossFloor: true,
    });
    scene.refreshViewModel();
    scene.dispatch({ type: 'interact' });
    const emptyLockedLine = scene.currentVm?.latestEventLine ?? '';
    assertCleanConciseWhisper(emptyLockedLine, 'empty tile stairs locked');
    expect(emptyLockedLine).toContain('此处无可交互地标，请移至古坛、宝库或石阶处按 [E]');

    // 2. All 8 spent/resolved POI kinds with stairsUnlocked=true AND stairsUnlocked=false
    const spentCases: ReadonlyArray<{
      readonly label: string;
      readonly dungeonPatch?: Partial<DungeonFloor>;
      readonly floorTheme?: FloorThemeRuntimeState;
    }> = [
      {
        label: 'claimed shrine',
        dungeonPatch: { shrines: [{ id: 'sh_1', pos, claimed: true }] },
      },
      {
        label: 'used sanctuary',
        dungeonPatch: { sanctuaries: [{ id: 'sanc_1', pos, used: true }] },
      },
      {
        label: 'opened vault',
        dungeonPatch: { vaults: [{ id: 'vault_1', pos, opened: true, alertRadius: 4 }] },
      },
      {
        label: 'used altar',
        dungeonPatch: {
          altars: [{ id: 'alt_1', pos, kind: 'vitality_pact', used: true, hpCostPct: 20 }],
        },
      },
      {
        label: 'resolved elite trial',
        dungeonPatch: {
          eliteTrials: [
            {
              id: 'et_1',
              pos,
              kind: 'ember_crucible',
              rewardKind: 'rare_relic',
              resolved: true,
            },
          ],
        },
      },
      {
        label: 'revealed & claimed secret room',
        dungeonPatch: {
          secretRooms: [
            {
              id: 'sr_1',
              crackedWallPos: { x: 4, y: 2 },
              pos,
              chamberTiles: [pos],
              kind: 'relic_cache',
              revealed: true,
              claimed: true,
            },
          ],
        },
      },
      {
        label: 'kindled 1F courtyard hearth',
        floorTheme: {
          ruleId: 'standard_lantern',
          turn: 3,
          courtyardHearths: [
            {
              id: 'hearth_1',
              pos,
              roomId: 0,
              state: 'kindled',
              turnsRemaining: 5,
              kindledRadius: 5,
              emberRadius: 3,
            },
          ],
        },
      },
      {
        label: 'embers 1F courtyard hearth',
        floorTheme: {
          ruleId: 'standard_lantern',
          turn: 8,
          courtyardHearths: [
            {
              id: 'hearth_2',
              pos,
              roomId: 0,
              state: 'embers',
              turnsRemaining: 0,
              kindledRadius: 5,
              emberRadius: 3,
            },
          ],
        },
      },
      {
        label: 'lit 2F stele brazier',
        floorTheme: {
          ruleId: 'stele_mist',
          turn: 4,
          steleBraziers: [
            {
              id: 'brazier_1',
              pos,
              roomId: 0,
              state: 'lit',
              turnsRemaining: 6,
              lightRadius: 4,
              alertRadius: 4,
            },
          ],
        },
      },
      {
        label: 'spent 2F stele brazier',
        floorTheme: {
          ruleId: 'stele_mist',
          turn: 12,
          steleBraziers: [
            {
              id: 'brazier_2',
              pos,
              roomId: 0,
              state: 'spent',
              turnsRemaining: 0,
              lightRadius: 4,
              alertRadius: 4,
            },
          ],
        },
      },
    ];

    for (const tc of spentCases) {
      // stairsUnlocked = true -> spent POI + stairs hint
      scene.runState = buildControlledExploreRun(16401, {
        playerPos: pos,
        stairsUnlocked: true,
        ...(tc.dungeonPatch !== undefined ? { dungeonPatch: tc.dungeonPatch } : {}),
        ...(tc.floorTheme !== undefined ? { floorTheme: tc.floorTheme } : {}),
      });
      scene.refreshViewModel();
      scene.dispatch({ type: 'interact' });
      const unlockedLine = scene.currentVm?.latestEventLine ?? '';
      assertCleanConciseWhisper(unlockedLine, `${tc.label} (stairsUnlocked=true)`);
      expect(unlockedLine, `${tc.label} unlocked`).toContain('此处古迹已启闭 · 循小地图石阶可下潜');

      // stairsUnlocked = false -> spent POI concise hint
      scene.runState = buildControlledExploreRun(16401, {
        playerPos: pos,
        stairsUnlocked: false,
        isBossFloor: true,
        ...(tc.dungeonPatch !== undefined ? { dungeonPatch: tc.dungeonPatch } : {}),
        ...(tc.floorTheme !== undefined ? { floorTheme: tc.floorTheme } : {}),
      });
      scene.refreshViewModel();
      scene.dispatch({ type: 'interact' });
      const lockedLine = scene.currentVm?.latestEventLine ?? '';
      assertCleanConciseWhisper(lockedLine, `${tc.label} (stairsUnlocked=false)`);
      expect(lockedLine, `${tc.label} locked`).toContain('此处古迹已启闭，无须再探');
    }

    // 3. Unrevealed secret room at playerPos MUST NOT leak as a spent landmark!
    scene.runState = buildControlledExploreRun(16401, {
      playerPos: pos,
      stairsUnlocked: true,
      dungeonPatch: {
        secretRooms: [
          {
            id: 'sr_hidden',
            crackedWallPos: { x: 4, y: 2 },
            pos,
            chamberTiles: [pos],
            kind: 'relic_cache',
            revealed: false,
            claimed: true,
          },
        ],
      },
    });
    scene.refreshViewModel();
    scene.dispatch({ type: 'interact' });
    expect(scene.currentVm?.latestEventLine ?? '').toContain('此处无可交互地标');
    expect(scene.currentVm?.latestEventLine ?? '').not.toContain('此处古迹已启闭');

    // 4. Disabled mode flags MUST NOT misclassify leftover POI nodes as spent
    scene.runState = buildControlledExploreRun(16401, {
      playerPos: pos,
      stairsUnlocked: false,
      dungeonPatch: {
        vaults: [{ id: 'v_off', pos, opened: true, alertRadius: 4 }],
        altars: [{ id: 'a_off', pos, kind: 'vitality_pact', used: true, hpCostPct: 20 }],
        sanctuaries: [{ id: 's_off', pos, used: true }],
        eliteTrials: [
          { id: 't_off', pos, kind: 'echo_duel', rewardKind: 'rare_relic', resolved: true },
        ],
      },
      statePatch: {
        vaultMode: false,
        altarMode: false,
        sanctuaryMode: false,
        eliteTrialMode: false,
      },
    });
    scene.refreshViewModel();
    scene.dispatch({ type: 'interact' });
    expect(scene.currentVm?.latestEventLine ?? '').toContain('此处无可交互地标');

    // 5. Boss-locked stairs -> preserves boss_locks_stairs whisper, exploreEmptyInteractWhisper stays null
    scene.runState = buildControlledExploreRun(16401, {
      playerPos: { x: 9, y: 3 },
      stairsUnlocked: false,
      isBossFloor: true,
    });
    scene.refreshViewModel();
    scene.dispatch({ type: 'interact' });
    expect(scene.exploreEmptyInteractWhisper).toBeNull();
    expect(scene.currentVm?.latestEventLine ?? '').toContain('镇守尚未解除');

    // 6. Pending explore offer (e.g. pendingVaultId) -> preserves pending choice whisper, stays null
    scene.runState = buildControlledExploreRun(16401, {
      playerPos: pos,
      stairsUnlocked: true,
      dungeonPatch: { vaults: [{ id: 'v_pending', pos, opened: false, alertRadius: 4 }] },
      statePatch: { pendingVaultId: 'v_pending' },
    });
    scene.refreshViewModel();
    scene.dispatch({ type: 'interact' });
    expect(scene.exploreEmptyInteractWhisper).toBeNull();
    expect(scene.currentVm?.latestEventLine ?? '').not.toContain('此处无可交互地标');
    expect(scene.currentVm?.latestEventLine ?? '').not.toContain('此处古迹已启闭');

    // 7. Battle phase / floor descent / baseCamp / restart / recreate / clearTransientFloorAndBattleRefs clear whisper
    scene.runState = buildControlledExploreRun(16401, {
      playerPos: { x: 8, y: 3 },
      stairsUnlocked: true,
    });
    scene.refreshViewModel();
    scene.dispatch({ type: 'interact' });
    expect(scene.exploreEmptyInteractWhisper).not.toBeNull();

    // Entering battle clears whisper and battle-phase interact stays silent
    scene.runState = buildControlledExploreRun(16401, {
      playerPos: { x: 4, y: 3 },
      dungeonPatch: {
        encounters: [
          {
            id: 'enc_b',
            speciesId: 'corrode_moss',
            pos: { x: 5, y: 3 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 0,
            resolved: false,
          },
        ],
      },
    });
    scene.refreshViewModel();
    scene.dispatch({ type: 'interact' });
    expect(scene.exploreEmptyInteractWhisper).not.toBeNull();
    scene.dispatch({ type: 'move', dir: 'right' });
    expect(scene.runState!.phase).toBe('battle');
    expect(scene.exploreEmptyInteractWhisper).toBeNull();
    scene.dispatch({ type: 'interact' });
    expect(scene.exploreEmptyInteractWhisper).toBeNull();
    expect(scene.runState!.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'interact', reason: 'not_in_explore_phase' },
    ]);
    expect(scene.currentVm?.latestEventLine ?? '').not.toContain('此处无可交互地标');
    expect(scene.currentVm?.latestEventLine ?? '').not.toContain('此处古迹已启闭');

    // Descent clears whisper
    scene.runState = buildControlledExploreRun(16401, {
      playerPos: { x: 8, y: 3 },
      stairsUnlocked: true,
    });
    scene.refreshViewModel();
    scene.dispatch({ type: 'interact' });
    expect(scene.exploreEmptyInteractWhisper).not.toBeNull();
    scene.dispatch({ type: 'move', dir: 'right' });
    scene.dispatch({ type: 'interact' }); // stairs -> descend to 2F
    expect(scene.runState!.floor).toBe(2);
    expect(scene.exploreEmptyInteractWhisper).toBeNull();

    // launchHubRun, openBaseCamp, rehydrateStateForRecreate, clearTransientFloorAndBattleRefs all clear it
    scene.exploreEmptyInteractWhisper = 'stale';
    scene.clearTransientFloorAndBattleRefs();
    expect(scene.exploreEmptyInteractWhisper).toBeNull();

    scene.exploreEmptyInteractWhisper = 'stale';
    scene.rehydrateStateForRecreate();
    expect(scene.exploreEmptyInteractWhisper).toBeNull();

    scene.exploreEmptyInteractWhisper = 'stale';
    scene.openBaseCampFromSettlement();
    expect(scene.exploreEmptyInteractWhisper).toBeNull();

    scene.exploreEmptyInteractWhisper = 'stale';
    scene.launchHubRun({ ensureMeta: false, seedOverride: 16402 });
    expect(scene.exploreEmptyInteractWhisper).toBeNull();
  });

  it('hardens pure empty-interact whisper helpers against null, revoked Proxies, throwing getters, and 5M sparse arrays (<50ms)', () => {
    const resolveFn = (
      exploreSceneHelpers as unknown as {
        resolveExploreEmptyInteractWhisper?: (
          prevState: RunState | null | undefined,
          nextState: RunState | null | undefined,
        ) => string | null;
        hasSpentExploreLandmarkAtPos?: (
          state: RunState | null | undefined,
          px: number,
          py: number,
        ) => boolean;
        formatExploreEmptyInteractWhisper?: (options: {
          readonly tick?: unknown;
          readonly spentPoi: boolean;
          readonly stairsUnlocked: boolean;
        }) => string;
      }
    ).resolveExploreEmptyInteractWhisper;
    const spentFn = (
      exploreSceneHelpers as unknown as {
        hasSpentExploreLandmarkAtPos?: (
          state: RunState | null | undefined,
          px: number,
          py: number,
        ) => boolean;
      }
    ).hasSpentExploreLandmarkAtPos;
    const formatFn = (
      exploreSceneHelpers as unknown as {
        formatExploreEmptyInteractWhisper?: (options: {
          readonly tick?: unknown;
          readonly spentPoi: boolean;
          readonly stairsUnlocked: boolean;
        }) => string;
      }
    ).formatExploreEmptyInteractWhisper;

    expect(typeof resolveFn).toBe('function');
    expect(typeof spentFn).toBe('function');
    expect(typeof formatFn).toBe('function');

    // 1. Format checks & malformed ticks
    for (const variant of [
      { tick: 12, spentPoi: false, stairsUnlocked: true },
      { tick: 12, spentPoi: false, stairsUnlocked: false },
      { tick: 12, spentPoi: true, stairsUnlocked: true },
      { tick: 12, spentPoi: true, stairsUnlocked: false },
      { tick: 0, spentPoi: false, stairsUnlocked: true },
      { tick: Number.NaN, spentPoi: true, stairsUnlocked: false },
      { tick: Number.POSITIVE_INFINITY, spentPoi: false, stairsUnlocked: false },
      { tick: -7, spentPoi: true, stairsUnlocked: true },
    ]) {
      const formatted = formatFn!(variant);
      assertCleanConciseWhisper(formatted, JSON.stringify(variant));
    }
    expect(formatFn!({ tick: 0, spentPoi: true, stairsUnlocked: false })).toBe(
      '此处古迹已启闭，无须再探',
    );
    expect(formatFn!({ tick: 9, spentPoi: true, stairsUnlocked: true })).toBe(
      '#9 此处古迹已启闭 · 循小地图石阶可下潜',
    );

    const base = buildControlledExploreRun(16403);
    const interactedNext: RunState = {
      ...base,
      tick: 5,
      lastEvents: [{ type: 'interacted', floor: 1, pos: base.dungeon.playerPos }],
    };

    // 2. Revoked Proxies fail closed cleanly
    const revPrev = Proxy.revocable(base, {});
    const revNext = Proxy.revocable(interactedNext, {});
    const revDungeon = Proxy.revocable(interactedNext.dungeon, {});
    const revPos = Proxy.revocable(interactedNext.dungeon.playerPos, {});
    const revList = Proxy.revocable([], {});
    const revTheme = Proxy.revocable(
      { ruleId: 'standard_lantern', turn: 1, courtyardHearths: [] },
      {},
    );
    revPrev.revoke();
    revNext.revoke();
    revDungeon.revoke();
    revPos.revoke();
    revList.revoke();
    revTheme.revoke();

    expect(resolveFn!(null, interactedNext)).toBeNull();
    expect(resolveFn!(base, null)).toBeNull();
    expect(resolveFn!(revPrev.proxy, interactedNext)).toBeNull();
    expect(resolveFn!(base, revNext.proxy)).toBeNull();
    expect(
      resolveFn!(base, {
        ...interactedNext,
        dungeon: revDungeon.proxy,
      }),
    ).toBeNull();
    expect(
      resolveFn!(base, {
        ...interactedNext,
        dungeon: { ...interactedNext.dungeon, playerPos: revPos.proxy },
      }),
    ).toBeNull();
    expect(
      resolveFn!(base, {
        ...interactedNext,
        lastEvents: revList.proxy as unknown as readonly SimEvent[],
      }),
    ).toBeNull();

    // Hostile throwing getters inside dungeon / POI arrays / floorTheme fail closed without throwing
    const hostileDungeon = {
      ...interactedNext.dungeon,
      shrines: revList.proxy,
      vaults: revList.proxy,
      sanctuaries: revList.proxy,
      altars: revList.proxy,
      eliteTrials: revList.proxy,
      secretRooms: revList.proxy,
    };
    Object.defineProperty(hostileDungeon, 'stairsUnlocked', {
      enumerable: true,
      get() {
        throw new Error('boom stairsUnlocked');
      },
    });
    const hostileResult = resolveFn!(base, {
      ...interactedNext,
      dungeon: hostileDungeon as unknown as DungeonFloor,
      floorTheme: revTheme.proxy as unknown as FloorThemeRuntimeState,
    });
    expect(hostileResult).toBe('#5 此处无可交互地标，请移至古坛、宝库或石阶处按 [E]');

    expect(spentFn!(null, 4, 3)).toBe(false);
    expect(spentFn!(revNext.proxy, 4, 3)).toBe(false);
    expect(spentFn!(base, Number.NaN, 3)).toBe(false);
    expect(
      spentFn!(
        {
          ...interactedNext,
          dungeon: {
            ...interactedNext.dungeon,
            shrines: [
              Object.defineProperty({}, 'pos', {
                enumerable: true,
                get() {
                  throw new Error('boom shrine pos');
                },
              }) as unknown as DungeonFloor['shrines'][number],
            ],
          },
        },
        4,
        3,
      ),
    ).toBe(false);

    // 3. Throwing event type getter or co-emitted suppressing event fails closed to null
    const throwingTypeEv = Object.defineProperty({}, 'type', {
      enumerable: true,
      get() {
        throw new Error('boom ev type');
      },
    });
    expect(
      resolveFn!(base, {
        ...interactedNext,
        lastEvents: [
          { type: 'interacted', floor: 1, pos: base.dungeon.playerPos },
          throwingTypeEv as unknown as SimEvent,
        ],
      }),
    ).toBeNull();
    expect(
      resolveFn!(base, {
        ...interactedNext,
        lastEvents: [
          { type: 'interacted', floor: 1, pos: base.dungeon.playerPos },
          { type: 'action_ignored', inputType: 'interact', reason: 'boss_locks_stairs' },
        ],
      }),
    ).toBeNull();

    // 4. 5,000,000-element sparse arrays complete in < 50ms (sparse lastEvents fails closed to null in O(1); sparse POI lists still resolve cleanly)
    const sparseEvents = new Array<SimEvent>(5_000_000);
    sparseEvents[0] = { type: 'interacted', floor: 1, pos: base.dungeon.playerPos };
    const sparseShrines = new Array<DungeonFloor['shrines'][number]>(5_000_000);
    const sparseHearths = new Array<
      NonNullable<FloorThemeRuntimeState['courtyardHearths']>[number]
    >(5_000_000);
    const t0 = performance.now();
    const sparseEventsRes = resolveFn!(base, {
      ...interactedNext,
      lastEvents: sparseEvents,
    });
    const sparsePoiRes = resolveFn!(base, {
      ...interactedNext,
      dungeon: {
        ...interactedNext.dungeon,
        shrines: sparseShrines,
      },
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 2,
        courtyardHearths: sparseHearths,
      },
    });
    expect(performance.now() - t0).toBeLessThan(50);
    expect(sparseEventsRes).toBeNull();
    expect(sparsePoiRes).toBe('#5 此处无可交互地标 · 循小地图石阶可前往下层');
  });

  it('[R2 Audit P1-1/P1-2/P2-1] hardens formatExploreEmptyInteractWhisper options, strict allowlist hasBareExploreInteractEvent, and fail-closed stairsPos', () => {
    const {
      formatExploreEmptyInteractWhisper,
      resolveExploreEmptyInteractWhisper,
    } = exploreSceneHelpers;
    const base = buildControlledExploreRun(16404);
    const interactedEv: SimEvent = {
      type: 'interacted',
      floor: 1,
      pos: base.dungeon.playerPos,
    };
    const interactedNext: RunState = {
      ...base,
      tick: 7,
      lastEvents: [interactedEv],
    };

    // [P1-1] formatExploreEmptyInteractWhisper guards null/undefined/array/revoked-Proxy/throwing getters & non-boolean strings
    const defaultLockedEmpty = '此处无可交互地标，请移至古坛、宝库或石阶处按 [E]';
    const revOpts = Proxy.revocable({ tick: 4, spentPoi: true, stairsUnlocked: true }, {});
    revOpts.revoke();
    const throwingOpts = {};
    Object.defineProperties(throwingOpts, {
      tick: {
        enumerable: true,
        get() {
          throw new Error('boom tick');
        },
      },
      spentPoi: {
        enumerable: true,
        get() {
          throw new Error('boom spentPoi');
        },
      },
      stairsUnlocked: {
        enumerable: true,
        get() {
          throw new Error('boom stairsUnlocked');
        },
      },
    });

    expect(
      formatExploreEmptyInteractWhisper(null as unknown as Parameters<typeof formatExploreEmptyInteractWhisper>[0]),
    ).toBe(defaultLockedEmpty);
    expect(
      formatExploreEmptyInteractWhisper(undefined as unknown as Parameters<typeof formatExploreEmptyInteractWhisper>[0]),
    ).toBe(defaultLockedEmpty);
    expect(
      formatExploreEmptyInteractWhisper([] as unknown as Parameters<typeof formatExploreEmptyInteractWhisper>[0]),
    ).toBe(defaultLockedEmpty);
    expect(formatExploreEmptyInteractWhisper(revOpts.proxy)).toBe(defaultLockedEmpty);
    expect(
      formatExploreEmptyInteractWhisper(
        throwingOpts as unknown as Parameters<typeof formatExploreEmptyInteractWhisper>[0],
      ),
    ).toBe(defaultLockedEmpty);
    // Truthy non-boolean strings like 'false' must NOT be coerced to true
    expect(
      formatExploreEmptyInteractWhisper({
        tick: 7,
        spentPoi: 'false' as unknown as boolean,
        stairsUnlocked: 'false' as unknown as boolean,
      }),
    ).toBe(`#7 ${defaultLockedEmpty}`);
    expect(
      formatExploreEmptyInteractWhisper({
        tick: 7,
        spentPoi: 1 as unknown as boolean,
        stairsUnlocked: 'yes' as unknown as boolean,
      }),
    ).toBe(`#7 ${defaultLockedEmpty}`);

    // [P1-2] strict allowlist: ANY non-'interacted' own event (including unmapped/future events,
    // malformed null/primitive own elements, or throwing index getter) fails closed to null
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        lastEvents: [
          interactedEv,
          { type: 'future_poi_activated', pos: base.dungeon.playerPos } as unknown as SimEvent,
        ],
      }),
    ).toBeNull();
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        lastEvents: [
          interactedEv,
          {
            type: 'encounter_moved',
            encounterId: 'enc_1',
            from: { x: 1, y: 1 },
            to: { x: 2, y: 1 },
            aiState: 'chasing',
          },
        ],
      }),
    ).toBeNull();
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        lastEvents: [interactedEv, null as unknown as SimEvent],
      }),
    ).toBeNull();
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        lastEvents: [interactedEv, 'raw_string' as unknown as SimEvent],
      }),
    ).toBeNull();
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        lastEvents: [interactedEv, { type: 123 } as unknown as SimEvent],
      }),
    ).toBeNull();
    const throwingElemEvents: unknown[] = [interactedEv];
    Object.defineProperty(throwingElemEvents, 1, {
      enumerable: true,
      get() {
        throw new Error('boom element getter');
      },
    });
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        lastEvents: throwingElemEvents as readonly SimEvent[],
      }),
    ).toBeNull();
    const throwingHasOwnEvents = new Proxy([interactedEv], {
      getOwnPropertyDescriptor(_target, prop) {
        if (prop === '0') {
          throw new Error('boom hasOwnProperty');
        }
        return Reflect.getOwnPropertyDescriptor(_target, prop);
      },
    });
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        lastEvents: throwingHasOwnEvents,
      }),
    ).toBeNull();

    // [P2-1] stairsPos throwing getter, revoked Proxy, primitive, array, or invalid x/y fails closed to null
    const throwingStairsGetterDungeon = { ...interactedNext.dungeon };
    Object.defineProperty(throwingStairsGetterDungeon, 'stairsPos', {
      enumerable: true,
      get() {
        throw new Error('boom stairsPos');
      },
    });
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: throwingStairsGetterDungeon as unknown as DungeonFloor,
      }),
    ).toBeNull();

    const revStairsPos = Proxy.revocable({ x: 9, y: 3 }, {});
    revStairsPos.revoke();
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          stairsPos: revStairsPos.proxy,
        },
      }),
    ).toBeNull();

    const throwingStairsCoord = { y: 3 };
    Object.defineProperty(throwingStairsCoord, 'x', {
      enumerable: true,
      get() {
        throw new Error('boom stairsPos.x');
      },
    });
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          stairsPos: throwingStairsCoord as unknown as Point,
        },
      }),
    ).toBeNull();

    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          stairsPos: [9, 3] as unknown as Point,
        },
      }),
    ).toBeNull();
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          stairsPos: '9,3' as unknown as Point,
        },
      }),
    ).toBeNull();
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          stairsPos: { x: Number.NaN, y: 3 },
        },
      }),
    ).toBeNull();
    // Legitimately absent stairsPos (null/undefined) still renders empty-interact whisper normally
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          stairsPos: undefined as unknown as Point,
        },
      }),
    ).toBe('#7 此处无可交互地标 · 循小地图石阶可前往下层');
  });

  it('[R167-Play-Core-1] aligns empty/spent-POI [E] whisper with computeFloorTelemetry stairs discovery (unrevealed vs revealed, final floor, and adversarial explored/stairsPos hardening <5ms)', () => {
    const {
      formatExploreEmptyInteractWhisper,
      resolveExploreEmptyInteractWhisper,
    } = exploreSceneHelpers;

    // 1. Live playtest seed=20270227 Turn 0: stairsUnlocked=true, explored[stairsIdx]=false, stairsLabel='石阶·未寻'
    const run = createRun(20270227, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      battleRewardMode: true,
      relicSynergyMode: true,
      eliteTrialMode: true,
      altarMode: true,
      secretRoomMode: true,
    });
    const stairsIdx =
      run.dungeon.stairsPos.y * run.dungeon.width + run.dungeon.stairsPos.x;
    expect(run.dungeon.stairsUnlocked).toBe(true);
    expect(run.dungeon.explored[stairsIdx]).toBe(false);
    expect(computeFloorTelemetry(run.dungeon).stairsLabel).toBe('石阶·未寻');

    // Empty ground [E] when stairs unrevealed -> MUST NOT mention 小地图石阶
    const afterEmptyInteract = step(run, { type: 'interact' }, CONTENT_PACK);
    const unrevealedEmptyLine = resolveExploreEmptyInteractWhisper(
      run,
      afterEmptyInteract,
    );
    expect(unrevealedEmptyLine).not.toBeNull();
    assertCleanConciseWhisper(unrevealedEmptyLine!, '20270227 unrevealed empty [E]');
    expect(unrevealedEmptyLine).toContain('此处无可交互地标 · 继续探索寻找通往下层石阶');
    expect(unrevealedEmptyLine).not.toContain('小地图石阶');

    // Spent POI [E] (e.g. kindled 1F courtyard hearth) while stairs still unrevealed -> MUST NOT mention 小地图石阶
    const spentHearthRun: RunState = {
      ...run,
      floorTheme: {
        ruleId: 'standard_lantern',
        turn: 2,
        courtyardHearths: [
          {
            id: 'hearth_r167',
            pos: run.dungeon.playerPos,
            roomId: 0,
            state: 'kindled',
            turnsRemaining: 5,
            kindledRadius: 5,
            emberRadius: 3,
          },
        ],
      },
    };
    const afterSpentUnrevealed = {
      ...spentHearthRun,
      tick: run.tick + 1,
      lastEvents: [
        { type: 'interacted', floor: 1, pos: run.dungeon.playerPos },
      ] as readonly SimEvent[],
    };
    const unrevealedSpentLine = resolveExploreEmptyInteractWhisper(
      spentHearthRun,
      afterSpentUnrevealed,
    );
    expect(unrevealedSpentLine).not.toBeNull();
    assertCleanConciseWhisper(unrevealedSpentLine!, '20270227 unrevealed spent hearth [E]');
    expect(unrevealedSpentLine).toContain('此处古迹已启闭 · 继续探索寻找下层石阶');
    expect(unrevealedSpentLine).not.toContain('小地图石阶');

    // 2. Same 1F 20270227 run AFTER revealing stairsPos (explored[stairsIdx] = true -> 石阶·已启)
    const revealedExplored = run.dungeon.explored.slice();
    revealedExplored[stairsIdx] = true;
    const revealedRun: RunState = {
      ...run,
      dungeon: {
        ...run.dungeon,
        explored: revealedExplored,
      },
    };
    expect(computeFloorTelemetry(revealedRun.dungeon).stairsLabel).toBe('石阶·已启');

    const afterRevealedEmpty = step(revealedRun, { type: 'interact' }, CONTENT_PACK);
    const revealedEmptyLine = resolveExploreEmptyInteractWhisper(
      revealedRun,
      afterRevealedEmpty,
    );
    expect(revealedEmptyLine).not.toBeNull();
    assertCleanConciseWhisper(revealedEmptyLine!, '20270227 revealed empty [E]');
    expect(revealedEmptyLine).toContain('此处无可交互地标 · 循小地图石阶可前往下层');

    const revealedSpentRun: RunState = {
      ...spentHearthRun,
      dungeon: {
        ...spentHearthRun.dungeon,
        explored: revealedExplored,
      },
    };
    const afterRevealedSpent: RunState = {
      ...revealedSpentRun,
      tick: run.tick + 1,
      lastEvents: [
        { type: 'interacted', floor: 1, pos: run.dungeon.playerPos },
      ] as readonly SimEvent[],
    };
    const revealedSpentLine = resolveExploreEmptyInteractWhisper(
      revealedSpentRun,
      afterRevealedSpent,
    );
    expect(revealedSpentLine).not.toBeNull();
    assertCleanConciseWhisper(revealedSpentLine!, '20270227 revealed spent hearth [E]');
    expect(revealedSpentLine).toContain('此处古迹已启闭 · 循小地图石阶可下潜');

    // 2b. Final floor (floor === maxFloors) copy for unrevealed & revealed empty/spent POI
    const finalUnrevealedEmpty = resolveExploreEmptyInteractWhisper(run, {
      ...afterEmptyInteract,
      floor: 5,
      maxFloors: 5,
    });
    assertCleanConciseWhisper(finalUnrevealedEmpty!, 'final floor unrevealed empty');
    expect(finalUnrevealedEmpty).toContain('此处无可交互地标 · 继续探索寻找通关出口');
    expect(finalUnrevealedEmpty).not.toContain('小地图石阶');

    const finalUnrevealedSpent = resolveExploreEmptyInteractWhisper(spentHearthRun, {
      ...afterSpentUnrevealed,
      floor: 5,
      maxFloors: 5,
    });
    assertCleanConciseWhisper(finalUnrevealedSpent!, 'final floor unrevealed spent');
    expect(finalUnrevealedSpent).toContain('此处古迹已启闭 · 继续探索寻找通关出口');
    expect(finalUnrevealedSpent).not.toContain('小地图石阶');

    const finalRevealedEmpty = resolveExploreEmptyInteractWhisper(revealedRun, {
      ...afterRevealedEmpty,
      floor: 5,
      maxFloors: 5,
    });
    assertCleanConciseWhisper(finalRevealedEmpty!, 'final floor revealed empty');
    expect(finalRevealedEmpty).toContain('此处无可交互地标 · 循小地图石阶可前往通关出口');

    const finalRevealedSpent = resolveExploreEmptyInteractWhisper(revealedSpentRun, {
      ...afterRevealedSpent,
      floor: 5,
      maxFloors: 5,
    });
    assertCleanConciseWhisper(finalRevealedSpent!, 'final floor revealed spent');
    expect(finalRevealedSpent).toContain('此处古迹已启闭 · 循小地图石阶可赴通关出口');

    // Locked stairs preserves locked copy regardless of revealed state
    const lockedUnrevealed = resolveExploreEmptyInteractWhisper(run, {
      ...afterEmptyInteract,
      dungeon: { ...run.dungeon, stairsUnlocked: false },
    });
    expect(lockedUnrevealed).toContain('此处无可交互地标，请移至古坛、宝库或石阶处按 [E]');

    // 3. Adversarial revoked Proxy / throwing getter / sparse 2e7 explored array / OOB stairsPos (< 5ms, fail-closed unrevealed)
    const revExplored = Proxy.revocable(revealedExplored.slice(), {});
    revExplored.revoke();

    const throwingExploredGetterDungeon = { ...revealedRun.dungeon };
    Object.defineProperty(throwingExploredGetterDungeon, 'explored', {
      enumerable: true,
      get() {
        throw new Error('boom explored');
      },
    });

    const throwingWidthDungeon = { ...revealedRun.dungeon };
    Object.defineProperty(throwingWidthDungeon, 'width', {
      enumerable: true,
      get() {
        throw new Error('boom width');
      },
    });

    const throwingIdxExplored: unknown[] = revealedExplored.slice();
    Object.defineProperty(throwingIdxExplored, stairsIdx, {
      enumerable: true,
      get() {
        throw new Error('boom explored[stairsIdx]');
      },
    });

    const nonBooleanTruthyExplored: unknown[] = revealedExplored.slice();
    nonBooleanTruthyExplored[stairsIdx] = 'true';

    const sparseUnrevealed = new Array<boolean>(20_000_000);
    const sparseRevealed = new Array<boolean>(20_000_000);
    sparseRevealed[stairsIdx] = true;

    const throwingProxyExplored = new Proxy(new Array<boolean>(20_000_000), {
      getOwnPropertyDescriptor() {
        throw new Error('boom sparse proxy');
      },
    });

    const t0 = performance.now();
    // Revoked Proxy explored -> fail-closed unrevealed
    expect(
      resolveExploreEmptyInteractWhisper(revealedRun, {
        ...afterRevealedEmpty,
        dungeon: {
          ...revealedRun.dungeon,
          explored: revExplored.proxy as unknown as readonly boolean[],
        },
      }),
    ).toBe(`#${afterRevealedEmpty.tick} 此处无可交互地标 · 继续探索寻找通往下层石阶`);

    // Throwing dungeon.explored getter -> fail-closed unrevealed
    expect(
      resolveExploreEmptyInteractWhisper(revealedRun, {
        ...afterRevealedEmpty,
        dungeon: throwingExploredGetterDungeon as unknown as DungeonFloor,
      }),
    ).toBe(`#${afterRevealedEmpty.tick} 此处无可交互地标 · 继续探索寻找通往下层石阶`);

    // Throwing dungeon.width getter -> fail-closed unrevealed
    expect(
      resolveExploreEmptyInteractWhisper(revealedRun, {
        ...afterRevealedEmpty,
        dungeon: throwingWidthDungeon as unknown as DungeonFloor,
      }),
    ).toBe(`#${afterRevealedEmpty.tick} 此处无可交互地标 · 继续探索寻找通往下层石阶`);

    // Throwing explored[stairsIdx] getter -> fail-closed unrevealed
    expect(
      resolveExploreEmptyInteractWhisper(revealedRun, {
        ...afterRevealedEmpty,
        dungeon: {
          ...revealedRun.dungeon,
          explored: throwingIdxExplored as unknown as readonly boolean[],
        },
      }),
    ).toBe(`#${afterRevealedEmpty.tick} 此处无可交互地标 · 继续探索寻找通往下层石阶`);

    // Non-boolean truthy explored[stairsIdx] -> strict boolean, fail-closed unrevealed
    expect(
      resolveExploreEmptyInteractWhisper(revealedRun, {
        ...afterRevealedEmpty,
        dungeon: {
          ...revealedRun.dungeon,
          explored: nonBooleanTruthyExplored as unknown as readonly boolean[],
        },
      }),
    ).toBe(`#${afterRevealedEmpty.tick} 此处无可交互地标 · 继续探索寻找通往下层石阶`);

    // Sparse 2e7 explored array (hole at stairsIdx) -> fail-closed unrevealed
    expect(
      resolveExploreEmptyInteractWhisper(revealedRun, {
        ...afterRevealedEmpty,
        dungeon: {
          ...revealedRun.dungeon,
          explored: sparseUnrevealed,
        },
      }),
    ).toBe(`#${afterRevealedEmpty.tick} 此处无可交互地标 · 继续探索寻找通往下层石阶`);

    // Sparse 2e7 explored array (true at stairsIdx) -> O(1) revealed
    expect(
      resolveExploreEmptyInteractWhisper(revealedRun, {
        ...afterRevealedEmpty,
        dungeon: {
          ...revealedRun.dungeon,
          explored: sparseRevealed,
        },
      }),
    ).toBe(`#${afterRevealedEmpty.tick} 此处无可交互地标 · 循小地图石阶可前往下层`);

    // Sparse 2e7 throwing Proxy explored with stairsPos=undefined -> aborts immediately on i=0
    expect(
      resolveExploreEmptyInteractWhisper(revealedRun, {
        ...afterRevealedEmpty,
        dungeon: {
          ...revealedRun.dungeon,
          stairsPos: undefined as unknown as Point,
          explored: throwingProxyExplored,
        },
      }),
    ).toBe(`#${afterRevealedEmpty.tick} 此处无可交互地标 · 继续探索寻找通往下层石阶`);

    // OOB stairsPos (negative / >= width / >= height) -> fail-closed unrevealed even when tiles has explored stairs_down
    for (const oobPos of [
      { x: -1, y: 0 },
      { x: revealedRun.dungeon.width, y: 0 },
      { x: 0, y: revealedRun.dungeon.height },
      { x: 9999, y: 9999 },
    ] as const) {
      expect(
        resolveExploreEmptyInteractWhisper(revealedRun, {
          ...afterRevealedEmpty,
          dungeon: {
            ...revealedRun.dungeon,
            stairsPos: oobPos,
          },
        }),
      ).toBe(`#${afterRevealedEmpty.tick} 此处无可交互地标 · 继续探索寻找通往下层石阶`);
    }

    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(5);

    // Direct formatExploreEmptyInteractWhisper hardening for stairsRevealed & isFinalFloor
    const throwingFormatOpts = {
      tick: 3,
      spentPoi: false,
      stairsUnlocked: true,
    };
    Object.defineProperties(throwingFormatOpts, {
      stairsRevealed: {
        enumerable: true,
        get() {
          throw new Error('boom stairsRevealed');
        },
      },
      isFinalFloor: {
        enumerable: true,
        get() {
          throw new Error('boom isFinalFloor');
        },
      },
    });
    expect(
      formatExploreEmptyInteractWhisper(
        throwingFormatOpts as unknown as Parameters<typeof formatExploreEmptyInteractWhisper>[0],
      ),
    ).toBe('#3 此处无可交互地标 · 继续探索寻找通往下层石阶');
    expect(
      formatExploreEmptyInteractWhisper({
        tick: 3,
        spentPoi: true,
        stairsUnlocked: true,
        stairsRevealed: 'yes' as unknown as boolean,
        isFinalFloor: 'yes' as unknown as boolean,
      } as unknown as Parameters<typeof formatExploreEmptyInteractWhisper>[0]),
    ).toBe('#3 此处古迹已启闭 · 继续探索寻找下层石阶');
  });

  it('[R167-8][P2] hasBareExploreInteractEvent fails closed on lastEvents.length > 64 (e.g. battle_started at [64]), sparse array holes, and 2e7 sparse arrays in O(1) (<5ms)', () => {
    const { resolveExploreEmptyInteractWhisper } = exploreSceneHelpers;
    const base = buildControlledExploreRun(16708);
    const interactedEv: SimEvent = {
      type: 'interacted',
      floor: 1,
      pos: base.dungeon.playerPos,
    };
    const interactedNext: RunState = {
      ...base,
      tick: 8,
      lastEvents: [interactedEv],
    };

    // Exactly 64 dense 'interacted' events -> still allowed (boundary check)
    const dense64: SimEvent[] = Array.from({ length: 64 }, () => interactedEv);
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        lastEvents: dense64,
      }),
    ).toBe('#8 此处无可交互地标 · 循小地图石阶可前往下层');

    // 64 'interacted' + 'battle_started' at index [64] (length 65 > 64) -> MUST fail closed to null
    const overflowWithBattle: SimEvent[] = [
      ...dense64,
      {
        type: 'battle_started',
        encounterId: 'enc_r167_8',
        speciesId: 'corrode_moss',
        tier: 'common',
      } as unknown as SimEvent,
    ];
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        lastEvents: overflowWithBattle,
      }),
    ).toBeNull();

    // 65 'interacted' events (length 65 > 64) -> fails closed to null
    const overflow65: SimEvent[] = [...dense64, interactedEv];
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        lastEvents: overflow65,
      }),
    ).toBeNull();

    // Sparse array holes (leading, middle, trailing, all-empty) -> MUST fail closed to null
    const leadingHole = new Array<SimEvent>(2);
    leadingHole[1] = interactedEv;
    const trailingHole = new Array<SimEvent>(2);
    trailingHole[0] = interactedEv;
    const middleHole = new Array<SimEvent>(3);
    middleHole[0] = interactedEv;
    middleHole[2] = interactedEv;
    const allHole = new Array<SimEvent>(3);

    for (const sparseCase of [leadingHole, trailingHole, middleHole, allHole]) {
      expect(
        resolveExploreEmptyInteractWhisper(base, {
          ...interactedNext,
          lastEvents: sparseCase,
        }),
      ).toBeNull();
    }

    // 2e7 sparse lastEvents -> O(1) length check fails closed to null in < 5ms
    const sparse2e7 = new Array<SimEvent>(20_000_000);
    sparse2e7[0] = interactedEv;
    const t0 = performance.now();
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        lastEvents: sparse2e7,
      }),
    ).toBeNull();
    expect(performance.now() - t0).toBeLessThan(5);
  });

  it('[R168-6][P2] isExploreStairsDiscovered fails closed on width/height > 128 or non-integer dims (both stairsPos and fallback scan) while preserving exact 128x128 cap accuracy', () => {
    const { resolveExploreEmptyInteractWhisper } = exploreSceneHelpers;
    const base = buildControlledExploreRun(16806);
    const interactedEv: SimEvent = {
      type: 'interacted',
      floor: 1,
      pos: base.dungeon.playerPos,
    };
    const interactedNext: RunState = {
      ...base,
      tick: 11,
      lastEvents: [interactedEv],
    };
    const expectedUnrevealed = '#11 此处无可交互地标 · 继续探索寻找通往下层石阶';
    const expectedRevealed = '#11 此处无可交互地标 · 循小地图石阶可前往下层';

    // 1. Exact bug repro: width=140 > 128, height=4, stairsPos={x:0, y:1}, explored[128]=true, explored[140]=false.
    // Clamping stride to 128 previously read explored[1*128+0] instead of explored[1*140+0] and lied about minimap stairs!
    const wideExplored = new Array<boolean>(140 * 4).fill(false);
    wideExplored[128] = true;
    wideExplored[140] = false;
    const wideTiles = new Array<DungeonFloor['tiles'][number]>(140 * 4).fill('floor');
    wideTiles[140] = 'stairs_down';

    const wideRes = resolveExploreEmptyInteractWhisper(base, {
      ...interactedNext,
      dungeon: {
        ...interactedNext.dungeon,
        width: 140,
        height: 4,
        stairsUnlocked: true,
        stairsPos: { x: 0, y: 1 },
        tiles: wideTiles,
        explored: wideExplored,
      },
    });
    expect(wideRes).toBe(expectedUnrevealed);
    expect(wideRes).not.toContain('循小地图石阶');

    // Even if explored[140] = true on width=140 > 128, fail closed to unrevealed
    const wideExploredAt140 = wideExplored.slice();
    wideExploredAt140[140] = true;
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          width: 140,
          height: 4,
          stairsUnlocked: true,
          stairsPos: { x: 0, y: 1 },
          tiles: wideTiles,
          explored: wideExploredAt140,
        },
      }),
    ).toBe(expectedUnrevealed);

    // Absent-stairsPos fallback scan with width=140 > 128 MUST also fail closed
    const wideFallbackTiles = wideTiles.slice();
    wideFallbackTiles[128] = 'stairs_down';
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          width: 140,
          height: 4,
          stairsUnlocked: true,
          stairsPos: undefined as unknown as Point,
          tiles: wideFallbackTiles,
          explored: wideExplored,
        },
      }),
    ).toBe(expectedUnrevealed);

    // 2. height=140 > 128 (width=4) MUST also fail closed for both stairsPos and absent-stairsPos fallback
    const tallExplored = new Array<boolean>(4 * 140).fill(false);
    tallExplored[4] = true;
    const tallTiles = new Array<DungeonFloor['tiles'][number]>(4 * 140).fill('floor');
    tallTiles[4] = 'stairs_down';

    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          width: 4,
          height: 140,
          stairsUnlocked: true,
          stairsPos: { x: 0, y: 1 },
          tiles: tallTiles,
          explored: tallExplored,
        },
      }),
    ).toBe(expectedUnrevealed);

    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          width: 4,
          height: 140,
          stairsUnlocked: true,
          stairsPos: undefined as unknown as Point,
          tiles: tallTiles,
          explored: tallExplored,
        },
      }),
    ).toBe(expectedUnrevealed);

    // 3. Non-integer dimensions (e.g. 10.5) MUST fail closed instead of flooring stride
    const fracExplored = new Array<boolean>(64).fill(false);
    fracExplored[10] = true;
    fracExplored[4] = true;
    const fracTiles = new Array<DungeonFloor['tiles'][number]>(64).fill('floor');
    fracTiles[10] = 'stairs_down';
    fracTiles[4] = 'stairs_down';

    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          width: 10.5,
          height: 4,
          stairsUnlocked: true,
          stairsPos: { x: 0, y: 1 },
          tiles: fracTiles,
          explored: fracExplored,
        },
      }),
    ).toBe(expectedUnrevealed);

    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          width: 4,
          height: 10.5,
          stairsUnlocked: true,
          stairsPos: { x: 0, y: 1 },
          tiles: fracTiles,
          explored: fracExplored,
        },
      }),
    ).toBe(expectedUnrevealed);

    // 4. Exact cap width=128, height=128 still works accurately for {x:0, y:1} (idx 128), {x:127, y:127} (idx 16383), and fallback scan
    const capCells = 128 * 128;
    const capExploredRow1 = new Array<boolean>(capCells).fill(false);
    capExploredRow1[128] = true;
    const capTiles = new Array<DungeonFloor['tiles'][number]>(capCells).fill('floor');
    capTiles[128] = 'stairs_down';

    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          width: 128,
          height: 128,
          stairsUnlocked: true,
          stairsPos: { x: 0, y: 1 },
          tiles: capTiles,
          explored: capExploredRow1,
        },
      }),
    ).toBe(expectedRevealed);

    const capExploredNeighborsOnly = new Array<boolean>(capCells).fill(false);
    capExploredNeighborsOnly[127] = true;
    capExploredNeighborsOnly[129] = true;
    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          width: 128,
          height: 128,
          stairsUnlocked: true,
          stairsPos: { x: 0, y: 1 },
          tiles: capTiles,
          explored: capExploredNeighborsOnly,
        },
      }),
    ).toBe(expectedUnrevealed);

    const capExploredCorner = new Array<boolean>(capCells).fill(false);
    capExploredCorner[16383] = true;
    const capTilesCorner = new Array<DungeonFloor['tiles'][number]>(capCells).fill('floor');
    capTilesCorner[16383] = 'stairs_down';

    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          width: 128,
          height: 128,
          stairsUnlocked: true,
          stairsPos: { x: 127, y: 127 },
          tiles: capTilesCorner,
          explored: capExploredCorner,
        },
      }),
    ).toBe(expectedRevealed);

    expect(
      resolveExploreEmptyInteractWhisper(base, {
        ...interactedNext,
        dungeon: {
          ...interactedNext.dungeon,
          width: 128,
          height: 128,
          stairsUnlocked: true,
          stairsPos: undefined as unknown as Point,
          tiles: capTilesCorner,
          explored: capExploredCorner,
        },
      }),
    ).toBe(expectedRevealed);
  });

  it('preserves protected ExploreScene anchors, zero forbidden terms, zero star glyphs, and zero deep ../sim/* imports', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const helpersSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/exploreSceneHelpers.ts'),
      'utf8',
    );
    const testSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/r164-play-empty-interact-whisper-ux.test.ts'),
      'utf8',
    );

    const lines = sceneSrc.split(/\r?\n/);
    const maxFloorsLine = lines.findIndex((l) => l.includes('const DEFAULT_MAX_FLOORS = 5;')) + 1;
    expect(maxFloorsLine).toBeGreaterThanOrEqual(1261);
    expect(maxFloorsLine).toBeLessThanOrEqual(1421);

    expect(sceneSrc).toContain('\ninterface PositionedBattleUnit');

    const dispatchIdx = sceneSrc.indexOf('private dispatch(');
    const boundClearIdx = sceneSrc.indexOf('this.boundOutroUnitIds.clear();', dispatchIdx);
    expect(dispatchIdx).toBeGreaterThan(-1);
    expect(boundClearIdx - dispatchIdx).toBeLessThanOrEqual(470);

    const flushIdx = sceneSrc.indexOf('this.flushDeferredBattleTurnAction();');
    const shrineOpenIdx = sceneSrc.indexOf(
      "typeof this.shrineOfferModal?.isOpen === 'function'",
      flushIdx,
    );
    expect(flushIdx).toBeGreaterThan(-1);
    expect(shrineOpenIdx - flushIdx).toBeLessThanOrEqual(700);

    const restartDescendIdx = sceneSrc.indexOf("if (input.type === 'restart' || descended)");
    const railClearIdx = sceneSrc.indexOf('this.railSpriteCache.clear();', restartDescendIdx);
    expect(restartDescendIdx).toBeGreaterThan(-1);
    expect(railClearIdx - restartDescendIdx).toBeLessThanOrEqual(1400);

    for (const [label, src] of [
      ['ExploreScene.ts', sceneSrc],
      ['exploreSceneHelpers.ts', helpersSrc],
      ['r164-play-empty-interact-whisper-ux.test.ts', testSrc],
    ] as const) {
      expect(src.includes('\u2605'), `${label} must not contain star glyph`).toBe(false);
      expect(src, `${label} must not deep-import ../sim/*`).not.toMatch(
        /from\s+['"]\.\.\/sim\/(?!index['"])/,
      );
      expect(findForbiddenTerm(src), `${label} must pass findForbiddenTerm`).toBeNull();
    }
  });
});
