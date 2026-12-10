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
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import type { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type Input, type RunState, type SimEvent } from '../src/sim/index';
import type { BattleEventView, BattleView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM / Canvas Harness (zero `any`, zero ctor param props)
// =============================================================================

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

interface StageEffectSnapshot {
  readonly kind: string;
  readonly x: number;
  readonly y: number;
  readonly ageMs: number;
  readonly targetId: string | null;
  readonly isBackRow?: boolean;
}

interface VfxInternalsAccess {
  readonly stageEffects: readonly StageEffectSnapshot[];
}

interface PositionedUnitEntry {
  readonly unit: UnitView;
  readonly slotIndex: number;
  readonly pos: Point2D;
  readonly size: number;
  readonly isFront: boolean;
}

interface BootedSceneAccess {
  create(): void;
  dispose(): void;
  vfx: BattleVfxDirector;
  currentVm: UiViewModel;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  battleOutroView: BattleView | null;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView?: BattleView | null,
  ): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
  ): void;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate?: boolean,
  ): void;
  drawBattleUnitWithPedestal(
    ctx: CanvasRenderingContext2D,
    entry: PositionedUnitEntry,
    entrance?: unknown,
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

describe('[R24] Mid-battle bind mandala & climax seal target anchoring', () => {
  it('anchors bind_attempt and bind_success to the bound front enemy actual rendered back slot after back-row promotion (never covering the live promoted foe at foeFront)', () => {
    const scene = bootExploreScene();
    try {
      const runBase = createRun(2401, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      // Exact Battle 4 playtest setup: [front: 铜蚀兽 (f0), back: 漆印兽 (f1, shielded)]
      const prevFrontFoe = makeUnit({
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
        shield: 0,
        weakness: 4,
      });
      const prevBackFoe = makeUnit({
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
        weakness: 0,
      });
      const prevBattle = makeBattleView({
        foes: [prevFrontFoe, prevBackFoe],
      });

      // After binding 铜蚀兽 (f0) succeeds mid-battle: f0 has hp=0 & row='back', live 漆印兽 (f1) promotes to front,
      // and f1 takes a counterattack after the pact in the same turn.
      const nextBoundFoe: UnitView = {
        ...prevFrontFoe,
        hp: 0,
        shield: 0,
        row: 'back',
        isActive: false,
      };
      const nextPromotedFoe: UnitView = {
        ...prevBackFoe,
        row: 'front',
        isActive: true,
      };
      const recentEvents: readonly BattleEventView[] = [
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
        {
          id: 'sim_14_2',
          kind: 'hit',
          sourceId: 'f1',
          targetId: 'a0',
          value: 9,
          effectiveness: 'neutral',
          label: '9',
        },
      ];
      const nextBattle = makeBattleView({
        turn: 4,
        foes: [nextBoundFoe, nextPromotedFoe],
        binding: {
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
        },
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
        {
          type: 'attack_resolved',
          actorUid: 'f1',
          targetUid: 'a0',
          skillId: CONTENT_PACK.skills[0]?.id ?? 'basic_strike',
          damage: 9,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
      ];

      // 1. Confirm renderBattleStage places live promoted 漆印兽 (f1) at foeFront and bound 铜蚀兽 (f0) at foeBackSlots[0]
      const renderedPosByUid = new Map<string, Point2D>();
      const pedestalSpy = vi
        .spyOn(scene, 'drawBattleUnitWithPedestal')
        .mockImplementation((_ctx, entry) => {
          renderedPosByUid.set(entry.unit.instanceId, entry.pos);
        });
      scene.renderBattleStage(
        createNoopCanvasContext(),
        nextBattle,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
      );
      pedestalSpy.mockRestore();

      const renderedBoundF0Pos = renderedPosByUid.get('f0');
      const renderedLiveF1Pos = renderedPosByUid.get('f1');
      expect(renderedBoundF0Pos).toEqual(BATTLE_STAGE_SLOTS.foeBackSlots[0]);
      expect(renderedLiveF1Pos).toEqual(BATTLE_STAGE_SLOTS.foeFront);

      // 2. Dispatch mid-battle feedback and verify bind_attempt, bind_success, and f1's counterattack anchors
      const vfxTriggerSpy = vi.spyOn(scene.vfx, 'trigger');
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 14, phase: 'battle', lastEvents },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );

      const bindAttemptCall = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_attempt');
      const bindSuccessCall = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success');
      const counterHitCall = vfxTriggerSpy.mock.calls.find(
        ([ev]) => ev.kind === 'hit' && ev.sourceId === 'f1',
      );

      // Golden bind mandala & climax seal stamp MUST anchor to bound 铜蚀兽's rendered slot (foeBackSlots[0]), NEVER foeFront!
      expect(bindAttemptCall?.[1]?.targetPos).toEqual(renderedBoundF0Pos);
      expect(bindAttemptCall?.[1]?.targetPos).not.toEqual(renderedLiveF1Pos);
      expect(bindAttemptCall?.[1]?.bindChancePct).toBe(92);

      expect(bindSuccessCall?.[1]?.targetPos).toEqual(renderedBoundF0Pos);
      expect(bindSuccessCall?.[1]?.targetPos).not.toEqual(renderedLiveF1Pos);
      expect(bindSuccessCall?.[1]?.delayMs).toBe(440);

      // Promoted live 漆印兽's post-pact counterattack MUST originate from its promoted foeFront slot!
      expect(counterHitCall?.[1]?.sourcePos).toEqual(renderedLiveF1Pos);

      // 3. Verify live BattleVfxDirector stageEffects actually store back-row anchored bind_attempt & bind_success on f0
      const vfxInternals = scene.vfx as unknown as VfxInternalsAccess;
      const attemptFx = vfxInternals.stageEffects.find((fx) => fx.kind === 'bind_attempt');
      const successFx = vfxInternals.stageEffects.find((fx) => fx.kind === 'bind_success');
      expect(attemptFx).toBeDefined();
      expect(successFx).toBeDefined();
      expect(attemptFx?.x).toBe(BATTLE_STAGE_SLOTS.foeBackSlots[0].x);
      expect(attemptFx?.y).toBe(BATTLE_STAGE_SLOTS.foeBackSlots[0].y);
      expect(attemptFx?.isBackRow).toBe(true);
      expect(attemptFx?.targetId).toBe('f0');
      expect(successFx?.x).toBe(BATTLE_STAGE_SLOTS.foeBackSlots[0].x);
      expect(successFx?.y).toBe(BATTLE_STAGE_SLOTS.foeBackSlots[0].y);
      expect(successFx?.isBackRow).toBe(true);
      expect(successFx?.targetId).toBe('f0');
    } finally {
      scene.dispose();
    }
  });

  it('still resolves bound f0 from pre-pact binding (never promoted f1) on non-staged mid-battle bind_success with targetId=null', () => {
    const scene = bootExploreScene();
    try {
      const runBase = createRun(2402, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const prevF0 = makeUnit({
        instanceId: 'f0',
        speciesId: 'corrode_bronze',
        name: '铜蚀兽',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        isActive: true,
        hp: 10,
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
        hp: 65,
        shield: 18,
      });
      const prevBattle = makeBattleView({ foes: [prevF0, prevF1] });
      const nextBattle = makeBattleView({
        turn: 4,
        foes: [
          { ...prevF0, hp: 0, row: 'back', isActive: false },
          { ...prevF1, row: 'front', isActive: true },
        ],
        binding: {
          targetInstanceId: 'f1',
          targetSpeciesId: 'seal_lacquer',
          targetName: '漆印兽',
          chancePct: 20,
          breakdown: {
            basePct: 20,
            weaknessBonusPct: 0,
            sameClanCount: 0,
            sameClanBonusPct: 0,
            hostilityPenaltyPct: 0,
          },
          bondConditionLabel: null,
          conditionMet: true,
        },
        recentEvents: [
          {
            id: 'sim_20_0',
            kind: 'bind_success',
            sourceId: null,
            targetId: null,
            value: 92,
            effectiveness: null,
            label: '结契成功 · 入谱',
          },
        ],
      });

      const vfxTriggerSpy = vi.spyOn(scene.vfx, 'trigger');
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 20,
          phase: 'battle',
          lastEvents: [
            {
              type: 'pact_resolved',
              speciesId: 'corrode_bronze',
              succeeded: true,
              chanceBp: 9200,
              enraged: false,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );

      const bindSuccessCall = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success');
      expect(bindSuccessCall?.[1]?.targetPos).toEqual(BATTLE_STAGE_SLOTS.foeBackSlots[0]);
      expect(bindSuccessCall?.[1]?.targetPos).not.toEqual(BATTLE_STAGE_SLOTS.foeFront);
    } finally {
      scene.dispose();
    }
  });

  it('anchors 3-enemy front-pact and 2-enemy back-pact mid-battle bindings to the bound foe rendered slot while preserving battle-ending outro front anchor', () => {
    const scene = bootExploreScene();
    try {
      const runBase = createRun(2403, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      // (A) 3-enemy mid-battle front pact: [f0 front, f1 back0, f2 back1] -> pact f0 -> f1 promotes to front, f0 at back0, f2 at back1
      const f0 = makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', isActive: true, hp: 12 });
      const f1 = makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', isActive: false, hp: 60 });
      const f2 = makeUnit({ instanceId: 'f2', side: 'foe', row: 'back', isActive: false, hp: 55 });
      const prev3 = makeBattleView({ foes: [f0, f1, f2] });
      const next3 = makeBattleView({
        foes: [
          { ...f0, hp: 0, row: 'back', isActive: false },
          { ...f1, row: 'front', isActive: true },
          f2,
        ],
        recentEvents: [
          { id: 't3_0', kind: 'bind_attempt', sourceId: null, targetId: 'f0', value: 85, effectiveness: null, label: '结契' },
          { id: 't3_1', kind: 'bind_success', sourceId: null, targetId: null, value: 85, effectiveness: null, label: '结契成功 · 入谱' },
        ],
      });

      const vfxTriggerSpy = vi.spyOn(scene.vfx, 'trigger');
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 30,
          phase: 'battle',
          lastEvents: [
            { type: 'pact_attempted', speciesId: 'corrode_bronze', targetUid: 'f0', chanceBp: 8500 },
            { type: 'pact_resolved', speciesId: 'corrode_bronze', succeeded: true, chanceBp: 8500, enraged: false },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: next3 },
        prev3,
      );
      expect(vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_attempt')?.[1]?.targetPos).toEqual(
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
      );
      expect(vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success')?.[1]?.targetPos).toEqual(
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
      );

      // (B) 2-enemy mid-battle back-row pact: [f0 front, f1 back0] -> pact f1 -> f0 stays front, f1 stays at back0
      vfxTriggerSpy.mockClear();
      const prev2 = makeBattleView({ foes: [f0, f1] });
      const next2Back = makeBattleView({
        foes: [f0, { ...f1, hp: 0, row: 'back', isActive: false }],
        recentEvents: [
          { id: 't2b_0', kind: 'bind_attempt', sourceId: null, targetId: 'f1', value: 80, effectiveness: null, label: '结契' },
          { id: 't2b_1', kind: 'bind_success', sourceId: null, targetId: null, value: 80, effectiveness: null, label: '结契成功 · 入谱' },
        ],
      });
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 31,
          phase: 'battle',
          lastEvents: [
            { type: 'pact_attempted', speciesId: 'seal_lacquer', targetUid: 'f1', chanceBp: 8000 },
            { type: 'pact_resolved', speciesId: 'seal_lacquer', succeeded: true, chanceBp: 8000, enraged: false },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: next2Back },
        prev2,
      );
      expect(vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_attempt')?.[1]?.targetPos).toEqual(
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
      );
      expect(vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success')?.[1]?.targetPos).toEqual(
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
      );

      // (C) Battle-ending final-enemy pact -> outro view keeps last foe at foeFront, so bind_attempt & bind_success stay at foeFront!
      vfxTriggerSpy.mockClear();
      const prevSolo = makeBattleView({ foes: [f0] });
      const outroState: RunState = {
        ...runBase,
        tick: 32,
        phase: 'explore',
        battle: null,
        lastEvents: [
          { type: 'pact_attempted', speciesId: 'corrode_bronze', targetUid: 'f0', chanceBp: 9000 },
          { type: 'pact_resolved', speciesId: 'corrode_bronze', succeeded: true, chanceBp: 9000, enraged: false },
        ],
      };
      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 0 },
        { ...runBase, tick: 31, phase: 'battle' },
        outroState,
        prevSolo,
      );
      scene.triggerFeedbackForStep(
        outroState,
        { ...scene.currentVm, phase: 'explore', battle: null },
        prevSolo,
      );
      expect(vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_attempt')?.[1]?.targetPos).toEqual(
        BATTLE_STAGE_SLOTS.foeFront,
      );
      expect(vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success')?.[1]?.targetPos).toEqual(
        BATTLE_STAGE_SLOTS.foeFront,
      );
      expect(vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success')?.[1]?.delayMs).toBe(440);
    } finally {
      scene.dispose();
    }
  });

  it('keeps bind_fail_rage anchored cleanly on front & back targets in ongoing 2-enemy battles with pre-enrage chancePct and lastBindAttemptTargetId fallback', () => {
    const scene = bootExploreScene();
    try {
      const runBase = createRun(2404, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      const f0 = makeUnit({
        instanceId: 'f0',
        speciesId: 'corrode_bronze',
        name: '铜蚀兽',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        isActive: true,
        hp: 26,
      });
      const f1 = makeUnit({
        instanceId: 'f1',
        speciesId: 'seal_lacquer',
        name: '漆印兽',
        clan: 'seal',
        element: 'earth',
        side: 'foe',
        row: 'back',
        isActive: false,
        hp: 70,
        shield: 16,
      });

      // (A) Front-target pact fails -> no promotion; f0 stays foeFront, f1 stays foeBackSlots[0],
      // and layoutBattle preserves pre-enrage chancePct (65) instead of post-enrage reduced chance (50).
      const prevBattle = makeBattleView({
        foes: [f0, f1],
        binding: {
          targetInstanceId: 'f0',
          targetSpeciesId: 'corrode_bronze',
          targetName: '铜蚀兽',
          chancePct: 65,
          breakdown: {
            basePct: 50,
            weaknessBonusPct: 15,
            sameClanCount: 0,
            sameClanBonusPct: 0,
            hostilityPenaltyPct: 0,
          },
          bondConditionLabel: null,
          conditionMet: true,
        },
      });
      const nextAfterFail = makeBattleView({
        turn: 4,
        foes: [{ ...f0, hostility: 15 }, f1],
        binding: {
          targetInstanceId: 'f0',
          targetSpeciesId: 'corrode_bronze',
          targetName: '铜蚀兽',
          chancePct: 50,
          breakdown: {
            basePct: 50,
            weaknessBonusPct: 15,
            sameClanCount: 0,
            sameClanBonusPct: 0,
            hostilityPenaltyPct: 15,
          },
          bondConditionLabel: null,
          conditionMet: true,
        },
        recentEvents: [
          { id: 'sim_40_0', kind: 'bind_attempt', sourceId: null, targetId: 'f0', value: 65, effectiveness: null, label: '结契' },
          { id: 'sim_40_1', kind: 'bind_fail_rage', sourceId: null, targetId: null, value: 65, effectiveness: null, label: '结契失败 · 激怒' },
          { id: 'sim_40_2', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 11, effectiveness: 'neutral', label: '11' },
          { id: 'sim_40_3', kind: 'hit', sourceId: 'f1', targetId: 'a0', value: 7, effectiveness: 'neutral', label: '7' },
        ],
      });

      const vfxTriggerSpy = vi.spyOn(scene.vfx, 'trigger');
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 40,
          phase: 'battle',
          lastEvents: [
            { type: 'pact_attempted', speciesId: 'corrode_bronze', targetUid: 'f0', chanceBp: 6500 },
            { type: 'pact_resolved', speciesId: 'corrode_bronze', succeeded: false, chanceBp: 6500, enraged: true },
            {
              type: 'attack_resolved',
              actorUid: 'f0',
              targetUid: 'a0',
              skillId: CONTENT_PACK.skills[0]?.id ?? 'basic_strike',
              damage: 11,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: 'f1',
              targetUid: 'a0',
              skillId: CONTENT_PACK.skills[0]?.id ?? 'basic_strike',
              damage: 7,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextAfterFail },
        prevBattle,
      );

      const attemptCall = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_attempt');
      const failCall = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_fail_rage');
      const f0HitCall = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'hit' && ev.sourceId === 'f0');
      const f1HitCall = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'hit' && ev.sourceId === 'f1');

      expect(attemptCall?.[1]?.targetPos).toEqual(BATTLE_STAGE_SLOTS.foeFront);
      expect(attemptCall?.[1]?.bindChancePct).toBe(65);
      expect(failCall?.[1]?.targetPos).toEqual(BATTLE_STAGE_SLOTS.foeFront);
      expect(failCall?.[1]?.delayMs).toBe(440);
      expect(f0HitCall?.[1]?.sourcePos).toEqual(BATTLE_STAGE_SLOTS.foeFront);
      expect(f1HitCall?.[1]?.sourcePos).toEqual(BATTLE_STAGE_SLOTS.foeBackSlots[0]);

      const vfxInternals = scene.vfx as unknown as VfxInternalsAccess;
      const failFx = vfxInternals.stageEffects.find((fx) => fx.kind === 'bind_fail_rage');
      expect(failFx?.x).toBe(BATTLE_STAGE_SLOTS.foeFront.x);
      expect(failFx?.y).toBe(BATTLE_STAGE_SLOTS.foeFront.y);
      expect(failFx?.isBackRow).toBe(false);
      expect(failFx?.targetId).toBe('f0');

      // (B) Back-target pact fails with empty lastEvents -> lastBindAttemptTargetId resolves bind_fail_rage to f1 at foeBackSlots[0]
      vfxTriggerSpy.mockClear();
      const nextBackFail = makeBattleView({
        turn: 5,
        foes: [f0, { ...f1, hostility: 15 }],
        recentEvents: [
          { id: 'bf_0', kind: 'bind_attempt', sourceId: null, targetId: 'f1', value: 40, effectiveness: null, label: '结契' },
          { id: 'bf_1', kind: 'bind_fail_rage', sourceId: null, targetId: null, value: 40, effectiveness: null, label: '结契失败 · 激怒' },
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 41, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: nextBackFail },
        prevBattle,
      );
      expect(vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_attempt')?.[1]?.targetPos).toEqual(
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
      );
      expect(vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_fail_rage')?.[1]?.targetPos).toEqual(
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
      );
      const backFailFx = vfxInternals.stageEffects.find((fx) => fx.kind === 'bind_fail_rage');
      expect(backFailFx?.isBackRow).toBe(true);
      expect(backFailFx?.targetId).toBe('f1');
    } finally {
      scene.dispose();
    }
  });

  it('anchors pre-bind faster foe hit from pre-bind foeFront, bind mandala/seal on bound foeBackSlots[0], and post-bind promoted foe hit from foeFront in the same step', () => {
    const scene = bootExploreScene();
    try {
      const runBase = createRun(2405, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const prevF0 = makeUnit({
        instanceId: 'f0',
        speciesId: 'corrode_bronze',
        side: 'foe',
        row: 'front',
        isActive: true,
        hp: 14,
        spd: 20,
      });
      const prevF1 = makeUnit({
        instanceId: 'f1',
        speciesId: 'seal_lacquer',
        side: 'foe',
        row: 'back',
        isActive: false,
        hp: 72,
        spd: 8,
      });
      const prevBattle = makeBattleView({ foes: [prevF0, prevF1] });
      const nextBattle = makeBattleView({
        turn: 4,
        foes: [
          { ...prevF0, hp: 0, row: 'back', isActive: false },
          { ...prevF1, row: 'front', isActive: true },
        ],
        recentEvents: [
          { id: 'sim_50_0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 8, effectiveness: 'neutral', label: '8' },
          { id: 'sim_50_1', kind: 'bind_attempt', sourceId: null, targetId: 'f0', value: 92, effectiveness: null, label: '结契' },
          { id: 'sim_50_2', kind: 'bind_success', sourceId: null, targetId: null, value: 92, effectiveness: null, label: '结契成功 · 入谱' },
          { id: 'sim_50_3', kind: 'hit', sourceId: 'f1', targetId: 'a0', value: 9, effectiveness: 'neutral', label: '9' },
        ],
      });

      const vfxTriggerSpy = vi.spyOn(scene.vfx, 'trigger');
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 50,
          phase: 'battle',
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'f0',
              targetUid: 'a0',
              skillId: CONTENT_PACK.skills[0]?.id ?? 'basic_strike',
              damage: 8,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            { type: 'pact_attempted', speciesId: 'corrode_bronze', targetUid: 'f0', chanceBp: 9200 },
            { type: 'pact_resolved', speciesId: 'corrode_bronze', succeeded: true, chanceBp: 9200, enraged: false },
            {
              type: 'attack_resolved',
              actorUid: 'f1',
              targetUid: 'a0',
              skillId: CONTENT_PACK.skills[0]?.id ?? 'basic_strike',
              damage: 9,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );

      const preBindF0Hit = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'hit' && ev.sourceId === 'f0');
      const bindAttempt = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_attempt');
      const bindSuccess = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success');
      const postBindF1Hit = vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'hit' && ev.sourceId === 'f1');

      expect(preBindF0Hit?.[1]?.sourcePos).toEqual(BATTLE_STAGE_SLOTS.foeFront);
      expect(bindAttempt?.[1]?.targetPos).toEqual(BATTLE_STAGE_SLOTS.foeBackSlots[0]);
      expect(bindSuccess?.[1]?.targetPos).toEqual(BATTLE_STAGE_SLOTS.foeBackSlots[0]);
      expect(postBindF1Hit?.[1]?.sourcePos).toEqual(BATTLE_STAGE_SLOTS.foeFront);
    } finally {
      scene.dispose();
    }
  });

  it('anchors battle-ending outro bind VFX to promoted f1 actual rendered foeFront slot when front f0 fainted earlier in the same step', () => {
    const scene = bootExploreScene();
    try {
      const runBase = createRun(2406, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const prevF0 = makeUnit({
        instanceId: 'f0',
        speciesId: 'corrode_bronze',
        name: '铜蚀兽',
        side: 'foe',
        row: 'front',
        isActive: true,
        hp: 5,
      });
      const prevF1 = makeUnit({
        instanceId: 'f1',
        speciesId: 'seal_lacquer',
        name: '漆印兽',
        side: 'foe',
        row: 'back',
        isActive: false,
        hp: 14,
      });
      const prevBattle = makeBattleView({ foes: [prevF0, prevF1] });
      const outroState: RunState = {
        ...runBase,
        tick: 60,
        phase: 'explore',
        battle: null,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'a0',
            targetUid: 'f0',
            skillId: CONTENT_PACK.skills[0]?.id ?? 'basic_strike',
            damage: 6,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', side: 'enemy', uid: 'f0' },
          { type: 'pact_attempted', speciesId: 'seal_lacquer', targetUid: 'f1', chanceBp: 8800 },
          { type: 'pact_resolved', speciesId: 'seal_lacquer', succeeded: true, chanceBp: 8800, enraged: false },
        ],
      };

      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 1 },
        { ...runBase, tick: 59, phase: 'battle' },
        outroState,
        prevBattle,
      );
      expect(scene.battleOutroView).not.toBeNull();

      // Confirm renderBattleStage on battleOutroView promotes living bound f1 to foeFront and moves fainted f0 to foeBackSlots[0]
      const renderedPosByUid = new Map<string, Point2D>();
      const pedestalSpy = vi
        .spyOn(scene, 'drawBattleUnitWithPedestal')
        .mockImplementation((_ctx, entry) => {
          renderedPosByUid.set(entry.unit.instanceId, entry.pos);
        });
      scene.renderBattleStage(
        createNoopCanvasContext(),
        scene.battleOutroView!,
        VIEWPORT.width,
        VIEWPORT.height,
        true,
      );
      pedestalSpy.mockRestore();

      expect(renderedPosByUid.get('f1')).toEqual(BATTLE_STAGE_SLOTS.foeFront);
      expect(renderedPosByUid.get('f0')).toEqual(BATTLE_STAGE_SLOTS.foeBackSlots[0]);

      const vfxTriggerSpy = vi.spyOn(scene.vfx, 'trigger');
      scene.triggerFeedbackForStep(
        outroState,
        { ...scene.currentVm, phase: 'explore', battle: null },
        prevBattle,
      );

      // Bind mandala & climax seal MUST anchor to f1's actual rendered outro slot (foeFront), NOT fainted f0's back slot!
      expect(vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_attempt')?.[1]?.targetPos).toEqual(
        BATTLE_STAGE_SLOTS.foeFront,
      );
      expect(vfxTriggerSpy.mock.calls.find(([ev]) => ev.kind === 'bind_success')?.[1]?.targetPos).toEqual(
        BATTLE_STAGE_SLOTS.foeFront,
      );
    } finally {
      scene.dispose();
    }
  });
});
