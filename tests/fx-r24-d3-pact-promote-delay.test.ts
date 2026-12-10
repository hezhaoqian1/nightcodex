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
import { PALETTE } from '../src/render/palette';
import type { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type RunState, type SimEvent } from '../src/sim/index';
import type { BattleEventView, BattleView, UiViewModel, UnitView } from '../src/ui/viewModel';

interface MiniEl {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  innerHTML: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  children: MiniEl[];
  parentNode: MiniEl | null;
  width?: number;
  height?: number;
  getContext?: () => CanvasRenderingContext2D;
  classList: {
    add: (...cs: string[]) => void;
    remove: (...cs: string[]) => void;
    toggle: (c: string, force?: boolean) => boolean;
    contains: (c: string) => boolean;
  };
  appendChild: (c: MiniEl) => MiniEl;
  removeChild: (c: MiniEl) => MiniEl;
  replaceChildren: (...nodes: Array<MiniEl | string>) => void;
  insertBefore: (c: MiniEl, r: MiniEl | null) => MiniEl;
  remove: () => void;
  focus: () => void;
  blur: () => void;
  setAttribute: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
  getAttribute: (k: string) => string | null;
  addEventListener: () => void;
  removeEventListener: () => void;
  querySelector: () => MiniEl | null;
  querySelectorAll: () => MiniEl[];
  getBoundingClientRect: () => DOMRect;
}

function createNoopCanvasContext(): CanvasRenderingContext2D {
  const fakeGradient = { addColorStop: () => {} };
  const ctx = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    fillStyle: PALETTE.inkDeep,
    strokeStyle: PALETTE.inkDeep,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '14px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowBlur: 0,
    shadowColor: 'transparent',
    save: () => {},
    restore: () => {},
    setLineDash: () => {},
    getLineDash: () => [],
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    arc: () => {},
    ellipse: () => {},
    rect: () => {},
    quadraticCurveTo: () => {},
    bezierCurveTo: () => {},
    fill: () => {},
    stroke: () => {},
    clip: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    clearRect: () => {},
    fillText: () => {},
    strokeText: () => {},
    measureText: (text: string) => ({ width: text.length * 8 }),
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    setTransform: () => {},
    resetTransform: () => {},
    drawImage: () => {},
    createLinearGradient: () => fakeGradient,
    createRadialGradient: () => fakeGradient,
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

function makeMiniEl(tag: string): MiniEl {
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const el: MiniEl = {
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    innerHTML: '',
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    classList: {
      add: (...cs: string[]) => {
        for (const c of cs) classes.add(c);
        el.className = Array.from(classes).join(' ');
      },
      remove: (...cs: string[]) => {
        for (const c of cs) classes.delete(c);
        el.className = Array.from(classes).join(' ');
      },
      toggle: (c: string, force?: boolean) => {
        const next = force ?? !classes.has(c);
        if (next) classes.add(c);
        else classes.delete(c);
        el.className = Array.from(classes).join(' ');
        return next;
      },
      contains: (c: string) => classes.has(c),
    },
    appendChild(child: MiniEl): MiniEl {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    removeChild(child: MiniEl): MiniEl {
      const idx = el.children.indexOf(child);
      if (idx >= 0) el.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    replaceChildren(...nodes: Array<MiniEl | string>): void {
      for (const ch of el.children) ch.parentNode = null;
      el.children.length = 0;
      for (const n of nodes) {
        if (typeof n !== 'string') {
          n.parentNode = el;
          el.children.push(n);
        }
      }
    },
    insertBefore(c: MiniEl, r: MiniEl | null): MiniEl {
      c.parentNode = el;
      const idx = r !== null ? el.children.indexOf(r) : -1;
      if (idx >= 0) el.children.splice(idx, 0, c);
      else el.children.push(c);
      return c;
    },
    remove(): void {
      if (el.parentNode !== null) el.parentNode.removeChild(el);
    },
    focus(): void {},
    blur(): void {},
    setAttribute: (k: string, v: string) => {
      attrs.set(k, v);
    },
    removeAttribute: (k: string) => {
      attrs.delete(k);
    },
    getAttribute: (k: string) => attrs.get(k) ?? null,
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () =>
      ({
        left: 0,
        top: 0,
        right: VIEWPORT.width,
        bottom: VIEWPORT.height,
        width: VIEWPORT.width,
        height: VIEWPORT.height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect,
  };
  if (tag.toLowerCase() === 'canvas') {
    el.width = VIEWPORT.width;
    el.height = VIEWPORT.height;
    el.getContext = () => createNoopCanvasContext();
  }
  return el;
}

interface UnitMotionSnapshot {
  readonly unitId: string;
  readonly kind: string;
  readonly ageMs: number;
  readonly durationMs: number;
  readonly delayMs: number;
}

interface VfxInternalsAccess {
  readonly unitMotions: readonly UnitMotionSnapshot[];
}

interface BootedSceneAccess {
  create(): void;
  dispose(): void;
  vfx: BattleVfxDirector;
  currentVm: UiViewModel;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
  ): void;
}

let restoreDom: (() => void) | null = null;
afterEach(() => {
  vi.restoreAllMocks();
  if (restoreDom !== null) {
    restoreDom();
    restoreDom = null;
  }
});

function bootExploreScene(): BootedSceneAccess {
  const keys = ['document', 'window', 'localStorage'] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of keys) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));

  const host = makeMiniEl('div');
  const body = makeMiniEl('body');
  const head = makeMiniEl('head');
  body.appendChild(host);
  const store = new Map<string, string>();
  const fakeStorage = {
    get length(): number {
      return store.size;
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
  };

  Object.defineProperty(globalThis, 'document', {
    value: {
      body,
      head,
      hidden: false,
      createElement: (tag: string) => makeMiniEl(tag),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    configurable: true,
    writable: true,
  });

  Object.defineProperty(globalThis, 'window', {
    value: {
      location: {
        search: '?new=1&seed=20261224',
        href: 'http://127.0.0.1:16791/',
      },
      innerWidth: VIEWPORT.width,
      innerHeight: VIEWPORT.height,
      devicePixelRatio: 1,
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout: () => 1,
      clearTimeout: () => {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
      matchMedia: (query: string) => ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    },
    configurable: true,
    writable: true,
  });

  Object.defineProperty(globalThis, 'localStorage', {
    value: fakeStorage,
    configurable: true,
    writable: true,
  });

  restoreDom = () => {
    for (const k of keys) {
      const desc = saved.get(k);
      if (desc !== undefined) Object.defineProperty(globalThis, k, desc);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  };

  const scene = new ExploreScene({
    uiContainer: host as unknown as HTMLElement,
  }) as unknown as BootedSceneAccess;
  scene.create();
  return scene;
}

function makeUnit(overrides?: Partial<UnitView>): UnitView {
  return {
    instanceId: 'a0',
    speciesId: 'echo_eave',
    name: '檐鸣兽',
    clan: 'echo',
    element: 'metal',
    side: 'ally',
    row: 'front',
    isActive: true,
    isBoss: false,
    hp: 80,
    maxHp: 100,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 0,
    maxCharge: null,
    spd: 12,
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

function makeBattleView(overrides: Partial<BattleView>): BattleView {
  const ally = makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', element: 'metal' });
  return {
    turn: 3,
    isBoss: false,
    allies: [ally],
    foes: [],
    activeSkills: [],
    binding: {
      targetInstanceId: 'f0',
      targetSpeciesId: 'corrode_bronze',
      targetName: '铜蚀兽',
      chancePct: 92,
      breakdown: {
        basePct: 60,
        weaknessBonusPct: 32,
        sameClanCount: 0,
        sameClanBonusPct: 0,
        hostilityPenaltyPct: 0,
      },
      bondConditionLabel: null,
      conditionMet: true,
    },
    recentEvents: [],
    ...overrides,
  };
}

function makeTwoFoePactFixtures(): {
  prevBattle: BattleView;
  nextBattleStaged: BattleView;
  nextBattleNonStaged: BattleView;
  stagedLastEvents: readonly SimEvent[];
  nonStagedLastEvents: readonly SimEvent[];
} {
  const prevF0 = makeUnit({
    instanceId: 'f0',
    speciesId: 'corrode_bronze',
    name: '铜蚀兽',
    clan: 'corrode',
    element: 'water',
    side: 'foe',
    row: 'front',
    isActive: true,
    hp: 14,
    maxHp: 68,
    weakness: 4,
  });
  const prevF1 = makeUnit({
    instanceId: 'f1',
    speciesId: 'seal_lacquer',
    name: '漆印兽',
    clan: 'seal',
    element: 'earth',
    side: 'foe',
    row: 'back',
    isActive: false,
    hp: 72,
    maxHp: 72,
    shield: 24,
  });
  const prevBattle = makeBattleView({ foes: [prevF0, prevF1] });
  const nextFoes: readonly UnitView[] = [
    { ...prevF0, hp: 0, shield: 0, row: 'back', isActive: false },
    { ...prevF1, row: 'front', isActive: true },
  ];
  const nextBinding = {
    targetInstanceId: 'f1',
    targetSpeciesId: 'seal_lacquer',
    targetName: '漆印兽',
    chancePct: 18,
    breakdown: {
      basePct: 25,
      weaknessBonusPct: 0,
      sameClanCount: 0,
      sameClanBonusPct: 0,
      hostilityPenaltyPct: 7,
    },
    bondConditionLabel: null,
    conditionMet: true,
  };
  const stagedRecentEvents: readonly BattleEventView[] = [
    {
      id: 'sim_14_0',
      kind: 'bind_attempt',
      sourceId: null,
      targetId: 'f0',
      value: 92,
      effectiveness: null,
      label: '结契',
    },
    {
      id: 'sim_14_1',
      kind: 'bind_success',
      sourceId: null,
      targetId: null,
      value: 92,
      effectiveness: null,
      label: '结契成功 · 入谱',
    },
  ];
  const nonStagedRecentEvents: readonly BattleEventView[] = [
    {
      id: 'sim_15_0',
      kind: 'bind_success',
      sourceId: null,
      targetId: null,
      value: 92,
      effectiveness: null,
      label: '结契成功 · 入谱',
    },
  ];
  const nextBattleStaged = makeBattleView({
    turn: 4,
    foes: nextFoes,
    binding: nextBinding,
    recentEvents: stagedRecentEvents,
  });
  const nextBattleNonStaged = makeBattleView({
    turn: 4,
    foes: nextFoes,
    binding: nextBinding,
    recentEvents: nonStagedRecentEvents,
  });
  const stagedLastEvents: readonly SimEvent[] = [
    {
      type: 'pact_attempted',
      speciesId: 'corrode_bronze',
      targetUid: 'f0',
      chanceBp: 9200,
    },
    {
      type: 'pact_resolved',
      speciesId: 'corrode_bronze',
      succeeded: true,
      chanceBp: 9200,
      enraged: false,
    },
  ];
  const nonStagedLastEvents: readonly SimEvent[] = [
    {
      type: 'pact_resolved',
      speciesId: 'corrode_bronze',
      succeeded: true,
      chanceBp: 9200,
      enraged: false,
    },
  ];
  return {
    prevBattle,
    nextBattleStaged,
    nextBattleNonStaged,
    stagedLastEvents,
    nonStagedLastEvents,
  };
}

describe('[R24-D3] Front-foe promotion slide delay on multi-foe pact', () => {
  it('delays promoted f1 swap_enter until after bind_attempt convergence (440ms) in full and reducedStimulus modes with zero attacks', () => {
    const scene = bootExploreScene();
    try {
      const runBase = createRun(2431, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const { prevBattle, nextBattleStaged, stagedLastEvents } = makeTwoFoePactFixtures();
      const vfxInternals = scene.vfx as unknown as VfxInternalsAccess;

      // (A) Full mode (reducedMotion: false): bind_success fires at 440ms -> f1 swap_enter MUST wait >= 440ms
      scene.reducedMotion = false;
      scene.reducedStimulus = false;
      scene.vfx.setReducedMotion(false);
      scene.vfx.setReducedStimulus(false);
      const vfxTriggerSpy = vi.spyOn(scene.vfx, 'trigger');
      const swapSpy = vi.spyOn(scene.vfx, 'triggerUnitSwap');

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 14, phase: 'battle', lastEvents: stagedLastEvents },
        { ...scene.currentVm, phase: 'battle', battle: nextBattleStaged },
        prevBattle,
      );

      const bindSuccessFullDelay =
        vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success')?.[1]?.delayMs ?? 0;
      expect(bindSuccessFullDelay).toBe(440);

      const fullMotion = vfxInternals.unitMotions.find(
        (m) => m.unitId === 'f1' && m.kind === 'swap_enter',
      );
      expect(fullMotion).toBeDefined();
      expect(fullMotion?.delayMs).toBeGreaterThanOrEqual(440);
      expect(fullMotion?.delayMs).toBe(bindSuccessFullDelay);
      expect(swapSpy).toHaveBeenCalledWith(
        'f1',
        'in',
        expect.objectContaining({
          fromPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          toPos: BATTLE_STAGE_SLOTS.foeFront,
          delayMs: 440,
        }),
      );

      // During bind_attempt convergence (t = 0..439ms), f1 must NOT be pulled back over f0 at foeBackSlots[0]
      expect(scene.vfx.getUnitTransform('f1').offsetX).toBe(0);
      expect(scene.vfx.getUnitTransform('f1').offsetY).toBe(0);

      // (B) Reduced stimulus only (reducedMotion: false, reducedStimulus: true): bind_success stays 440ms -> f1 waits 440ms
      vfxTriggerSpy.mockClear();
      swapSpy.mockClear();
      scene.vfx.clear();
      scene.reducedMotion = false;
      scene.reducedStimulus = true;
      scene.vfx.setReducedMotion(false);
      scene.vfx.setReducedStimulus(true);

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 15, phase: 'battle', lastEvents: stagedLastEvents },
        { ...scene.currentVm, phase: 'battle', battle: nextBattleStaged },
        prevBattle,
      );

      const calmMotion = vfxInternals.unitMotions.find(
        (m) => m.unitId === 'f1' && m.kind === 'swap_enter',
      );
      expect(calmMotion).toBeDefined();
      expect(calmMotion?.delayMs).toBe(440);
    } finally {
      scene.dispose();
    }
  });

  it('delays promoted f1 swap_enter to 160ms in reducedMotion mode matching reduced bind_success delay', () => {
    const scene = bootExploreScene();
    try {
      const runBase = createRun(2434, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const { prevBattle, nextBattleStaged, stagedLastEvents } = makeTwoFoePactFixtures();
      const vfxInternals = scene.vfx as unknown as VfxInternalsAccess;

      scene.reducedMotion = true;
      scene.reducedStimulus = false;
      scene.vfx.setReducedMotion(true);
      scene.vfx.setReducedStimulus(false);
      const vfxTriggerSpy = vi.spyOn(scene.vfx, 'trigger');
      const swapSpy = vi.spyOn(scene.vfx, 'triggerUnitSwap');

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 16, phase: 'battle', lastEvents: stagedLastEvents },
        { ...scene.currentVm, phase: 'battle', battle: nextBattleStaged },
        prevBattle,
      );

      const bindSuccessReducedDelay =
        vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success')?.[1]?.delayMs ?? 0;
      expect(bindSuccessReducedDelay).toBe(160);

      const reducedMotionEntry = vfxInternals.unitMotions.find(
        (m) => m.unitId === 'f1' && m.kind === 'swap_enter',
      );
      expect(reducedMotionEntry).toBeDefined();
      expect(reducedMotionEntry?.delayMs).toBeGreaterThanOrEqual(160);
      expect(reducedMotionEntry?.delayMs).toBe(bindSuccessReducedDelay);
      expect(swapSpy).toHaveBeenCalledWith(
        'f1',
        'in',
        expect.objectContaining({
          fromPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
          toPos: BATTLE_STAGE_SLOTS.foeFront,
          delayMs: 160,
        }),
      );
    } finally {
      scene.dispose();
    }
  });

  it('keeps promoteDelayMs at 0 on non-staged bind_success without bind_attempt so promotion is not stalled unnecessarily', () => {
    const scene = bootExploreScene();
    try {
      const runBase = createRun(2432, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const { prevBattle, nextBattleNonStaged, nonStagedLastEvents } = makeTwoFoePactFixtures();
      const vfxInternals = scene.vfx as unknown as VfxInternalsAccess;
      const swapSpy = vi.spyOn(scene.vfx, 'triggerUnitSwap');

      scene.reducedMotion = false;
      scene.vfx.setReducedMotion(false);
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 20, phase: 'battle', lastEvents: nonStagedLastEvents },
        { ...scene.currentVm, phase: 'battle', battle: nextBattleNonStaged },
        prevBattle,
      );

      expect(swapSpy).toHaveBeenCalledTimes(1);
      expect(swapSpy.mock.calls[0]?.[0]).toBe('f1');
      expect(swapSpy.mock.calls[0]?.[2]?.delayMs).toBeUndefined();
      const nonStagedMotion = vfxInternals.unitMotions.find(
        (m) => m.unitId === 'f1' && m.kind === 'swap_enter',
      );
      expect(nonStagedMotion).toBeDefined();
      expect(nonStagedMotion?.delayMs).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('preserves exact hit/defeat promoteDelayMs on non-pact lethal hits and does not stall front hit-defeat promotion when a back-row foe is pacted', () => {
    const scene = bootExploreScene();
    try {
      const runBase = createRun(2433, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const vfxInternals = scene.vfx as unknown as VfxInternalsAccess;
      const swapSpy = vi.spyOn(scene.vfx, 'triggerUnitSwap');

      const prevF0 = makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 18, isActive: true });
      const prevF1 = makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 60, isActive: false });
      const prevF2 = makeUnit({ instanceId: 'f2', side: 'foe', row: 'back', hp: 20, isActive: false });
      const prevTwoFoe = makeBattleView({ foes: [prevF0, prevF1] });

      // (A) Beat-1 lethal hit on front f0 (motionDelayMs = 200 -> defeatDelayMs = 235): f1 promotes at 235ms
      const nextBeat1 = makeBattleView({
        foes: [
          { ...prevF1, row: 'front', isActive: true },
          { ...prevF0, hp: 0, row: 'back', isActive: false },
        ],
        recentEvents: [
          { id: 'hit_b0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 8, effectiveness: 'neutral', label: '8' },
          { id: 'hit_b1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 24, effectiveness: 'advantage', label: '24' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 30,
          phase: 'battle',
          lastEvents: [{ type: 'unit_fainted', uid: 'f0', side: 'enemy' }],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextBeat1 },
        prevTwoFoe,
      );
      expect(swapSpy).toHaveBeenCalledWith(
        'f1',
        'in',
        expect.objectContaining({ delayMs: 235 }),
      );
      expect(
        vfxInternals.unitMotions.find((m) => m.unitId === 'f1' && m.kind === 'swap_enter')?.delayMs,
      ).toBe(235);

      // (B) Beat-0 lethal hit on front f0: f1 promotes immediately (delayMs omitted / 0)
      swapSpy.mockClear();
      scene.vfx.clear();
      const nextBeat0 = makeBattleView({
        foes: [
          { ...prevF1, row: 'front', isActive: true },
          { ...prevF0, hp: 0, row: 'back', isActive: false },
        ],
        recentEvents: [
          { id: 'hit_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 24, effectiveness: 'advantage', label: '24' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 31,
          phase: 'battle',
          lastEvents: [{ type: 'unit_fainted', uid: 'f0', side: 'enemy' }],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextBeat0 },
        prevTwoFoe,
      );
      expect(swapSpy).toHaveBeenCalledTimes(1);
      expect(swapSpy.mock.calls[0]?.[2]?.delayMs).toBeUndefined();
      expect(
        vfxInternals.unitMotions.find((m) => m.unitId === 'f1' && m.kind === 'swap_enter')?.delayMs,
      ).toBe(0);

      // (C) 3-foe battle: front f0 faints by beat-1 hit (defeatDelayMs = 235), while back-row f2 is pacted (bind_success at 440ms).
      // Promoted f1 MUST preserve f0's 235ms hit/defeat delay and NOT be stalled to 440ms by unrelated back-row f2's pact!
      swapSpy.mockClear();
      scene.vfx.clear();
      const prevThreeFoe = makeBattleView({ foes: [prevF0, prevF1, prevF2] });
      const nextThreeFoe = makeBattleView({
        foes: [
          { ...prevF0, hp: 0, row: 'back', isActive: false },
          { ...prevF1, row: 'front', isActive: true },
          { ...prevF2, hp: 0, row: 'back', isActive: false },
        ],
        recentEvents: [
          { id: 'b3_0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 8, effectiveness: 'neutral', label: '8' },
          { id: 'b3_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 24, effectiveness: 'advantage', label: '24' },
          { id: 'b3_2', kind: 'bind_attempt', sourceId: null, targetId: 'f2', value: 90, effectiveness: null, label: '结契' },
          { id: 'b3_3', kind: 'bind_success', sourceId: null, targetId: null, value: 90, effectiveness: null, label: '结契成功 · 入谱' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 32,
          phase: 'battle',
          lastEvents: [
            { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
            { type: 'pact_attempted', speciesId: 'corrode_bronze', targetUid: 'f2', chanceBp: 9000 },
            { type: 'pact_resolved', speciesId: 'corrode_bronze', succeeded: true, chanceBp: 9000, enraged: false },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextThreeFoe },
        prevThreeFoe,
      );
      expect(swapSpy).toHaveBeenCalledWith(
        'f1',
        'in',
        expect.objectContaining({ delayMs: 235 }),
      );
      expect(
        vfxInternals.unitMotions.find((m) => m.unitId === 'f1' && m.kind === 'swap_enter')?.delayMs,
      ).toBe(235);
    } finally {
      scene.dispose();
    }
  });
});
