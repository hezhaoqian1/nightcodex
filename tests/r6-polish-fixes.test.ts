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
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  loadRunSave,
  saveMetaProgress,
  saveRunState,
  type MetaProgress,
  type StorageLike,
} from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type CreatureInstance, type RunState } from '../src/sim/index';
import type { BattleView, SaveNoticeView, UnitView } from '../src/ui/viewModel';

interface ExploreSceneTestAccess {
  runState: RunState | null;
  battleOutroView: BattleView | null;
  battleOutroRemainingSec: number;
  heldMoveDirs: unknown[];
  saveNotice: SaveNoticeView | null;
  vfx: BattleVfxDirector;
  audio: {
    playCue: (
      cue: string,
      options?: { element?: string; variant?: string; delaySec?: number },
    ) => boolean;
  };
  create(): void;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  dispatch(input: unknown, isRepeat?: boolean, glideCarryoverSec?: number): void;
  refreshViewModel(): void;
  drawBattleUnitWithPedestal(
    ctx: CanvasRenderingContext2D,
    entry: {
      readonly unit: UnitView;
      readonly slotIndex: number;
      readonly pos: { readonly x: number; readonly y: number };
      readonly size: number;
      readonly isFront: boolean;
    },
  ): void;
  update(time: number, delta: number): void;
  dispose(): void;
}

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem(key: string): string | null {
      return map.has(key) ? (map.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      map.set(key, value);
    },
    removeItem(key: string): void {
      map.delete(key);
    },
  };
}

function makeKeyEvent(code: string, repeat = false): {
  readonly event: KeyboardEvent;
  readonly isDefaultPrevented: () => boolean;
} {
  let prevented = false;
  const event = {
    code,
    repeat,
    defaultPrevented: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: null,
    preventDefault() {
      prevented = true;
    },
  } as unknown as KeyboardEvent;
  return {
    event,
    isDefaultPrevented: () => prevented,
  };
}

function createSpyCanvasCtx() {
  let fillCalls = 0;
  const translates: Array<{ x: number; y: number }> = [];
  const scales: Array<{ x: number; y: number }> = [];
  const alphas: number[] = [];
  let globalAlphaVal = 1;
  const noop = () => {};
  const ctx = {
    save: noop,
    restore: noop,
    translate(x: number, y: number) {
      translates.push({ x, y });
    },
    rotate: noop,
    scale(x: number, y: number) {
      scales.push({ x, y });
    },
    setTransform: noop,
    clearRect: noop,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    closePath: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    clip: noop,
    stroke: noop,
    fill() {
      fillCalls += 1;
    },
    fillRect: noop,
    strokeRect: noop,
    setLineDash: noop,
    fillText: noop,
    strokeText: noop,
    drawImage: noop,
    measureText: () => ({ width: 32 }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    get globalAlpha() {
      return globalAlphaVal;
    },
    set globalAlpha(v: number) {
      globalAlphaVal = v;
      alphas.push(v);
    },
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    getFillCalls: () => fillCalls,
    resetFillCalls: () => {
      fillCalls = 0;
    },
    translates,
    scales,
    alphas,
  };
}

function enterFirstBattle(
  seed: number,
  starterParty: readonly { readonly speciesId: string }[],
): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK });
  const enc = state.dungeon.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('Expected unresolved encounter on floor 1');

  const { width, height, tiles } = state.dungeon;
  const startIdx = state.dungeon.playerPos.y * width + state.dungeon.playerPos.x;
  const goalIdx = enc.pos.y * width + enc.pos.x;
  const prev = new Int32Array(width * height).fill(-1);
  const visited = new Uint8Array(width * height);
  const queue = [startIdx];
  visited[startIdx] = 1;
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++]!;
    if (cur === goalIdx) break;
    const cx = cur % width;
    const cy = Math.floor(cur / width);
    for (const [dx, dy] of [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
    ] as const) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (visited[nIdx] || tiles[nIdx] === 'wall') continue;
      visited[nIdx] = 1;
      prev[nIdx] = cur;
      queue.push(nIdx);
    }
  }
  const pathIndices: number[] = [];
  let cur = goalIdx;
  while (cur !== startIdx && cur !== -1) {
    pathIndices.push(cur);
    cur = prev[cur]!;
  }
  pathIndices.reverse();
  for (const idx of pathIndices) {
    if (state.phase === 'battle') break;
    const tx = idx % width;
    const ty = Math.floor(idx / width);
    const { x, y } = state.dungeon.playerPos;
    const dir = tx > x ? 'right' : tx < x ? 'left' : ty > y ? 'down' : 'up';
    state = step(state, { type: 'move', dir }, CONTENT_PACK);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle');
  }
  return state;
}

describe('R6 Polish & Edge-Case Audit Regression Fixes (5 Verified Bugs)', () => {
  const origWindowDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const origLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const origHTMLElementDesc = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
  const origHTMLButtonElementDesc = Object.getOwnPropertyDescriptor(globalThis, 'HTMLButtonElement');

  afterEach(() => {
    const restoreProp = (key: string, desc: PropertyDescriptor | undefined) => {
      if (desc === undefined) {
        Reflect.deleteProperty(globalThis, key);
      } else {
        Object.defineProperty(globalThis, key, desc);
      }
    };
    restoreProp('window', origWindowDesc);
    restoreProp('localStorage', origLocalStorageDesc);
    restoreProp('HTMLElement', origHTMLElementDesc);
    restoreProp('HTMLButtonElement', origHTMLButtonElementDesc);
  });

  function installFakeWindow(search = '?seed=11', storage = createMemoryStorage()) {
    if (typeof (globalThis as { HTMLElement?: unknown }).HTMLElement === 'undefined') {
      class MockHTMLElement {}
      class MockHTMLButtonElement extends MockHTMLElement {}
      Object.defineProperty(globalThis, 'HTMLElement', {
        value: MockHTMLElement,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'HTMLButtonElement', {
        value: MockHTMLButtonElement,
        configurable: true,
        writable: true,
      });
    }
    const listeners: Array<{ type: string; listener: (ev?: unknown) => void }> = [];
    const fakeWindow = {
      location: { search },
      matchMedia: () => ({
        matches: false,
        media: '',
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      localStorage: storage,
      addEventListener(type: string, listener: (ev?: unknown) => void) {
        listeners.push({ type, listener });
      },
      removeEventListener(type: string, listener: (ev?: unknown) => void) {
        const idx = listeners.findIndex((e) => e.type === type && e.listener === listener);
        if (idx >= 0) listeners.splice(idx, 1);
      },
    };
    Object.defineProperty(globalThis, 'window', {
      value: fakeWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    });
    return { storage, listeners, fakeWindow };
  }

  // ---------------------------------------------------------------------------
  // Bug 1: defeat_fade corpse snaps upright mid-outro + delayed ash particles + delayed defeat SFX
  // ---------------------------------------------------------------------------
  it('[R6-Bug1] holds defeat_fade collapsed pose across 415ms..740ms outro, honors delayMs on ash particles, and passes delaySec to unit-defeat SFX', () => {
    // 1a. defeat_fade MUST hold collapsed terminal pose throughout 415ms..740ms (never snapping upright at 420ms)
    const vfx = new BattleVfxDirector({ reducedMotion: false });
    vfx.triggerUnitDefeat('foe_0', BATTLE_STAGE_SLOTS.foeFront, 35);

    vfx.update(0.415);
    const at415 = vfx.getUnitTransform('foe_0');
    expect(at415.offsetY).toBeGreaterThanOrEqual(25);
    expect(at415.scaleX).toBeLessThanOrEqual(0.88);
    expect(at415.scaleY).toBeLessThanOrEqual(0.7);
    expect(at415.alpha).toBeLessThanOrEqual(0.25);
    expect(at415.isFainting).toBe(true);

    // Mid-outro samples (420ms, 560ms, 740ms) MUST stay collapsed with ZERO upright pop-back!
    for (const stepSec of [0.005, 0.14, 0.18]) {
      vfx.update(stepSec);
      const tf = vfx.getUnitTransform('foe_0');
      expect(tf.offsetY).toBeCloseTo(27, 1);
      expect(tf.scaleX).toBeCloseTo(0.86, 2);
      expect(tf.scaleY).toBeCloseTo(0.68, 2);
      expect(tf.alpha).toBeCloseTo(0.22, 2);
      expect(tf.isFainting).toBe(true);
    }

    // Eventually expires cleanly after hold window so idle battles do not spin VFX forever
    vfx.update(1.5);
    expect(vfx.getActiveEffectCount()).toBe(0);

    // 1b. Delayed ash particles (delayMs = 455) MUST NOT draw or expire before collapse begins!
    const delayedVfx = new BattleVfxDirector({ reducedMotion: false });
    const spy = createSpyCanvasCtx();
    delayedVfx.triggerUnitDefeat('foe_late', BATTLE_STAGE_SLOTS.foeFront, 455);

    // At t = 200ms (< 455ms delay): particles must stay dormant & invisible (0 drawn!)
    delayedVfx.update(0.2);
    spy.resetFillCalls();
    delayedVfx.draw(spy.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(spy.getFillCalls()).toBe(0);
    expect(delayedVfx.getActiveParticleCount()).toBe(10);

    // At t = 500ms (45ms into collapse): all 10 ash particles MUST now be alive and visibly bursting!
    delayedVfx.update(0.3);
    expect(delayedVfx.getActiveParticleCount()).toBe(10);
    spy.resetFillCalls();
    delayedVfx.draw(spy.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(spy.getFillCalls()).toBeGreaterThanOrEqual(10);

    // At t = 1000ms (past 455ms + 440ms): ash particles expire cleanly
    delayedVfx.update(0.5);
    expect(delayedVfx.getActiveParticleCount()).toBe(0);

    // 1c. ExploreScene passes { delaySec: defeatDelayMs / 1000 } when playing 'unit-defeat' SFX
    //     for both beat-0 kills (0.035s) and beat-1 counter-attack kills (0.235s),
    //     AND keeps fainted corpses collapsed in drawBattleUnitWithPedestal after defeat_fade expires
    installFakeWindow('?seed=20261128');
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      const battleBase = enterFirstBattle(20261128, [
        { speciesId: 'ember_candle' },
        { speciesId: 'corrode_moss' },
      ]);
      const enemy0 = battleBase.battle!.enemies[0]!;
      const ally0 = battleBase.party.members[0]!;
      const ally1 = battleBase.party.members[1]!;

      // Beat-1 counter-attack kill: ally hits sturdy foe on beat 0, foe counter-attacks and kills 1-HP ally on beat 1 (defeatDelayMs = 235ms)
      const beat1CounterKillState: RunState = {
        ...battleBase,
        party: {
          ...battleBase.party,
          members: [
            { ...ally0, hp: 1, maxHp: 60, atk: 5, def: 1, shield: 0 },
            { ...ally1, hp: 120, maxHp: 120 },
          ],
        },
        battle: {
          ...battleBase.battle!,
          enemies: [{ ...enemy0, hp: 200, maxHp: 200, atk: 60, shield: 0 }],
        },
      };
      scene.runState = beat1CounterKillState;
      scene.refreshViewModel();

      const playCueSpy = vi.spyOn(scene.audio, 'playCue');
      scene.dispatch({ type: 'use_skill', skillIndex: 0 });

      const beat1DefeatCalls = playCueSpy.mock.calls.filter(([cue]) => cue === 'unit-defeat');
      expect(beat1DefeatCalls.length).toBe(1);
      expect(beat1DefeatCalls[0]?.[1]?.delaySec).toBeCloseTo(0.235, 3);

      // Beat-0 lethal strike: active ally kills 1-HP foe on beat 0 (defeatDelayMs = 35ms)
      playCueSpy.mockClear();
      const beat0KillState: RunState = {
        ...battleBase,
        party: {
          ...battleBase.party,
          members: [{ ...ally0, hp: 200, maxHp: 200, atk: 80 }],
        },
        battle: {
          ...battleBase.battle!,
          enemies: [{ ...enemy0, hp: 1, maxHp: 60, shield: 0 }],
        },
      };
      scene.runState = beat0KillState;
      scene.refreshViewModel();
      scene.dispatch({ type: 'use_skill', skillIndex: 0 });

      const beat0DefeatCalls = playCueSpy.mock.calls.filter(([cue]) => cue === 'unit-defeat');
      expect(beat0DefeatCalls.length).toBe(1);
      expect(beat0DefeatCalls[0]?.[1]?.delaySec).toBeCloseTo(0.035, 3);

      // Even after VFX clears (multi-turn battle fainted corpse), drawBattleUnitWithPedestal keeps collapsed pose
      scene.vfx.clear();
      const corpseSpy = createSpyCanvasCtx();
      const deadUnit: UnitView = {
        instanceId: enemy0.uid,
        speciesId: enemy0.speciesId,
        name: '已退场异兽',
        clan: 'corrode',
        element: 'wood',
        side: 'foe',
        row: 'back',
        isActive: false,
        isBoss: false,
        hp: 0,
        maxHp: 60,
        shield: 0,
        weakness: 0,
        hostility: 0,
        charge: 0,
        maxCharge: 4,
        spd: 10,
        affixes: [],
        statuses: [],
      };
      scene.drawBattleUnitWithPedestal(corpseSpy.ctx, {
        unit: deadUnit,
        slotIndex: 0,
        pos: BATTLE_STAGE_SLOTS.foeBackSlots[0]!,
        size: 84,
        isFront: false,
      });
      expect(
        corpseSpy.translates.some(
          (t) =>
            Math.abs(t.x - BATTLE_STAGE_SLOTS.foeBackSlots[0]!.x) < 1 &&
            Math.abs(t.y - (BATTLE_STAGE_SLOTS.foeBackSlots[0]!.y + 27)) < 1,
        ),
      ).toBe(true);
      expect(
        corpseSpy.scales.some((s) => Math.abs(s.x - 0.86) < 0.02 && Math.abs(s.y - 0.68) < 0.02),
      ).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // Bug 2: Space / Enter / battle keys during battle outro leak wait / interact / flee
  // ---------------------------------------------------------------------------
  it('[R6-Bug2] consumes Space/Enter and battle keys (J/K/L/P/F/Tab) during battle outro without cancelling outro or stepping explore wait/interact', () => {
    installFakeWindow('?seed=20261128');
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      const battleBase = enterFirstBattle(20261128, [{ speciesId: 'ember_candle' }]);
      const enemy0 = battleBase.battle!.enemies[0]!;
      const ally0 = battleBase.party.members[0]!;
      // Place player right on unlocked stairs so a leaked Enter/interact would immediately descend to floor 2!
      const stairsPos = battleBase.dungeon.stairsPos;
      const lethalOnStairs: RunState = {
        ...battleBase,
        dungeon: {
          ...battleBase.dungeon,
          playerPos: { ...stairsPos },
          stairsUnlocked: true,
        },
        party: {
          ...battleBase.party,
          members: [{ ...ally0, hp: 200, maxHp: 200, atk: 90, spd: 80 }],
        },
        battle: {
          ...battleBase.battle!,
          enemies: [{ ...enemy0, hp: 1, maxHp: 50, shield: 0, spd: 1 }],
        },
      };
      scene.runState = lethalOnStairs;
      scene.refreshViewModel();

      // Deliver killing blow -> transitions to explore with active 0.74s battle outro
      scene.dispatch({ type: 'use_skill', skillIndex: 0 });
      expect(scene.runState!.phase).toBe('explore');
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.5);

      const tickAtKill = scene.runState!.tick;
      const floorAtKill = scene.runState!.floor;

      // Rapidly press every battle-overlapping key during outro
      for (const code of ['Space', 'Enter', 'KeyJ', 'KeyK', 'KeyL', 'KeyP', 'KeyF', 'Tab']) {
        const { event, isDefaultPrevented } = makeKeyEvent(code, false);
        scene.onKeyDown(event);
        expect(scene.battleOutroRemainingSec, `${code} must not cancel battle outro`).toBeGreaterThan(0.5);
        expect(scene.runState!.tick, `${code} must not leak explore wait/interact/flee`).toBe(tickAtKill);
        expect(scene.runState!.floor, `${code} must not accidentally descend stairs`).toBe(floorAtKill);
        if (code === 'Space' || code === 'Enter' || code === 'Tab') {
          expect(isDefaultPrevented(), `${code} should preventDefault during outro`).toBe(true);
        }
      }

      // Once outro finishes naturally, Space resumes normal explore wait behavior
      for (let i = 0; i < 20; i += 1) {
        scene.update(i * 50, 50);
      }
      expect(scene.battleOutroRemainingSec).toBe(0);
      scene.onKeyDown(makeKeyEvent('Space', false).event);
      expect(scene.runState!.tick).toBe(tickAtKill + 1);

      // Movement keys (WASD/Arrows) still cleanly exit an active battle outro without sluggishness
      scene.runState = lethalOnStairs;
      scene.refreshViewModel();
      scene.dispatch({ type: 'use_skill', skillIndex: 0 });
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.5);
      const moveTickBefore = scene.runState!.tick;
      scene.onKeyDown(makeKeyEvent('KeyD', false).event);
      scene.onKeyUp(makeKeyEvent('KeyD', false).event);
      expect(scene.battleOutroRemainingSec).toBe(0);
      expect(scene.runState!.tick).toBeGreaterThanOrEqual(moveTickBefore);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // Bug 3: Mid-battle 2-foe front kill spawns death ash on fainted foe's rendered pedestal & animates promoted foe swap-in
  // ---------------------------------------------------------------------------
  it('[R6-Bug3] spawns mid-battle death ash at fainted foe rendered back pedestal and triggers swap-in animation on newly promoted front foe', () => {
    installFakeWindow('?seed=20261128');
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      const battleBase = enterFirstBattle(20261128, [{ speciesId: 'ember_candle' }]);
      const baseEnemy = battleBase.battle!.enemies[0]!;
      const ally0 = battleBase.party.members[0]!;
      const frontEnemy: CreatureInstance = {
        ...baseEnemy,
        uid: 'foe_front_die',
        speciesId: 'corrode_moss',
        row: 'front',
        hp: 1,
        maxHp: 60,
        shield: 0,
        spd: 1,
        statuses: [],
      };
      const backEnemy: CreatureInstance = {
        ...baseEnemy,
        uid: 'foe_back_promote',
        speciesId: 'seal_ink',
        row: 'back',
        hp: 120,
        maxHp: 120,
        shield: 0,
        spd: 1,
        statuses: [],
      };
      const twoFoeState: RunState = {
        ...battleBase,
        party: {
          ...battleBase.party,
          members: [{ ...ally0, hp: 200, maxHp: 200, atk: 80, spd: 80 }],
        },
        battle: {
          ...battleBase.battle!,
          enemies: [frontEnemy, backEnemy],
          pactTargetUid: frontEnemy.uid,
        },
      };
      scene.runState = twoFoeState;
      scene.refreshViewModel();

      const defeatSpy = vi.spyOn(scene.vfx, 'triggerUnitDefeat');
      const vfxWithSwap = scene.vfx as BattleVfxDirector & {
        triggerUnitSwap?: (unitId: string, dir: 'in' | 'out', opts?: unknown) => void;
      };
      const swapSpy =
        typeof vfxWithSwap.triggerUnitSwap === 'function'
          ? vi.spyOn(vfxWithSwap, 'triggerUnitSwap')
          : null;

      // Kill front foe while back foe stays healthy -> battle continues!
      scene.dispatch({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });
      expect(scene.runState!.phase).toBe('battle');
      expect(scene.runState!.battle!.enemies[0]!.hp).toBe(0);
      expect(scene.runState!.battle!.enemies[1]!.hp).toBeGreaterThan(0);

      // Death ash MUST spawn at foeBackSlots[0] (where fainted foe_front_die now renders), NEVER at foeFront!
      expect(defeatSpy).toHaveBeenCalledTimes(1);
      const [faintedUid, faintedPos] = defeatSpy.mock.calls[0]!;
      expect(faintedUid).toBe('foe_front_die');
      expect(faintedPos).toEqual(BATTLE_STAGE_SLOTS.foeBackSlots[0]);

      // Newly promoted healthy front foe MUST receive a swap-in animation!
      expect(swapSpy).not.toBeNull();
      expect(swapSpy!).toHaveBeenCalledWith(
        'foe_back_promote',
        'in',
        expect.anything(),
      );
      const promotedTf = scene.vfx.getUnitTransform('foe_back_promote');
      expect(promotedTf.scaleX).toBeLessThan(1);
      expect(Math.abs(promotedTf.offsetX)).toBeGreaterThan(5);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // Bug 4: >24-species codex saves preserve pactedSpeciesCount <= totalSpeciesCount in ExploreScene
  // ---------------------------------------------------------------------------
  it('[R6-Bug4] preserves pactedSpeciesCount <= totalSpeciesCount on >24-species saves across resume and fresh boot while still healing stale-48 saves', () => {
    const buildExpandedCodex = () => {
      const entries: Record<
        string,
        {
          readonly speciesId: string;
          readonly seenCount: number;
          readonly pactedCount: number;
          readonly discoveredAffixes: readonly string[];
        }
      > = {};
      for (const sp of CONTENT_PACK.species) {
        entries[sp.id] = {
          speciesId: sp.id,
          seenCount: 2,
          pactedCount: 1,
          discoveredAffixes: [],
        };
      }
      entries['dlc_extra_alpha'] = {
        speciesId: 'dlc_extra_alpha',
        seenCount: 1,
        pactedCount: 1,
        discoveredAffixes: [],
      };
      entries['dlc_extra_beta'] = {
        speciesId: 'dlc_extra_beta',
        seenCount: 1,
        pactedCount: 1,
        discoveredAffixes: [],
      };
      const count = Object.keys(entries).length; // baseSpeciesCount + 2
      return {
        entries,
        pactedSpeciesCount: count,
        totalSpeciesCount: count,
        globalBonusBp: 1000,
      };
    };

    const baseSpeciesCount = CONTENT_PACK.species.length;
    const expandedTotal = baseSpeciesCount + 2;

    // 4a. Resume mode with expanded (base + 2) codex save
    const storageResume = createMemoryStorage();
    const expandedCodex = buildExpandedCodex();
    const baseRun = createRun(77, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
    });
    const expandedRun: RunState = {
      ...baseRun,
      codex: expandedCodex,
    };
    const expandedMeta: MetaProgress = {
      codex: expandedCodex,
      unlockedRelicIds: [],
      bestFloor: 3,
      runsCompleted: 1,
      runsAttempted: 2,
    };
    expect(saveRunState(expandedRun, storageResume).ok).toBe(true);
    expect(saveMetaProgress(expandedMeta, storageResume).ok).toBe(true);

    installFakeWindow('', storageResume);
    const resumeScene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      expect(resumeScene.runState!.codex.pactedSpeciesCount).toBe(expandedTotal);
      expect(resumeScene.runState!.codex.totalSpeciesCount).toBe(expandedTotal);
      expect(resumeScene.runState!.codex.pactedSpeciesCount).toBeLessThanOrEqual(
        resumeScene.runState!.codex.totalSpeciesCount,
      );
      expect(resumeScene.runState!.codex.globalBonusBp).toBe(1000);
      expect(resumeScene.saveNotice?.text ?? '').toContain(`${expandedTotal}/${expandedTotal}`);
      expect(resumeScene.saveNotice?.text ?? '').not.toContain(`${expandedTotal}/${baseSpeciesCount}`);
      // Persisted run save MUST remain valid if reloaded
      expect(loadRunSave(storageResume).status).toBe('ok');
    } finally {
      resumeScene.dispose();
    }

    // 4b. Fresh boot with expanded (base + 2) meta save (no run save)
    const storageFresh = createMemoryStorage();
    expect(saveMetaProgress(expandedMeta, storageFresh).ok).toBe(true);
    installFakeWindow('', storageFresh);
    const freshScene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      expect(freshScene.runState!.codex.pactedSpeciesCount).toBe(expandedTotal);
      expect(freshScene.runState!.codex.totalSpeciesCount).toBe(expandedTotal);
      expect(freshScene.runState!.codex.pactedSpeciesCount).toBeLessThanOrEqual(
        freshScene.runState!.codex.totalSpeciesCount,
      );
      expect(freshScene.saveNotice?.text ?? '').toContain(`${expandedTotal}/${expandedTotal}`);
      expect(freshScene.saveNotice?.text ?? '').not.toContain(`${expandedTotal}/${baseSpeciesCount}`);
      // Fresh run persisted to localStorage MUST reload cleanly without failing pacted <= total validation!
      expect(loadRunSave(storageFresh).status).toBe('ok');
    } finally {
      freshScene.dispose();
    }

    // 4c. Stale inflated-total save STILL heals cleanly to 5/baseSpeciesCount
    const storageStale48 = createMemoryStorage();
    const staleTotal = Math.max(48, baseSpeciesCount + 12);
    const fiveEntries: Record<
      string,
      {
        readonly speciesId: string;
        readonly seenCount: number;
        readonly pactedCount: number;
        readonly discoveredAffixes: readonly string[];
      }
    > = {};
    for (const sp of CONTENT_PACK.species.slice(0, 5)) {
      fiveEntries[sp.id] = {
        speciesId: sp.id,
        seenCount: 1,
        pactedCount: 1,
        discoveredAffixes: [],
      };
    }
    const stale48Run: RunState = {
      ...baseRun,
      codex: {
        entries: fiveEntries,
        pactedSpeciesCount: 5,
        totalSpeciesCount: staleTotal,
        globalBonusBp: Math.floor((5 * 1000) / staleTotal),
      },
    };
    expect(saveRunState(stale48Run, storageStale48).ok).toBe(true);
    installFakeWindow('', storageStale48);
    const healedScene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      expect(healedScene.runState!.codex.pactedSpeciesCount).toBe(5);
      expect(healedScene.runState!.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
      expect(healedScene.runState!.codex.globalBonusBp).toBe(
        Math.floor((5 * 1000) / CONTENT_PACK.species.length),
      );
      expect(healedScene.saveNotice?.text ?? '').toContain(`5/${CONTENT_PACK.species.length}`);
      expect(loadRunSave(storageStale48).status).toBe('ok');
    } finally {
      healedScene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // Bug 5: contextmenu clears held movement & dual-key (KeyD + ArrowRight) keeps moving
  // ---------------------------------------------------------------------------
  it('[R6-Bug5] clears held movement on right-click contextmenu (and cleans up listener on dispose) and keeps moving on dual-key KeyD + ArrowRight release', () => {
    const { listeners } = installFakeWindow('?seed=11');
    const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
    try {
      scene.create();

      // 5a. contextmenu listener MUST be registered and clear held movement
      const ctxMenuListeners = listeners.filter((l) => l.type === 'contextmenu');
      expect(ctxMenuListeners.length).toBeGreaterThanOrEqual(1);

      scene.onKeyDown(makeKeyEvent('KeyD', false).event);
      expect(scene.heldMoveDirs.length).toBe(1);

      for (const entry of [...ctxMenuListeners]) {
        entry.listener({});
      }
      expect(scene.heldMoveDirs.length).toBe(0);

      const posAfterContextMenu = { ...scene.runState!.dungeon.playerPos };
      for (let f = 0; f < 20; f += 1) {
        scene.update(f * 16.67, 16.67);
      }
      expect(scene.runState!.dungeon.playerPos).toEqual(posAfterContextMenu);

      // 5b. Dual-key (KeyD + ArrowRight): releasing KeyD while ArrowRight stays held MUST keep moving!
      // Step onto seed=11's open corridor first (right, up, up) then move left with KeyA + ArrowLeft!
      const moveAndSettle = (code: string) => {
        scene.onKeyDown(makeKeyEvent(code, false).event);
        scene.onKeyUp(makeKeyEvent(code, false).event);
        for (let f = 0; f < 10; f += 1) {
          scene.update(f * 16.67, 16.67);
        }
      };
      // Reset cleanly to fresh seed=11 start position by creating a fresh scene? We only moved 1 step right,
      // which IS already the first step of seed=11's (right, up, up) corridor setup!
      moveAndSettle('ArrowUp');
      moveAndSettle('ArrowUp');

      // Hold both KeyA and ArrowLeft (same direction 'left'), then release KeyA while keeping ArrowLeft held!
      scene.onKeyDown(makeKeyEvent('KeyA', false).event);
      scene.onKeyDown(makeKeyEvent('ArrowLeft', false).event);
      scene.onKeyUp(makeKeyEvent('KeyA', false).event);

      // ArrowLeft is still held -> heldMoveDirs MUST NOT be empty!
      expect(scene.heldMoveDirs.length).toBe(1);

      const xAfterKeyARelease = scene.runState!.dungeon.playerPos.x;
      for (let f = 0; f < 30; f += 1) {
        scene.update(2000 + f * 16.67, 16.67);
      }
      // Must have continued stepping left smoothly while ArrowLeft remained held
      expect(scene.runState!.dungeon.playerPos.x).toBeLessThan(xAfterKeyARelease - 1);

      // Releasing ArrowLeft stops held movement cleanly
      scene.onKeyUp(makeKeyEvent('ArrowLeft', false).event);
      expect(scene.heldMoveDirs.length).toBe(0);
    } finally {
      scene.dispose();
    }

    // After dispose(), contextmenu listener MUST be unregistered
    expect(listeners.filter((l) => l.type === 'contextmenu').length).toBe(0);
  });
});
