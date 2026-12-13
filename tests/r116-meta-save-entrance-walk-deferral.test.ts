import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserLoopState = {
  running: true,
};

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
      public readonly scale = {
        on: () => {},
        off: () => {},
      };
      public readonly game = {
        canvas: null,
        get loop(): { readonly running: boolean } {
          return { running: phaserLoopState.running };
        },
      };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
    Scale: {
      Events: {
        RESIZE: 'resize',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import type { BattleEntranceDirector } from '../src/render/battleEntrance';
import {
  META_STORAGE_KEY,
  createDefaultMetaProgress,
  loadMetaSave,
  type MetaProgress,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';

interface ExploreSceneMetaDebounceAccess {
  runState: RunState | null;
  metaProgress: MetaProgress | null;
  persistMeta: boolean;
  persistRun: boolean;
  isPreview: boolean;
  cleanedUp: boolean;
  metaSaveDirty: boolean;
  pendingMetaSaveTimer: ReturnType<typeof setTimeout> | null;
  heldMoveDirs: Array<{ readonly code: string; readonly dir: Direction }>;
  exploreAutoWalkHead: number;
  exploreAutoWalkLen: number;
  exploreAutoWalkDirs: Uint8Array;
  exploreAutoWalkStepX: Int16Array;
  exploreAutoWalkStepY: Int16Array;
  battleEntrance?: BattleEntranceDirector;
  hasActiveExploreAutoWalk(): boolean;
  clearExploreAutoWalkPath(markDirty?: boolean): void;
  clearHeldMovement(): void;
  scheduleDebouncedMetaSave(): void;
  flushSaveSilently(): void;
  flushSaveManually(): void;
  teardownResources(disposeAudio: boolean): void;
  handlePageHide: () => void;
  handleVisibilityChange: () => void;
  skipBattleEntrance(redrawNow?: boolean): void;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  update(time: number, delta: number): void;
  dispose(): void;
}

const DIR_TO_KEY: Readonly<Record<Direction, string>> = {
  right: 'ArrowRight',
  left: 'ArrowLeft',
  down: 'ArrowDown',
  up: 'ArrowUp',
};

function makeKey(code: string, repeat = false): KeyboardEvent {
  return {
    code,
    repeat,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {},
  } as unknown as KeyboardEvent;
}

function findEncounterApproachWithNewSeenSpecies(seed: number): {
  readonly preState: RunState;
  readonly triggerDir: Direction;
  readonly expectedSeenCounts: Readonly<Record<string, number>>;
} {
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  let st = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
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
    if (next.phase === 'battle') {
      const prevEntries = st.codex.entries;
      const nextEntries = next.codex.entries;
      const expectedSeenCounts: Record<string, number> = {};
      for (const spId of Object.keys(nextEntries)) {
        const nextCount = nextEntries[spId]?.seenCount ?? 0;
        const prevCount = prevEntries[spId]?.seenCount ?? 0;
        if (nextCount > prevCount) {
          expectedSeenCounts[spId] = nextCount;
        }
      }
      if (Object.keys(expectedSeenCounts).length === 0) {
        throw new Error('Expected cold Battle #1 contact to increment seenCount for at least one species');
      }
      return { preState: st, triggerDir: dir, expectedSeenCounts };
    }
    st = next;
  }
  throw new Error('Failed to reach battle trigger step');
}

function makeFakeAutoWalk(scene: ExploreSceneMetaDebounceAccess): void {
  scene.exploreAutoWalkDirs = new Uint8Array([3, 3, 3]);
  scene.exploreAutoWalkStepX = new Int16Array([2, 3, 4]);
  scene.exploreAutoWalkStepY = new Int16Array([2, 2, 2]);
  scene.exploreAutoWalkHead = 1;
  scene.exploreAutoWalkLen = 3;
}

describe('[R115-1][QA-Perf-ColdBattle1-560ms] scheduleDebouncedMetaSave defers during battleEntrance & active explore movement', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origDocument = (globalThis as { document?: unknown }).document;
  const origLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;

  afterEach(() => {
    vi.useRealTimers();
    phaserLoopState.running = true;
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWindow;
    if (origDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = origDocument;
    if (origLocalStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
    else (globalThis as { localStorage?: unknown }).localStorage = origLocalStorage;
    if (origHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else (globalThis as { HTMLElement?: unknown }).HTMLElement = origHTMLElement;
    if (origHTMLButtonElement === undefined) {
      delete (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
    } else {
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = origHTMLButtonElement;
    }
  });

  function installTestEnv() {
    if (typeof (globalThis as { HTMLElement?: unknown }).HTMLElement === 'undefined') {
      class MockHTMLElement {}
      class MockHTMLButtonElement extends MockHTMLElement {}
      (globalThis as { HTMLElement?: unknown }).HTMLElement = MockHTMLElement;
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = MockHTMLButtonElement;
    }
    const store = new Map<string, string>();
    let metaSetItemCalls = 0;
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (k === META_STORAGE_KEY) {
          metaSetItemCalls += 1;
        }
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };
    const doc = {
      hidden: false,
      visibilityState: 'visible' as 'visible' | 'hidden',
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as { localStorage?: unknown }).localStorage = storage;
    (globalThis as { document?: unknown }).document = doc;
    (globalThis as { window?: unknown }).window = {
      location: { search: '' },
      matchMedia: (query: string) => ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      localStorage: storage,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    return {
      store,
      doc,
      getMetaSetItemCalls: () => metaSetItemCalls,
      resetMetaSetItemCalls: () => {
        metaSetItemCalls = 0;
      },
    };
  }

  function createConfiguredScene(preState: RunState): ExploreSceneMetaDebounceAccess {
    const scene = new ExploreScene() as unknown as ExploreSceneMetaDebounceAccess;
    scene.runState = preState;
    scene.isPreview = false;
    scene.persistMeta = true;
    scene.persistRun = false;
    scene.metaProgress = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      bestFloor: Math.max(1, preState.floor),
      codex: preState.codex,
    };
    scene.metaSaveDirty = false;
    return scene;
  }

  it('defers 350ms scheduleDebouncedMetaSave across cold Battle #1 entrance and flushes cleanly once entrance completes in update()', () => {
    vi.useFakeTimers();
    phaserLoopState.running = true;
    const env = installTestEnv();
    const { preState, triggerDir, expectedSeenCounts } = findEncounterApproachWithNewSeenSpecies(3);
    const scene = createConfiguredScene(preState);
    try {
      env.resetMetaSetItemCalls();

      // Trigger cold Battle #1 contact -> seen-only codex update schedules debounced meta save + starts battleEntrance
      scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

      expect(scene.runState?.phase).toBe('battle');
      expect(scene.battleEntrance?.isActive()).toBe(true);
      expect(scene.metaSaveDirty).toBe(true);
      expect(scene.pendingMetaSaveTimer).not.toBeNull();
      expect(env.getMetaSetItemCalls()).toBe(0);

      // Advance past the 350ms debounce while battleEntrance is still mid-animation (~400ms / 560ms window):
      // MUST defer cleanly (0 synchronous saveMetaProgress calls during entrance!)
      vi.advanceTimersByTime(400);
      expect(scene.battleEntrance?.isActive()).toBe(true);
      expect(env.getMetaSetItemCalls()).toBe(0);
      expect(scene.metaSaveDirty).toBe(true);
      expect(scene.pendingMetaSaveTimer).toBeNull();

      // Step partway through entrance (still active) and advance more timer time -> still 0 writes
      for (let i = 0; i < 15; i += 1) {
        scene.update(1000 + i * 16.67, 16.67);
      }
      expect(scene.battleEntrance?.isActive()).toBe(true);
      vi.advanceTimersByTime(400);
      expect(env.getMetaSetItemCalls()).toBe(0);
      expect(scene.metaSaveDirty).toBe(true);

      // Finish battleEntrance in update() -> transitions active -> inactive and re-arms debounced meta save
      for (let i = 15; i < 90 && scene.battleEntrance?.isActive(); i += 1) {
        scene.update(1000 + i * 16.67, 16.67);
      }
      expect(scene.battleEntrance?.isActive()).toBe(false);
      expect(env.getMetaSetItemCalls()).toBe(0);
      expect(scene.metaSaveDirty).toBe(true);
      expect(scene.pendingMetaSaveTimer).not.toBeNull();

      // Let the re-armed 350ms timer fire -> persists newly seen Battle #1 species ONCE!
      vi.advanceTimersByTime(360);
      expect(env.getMetaSetItemCalls()).toBe(1);
      expect(scene.metaSaveDirty).toBe(false);
      expect(scene.pendingMetaSaveTimer).toBeNull();

      const loaded = loadMetaSave(undefined, { content: CONTENT_PACK });
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        for (const [spId, minSeenCount] of Object.entries(expectedSeenCounts)) {
          const entry = loaded.data.codex.entries[spId];
          expect(
            entry?.seenCount ?? 0,
            `persisted codex must include incremented seenCount for ${spId}`,
          ).toBeGreaterThanOrEqual(minSeenCount);
        }
      }
    } finally {
      scene.dispose();
    }
  });

  it('re-arms and flushes deferred meta save cleanly when player skips an active battleEntrance after 350ms deferral', () => {
    vi.useFakeTimers();
    phaserLoopState.running = true;
    const env = installTestEnv();
    const { preState, triggerDir, expectedSeenCounts } = findEncounterApproachWithNewSeenSpecies(3);
    const scene = createConfiguredScene(preState);
    try {
      env.resetMetaSetItemCalls();

      scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
      expect(scene.battleEntrance?.isActive()).toBe(true);

      // Fire and defer the 350ms timer while entrance is active
      vi.advanceTimersByTime(400);
      expect(env.getMetaSetItemCalls()).toBe(0);
      expect(scene.metaSaveDirty).toBe(true);
      expect(scene.pendingMetaSaveTimer).toBeNull();

      // Player skips battleEntrance via [J] -> entrance becomes inactive and re-arms meta save
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.battleEntrance?.isActive()).toBe(false);
      expect(env.getMetaSetItemCalls()).toBe(0);
      expect(scene.pendingMetaSaveTimer).not.toBeNull();

      vi.advanceTimersByTime(360);
      expect(env.getMetaSetItemCalls()).toBe(1);
      expect(scene.metaSaveDirty).toBe(false);

      const loaded = loadMetaSave(undefined, { content: CONTENT_PACK });
      expect(loaded.status).toBe('ok');
      if (loaded.status === 'ok') {
        for (const [spId, minSeenCount] of Object.entries(expectedSeenCounts)) {
          expect(loaded.data.codex.entries[spId]?.seenCount ?? 0).toBeGreaterThanOrEqual(minSeenCount);
        }
      }
    } finally {
      scene.dispose();
    }
  });

  it('writes meta progress exactly once (no double write or timer reset) when skipping battleEntrance before 350ms', () => {
    vi.useFakeTimers();
    phaserLoopState.running = true;
    const env = installTestEnv();
    const { preState, triggerDir } = findEncounterApproachWithNewSeenSpecies(3);
    const scene = createConfiguredScene(preState);
    try {
      env.resetMetaSetItemCalls();

      scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
      expect(scene.battleEntrance?.isActive()).toBe(true);
      const originalTimer = scene.pendingMetaSaveTimer;
      expect(originalTimer).not.toBeNull();

      // Skip entrance early at +150ms (before the 350ms debounce fires)
      vi.advanceTimersByTime(150);
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.battleEntrance?.isActive()).toBe(false);
      // Existing timer must remain intact without resetting or duplicating
      expect(scene.pendingMetaSaveTimer).toBe(originalTimer);
      expect(env.getMetaSetItemCalls()).toBe(0);

      // Remaining 210ms completes the original 350ms debounce -> flushes exactly ONCE
      vi.advanceTimersByTime(210);
      expect(env.getMetaSetItemCalls()).toBe(1);
      expect(scene.metaSaveDirty).toBe(false);
      expect(scene.pendingMetaSaveTimer).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('defers scheduleDebouncedMetaSave during held explore WASD movement and re-arms on onKeyUp (only when all held move keys release)', () => {
    vi.useFakeTimers();
    phaserLoopState.running = true;
    const env = installTestEnv();
    const { preState } = findEncounterApproachWithNewSeenSpecies(3);
    const scene = createConfiguredScene(preState);
    try {
      env.resetMetaSetItemCalls();
      scene.heldMoveDirs = [
        { code: 'KeyD', dir: 'right' },
        { code: 'KeyW', dir: 'up' },
      ];

      scene.scheduleDebouncedMetaSave();
      vi.advanceTimersByTime(400);

      // Still holding explore movement keys -> MUST defer
      expect(env.getMetaSetItemCalls()).toBe(0);
      expect(scene.metaSaveDirty).toBe(true);
      expect(scene.pendingMetaSaveTimer).toBeNull();

      // Release first key while second move key is still held -> MUST remain deferred
      scene.onKeyUp(makeKey('KeyD'));
      expect(scene.heldMoveDirs.length).toBe(1);
      expect(scene.pendingMetaSaveTimer).toBeNull();
      vi.advanceTimersByTime(400);
      expect(env.getMetaSetItemCalls()).toBe(0);
      expect(scene.metaSaveDirty).toBe(true);

      // Release final held move key -> MUST re-arm and flush after 350ms
      scene.onKeyUp(makeKey('KeyW'));
      expect(scene.heldMoveDirs.length).toBe(0);
      expect(scene.pendingMetaSaveTimer).not.toBeNull();
      expect(env.getMetaSetItemCalls()).toBe(0);

      vi.advanceTimersByTime(360);
      expect(env.getMetaSetItemCalls()).toBe(1);
      expect(scene.metaSaveDirty).toBe(false);
      expect(scene.pendingMetaSaveTimer).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('defers scheduleDebouncedMetaSave during held explore movement and re-arms on clearHeldMovement()', () => {
    vi.useFakeTimers();
    phaserLoopState.running = true;
    const env = installTestEnv();
    const { preState } = findEncounterApproachWithNewSeenSpecies(3);
    const scene = createConfiguredScene(preState);
    try {
      env.resetMetaSetItemCalls();
      scene.heldMoveDirs = [{ code: 'ArrowRight', dir: 'right' }];

      scene.scheduleDebouncedMetaSave();
      vi.advanceTimersByTime(400);
      expect(env.getMetaSetItemCalls()).toBe(0);
      expect(scene.metaSaveDirty).toBe(true);
      expect(scene.pendingMetaSaveTimer).toBeNull();

      scene.clearHeldMovement();
      expect(scene.heldMoveDirs.length).toBe(0);
      expect(scene.pendingMetaSaveTimer).not.toBeNull();

      vi.advanceTimersByTime(360);
      expect(env.getMetaSetItemCalls()).toBe(1);
      expect(scene.metaSaveDirty).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('defers scheduleDebouncedMetaSave during active explore auto-walk and re-arms on clearExploreAutoWalkPath()', () => {
    vi.useFakeTimers();
    phaserLoopState.running = true;
    const env = installTestEnv();
    const { preState } = findEncounterApproachWithNewSeenSpecies(3);
    const scene = createConfiguredScene(preState);
    try {
      env.resetMetaSetItemCalls();
      makeFakeAutoWalk(scene);
      expect(scene.hasActiveExploreAutoWalk()).toBe(true);

      scene.scheduleDebouncedMetaSave();
      vi.advanceTimersByTime(400);
      expect(env.getMetaSetItemCalls()).toBe(0);
      expect(scene.metaSaveDirty).toBe(true);
      expect(scene.pendingMetaSaveTimer).toBeNull();

      scene.clearExploreAutoWalkPath();
      expect(scene.hasActiveExploreAutoWalk()).toBe(false);
      expect(scene.pendingMetaSaveTimer).not.toBeNull();

      vi.advanceTimersByTime(360);
      expect(env.getMetaSetItemCalls()).toBe(1);
      expect(scene.metaSaveDirty).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('does NOT prematurely re-arm on onKeyUp while battleEntrance is still active, then flushes cleanly after entrance finishes', () => {
    vi.useFakeTimers();
    phaserLoopState.running = true;
    const env = installTestEnv();
    const { preState, triggerDir } = findEncounterApproachWithNewSeenSpecies(3);
    const scene = createConfiguredScene(preState);
    try {
      env.resetMetaSetItemCalls();

      // Hold move key into battle without releasing yet
      scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      expect(scene.runState?.phase).toBe('battle');
      expect(scene.battleEntrance?.isActive()).toBe(true);

      // 350ms timer fires & defers because battleEntrance is active
      vi.advanceTimersByTime(400);
      expect(env.getMetaSetItemCalls()).toBe(0);
      expect(scene.metaSaveDirty).toBe(true);
      expect(scene.pendingMetaSaveTimer).toBeNull();

      // Player releases the move key while battleEntrance is STILL active
      scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
      expect(scene.battleEntrance?.isActive()).toBe(true);
      vi.advanceTimersByTime(400);
      // Still MUST be 0 writes while battleEntrance is active!
      expect(env.getMetaSetItemCalls()).toBe(0);
      expect(scene.metaSaveDirty).toBe(true);

      // Once battleEntrance finishes, timer re-arms and saves cleanly
      for (let i = 0; i < 90 && scene.battleEntrance?.isActive(); i += 1) {
        scene.update(1000 + i * 16.67, 16.67);
      }
      expect(scene.battleEntrance?.isActive()).toBe(false);
      expect(scene.pendingMetaSaveTimer).not.toBeNull();
      vi.advanceTimersByTime(360);
      expect(env.getMetaSetItemCalls()).toBe(1);
      expect(scene.metaSaveDirty).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('synchronously flushes deferred metaSaveDirty on teardownResources, flushSaveSilently, pagehide, visibilitychange, and flushSaveManually (zero lost codex progress)', () => {
    vi.useFakeTimers();
    phaserLoopState.running = true;
    const { preState, triggerDir, expectedSeenCounts } = findEncounterApproachWithNewSeenSpecies(3);

    // (a) teardownResources while deferred during active battleEntrance
    {
      const env = installTestEnv();
      const scene = createConfiguredScene(preState);
      try {
        env.resetMetaSetItemCalls();
        scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
        vi.advanceTimersByTime(400);
        expect(env.getMetaSetItemCalls()).toBe(0);
        expect(scene.metaSaveDirty).toBe(true);
        expect(scene.pendingMetaSaveTimer).toBeNull();

        scene.teardownResources(false);
        expect(env.getMetaSetItemCalls()).toBe(1);
        expect(scene.metaSaveDirty).toBe(false);
        expect(scene.pendingMetaSaveTimer).toBeNull();

        const loaded = loadMetaSave(undefined, { content: CONTENT_PACK });
        expect(loaded.status).toBe('ok');
        if (loaded.status === 'ok') {
          for (const [spId, minSeenCount] of Object.entries(expectedSeenCounts)) {
            expect(loaded.data.codex.entries[spId]?.seenCount ?? 0).toBeGreaterThanOrEqual(
              minSeenCount,
            );
          }
        }
      } finally {
        scene.dispose();
      }
    }

    // (b) flushSaveSilently during deferred active explore walk
    {
      const env = installTestEnv();
      const scene = createConfiguredScene(preState);
      try {
        env.resetMetaSetItemCalls();
        scene.heldMoveDirs = [{ code: 'KeyD', dir: 'right' }];
        scene.scheduleDebouncedMetaSave();
        vi.advanceTimersByTime(400);
        expect(env.getMetaSetItemCalls()).toBe(0);
        expect(scene.metaSaveDirty).toBe(true);

        scene.flushSaveSilently();
        expect(env.getMetaSetItemCalls()).toBe(1);
        expect(scene.metaSaveDirty).toBe(false);
        expect(scene.pendingMetaSaveTimer).toBeNull();
      } finally {
        scene.dispose();
      }
    }

    // (c) handlePageHide & handleVisibilityChange(hidden) while deferred during battleEntrance
    {
      const env = installTestEnv();
      const scene = createConfiguredScene(preState);
      try {
        env.resetMetaSetItemCalls();
        scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
        vi.advanceTimersByTime(400);
        expect(env.getMetaSetItemCalls()).toBe(0);
        expect(scene.metaSaveDirty).toBe(true);

        scene.handlePageHide();
        expect(env.getMetaSetItemCalls()).toBe(1);
        expect(scene.metaSaveDirty).toBe(false);

        // Defer again and verify visibilitychange(hidden) flushes too
        scene.scheduleDebouncedMetaSave();
        vi.advanceTimersByTime(400);
        expect(env.getMetaSetItemCalls()).toBe(1);
        expect(scene.metaSaveDirty).toBe(true);

        env.doc.hidden = true;
        env.doc.visibilityState = 'hidden';
        scene.handleVisibilityChange();
        expect(env.getMetaSetItemCalls()).toBe(2);
        expect(scene.metaSaveDirty).toBe(false);
        expect(scene.pendingMetaSaveTimer).toBeNull();
      } finally {
        scene.dispose();
      }
    }

    // (d) flushSaveManually while deferred during active battleEntrance
    {
      const env = installTestEnv();
      const scene = createConfiguredScene(preState);
      try {
        env.resetMetaSetItemCalls();
        scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
        vi.advanceTimersByTime(400);
        expect(env.getMetaSetItemCalls()).toBe(0);
        expect(scene.metaSaveDirty).toBe(true);

        scene.flushSaveManually();
        expect(env.getMetaSetItemCalls()).toBe(1);
        expect(scene.metaSaveDirty).toBe(false);
        expect(scene.pendingMetaSaveTimer).toBeNull();
      } finally {
        scene.dispose();
      }
    }
  });

  it('stays safe on bare Object.create(ExploreScene.prototype) stubs and preserves ExploreScene protected static anchors', () => {
    vi.useFakeTimers();
    const env = installTestEnv();

    const bareStub = Object.create(ExploreScene.prototype) as ExploreSceneMetaDebounceAccess;
    expect(() => bareStub.clearExploreAutoWalkPath()).not.toThrow();
    expect(() => bareStub.clearHeldMovement()).not.toThrow();
    expect(() => bareStub.onKeyUp(makeKey('KeyW'))).not.toThrow();
    expect(() => bareStub.scheduleDebouncedMetaSave()).not.toThrow();
    expect(() => vi.advanceTimersByTime(400)).not.toThrow();
    expect(env.getMetaSetItemCalls()).toBe(0);

    // Partial stub with dirty meta & persistMeta=true but missing metaProgress/battleEntrance/runState:
    // MUST NOT arm a doomed 350ms setTimeout when metaProgress == null!
    const partialStub = Object.create(ExploreScene.prototype) as ExploreSceneMetaDebounceAccess;
    partialStub.metaSaveDirty = true;
    partialStub.persistMeta = true;
    partialStub.metaProgress = null;
    partialStub.pendingMetaSaveTimer = null;
    expect(() => partialStub.clearHeldMovement()).not.toThrow();
    expect(partialStub.pendingMetaSaveTimer).toBeNull();
    expect(() => vi.advanceTimersByTime(400)).not.toThrow();
    expect(env.getMetaSetItemCalls()).toBe(0);

    // Static anchors guard in ExploreScene.ts
    const sceneSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const dispatchStart = sceneSrc.indexOf('private dispatch(');
    expect(dispatchStart).toBeGreaterThan(-1);
    expect(sceneSrc.slice(dispatchStart, dispatchStart + 500)).toContain(
      'this.boundOutroUnitIds.clear();',
    );
    const descendStart = sceneSrc.indexOf("if (input.type === 'restart' || descended)");
    expect(descendStart).toBeGreaterThan(-1);
    expect(sceneSrc.slice(descendStart, descendStart + 1400)).toContain(
      'this.railSpriteCache.clear();',
    );
    expect(sceneSrc).toContain('if (!this.reducedMotion && this.altarBurst !== null)');
    expect(sceneSrc).toContain('private scheduleDebouncedMetaSave(): void');
    expect(sceneSrc).toContain('private scheduleDebouncedRunSave(): void');
    expect(sceneSrc).toContain('private flushSaveSilently(): void');
    expect(sceneSrc).toContain('private teardownResources(disposeAudio: boolean): void');
  });

  it('guards malformed battleEntrance stubs ({ isActive: "yes" }) in shouldDeferDebouncedMetaSave without throwing TypeError', () => {
    vi.useFakeTimers();
    const env = installTestEnv();

    const malformedEntranceStub = Object.create(
      ExploreScene.prototype,
    ) as ExploreSceneMetaDebounceAccess;
    malformedEntranceStub.metaSaveDirty = true;
    malformedEntranceStub.persistMeta = true;
    malformedEntranceStub.cleanedUp = false;
    malformedEntranceStub.metaProgress = createDefaultMetaProgress(CONTENT_PACK);
    malformedEntranceStub.pendingMetaSaveTimer = null;
    malformedEntranceStub.battleEntrance = { isActive: 'yes' } as unknown as BattleEntranceDirector;

    expect(() => malformedEntranceStub.clearHeldMovement()).not.toThrow();
    expect(malformedEntranceStub.pendingMetaSaveTimer).not.toBeNull();
    expect(() => vi.advanceTimersByTime(400)).not.toThrow();
    expect(env.getMetaSetItemCalls()).toBe(1);
    expect(malformedEntranceStub.metaSaveDirty).toBe(false);
  });

  it('stays safe on bare plain-object .call(stub) without prototype inheritance across clearExploreAutoWalkPath, onKeyUp, scheduleDebouncedMetaSave, and rearmDeferredMetaSaveIfNeeded', () => {
    vi.useFakeTimers();
    const env = installTestEnv();
    const proto = ExploreScene.prototype as unknown as {
      clearExploreAutoWalkPath: (this: Record<string, unknown>, markDirty?: boolean) => void;
      onKeyUp: (this: Record<string, unknown>, ev: KeyboardEvent) => void;
      scheduleDebouncedMetaSave: (this: Record<string, unknown>) => void;
      rearmDeferredMetaSaveIfNeeded: (this: Record<string, unknown>) => void;
    };

    expect(() =>
      proto.clearExploreAutoWalkPath.call({ hasActiveExploreAutoWalk: () => true }),
    ).not.toThrow();
    expect(() => proto.onKeyUp.call({ heldMoveDirs: [] }, makeKey('KeyW'))).not.toThrow();

    env.resetMetaSetItemCalls();
    const minimalPlainObj: Record<string, unknown> = {
      metaSaveDirty: false,
      cleanedUp: false,
      persistMeta: true,
      metaProgress: createDefaultMetaProgress(CONTENT_PACK),
      pendingMetaSaveTimer: null,
    };
    expect(() => proto.scheduleDebouncedMetaSave.call(minimalPlainObj)).not.toThrow();
    expect(() => vi.advanceTimersByTime(400)).not.toThrow();
    expect(env.getMetaSetItemCalls()).toBe(1);
    expect(minimalPlainObj['metaSaveDirty']).toBe(false);

    let rearmedCalls = 0;
    expect(() =>
      proto.rearmDeferredMetaSaveIfNeeded.call({
        metaSaveDirty: true,
        persistMeta: true,
        cleanedUp: false,
        metaProgress: createDefaultMetaProgress(CONTENT_PACK),
        pendingMetaSaveTimer: null,
        scheduleDebouncedMetaSave: () => {
          rearmedCalls += 1;
        },
      }),
    ).not.toThrow();
    expect(rearmedCalls).toBe(1);
  });
});
