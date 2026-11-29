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
import { BATTLE_ENTRANCE_MS, type BattleEntranceDirector } from '../src/render/battleEntrance';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';

interface ExploreSceneEntranceAccess {
  runState: RunState | null;
  reducedMotion: boolean;
  battleEntrance?: BattleEntranceDirector;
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

function findEncounterApproach(seed: number): { readonly preState: RunState; readonly triggerDir: Direction } {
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

describe('ExploreScene BattleEntranceDirector integration', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;

  afterEach(() => {
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWindow;
    if (origHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else (globalThis as { HTMLElement?: unknown }).HTMLElement = origHTMLElement;
    if (origHTMLButtonElement === undefined) delete (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
    else (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = origHTMLButtonElement;
  });

  function installWindow(reducedMotion: boolean) {
    if (typeof (globalThis as { HTMLElement?: unknown }).HTMLElement === 'undefined') {
      class MockHTMLElement {}
      class MockHTMLButtonElement extends MockHTMLElement {}
      (globalThis as { HTMLElement?: unknown }).HTMLElement = MockHTMLElement;
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = MockHTMLButtonElement;
    }
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      location: { search: '?new=1&seed=3' },
      matchMedia: (query: string) => ({
        matches: reducedMotion && query.includes('prefers-reduced-motion: reduce'),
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
  }

  it('starts a ~1.0s multi-phase battle entrance on encounter contact, gates combat input until ready, and skips cleanly on any keypress', () => {
    installWindow(false);
    const { preState, triggerDir } = findEncounterApproach(3);
    const scene = new ExploreScene() as unknown as ExploreSceneEntranceAccess;
    try {
      scene.runState = preState;
      scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

      expect(scene.runState?.phase).toBe('battle');
      expect(scene.battleEntrance).toBeDefined();
      expect(scene.battleEntrance!.isActive()).toBe(true);
      expect(scene.battleEntrance!.isInputLocked()).toBe(true);

      const snap0 = scene.battleEntrance!.getSnapshot();
      expect(snap0.mode).toBe('normal');
      expect(snap0.phase).toBe('alert');
      expect(snap0.renderScene).toBe('explore');
      expect(snap0.totalMs).toBe(BATTLE_ENTRANCE_MS.normalTotal);

      // Pressing [J] during entrance MUST skip the entrance cleanly WITHOUT executing a battle attack!
      const tickBeforeSkip = scene.runState!.tick;
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.battleEntrance!.isActive()).toBe(false);
      expect(scene.battleEntrance!.isInputLocked()).toBe(false);
      expect(scene.runState!.tick).toBe(tickBeforeSkip);

      // Next [J] after unlock dispatches battle skill normally
      scene.onKeyDown(makeKey('KeyJ'));
      expect(scene.runState!.tick).toBeGreaterThan(tickBeforeSkip);
    } finally {
      scene.dispose();
    }
  });

  it('completes normal entrance automatically in ~1.02s and reduced-motion entrance in ~0.30s', () => {
    const { preState, triggerDir } = findEncounterApproach(3);

    // 1. Normal mode auto-completes across alert -> wipe -> arrive -> idle
    installWindow(false);
    const normalScene = new ExploreScene() as unknown as ExploreSceneEntranceAccess;
    try {
      normalScene.runState = preState;
      normalScene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      normalScene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

      let sawExploreWipe = false;
      let sawBattleArrive = false;
      for (let i = 0; i < 70; i += 1) {
        normalScene.update(1000 + i * 16.67, 16.67);
        const s = normalScene.battleEntrance!.getSnapshot();
        if (s.phase === 'wipe' && s.renderScene === 'explore') sawExploreWipe = true;
        if (s.phase === 'arrive' && s.renderScene === 'battle') sawBattleArrive = true;
      }
      expect(sawExploreWipe).toBe(true);
      expect(sawBattleArrive).toBe(true);
      expect(normalScene.battleEntrance!.isActive()).toBe(false);
    } finally {
      normalScene.dispose();
    }

    // 2. Explicit reduced motion mode plays ~0.34s transition + ~0.50s banner (0.84s total) and unlocks cleanly
    installWindow(true);
    const reducedScene = new ExploreScene() as unknown as ExploreSceneEntranceAccess & {
      toggleMotionMode: () => void;
    };
    try {
      // OS prefers-reduced-motion alone keeps default full mode until user explicitly toggles 精简
      expect(reducedScene.reducedMotion).toBe(false);
      reducedScene.toggleMotionMode();
      expect(reducedScene.reducedMotion).toBe(true);
      reducedScene.runState = preState;
      reducedScene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
      reducedScene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

      expect(reducedScene.battleEntrance!.getSnapshot().mode).toBe('reduced');
      expect(reducedScene.battleEntrance!.getSnapshot().totalMs).toBe(BATTLE_ENTRANCE_MS.reducedTotal);

      for (let i = 0; i < 55; i += 1) {
        reducedScene.update(1000 + i * 16.67, 16.67);
      }
      expect(reducedScene.battleEntrance!.isActive()).toBe(false);
    } finally {
      reducedScene.dispose();
    }
  });
});
