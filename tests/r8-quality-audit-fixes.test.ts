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
import { BATTLE_STAGE_SLOTS } from '../src/render/coords';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { shouldPreventStageKeyDefault } from '../src/scenes/sceneHelpers';
import { createRun, stateHash, step, type Direction, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { mountPactReplaceModal } from '../src/ui/pactReplaceModal';

class FakeEl {
  public readonly tagName: string;
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public parentElement: FakeEl | null = null;
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public className = '';
  public textContent = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public readonly attrs = new Map<string, string>();
  public readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  private readonly classes = new Set<string>();

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classes.add(t);
      this.className = [...this.classes].join(' ');
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classes.delete(t);
      this.className = [...this.classes].join(' ');
    },
    toggle: (token: string, force?: boolean) => {
      const next = force !== undefined ? force : !this.classes.has(token);
      if (next) this.classes.add(token);
      else this.classes.delete(token);
      this.className = [...this.classes].join(' ');
      return next;
    },
    contains: (token: string) => this.classes.has(token),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get isConnected(): boolean {
    return this.parentNode !== null;
  }
  appendChild(child: FakeEl): FakeEl {
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
      this.parentElement = null;
    }
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  focus(): void {}
  blur(): void {}
  getContext(): Record<string, unknown> {
    const noop = () => {};
    return {
      save: noop,
      restore: noop,
      setTransform: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      clearRect: noop,
      fillRect: noop,
      strokeRect: noop,
      rect: noop,
      roundRect: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      fill: noop,
      stroke: noop,
      clip: noop,
      drawImage: noop,
      fillText: noop,
      strokeText: noop,
      measureText: () => ({ width: 32 }),
      setLineDash: noop,
      createRadialGradient: () => ({ addColorStop: noop }),
      createLinearGradient: () => ({ addColorStop: noop }),
    };
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 100, height: 32, right: 100, bottom: 32 };
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }
  findAll(pred: (el: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.findAll(pred, out);
    return out;
  }
}

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => (map.has(k) ? (map.get(k) ?? null) : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function enterFirstBattle(seed = 20260418): RunState {
  let state = createRun(seed, {
    starterParty: [{ speciesId: 'ember_candle' }, { speciesId: 'corrode_moss' }],
    content: CONTENT_PACK,
    shrineChoiceMode: true,
  });
  const enc = state.dungeon.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('expected encounter');
  const { width, height, tiles } = state.dungeon;
  const dirs: readonly [Direction, number, number][] = [
    ['up', 0, -1],
    ['right', 1, 0],
    ['down', 0, 1],
    ['left', -1, 0],
  ];
  for (let guard = 0; guard < 120 && state.phase === 'explore'; guard += 1) {
    const start = state.dungeon.playerPos;
    const goal = enc.pos;
    const q: Array<{ x: number; y: number; firstDir: Direction | null }> = [
      { x: start.x, y: start.y, firstDir: null },
    ];
    const seen = new Set<string>([`${start.x},${start.y}`]);
    let moveDir: Direction = 'right';
    while (q.length > 0) {
      const cur = q.shift()!;
      if (cur.x === goal.x && cur.y === goal.y && cur.firstDir !== null) {
        moveDir = cur.firstDir;
        break;
      }
      for (const [dir, dx, dy] of dirs) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const key = `${nx},${ny}`;
        if (seen.has(key) || tiles[ny * width + nx] === 'wall') continue;
        seen.add(key);
        q.push({ x: nx, y: ny, firstDir: cur.firstDir ?? dir });
      }
    }
    state = step(state, { type: 'move', dir: moveDir }, CONTENT_PACK);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('failed to enter battle');
  }
  return state;
}

describe('R8 Adversarial Quality Audit Regression Fixes (5 P1 + 2 P2)', () => {
  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
  const globalKeys = [
    'window',
    'document',
    'localStorage',
    'HTMLElement',
    'HTMLButtonElement',
    'HTMLCanvasElement',
    'Element',
    'Node',
  ] as const;

  function installFakeEnv(opts?: { osReduced?: boolean; search?: string }) {
    for (const key of globalKeys) {
      if (!savedGlobals.has(key)) {
        savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      }
    }
    const createdCanvases: FakeEl[] = [];
    const storage = createMemoryStorage();
    const body = new FakeEl('body');
    const fakeDocument = {
      activeElement: null,
      visibilityState: 'visible',
      body,
      createElement: (tag: string) => {
        const el = new FakeEl(tag);
        if (tag.toLowerCase() === 'canvas') {
          createdCanvases.push(el);
        }
        return el;
      },
      getElementById: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const fakeWindow = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      location: { search: opts?.search ?? '' },
      matchMedia: (q: string) => ({
        matches: Boolean(opts?.osReduced && q.includes('prefers-reduced-motion: reduce')),
        media: q,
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
    return { createdCanvases, storage };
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

  // ---------------------------------------------------------------------------
  // [R8-P1-1] Delayed-beat hitstop freezes its own beat & clears on beginTurnStep()
  // ---------------------------------------------------------------------------
  it('[R8-P1-1] freezes delayed-beat combat motion during its own hitstop, counts pending hitstops, and clears stale pending hitstops on beginTurnStep()', () => {
    // 1. Standard 60 FPS (1/60s) stepping across Beat 1 (delayMs=200): verifies TIME_EPSILON_MS
    //    sync so impact lands on Frame 12 with hitstop active and stays frozen across Frames 13..15!
    const vfx = new BattleVfxDirector({ reducedMotion: false });
    vfx.trigger(
      {
        id: 'r8_delayed_crit',
        kind: 'crit',
        sourceId: 'ally',
        targetId: 'foe',
        value: 42,
        effectiveness: 'advantage',
        label: '42',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        delayMs: 200,
      },
    );
    expect(vfx.getActiveEffectCount()).toBeGreaterThan(0);

    // 12 frames at 60 FPS = 200.00ms -> Beat 1 lands on Frame 12 with 75ms hitstop active
    for (let f = 0; f < 12; f++) {
      vfx.update(1 / 60);
    }
    expect(vfx.getHitstopRemainingMs()).toBeCloseTo(75, 2);
    const offFrame12 = vfx.getUnitTransform('foe').offsetX;
    expect(offFrame12).toBeGreaterThan(10); // Impact pose visible on Frame 12 (not delayed to Frame 13!)

    // Frames 13..15 (still inside 75ms hitstop): foe recoil MUST remain completely frozen
    for (let f = 0; f < 3; f++) {
      vfx.update(1 / 60);
      expect(vfx.getHitstopRemainingMs()).toBeGreaterThan(0);
      expect(vfx.getUnitTransform('foe').offsetX).toBeCloseTo(offFrame12, 5);
    }

    // After hitstop completes (3 more frames = +50ms past Frame 15): motion resumes cleanly
    for (let f = 0; f < 3; f++) {
      vfx.update(1 / 60);
    }
    expect(vfx.getHitstopRemainingMs()).toBe(0);
    expect(vfx.getUnitTransform('foe').offsetX).not.toBeCloseTo(offFrame12, 3);

    // 2. triggerUnitDefeat(..., 35) crossing during Beat 0's 75ms hitstop at 60 FPS MUST stay frozen at age=0
    const defeatVfx = new BattleVfxDirector({ reducedMotion: false });
    defeatVfx.trigger(
      {
        id: 'r8_b0_lethal',
        kind: 'crit',
        sourceId: 'ally',
        targetId: 'foe',
        value: 99,
        effectiveness: 'advantage',
        label: '99',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        delayMs: 0,
      },
    );
    defeatVfx.triggerUnitDefeat('foe', BATTLE_STAGE_SLOTS.foeFront, 35);
    for (let f = 0; f < 4; f++) {
      // t = 66.67ms (< 75ms Beat 0 hitstop, past 35ms defeat delay)
      defeatVfx.update(1 / 60);
    }
    expect(defeatVfx.getHitstopRemainingMs()).toBeGreaterThan(0);
    expect(defeatVfx.getUnitTransform('foe').isFainting).toBe(true);
    expect(defeatVfx.getUnitTransform('foe').offsetY).toBeCloseTo(0, 5);
    expect(defeatVfx.getUnitTransform('foe').alpha).toBeCloseTo(1, 5);

    // 3. Beat 0 active motion freezes on Beat 1's mid-frame hitstop activation
    const overlapVfx = new BattleVfxDirector({ reducedMotion: false });
    overlapVfx.trigger(
      {
        id: 'r8_b0_hit',
        kind: 'hit',
        sourceId: 'ally',
        targetId: 'foe',
        value: 15,
        effectiveness: 'neutral',
        label: '15',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        delayMs: 0,
      },
    );
    overlapVfx.trigger(
      {
        id: 'r8_b1_crit',
        kind: 'crit',
        sourceId: 'foe2',
        targetId: 'ally2',
        value: 28,
        effectiveness: 'neutral',
        label: '28',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        targetPos: BATTLE_STAGE_SLOTS.allyBackSlots[0],
        element: 'fire',
        delayMs: 200,
      },
    );
    overlapVfx.update(0.195); // Beat 0 lunge at activeAge = 150ms (45ms hitstop + 150ms sim)
    const beforeCross = overlapVfx.getUnitTransform('ally').offsetX;
    overlapVfx.update(0.05); // Crosses Beat 1 at +5ms; remaining 45ms frozen by Beat 1's 75ms hitstop
    const afterCross = overlapVfx.getUnitTransform('ally').offsetX;
    // Compare against a clean Beat 0 director advancing only +5ms from t=195ms (no Beat 1)
    const refB0 = new BattleVfxDirector({ reducedMotion: false });
    refB0.trigger(
      {
        id: 'r8_b0_hit',
        kind: 'hit',
        sourceId: 'ally',
        targetId: 'foe',
        value: 15,
        effectiveness: 'neutral',
        label: '15',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        delayMs: 0,
      },
    );
    refB0.update(0.195);
    expect(refB0.getUnitTransform('ally').offsetX).toBeCloseTo(beforeCross, 5);
    refB0.update(0.005);
    expect(afterCross).toBeCloseTo(refB0.getUnitTransform('ally').offsetX, 5);
    expect(afterCross).toBeGreaterThan(0); // At activeAge=155ms lunge still active (at 200ms it would be nearly 0)

    // 4. drawEchoWave renders visible arcs immediately at t=0 during hitstop
    const echoVfx = new BattleVfxDirector({ reducedMotion: false });
    echoVfx.trigger(
      {
        id: 'r8_echo_t0',
        kind: 'echo_discharge',
        sourceId: 'ally',
        targetId: 'foe',
        value: 18,
        effectiveness: 'neutral',
        label: '18',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        delayMs: 200,
      },
    );
    for (let f = 0; f < 12; f++) echoVfx.update(1 / 60);
    let arcCalls = 0;
    const recCtx = {
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      scale() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      arc() {
        arcCalls += 1;
      },
      ellipse() {},
      closePath() {},
      fill() {},
      stroke() {},
      setLineDash() {},
      fillRect() {},
      strokeRect() {},
      fillText() {},
      strokeText() {},
      measureText: () => ({ width: 24 }),
      createRadialGradient: () => ({ addColorStop() {} }),
      createLinearGradient: () => ({ addColorStop() {} }),
    } as unknown as CanvasRenderingContext2D;
    echoVfx.draw(recCtx, 1280, 720, 'world');
    expect(arcCalls).toBeGreaterThanOrEqual(2);

    // 5. beginTurnStep() clears pendingHitstops & getActiveEffectCount() drops accordingly
    const vfx2 = new BattleVfxDirector({ reducedMotion: false });
    vfx2.trigger(
      {
        id: 'r8_stale_hitstop',
        kind: 'crit',
        sourceId: 'ally',
        targetId: 'foe',
        value: 30,
        effectiveness: 'neutral',
        label: '30',
      },
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'metal',
        delayMs: 200,
      },
    );
    const countBeforeBegin = vfx2.getActiveEffectCount();
    vfx2.update(0.05);
    vfx2.beginTurnStep();
    expect(vfx2.getActiveEffectCount()).toBeLessThan(countBeforeBegin);
    vfx2.update(0.15);
    expect(vfx2.getHitstopRemainingMs()).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // [R8-P1-2] ExploreScene.teardownResources() releases 1280x720 vfx.bossVignetteCache
  // ---------------------------------------------------------------------------
  it('[R8-P1-2] releases the 1280x720 vfx.bossVignetteCache offscreen canvas on ExploreScene dispose/teardown', () => {
    const env = installFakeEnv({ search: '?seed=11' });
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    const vignetteCanvases = env.createdCanvases.filter(
      (c) => c.width === 1280 && c.height === 720,
    );
    expect(vignetteCanvases.length).toBeGreaterThan(0);

    scene.dispose();
    for (const c of vignetteCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
  });

  // ---------------------------------------------------------------------------
  // [R8-P1-3] ExploreScene preserves ArrowUp/ArrowDown native scrolling in Codex detail pane
  // ---------------------------------------------------------------------------
  it('[R8-P1-3] allows native ArrowUp/ArrowDown scrolling inside interactive Codex detail pane instead of preventing default', () => {
    expect(
      shouldPreventStageKeyDefault('ArrowDown', {
        codexOpen: true,
        settlementOpen: false,
        pactReplaceOpen: false,
        isInteractiveTarget: true,
      }),
    ).toBe(false);
    expect(
      shouldPreventStageKeyDefault('ArrowUp', {
        codexOpen: true,
        settlementOpen: false,
        pactReplaceOpen: false,
        isInteractiveTarget: true,
      }),
    ).toBe(false);
    // Outside Codex (gameplay explore/battle), Arrow keys still prevent page scrolling
    expect(
      shouldPreventStageKeyDefault('ArrowDown', {
        codexOpen: false,
        settlementOpen: false,
        pactReplaceOpen: false,
        isInteractiveTarget: true,
      }),
    ).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // [R8-P1-4] Wall bump does NOT trigger 60 FPS idle redraws under reducedMotion
  // ---------------------------------------------------------------------------
  it('[R8-P1-4] suppresses playerWallBump allocation under reducedMotion so wall bumps do not spin 60 FPS redraws for zero offset', () => {
    installFakeEnv({ osReduced: true, search: '?seed=11' });
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    const access = scene as unknown as {
      runState: RunState | null;
      playerWallBump: unknown;
      dispatch: (input: unknown) => void;
      toggleMotionMode: () => void;
    };
    access.toggleMotionMode();
    const state = access.runState!;
    const { width, height, tiles } = state.dungeon;
    const { x, y } = state.dungeon.playerPos;
    const wallDir = (
      [
        ['up', 0, -1],
        ['down', 0, 1],
        ['left', -1, 0],
        ['right', 1, 0],
      ] as const
    ).find(([_, dx, dy]) => {
      const nx = x + dx;
      const ny = y + dy;
      return nx < 0 || ny < 0 || nx >= width || ny >= height || tiles[ny * width + nx] === 'wall';
    });
    // Force player adjacent to a wall if start room center has open neighbors
    if (!wallDir) {
      let placed = false;
      for (let ty = 1; ty < height - 1 && !placed; ty++) {
        for (let tx = 1; tx < width - 1 && !placed; tx++) {
          if (tiles[ty * width + tx] !== 'wall' && tiles[(ty - 1) * width + tx] === 'wall') {
            access.runState = {
              ...state,
              dungeon: { ...state.dungeon, playerPos: { x: tx, y: ty } },
            };
            placed = true;
          }
        }
      }
      access.dispatch({ type: 'move', dir: 'up' });
    } else {
      access.dispatch({ type: 'move', dir: wallDir[0] });
    }

    expect(access.playerWallBump).toBeNull();
    scene.dispose();
  });

  // ---------------------------------------------------------------------------
  // [R8-P1-5] Tampered battle save hardening & liveAdapter living pactTarget guard
  // ---------------------------------------------------------------------------
  it('[R8-P1-5] rejects tampered saves with dead pactTargetUid, unbounded pactFactors, duplicate relics, or ghost enemyIntents, and liveAdapter skips fainted pactTargetUid', () => {
    const battleState = enterFirstBattle();
    const withTwoEnemies = structuredClone(battleState);
    if (withTwoEnemies.battle!.enemies.length === 1) {
      const clone = structuredClone(withTwoEnemies.battle!.enemies[0]!);
      (clone as { uid: string; row: 'front' | 'back' }).uid += '_2';
      (clone as { uid: string; row: 'front' | 'back' }).row = 'back';
      (withTwoEnemies.battle!.enemies as unknown[]).push(clone);
    }

    const loadTampered = (mutate: (s: ReturnType<typeof structuredClone<typeof withTwoEnemies>>) => void) => {
      const clone = structuredClone(withTwoEnemies);
      mutate(clone);
      const storage = createMemoryStorage();
      storage.setItem(
        RUN_STORAGE_KEY,
        JSON.stringify({
          schemaVersion: SAVE_SCHEMA_VERSION,
          savedAt: 1_700_000_000_000,
          stateHash: stateHash(clone),
          state: clone,
        }),
      );
      return loadRunSave(storage);
    };

    // 1. Dead pactTargetUid rejected
    expect(
      loadTampered((s) => {
        (s.battle!.enemies[0] as { hp: number }).hp = 0;
        (s.battle as { pactTargetUid: string | null }).pactTargetUid = s.battle!.enemies[0]!.uid;
      }).status,
    ).toBe('corrupted');

    // 2. Unbounded pactFactors rejected
    expect(
      loadTampered((s) => {
        (s.battle!.pactFactors as { chanceBp: number }).chanceBp = Number.MAX_SAFE_INTEGER;
      }).status,
    ).toBe('corrupted');
    expect(
      loadTampered((s) => {
        (s.battle!.pactFactors as { weakness: number }).weakness = 999;
      }).status,
    ).toBe('corrupted');

    // 3. Duplicate relic IDs rejected
    expect(
      loadTampered((s) => {
        const r = { id: 'relic_corrode_censer', active: true, charges: 0, maxCharges: null, triggeredCount: 0 };
        (s as unknown as { relics: unknown[] }).relics = [r, structuredClone(r)];
      }).status,
    ).toBe('corrupted');

    // 4. Ghost enemyIntents[].actorUid rejected
    expect(
      loadTampered((s) => {
        if (s.battle!.enemyIntents.length > 0) {
          (s.battle!.enemyIntents[0] as { actorUid: string }).actorUid = 'ghost_uid';
        }
      }).status,
    ).toBe('corrupted');

    // 5. liveAdapter defensively falls back to living enemy if pactTargetUid points to a fainted foe
    const deadPactState = structuredClone(withTwoEnemies);
    (deadPactState.battle!.enemies[0] as { hp: number }).hp = 0;
    (deadPactState.battle as { pactTargetUid: string | null }).pactTargetUid =
      deadPactState.battle!.enemies[0]!.uid;
    const vm = projectRunStateToViewModel(deadPactState, { content: CONTENT_PACK });
    expect(vm.battle?.binding?.targetInstanceId).toBe(deadPactState.battle!.enemies[1]!.uid);
  });

  // ---------------------------------------------------------------------------
  // [R8-P2-1] switch_active in explore blocked while pendingShrineOffer is open
  // ---------------------------------------------------------------------------
  it('[R8-P2-1] blocks explore switch_active with shrine_offer_pending while pendingShrineOffer is unresolved', () => {
    const base = createRun(778899, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      shrineChoiceMode: true,
    });
    const shrine = base.dungeon.shrines.find((s) => !s.claimed)!;
    const dirs: readonly [Direction, number, number][] = [
      ['right', -1, 0],
      ['left', 1, 0],
      ['down', 0, -1],
      ['up', 0, 1],
    ];
    let positioned: RunState | null = null;
    let enterDir: Direction = 'right';
    for (const [dir, dx, dy] of dirs) {
      const px = shrine.pos.x + dx;
      const py = shrine.pos.y + dy;
      if (base.dungeon.tiles[py * base.dungeon.width + px] !== 'wall') {
        positioned = {
          ...base,
          dungeon: {
            ...base.dungeon,
            playerPos: { x: px, y: py },
            encounters: base.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
          },
        };
        enterDir = dir;
        break;
      }
    }
    const offered = step(positioned!, { type: 'move', dir: enterDir }, CONTENT_PACK);
    expect(offered.pendingShrineOffer).toBeDefined();
    expect(offered.party.activeIndex).toBe(0);

    const switched = step(offered, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(switched.party.activeIndex).toBe(0);
    expect(
      switched.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'shrine_offer_pending',
      ),
    ).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // [R8-P2-2] pactReplaceModal zeroes sprite canvases & clears slotsGrid on close/destroy
  // ---------------------------------------------------------------------------
  it('[R8-P2-2] zeroes target & slot sprite canvases and clears slotsGrid on pactReplaceModal close() and destroy()', () => {
    const env = installFakeEnv();
    const host = new FakeEl('div');
    const modal = mountPactReplaceModal(host as unknown as HTMLElement, {
      onSelectSlot: () => {},
      onCancel: () => {},
    });
    const run = createRun(42, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    modal.open({
      targetIndex: 0,
      targetName: '锈蚀兽',
      targetSpeciesId: 'corrode_rust',
      targetClan: 'corrode',
      targetElement: 'metal',
      chancePct: 60,
      recommendedSlotIndex: 2,
      slots: vm.party.map((unit, slotIndex) => ({
        slotIndex,
        unit,
        isLivingActive: slotIndex === 0,
        isRecommended: slotIndex === 2,
      })),
    });

    const canvasesWhileOpen = env.createdCanvases.filter((c) => c.width > 0 && c.height > 0);
    expect(canvasesWhileOpen.length).toBeGreaterThanOrEqual(4); // 1 target + 3 slots

    modal.close();
    for (const c of canvasesWhileOpen) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
    const slotsGrid = host.findAll((el) => el.className.includes('nc-pact-replace-slots'))[0];
    expect(slotsGrid?.children.length).toBe(0);

    modal.destroy();
  });
});
