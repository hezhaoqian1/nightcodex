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
import { BATTLE_ENTRANCE_MS, BattleEntranceDirector } from '../src/render/battleEntrance';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  MOTION_MODE_STORAGE_KEY,
  resolveEffectiveMotionMode,
  resolveReducedStimulus,
} from '../src/scenes/sceneHelpers';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

class FakeEl {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean) => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string) => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  public appendChild(child: FakeEl): FakeEl {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }
  public replaceChildren(...nodes: FakeEl[]): void {
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }
  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public focus(): void {}
  public querySelectorAllByClass(cls: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (el: FakeEl): void => {
      if (el.classList.contains(cls)) out.push(el);
      for (const c of el.children) walk(c);
    };
    walk(this);
    return out;
  }
  public getContext(): CanvasRenderingContext2D {
    return {
      save() {},
      restore() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      drawImage() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      clip() {},
      fill() {},
      stroke() {},
      translate() {},
      scale() {},
      rotate() {},
      setTransform() {},
      setLineDash() {},
      fillText() {},
      strokeText() {},
      measureText: (t: string) => ({ width: t.length * 10 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
    } as unknown as CanvasRenderingContext2D;
  }
}

const DIR_TO_KEY: Record<Direction, string> = {
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
};

function findPreBattleStep(seed = 3): { preState: RunState; triggerDir: Direction } {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    rollStarterAffixes: true,
    shrineChoiceMode: true,
  });
  const enc = state.dungeon.encounters.find((e) => !e.resolved)!;
  const dirs: ReadonlyArray<{ dir: Direction; dx: number; dy: number }> = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  const seen = new Set<string>([`${state.dungeon.playerPos.x},${state.dungeon.playerPos.y}`]);
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: state.dungeon.playerPos.x, y: state.dungeon.playerPos.y, path: [] },
  ];
  let bestPath: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      bestPath = cur.path;
      break;
    }
    for (const d of dirs) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      const key = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < state.dungeon.width &&
        ny < state.dungeon.height &&
        state.dungeon.tiles[ny * state.dungeon.width + nx] !== 'wall' &&
        !seen.has(key)
      ) {
        seen.add(key);
        q.push({ x: nx, y: ny, path: [...cur.path, d.dir] });
      }
    }
  }
  for (const dir of bestPath) {
    const next = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') {
      return { preState: state, triggerDir: dir };
    }
    state = next;
  }
  throw new Error('Failed to locate pre-battle step');
}

describe('Default Full Motion (Ignoring OS Auto-Reduced Toggle) & 0.34s+0.50s Reduced Entrance', () => {
  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

  function installOsReduceEnv(): { store: Map<string, string> } {
    const keys = [
      'window',
      'document',
      'localStorage',
      'HTMLElement',
      'HTMLButtonElement',
      'HTMLCanvasElement',
      'Element',
      'Node',
    ] as const;
    for (const key of keys) {
      if (!savedGlobals.has(key)) {
        savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      }
    }
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    };
    const fakeDocument = {
      activeElement: null,
      visibilityState: 'visible',
      body: new FakeEl('body'),
      createElement: (tag: string) => new FakeEl(tag),
      getElementById: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const fakeWindow = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      location: { search: '?new=1&seed=3' },
      matchMedia: (query: string) => ({
        matches: query.includes('prefers-reduced-motion: reduce'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      localStorage: storage,
      addEventListener: () => {},
      removeEventListener: () => {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    };
    const setGlobal = (k: string, v: unknown) => {
      Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    };
    setGlobal('HTMLElement', FakeEl);
    setGlobal('HTMLButtonElement', FakeEl);
    setGlobal('HTMLCanvasElement', FakeEl);
    setGlobal('Element', FakeEl);
    setGlobal('Node', FakeEl);
    setGlobal('document', fakeDocument);
    setGlobal('window', fakeWindow);
    setGlobal('localStorage', storage);
    return { store };
  }

  afterEach(() => {
    for (const [key, desc] of savedGlobals.entries()) {
      if (desc === undefined) {
        Reflect.deleteProperty(globalThis, key);
      } else {
        Object.defineProperty(globalThis, key, desc);
      }
    }
    savedGlobals.clear();
  });

  it('defaults motionMode to full even under OS prefers-reduced-motion: reduce, keeping HUD `动画：完整` and full battle entrance while OS only dampens shake/flash', () => {
    const { store } = installOsReduceEnv();

    expect(resolveEffectiveMotionMode(null, false)).toBe('full');
    expect(resolveEffectiveMotionMode(null, true)).toBe('full');
    expect(resolveEffectiveMotionMode('full', true)).toBe('full');
    expect(resolveEffectiveMotionMode('reduced', false)).toBe('reduced');

    expect(resolveReducedStimulus(null, false)).toBe(false);
    expect(resolveReducedStimulus(null, true)).toBe(true);
    expect(resolveReducedStimulus('reduced', false)).toBe(true);

    // HUD defaults to `动画：完整` even when OS prefers-reduced-motion: reduce
    const hudHost = new FakeEl('div');
    const run = createRun(3, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const hud = mountHud(hudHost as unknown as HTMLElement, {});
    hud.update(vm);
    const motionBtn = hudHost.querySelectorAllByClass('nc-motion-btn')[0];
    expect(motionBtn?.textContent).toBe('动画：完整');
    hud.destroy();

    // ExploreScene boots in full entrance mode under OS prefers-reduced-motion: reduce, and only switches to reduced when player clicks toggle
    const { preState, triggerDir } = findPreBattleStep(3);
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement }) as unknown as {
      create: () => void;
      dispose: () => void;
      runState: RunState | null;
      reducedMotion: boolean;
      battleEntrance: BattleEntranceDirector;
      toggleMotionMode: () => void;
      onKeyDown: (ev: { code: string; key: string; repeat?: boolean; preventDefault: () => void }) => void;
      onKeyUp: (ev: { code: string; key: string }) => void;
    };
    scene.create();
    try {
      expect(scene.reducedMotion).toBe(false);
      const sceneMotionBtn = uiContainer.querySelectorAllByClass('nc-motion-btn')[0];
      expect(sceneMotionBtn?.textContent).toBe('动画：完整');

      scene.runState = preState;
      scene.onKeyDown({ code: DIR_TO_KEY[triggerDir], key: DIR_TO_KEY[triggerDir], preventDefault: () => {} });
      scene.onKeyUp({ code: DIR_TO_KEY[triggerDir], key: DIR_TO_KEY[triggerDir] });

      expect(scene.battleEntrance.isActive()).toBe(true);
      expect(scene.battleEntrance.getSnapshot().mode).toBe('normal');
      expect(scene.battleEntrance.getSnapshot().totalMs).toBe(BATTLE_ENTRANCE_MS.normalTotal);

      // Explicitly toggle to 精简
      scene.toggleMotionMode();
      expect(scene.reducedMotion).toBe(true);
      expect(store.get(MOTION_MODE_STORAGE_KEY)).toBe('reduced');
      expect(sceneMotionBtn?.textContent).toBe('动画：精简');
    } finally {
      scene.dispose();
    }
  });

  it('dampens shake and hit-flash under OS reducedStimulus while keeping full 5-element combat particles active in full mode', () => {
    const fullVfx = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    const osComfortVfx = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    const explicitReducedVfx = new BattleVfxDirector({ reducedMotion: true, reducedStimulus: true });

    const ev = {
      id: 'crit-comfort',
      kind: 'crit' as const,
      sourceId: 'a0',
      targetId: 'f0',
      value: 48,
      effectiveness: 'advantage' as const,
      label: '48 克▲',
    };
    const opts = {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire' as const,
    };
    fullVfx.trigger(ev, opts);
    osComfortVfx.trigger(ev, opts);
    explicitReducedVfx.trigger(ev, opts);

    fullVfx.update(0.016);
    osComfortVfx.update(0.016);
    explicitReducedVfx.update(0.016);

    const fullShake = Math.hypot(fullVfx.getCameraOffset().x, fullVfx.getCameraOffset().y);
    const comfortShake = Math.hypot(osComfortVfx.getCameraOffset().x, osComfortVfx.getCameraOffset().y);
    expect(fullShake).toBeGreaterThan(1);
    expect(comfortShake).toBeGreaterThan(0);
    expect(comfortShake).toBeLessThan(fullShake * 0.5);
    expect(explicitReducedVfx.getCameraOffset()).toEqual({ x: 0, y: 0 });

    const fullFlash = fullVfx.getUnitTransform('f0').hitFlash;
    const comfortFlash = osComfortVfx.getUnitTransform('f0').hitFlash;
    expect(fullFlash).toBeGreaterThan(0.7);
    expect(comfortFlash).toBeGreaterThan(0);
    expect(comfortFlash).toBeLessThan(fullFlash * 0.5);
    expect(explicitReducedVfx.getUnitTransform('f0').hitFlash).toBe(0);

    // Full particles still draw when OS reducedStimulus is active under default full mode,
    // whereas explicit reducedMotion suppresses particle fills completely!
    const countFills = (dir: BattleVfxDirector): number => {
      let fills = 0;
      const stubCtx = {
        save() {},
        restore() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        bezierCurveTo() {},
        arc() {},
        ellipse() {},
        rect() {},
        fill() {
          fills += 1;
        },
        stroke() {},
        translate() {},
        scale() {},
        rotate() {},
        setLineDash() {},
        fillRect() {},
        strokeRect() {},
        fillText() {},
        strokeText() {},
        measureText: (t: string) => ({ width: t.length * 10 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
      } as unknown as CanvasRenderingContext2D;
      dir.draw(stubCtx, VIEWPORT.width, VIEWPORT.height, 'world');
      return fills;
    };
    expect(osComfortVfx.getActiveParticleCount()).toBe(fullVfx.getActiveParticleCount());
    const fullFills = countFills(fullVfx);
    const comfortFills = countFills(osComfortVfx);
    const explicitReducedFills = countFills(explicitReducedVfx);
    expect(comfortFills).toBe(fullFills);
    expect(comfortFills).toBeGreaterThanOrEqual(explicitReducedFills + 15);
  });

  it('gives reduced-mode battle entrance a calm ~0.34s alert+fade transition followed by a ~0.50s Round-1 banner hold (never a 150ms hard-cut)', () => {
    expect(BATTLE_ENTRANCE_MS.reducedTotal).toBeGreaterThanOrEqual(800);
    expect(BATTLE_ENTRANCE_MS.reducedTotal).toBeLessThan(BATTLE_ENTRANCE_MS.normalTotal);

    const dir = new BattleEntranceDirector();
    dir.start({
      isBoss: false,
      reducedMotion: true,
      enemyWorldPos: { x: 8, y: 6 },
      playerWorldPos: { x: 7, y: 6 },
      enemyName: '钟鸣兽',
      seed: 42,
    });

    // t = 0ms: explore scene, alert `!` active, zero camera zoom
    const s0 = dir.getSnapshot();
    expect(s0.phase).toBe('alert');
    expect(s0.renderScene).toBe('explore');
    expect(s0.cameraZoom).toBe(1);

    // t = 150ms: STILL on explore scene transitioning (NOT hard-cut to battle!)
    dir.update(0.15);
    const s150 = dir.getSnapshot();
    expect(s150.active).toBe(true);
    expect(s150.renderScene).toBe('explore');
    expect(s150.hudAlpha).toBe(0);

    // t = 350ms: calm ~0.34s transition done -> battle faded in cleanly & Round-1 banner emerging
    dir.update(0.2);
    const s350 = dir.getSnapshot();
    expect(s350.active).toBe(true);
    expect(s350.phase).toBe('arrive');
    expect(s350.renderScene).toBe('battle');
    expect(s350.allySlideX).toBe(0);
    expect(s350.foeSlideX).toBe(0);
    expect(s350.plateOffsetY).toBe(0);
    expect(s350.unitAlpha).toBe(1);
    expect(s350.plateAlpha).toBe(1);
    expect(s350.hudAlpha).toBe(1);
    expect(s350.bannerAlpha).toBeGreaterThan(0);

    // t = 600ms: Round-1 banner holding steady at full visibility during its ~0.50s window
    dir.update(0.25);
    const s600 = dir.getSnapshot();
    expect(s600.active).toBe(true);
    expect(s600.phase).toBe('arrive');
    expect(s600.bannerAlpha).toBe(1);

    // t = 900ms: banner cleanly gone, entrance idle & input unlocked
    dir.update(0.3);
    const s900 = dir.getSnapshot();
    expect(s900.active).toBe(false);
    expect(s900.phase).toBe('idle');
    expect(s900.bannerAlpha).toBe(0);
    expect(s900.inputLocked).toBe(false);
    expect(VIEWPORT.minFontPx).toBe(12);
  });
});
