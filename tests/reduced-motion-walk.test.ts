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

import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  loadStoredMotionMode,
  MOTION_MODE_STORAGE_KEY,
  resolveEffectiveMotionMode,
  resolveReducedStimulus,
  saveStoredMotionMode,
} from '../src/scenes/sceneHelpers';
import { createRun } from '../src/sim/index';
import { CONTENT_PACK } from '../src/data/content-pack';

interface ExploreSceneTestAccess {
  runState: ReturnType<typeof createRun> | null;
  osReducedMotion: boolean;
  storedMotionChoice: 'full' | 'reduced' | null;
  reducedMotion: boolean;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  getCurrentPlayerVisualPos(fallback: { x: number; y: number }): { x: number; y: number };
  getEncounterVisualPos(id: string, fallback: { x: number; y: number }): { x: number; y: number };
  toggleMotionMode(): void;
  redrawStage(): void;
  update(time: number, delta: number): void;
  dispose(): void;
}

describe('OS prefers-reduced-motion: reduce preserves continuous spatial walk/roamer/battle motion', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;

  afterEach(() => {
    if (origWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = origWindow;
    }
    if (origHTMLElement === undefined) {
      delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    } else {
      (globalThis as { HTMLElement?: unknown }).HTMLElement = origHTMLElement;
    }
    if (origHTMLButtonElement === undefined) {
      delete (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
    } else {
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = origHTMLButtonElement;
    }
  });

  function installReducedMotionWindow(search = '?new=1&seed=11') {
    if (typeof (globalThis as { HTMLElement?: unknown }).HTMLElement === 'undefined') {
      class MockHTMLElement {}
      class MockHTMLButtonElement extends MockHTMLElement {}
      (globalThis as { HTMLElement?: unknown }).HTMLElement = MockHTMLElement;
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = MockHTMLButtonElement;
    }
    const store = new Map<string, string>();
    const fakeWindow = {
      location: { search },
      matchMedia: (query: string) => ({
        matches: query.includes('prefers-reduced-motion: reduce'),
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
    (globalThis as { window?: unknown }).window = fakeWindow;
    return { store, fakeWindow };
  }

  it('produces continuous per-frame sub-tile displacement when holding a direction key even while matchMedia reports prefers-reduced-motion: reduce', () => {
    installReducedMotionWindow('?new=1&seed=11');
    expect(window.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(true);

    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      expect(scene.osReducedMotion).toBe(true);
      expect(scene.storedMotionChoice).toBeNull();
      expect(scene.reducedMotion).toBe(true); // OS reduce suppresses high-stimulus shake/flash/particles

      // Pre-step onto seed=11's 26-tile straight corridor: right, up, up -> (38, 15), then hold ArrowLeft
      const makeKeyEv = (code: string, repeat = false): KeyboardEvent =>
        ({
          code,
          repeat,
          target: null,
          preventDefault() {},
        }) as unknown as KeyboardEvent;

      for (const dirKey of ['ArrowRight', 'ArrowUp', 'ArrowUp']) {
        scene.onKeyDown(makeKeyEv(dirKey, false));
        scene.onKeyUp(makeKeyEv(dirKey, false));
        // Settle single-tap glide
        for (let f = 0; f < 10; f += 1) {
          scene.update(f * 16.67, 16.67);
        }
      }

      const startLogical = { ...scene.runState!.dungeon.playerPos };
      const positions: number[] = [];

      // Hold ArrowLeft for 36 frames (~600ms, ~4 tiles) while OS reports prefers-reduced-motion: reduce
      scene.onKeyDown(makeKeyEv('ArrowLeft', false));
      let simTimeMs = 1000;
      for (let frame = 0; frame < 36; frame += 1) {
        scene.update(simTimeMs, 16.67);
        simTimeMs += 16.67;
        const vis = scene.getCurrentPlayerVisualPos(scene.runState!.dungeon.playerPos);
        positions.push(vis.x);
      }
      scene.onKeyUp(makeKeyEv('ArrowLeft', false));

      const endLogical = scene.runState!.dungeon.playerPos;
      expect(startLogical.x - endLogical.x).toBeGreaterThanOrEqual(4);

      // Verify EVERY frame moves smoothly by a fractional sub-tile increment (~0.119 tiles/frame),
      // NEVER stalling at 0 and NEVER snapping a full 1.0 tile in a single frame!
      const deltas: number[] = [];
      let wholeTileSnaps = 0;
      let zeroStalls = 0;
      for (let i = 1; i < positions.length; i += 1) {
        const dx = Math.abs(positions[i]! - positions[i - 1]!);
        deltas.push(dx);
        if (dx >= 0.5) wholeTileSnaps += 1;
        if (dx < 0.01) zeroStalls += 1;
      }

      expect(wholeTileSnaps).toBe(0);
      expect(zeroStalls).toBe(0);
      const meanDx = deltas.reduce((s, d) => s + d, 0) / deltas.length;
      const variance = deltas.reduce((s, d) => s + (d - meanDx) ** 2, 0) / deltas.length;
      const stdDev = Math.sqrt(variance);
      expect(meanDx).toBeGreaterThan(0.08);
      expect(meanDx).toBeLessThan(0.16);
      expect(stdDev / meanDx).toBeLessThan(0.25); // Smooth near-constant velocity line
    } finally {
      scene.dispose();
    }
  });

  it('persists motionMode (完整 / 精简) in localStorage defaulting to full, allows RDP users to toggle back to full, survives throwing localStorage getters, and keeps battle positional motion active in reduced mode', () => {
    const { store } = installReducedMotionWindow('?new=1&seed=3');

    // Unset storage: default is 'full' under normal OS, auto-'reduced' stimulus under OS reduce; explicit user choice always wins
    expect(loadStoredMotionMode()).toBeNull();
    expect(resolveEffectiveMotionMode(null, false)).toBe('full');
    expect(resolveEffectiveMotionMode(null, true)).toBe('reduced');
    expect(resolveEffectiveMotionMode('full', true)).toBe('full');
    expect(resolveEffectiveMotionMode('reduced', false)).toBe('reduced');
    expect(resolveReducedStimulus(null, false)).toBe(false);
    expect(resolveReducedStimulus(null, true)).toBe(true);
    expect(resolveReducedStimulus('full', true)).toBe(false);
    expect(resolveReducedStimulus('reduced', false)).toBe(true);

    // Under OS prefers-reduced-motion: reduce (Windows RDP), clicking toggle flips effective reducedMotion true -> false -> true (never a placebo!)
    const rdpScene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      expect(rdpScene.reducedMotion).toBe(true);
      rdpScene.toggleMotionMode();
      expect(rdpScene.storedMotionChoice).toBe('full');
      expect(rdpScene.reducedMotion).toBe(false);
      expect(store.get(MOTION_MODE_STORAGE_KEY)).toBe('full');

      rdpScene.toggleMotionMode();
      expect(rdpScene.storedMotionChoice).toBe('reduced');
      expect(rdpScene.reducedMotion).toBe(true);
      expect(store.get(MOTION_MODE_STORAGE_KEY)).toBe('reduced');
    } finally {
      rdpScene.dispose();
    }

    // Throwing window.localStorage getter (sandboxed iframe SecurityError) must never crash load/save/ExploreScene
    const throwingWindow = {
      location: { search: '?new=1&seed=3' },
      matchMedia: () => ({ matches: false, media: '', addEventListener: () => {}, removeEventListener: () => {} }),
      get localStorage() {
        throw new Error('SecurityError: storage blocked');
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as { window?: unknown }).window = throwingWindow;
    expect(() => loadStoredMotionMode()).not.toThrow();
    expect(loadStoredMotionMode()).toBeNull();
    expect(() => saveStoredMotionMode('reduced')).not.toThrow();
    const safeScene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      expect(safeScene.reducedMotion).toBe(false);
    } finally {
      safeScene.dispose();
    }

    // Verify BattleVfxDirector in reducedMotion mode: 0 shake, 0 hitFlash, 0 particle draws,
    // while lunge, recoil, and defeat_fade still smoothly animate unit position & alpha.
    const vfx = new BattleVfxDirector({ reducedMotion: true });
    vfx.trigger(
      { id: 'rm-hit', kind: 'crit', sourceId: 'a0', targetId: 'f0', value: 24, effectiveness: 'advantage', label: '24' },
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'fire' },
    );
    vfx.update(0.03);
    expect(vfx.getCameraOffset()).toEqual({ x: 0, y: 0 });
    expect(vfx.getUnitTransform('f0').hitFlash).toBe(0);
    expect(vfx.getUnitTransform('a0').offsetX).toBeGreaterThan(20); // Full positional lunge
    expect(vfx.getUnitTransform('f0').offsetX).toBeGreaterThan(8); // Full positional recoil

    let particleFillCalls = 0;
    const noop = () => {};
    const spyCtx = {
      save: noop,
      restore: noop,
      translate: noop,
      rotate: noop,
      scale: noop,
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      closePath: noop,
      arc: noop,
      ellipse: noop,
      stroke: noop,
      fill: () => {
        particleFillCalls += 1;
      },
      fillRect: noop,
      strokeRect: noop,
      setLineDash: noop,
      fillText: noop,
      strokeText: noop,
      measureText: () => ({ width: 32 }),
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    } as unknown as CanvasRenderingContext2D;

    // Trigger defeat fade & confirm particles are suppressed in draw('world') while collapse/alpha works
    vfx.triggerUnitDefeat('f0', BATTLE_STAGE_SLOTS.foeFront, 0);
    vfx.update(0.24);
    const faintTf = vfx.getUnitTransform('f0');
    expect(faintTf.offsetY).toBeGreaterThan(6);
    expect(faintTf.alpha).toBeLessThan(0.75);
    expect(faintTf.isFainting).toBe(true);

    // Clear stageEffects only by testing particle-only draw under reducedMotion vs normal
    const pOnlyReduced = new BattleVfxDirector({ reducedMotion: true });
    const pOnlyNormal = new BattleVfxDirector({ reducedMotion: false });
    pOnlyReduced.triggerUnitDefeat('f1', BATTLE_STAGE_SLOTS.foeFront, 0);
    pOnlyNormal.triggerUnitDefeat('f1', BATTLE_STAGE_SLOTS.foeFront, 0);
    pOnlyReduced.update(0.05);
    pOnlyNormal.update(0.05);

    particleFillCalls = 0;
    pOnlyReduced.draw(spyCtx, VIEWPORT.width, VIEWPORT.height, 'world');
    const reducedFills = particleFillCalls;

    particleFillCalls = 0;
    pOnlyNormal.draw(spyCtx, VIEWPORT.width, VIEWPORT.height, 'world');
    const normalFills = particleFillCalls;

    expect(reducedFills).toBe(0);
    expect(normalFills).toBeGreaterThanOrEqual(10);

    // Sanity: CONTENT_PACK imported cleanly
    expect(CONTENT_PACK.species.length).toBeGreaterThanOrEqual(24);
  });
});
