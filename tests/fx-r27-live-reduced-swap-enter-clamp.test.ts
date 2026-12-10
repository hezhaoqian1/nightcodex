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
import { BattleVfxDirector, type UnitVfxTransform } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type RunState, type SimEvent } from '../src/sim/index';
import type { BattleEventView, BattleView, UiViewModel, UnitView } from '../src/ui/viewModel';

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  targetId: string | null;
  suppressCoreFlare?: boolean;
}

interface InternalCallout {
  text: string;
  baseText: string;
  ageMs: number;
  targetId: string | null;
}

interface InternalPendingBindClear {
  delayRemainingMs: number;
  targetId: string | null;
}

interface InternalUnitMotion {
  unitId: string;
  kind: string;
  ageMs: number;
  delayMs: number;
  durationMs: number;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  callouts: InternalCallout[];
  pendingBindClearTimers: InternalPendingBindClear[];
  unitMotions: InternalUnitMotion[];
}

function getInternals(director: BattleVfxDirector): DirectorInternals {
  return director as unknown as DirectorInternals;
}

const IDENTITY_TRANSFORM: UnitVfxTransform = {
  offsetX: 0,
  offsetY: 0,
  scaleX: 1,
  scaleY: 1,
  hitFlash: 0,
  alpha: 1,
};

function makeEvent(
  overrides: Partial<BattleEventView> & {
    readonly id: string;
    readonly kind: BattleEventView['kind'];
  },
): BattleEventView {
  return {
    sourceId: 'a0',
    targetId: 'f0',
    value: 92,
    effectiveness: null,
    label: '',
    ...overrides,
  };
}

function assertFiniteTransform(t: UnitVfxTransform, label: string): void {
  expect(Number.isFinite(t.offsetX), `${label}: offsetX finite`).toBe(true);
  expect(Number.isFinite(t.offsetY), `${label}: offsetY finite`).toBe(true);
  expect(Number.isFinite(t.scaleX), `${label}: scaleX finite`).toBe(true);
  expect(Number.isFinite(t.scaleY), `${label}: scaleY finite`).toBe(true);
  expect(Number.isFinite(t.hitFlash), `${label}: hitFlash finite`).toBe(true);
  expect(Number.isFinite(t.alpha), `${label}: alpha finite`).toBe(true);
  expect(t.scaleX, `${label}: scaleX positive`).toBeGreaterThan(0);
  expect(t.scaleY, `${label}: scaleY positive`).toBeGreaterThan(0);
  expect(t.alpha, `${label}: alpha >= 0`).toBeGreaterThanOrEqual(0);
  expect(t.alpha, `${label}: alpha <= 1`).toBeLessThanOrEqual(1);
}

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

interface BootedSceneAccess {
  create(): void;
  dispose(): void;
  toggleMotionMode(): void;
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
  const host = makeMiniEl('div');
  if (restoreDom === null) {
    const keys = ['document', 'window', 'localStorage'] as const;
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const k of keys) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));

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
          search: '?new=1&seed=20261227',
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
  } else {
    (globalThis.document.body as unknown as MiniEl).appendChild(host);
  }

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

function makeTwoFoePactFixtures(includePrecedingHit = false): {
  prevBattle: BattleView;
  nextBattle: BattleView;
  lastEvents: readonly SimEvent[];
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
    hp: 26,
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
  const recentEvents: BattleEventView[] = [];
  if (includePrecedingHit) {
    recentEvents.push({
      id: 'sim_27_prehit',
      kind: 'hit',
      sourceId: 'a0',
      targetId: 'f0',
      value: 12,
      effectiveness: 'neutral',
      label: '12',
    });
  }
  recentEvents.push(
    {
      id: 'sim_27_0',
      kind: 'bind_attempt',
      sourceId: null,
      targetId: 'f0',
      value: 92,
      effectiveness: null,
      label: '结契',
    },
    {
      id: 'sim_27_1',
      kind: 'bind_success',
      sourceId: null,
      targetId: null,
      value: 92,
      effectiveness: null,
      label: '结契成功 · 入谱',
    },
  );
  const nextBattle = makeBattleView({
    turn: 4,
    foes: nextFoes,
    binding: nextBinding,
    recentEvents,
  });
  const lastEvents: readonly SimEvent[] = [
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
  return { prevBattle, nextBattle, lastEvents };
}

describe('[R27-1 Part 2] BattleVfxDirector.setReducedMotion(true) paired swap_enter clamp', () => {
  it('clamps queued bind-paired swap_enter to remaining 160ms at t=0ms and t=40ms, matching steady-state reducedMotion onset and preserving activeAge < 0 identity', () => {
    const codexPos = { x: 1060, y: 24 };

    // (A) Live toggle at t = 0ms
    const dirZero = new BattleVfxDirector({ maxParticles: 80 });
    const intZero = getInternals(dirZero);
    dirZero.trigger(makeEvent({ id: 'r27_a0', kind: 'bind_attempt', targetId: 'f0', value: 92 }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 92,
    });
    dirZero.trigger(makeEvent({ id: 'r27_s0', kind: 'bind_success', targetId: 'f0', value: 92 }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      codexButtonPos: codexPos,
      delayMs: 440,
    });
    dirZero.triggerUnitSwap('f1', 'in', {
      fromPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      toPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 440,
    });

    expect(dirZero.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);
    dirZero.setReducedMotion(true);

    const bindZero = intZero.stageEffects.find((fx) => fx.kind === 'bind_success');
    const dissolveZero = intZero.unitMotions.find(
      (m) => m.kind === 'bind_dissolve' && m.unitId === 'f0',
    );
    const swapZero = intZero.unitMotions.find((m) => m.kind === 'swap_enter' && m.unitId === 'f1');
    expect(bindZero?.ageMs).toBe(-160);
    expect(intZero.pendingBindClearTimers[0]?.delayRemainingMs).toBe(160);
    expect(intZero.callouts.find((c) => c.text === '结契成功 · 入谱')?.ageMs).toBe(-160);
    expect(dissolveZero).toBeDefined();
    expect(dissolveZero!.delayMs - dissolveZero!.ageMs).toBeCloseTo(160, 4);
    expect(swapZero).toBeDefined();
    expect(swapZero!.delayMs - swapZero!.ageMs).toBeCloseTo(160, 4);
    expect(dirZero.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);

    // (B) Live toggle mid-converge at t = 40ms + steady-state parity
    const dirLive = new BattleVfxDirector({ maxParticles: 80 });
    const intLive = getInternals(dirLive);
    dirLive.trigger(makeEvent({ id: 'r27_a1', kind: 'bind_attempt', targetId: 'f0', value: 92 }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 92,
    });
    dirLive.trigger(makeEvent({ id: 'r27_s1', kind: 'bind_success', targetId: 'f0', value: 92 }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      codexButtonPos: codexPos,
      delayMs: 440,
    });
    dirLive.triggerUnitSwap('f1', 'in', {
      fromPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      toPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 440,
    });

    const dirSteady = new BattleVfxDirector({ reducedMotion: true, maxParticles: 80 });
    dirSteady.trigger(
      makeEvent({ id: 'r27_st_a', kind: 'bind_attempt', targetId: 'f0', value: 92 }),
      {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        bindChancePct: 92,
      },
    );
    dirSteady.trigger(
      makeEvent({ id: 'r27_st_s', kind: 'bind_success', targetId: 'f0', value: 92 }),
      {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        codexButtonPos: codexPos,
        delayMs: 160,
      },
    );
    dirSteady.triggerUnitSwap('f1', 'in', {
      fromPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      toPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 160,
    });

    // Advance 40ms before toggling reducedMotion ON
    dirLive.update(0.04);
    expect(dirLive.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);
    expect(intLive.stageEffects.find((fx) => fx.kind === 'bind_success')?.ageMs).toBeCloseTo(
      -400,
      4,
    );
    const swapBeforeToggle = intLive.unitMotions.find(
      (m) => m.kind === 'swap_enter' && m.unitId === 'f1',
    );
    expect(swapBeforeToggle!.delayMs - swapBeforeToggle!.ageMs).toBeCloseTo(400, 4);

    dirLive.setReducedMotion(true);

    const bindLive = intLive.stageEffects.find((fx) => fx.kind === 'bind_success');
    const dissolveLive = intLive.unitMotions.find(
      (m) => m.kind === 'bind_dissolve' && m.unitId === 'f0',
    );
    const swapLive = intLive.unitMotions.find((m) => m.kind === 'swap_enter' && m.unitId === 'f1');
    expect(bindLive?.ageMs).toBe(-160);
    expect(dissolveLive!.delayMs - dissolveLive!.ageMs).toBeCloseTo(160, 4);
    expect(swapLive!.delayMs - swapLive!.ageMs).toBeCloseTo(160, 4);
    expect(swapLive!.delayMs).toBeCloseTo(200, 4);

    // 1ms before onset (+159ms): both live-toggled and steady-state MUST return strict identity
    dirLive.update(0.159);
    dirSteady.update(0.159);
    expect(dirLive.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);
    expect(dirSteady.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);
    expect(dirLive.getUnitTransform('f0').alpha).toBe(1);

    // Exact onset (+1ms -> +160ms total since toggle): swap_enter starts in lockstep with bind_success & bind_dissolve
    dirLive.update(0.001);
    dirSteady.update(0.001);
    expect(intLive.stageEffects.some((fx) => fx.kind === 'bind_attempt')).toBe(false);
    expect(intLive.stageEffects.find((fx) => fx.kind === 'bind_success')?.ageMs).toBeCloseTo(0, 4);
    const liveOnset = dirLive.getUnitTransform('f1');
    const steadyOnset = dirSteady.getUnitTransform('f1');
    expect(Math.hypot(liveOnset.offsetX, liveOnset.offsetY)).toBeGreaterThan(10);
    expect(liveOnset.offsetX).toBeCloseTo(steadyOnset.offsetX, 4);
    expect(liveOnset.offsetY).toBeCloseTo(steadyOnset.offsetY, 4);
    expect(liveOnset.scaleX).toBeCloseTo(steadyOnset.scaleX, 4);
    expect(liveOnset.scaleY).toBeCloseTo(steadyOnset.scaleY, 4);
    expect(liveOnset.alpha).toBeCloseTo(steadyOnset.alpha, 4);

    // Mid-glide (+30ms, then +65ms) matches steady-state reducedMotion to 4 decimals
    for (const stepSec of [0.03, 0.065]) {
      dirLive.update(stepSec);
      dirSteady.update(stepSec);
      const tLive = dirLive.getUnitTransform('f1');
      const tSteady = dirSteady.getUnitTransform('f1');
      assertFiniteTransform(tLive, `live mid-glide +${stepSec * 1000}ms`);
      expect(tLive.offsetX).toBeCloseTo(tSteady.offsetX, 4);
      expect(tLive.offsetY).toBeCloseTo(tSteady.offsetY, 4);
      expect(tLive.scaleX).toBeCloseTo(tSteady.scaleX, 4);
      expect(tLive.scaleY).toBeCloseTo(tSteady.scaleY, 4);
      expect(tLive.alpha).toBeCloseTo(tSteady.alpha, 4);
    }

    // After SWAP_ENTER_MS (190ms), f1 settles cleanly to identity while f0 continues dissolving in lockstep
    dirLive.update(0.12);
    dirSteady.update(0.12);
    expect(dirLive.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);
    expect(dirSteady.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);
    expect(dirLive.getUnitTransform('f0').alpha).toBeCloseTo(
      dirSteady.getUnitTransform('f0').alpha,
      4,
    );
    expect(dirLive.getUnitTransform('f0').alpha).toBeCloseTo(0.5, 4);
    dirLive.update(0.05);
    dirSteady.update(0.05);
    expect(dirLive.getUnitTransform('f0').alpha).toBeLessThan(0.35);
    expect(dirLive.getUnitTransform('f0').alpha).toBeCloseTo(
      dirSteady.getUnitTransform('f0').alpha,
      4,
    );
  });

  it('clamps paired swap_enter alongside bind_success in multi-event turns with higher delay (preceding attack + 640ms bind_success & swap_enter)', () => {
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    const internals = getInternals(dir);

    dir.trigger(
      makeEvent({
        id: 'r27_multi_hit',
        kind: 'hit',
        sourceId: 'a0',
        targetId: 'f0',
        value: 18,
        effectiveness: 'neutral',
      }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 0,
      },
    );
    dir.trigger(
      makeEvent({ id: 'r27_multi_att', kind: 'bind_attempt', targetId: 'f0', value: 88 }),
      {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        bindChancePct: 88,
      },
    );
    dir.trigger(
      makeEvent({ id: 'r27_multi_suc', kind: 'bind_success', targetId: 'f0', value: 88 }),
      {
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        delayMs: 640,
      },
    );
    dir.triggerUnitSwap('f1', 'in', {
      fromPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      toPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 640,
    });

    dir.update(0.04);
    expect(internals.stageEffects.find((fx) => fx.kind === 'bind_success')?.ageMs).toBeCloseTo(
      -600,
      4,
    );
    expect(
      internals.unitMotions.find((m) => m.kind === 'swap_enter' && m.unitId === 'f1')!.delayMs -
        internals.unitMotions.find((m) => m.kind === 'swap_enter' && m.unitId === 'f1')!.ageMs,
    ).toBeCloseTo(600, 4);

    dir.setReducedMotion(true);

    const bindFx = internals.stageEffects.find((fx) => fx.kind === 'bind_success');
    const dissolve = internals.unitMotions.find(
      (m) => m.kind === 'bind_dissolve' && m.unitId === 'f0',
    );
    const swap = internals.unitMotions.find((m) => m.kind === 'swap_enter' && m.unitId === 'f1');
    expect(bindFx?.ageMs).toBe(-160);
    expect(dissolve!.delayMs - dissolve!.ageMs).toBeCloseTo(160, 4);
    expect(swap!.delayMs - swap!.ageMs).toBeCloseTo(160, 4);

    dir.update(0.159);
    expect(dir.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);
    dir.update(0.001);
    expect(internals.stageEffects.find((fx) => fx.kind === 'bind_success')?.ageMs).toBeCloseTo(
      0,
      4,
    );
    expect(Math.hypot(dir.getUnitTransform('f1').offsetX, dir.getUnitTransform('f1').offsetY)).toBeGreaterThan(
      10,
    );
  });

  it('never clamps unrelated or off-beat swap_enter (> 30ms), while clamping same-beat boundary (<= 30ms) and null-targetId bind_success', () => {
    // 1. Standalone swap_enter without any bind_success stays untouched
    const soloDir = new BattleVfxDirector({ maxParticles: 80 });
    const soloInt = getInternals(soloDir);
    soloDir.triggerUnitSwap('f1', 'in', {
      fromPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      toPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 440,
    });
    soloDir.update(0.04);
    soloDir.setReducedMotion(true);
    const soloSwap = soloInt.unitMotions.find((m) => m.kind === 'swap_enter' && m.unitId === 'f1');
    expect(soloSwap!.delayMs).toBe(440);
    expect(soloSwap!.delayMs - soloSwap!.ageMs).toBeCloseTo(400, 4);

    // 2. bind_fail_rage clamps its rage_surge but must NOT clamp an unrelated swap_enter at the same delay
    const failDir = new BattleVfxDirector({ maxParticles: 80 });
    const failInt = getInternals(failDir);
    failDir.trigger(
      makeEvent({ id: 'r27_fail_att', kind: 'bind_attempt', targetId: 'f0', value: 40 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 40 },
    );
    failDir.trigger(
      makeEvent({ id: 'r27_fail_rage', kind: 'bind_fail_rage', targetId: 'f0', value: 40 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );
    failDir.triggerUnitSwap('f1', 'in', {
      fromPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      toPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 440,
    });
    failDir.update(0.04);
    failDir.setReducedMotion(true);
    expect(failInt.stageEffects.find((fx) => fx.kind === 'bind_fail_rage')?.ageMs).toBe(-160);
    const failSwap = failInt.unitMotions.find((m) => m.kind === 'swap_enter' && m.unitId === 'f1');
    expect(failSwap!.delayMs - failSwap!.ageMs).toBeCloseTo(400, 4);

    // 3. Off-beat swap_enter (+31ms, -31ms, -205ms) are NOT clamped; same-beat boundary (+30ms, -30ms) ARE clamped
    const beatDir = new BattleVfxDirector({ maxParticles: 80 });
    const beatInt = getInternals(beatDir);
    beatDir.trigger(
      makeEvent({ id: 'r27_beat_suc', kind: 'bind_success', targetId: 'f0', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );
    beatDir.triggerUnitSwap('off_late', 'in', { delayMs: 471 });
    beatDir.triggerUnitSwap('off_early', 'in', { delayMs: 409 });
    beatDir.triggerUnitSwap('off_defeat', 'in', { delayMs: 235 });
    beatDir.triggerUnitSwap('edge_late', 'in', { delayMs: 470 });
    beatDir.triggerUnitSwap('edge_early', 'in', { delayMs: 410 });
    beatDir.update(0.04);
    beatDir.setReducedMotion(true);

    const remainingOf = (unitId: string): number => {
      const m = beatInt.unitMotions.find((e) => e.kind === 'swap_enter' && e.unitId === unitId);
      expect(m, `swap_enter for ${unitId} present`).toBeDefined();
      return m!.delayMs - m!.ageMs;
    };
    expect(remainingOf('off_late')).toBeCloseTo(431, 4);
    expect(remainingOf('off_early')).toBeCloseTo(369, 4);
    expect(remainingOf('off_defeat')).toBeCloseTo(195, 4);
    expect(remainingOf('edge_late')).toBeCloseTo(160, 4);
    expect(remainingOf('edge_early')).toBeCloseTo(160, 4);

    // 4. bind_success with targetId: null still clamps its same-beat paired swap_enter
    const nullTargetDir = new BattleVfxDirector({ maxParticles: 80 });
    const nullTargetInt = getInternals(nullTargetDir);
    nullTargetDir.trigger(
      makeEvent({ id: 'r27_null_suc', kind: 'bind_success', targetId: null, value: 95 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );
    nullTargetDir.triggerUnitSwap('f1', 'in', {
      fromPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      toPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 440,
    });
    nullTargetDir.update(0.04);
    nullTargetDir.setReducedMotion(true);
    const nullSwap = nullTargetInt.unitMotions.find(
      (m) => m.kind === 'swap_enter' && m.unitId === 'f1',
    );
    expect(nullSwap!.delayMs - nullSwap!.ageMs).toBeCloseTo(160, 4);
  });

  it('never modifies already-started (ageMs >= delayMs) or <= 160ms remaining swap_enter motions', () => {
    // 1. Short delay (120ms <= 160ms) is never inflated to 160ms
    const shortDir = new BattleVfxDirector({ maxParticles: 80 });
    const shortInt = getInternals(shortDir);
    shortDir.trigger(
      makeEvent({ id: 'r27_short_suc', kind: 'bind_success', targetId: 'f0', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 120 },
    );
    shortDir.triggerUnitSwap('f1', 'in', { delayMs: 120 });
    shortDir.setReducedMotion(true);
    expect(shortInt.stageEffects.find((fx) => fx.kind === 'bind_success')?.ageMs).toBe(-120);
    const shortSwap = shortInt.unitMotions.find((m) => m.kind === 'swap_enter' && m.unitId === 'f1');
    expect(shortSwap!.delayMs - shortSwap!.ageMs).toBe(120);

    // 2. Late toggle when remaining delay has naturally fallen below 160ms (440 - 300 = 140ms) stays 140ms
    const lateDir = new BattleVfxDirector({ maxParticles: 80 });
    const lateInt = getInternals(lateDir);
    lateDir.trigger(
      makeEvent({ id: 'r27_late_suc', kind: 'bind_success', targetId: 'f0', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );
    lateDir.triggerUnitSwap('f1', 'in', { delayMs: 440 });
    lateDir.update(0.3);
    lateDir.setReducedMotion(true);
    expect(lateInt.stageEffects.find((fx) => fx.kind === 'bind_success')?.ageMs).toBeCloseTo(
      -140,
      4,
    );
    const lateSwap = lateInt.unitMotions.find((m) => m.kind === 'swap_enter' && m.unitId === 'f1');
    expect(lateSwap!.delayMs).toBe(440);
    expect(lateSwap!.delayMs - lateSwap!.ageMs).toBeCloseTo(140, 4);

    // 3. Already-started swap_enter (delayMs=0, ageMs=40) and short swap_enter (delayMs=120) alongside 440ms bind_success stay untouched
    const startedDir = new BattleVfxDirector({ maxParticles: 80 });
    const startedInt = getInternals(startedDir);
    startedDir.trigger(
      makeEvent({ id: 'r27_started_suc', kind: 'bind_success', targetId: 'f0', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );
    startedDir.triggerUnitSwap('f_started', 'in', { delayMs: 0 });
    startedDir.triggerUnitSwap('f_short', 'in', { delayMs: 120 });
    startedDir.update(0.04);
    const beforeStartedTransform = { ...startedDir.getUnitTransform('f_started') };
    startedDir.setReducedMotion(true);
    const startedMotion = startedInt.unitMotions.find(
      (m) => m.kind === 'swap_enter' && m.unitId === 'f_started',
    );
    const shortSideMotion = startedInt.unitMotions.find(
      (m) => m.kind === 'swap_enter' && m.unitId === 'f_short',
    );
    expect(startedMotion!.delayMs).toBe(0);
    expect(startedMotion!.ageMs).toBeCloseTo(40, 4);
    expect(startedDir.getUnitTransform('f_started')).toEqual(beforeStartedTransform);
    expect(shortSideMotion!.delayMs).toBe(120);
    expect(shortSideMotion!.delayMs - shortSideMotion!.ageMs).toBeCloseTo(80, 4);

    // 4. Delayed swap_enter that already crossed delayMs (440ms -> ageMs=480ms) does not rewind on toggle
    const crossedDir = new BattleVfxDirector({ maxParticles: 80 });
    const crossedInt = getInternals(crossedDir);
    crossedDir.trigger(
      makeEvent({ id: 'r27_cross_suc', kind: 'bind_success', targetId: 'f0', value: 90 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 440 },
    );
    crossedDir.triggerUnitSwap('f1', 'in', { delayMs: 440 });
    crossedDir.update(0.48);
    const beforeCrossTransform = { ...crossedDir.getUnitTransform('f1') };
    crossedDir.setReducedMotion(true);
    const crossedMotion = crossedInt.unitMotions.find(
      (m) => m.kind === 'swap_enter' && m.unitId === 'f1',
    );
    expect(crossedMotion!.delayMs).toBe(440);
    expect(crossedMotion!.ageMs).toBeCloseTo(480, 4);
    expect(crossedDir.getUnitTransform('f1')).toEqual(beforeCrossTransform);
  });

  it('survives setReducedMotion(true -> true -> false -> true -> false) round-trips without NaN and preserves activeAge < 0 identity', () => {
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    const internals = getInternals(dir);
    dir.trigger(makeEvent({ id: 'r27_rt_a', kind: 'bind_attempt', targetId: 'f0', value: 92 }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      bindChancePct: 92,
    });
    dir.trigger(makeEvent({ id: 'r27_rt_s', kind: 'bind_success', targetId: 'f0', value: 92 }), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 440,
    });
    dir.triggerUnitSwap('f1', 'in', {
      fromPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
      toPos: BATTLE_STAGE_SLOTS.foeFront,
      delayMs: 440,
    });

    dir.update(0.04); // t = 40ms
    dir.setReducedMotion(true);
    dir.setReducedMotion(true); // idempotent second call
    expect(
      internals.unitMotions.find((m) => m.kind === 'swap_enter' && m.unitId === 'f1')!.delayMs,
    ).toBeCloseTo(200, 4);

    // Toggle back OFF mid-wait and advance 60ms -> t = 100ms (activeAge = -100ms < 0)
    dir.setReducedMotion(false);
    dir.update(0.06);
    expect(dir.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);

    // Toggle ON then OFF again when remaining is 100ms (<= 160ms): delayMs must remain 200
    dir.setReducedMotion(true);
    dir.setReducedMotion(false);
    const swap = internals.unitMotions.find((m) => m.kind === 'swap_enter' && m.unitId === 'f1');
    expect(swap!.delayMs).toBeCloseTo(200, 4);
    expect(swap!.delayMs - swap!.ageMs).toBeCloseTo(100, 4);

    const ctx = createNoopCanvasContext();
    let elapsedMs = 100;
    for (let step = 0; step < 24; step += 1) {
      dir.update(0.016);
      elapsedMs += 16;
      const t = dir.getUnitTransform('f1');
      assertFiniteTransform(t, `round-trip t=${elapsedMs}ms`);
      if (elapsedMs < 200) {
        expect(t).toEqual(IDENTITY_TRANSFORM);
      }
      dir.draw(ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      dir.draw(ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    }
    expect(dir.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);
  });
});

describe('[R27-1 Part 2] ExploreScene mid-converge live reducedMotion toggle keeps promoted f1 swap_enter synced', () => {
  it('re-times promoted f1 swap_enter alongside bind_success & bind_dissolve on live ExploreScene.toggleMotionMode() in a 2-foe pact', () => {
    const scene = bootExploreScene();
    const steadyScene = bootExploreScene();
    try {
      const runBase = createRun(2712, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const { prevBattle, nextBattle, lastEvents } = makeTwoFoePactFixtures(false);
      const vfxInternals = getInternals(scene.vfx);

      // Start in full mode (reducedMotion: false)
      scene.reducedMotion = false;
      scene.reducedStimulus = false;
      scene.vfx.setReducedMotion(false);
      scene.vfx.setReducedStimulus(false);

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 14, phase: 'battle', lastEvents },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );

      // Steady-state reducedMotion reference scene
      steadyScene.reducedMotion = true;
      steadyScene.reducedStimulus = false;
      steadyScene.vfx.setReducedMotion(true);
      steadyScene.vfx.setReducedStimulus(false);
      steadyScene.triggerFeedbackForStep(
        { ...runBase, tick: 14, phase: 'battle', lastEvents },
        { ...steadyScene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );

      // Verify initial 440ms full-mode scheduling
      expect(vfxInternals.stageEffects.find((fx) => fx.kind === 'bind_success')?.ageMs).toBe(-440);
      expect(
        vfxInternals.unitMotions.find((m) => m.kind === 'swap_enter' && m.unitId === 'f1')?.delayMs,
      ).toBe(440);
      expect(scene.vfx.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);

      // Advance 40ms into bind_attempt convergence, then toggle reducedMotion ON live via ExploreScene
      scene.vfx.update(0.04);
      expect(scene.vfx.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);

      scene.toggleMotionMode();
      expect(scene.reducedMotion).toBe(true);

      const bindFx = vfxInternals.stageEffects.find((fx) => fx.kind === 'bind_success');
      const dissolve = vfxInternals.unitMotions.find(
        (m) => m.kind === 'bind_dissolve' && m.unitId === 'f0',
      );
      const swap = vfxInternals.unitMotions.find(
        (m) => m.kind === 'swap_enter' && m.unitId === 'f1',
      );
      expect(bindFx?.ageMs).toBe(-160);
      expect(dissolve!.delayMs - dissolve!.ageMs).toBeCloseTo(160, 4);
      expect(swap!.delayMs - swap!.ageMs).toBeCloseTo(160, 4);
      expect(swap!.delayMs).toBeCloseTo(200, 4);

      // 1ms before onset: f1 still strictly identity
      scene.vfx.update(0.159);
      steadyScene.vfx.update(0.159);
      expect(scene.vfx.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);
      expect(steadyScene.vfx.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);

      // Exact onset (+1ms) and mid-glide (+30ms): matches steady-state reducedMotion ExploreScene
      scene.vfx.update(0.001);
      steadyScene.vfx.update(0.001);
      expect(vfxInternals.stageEffects.some((fx) => fx.kind === 'bind_attempt')).toBe(false);
      expect(
        Math.hypot(scene.vfx.getUnitTransform('f1').offsetX, scene.vfx.getUnitTransform('f1').offsetY),
      ).toBeGreaterThan(10);

      scene.vfx.update(0.03);
      steadyScene.vfx.update(0.03);
      const liveMid = scene.vfx.getUnitTransform('f1');
      const steadyMid = steadyScene.vfx.getUnitTransform('f1');
      assertFiniteTransform(liveMid, 'ExploreScene live mid-glide');
      expect(liveMid.offsetX).toBeCloseTo(steadyMid.offsetX, 4);
      expect(liveMid.offsetY).toBeCloseTo(steadyMid.offsetY, 4);
      expect(liveMid.scaleX).toBeCloseTo(steadyMid.scaleX, 4);
      expect(liveMid.scaleY).toBeCloseTo(steadyMid.scaleY, 4);
      expect(liveMid.alpha).toBeCloseTo(steadyMid.alpha, 4);

      // Toggle back OFF after onset and settle cleanly to identity
      scene.toggleMotionMode();
      expect(scene.reducedMotion).toBe(false);
      scene.vfx.update(0.2);
      expect(scene.vfx.getUnitTransform('f1')).toEqual(IDENTITY_TRANSFORM);
    } finally {
      scene.dispose();
      steadyScene.dispose();
    }
  });

  it('syncs preceding-attack + pact promotion on live setReducedMotion(true) while preserving unrelated 3-foe hit-defeat promotion delay', () => {
    const scene = bootExploreScene();
    try {
      const runBase = createRun(2713, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const vfxInternals = getInternals(scene.vfx);

      // (A) 2-foe battle with preceding attack + staged pact on f0
      const { prevBattle, nextBattle, lastEvents } = makeTwoFoePactFixtures(true);
      scene.reducedMotion = false;
      scene.reducedStimulus = false;
      scene.vfx.setReducedMotion(false);
      scene.vfx.setReducedStimulus(false);

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 20, phase: 'battle', lastEvents },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );

      scene.vfx.update(0.04);
      scene.vfx.setReducedMotion(true);

      const bindFx = vfxInternals.stageEffects.find((fx) => fx.kind === 'bind_success');
      const swapAfterHit = vfxInternals.unitMotions.find(
        (m) => m.kind === 'swap_enter' && m.unitId === 'f1',
      );
      expect(bindFx?.ageMs).toBe(-160);
      expect(swapAfterHit!.delayMs - swapAfterHit!.ageMs).toBeCloseTo(160, 4);

      // (B) 3-foe battle: front f0 faints by beat-1 hit (defeatDelayMs = 235 -> f1 swap_enter at 235ms),
      //     while back-row f2 is pacted (bind_success at 440ms).
      //     Live setReducedMotion(true) at t=40ms clamps f2 bind_success (400->160ms)
      //     but MUST NOT falsely clamp f1's unrelated 235ms hit-defeat swap_enter (195ms remaining)!
      scene.vfx.clear();
      scene.reducedMotion = false;
      scene.vfx.setReducedMotion(false);

      const prevF0 = makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 18, isActive: true });
      const prevF1 = makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 60, isActive: false });
      const prevF2 = makeUnit({ instanceId: 'f2', side: 'foe', row: 'back', hp: 20, isActive: false });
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
          tick: 21,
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

      scene.vfx.update(0.04);
      scene.vfx.setReducedMotion(true);

      expect(vfxInternals.stageEffects.find((fx) => fx.kind === 'bind_success')?.ageMs).toBe(-160);
      const f1HitDefeatSwap = vfxInternals.unitMotions.find(
        (m) => m.kind === 'swap_enter' && m.unitId === 'f1',
      );
      expect(f1HitDefeatSwap).toBeDefined();
      expect(f1HitDefeatSwap!.delayMs).toBe(235);
      expect(f1HitDefeatSwap!.delayMs - f1HitDefeatSwap!.ageMs).toBeCloseTo(195, 4);
    } finally {
      scene.dispose();
    }
  });
});
