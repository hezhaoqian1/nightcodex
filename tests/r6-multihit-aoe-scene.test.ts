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

import type { NightcodexAudio } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import type { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type Input, type RunState, type SimEvent } from '../src/sim/index';
import type {
  BattleEventView,
  BattleView,
  RelicToastView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

class FakeDomElement {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeDomElement[] = [];
  public parentNode: FakeDomElement | null = null;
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

  public appendChild(child: FakeDomElement): FakeDomElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }
  public replaceChildren(...nodes: FakeDomElement[]): void {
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
  public querySelector(): FakeDomElement | null {
    return null;
  }
  public getContext(): CanvasRenderingContext2D | null {
    return null;
  }
}

interface SceneInternals {
  create(): void;
  dispose(): void;
  currentVm: UiViewModel;
  vfx: BattleVfxDirector;
  audio: NightcodexAudio;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  relicToast: RelicToastView | null;
  relicToastRemainingSec: number;
  scratchMultiHitCountByKey: Map<string, number>;
  scratchMultiHitSeenByKey: Map<string, number>;
  scratchPreMultiHitSeenByKey: Map<string, number>;
  scratchAoeWaveBestIdxByKey: Map<string, number>;
  scratchAoeWaveBestRankByKey: Map<string, number>;
  scratchAoeTargetCountByKey: Map<string, number>;
  scratchAoeTargetIdxByKey: Map<string, number>;
  scratchAoeFarthestPosByKey: Map<string, Point2D>;
  scratchAoeFarthestDistSqByKey: Map<string, number>;
  scratchAoeAudioEmittedKeys: Set<string>;
  scratchFoeUids: Set<string>;
  clearFeedbackScratch(): void;
  teardownResources(disposeAudio: boolean): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
    glideCarryoverSec?: number,
  ): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
    isDeferredBattleStartFlush?: boolean,
  ): void;
}

const DOM_KEYS = [
  'window',
  'document',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

let activeRestoreEnv: (() => void) | null = null;

function installEnv(options?: { readonly osReducedMotion?: boolean }): FakeDomElement {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of DOM_KEYS) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }
  const store = new Map<string, string>();
  const storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (idx: number) => [...store.keys()][idx] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };
  const host = new FakeDomElement('div');
  const fakeDoc = {
    activeElement: null,
    visibilityState: 'visible',
    body: new FakeDomElement('body'),
    createElement: (tag: string) => new FakeDomElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    devicePixelRatio: 1,
    location: { search: '?new=1&seed=20261201' },
    localStorage: storage,
    matchMedia: (q: string) => ({
      matches: Boolean(options?.osReducedMotion) && q.includes('prefers-reduced-motion: reduce'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  const setG = (k: string, v: unknown): void => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setG('Node', FakeDomElement);
  setG('Element', FakeDomElement);
  setG('HTMLElement', FakeDomElement);
  setG('HTMLButtonElement', FakeDomElement);
  setG('HTMLCanvasElement', FakeDomElement);
  setG('document', fakeDoc);
  setG('window', fakeWin);
  setG('localStorage', storage);

  activeRestoreEnv = () => {
    for (const k of DOM_KEYS) {
      const desc = saved.get(k);
      if (desc === undefined) {
        Reflect.deleteProperty(globalThis, k);
      } else {
        Object.defineProperty(globalThis, k, desc);
      }
    }
  };
  return host;
}

function createBootedScene(options?: { readonly osReducedMotion?: boolean }): SceneInternals {
  const host = installEnv(options);
  const scene = new ExploreScene({
    uiContainer: host as unknown as HTMLElement,
  }) as unknown as SceneInternals;
  scene.create();
  return scene;
}

function makeUnit(overrides?: Partial<UnitView>): UnitView {
  return {
    instanceId: 'a0',
    speciesId: 'echo_eave',
    name: '檐鸣兽',
    clan: 'echo',
    element: 'wood',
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
    spd: 14,
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

function makeThreeFoeBattleView(overrides?: Partial<BattleView>): BattleView {
  const allyFront = makeUnit({
    instanceId: 'a0',
    side: 'ally',
    row: 'front',
    element: 'wood',
    isActive: true,
  });
  const foeFront = makeUnit({
    instanceId: 'f0',
    speciesId: 'corrode_moss',
    name: '腐苔兽',
    clan: 'corrode',
    element: 'earth',
    side: 'foe',
    row: 'front',
    isActive: true,
  });
  const foeBack0 = makeUnit({
    instanceId: 'f1',
    speciesId: 'ember_candle',
    name: '残烛兽',
    clan: 'ember',
    element: 'fire',
    side: 'foe',
    row: 'back',
    isActive: false,
  });
  const foeBack1 = makeUnit({
    instanceId: 'f2',
    speciesId: 'seal_stele',
    name: '残碑兽',
    clan: 'seal',
    element: 'metal',
    side: 'foe',
    row: 'back',
    isActive: false,
  });
  return {
    turn: 1,
    isBoss: false,
    allies: [allyFront],
    foes: [foeFront, foeBack0, foeBack1],
    activeSkills: [],
    binding: null,
    recentEvents: [],
    ...overrides,
  };
}

function makeRunBase(seed = 601): RunState {
  return createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  activeRestoreEnv?.();
  activeRestoreEnv = null;
});

describe('R6 Track C: ExploreScene Multi-Hit Stagger, AoE Cross-Row Sweep Anchor & Secret Room Audio/Toast', () => {
  // ---------------------------------------------------------------------------
  // 1. 3-hit multi-hit skill (echo_flute) in full mode + trailing defeat + Beat-1 & post-pact horizon clamp
  // ---------------------------------------------------------------------------
  it('staggers 3-hit echo_flute at 0ms / 45ms / 90ms in full mode, forwards multiHitIndex/Total to VFX & audio, delays unit_fainted to 125ms, and clamps audioDelaySec <= 0.85', () => {
    const scene = createBootedScene();
    scene.reducedMotion = false;
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const defeatSpy = vi.spyOn(scene.vfx, 'triggerUnitDefeat');
      const swapSpy = vi.spyOn(scene.vfx, 'triggerUnitSwap');
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const cueSpy = vi.spyOn(scene.audio, 'playCue');

      const runBase = makeRunBase(610);
      const prevBattle = makeThreeFoeBattleView();
      const nextBattle = makeThreeFoeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 0, isActive: false }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'front', hp: 70, isActive: true }),
          makeUnit({ instanceId: 'f2', side: 'foe', row: 'back', hp: 80, isActive: false }),
        ],
        recentEvents: [
          {
            id: 'sim_10_0',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 11,
            effectiveness: 'advantage',
            label: '11',
          },
          {
            id: 'sim_10_1',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 11,
            effectiveness: 'advantage',
            label: '11',
          },
          {
            id: 'sim_10_2',
            kind: 'crit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 18,
            effectiveness: 'advantage',
            label: '18!',
          },
        ],
      });

      const simEvents: SimEvent[] = [
        {
          type: 'attack_resolved',
          actorUid: 'a0',
          targetUid: 'f0',
          skillId: 'echo_flute',
          damage: 11,
          relation: 'advantage',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'a0',
          targetUid: 'f0',
          skillId: 'echo_flute',
          damage: 11,
          relation: 'advantage',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'a0',
          targetUid: 'f0',
          skillId: 'echo_flute',
          damage: 18,
          relation: 'advantage',
          isCrit: true,
          blockedByShield: 0,
        },
        {
          type: 'unit_fainted',
          uid: 'f0',
          side: 'enemy',
        },
      ];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 10, phase: 'battle', lastEvents: simEvents },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );

      // VFX receives 0ms / 45ms / 90ms and multiHitIndex 0/1/2, multiHitTotal 3
      expect(vfxSpy).toHaveBeenCalledTimes(3);
      expect(vfxSpy.mock.calls[0]?.[1]).toMatchObject({
        multiHitIndex: 0,
        multiHitTotal: 3,
      });
      expect(vfxSpy.mock.calls[0]?.[1]?.delayMs).toBeUndefined();
      expect(vfxSpy.mock.calls[1]?.[1]).toMatchObject({
        delayMs: 45,
        multiHitIndex: 1,
        multiHitTotal: 3,
      });
      expect(vfxSpy.mock.calls[2]?.[1]).toMatchObject({
        delayMs: 90,
        multiHitIndex: 2,
        multiHitTotal: 3,
      });

      // Audio receives 0s (undefined) / 0.045s / 0.09s and multiHitIndex 0/1/2, multiHitTotal 3
      expect(elemSfxSpy).toHaveBeenCalledTimes(3);
      expect(elemSfxSpy.mock.calls[0]?.[0]).toMatchObject({
        element: 'wood',
        multiHitIndex: 0,
        multiHitTotal: 3,
      });
      expect(elemSfxSpy.mock.calls[0]?.[0]?.delaySec).toBeUndefined();
      expect(elemSfxSpy.mock.calls[1]?.[0]).toMatchObject({
        element: 'wood',
        multiHitIndex: 1,
        multiHitTotal: 3,
      });
      expect(elemSfxSpy.mock.calls[1]?.[0]?.delaySec).toBeCloseTo(0.045, 5);
      expect(elemSfxSpy.mock.calls[2]?.[0]).toMatchObject({
        element: 'wood',
        isCrit: true,
        multiHitIndex: 2,
        multiHitTotal: 3,
      });
      expect(elemSfxSpy.mock.calls[2]?.[0]?.delaySec).toBeCloseTo(0.09, 5);

      // Trailing unit_fainted delays strictly past final hit #2: 90 + 35 = 125ms
      expect(defeatSpy).toHaveBeenCalledTimes(1);
      expect(defeatSpy.mock.calls[0]?.[0]).toBe('f0');
      expect(defeatSpy.mock.calls[0]?.[2]).toBe(125);

      // Front-foe swap-in and unit-defeat cue inherit 125ms
      expect(swapSpy).toHaveBeenCalledTimes(1);
      expect(swapSpy.mock.calls[0]?.[0]).toBe('f1');
      expect(swapSpy.mock.calls[0]?.[2]?.delayMs).toBe(125);
      const defeatCue = cueSpy.mock.calls.find(([cue]) => cue === 'unit-defeat');
      expect((defeatCue?.[1] as { delaySec?: number } | undefined)?.delaySec).toBeCloseTo(0.125, 5);

      // Beat-1 multi-hit counter (base 200ms -> 200 / 245 / 290ms)
      vfxSpy.mockClear();
      elemSfxSpy.mockClear();
      const beat1Battle = makeThreeFoeBattleView({
        recentEvents: [
          {
            id: 'sim_11_0',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 9,
            effectiveness: 'neutral',
            label: '9',
          },
          {
            id: 'sim_11_1',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 8,
            effectiveness: 'advantage',
            label: '8',
          },
          {
            id: 'sim_11_2',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 8,
            effectiveness: 'advantage',
            label: '8',
          },
          {
            id: 'sim_11_3',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 8,
            effectiveness: 'advantage',
            label: '8',
          },
        ],
      });
      const beat1SimEvents: SimEvent[] = [
        {
          type: 'attack_resolved',
          actorUid: 'f0',
          targetUid: 'a0',
          skillId: 'uni_stone_step',
          damage: 9,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'a0',
          targetUid: 'f0',
          skillId: 'echo_flute',
          damage: 8,
          relation: 'advantage',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'a0',
          targetUid: 'f0',
          skillId: 'echo_flute',
          damage: 8,
          relation: 'advantage',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'a0',
          targetUid: 'f0',
          skillId: 'echo_flute',
          damage: 8,
          relation: 'advantage',
          isCrit: false,
          blockedByShield: 0,
        },
      ];
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 11, phase: 'battle', lastEvents: beat1SimEvents },
        { ...scene.currentVm, phase: 'battle', battle: beat1Battle },
        beat1Battle,
      );
      expect(vfxSpy.mock.calls[1]?.[1]?.delayMs).toBe(200);
      expect(vfxSpy.mock.calls[2]?.[1]?.delayMs).toBe(245);
      expect(vfxSpy.mock.calls[3]?.[1]?.delayMs).toBe(290);
      expect(elemSfxSpy.mock.calls[1]?.[0]?.delaySec).toBeCloseTo(0.2, 5);
      expect(elemSfxSpy.mock.calls[2]?.[0]?.delaySec).toBeCloseTo(0.245, 5);
      expect(elemSfxSpy.mock.calls[3]?.[0]?.delaySec).toBeCloseTo(0.29, 5);

      // Post-failed-pact multi-hit burst: clamps motionDelayMs <= 800 and audioDelaySec <= 0.85
      vfxSpy.mockClear();
      elemSfxSpy.mockClear();
      const postPactHits: BattleEventView[] = Array.from({ length: 6 }, (_, idx) => ({
        id: `sim_12_${idx + 2}`,
        kind: 'hit',
        sourceId: 'f0',
        targetId: 'a0',
        value: 7,
        effectiveness: 'neutral',
        label: '7',
      }));
      const postPactSimEvents: SimEvent[] = [
        { type: 'pact_attempted', speciesId: 'corrode_moss', targetUid: 'f0', chanceBp: 3000 },
        {
          type: 'pact_resolved',
          speciesId: 'corrode_moss',
          succeeded: false,
          chanceBp: 3000,
          enraged: true,
        },
        ...Array.from({ length: 6 }, () => ({
          type: 'attack_resolved' as const,
          actorUid: 'f0',
          targetUid: 'a0',
          skillId: 'echo_flute',
          damage: 7,
          relation: 'neutral' as const,
          isCrit: false,
          blockedByShield: 0,
        })),
      ];
      const postPactBattle = makeThreeFoeBattleView({
        recentEvents: [
          {
            id: 'sim_12_0',
            kind: 'bind_attempt',
            sourceId: null,
            targetId: 'f0',
            value: 30,
            effectiveness: null,
            label: '结契',
          },
          {
            id: 'sim_12_1',
            kind: 'bind_fail_rage',
            sourceId: null,
            targetId: null,
            value: 30,
            effectiveness: null,
            label: '结契失败 · 激怒',
          },
          ...postPactHits,
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 12, phase: 'battle', lastEvents: postPactSimEvents },
        { ...scene.currentVm, phase: 'battle', battle: postPactBattle },
        postPactBattle,
      );

      const postPactVfxHits = vfxSpy.mock.calls.filter(([ev]) => ev.kind === 'hit');
      expect(postPactVfxHits).toHaveLength(6);
      const expectedPostPactDelays = [600, 645, 690, 735, 780, 800];
      for (let i = 0; i < 6; i += 1) {
        expect(postPactVfxHits[i]?.[1]?.delayMs).toBe(expectedPostPactDelays[i]);
        expect(postPactVfxHits[i]?.[1]?.delayMs ?? 0).toBeLessThanOrEqual(800);
        const sfxDelay = elemSfxSpy.mock.calls[i]?.[0]?.delaySec ?? 0;
        expect(sfxDelay).toBeCloseTo(expectedPostPactDelays[i]! / 1000, 5);
        expect(sfxDelay).toBeLessThanOrEqual(0.85);
      }
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 2. Multi-hit under reducedMotion collapses stagger to 0ms while forwarding metadata
  // ---------------------------------------------------------------------------
  it('collapses echo_flute stagger to 0ms under reducedMotion while still forwarding multiHitIndex and multiHitTotal', () => {
    const scene = createBootedScene({ osReducedMotion: true });
    scene.reducedMotion = true;
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const runBase = makeRunBase(620);

      const battle = makeThreeFoeBattleView({
        recentEvents: [
          {
            id: 'sim_20_0',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 9,
            effectiveness: 'neutral',
            label: '9',
          },
          {
            id: 'sim_20_1',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 9,
            effectiveness: 'neutral',
            label: '9',
          },
          {
            id: 'sim_20_2',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 9,
            effectiveness: 'neutral',
            label: '9',
          },
        ],
      });
      const simEvents: SimEvent[] = [0, 1, 2].map(() => ({
        type: 'attack_resolved',
        actorUid: 'a0',
        targetUid: 'f0',
        skillId: 'echo_flute',
        damage: 9,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      }));

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 20, phase: 'battle', lastEvents: simEvents },
        { ...scene.currentVm, phase: 'battle', battle },
        battle,
      );

      expect(vfxSpy).toHaveBeenCalledTimes(3);
      expect(elemSfxSpy).toHaveBeenCalledTimes(3);
      for (let i = 0; i < 3; i += 1) {
        expect(vfxSpy.mock.calls[i]?.[1]?.delayMs).toBeUndefined();
        expect(vfxSpy.mock.calls[i]?.[1]).toMatchObject({
          multiHitIndex: i,
          multiHitTotal: 3,
        });
        expect(elemSfxSpy.mock.calls[i]?.[0]?.delaySec).toBeUndefined();
        expect(elemSfxSpy.mock.calls[i]?.[0]).toMatchObject({
          element: 'wood',
          multiHitIndex: i,
          multiHitTotal: 3,
        });
      }
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 3. Trailing shield_break alignment on multi-hit k > 0 vs unchanged single-hit Beat-0
  // ---------------------------------------------------------------------------
  it('aligns trailing shield_break VFX delayMs and audio delaySec to breaking multi-hit k > 0 (90ms), leaving Beat-0 single-hit shield_break unchanged', () => {
    const scene = createBootedScene();
    scene.reducedMotion = false;
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const battleAudioSpy = vi.spyOn(scene.audio, 'playBattleEvent');
      const runBase = makeRunBase(630);

      // (a) 3-hit echo_flute breaks shield on hit #2 (90ms)
      const prevShielded = makeThreeFoeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 80, shield: 15, isActive: true }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 80, shield: 0, isActive: false }),
          makeUnit({ instanceId: 'f2', side: 'foe', row: 'back', hp: 80, shield: 0, isActive: false }),
        ],
      });
      const multiBreakBattle = makeThreeFoeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 70, shield: 0, isActive: true }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 80, shield: 0, isActive: false }),
          makeUnit({ instanceId: 'f2', side: 'foe', row: 'back', hp: 80, shield: 0, isActive: false }),
        ],
        recentEvents: [
          { id: 'sim_30_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 0, effectiveness: 'neutral', label: '0' },
          { id: 'sim_30_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 0, effectiveness: 'neutral', label: '0' },
          { id: 'sim_30_2', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 4, effectiveness: 'neutral', label: '4' },
          { id: 'sim_30_3', kind: 'shield_break', sourceId: 'a0', targetId: 'f0', value: null, effectiveness: null, label: '破盾' },
        ],
      });
      const multiBreakSim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 0, relation: 'neutral', isCrit: false, blockedByShield: 6 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 0, relation: 'neutral', isCrit: false, blockedByShield: 6 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 4, relation: 'neutral', isCrit: false, blockedByShield: 3 },
        { type: 'shield_broken', targetUid: 'f0' },
      ];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 30, phase: 'battle', lastEvents: multiBreakSim },
        { ...scene.currentVm, phase: 'battle', battle: multiBreakBattle },
        prevShielded,
      );

      const breakVfxCall = vfxSpy.mock.calls.find(([ev]) => ev.kind === 'shield_break');
      expect(breakVfxCall?.[1]?.delayMs).toBe(90);

      const breakAudioCall = battleAudioSpy.mock.calls.find(([ev]) => ev.kind === 'shield_break');
      expect(breakAudioCall).toBeDefined();
      expect(breakAudioCall?.[2]).toBeCloseTo(0.09, 5);

      // (b) Beat-0 single-hit shield_break remains unchanged (delayMs undefined / delaySec undefined)
      vfxSpy.mockClear();
      battleAudioSpy.mockClear();
      const singleBreakBattle = makeThreeFoeBattleView({
        recentEvents: [
          { id: 'sim_31_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_31_1', kind: 'shield_break', sourceId: 'a0', targetId: 'f0', value: null, effectiveness: null, label: '破盾' },
        ],
      });
      const singleBreakSim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'uni_stone_step', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 10 },
        { type: 'shield_broken', targetUid: 'f0' },
      ];
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 31, phase: 'battle', lastEvents: singleBreakSim },
        { ...scene.currentVm, phase: 'battle', battle: singleBreakBattle },
        prevShielded,
      );

      const singleBreakVfx = vfxSpy.mock.calls.find(([ev]) => ev.kind === 'shield_break');
      expect(singleBreakVfx?.[1]?.delayMs).toBeUndefined();
      const singleBreakAudio = battleAudioSpy.mock.calls.find(([ev]) => ev.kind === 'shield_break');
      expect(singleBreakAudio?.[2]).toBeUndefined();

      // (c) Mid-sequence shield_break on hit #1 (45ms) aligns to 45ms while hit #2 still lands at 90ms
      vfxSpy.mockClear();
      battleAudioSpy.mockClear();
      const midBreakBattle = makeThreeFoeBattleView({
        recentEvents: [
          { id: 'sim_32_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 0, effectiveness: 'neutral', label: '0' },
          { id: 'sim_32_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 2, effectiveness: 'neutral', label: '2' },
          { id: 'sim_32_2', kind: 'shield_break', sourceId: 'a0', targetId: 'f0', value: null, effectiveness: null, label: '破盾' },
          { id: 'sim_32_3', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 9, effectiveness: 'neutral', label: '9' },
        ],
      });
      const midBreakSim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 0, relation: 'neutral', isCrit: false, blockedByShield: 6 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 2, relation: 'neutral', isCrit: false, blockedByShield: 4 },
        { type: 'shield_broken', targetUid: 'f0' },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 9, relation: 'neutral', isCrit: false, blockedByShield: 0 },
      ];
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 32, phase: 'battle', lastEvents: midBreakSim },
        { ...scene.currentVm, phase: 'battle', battle: midBreakBattle },
        prevShielded,
      );
      const midBreakVfx = vfxSpy.mock.calls.find(([ev]) => ev.kind === 'shield_break');
      expect(midBreakVfx?.[1]?.delayMs).toBe(45);
      const midBreakAudio = battleAudioSpy.mock.calls.find(([ev]) => ev.kind === 'shield_break');
      expect(midBreakAudio?.[2]).toBeCloseTo(0.045, 5);
      const hitCallsAfterMidBreak = vfxSpy.mock.calls.filter(([ev]) => ev.kind === 'hit');
      expect(hitCallsAfterMidBreak[2]?.[1]?.delayMs).toBe(90);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 4. Combined AoE + 2-hit skill (echo_toll) across 3 enemies & pure AoE (corrode_miasma)
  // ---------------------------------------------------------------------------
  it('dedups echo_toll AoE targets (aoeTargetCount=3, aoeTargetIndex=0..2), sets aoeSpanPos to farthest enemy, keeps 0ms inter-target stagger & 45ms hit #1 stagger, and coalesces multi-hit AoE audio to 1 voice per wave (2 calls total)', () => {
    const scene = createBootedScene();
    scene.reducedMotion = false;
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const runBase = makeRunBase(640);

      const targets = ['f0', 'f1', 'f2'] as const;
      const echoTollRecent: BattleEventView[] = [];
      const echoTollSim: SimEvent[] = [];
      let simIdx = 0;
      for (const tid of targets) {
        for (let h = 0; h < 2; h += 1) {
          echoTollRecent.push({
            id: `sim_40_${simIdx}`,
            kind: 'hit',
            sourceId: 'a0',
            targetId: tid,
            value: 6,
            effectiveness: 'neutral',
            label: '6',
          });
          echoTollSim.push({
            type: 'attack_resolved',
            actorUid: 'a0',
            targetUid: tid,
            skillId: 'echo_toll',
            damage: 6,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          });
          simIdx += 1;
        }
      }

      const battle = makeThreeFoeBattleView({ recentEvents: echoTollRecent });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 40, phase: 'battle', lastEvents: echoTollSim },
        { ...scene.currentVm, phase: 'battle', battle },
        battle,
      );

      expect(vfxSpy).toHaveBeenCalledTimes(6);
      // [R7-3] Coalesced multi-hit AoE audio: EXACTLY 2 calls (1 per wave: 0s with isAoe:true + 45ms without isAoe)
      expect(elemSfxSpy).toHaveBeenCalledTimes(2);
      expect(elemSfxSpy.mock.calls[0]?.[0]).toMatchObject({
        element: 'earth',
        isAoe: true,
        multiHitIndex: 0,
        multiHitTotal: 2,
      });
      expect(elemSfxSpy.mock.calls[0]?.[0]?.delaySec).toBeUndefined();
      expect(elemSfxSpy.mock.calls[1]?.[0]).toMatchObject({
        element: 'earth',
        multiHitIndex: 1,
        multiHitTotal: 2,
      });
      expect(elemSfxSpy.mock.calls[1]?.[0]?.isAoe).toBeUndefined();
      expect(elemSfxSpy.mock.calls[1]?.[0]?.delaySec).toBeCloseTo(0.045, 5);

      const farthestPos = BATTLE_STAGE_SLOTS.foeBackSlots[1]; // f2 is farthest from allyFront
      for (let tIdx = 0; tIdx < targets.length; tIdx += 1) {
        const callHit0 = vfxSpy.mock.calls[tIdx * 2];
        const callHit1 = vfxSpy.mock.calls[tIdx * 2 + 1];

        // 0ms inter-target AoE stagger on hit #0 (simultaneous same-beat flash)
        expect(callHit0?.[1]?.delayMs).toBeUndefined();
        expect(callHit0?.[1]).toMatchObject({
          isAoe: true,
          aoeTargetIndex: tIdx,
          aoeTargetCount: 3,
          aoeSpanPos: farthestPos,
          multiHitIndex: 0,
          multiHitTotal: 2,
        });

        // 45ms hit #1 stagger per target
        expect(callHit1?.[1]).toMatchObject({
          delayMs: 45,
          isAoe: true,
          aoeTargetIndex: tIdx,
          aoeTargetCount: 3,
          aoeSpanPos: farthestPos,
          multiHitIndex: 1,
          multiHitTotal: 2,
        });
      }

      // Pure single-hit AoE (corrode_miasma) across 3 enemies: 0ms stagger on all 3, audio isAoe ONLY once on target 0
      vfxSpy.mockClear();
      elemSfxSpy.mockClear();
      const pureAoeRecent: BattleEventView[] = targets.map((tid, idx) => ({
        id: `sim_41_${idx}`,
        kind: 'hit',
        sourceId: 'a0',
        targetId: tid,
        value: 19,
        effectiveness: 'neutral',
        label: '19',
      }));
      const pureAoeSim: SimEvent[] = targets.map((tid) => ({
        type: 'attack_resolved',
        actorUid: 'a0',
        targetUid: tid,
        skillId: 'corrode_miasma',
        damage: 19,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      }));
      const pureAoeBattle = makeThreeFoeBattleView({ recentEvents: pureAoeRecent });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 41, phase: 'battle', lastEvents: pureAoeSim },
        { ...scene.currentVm, phase: 'battle', battle: pureAoeBattle },
        pureAoeBattle,
      );

      expect(vfxSpy).toHaveBeenCalledTimes(3);
      for (let i = 0; i < 3; i += 1) {
        expect(vfxSpy.mock.calls[i]?.[1]?.delayMs).toBeUndefined();
        expect(vfxSpy.mock.calls[i]?.[1]).toMatchObject({
          isAoe: true,
          aoeTargetIndex: i,
          aoeTargetCount: 3,
          aoeSpanPos: farthestPos,
        });
        expect(vfxSpy.mock.calls[i]?.[1]?.multiHitIndex).toBeUndefined();
        expect(vfxSpy.mock.calls[i]?.[1]?.multiHitTotal).toBeUndefined();
      }
      const audioAoeCalls = elemSfxSpy.mock.calls.filter(([params]) => params.isAoe === true);
      expect(audioAoeCalls).toHaveLength(1);
      expect(elemSfxSpy.mock.calls[0]?.[0]?.isAoe).toBe(true);
      expect(elemSfxSpy.mock.calls[1]?.[0]?.isAoe).toBeUndefined();
      expect(elemSfxSpy.mock.calls[2]?.[0]?.isAoe).toBeUndefined();

      // Post-swap on_enter echo_toll where front foe f0 faints and back foe f1 survives:
      // caster a1 measures all targets from post-swap allyFront so back foe f1 wins farthest aoeSpanPos
      vfxSpy.mockClear();
      elemSfxSpy.mockClear();
      const prevSwapBattle = makeThreeFoeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', isActive: true }),
          makeUnit({ instanceId: 'a1', side: 'ally', row: 'back', element: 'earth', isActive: false }),
        ],
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 5, isActive: true }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 60, isActive: false }),
          makeUnit({ instanceId: 'f2', side: 'foe', row: 'back', hp: 80, isActive: false }),
        ],
      });
      const nextSwapBattle = makeThreeFoeBattleView({
        allies: [
          makeUnit({ instanceId: 'a1', side: 'ally', row: 'front', element: 'earth', isActive: true }),
          makeUnit({ instanceId: 'a0', side: 'ally', row: 'back', isActive: false }),
        ],
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 0, isActive: false }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'front', hp: 48, isActive: true }),
          makeUnit({ instanceId: 'f2', side: 'foe', row: 'back', hp: 68, isActive: false }),
        ],
        recentEvents: [
          { id: 'sim_42_0', kind: 'swap', sourceId: 'a1', targetId: 'a0', value: null, effectiveness: null, label: '换阵' },
          { id: 'sim_42_1', kind: 'hit', sourceId: 'a1', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_42_2', kind: 'hit', sourceId: 'a1', targetId: 'f1', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_42_3', kind: 'hit', sourceId: 'a1', targetId: 'f1', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_42_4', kind: 'hit', sourceId: 'a1', targetId: 'f2', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_42_5', kind: 'hit', sourceId: 'a1', targetId: 'f2', value: 6, effectiveness: 'neutral', label: '6' },
        ],
      });
      const swapSim: SimEvent[] = [
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
        { type: 'attack_resolved', actorUid: 'a1', targetUid: 'f0', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a1', targetUid: 'f1', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a1', targetUid: 'f1', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a1', targetUid: 'f2', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a1', targetUid: 'f2', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
      ];
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 42, phase: 'battle', lastEvents: swapSim },
        { ...scene.currentVm, phase: 'battle', battle: nextSwapBattle },
        prevSwapBattle,
      );
      const swapHitCalls = vfxSpy.mock.calls.filter(([ev]) => ev.kind === 'hit');
      expect(swapHitCalls).toHaveLength(5);
      // f2 is in foeBackSlots[1] ({ x: 1156, y: 334 }) — unambiguously farther than fainted front f0
      for (const [, ctx] of swapHitCalls) {
        expect(ctx?.aoeTargetCount).toBe(3);
        expect(ctx?.aoeSpanPos).toEqual(BATTLE_STAGE_SLOTS.foeBackSlots[1]);
      }
      // f0 only got 1 hit (killed on hit 0 -> no multiHit stagger), f1 & f2 got 2 hits (0ms and 45ms)
      expect(swapHitCalls[0]?.[1]?.multiHitTotal).toBeUndefined();
      expect(swapHitCalls[1]?.[1]).toMatchObject({ multiHitIndex: 0, multiHitTotal: 2 });
      expect(swapHitCalls[2]?.[1]).toMatchObject({ delayMs: 45, multiHitIndex: 1, multiHitTotal: 2 });
      expect(swapHitCalls[3]?.[1]).toMatchObject({ multiHitIndex: 0, multiHitTotal: 2 });
      expect(swapHitCalls[4]?.[1]).toMatchObject({ delayMs: 45, multiHitIndex: 1, multiHitTotal: 2 });
      // [R7-3] Even when f0 faints on Hit #0, echo_toll emits EXACTLY 2 wave-coalesced audio calls (0s + 45ms)
      expect(elemSfxSpy).toHaveBeenCalledTimes(2);
      expect(elemSfxSpy.mock.calls[0]?.[0]).toMatchObject({
        element: 'earth',
        isAoe: true,
        multiHitIndex: 0,
        multiHitTotal: 2,
      });
      expect(elemSfxSpy.mock.calls[0]?.[0]?.delaySec).toBeUndefined();
      expect(elemSfxSpy.mock.calls[1]?.[0]).toMatchObject({
        element: 'earth',
        multiHitIndex: 1,
        multiHitTotal: 2,
      });
      expect(elemSfxSpy.mock.calls[1]?.[0]?.isAoe).toBeUndefined();
      expect(elemSfxSpy.mock.calls[1]?.[0]?.delaySec).toBeCloseTo(0.045, 5);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 5. Boss AoE ult skips aoeSpanPos/aoeTargetCount/multiHit & untyped 6-hit rage bursts bypass stagger
  // ---------------------------------------------------------------------------
  it('skips aoeSpanPos/aoeTargetCount/multiHit for Boss AoE ult child hits and preserves 600ms/0.6s untyped 6-hit rage bursts', () => {
    const scene = createBootedScene();
    scene.reducedMotion = false;
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const runBase = makeRunBase(650);

      // (a) Boss ultimate using a catalog AoE+multi-hit skillId ('echo_toll') as ultimateId:
      //     isBossUltChildAudio MUST suppress aoeSpanPos, aoeTargetCount, aoeTargetIndex, multiHitIndex/Total, and child audio!
      const bossBattle = makeThreeFoeBattleView({
        isBoss: true,
        allies: [
          makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', isActive: true }),
          makeUnit({ instanceId: 'a1', side: 'ally', row: 'back', isActive: false }),
        ],
        foes: [
          makeUnit({
            instanceId: 'f0',
            speciesId: 'corrode_abyss',
            name: '渊蚀兽',
            element: 'water',
            side: 'foe',
            row: 'front',
            isActive: true,
            isBoss: true,
          }),
        ],
        recentEvents: [
          { id: 'sim_50_0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 24, effectiveness: 'neutral', label: '24' },
          { id: 'sim_50_1', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 24, effectiveness: 'neutral', label: '24' },
          { id: 'sim_50_2', kind: 'hit', sourceId: 'f0', targetId: 'a1', value: 22, effectiveness: 'neutral', label: '22' },
          { id: 'sim_50_3', kind: 'hit', sourceId: 'f0', targetId: 'a1', value: 22, effectiveness: 'neutral', label: '22' },
        ],
      });
      const bossUltSim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a0', skillId: 'echo_toll', damage: 24, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a0', skillId: 'echo_toll', damage: 24, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a1', skillId: 'echo_toll', damage: 22, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a1', skillId: 'echo_toll', damage: 22, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'f0',
          ultimateId: 'echo_toll',
          element: 'water',
          totalDamage: 92,
          targetsHit: 2,
        },
      ];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 50, phase: 'battle', lastEvents: bossUltSim },
        { ...scene.currentVm, phase: 'battle', battle: bossBattle },
        bossBattle,
      );

      expect(vfxSpy).toHaveBeenCalledTimes(4);
      for (const [, ctx] of vfxSpy.mock.calls) {
        expect(ctx?.aoeSpanPos).toBeUndefined();
        expect(ctx?.aoeTargetCount).toBeUndefined();
        expect(ctx?.aoeTargetIndex).toBeUndefined();
        expect(ctx?.multiHitIndex).toBeUndefined();
        expect(ctx?.multiHitTotal).toBeUndefined();
        expect(ctx?.delayMs).toBeUndefined();
      }
      // Only the boss_ultimate_unleashed hero SFX fires (not the 4 child hits)
      expect(elemSfxSpy).toHaveBeenCalledTimes(1);
      expect(elemSfxSpy.mock.calls[0]?.[0]).toMatchObject({ element: 'water', tier: 'ultimate' });

      // (b) Untyped 6-hit enraged burst after failed pact bypasses multi-hit staggering (stays pinned at 600ms / 0.6s)
      vfxSpy.mockClear();
      elemSfxSpy.mockClear();
      const rageHits: BattleEventView[] = Array.from({ length: 6 }, (_, idx) => ({
        id: `rage_hit_${idx}`,
        kind: 'hit',
        sourceId: 'f0',
        targetId: 'a0',
        value: 10,
        effectiveness: 'neutral',
        label: '10',
      }));
      const rageBattle = makeThreeFoeBattleView({
        recentEvents: [
          { id: 'r_ba', kind: 'bind_attempt', sourceId: null, targetId: 'f0', value: 30, effectiveness: null, label: '结契' },
          { id: 'r_bf', kind: 'bind_fail_rage', sourceId: null, targetId: null, value: 30, effectiveness: null, label: '结契失败 · 激怒' },
          ...rageHits,
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 51, phase: 'battle', lastEvents: [] },
        { ...scene.currentVm, phase: 'battle', battle: rageBattle },
        rageBattle,
      );

      const rageVfxHits = vfxSpy.mock.calls.filter(([ev]) => ev.kind === 'hit');
      expect(rageVfxHits).toHaveLength(6);
      for (const [, ctx] of rageVfxHits) {
        expect(ctx?.delayMs).toBe(600);
        expect(ctx?.multiHitIndex).toBeUndefined();
        expect(ctx?.multiHitTotal).toBeUndefined();
      }
      expect(elemSfxSpy).toHaveBeenCalledTimes(6);
      for (const [params] of elemSfxSpy.mock.calls) {
        expect(params.delaySec).toBeCloseTo(0.6, 5);
        expect(params.multiHitIndex).toBeUndefined();
        expect(params.multiHitTotal).toBeUndefined();
      }
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 6. Secret room audio & relicToast wiring (strict secretRoomMode opt-in)
  // ---------------------------------------------------------------------------
  it('wires secret_room_revealed and secret_room_claimed (unlock-chime+relicToast / heal / ui-click confirm) strictly under secretRoomMode', () => {
    const scene = createBootedScene();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const runBase: RunState = { ...makeRunBase(660), secretRoomMode: true };
      const exploreVm: UiViewModel = { ...scene.currentVm, phase: 'explore', battle: null };

      // (a) secret_room_revealed -> earth fracture SFX under secretRoomMode (strictly suppressed when secretRoomMode is off)
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          secretRoomMode: false,
          tick: 59,
          phase: 'explore',
          lastEvents: [
            {
              type: 'secret_room_revealed',
              secretRoomId: 'sec_off',
              kind: 'relic_cache',
              crackedWallPos: { x: 4, y: 3 },
              pos: { x: 5, y: 3 },
            },
          ],
        },
        exploreVm,
        null,
      );
      expect(cueSpy).not.toHaveBeenCalled();

      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 60,
          phase: 'explore',
          lastEvents: [
            {
              type: 'secret_room_revealed',
              secretRoomId: 'sec_1',
              kind: 'relic_cache',
              crackedWallPos: { x: 4, y: 3 },
              pos: { x: 5, y: 3 },
            },
          ],
        },
        exploreVm,
        null,
      );
      expect(cueSpy).toHaveBeenCalledWith('shield-break', { element: 'earth' });

      // (b) secret_room_claimed with relicId -> unlock-chime + relicToast populated
      cueSpy.mockClear();
      const firstRelic = CONTENT_PACK.relics[0]!;
      const prevNoRelic: RunState = { ...runBase, phase: 'explore', relics: [] };
      const nextRelicState: RunState = {
        ...runBase,
        tick: 61,
        phase: 'explore',
        relics: [
          {
            id: firstRelic.id,
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          },
        ],
        lastEvents: [
          {
            type: 'secret_room_claimed',
            secretRoomId: 'sec_1',
            kind: 'relic_cache',
            pos: { x: 5, y: 3 },
            relicId: firstRelic.id,
          },
        ],
      };
      scene.updatePresentationState({ type: 'interact' }, prevNoRelic, nextRelicState, null);
      scene.triggerFeedbackForStep(nextRelicState, exploreVm, null);
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
      expect(scene.relicToast).not.toBeNull();
      expect(scene.relicToast?.id).toBe(firstRelic.id);
      expect(scene.relicToast?.name).toBe(firstRelic.name);
      expect(scene.relicToast?.totalRelics).toBe(1);

      // (c) secret_room_claimed with healAmount > 0 -> heal (no new relicToast)
      cueSpy.mockClear();
      scene.relicToast = null;
      const healClaimState: RunState = {
        ...runBase,
        tick: 62,
        phase: 'explore',
        relics: [],
        lastEvents: [
          {
            type: 'secret_room_claimed',
            secretRoomId: 'sec_2',
            kind: 'shrine_alcove',
            pos: { x: 6, y: 3 },
            healAmount: 24,
          },
        ],
      };
      scene.updatePresentationState({ type: 'interact' }, prevNoRelic, healClaimState, null);
      scene.triggerFeedbackForStep(healClaimState, exploreVm, null);
      expect(cueSpy).toHaveBeenCalledWith('heal');
      expect(scene.relicToast).toBeNull();

      // (d) secret_room_claimed with lore_vault (no relicId, no healAmount) -> ui-click confirm
      cueSpy.mockClear();
      const loreClaimState: RunState = {
        ...runBase,
        tick: 63,
        phase: 'explore',
        relics: [],
        lastEvents: [
          {
            type: 'secret_room_claimed',
            secretRoomId: 'sec_3',
            kind: 'lore_vault',
            pos: { x: 7, y: 3 },
            hostilityDelta: -8,
          },
        ],
      };
      scene.triggerFeedbackForStep(loreClaimState, exploreVm, null);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });

      // (e) secret_room_claimed with healAmount === 0 -> ui-click confirm
      cueSpy.mockClear();
      const zeroHealClaimState: RunState = {
        ...runBase,
        tick: 64,
        phase: 'explore',
        relics: [],
        lastEvents: [
          {
            type: 'secret_room_claimed',
            secretRoomId: 'sec_4',
            kind: 'shrine_alcove',
            pos: { x: 8, y: 3 },
            healAmount: 0,
          },
        ],
      };
      scene.triggerFeedbackForStep(zeroHealClaimState, exploreVm, null);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 7. Zero-GC scratch cleanup via clearFeedbackScratch() & teardownResources()
  // ---------------------------------------------------------------------------
  it('clears all multi-hit/AoE scratch maps & scratchAoeAudioEmittedKeys in clearFeedbackScratch(), triggerFeedbackForStep finally, and teardownResources()', () => {
    const scene = createBootedScene();
    try {
      expect(scene.scratchMultiHitCountByKey).toBeInstanceOf(Map);
      expect(scene.scratchMultiHitSeenByKey).toBeInstanceOf(Map);
      expect(scene.scratchPreMultiHitSeenByKey).toBeInstanceOf(Map);
      expect(scene.scratchAoeWaveBestIdxByKey).toBeInstanceOf(Map);
      expect(scene.scratchAoeWaveBestRankByKey).toBeInstanceOf(Map);
      expect(scene.scratchAoeTargetCountByKey).toBeInstanceOf(Map);
      expect(scene.scratchAoeTargetIdxByKey).toBeInstanceOf(Map);
      expect(scene.scratchAoeFarthestPosByKey).toBeInstanceOf(Map);
      expect(scene.scratchAoeFarthestDistSqByKey).toBeInstanceOf(Map);
      expect(scene.scratchAoeAudioEmittedKeys).toBeInstanceOf(Set);
      expect(scene.scratchFoeUids).toBeInstanceOf(Set);

      const seedAllScratch = (): void => {
        scene.scratchMultiHitCountByKey.set('k', 3);
        scene.scratchMultiHitSeenByKey.set('k', 2);
        scene.scratchPreMultiHitSeenByKey.set('k', 2);
        scene.scratchAoeWaveBestIdxByKey.set('0|a0|echo_toll|0', 1);
        scene.scratchAoeWaveBestRankByKey.set('0|a0|echo_toll|0', 6);
        scene.scratchAoeTargetCountByKey.set('k', 3);
        scene.scratchAoeTargetIdxByKey.set('k|f0', 0);
        scene.scratchAoeFarthestPosByKey.set('k', BATTLE_STAGE_SLOTS.foeBackSlots[1]);
        scene.scratchAoeFarthestDistSqByKey.set('k', 527560);
        scene.scratchAoeAudioEmittedKeys.add('0|a0|ember_pyre');
        scene.scratchFoeUids.add('f0');
      };

      const assertAllScratchEmpty = (): void => {
        expect(scene.scratchMultiHitCountByKey.size).toBe(0);
        expect(scene.scratchMultiHitSeenByKey.size).toBe(0);
        expect(scene.scratchPreMultiHitSeenByKey.size).toBe(0);
        expect(scene.scratchAoeWaveBestIdxByKey.size).toBe(0);
        expect(scene.scratchAoeWaveBestRankByKey.size).toBe(0);
        expect(scene.scratchAoeTargetCountByKey.size).toBe(0);
        expect(scene.scratchAoeTargetIdxByKey.size).toBe(0);
        expect(scene.scratchAoeFarthestPosByKey.size).toBe(0);
        expect(scene.scratchAoeFarthestDistSqByKey.size).toBe(0);
        expect(scene.scratchAoeAudioEmittedKeys.size).toBe(0);
        expect(scene.scratchFoeUids.size).toBe(0);
      };

      // clearFeedbackScratch empties all scratch maps/sets
      seedAllScratch();
      scene.clearFeedbackScratch();
      assertAllScratchEmpty();

      // teardownResources empties all scratch maps/sets
      seedAllScratch();
      scene.teardownResources(false);
      assertAllScratchEmpty();

      // triggerFeedbackForStep finally block empties all scratch maps/sets even if vfx.trigger throws mid-step
      const runBase = makeRunBase(670);
      const battle = makeThreeFoeBattleView({
        recentEvents: [
          { id: 'sim_70_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_70_1', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 6, effectiveness: 'neutral', label: '6' },
        ],
      });
      const simEvents: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
      ];
      vi.spyOn(scene.vfx, 'trigger').mockImplementation(() => {
        throw new Error('injected-vfx-failure');
      });
      expect(() =>
        scene.triggerFeedbackForStep(
          { ...runBase, tick: 70, phase: 'battle', lastEvents: simEvents },
          { ...scene.currentVm, phase: 'battle', battle },
          battle,
        ),
      ).toThrow('injected-vfx-failure');
      assertAllScratchEmpty();
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 8. [P1] Multi-hit beat overrun floor, Beat-3 shield_break sync & same-beat on_break passive ordering
  // ---------------------------------------------------------------------------
  it('[P1] prevents Beat-2->Beat-3 & Beat-0 6-hit->Beat-1 chronological inversion, aligns Beat-3 shield_break, and floors same-beat on_break passive', () => {
    const scene = createBootedScene();
    scene.reducedMotion = false;
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const battleAudioSpy = vi.spyOn(scene.audio, 'playBattleEvent');
      const runBase = makeRunBase(680);

      // (a) Beat-2 3-hit echo_flute (400 / 445 / 490ms) -> Beat-3 hit (>= 535ms) + Beat-3 shield_break (exact 535ms)
      const beat2To3Battle = makeThreeFoeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', isActive: true }),
          makeUnit({ instanceId: 'a1', side: 'ally', row: 'back', element: 'fire', isActive: false }),
        ],
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 80, shield: 10, isActive: true }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 80, shield: 0, isActive: false }),
        ],
        recentEvents: [
          // Beat 0: a0 single hit -> 0ms
          { id: 'sim_80_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 8, effectiveness: 'neutral', label: '8' },
          // Beat 1: f0 counter -> 200ms
          { id: 'sim_80_1', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 7, effectiveness: 'neutral', label: '7' },
          // Beat 2: a0 3-hit echo_flute on f0 -> 400 / 445 / 490ms
          { id: 'sim_80_2', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_80_3', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_80_4', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
          // Beat 3: a1 follow-up breaks f0's shield -> MUST fire at 535ms (NOT 420ms!), shield_break MUST match 535ms (NOT 490ms!)
          { id: 'sim_80_5', kind: 'hit', sourceId: 'a1', targetId: 'f0', value: 12, effectiveness: 'neutral', label: '12' },
          { id: 'sim_80_6', kind: 'shield_break', sourceId: 'a1', targetId: 'f0', value: null, effectiveness: null, label: '破盾' },
        ],
      });
      const beat2To3Sim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'uni_stone_step', damage: 8, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a0', skillId: 'uni_stone_step', damage: 7, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 3 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 3 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 2 },
        { type: 'attack_resolved', actorUid: 'a1', targetUid: 'f0', skillId: 'uni_stone_step', damage: 12, relation: 'neutral', isCrit: false, blockedByShield: 2 },
        { type: 'shield_broken', targetUid: 'f0' },
      ];
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 80, phase: 'battle', lastEvents: beat2To3Sim },
        { ...scene.currentVm, phase: 'battle', battle: beat2To3Battle },
        beat2To3Battle,
      );

      expect(vfxSpy).toHaveBeenCalledTimes(7);
      expect(vfxSpy.mock.calls[0]?.[1]?.delayMs).toBeUndefined(); // Beat 0: 0ms
      expect(vfxSpy.mock.calls[1]?.[1]?.delayMs).toBe(200); // Beat 1: 200ms
      expect(vfxSpy.mock.calls[2]?.[1]?.delayMs).toBe(400); // Beat 2 hit 0: 400ms
      expect(vfxSpy.mock.calls[3]?.[1]?.delayMs).toBe(445); // Beat 2 hit 1: 445ms
      expect(vfxSpy.mock.calls[4]?.[1]?.delayMs).toBe(490); // Beat 2 hit 2: 490ms
      const beat3HitDelayMs = vfxSpy.mock.calls[5]?.[1]?.delayMs ?? 0;
      const beat3BreakDelayMs = vfxSpy.mock.calls[6]?.[1]?.delayMs ?? 0;
      expect(beat3HitDelayMs).toBeGreaterThanOrEqual(535);
      expect(beat3HitDelayMs).toBe(535);
      expect(beat3BreakDelayMs).toBe(beat3HitDelayMs);

      // Audio delays strictly match VFX and stay <= 0.85s
      expect(elemSfxSpy.mock.calls[5]?.[0]?.delaySec).toBeCloseTo(0.535, 5);
      expect(elemSfxSpy.mock.calls[5]?.[0]?.delaySec ?? 0).toBeLessThanOrEqual(0.85);
      const beat3BreakAudio = battleAudioSpy.mock.calls.find(([ev]) => ev.kind === 'shield_break');
      expect(beat3BreakAudio?.[2]).toBeCloseTo(0.535, 5);

      // Single-hit locked timings (0 / 200 / 400 / 420ms) remain untouched when no multi-hit stagger occurred
      vfxSpy.mockClear();
      elemSfxSpy.mockClear();
      const singleBeatsBattle = makeThreeFoeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', isActive: true }),
          makeUnit({ instanceId: 'a1', side: 'ally', row: 'back', isActive: false }),
        ],
        recentEvents: [
          { id: 'sim_81_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 8, effectiveness: 'neutral', label: '8' },
          { id: 'sim_81_1', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 7, effectiveness: 'neutral', label: '7' },
          { id: 'sim_81_2', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 8, effectiveness: 'neutral', label: '8' },
          { id: 'sim_81_3', kind: 'hit', sourceId: 'a1', targetId: 'f0', value: 9, effectiveness: 'neutral', label: '9' },
        ],
      });
      const singleBeatsSim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'uni_stone_step', damage: 8, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a0', skillId: 'uni_stone_step', damage: 7, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'uni_stone_step', damage: 8, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a1', targetUid: 'f0', skillId: 'uni_stone_step', damage: 9, relation: 'neutral', isCrit: false, blockedByShield: 0 },
      ];
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 81, phase: 'battle', lastEvents: singleBeatsSim },
        { ...scene.currentVm, phase: 'battle', battle: singleBeatsBattle },
        singleBeatsBattle,
      );
      expect(vfxSpy.mock.calls[0]?.[1]?.delayMs).toBeUndefined();
      expect(vfxSpy.mock.calls[1]?.[1]?.delayMs).toBe(200);
      expect(vfxSpy.mock.calls[2]?.[1]?.delayMs).toBe(400);
      expect(vfxSpy.mock.calls[3]?.[1]?.delayMs).toBe(420);

      // (b) Beat-0 6-hit (0..225ms) -> Beat-1 (>= 270ms, zero Beat-0/Beat-1 collision)
      vfxSpy.mockClear();
      elemSfxSpy.mockClear();
      const beat0SixHitRecent: BattleEventView[] = [
        ...Array.from({ length: 6 }, (_, i) => ({
          id: `sim_82_${i}`,
          kind: 'hit' as const,
          sourceId: 'a0',
          targetId: 'f0',
          value: 5,
          effectiveness: 'neutral' as const,
          label: '5',
        })),
        { id: 'sim_82_6', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 11, effectiveness: 'neutral', label: '11' },
      ];
      const beat0SixHitSim: SimEvent[] = [
        ...Array.from({ length: 6 }, () => ({
          type: 'attack_resolved' as const,
          actorUid: 'a0',
          targetUid: 'f0',
          skillId: 'echo_flute',
          damage: 5,
          relation: 'neutral' as const,
          isCrit: false,
          blockedByShield: 0,
        })),
        { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a0', skillId: 'uni_stone_step', damage: 11, relation: 'neutral', isCrit: false, blockedByShield: 0 },
      ];
      const beat0SixHitBattle = makeThreeFoeBattleView({ recentEvents: beat0SixHitRecent });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 82, phase: 'battle', lastEvents: beat0SixHitSim },
        { ...scene.currentVm, phase: 'battle', battle: beat0SixHitBattle },
        beat0SixHitBattle,
      );
      expect(vfxSpy).toHaveBeenCalledTimes(7);
      expect(vfxSpy.mock.calls[5]?.[1]?.delayMs).toBe(225);
      expect(vfxSpy.mock.calls[6]?.[1]?.delayMs).toBeGreaterThanOrEqual(270);
      expect(vfxSpy.mock.calls[6]?.[1]?.delayMs).toBe(270);
      expect(elemSfxSpy.mock.calls[6]?.[0]?.delaySec).toBeCloseTo(0.27, 5);

      // (c) Same-beat on_break passive from same actor after hit #1 (45ms) delays to >= 45ms (never 0ms),
      //     while hit #2 of echo_flute still lands at 90ms
      vfxSpy.mockClear();
      elemSfxSpy.mockClear();
      battleAudioSpy.mockClear();
      const onBreakPassiveBattle = makeThreeFoeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 80, shield: 10, isActive: true }),
        ],
        recentEvents: [
          { id: 'sim_83_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 0, effectiveness: 'neutral', label: '0' },
          { id: 'sim_83_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 3, effectiveness: 'neutral', label: '3' },
          { id: 'sim_83_2', kind: 'shield_break', sourceId: 'a0', targetId: 'f0', value: null, effectiveness: null, label: '破盾' },
          // Same-actor on_break passive with different skillId right after hit #1!
          { id: 'sim_83_3', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 14, effectiveness: 'advantage', label: '14' },
          // Remaining hit #2 of echo_flute
          { id: 'sim_83_4', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 9, effectiveness: 'neutral', label: '9' },
        ],
      });
      const onBreakPassiveSim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 0, relation: 'neutral', isCrit: false, blockedByShield: 5 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 3, relation: 'neutral', isCrit: false, blockedByShield: 5 },
        { type: 'shield_broken', targetUid: 'f0' },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'uni_stone_step', damage: 14, relation: 'advantage', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 9, relation: 'neutral', isCrit: false, blockedByShield: 0 },
      ];
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 83, phase: 'battle', lastEvents: onBreakPassiveSim },
        { ...scene.currentVm, phase: 'battle', battle: onBreakPassiveBattle },
        onBreakPassiveBattle,
      );
      expect(vfxSpy).toHaveBeenCalledTimes(5);
      expect(vfxSpy.mock.calls[0]?.[1]?.delayMs).toBeUndefined(); // hit #0: 0ms
      expect(vfxSpy.mock.calls[1]?.[1]?.delayMs).toBe(45); // hit #1: 45ms
      expect(vfxSpy.mock.calls[2]?.[1]?.delayMs).toBe(45); // shield_break: 45ms
      expect(vfxSpy.mock.calls[3]?.[1]?.delayMs).toBeGreaterThanOrEqual(45); // on_break passive: >= 45ms (NEVER 0ms!)
      expect(vfxSpy.mock.calls[3]?.[1]?.delayMs).toBe(45);
      expect(vfxSpy.mock.calls[4]?.[1]?.delayMs).toBe(90); // hit #2: 90ms
      expect(elemSfxSpy.mock.calls[2]?.[0]?.delaySec).toBeCloseTo(0.045, 5); // passive SFX aligned at 45ms
      expect(elemSfxSpy.mock.calls[3]?.[0]?.delaySec).toBeCloseTo(0.09, 5); // hit #2 SFX aligned at 90ms
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 9. [P2] Compound AoE+Detonate (ember_pyre) single audio AoE sweep + 1-target AoE semantics
  // ---------------------------------------------------------------------------
  it('[P2] emits audio isAoe strictly once on compound AoE+Detonate ember_pyre and omits multi-target VFX span on 1-target AoE', () => {
    const scene = createBootedScene();
    scene.reducedMotion = false;
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const runBase = makeRunBase(690);

      // (a) Compound AoE+Detonate (ember_pyre) across 3 enemies: direct hit + detonate hit per enemy
      const targets = ['f0', 'f1', 'f2'] as const;
      const pyreRecent: BattleEventView[] = [];
      const pyreSim: SimEvent[] = [];
      let simIdx = 0;
      for (const tid of targets) {
        // Direct damage
        pyreRecent.push({
          id: `sim_90_${simIdx}`,
          kind: 'hit',
          sourceId: 'a0',
          targetId: tid,
          value: 14,
          effectiveness: 'neutral',
          label: '14',
        });
        pyreSim.push({
          type: 'attack_resolved',
          actorUid: 'a0',
          targetUid: tid,
          skillId: 'ember_pyre',
          damage: 14,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        });
        simIdx += 1;
        // Detonate damage on same target & skillId
        pyreRecent.push({
          id: `sim_90_${simIdx}`,
          kind: 'crit',
          sourceId: 'a0',
          targetId: tid,
          value: 27,
          effectiveness: 'advantage',
          label: '27!',
        });
        pyreSim.push({
          type: 'attack_resolved',
          actorUid: 'a0',
          targetUid: tid,
          skillId: 'ember_pyre',
          damage: 27,
          relation: 'advantage',
          isCrit: true,
          blockedByShield: 0,
        });
        simIdx += 1;
      }
      const pyreBattle = makeThreeFoeBattleView({ recentEvents: pyreRecent });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 90, phase: 'battle', lastEvents: pyreSim },
        { ...scene.currentVm, phase: 'battle', battle: pyreBattle },
        pyreBattle,
      );

      expect(vfxSpy).toHaveBeenCalledTimes(6);
      expect(elemSfxSpy).toHaveBeenCalledTimes(6);
      const pyreAudioAoeCalls = elemSfxSpy.mock.calls.filter(([params]) => params.isAoe === true);
      expect(pyreAudioAoeCalls).toHaveLength(1);
      expect(elemSfxSpy.mock.calls[0]?.[0]?.isAoe).toBe(true);
      for (let i = 1; i < 6; i += 1) {
        expect(elemSfxSpy.mock.calls[i]?.[0]?.isAoe).toBeUndefined();
      }

      // (b) 1-target AoE (single living enemy f0): omits aoeTargetIndex/aoeTargetCount/aoeSpanPos from VFX,
      //     while keeping isAoe: true strictly once on audio!
      vfxSpy.mockClear();
      elemSfxSpy.mockClear();
      const singleFoeAoeBattle = makeThreeFoeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 60, isActive: true }),
        ],
        recentEvents: [
          { id: 'sim_91_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 14, effectiveness: 'neutral', label: '14' },
          { id: 'sim_91_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 27, effectiveness: 'neutral', label: '27' },
        ],
      });
      const singleFoeAoeSim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'ember_pyre', damage: 14, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'ember_pyre', damage: 27, relation: 'neutral', isCrit: false, blockedByShield: 0 },
      ];
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 91, phase: 'battle', lastEvents: singleFoeAoeSim },
        { ...scene.currentVm, phase: 'battle', battle: singleFoeAoeBattle },
        singleFoeAoeBattle,
      );

      expect(vfxSpy).toHaveBeenCalledTimes(2);
      for (const [, ctx] of vfxSpy.mock.calls) {
        expect(ctx?.isAoe).toBe(true);
        expect(ctx?.aoeTargetIndex).toBeUndefined();
        expect(ctx?.aoeTargetCount).toBeUndefined();
        expect(ctx?.aoeSpanPos).toBeUndefined();
      }
      expect(elemSfxSpy).toHaveBeenCalledTimes(2);
      expect(elemSfxSpy.mock.calls[0]?.[0]?.isAoe).toBe(true);
      expect(elemSfxSpy.mock.calls[1]?.[0]?.isAoe).toBeUndefined();
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 10. [P2] 2-foe post-swap on_enter AoE KOing front foe f0 preserves allyFront source & foeBackSlots[0] aoeSpanPos
  // ---------------------------------------------------------------------------
  it('[P2] preserves post-swap allyFront caster sourcePos and foeBackSlots[0] aoeSpanPos when 2-foe on_enter AoE KOs front foe f0', () => {
    const scene = createBootedScene();
    scene.reducedMotion = false;
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const runBase = makeRunBase(700);

      const prevTwoFoeSwap = makeThreeFoeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', isActive: true }),
          makeUnit({ instanceId: 'a1', side: 'ally', row: 'back', element: 'earth', isActive: false }),
        ],
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 5, isActive: true }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 60, isActive: false }),
        ],
      });
      const nextTwoFoeSwap = makeThreeFoeBattleView({
        allies: [
          makeUnit({ instanceId: 'a1', side: 'ally', row: 'front', element: 'earth', isActive: true }),
          makeUnit({ instanceId: 'a0', side: 'ally', row: 'back', isActive: false }),
        ],
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 0, isActive: false }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'front', hp: 48, isActive: true }),
        ],
        recentEvents: [
          { id: 'sim_100_0', kind: 'swap', sourceId: 'a0', targetId: 'a1', value: 1, effectiveness: null, label: '换阵' },
          { id: 'sim_100_1', kind: 'hit', sourceId: 'a1', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_100_2', kind: 'hit', sourceId: 'a1', targetId: 'f1', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_100_3', kind: 'hit', sourceId: 'a1', targetId: 'f1', value: 6, effectiveness: 'neutral', label: '6' },
        ],
      });
      const twoFoeSwapSim: SimEvent[] = [
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
        { type: 'attack_resolved', actorUid: 'a1', targetUid: 'f0', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a1', targetUid: 'f1', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a1', targetUid: 'f1', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
      ];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 100, phase: 'battle', lastEvents: twoFoeSwapSim },
        { ...scene.currentVm, phase: 'battle', battle: nextTwoFoeSwap },
        prevTwoFoeSwap,
      );

      const hitCalls = vfxSpy.mock.calls.filter(([ev]) => ev.kind === 'hit');
      expect(hitCalls).toHaveLength(3);

      // Caster a1 MUST launch from post-swap allyFront on EVERY hit (including lethal hit on fainted f0!)
      for (const [, ctx] of hitCalls) {
        expect(ctx?.sourcePos).toEqual(BATTLE_STAGE_SLOTS.allyFront);
        expect(ctx?.aoeTargetCount).toBe(2);
        // aoeSpanPos MUST preserve f1's pre-promotion foeBackSlots[0], NOT collapse onto foeFront!
        expect(ctx?.aoeSpanPos).toEqual(BATTLE_STAGE_SLOTS.foeBackSlots[0]);
      }
      // f0 resolves to foeFront, f1 resolves to foeBackSlots[0] (pre-promotion battle slots)
      expect(hitCalls[0]?.[1]?.targetPos).toEqual(BATTLE_STAGE_SLOTS.foeFront);
      expect(hitCalls[1]?.[1]?.targetPos).toEqual(BATTLE_STAGE_SLOTS.foeBackSlots[0]);
      expect(hitCalls[2]?.[1]?.targetPos).toEqual(BATTLE_STAGE_SLOTS.foeBackSlots[0]);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 11. [R7-1][P1] OS reducedStimulus collapses 45ms (22Hz) multi-hit stagger to 0ms & secret_room_claimed unknown relicId fallback + muted no-op
  // ---------------------------------------------------------------------------
  it('[R7-1][P1] collapses 45ms (22Hz) multi-hit stagger to 0ms under OS reducedStimulus and handles unknown secret_room_claimed relicId fallback + muted audio no-op', () => {
    const scene = createBootedScene({ osReducedMotion: true });
    try {
      // OS prefers-reduced-motion defaults to reducedMotion: false + reducedStimulus: true
      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(true);

      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const runBase = makeRunBase(710);

      // (a) OS reducedStimulus collapses ALL 3 echo_flute hits to delayMs === 0 and audioDelaySec === 0 (zero 22Hz stagger leak!)
      const battle = makeThreeFoeBattleView({
        recentEvents: [
          { id: 'sim_110_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 9, effectiveness: 'neutral', label: '9' },
          { id: 'sim_110_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 9, effectiveness: 'neutral', label: '9' },
          { id: 'sim_110_2', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 9, effectiveness: 'neutral', label: '9' },
        ],
      });
      const simEvents: SimEvent[] = [0, 1, 2].map(() => ({
        type: 'attack_resolved',
        actorUid: 'a0',
        targetUid: 'f0',
        skillId: 'echo_flute',
        damage: 9,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      }));
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 110, phase: 'battle', lastEvents: simEvents },
        { ...scene.currentVm, phase: 'battle', battle },
        battle,
      );

      expect(vfxSpy).toHaveBeenCalledTimes(3);
      expect(elemSfxSpy).toHaveBeenCalledTimes(3);
      for (let i = 0; i < 3; i += 1) {
        expect(vfxSpy.mock.calls[i]?.[1]?.delayMs ?? 0).toBe(0);
        expect(vfxSpy.mock.calls[i]?.[1]).toMatchObject({
          multiHitIndex: i,
          multiHitTotal: 3,
        });
        expect(elemSfxSpy.mock.calls[i]?.[0]?.delaySec ?? 0).toBe(0);
        expect(elemSfxSpy.mock.calls[i]?.[0]).toMatchObject({
          element: 'wood',
          multiHitIndex: i,
          multiHitTotal: 3,
        });
      }

      // Beat-0 6-hit echo_flute -> Beat-1 foe counter under OS reducedStimulus: all 6 hits collapse to 0ms and Beat-1 stays at 200ms
      vfxSpy.mockClear();
      elemSfxSpy.mockClear();
      const beat0SixCalmBattle = makeThreeFoeBattleView({
        recentEvents: [
          ...Array.from({ length: 6 }, (_, i) => ({
            id: `sim_110b_${i}`,
            kind: 'hit' as const,
            sourceId: 'a0',
            targetId: 'f0',
            value: 5,
            effectiveness: 'neutral' as const,
            label: '5',
          })),
          { id: 'sim_110b_6', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 10, effectiveness: 'neutral', label: '10' },
        ],
      });
      const beat0SixCalmSim: SimEvent[] = [
        ...Array.from({ length: 6 }, () => ({
          type: 'attack_resolved' as const,
          actorUid: 'a0',
          targetUid: 'f0',
          skillId: 'echo_flute',
          damage: 5,
          relation: 'neutral' as const,
          isCrit: false,
          blockedByShield: 0,
        })),
        { type: 'attack_resolved', actorUid: 'f0', targetUid: 'a0', skillId: 'uni_stone_step', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 0 },
      ];
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 110, phase: 'battle', lastEvents: beat0SixCalmSim },
        { ...scene.currentVm, phase: 'battle', battle: beat0SixCalmBattle },
        beat0SixCalmBattle,
      );
      expect(vfxSpy).toHaveBeenCalledTimes(7);
      for (let i = 0; i < 6; i += 1) {
        expect(vfxSpy.mock.calls[i]?.[1]?.delayMs ?? 0).toBe(0);
        expect(elemSfxSpy.mock.calls[i]?.[0]?.delaySec ?? 0).toBe(0);
      }
      expect(vfxSpy.mock.calls[6]?.[1]?.delayMs).toBe(200);
      expect(elemSfxSpy.mock.calls[6]?.[0]?.delaySec).toBeCloseTo(0.2, 5);

      // (b) secret_room_claimed with unknown relicId falls back safely without crashing & plays unlock-chime
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const exploreVm: UiViewModel = { ...scene.currentVm, phase: 'explore', battle: null };
      const secretRunBase: RunState = { ...runBase, secretRoomMode: true };
      const prevNoRelic: RunState = { ...secretRunBase, phase: 'explore', relics: [] };
      const unknownRelicId = 'unknown_secret_relic_999';
      const unknownRelicState: RunState = {
        ...secretRunBase,
        tick: 111,
        phase: 'explore',
        relics: [
          {
            id: unknownRelicId,
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          },
        ],
        lastEvents: [
          {
            type: 'secret_room_claimed',
            secretRoomId: 'sec_unknown',
            kind: 'relic_cache',
            pos: { x: 4, y: 4 },
            relicId: unknownRelicId,
          },
        ],
      };
      scene.updatePresentationState({ type: 'interact' }, prevNoRelic, unknownRelicState, null);
      scene.triggerFeedbackForStep(unknownRelicState, exploreVm, null);
      expect(scene.relicToast).toEqual({
        id: unknownRelicId,
        name: unknownRelicId,
        category: 'combat',
        upside: '遗物增益生效中',
        downside: '无额外代价',
        totalRelics: 1,
      });
      expect(scene.relicToastRemainingSec).toBe(5);
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');

      // (c) Muted audio strictly suppresses secret_room_revealed & secret_room_claimed cues (0 cue calls)
      cueSpy.mockClear();
      scene.audio.setMuted(true);
      expect(scene.audio.isMuted()).toBe(true);
      scene.triggerFeedbackForStep(
        {
          ...secretRunBase,
          tick: 112,
          phase: 'explore',
          lastEvents: [
            {
              type: 'secret_room_revealed',
              secretRoomId: 'sec_muted',
              kind: 'relic_cache',
              crackedWallPos: { x: 3, y: 3 },
              pos: { x: 4, y: 3 },
            },
            {
              type: 'secret_room_claimed',
              secretRoomId: 'sec_muted',
              kind: 'relic_cache',
              pos: { x: 4, y: 3 },
              relicId: unknownRelicId,
            },
          ],
        },
        exploreVm,
        null,
      );
      expect(cueSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 12. [R7-3][P1] Multi-hit AoE (echo_toll) wave-coalesced audio + crit/advantage promotion
  // ---------------------------------------------------------------------------
  it('[R7-3][P1] coalesces echo_toll audio to 1 voice per wave (2 total), promotes target-1 crit with isAoe:true onto Hit #0, and preserves Hit #1 when f0 faints on Hit #0', () => {
    const scene = createBootedScene();
    scene.reducedMotion = false;
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const runBase = makeRunBase(720);

      // (a) 3-survivor echo_toll where target-1 (f1) crits on Hit #0:
      //     VFX fires all 6 hits; audio fires EXACTLY 2 voices total, promoting f1's crit + isAoe:true onto Hit #0!
      const critBattle = makeThreeFoeBattleView({
        recentEvents: [
          { id: 'sim_120_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_120_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_120_2', kind: 'crit', sourceId: 'a0', targetId: 'f1', value: 11, effectiveness: 'neutral', label: '11!' },
          { id: 'sim_120_3', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_120_4', kind: 'hit', sourceId: 'a0', targetId: 'f2', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_120_5', kind: 'hit', sourceId: 'a0', targetId: 'f2', value: 6, effectiveness: 'neutral', label: '6' },
        ],
      });
      const critSim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 11, relation: 'neutral', isCrit: true, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f2', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f2', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
      ];
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 120, phase: 'battle', lastEvents: critSim },
        { ...scene.currentVm, phase: 'battle', battle: critBattle },
        critBattle,
      );

      expect(vfxSpy).toHaveBeenCalledTimes(6);
      expect(elemSfxSpy).toHaveBeenCalledTimes(2);
      const critWave0 = elemSfxSpy.mock.calls.find(([p]) => p.multiHitIndex === 0)?.[0];
      const critWave1 = elemSfxSpy.mock.calls.find(([p]) => p.multiHitIndex === 1)?.[0];
      expect(critWave0).toMatchObject({
        element: 'earth',
        isCrit: true,
        isAoe: true,
        multiHitIndex: 0,
        multiHitTotal: 2,
      });
      expect(critWave0?.delaySec).toBeUndefined();
      expect(critWave1).toMatchObject({
        element: 'earth',
        isCrit: false,
        multiHitIndex: 1,
        multiHitTotal: 2,
      });
      expect(critWave1?.isAoe).toBeUndefined();
      expect(critWave1?.delaySec).toBeCloseTo(0.045, 5);

      // (b) f0 faints on Hit #0 (neutral) while f1 crits Hit #0 and f2 has advantage on Hit #1:
      //     VFX fires all 5 hits (f0 keeps multiHitTotal undefined); audio fires EXACTLY 2 voices total,
      //     promoting f1's crit + isAoe:true onto Hit #0 and f2's advantage onto Hit #1!
      vfxSpy.mockClear();
      elemSfxSpy.mockClear();
      const faintPromoPrev = makeThreeFoeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 5, isActive: true }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 60, isActive: false }),
          makeUnit({ instanceId: 'f2', side: 'foe', row: 'back', hp: 80, isActive: false }),
        ],
      });
      const faintPromoNext = makeThreeFoeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 0, isActive: false }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'front', hp: 43, isActive: true }),
          makeUnit({ instanceId: 'f2', side: 'foe', row: 'back', hp: 66, isActive: false }),
        ],
        recentEvents: [
          { id: 'sim_121_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_121_2', kind: 'crit', sourceId: 'a0', targetId: 'f1', value: 11, effectiveness: 'neutral', label: '11!' },
          { id: 'sim_121_3', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_121_4', kind: 'hit', sourceId: 'a0', targetId: 'f2', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_121_5', kind: 'hit', sourceId: 'a0', targetId: 'f2', value: 8, effectiveness: 'advantage', label: '8' },
        ],
      });
      const faintPromoSim: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 11, relation: 'neutral', isCrit: true, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f2', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f2', skillId: 'echo_toll', damage: 8, relation: 'advantage', isCrit: false, blockedByShield: 0 },
      ];
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 121, phase: 'battle', lastEvents: faintPromoSim },
        { ...scene.currentVm, phase: 'battle', battle: faintPromoNext },
        faintPromoPrev,
      );

      expect(vfxSpy).toHaveBeenCalledTimes(5);
      expect(vfxSpy.mock.calls[0]?.[1]?.multiHitTotal).toBeUndefined();
      expect(elemSfxSpy).toHaveBeenCalledTimes(2);
      const faintWave0 = elemSfxSpy.mock.calls.find(([p]) => p.multiHitIndex === 0)?.[0];
      const faintWave1 = elemSfxSpy.mock.calls.find(([p]) => p.multiHitIndex === 1)?.[0];
      expect(faintWave0).toMatchObject({
        element: 'earth',
        isCrit: true,
        isAoe: true,
        multiHitIndex: 0,
        multiHitTotal: 2,
      });
      expect(faintWave0?.delaySec).toBeUndefined();
      expect(faintWave1).toMatchObject({
        element: 'earth',
        relation: 'advantage',
        isCrit: false,
        multiHitIndex: 1,
        multiHitTotal: 2,
      });
      expect(faintWave1?.isAoe).toBeUndefined();
      expect(faintWave1?.delaySec).toBeCloseTo(0.045, 5);

      // All 3 new scratch maps cleared cleanly after step
      expect(scene.scratchPreMultiHitSeenByKey.size).toBe(0);
      expect(scene.scratchAoeWaveBestIdxByKey.size).toBe(0);
      expect(scene.scratchAoeWaveBestRankByKey.size).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});
