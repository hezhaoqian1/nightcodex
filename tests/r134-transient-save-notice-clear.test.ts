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
import { exportMetaBackupCode } from '../src/save/chronicle';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/progression';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  saveMetaProgress,
  saveRunState,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type Direction,
  type Input,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import type { BattleView, SaveNoticeView, UiViewModel } from '../src/ui/viewModel';

interface ExploreSceneR134Access {
  runState: RunState | null;
  metaProgress: MetaProgress | null;
  currentVm: UiViewModel;
  saveNotice: SaveNoticeView | null;
  saveWriteFailed: boolean;
  runSaveFailed: boolean;
  metaSaveFailed: boolean;
  runSaveDirty: boolean;
  metaSaveDirty: boolean;
  metaProtected: boolean;
  runProtected: boolean;
  persistRun: boolean;
  persistMeta: boolean;
  baseCampOpen: boolean;
  battleEntrance: BattleEntranceDirector;
  battleEntranceExploreVm: UiViewModel | null;
  battleOutroView: BattleView | null;
  battleOutroRemainingSec: number;
  boundOutroUnitIds: Set<string>;
  pendingBossCeremonies: Array<{
    readonly isVictoryCeremony?: boolean;
    remainingSec: number;
    run: () => void;
  }>;
  isPreview: boolean;
  create(): void;
  dispose(): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  update(time: number, delta: number): void;
  refreshViewModel(): void;
  flushSaveManually(): void;
  flushSaveSilently(): void;
  scheduleDebouncedRunSave(): void;
  scheduleDebouncedMetaSave(): void;
  persistHubMetaIfAllowed(nextMeta: MetaProgress): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  handleImportMetaBackup(code: string, mode: 'replace' | 'merge'): { readonly ok: boolean };
  canInteractWithExploreStage(): boolean;
}

class FakeEl {
  public readonly tagName: string;
  public _className = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public value = '';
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
  readonly storage: Map<string, string>;
  readonly restore: () => void;
}

let activeEnv: InstalledTestEnv | null = null;

function installTestEnv(search = ''): InstalledTestEnv {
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
    location: { search },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    localStorage: localStorageMock,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as { localStorage?: unknown }).localStorage = localStorageMock;
  (globalThis as { document?: unknown }).document = {
    body: new FakeEl('body'),
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as { Node?: unknown }).Node = FakeEl;
  (globalThis as { Element?: unknown }).Element = FakeEl;
  (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeEl;
  (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = FakeEl;
  (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = FakeEl;

  const env: InstalledTestEnv = {
    storage,
    restore: () => {
      const restoreProp = (key: string, orig: unknown): void => {
        if (orig === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          (globalThis as Record<string, unknown>)[key] = orig;
        }
      };
      restoreProp('window', origWindow);
      restoreProp('document', origDocument);
      restoreProp('localStorage', origLocalStorage);
      restoreProp('Node', origNode);
      restoreProp('Element', origElement);
      restoreProp('HTMLElement', origHTMLElement);
      restoreProp('HTMLButtonElement', origHTMLButtonElement);
      restoreProp('HTMLCanvasElement', origHTMLCanvasElement);
    },
  };
  activeEnv = env;
  return env;
}

afterEach(() => {
  vi.useRealTimers();
  activeEnv?.restore();
  activeEnv = null;
});

function makeKey(
  code: string,
  opts?: { readonly repeat?: boolean },
): { readonly event: KeyboardEvent; readonly isDefaultPrevented: () => boolean } {
  let prevented = false;
  const event = {
    code,
    key: code,
    repeat: opts?.repeat === true,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: null,
    preventDefault() {
      prevented = true;
    },
  } as unknown as KeyboardEvent;
  return { event, isDefaultPrevented: () => prevented };
}

const ALL_DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'up', dx: 0, dy: -1 },
];

function findSafeExploreMoveDir(state: RunState): Direction {
  for (const { dir } of ALL_DIRS) {
    const next = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (
      next.phase === 'explore' &&
      next.floor === state.floor &&
      next.lastEvents.some((ev) => ev.type === 'moved')
    ) {
      return dir;
    }
  }
  throw new Error('Could not find a safe explore move direction');
}

function findBlockedMoveDir(state: RunState): Direction {
  for (const { dir } of ALL_DIRS) {
    const next = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (
      next.phase === 'explore' &&
      next.floor === state.floor &&
      next.lastEvents.length > 0 &&
      next.lastEvents.every((ev) => ev.type === 'move_blocked')
    ) {
      return dir;
    }
  }
  // Walk until adjacent to a wall
  let cur = state;
  const visited = new Set<string>([`${cur.dungeon.playerPos.x},${cur.dungeon.playerPos.y}`]);
  for (let steps = 0; steps < 40; steps += 1) {
    for (const { dir } of ALL_DIRS) {
      const probe = step(cur, { type: 'move', dir }, CONTENT_PACK);
      if (
        probe.phase === 'explore' &&
        probe.lastEvents.length > 0 &&
        probe.lastEvents.every((ev) => ev.type === 'move_blocked')
      ) {
        return dir;
      }
    }
    let advanced = false;
    for (const { dir } of ALL_DIRS) {
      const next = step(cur, { type: 'move', dir }, CONTENT_PACK);
      const key = `${next.dungeon.playerPos.x},${next.dungeon.playerPos.y}`;
      if (next.phase === 'explore' && !visited.has(key)) {
        visited.add(key);
        cur = next;
        advanced = true;
        break;
      }
    }
    if (!advanced) break;
  }
  throw new Error('Could not find a wall-blocked direction');
}

function walkToWallAdjacentState(seed: number): {
  readonly state: RunState;
  readonly blockedDir: Direction;
  readonly openDir: Direction;
} {
  let cur = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const visited = new Set<string>([`${cur.dungeon.playerPos.x},${cur.dungeon.playerPos.y}`]);
  for (let i = 0; i < 60; i += 1) {
    let blockedDir: Direction | null = null;
    let openDir: Direction | null = null;
    for (const { dir } of ALL_DIRS) {
      const next = step(cur, { type: 'move', dir }, CONTENT_PACK);
      if (
        next.phase === 'explore' &&
        next.floor === cur.floor &&
        next.lastEvents.length > 0 &&
        next.lastEvents.every((ev) => ev.type === 'move_blocked')
      ) {
        blockedDir = dir;
      } else if (
        next.phase === 'explore' &&
        next.floor === cur.floor &&
        next.lastEvents.some((ev) => ev.type === 'moved')
      ) {
        openDir = dir;
      }
    }
    if (blockedDir !== null && openDir !== null) {
      return { state: cur, blockedDir, openDir };
    }
    let moved = false;
    for (const { dir } of ALL_DIRS) {
      const next = step(cur, { type: 'move', dir }, CONTENT_PACK);
      const key = `${next.dungeon.playerPos.x},${next.dungeon.playerPos.y}`;
      if (next.phase === 'explore' && next.floor === cur.floor && !visited.has(key)) {
        visited.add(key);
        cur = next;
        moved = true;
        break;
      }
    }
    if (!moved) break;
  }
  return {
    state: cur,
    blockedDir: findBlockedMoveDir(cur),
    openDir: findSafeExploreMoveDir(cur),
  };
}

function findEncounterApproach(
  seed = 3,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
): { readonly preState: RunState; readonly triggerDir: Direction } {
  let st = createRun(seed, {
    starterParty,
    maxFloors: 5,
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
    for (const entry of ALL_DIRS) {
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

describe('[R134][R133-Play-2] Transient saveNotice auto-clear, sticky warn preservation & Battle Outro Escape polish', () => {
  it('preserves resumed tone="saved" boot notice on boot & no-op wall bump, then auto-clears on first genuine gameplay step and clears HUD whisper bar', () => {
    installTestEnv('?resume=1');
    const meta = createDefaultMetaProgress(CONTENT_PACK);
    expect(saveMetaProgress(meta, undefined, undefined, { content: CONTENT_PACK }).ok).toBe(true);
    const { state: savedRun, blockedDir, openDir } = walkToWallAdjacentState(13401);
    expect(saveRunState(savedRun).ok).toBe(true);

    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR134Access;
    try {
      scene.create();
      expect(scene.saveNotice?.tone).toBe('saved');
      expect(scene.saveNotice?.text).toContain('已续接存档');
      expect(scene.currentVm.saveNotice).toEqual(scene.saveNotice);

      const whisperBar = uiContainer.findByClass('nc-whisper-bar');
      expect(whisperBar).not.toBeNull();
      expect(whisperBar!.hidden).toBe(false);
      expect(whisperBar!.textContent).toContain('已续接存档');
      expect(whisperBar!.classList.contains('nc-whisper-bar--saved')).toBe(true);

      // No-op wall bump (move_blocked) must NOT prematurely clear the resumed boot notice
      scene.dispatch({ type: 'move', dir: blockedDir });
      expect(scene.saveNotice?.tone).toBe('saved');
      expect(scene.saveNotice?.text).toContain('已续接存档');
      expect(scene.currentVm.saveNotice).toEqual(scene.saveNotice);

      // First genuine gameplay step MUST clear transient tone='saved' notice
      scene.dispatch({ type: 'move', dir: openDir });
      expect(scene.saveNotice).toBeNull();
      expect(scene.currentVm.saveNotice).toBeUndefined();
      expect(whisperBar!.textContent).not.toContain('已续接存档');
      expect(whisperBar!.classList.contains('nc-whisper-bar--saved')).toBe(false);

      // Manual save confirmation (tone='saved') also clears cleanly on next genuine step
      scene.flushSaveManually();
      expect(scene.saveNotice?.tone).toBe('saved');
      expect(scene.saveNotice?.text).toContain('进度已保存');
      const nextOpenDir = findSafeExploreMoveDir(scene.runState!);
      scene.dispatch({ type: 'move', dir: nextOpenDir });
      expect(scene.saveNotice).toBeNull();
      expect(scene.currentVm.saveNotice).toBeUndefined();
    } finally {
      scene.dispose();
    }

    // meta_loaded boot notice (no saved run, healthy saved meta) also clears on first genuine step
    {
      installTestEnv('');
      const meta = createDefaultMetaProgress(CONTENT_PACK);
      expect(saveMetaProgress(meta, undefined, undefined, { content: CONTENT_PACK }).ok).toBe(true);
      const scene = new ExploreScene() as unknown as ExploreSceneR134Access;
      try {
        expect(scene.saveNotice?.tone).toBe('saved');
        expect(scene.saveNotice?.text).toContain('已恢复兽谱');
        const openDir = findSafeExploreMoveDir(scene.runState!);
        scene.dispatch({ type: 'move', dir: openDir });
        expect(scene.saveNotice).toBeNull();
        expect(scene.currentVm.saveNotice).toBeUndefined();
      } finally {
        scene.dispose();
      }
    }

    // Mid-battle resume: action_ignored preserves saveNotice; genuine battle skill clears it
    {
      installTestEnv('?resume=1');
      expect(
        saveMetaProgress(createDefaultMetaProgress(CONTENT_PACK), undefined, undefined, {
          content: CONTENT_PACK,
        }).ok,
      ).toBe(true);
      const { preState, triggerDir } = findEncounterApproach(3);
      const battleRun = step(preState, { type: 'move', dir: triggerDir }, CONTENT_PACK);
      expect(battleRun.phase).toBe('battle');
      expect(saveRunState(battleRun).ok).toBe(true);

      const scene = new ExploreScene() as unknown as ExploreSceneR134Access;
      try {
        expect(scene.saveNotice?.tone).toBe('saved');
        expect(scene.saveNotice?.text).toContain('已续接存档');

        // Switching to the already-active member emits action_ignored -> notice stays intact
        scene.dispatch({ type: 'switch_active', memberIndex: battleRun.party.activeIndex });
        expect(scene.saveNotice?.tone).toBe('saved');
        expect(scene.saveNotice?.text).toContain('已续接存档');

        // Genuine skill turn clears transient resume notice
        scene.dispatch({ type: 'use_skill', skillIndex: 0 });
        expect(scene.saveNotice).toBeNull();
        expect(scene.currentVm.saveNotice).toBeUndefined();
      } finally {
        scene.dispose();
      }
    }
  });

  it('NEVER auto-clears tone="warn" notices (metaProtected, dual-protected, run_degraded) on gameplay steps, critical run writes, or restart; clears metaProtected warn on backup recovery', () => {
    // (a) Corrupted meta + persistRun=true: metaProtected warn MUST stay sticky across moves, battle entry write, and launchHubRun!
    {
      const env = installTestEnv('');
      env.storage.set(META_STORAGE_KEY, '{corrupted-meta-json');

      const uiContainer = new FakeEl('div');
      const scene = new ExploreScene({
        uiContainer: uiContainer as unknown as HTMLElement,
      }) as unknown as ExploreSceneR134Access;
      try {
        scene.create();
        expect(scene.metaProtected).toBe(true);
        expect(scene.persistRun).toBe(true);
        expect(scene.saveWriteFailed).toBe(false);
        expect(scene.saveNotice?.tone).toBe('warn');
        const originalWarnText = scene.saveNotice!.text;

        // Genuine explore step must preserve tone='warn'
        const openDir = findSafeExploreMoveDir(scene.runState!);
        scene.dispatch({ type: 'move', dir: openDir });
        expect(scene.saveNotice).toEqual({ tone: 'warn', text: originalWarnText });
        expect(scene.currentVm.saveNotice).toEqual({ tone: 'warn', text: originalWarnText });

        // Critical transition (entering battle -> synchronous RUN_STORAGE_KEY write.ok) must preserve metaProtected warn!
        const { preState, triggerDir } = findEncounterApproach(13402);
        scene.runState = preState;
        scene.refreshViewModel();
        scene.dispatch({ type: 'move', dir: triggerDir });
        expect(scene.runState?.phase).toBe('battle');
        expect(scene.saveNotice).toEqual({ tone: 'warn', text: originalWarnText });

        // Restart / launchHubRun (runWrite.ok) must ALSO preserve metaProtected warn until meta is healed!
        scene.launchHubRun({ seedOverride: 13403 });
        expect(scene.saveNotice).toEqual({ tone: 'warn', text: originalWarnText });

        // Importing a valid meta backup lifts metaProtected and clears the protection warning cleanly
        const validBackup = exportMetaBackupCode(createDefaultMetaProgress(CONTENT_PACK), {
          content: CONTENT_PACK,
        });
        expect(validBackup.ok).toBe(true);
        if (!validBackup.ok) throw new Error('Expected valid backup export');
        const imported = scene.handleImportMetaBackup(validBackup.code, 'replace');
        expect(imported.ok).toBe(true);
        expect(scene.metaProtected).toBe(false);
        expect(scene.saveNotice).toBeNull();
      } finally {
        scene.dispose();
      }
    }

    // (b) Dual-protected (corrupted meta + non-standard abyssal run): warn notice stays sticky across genuine moves
    {
      const env = installTestEnv('');
      const nonStandardRun = createRun(13404, {
        starterParty: [{ speciesId: 'echo_eave' }],
        difficultyId: 'abyssal',
        startingRelicIds: ['relic_night_lantern'],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(saveRunState(nonStandardRun).ok).toBe(true);
      env.storage.set(META_STORAGE_KEY, '{corrupted-meta');

      const scene = new ExploreScene() as unknown as ExploreSceneR134Access;
      try {
        expect(scene.metaProtected).toBe(true);
        expect(scene.runProtected).toBe(true);
        expect(scene.saveNotice?.tone).toBe('warn');
        const dualWarn = scene.saveNotice!;

        const openDir = findSafeExploreMoveDir(scene.runState!);
        scene.dispatch({ type: 'move', dir: openDir });
        expect(scene.saveNotice).toEqual(dualWarn);
      } finally {
        scene.dispose();
      }
    }

    // (c) Degraded run save (corrupted RUN_STORAGE_KEY, healthy meta): tone='warn' stays sticky across genuine moves
    {
      const env = installTestEnv('');
      expect(
        saveMetaProgress(createDefaultMetaProgress(CONTENT_PACK), undefined, undefined, {
          content: CONTENT_PACK,
        }).ok,
      ).toBe(true);
      env.storage.set(RUN_STORAGE_KEY, '{corrupted-run');

      const scene = new ExploreScene() as unknown as ExploreSceneR134Access;
      try {
        expect(scene.saveNotice?.tone).toBe('warn');
        expect(scene.saveNotice?.text).toContain('局内存档异常已清理');
        const runDegradedWarn = scene.saveNotice!;

        const openDir = findSafeExploreMoveDir(scene.runState!);
        scene.dispatch({ type: 'move', dir: openDir });
        expect(scene.saveNotice).toEqual(runDegradedWarn);
      } finally {
        scene.dispose();
      }
    }
  });

  it('strips cleared transient saveNotice from battleEntranceExploreVm when first resumed step triggers an encounter', () => {
    installTestEnv('?resume=1');
    expect(
      saveMetaProgress(createDefaultMetaProgress(CONTENT_PACK), undefined, undefined, {
        content: CONTENT_PACK,
      }).ok,
    ).toBe(true);
    const { preState, triggerDir } = findEncounterApproach(13405);
    expect(saveRunState(preState).ok).toBe(true);

    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR134Access;
    try {
      scene.create();
      expect(scene.saveNotice?.tone).toBe('saved');
      expect(scene.saveNotice?.text).toContain('已续接存档');

      // Step 1 immediately enters battle: saveNotice clears AND battleEntranceExploreVm must NOT resurrect it!
      scene.dispatch({ type: 'move', dir: triggerDir });
      expect(scene.runState?.phase).toBe('battle');
      expect(scene.saveNotice).toBeNull();
      expect(scene.currentVm.saveNotice).toBeUndefined();
      expect(scene.battleEntrance.isActive()).toBe(true);
      expect(scene.battleEntranceExploreVm).not.toBeNull();
      expect(scene.battleEntranceExploreVm?.saveNotice ?? null).toBeNull();

      const whisperBar = uiContainer.findByClass('nc-whisper-bar');
      expect(whisperBar?.textContent ?? '').not.toContain('已续接存档');
    } finally {
      scene.dispose();
    }
  });

  it('clears transient tone="saved" notice on launchHubRun even in isolated ?seed= mode where persistRun is false', () => {
    installTestEnv('?seed=13406');
    const scene = new ExploreScene() as unknown as ExploreSceneR134Access;
    try {
      expect(scene.persistRun).toBe(false);
      scene.flushSaveManually();
      expect(scene.saveNotice?.tone).toBe('saved');
      expect(scene.saveNotice?.text).toContain('隔离试玩模式');

      scene.launchHubRun({ seedOverride: 13407 });
      expect(scene.saveNotice).toBeNull();
      expect(scene.currentVm.saveNotice).toBeUndefined();
    } finally {
      scene.dispose();
    }
  });

  it('[Task 2] Escape immediately dismisses active explore-phase battleOutroView with 0 ticks consumed while keeping battle-overlapping keys blocked and flushing Boss victory ceremonies', () => {
    installTestEnv('?seed=13408');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR134Access;
    try {
      scene.create();
      const { preState, triggerDir } = findEncounterApproach(3);
      const battleBase = step(preState, { type: 'move', dir: triggerDir }, CONTENT_PACK);
      expect(battleBase.phase).toBe('battle');
      const ally0 = battleBase.party.members[0]!;
      const enemy0 = battleBase.battle!.enemies[0]!;

      const lethalState: RunState = {
        ...battleBase,
        party: {
          ...battleBase.party,
          members: [{ ...ally0, hp: 200, maxHp: 200, atk: 120, spd: 80 }],
        },
        battle: {
          ...battleBase.battle!,
          enemies: [{ ...enemy0, hp: 1, maxHp: 50, shield: 0, spd: 1 }],
        },
      };
      scene.runState = lethalState;
      scene.refreshViewModel();

      // Deliver killing blow -> explore phase with active 0.74s outro
      scene.dispatch({ type: 'use_skill', skillIndex: 0 });
      expect(scene.runState!.phase).toBe('explore');
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.5);
      expect(scene.battleOutroView).not.toBeNull();
      expect(scene.canInteractWithExploreStage()).toBe(false);
      const tickAtKill = scene.runState!.tick;

      // Queue a synthetic boss victory ceremony to verify Escape flushes it cleanly like natural expiry
      let victoryCeremonyFlushed = false;
      scene.pendingBossCeremonies.push({
        isVictoryCeremony: true,
        remainingSec: 0.4,
        run: () => {
          victoryCeremonyFlushed = true;
        },
      });

      // Battle-overlapping keys MUST remain blocked during active outro (r6/r97 contract)
      for (const blockedCode of ['Space', 'Enter', 'NumpadEnter', 'KeyJ'] as const) {
        const key = makeKey(blockedCode);
        scene.onKeyDown(key.event);
        expect(scene.battleOutroRemainingSec, `${blockedCode} must stay blocked`).toBeGreaterThan(0.5);
        expect(scene.runState!.tick).toBe(tickAtKill);
      }

      // Escape immediately dismisses the outro in place with 0 ticks consumed and unlocks explore clicks
      const esc = makeKey('Escape');
      scene.onKeyDown(esc.event);
      expect(esc.isDefaultPrevented()).toBe(true);
      expect(scene.battleOutroRemainingSec).toBe(0);
      expect(scene.battleOutroView).toBeNull();
      expect(scene.boundOutroUnitIds.size).toBe(0);
      expect(scene.runState!.tick).toBe(tickAtKill);
      expect(victoryCeremonyFlushed).toBe(true);
      expect(scene.canInteractWithExploreStage()).toBe(true);

      // Guard checks: Escape must NOT dismiss outro in terminal victory phase or preview mode
      scene.runState = { ...scene.runState!, phase: 'victory' };
      scene.battleOutroRemainingSec = 0.5;
      scene.onKeyDown(makeKey('Escape').event);
      expect(scene.battleOutroRemainingSec).toBe(0.5);

      scene.runState = { ...scene.runState!, phase: 'explore' };
      scene.isPreview = true;
      scene.onKeyDown(makeKey('Escape').event);
      expect(scene.battleOutroRemainingSec).toBe(0.5);
    } finally {
      scene.dispose();
    }
  });

  it('[R134-R2][P1-1] clears stale SAVE_WRITE_FAILED_NOTICE_TEXT across all storage recovery paths and on explore dispatch once !saveWriteFailed without wiping protection warns', () => {
    const SAVE_WRITE_FAILED_TEXT = '▲ 本地存储不可用 · 进度仅暂存内存';

    // (a) flushSaveSilently (normal + Base Camp), persistHubMetaIfAllowed, handleImportMetaBackup (!wasMetaProtected), and dispatch fallback
    {
      const env = installTestEnv('');
      expect(
        saveMetaProgress(createDefaultMetaProgress(CONTENT_PACK), undefined, undefined, {
          content: CONTENT_PACK,
        }).ok,
      ).toBe(true);
      const scene = new ExploreScene() as unknown as ExploreSceneR134Access;
      try {
        // 1. flushSaveSilently main branch recovery clears SAVE_WRITE_FAILED_NOTICE_TEXT
        scene.saveWriteFailed = true;
        scene.runSaveFailed = true;
        scene.metaSaveFailed = false;
        scene.saveNotice = { tone: 'warn', text: SAVE_WRITE_FAILED_TEXT };
        scene.flushSaveSilently();
        expect(scene.saveWriteFailed).toBe(false);
        expect(scene.saveNotice).toBeNull();

        // 2. flushSaveSilently Base Camp branch recovery clears SAVE_WRITE_FAILED_NOTICE_TEXT
        scene.baseCampOpen = true;
        scene.saveWriteFailed = true;
        scene.runSaveDirty = false;
        scene.runSaveFailed = false;
        scene.metaSaveFailed = true;
        scene.saveNotice = { tone: 'warn', text: SAVE_WRITE_FAILED_TEXT };
        scene.flushSaveSilently();
        expect(scene.saveWriteFailed).toBe(false);
        expect(scene.saveNotice).toBeNull();

        // 3. persistHubMetaIfAllowed recovery clears SAVE_WRITE_FAILED_NOTICE_TEXT
        scene.saveWriteFailed = true;
        scene.metaSaveFailed = true;
        scene.runSaveDirty = false;
        scene.runSaveFailed = false;
        scene.saveNotice = { tone: 'warn', text: SAVE_WRITE_FAILED_TEXT };
        scene.persistHubMetaIfAllowed(scene.metaProgress ?? createDefaultMetaProgress(CONTENT_PACK));
        expect(scene.saveWriteFailed).toBe(false);
        expect(scene.saveNotice).toBeNull();

        // 4. handleImportMetaBackup (!wasMetaProtected) recovery clears SAVE_WRITE_FAILED_NOTICE_TEXT
        scene.baseCampOpen = false;
        scene.metaProtected = false;
        scene.runProtected = false;
        scene.runSaveFailed = false;
        scene.saveWriteFailed = true;
        scene.saveNotice = { tone: 'warn', text: SAVE_WRITE_FAILED_TEXT };
        const validBackup = exportMetaBackupCode(createDefaultMetaProgress(CONTENT_PACK), {
          content: CONTENT_PACK,
        });
        expect(validBackup.ok).toBe(true);
        if (!validBackup.ok) throw new Error('Expected valid backup code');
        const imported = scene.handleImportMetaBackup(validBackup.code, 'replace');
        expect(imported.ok).toBe(true);
        expect(scene.saveWriteFailed).toBe(false);
        expect(scene.saveNotice).toBeNull();

        // 5. Defensive dispatch fallback: if saveWriteFailed is already false while stale SAVE_WRITE_FAILED_NOTICE_TEXT lingers, explore move clears it
        scene.saveWriteFailed = false;
        scene.saveNotice = { tone: 'warn', text: SAVE_WRITE_FAILED_TEXT };
        const openDir = findSafeExploreMoveDir(scene.runState!);
        scene.dispatch({ type: 'move', dir: openDir });
        expect(scene.saveNotice).toBeNull();
        expect(scene.currentVm.saveNotice).toBeUndefined();
      } finally {
        scene.dispose();
        void env;
      }
    }

    // (b) scheduleDebouncedRunSave & scheduleDebouncedMetaSave clear stale SAVE_WRITE_FAILED_NOTICE_TEXT even if wasFailed === false, while NEVER wiping metaProtected warn
    {
      vi.useFakeTimers();
      installTestEnv('');
      expect(
        saveMetaProgress(createDefaultMetaProgress(CONTENT_PACK), undefined, undefined, {
          content: CONTENT_PACK,
        }).ok,
      ).toBe(true);
      const scene = new ExploreScene() as unknown as ExploreSceneR134Access;
      try {
        // Debounced run save (non-terminal) with wasFailed === false & stale SAVE_WRITE_FAILED_NOTICE_TEXT
        scene.saveWriteFailed = false;
        scene.runSaveFailed = false;
        scene.metaSaveFailed = false;
        scene.saveNotice = { tone: 'warn', text: SAVE_WRITE_FAILED_TEXT };
        scene.scheduleDebouncedRunSave();
        vi.advanceTimersByTime(400);
        expect(scene.saveNotice).toBeNull();

        // Debounced run save (terminal) with wasFailed === false & stale SAVE_WRITE_FAILED_NOTICE_TEXT
        const savedExploreState = scene.runState!;
        scene.runState = { ...savedExploreState, phase: 'gameover' };
        scene.saveWriteFailed = false;
        scene.runSaveFailed = false;
        scene.metaSaveFailed = false;
        scene.saveNotice = { tone: 'warn', text: SAVE_WRITE_FAILED_TEXT };
        scene.scheduleDebouncedRunSave();
        vi.advanceTimersByTime(400);
        expect(scene.saveNotice).toBeNull();
        scene.runState = savedExploreState;

        // Debounced meta save with wasFailed === false & stale SAVE_WRITE_FAILED_NOTICE_TEXT
        scene.saveWriteFailed = false;
        scene.runSaveFailed = false;
        scene.metaSaveFailed = false;
        scene.saveNotice = { tone: 'warn', text: SAVE_WRITE_FAILED_TEXT };
        scene.scheduleDebouncedMetaSave();
        vi.advanceTimersByTime(400);
        expect(scene.saveNotice).toBeNull();

        // Control: metaProtected warn MUST NEVER be wiped by debounced run save recovery!
        const protectedNotice: SaveNoticeView = {
          tone: 'warn',
          text: '▲ 兽谱存档异常（原槽已保护）· 已开新夜潜并仅存局内',
        };
        scene.metaProtected = true;
        scene.saveWriteFailed = true;
        scene.runSaveFailed = true;
        scene.metaSaveFailed = false;
        scene.saveNotice = protectedNotice;
        scene.scheduleDebouncedRunSave();
        vi.advanceTimersByTime(400);
        expect(scene.saveWriteFailed).toBe(false);
        expect(scene.saveNotice).toEqual(protectedNotice);
      } finally {
        scene.dispose();
        vi.useRealTimers();
      }
    }
  });

  it('[R134-R2][P2-1] battleEntranceExploreVm syncs to new warn saveNotice instead of leaking stale saved notice when step-1 encounter save fails', () => {
    const SAVE_WRITE_FAILED_TEXT = '▲ 本地存储不可用 · 进度仅暂存内存';
    installTestEnv('?resume=1');
    expect(
      saveMetaProgress(createDefaultMetaProgress(CONTENT_PACK), undefined, undefined, {
        content: CONTENT_PACK,
      }).ok,
    ).toBe(true);
    const { preState, triggerDir } = findEncounterApproach(13405);
    expect(saveRunState(preState).ok).toBe(true);

    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as ExploreSceneR134Access;
    try {
      scene.create();
      expect(scene.saveNotice?.tone).toBe('saved');
      expect(scene.saveNotice?.text).toContain('已续接存档');

      // Fail RUN_STORAGE_KEY on the critical battle-entry save!
      const origSetItem = globalThis.localStorage.setItem;
      globalThis.localStorage.setItem = (key: string, value: string): void => {
        if (key === RUN_STORAGE_KEY) {
          throw new Error('QuotaExceededError on RUN battle entry');
        }
        origSetItem(key, value);
      };

      scene.dispatch({ type: 'move', dir: triggerDir });
      expect(scene.runState?.phase).toBe('battle');
      expect(scene.saveWriteFailed).toBe(true);
      expect(scene.saveNotice).toEqual({ tone: 'warn', text: SAVE_WRITE_FAILED_TEXT });
      expect(scene.battleEntrance.isActive()).toBe(true);
      expect(scene.battleEntranceExploreVm).not.toBeNull();
      expect(scene.battleEntranceExploreVm?.saveNotice).toEqual({
        tone: 'warn',
        text: SAVE_WRITE_FAILED_TEXT,
      });

      const whisperBar = uiContainer.findByClass('nc-whisper-bar');
      expect(whisperBar).not.toBeNull();
      expect(whisperBar!.textContent).toBe(SAVE_WRITE_FAILED_TEXT);
      expect(whisperBar!.textContent).not.toContain('已续接存档');
      expect(whisperBar!.classList.contains('nc-whisper-bar--warn')).toBe(true);
      expect(whisperBar!.classList.contains('nc-whisper-bar--saved')).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('[R134-R2][P2-2] launchHubRun refreshes stale prior-run/settlement metaProtected and runProtected warn notices into accurate fresh-run notices', () => {
    // (a) metaProtected + persistRun=true: mid-run manual save & settled manual save must refresh cleanly on launchHubRun
    {
      const env = installTestEnv('');
      env.storage.set(META_STORAGE_KEY, '{corrupted-meta-r134-p2-2');
      const scene = new ExploreScene() as unknown as ExploreSceneR134Access;
      try {
        expect(scene.metaProtected).toBe(true);
        expect(scene.persistRun).toBe(true);
        const expectedFreshNotice: SaveNoticeView = {
          tone: 'warn',
          text: '▲ 兽谱存档异常（原槽已保护）· 已开新夜潜并仅存局内',
        };
        expect(scene.saveNotice).toEqual(expectedFreshNotice);

        // Advance genuine steps and click manual save -> step-specific warn notice
        const stepDir1 = findSafeExploreMoveDir(scene.runState!);
        scene.dispatch({ type: 'move', dir: stepDir1 });
        const stepDir2 = findSafeExploreMoveDir(scene.runState!);
        scene.dispatch({ type: 'move', dir: stepDir2 });
        const expectedSteps = scene.runState!.stats.stepsTaken;
        expect(expectedSteps).toBeGreaterThanOrEqual(2);
        scene.flushSaveManually();
        expect(scene.saveNotice?.tone).toBe('warn');
        expect(scene.saveNotice?.text).toContain(`局内已保存 · 第1/5层 ${expectedSteps}步`);

        // Restart into brand-new Floor 1 step 0 run -> MUST refresh to fresh-run notice, never leaking prior steps or '局内已保存'!
        scene.launchHubRun({ seedOverride: 13420 });
        expect(scene.saveNotice).toEqual(expectedFreshNotice);
        expect(scene.currentVm.saveNotice).toEqual(expectedFreshNotice);
        expect(scene.saveNotice?.text).not.toContain('局内已保存');

        // Simulate settled run manual save -> '本局已结算（原兽谱槽已保护）'
        scene.runState = { ...scene.runState!, phase: 'gameover' };
        scene.flushSaveManually();
        expect(scene.saveNotice).toEqual({
          tone: 'warn',
          text: '本局已结算（原兽谱槽已保护）',
        });

        // Launch new run -> MUST refresh to fresh-run notice, never leaking '本局已结算'!
        scene.launchHubRun({ seedOverride: 13421 });
        expect(scene.saveNotice).toEqual(expectedFreshNotice);
        expect(scene.currentVm.saveNotice).toEqual(expectedFreshNotice);
        expect(scene.saveNotice?.text).not.toContain('本局已结算');
      } finally {
        scene.dispose();
      }
    }

    // (b) Dual-protected (metaProtected && runProtected, !persistRun): stale manual-save warn refreshes to fresh-run dual-protected notice
    {
      const env = installTestEnv('');
      const nonStandardRun = createRun(13422, {
        starterParty: [{ speciesId: 'echo_eave' }],
        difficultyId: 'abyssal',
        startingRelicIds: ['relic_night_lantern'],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      expect(saveRunState(nonStandardRun).ok).toBe(true);
      env.storage.set(META_STORAGE_KEY, '{corrupted-meta-dual-p2-2');

      const scene = new ExploreScene() as unknown as ExploreSceneR134Access;
      try {
        expect(scene.metaProtected).toBe(true);
        expect(scene.runProtected).toBe(true);
        expect(scene.persistRun).toBe(false);
        const expectedDualFreshNotice: SaveNoticeView = {
          tone: 'warn',
          text: '▲ 兽谱异常（原兽谱与局内原槽已保护）· 临时记录启程',
        };
        expect(scene.saveNotice).toEqual(expectedDualFreshNotice);

        scene.flushSaveManually();
        expect(scene.saveNotice?.text).toContain('无法覆写本地存档');

        scene.launchHubRun({ seedOverride: 13423 });
        expect(scene.saveNotice).toEqual(expectedDualFreshNotice);
        expect(scene.currentVm.saveNotice).toEqual(expectedDualFreshNotice);
        expect(scene.saveNotice?.text).not.toContain('无法覆写');
      } finally {
        scene.dispose();
      }
    }
  });

  it('preserves protected ExploreScene.ts static anchors, zero forbidden terms, and zero literal star glyphs', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const testSrc = fs.readFileSync(__filename, 'utf8');

    // Protected anchor: boundOutroUnitIds.clear() within dispatchStart + 470 (strictly <= 500)
    const dispatchStart = sceneSrc.indexOf('private dispatch(');
    expect(dispatchStart).toBeGreaterThan(-1);
    const boundClearIdx = sceneSrc.indexOf('this.boundOutroUnitIds.clear();', dispatchStart);
    expect(boundClearIdx).toBeGreaterThan(dispatchStart);
    expect(boundClearIdx - dispatchStart).toBeLessThanOrEqual(470);
    expect(sceneSrc.slice(dispatchStart, dispatchStart + 500)).toContain(
      'this.boundOutroUnitIds.clear();',
    );

    // Protected anchor: settlementOverlay?.isOpen() in onUseSkill
    const onUseSkillIdx = sceneSrc.indexOf('onUseSkill:');
    expect(onUseSkillIdx).toBeGreaterThan(-1);
    expect(sceneSrc.slice(onUseSkillIdx, onUseSkillIdx + 700)).toContain(
      'settlementOverlay?.isOpen()',
    );

    // Protected anchor: R63 pactReplaceModal.open({ window
    const openIdx = sceneSrc.indexOf('this.pactReplaceModal.open({');
    expect(openIdx).toBeGreaterThan(-1);
    expect(sceneSrc.slice(Math.max(0, openIdx - 600), openIdx)).toContain('pactReplaceModal');

    // Originality & star glyph redlines
    expect(findForbiddenTerm(testSrc)).toBeNull();
    expect(testSrc).not.toMatch(/[\u2605\u2606]/);
    expect(sceneSrc).not.toMatch(/[\u2605\u2606]/);
  });
});
