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

import { NightcodexAudio, type ElementalCombatSfxParams } from '../src/audio/synth';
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
  scratchCalmMultiHitBestIdxByKey: Map<string, number>;
  scratchCalmMultiHitBestRankByKey: Map<string, number>;
  scratchAoeWaveBestIdxByKey: Map<string, number>;
  scratchAoeWaveBestRankByKey: Map<string, number>;
  scratchDeferredAudioBeats: Set<number>;
  scratchDeferredAoeWaveSfx: Array<
    | {
        readonly kind: 'elemental';
        readonly beat: number;
        readonly delaySec: number;
        readonly kindPriority: number;
        readonly eventIdx: number;
        readonly params: ElementalCombatSfxParams;
      }
    | {
        readonly kind: 'battle_event';
        readonly beat: number;
        readonly delaySec: number;
        readonly kindPriority: number;
        readonly eventIdx: number;
        readonly battleEv: BattleEventView;
        readonly element: 'metal' | 'wood' | 'water' | 'fire' | 'earth' | undefined;
        readonly audioDelaySec: number | undefined;
      }
  >;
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

class MockRecordingAudioParam {
  public value: number;
  public firstSetValue: number | null = null;
  public firstSetTime: number | null = null;
  public maxLinearTarget = 0;

  constructor(defaultValue: number) {
    this.value = defaultValue;
  }

  public setValueAtTime(v: number, t: number): this {
    this.value = v;
    if (this.firstSetValue === null) {
      this.firstSetValue = v;
      this.firstSetTime = t;
    }
    return this;
  }

  public linearRampToValueAtTime(v: number, _t: number): this {
    this.value = v;
    if (v > this.maxLinearTarget) {
      this.maxLinearTarget = v;
    }
    return this;
  }

  public exponentialRampToValueAtTime(v: number, _t: number): this {
    this.value = v;
    return this;
  }

  public cancelAndHoldAtTime(_t: number): this {
    return this;
  }

  public cancelScheduledValues(_t: number): this {
    return this;
  }
}

class MockRecordingAudioNode {
  public readonly connectedTargets: unknown[] = [];

  public connect<T>(dest: T): T {
    this.connectedTargets.push(dest);
    return dest;
  }

  public disconnect(): void {}
}

class MockRecordingGainNode extends MockRecordingAudioNode {
  public readonly gain = new MockRecordingAudioParam(1);
}

class MockRecordingOscillatorNode extends MockRecordingAudioNode {
  public type: OscillatorType = 'sine';
  public readonly frequency = new MockRecordingAudioParam(440);
  public startTime: number | null = null;
  public stopTime: number | null = null;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;

  public start(when = 0): void {
    this.startTime = when;
  }

  public stop(when = 0): void {
    this.stopTime = when;
  }
}

class MockRecordingBufferSourceNode extends MockRecordingAudioNode {
  public buffer: AudioBuffer | null = null;
  public loop = false;
  public startTime: number | null = null;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;

  public start(when = 0): void {
    this.startTime = when;
  }

  public stop(): void {}
}

class MockRecordingAudioContext {
  public state: AudioContextState = 'running';
  public currentTime: number;
  public readonly sampleRate = 44100;
  public readonly destination = new MockRecordingAudioNode();
  public readonly oscillators: MockRecordingOscillatorNode[] = [];
  public readonly bufferSources: MockRecordingBufferSourceNode[] = [];
  public readonly gains: MockRecordingGainNode[] = [];

  constructor(initialTimeSec = 2.0) {
    this.currentTime = initialTimeSec;
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }

  public resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }

  public createGain(): MockRecordingGainNode {
    const node = new MockRecordingGainNode();
    this.gains.push(node);
    return node;
  }

  public createDynamicsCompressor(): MockRecordingAudioNode & {
    readonly threshold: MockRecordingAudioParam;
    readonly knee: MockRecordingAudioParam;
    readonly ratio: MockRecordingAudioParam;
    readonly attack: MockRecordingAudioParam;
    readonly release: MockRecordingAudioParam;
  } {
    return Object.assign(new MockRecordingAudioNode(), {
      threshold: new MockRecordingAudioParam(-24),
      knee: new MockRecordingAudioParam(30),
      ratio: new MockRecordingAudioParam(12),
      attack: new MockRecordingAudioParam(0.003),
      release: new MockRecordingAudioParam(0.25),
    });
  }

  public createBiquadFilter(): MockRecordingAudioNode & {
    type: BiquadFilterType;
    readonly frequency: MockRecordingAudioParam;
    readonly Q: MockRecordingAudioParam;
  } {
    return Object.assign(new MockRecordingAudioNode(), {
      type: 'lowpass' as BiquadFilterType,
      frequency: new MockRecordingAudioParam(350),
      Q: new MockRecordingAudioParam(1),
    });
  }

  public createOscillator(): MockRecordingOscillatorNode {
    const node = new MockRecordingOscillatorNode();
    this.oscillators.push(node);
    return node;
  }

  public createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
    const buffers = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: (idx: number) => buffers[idx] ?? new Float32Array(length),
    } as unknown as AudioBuffer;
  }

  public createBufferSource(): MockRecordingBufferSourceNode {
    const node = new MockRecordingBufferSourceNode();
    this.bufferSources.push(node);
    return node;
  }
}

function attachRecordingAudio(
  scene: SceneInternals,
  initialTimeSec = 2.0,
): { readonly mockCtx: MockRecordingAudioContext; readonly audio: NightcodexAudio } {
  scene.audio.dispose();
  const mockCtx = new MockRecordingAudioContext(initialTimeSec);
  const audio = new NightcodexAudio({
    createContext: () => mockCtx.asAudioContext(),
  });
  expect(audio.unlock()).toBe(true);
  scene.audio = audio;
  return { mockCtx, audio };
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
  // 2. Multi-hit under reducedMotion collapses stagger to 0ms & emits 1 calm voice
  // ---------------------------------------------------------------------------
  it('collapses echo_flute stagger to 0ms under reducedMotion while forwarding VFX multiHitIndex/Total and emitting 1 calm non-flamming audio voice', () => {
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
      for (let i = 0; i < 3; i += 1) {
        expect(vfxSpy.mock.calls[i]?.[1]?.delayMs).toBeUndefined();
        expect(vfxSpy.mock.calls[i]?.[1]).toMatchObject({
          multiHitIndex: i,
          multiHitTotal: 3,
        });
      }
      // [R8-Cat4-1] Calm mode emits EXACTLY 1 clean wood voice at 0s (no 22ms/44ms flam, base 1.0x pitch/body)
      expect(elemSfxSpy).toHaveBeenCalledTimes(1);
      expect(elemSfxSpy.mock.calls[0]?.[0]).toMatchObject({
        element: 'wood',
        relation: 'neutral',
        isCrit: false,
      });
      expect(elemSfxSpy.mock.calls[0]?.[0]?.delaySec).toBeUndefined();
      expect(elemSfxSpy.mock.calls[0]?.[0]?.multiHitIndex).toBeUndefined();
      expect(elemSfxSpy.mock.calls[0]?.[0]?.multiHitTotal).toBeUndefined();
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
      const secretRevealSfxSpy = vi.spyOn(scene.audio, 'playSecretRevealSfx');
      const runBase: RunState = { ...makeRunBase(660), secretRoomMode: true };
      const exploreVm: UiViewModel = { ...scene.currentVm, phase: 'explore', battle: null };

      // (a) secret_room_revealed -> dedicated playSecretRevealSfx() under secretRoomMode (strictly suppressed when secretRoomMode is off)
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
      expect(secretRevealSfxSpy).not.toHaveBeenCalled();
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
      expect(secretRevealSfxSpy).toHaveBeenCalledTimes(1);
      expect(cueSpy).not.toHaveBeenCalledWith('shield-break', { element: 'earth' });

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
      expect(scene.scratchCalmMultiHitBestIdxByKey).toBeInstanceOf(Map);
      expect(scene.scratchCalmMultiHitBestRankByKey).toBeInstanceOf(Map);
      expect(scene.scratchAoeWaveBestIdxByKey).toBeInstanceOf(Map);
      expect(scene.scratchAoeWaveBestRankByKey).toBeInstanceOf(Map);
      expect(scene.scratchDeferredAudioBeats).toBeInstanceOf(Set);
      expect(Array.isArray(scene.scratchDeferredAoeWaveSfx)).toBe(true);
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
        scene.scratchCalmMultiHitBestIdxByKey.set('0|a0|f0|echo_flute', 2);
        scene.scratchCalmMultiHitBestRankByKey.set('0|a0|f0|echo_flute', 6);
        scene.scratchAoeWaveBestIdxByKey.set('0|a0|echo_toll|0', 1);
        scene.scratchAoeWaveBestRankByKey.set('0|a0|echo_toll|0', 6);
        scene.scratchDeferredAudioBeats.add(0);
        scene.scratchDeferredAoeWaveSfx.push({
          kind: 'elemental',
          beat: 0,
          delaySec: 0.045,
          kindPriority: 0,
          eventIdx: 1,
          params: { element: 'earth', tier: 'light', relation: 'neutral', isCrit: false },
        });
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
        expect(scene.scratchCalmMultiHitBestIdxByKey.size).toBe(0);
        expect(scene.scratchCalmMultiHitBestRankByKey.size).toBe(0);
        expect(scene.scratchAoeWaveBestIdxByKey.size).toBe(0);
        expect(scene.scratchAoeWaveBestRankByKey.size).toBe(0);
        expect(scene.scratchDeferredAudioBeats.size).toBe(0);
        expect(scene.scratchDeferredAoeWaveSfx.length).toBe(0);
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

      // (a) OS reducedStimulus collapses ALL 3 echo_flute hits to delayMs === 0 and emits EXACTLY 1 calm non-flamming audio voice at 0s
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
      for (let i = 0; i < 3; i += 1) {
        expect(vfxSpy.mock.calls[i]?.[1]?.delayMs ?? 0).toBe(0);
        expect(vfxSpy.mock.calls[i]?.[1]).toMatchObject({
          multiHitIndex: i,
          multiHitTotal: 3,
        });
      }
      expect(elemSfxSpy).toHaveBeenCalledTimes(1);
      expect(elemSfxSpy.mock.calls[0]?.[0]?.delaySec ?? 0).toBe(0);
      expect(elemSfxSpy.mock.calls[0]?.[0]).toMatchObject({
        element: 'wood',
        relation: 'neutral',
        isCrit: false,
      });
      expect(elemSfxSpy.mock.calls[0]?.[0]?.multiHitIndex).toBeUndefined();
      expect(elemSfxSpy.mock.calls[0]?.[0]?.multiHitTotal).toBeUndefined();

      // Beat-0 6-hit echo_flute -> Beat-1 foe counter under OS reducedStimulus:
      // all 6 VFX hits collapse to 0ms, audio emits 1 calm voice at 0s + 1 Beat-1 counter at 0.2s
      vfxSpy.mockClear();
      elemSfxSpy.mockClear();
      const beat0SixCalmBattle = makeThreeFoeBattleView({
        recentEvents: [
          ...Array.from({ length: 6 }, (_, i) => ({
            id: `sim_1100_${i}`,
            kind: 'hit' as const,
            sourceId: 'a0',
            targetId: 'f0',
            value: 5,
            effectiveness: 'neutral' as const,
            label: '5',
          })),
          { id: 'sim_1100_6', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 10, effectiveness: 'neutral', label: '10' },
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
        { ...runBase, tick: 1100, phase: 'battle', lastEvents: beat0SixCalmSim },
        { ...scene.currentVm, phase: 'battle', battle: beat0SixCalmBattle },
        beat0SixCalmBattle,
      );
      expect(vfxSpy).toHaveBeenCalledTimes(7);
      for (let i = 0; i < 6; i += 1) {
        expect(vfxSpy.mock.calls[i]?.[1]?.delayMs ?? 0).toBe(0);
        expect(vfxSpy.mock.calls[i]?.[1]).toMatchObject({
          multiHitIndex: i,
          multiHitTotal: 6,
        });
      }
      expect(vfxSpy.mock.calls[6]?.[1]?.delayMs).toBe(200);
      expect(elemSfxSpy).toHaveBeenCalledTimes(2);
      expect(elemSfxSpy.mock.calls[0]?.[0]?.delaySec ?? 0).toBe(0);
      expect(elemSfxSpy.mock.calls[0]?.[0]?.multiHitIndex).toBeUndefined();
      expect(elemSfxSpy.mock.calls[0]?.[0]?.multiHitTotal).toBeUndefined();
      expect(elemSfxSpy.mock.calls[1]?.[0]?.delaySec).toBeCloseTo(0.2, 5);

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

      // (c) Muted audio strictly suppresses secret_room_revealed & secret_room_claimed cues (0 cue/reveal calls)
      const secretRevealSfxSpy = vi.spyOn(scene.audio, 'playSecretRevealSfx');
      cueSpy.mockClear();
      secretRevealSfxSpy.mockClear();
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
      expect(secretRevealSfxSpy).not.toHaveBeenCalled();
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

      // All scratch maps cleared cleanly after step
      expect(scene.scratchPreMultiHitSeenByKey.size).toBe(0);
      expect(scene.scratchCalmMultiHitBestIdxByKey.size).toBe(0);
      expect(scene.scratchCalmMultiHitBestRankByKey.size).toBe(0);
      expect(scene.scratchAoeWaveBestIdxByKey.size).toBe(0);
      expect(scene.scratchAoeWaveBestRankByKey.size).toBe(0);
      expect(scene.scratchDeferredAoeWaveSfx.length).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 13. [R8-Cat4-1][P1] Case A1 — Calm (reducedMotion & OS reducedStimulus) single-target multi-hit
  // ---------------------------------------------------------------------------
  it('[R8-Cat4-1][P1] Case A1: collapses echo_flute 3-hit under reducedMotion & OS reducedStimulus to 1 calm voice at 0s (promoting Hit-2 crit, zero 22ms/44ms flams, zero dropped hits)', () => {
    const calmModes = [
      { label: 'reducedMotion', osReducedMotion: true, setReducedMotion: true },
      { label: 'osReducedStimulus', osReducedMotion: true, setReducedMotion: false },
    ] as const;

    for (const mode of calmModes) {
      const scene = createBootedScene({ osReducedMotion: mode.osReducedMotion });
      scene.reducedMotion = mode.setReducedMotion;
      try {
        expect(scene.reducedMotion || scene.reducedStimulus, `${mode.label} calm active`).toBe(true);
        const { mockCtx } = attachRecordingAudio(scene, 2.0);
        const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
        const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
        const runBase = makeRunBase(730);

        // (a) 3-hit echo_flute where Hit #2 crits -> promotes Hit #2 crit into the single calm voice at 0s
        const hit2CritBattle = makeThreeFoeBattleView({
          recentEvents: [
            { id: 'sim_130_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 9, effectiveness: 'neutral', label: '9' },
            { id: 'sim_130_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 9, effectiveness: 'neutral', label: '9' },
            { id: 'sim_130_2', kind: 'crit', sourceId: 'a0', targetId: 'f0', value: 16, effectiveness: 'neutral', label: '16!' },
          ],
        });
        const hit2CritSim: SimEvent[] = [
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 9, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 9, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 16, relation: 'neutral', isCrit: true, blockedByShield: 0 },
        ];

        scene.triggerFeedbackForStep(
          { ...runBase, tick: 130, phase: 'battle', lastEvents: hit2CritSim },
          { ...scene.currentVm, phase: 'battle', battle: hit2CritBattle },
          hit2CritBattle,
        );

        // VFX still receives all 3 hits at 0ms with multiHitIndex/multiHitTotal so vfx.ts coalesces cleanly
        expect(vfxSpy, `${mode.label} vfx count`).toHaveBeenCalledTimes(3);
        for (let i = 0; i < 3; i += 1) {
          expect(vfxSpy.mock.calls[i]?.[1]?.delayMs ?? 0, `${mode.label} vfx delayMs`).toBe(0);
          expect(vfxSpy.mock.calls[i]?.[1], `${mode.label} vfx meta`).toMatchObject({
            multiHitIndex: i,
            multiHitTotal: 3,
          });
        }

        // Audio emits EXACTLY 1 calm voice at 0s with Hit #2's crit promoted & base 1.0x pitch/body
        expect(elemSfxSpy, `${mode.label} single calm voice`).toHaveBeenCalledTimes(1);
        expect(elemSfxSpy.mock.results[0]?.value, `${mode.label} not dropped by limiter`).toBe(true);
        expect(elemSfxSpy.mock.calls[0]?.[0], `${mode.label} promoted crit params`).toMatchObject({
          element: 'wood',
          relation: 'neutral',
          isCrit: true,
        });
        expect(elemSfxSpy.mock.calls[0]?.[0]?.delaySec).toBeUndefined();
        expect(elemSfxSpy.mock.calls[0]?.[0]?.multiHitIndex).toBeUndefined();
        expect(elemSfxSpy.mock.calls[0]?.[0]?.multiHitTotal).toBeUndefined();

        // Real NightcodexAudio schedule check: 1 primary wood body knock at exact t = 2.000s (196Hz 1.0x pitch),
        // ZERO secondary 22ms/44ms micro-stagger comb-filter flams!
        const woodBodyOscs = mockCtx.oscillators.filter(
          (osc) => osc.type === 'triangle' && osc.frequency.firstSetValue !== null && osc.frequency.firstSetValue >= 180 && osc.frequency.firstSetValue <= 220,
        );
        expect(woodBodyOscs, `${mode.label} exact 1 wood body voice (no 22ms/44ms flam)`).toHaveLength(1);
        expect(woodBodyOscs[0]?.startTime, `${mode.label} onset at 0ms`).toBeCloseTo(2.0, 5);
        expect(woodBodyOscs[0]?.frequency.firstSetValue, `${mode.label} base 1.0x pitch (196Hz)`).toBeCloseTo(196.0, 3);

        // (b) Neutral 3-hit echo_flute at t = 3.0s -> still EXACTLY 1 played voice, 0 dropped, strict tie-break to Hit #0
        mockCtx.currentTime = 3.0;
        const oscOffsetBeforeNeutral = mockCtx.oscillators.length;
        vfxSpy.mockClear();
        elemSfxSpy.mockClear();
        const neutralBattle = makeThreeFoeBattleView({
          recentEvents: [
            { id: 'sim_131_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 8, effectiveness: 'neutral', label: '8' },
            { id: 'sim_131_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 8, effectiveness: 'neutral', label: '8' },
            { id: 'sim_131_2', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 8, effectiveness: 'neutral', label: '8' },
          ],
        });
        const neutralSim: SimEvent[] = [
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 8, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 8, relation: 'neutral', isCrit: false, blockedByShield: 3 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 8, relation: 'neutral', isCrit: false, blockedByShield: 3 },
        ];
        scene.triggerFeedbackForStep(
          { ...runBase, tick: 131, phase: 'battle', lastEvents: neutralSim },
          { ...scene.currentVm, phase: 'battle', battle: neutralBattle },
          neutralBattle,
        );
        expect(elemSfxSpy, `${mode.label} neutral single voice`).toHaveBeenCalledTimes(1);
        expect(elemSfxSpy.mock.results[0]?.value, `${mode.label} neutral not dropped`).toBe(true);
        // Hit #0 wins equal-rank tie-break over Hit #1/#2 (shieldAbsorbed stays undefined from Hit #0!)
        expect(elemSfxSpy.mock.calls[0]?.[0]?.shieldAbsorbed).toBeUndefined();
        const neutralWoodOscs = mockCtx.oscillators
          .slice(oscOffsetBeforeNeutral)
          .filter(
            (osc) => osc.type === 'triangle' && osc.frequency.firstSetValue !== null && osc.frequency.firstSetValue >= 180 && osc.frequency.firstSetValue <= 220,
          );
        expect(neutralWoodOscs, `${mode.label} neutral exact 1 voice`).toHaveLength(1);
        expect(neutralWoodOscs[0]?.startTime).toBeCloseTo(3.0, 5);

        expect(scene.scratchCalmMultiHitBestIdxByKey.size).toBe(0);
        expect(scene.scratchCalmMultiHitBestRankByKey.size).toBe(0);
      } finally {
        scene.dispose();
      }
    }
  });

  // ---------------------------------------------------------------------------
  // 14. [R8-Cat4-1][P1] Case A2 — Calm (reducedMotion & OS reducedStimulus) multi-hit AoE (echo_toll)
  // ---------------------------------------------------------------------------
  it('[R8-Cat4-1][P1] Case A2: collapses echo_toll 3-foe x 2-hit under reducedMotion & OS reducedStimulus to 1 calm isAoe voice at 0s (promoting Wave-1 Target-2 crit, zero 22ms double-tap flam)', () => {
    const calmModes = [
      { label: 'reducedMotion', osReducedMotion: true, setReducedMotion: true },
      { label: 'osReducedStimulus', osReducedMotion: true, setReducedMotion: false },
    ] as const;

    for (const mode of calmModes) {
      const scene = createBootedScene({ osReducedMotion: mode.osReducedMotion });
      scene.reducedMotion = mode.setReducedMotion;
      try {
        expect(scene.reducedMotion || scene.reducedStimulus, `${mode.label} calm active`).toBe(true);
        const { mockCtx } = attachRecordingAudio(scene, 2.0);
        const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
        const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
        const runBase = makeRunBase(740);

        // (a) 3-foe x 2-hit echo_toll where Wave-1 Target-2 (f2, idx 5) crits ->
        //     EXACTLY 1 calm audio voice at 0s with isAoe: true, isCrit: true, base 1.0x pitch (no 22ms double-tap!)
        const wave1CritBattle = makeThreeFoeBattleView({
          recentEvents: [
            { id: 'sim_140_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
            { id: 'sim_140_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
            { id: 'sim_140_2', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 6, effectiveness: 'neutral', label: '6' },
            { id: 'sim_140_3', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 6, effectiveness: 'neutral', label: '6' },
            { id: 'sim_140_4', kind: 'hit', sourceId: 'a0', targetId: 'f2', value: 6, effectiveness: 'neutral', label: '6' },
            { id: 'sim_140_5', kind: 'crit', sourceId: 'a0', targetId: 'f2', value: 12, effectiveness: 'neutral', label: '12!' },
          ],
        });
        const wave1CritSim: SimEvent[] = [
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f2', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f2', skillId: 'echo_toll', damage: 12, relation: 'neutral', isCrit: true, blockedByShield: 0 },
        ];

        scene.triggerFeedbackForStep(
          { ...runBase, tick: 140, phase: 'battle', lastEvents: wave1CritSim },
          { ...scene.currentVm, phase: 'battle', battle: wave1CritBattle },
          wave1CritBattle,
        );

        expect(vfxSpy, `${mode.label} vfx all 6 hits`).toHaveBeenCalledTimes(6);
        for (let i = 0; i < 6; i += 1) {
          expect(vfxSpy.mock.calls[i]?.[1]?.delayMs ?? 0, `${mode.label} vfx 0ms`).toBe(0);
        }

        expect(elemSfxSpy, `${mode.label} echo_toll exact 1 calm AoE voice`).toHaveBeenCalledTimes(1);
        expect(elemSfxSpy.mock.results[0]?.value).toBe(true);
        expect(elemSfxSpy.mock.calls[0]?.[0], `${mode.label} promoted Wave-1 Target-2 crit + isAoe`).toMatchObject({
          element: 'earth',
          isAoe: true,
          isCrit: true,
          relation: 'neutral',
        });
        expect(elemSfxSpy.mock.calls[0]?.[0]?.delaySec).toBeUndefined();
        expect(elemSfxSpy.mock.calls[0]?.[0]?.multiHitIndex).toBeUndefined();
        expect(elemSfxSpy.mock.calls[0]?.[0]?.multiHitTotal).toBeUndefined();

        // Real NightcodexAudio verification: EXACTLY 1 earth sub-bass voice at t = 2.000s, 135Hz (1.0x pitch), ZERO +22ms double-tap!
        const earthSubOscs = mockCtx.oscillators.filter(
          (osc) => osc.type === 'sine' && osc.frequency.firstSetValue !== null && osc.frequency.firstSetValue >= 120 && osc.frequency.firstSetValue <= 155,
        );
        expect(earthSubOscs, `${mode.label} exact 1 earth voice (no 22ms double-tap)`).toHaveLength(1);
        expect(earthSubOscs[0]?.startTime).toBeCloseTo(2.0, 5);
        expect(earthSubOscs[0]?.frequency.firstSetValue).toBeCloseTo(135.0, 3);

        // (b) Tie-break check: Target-0 Wave-1 crit (shieldAbsorbed=3) vs Target-1 Wave-0 crit (shieldAbsorbed=0) ->
        //     Wave 0 strictly beats Wave 1 on equal rank!
        mockCtx.currentTime = 3.0;
        vfxSpy.mockClear();
        elemSfxSpy.mockClear();
        const tieBreakBattle = makeThreeFoeBattleView({
          recentEvents: [
            { id: 'sim_141_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
            { id: 'sim_141_1', kind: 'crit', sourceId: 'a0', targetId: 'f0', value: 9, effectiveness: 'neutral', label: '9!' },
            { id: 'sim_141_2', kind: 'crit', sourceId: 'a0', targetId: 'f1', value: 12, effectiveness: 'neutral', label: '12!' },
            { id: 'sim_141_3', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 6, effectiveness: 'neutral', label: '6' },
          ],
        });
        const tieBreakSim: SimEvent[] = [
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 9, relation: 'neutral', isCrit: true, blockedByShield: 3 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 12, relation: 'neutral', isCrit: true, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        ];
        scene.triggerFeedbackForStep(
          { ...runBase, tick: 141, phase: 'battle', lastEvents: tieBreakSim },
          { ...scene.currentVm, phase: 'battle', battle: tieBreakBattle },
          tieBreakBattle,
        );
        expect(elemSfxSpy).toHaveBeenCalledTimes(1);
        expect(elemSfxSpy.mock.calls[0]?.[0]).toMatchObject({
          element: 'earth',
          isAoe: true,
          isCrit: true,
        });
        // Target-1 Wave-0 (shieldAbsorbed: undefined) beat Target-0 Wave-1 (shieldAbsorbed: true)
        expect(elemSfxSpy.mock.calls[0]?.[0]?.shieldAbsorbed).toBeUndefined();

        expect(scene.scratchCalmMultiHitBestIdxByKey.size).toBe(0);
        expect(scene.scratchCalmMultiHitBestRankByKey.size).toBe(0);
        expect(scene.scratchDeferredAoeWaveSfx.length).toBe(0);
      } finally {
        scene.dispose();
      }
    }
  });

  // ---------------------------------------------------------------------------
  // 15. [R8-Cat4-1][P1] Case B — Full-motion echo_toll target-major Wave-0 / Wave-1 ordering, headroom & pitch
  // ---------------------------------------------------------------------------
  it('[R8-Cat4-1][P1] Case B: flushes full-motion echo_toll Wave 0 (0s, isAoe, advantage) strictly before Wave 1 (45ms, crit) even under target-major inversion, preserving 1.0x headroom & ascending 1.000x->1.022x pitch', () => {
    const scene = createBootedScene();
    scene.reducedMotion = false;
    scene.reducedStimulus = false;
    try {
      const { mockCtx } = attachRecordingAudio(scene, 4.0);
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const callOrder: string[] = [];
      const origElem = scene.audio.playElementalCombatSfx.bind(scene.audio);
      const origCue = scene.audio.playCue.bind(scene.audio);
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx').mockImplementation((params) => {
        callOrder.push(`elem:w${params.multiHitIndex ?? 'x'}`);
        return origElem(params);
      });
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockImplementation((cue, opts) => {
        callOrder.push(`cue:${cue}`);
        return origCue(cue, opts);
      });

      const runBase = makeRunBase(750);
      // Target-major order:
      // idx 0: T0 (f0) Hit 0 (neutral, rank 2)
      // idx 1: T0 (f0) Hit 1 (crit!, rank 6 -> wins Wave 1)
      // idx 2: T1 (f1) Hit 0 (advantage!, rank 3 -> wins Wave 0, faints on Hit 0)
      const prevBattle = makeThreeFoeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 60, isActive: true }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 8, isActive: false }),
        ],
      });
      const nextBattle = makeThreeFoeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 42, isActive: true }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 0, isActive: false }),
        ],
        recentEvents: [
          { id: 'sim_150_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_150_1', kind: 'crit', sourceId: 'a0', targetId: 'f0', value: 12, effectiveness: 'neutral', label: '12!' },
          { id: 'sim_150_2', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 9, effectiveness: 'advantage', label: '9' },
        ],
      });
      const simEvents: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 12, relation: 'neutral', isCrit: true, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 9, relation: 'advantage', isCrit: false, blockedByShield: 0 },
        { type: 'unit_fainted', uid: 'f1', side: 'enemy' },
      ];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 150, phase: 'battle', lastEvents: simEvents },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );

      // 1. VFX fires all 3 hits immediately in event order (T0 h0 @ 0ms, T0 h1 @ 45ms, T1 h0 @ 0ms)
      expect(vfxSpy).toHaveBeenCalledTimes(3);
      expect(vfxSpy.mock.calls[0]?.[1]?.delayMs).toBeUndefined();
      expect(vfxSpy.mock.calls[1]?.[1]?.delayMs).toBe(45);
      expect(vfxSpy.mock.calls[2]?.[1]?.delayMs).toBeUndefined();

      // 2. Audio fires STRICTLY Wave 0 BEFORE Wave 1, and BOTH strictly BEFORE unit-defeat cue!
      expect(elemSfxSpy).toHaveBeenCalledTimes(2);
      expect(elemSfxSpy.mock.results[0]?.value).toBe(true);
      expect(elemSfxSpy.mock.results[1]?.value).toBe(true);
      expect(cueSpy).toHaveBeenCalledWith('unit-defeat', { delaySec: 0.035 });
      expect(callOrder).toEqual(['elem:w0', 'elem:w1', 'cue:unit-defeat']);

      const call0 = elemSfxSpy.mock.calls[0]?.[0];
      const call1 = elemSfxSpy.mock.calls[1]?.[0];
      expect(call0).toMatchObject({
        element: 'earth',
        relation: 'advantage',
        isCrit: false,
        isAoe: true,
        multiHitIndex: 0,
        multiHitTotal: 2,
      });
      expect(call0?.delaySec).toBeUndefined();
      expect(call1).toMatchObject({
        element: 'earth',
        relation: 'neutral',
        isCrit: true,
        multiHitIndex: 1,
        multiHitTotal: 2,
      });
      expect(call1?.isAoe).toBeUndefined();
      expect(call1?.delaySec).toBeCloseTo(0.045, 5);

      // 3. Real NightcodexAudio verification:
      //    - Earth sub-bass oscillators created in strict Wave 0 (4.000s) -> Wave 1 (4.045s) order
      //    - Exact canonical ascending pitch: 135.0Hz (1.000x) -> 137.97Hz (1.022x)
      //    - Wave 0 sub-bass peak at full 1.0x unattenuated limiter headroom (0.182 * 0.48 = 0.08736) >= Wave 1 peak!
      const earthSubOscs = mockCtx.oscillators.filter(
        (osc) => osc.type === 'sine' && osc.frequency.firstSetValue !== null && osc.frequency.firstSetValue >= 120 && osc.frequency.firstSetValue <= 155,
      );
      expect(earthSubOscs).toHaveLength(2);
      const wave0Osc = earthSubOscs[0]!;
      const wave1Osc = earthSubOscs[1]!;

      expect(wave0Osc.startTime).toBeCloseTo(4.0, 5);
      expect(wave1Osc.startTime).toBeCloseTo(4.045, 5);

      const freq0 = wave0Osc.frequency.firstSetValue!;
      const freq1 = wave1Osc.frequency.firstSetValue!;
      expect(freq0).toBeCloseTo(135.0, 3);
      expect(freq1 / freq0).toBeCloseTo(1.022, 4);

      const wave0Gain = wave0Osc.connectedTargets[0] as MockRecordingGainNode | undefined;
      const wave1Gain = wave1Osc.connectedTargets[0] as MockRecordingGainNode | undefined;
      expect(wave0Gain).toBeInstanceOf(MockRecordingGainNode);
      expect(wave1Gain).toBeInstanceOf(MockRecordingGainNode);
      // Advantage light earth sub-bass peak at full gainScale = 1.0: 0.182 * 0.48 = 0.08736
      expect(wave0Gain!.gain.maxLinearTarget).toBeCloseTo(0.182 * 0.48, 5);
      expect(wave0Gain!.gain.maxLinearTarget).toBeGreaterThanOrEqual(wave1Gain!.gain.maxLinearTarget);

      // 4. Scratch queue cleanly emptied after step
      expect(scene.scratchDeferredAoeWaveSfx.length).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 16. [R8-P1] Unified beat audio deferral: echo_toll + weakness_add / shield_break / on_break passive / calm promoted crit
  // ---------------------------------------------------------------------------
  it('[R8-P1] (a) defers echo_toll trailing weakness_add behind Wave 0 so Wave 0 fires at 4.000s (1.0x headroom), weakness-add micro-staggers to 4.022s, and Wave 1 keeps exact 45ms cadence at 4.045s', () => {
    const scene = createBootedScene();
    scene.reducedMotion = false;
    scene.reducedStimulus = false;
    try {
      const { mockCtx } = attachRecordingAudio(scene, 4.0);
      const callOrder: string[] = [];
      const origElem = scene.audio.playElementalCombatSfx.bind(scene.audio);
      const origCue = scene.audio.playCue.bind(scene.audio);
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx').mockImplementation((params) => {
        callOrder.push(`elem:w${params.multiHitIndex ?? 'x'}`);
        return origElem(params);
      });
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockImplementation((cue, opts) => {
        callOrder.push(`cue:${cue}`);
        return origCue(cue, opts);
      });

      const runBase = makeRunBase(760);
      const battle = makeThreeFoeBattleView({
        recentEvents: [
          { id: 'sim_160_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_160_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_160_2', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_160_3', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 6, effectiveness: 'neutral', label: '6' },
          // echo_toll ALWAYS applies status_applied('echo') -> weakness_add at 0ms right after its 2-hit loop!
          { id: 'sim_160_4', kind: 'weakness_add', sourceId: 'a0', targetId: 'f0', value: 1, effectiveness: null, label: '回声 +1' },
          { id: 'sim_160_5', kind: 'weakness_add', sourceId: 'a0', targetId: 'f1', value: 1, effectiveness: null, label: '回声 +1' },
        ],
      });
      const simEvents: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'status_applied', targetUid: 'f0', statusId: 'echo', stacks: 1 },
        { type: 'status_applied', targetUid: 'f1', statusId: 'echo', stacks: 1 },
      ];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 160, phase: 'battle', lastEvents: simEvents },
        { ...scene.currentVm, phase: 'battle', battle },
        battle,
      );

      expect(elemSfxSpy).toHaveBeenCalledTimes(2);
      expect(cueSpy).toHaveBeenCalledTimes(1);
      // Wave 0 (0ms, prio 0) -> weakness-add (0ms, prio 2) -> Wave 1 (45ms, prio 0)
      expect(callOrder).toEqual(['elem:w0', 'cue:weakness-add', 'elem:w1']);

      // Real NightcodexAudio timing & headroom checks:
      const earthSubOscs = mockCtx.oscillators.filter(
        (osc) => osc.type === 'sine' && osc.frequency.firstSetValue !== null && osc.frequency.firstSetValue >= 120 && osc.frequency.firstSetValue <= 155,
      );
      expect(earthSubOscs).toHaveLength(2);
      const wave0Osc = earthSubOscs[0]!;
      const wave1Osc = earthSubOscs[1]!;
      // Wave 0 stays pinned at 4.000s (NEVER displaced +22ms) & Wave 1 keeps exact 45ms cadence at 4.045s!
      expect(wave0Osc.startTime).toBeCloseTo(4.0, 5);
      expect(wave1Osc.startTime).toBeCloseTo(4.045, 5);
      expect(wave1Osc.startTime! - wave0Osc.startTime!).toBeCloseTo(0.045, 5);

      // Wave 0 preserves full 1.0x unattenuated neutral-light headroom: 0.118 * 0.48 = 0.05664
      const wave0Gain = wave0Osc.connectedTargets[0] as MockRecordingGainNode | undefined;
      expect(wave0Gain).toBeInstanceOf(MockRecordingGainNode);
      expect(wave0Gain!.gain.maxLinearTarget).toBeCloseTo(0.118 * 0.48, 5);

      // weakness-add G3 (196Hz) triangle tap micro-staggers cleanly AFTER Wave 0 to 4.022s
      const weaknessG3Oscs = mockCtx.oscillators.filter(
        (osc) => osc.type === 'triangle' && osc.frequency.firstSetValue !== null && Math.abs(osc.frequency.firstSetValue - 196.0) < 5,
      );
      expect(weaknessG3Oscs).toHaveLength(1);
      expect(weaknessG3Oscs[0]?.startTime).toBeCloseTo(4.022, 5);

      expect(scene.scratchDeferredAudioBeats.size).toBe(0);
      expect(scene.scratchDeferredAoeWaveSfx.length).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('[R8-P1] (b) defers Wave-0 (0ms) and Wave-1 (45ms) shield_break behind echo_toll waves so Wave 0 keeps 4.000s + 1.0x headroom and Wave 1 stays cleanly at 4.045s (never +67ms)', () => {
    const scene = createBootedScene();
    scene.reducedMotion = false;
    scene.reducedStimulus = false;
    try {
      const { mockCtx } = attachRecordingAudio(scene, 4.0);
      const callOrder: string[] = [];
      const origElem = scene.audio.playElementalCombatSfx.bind(scene.audio);
      const origCue = scene.audio.playCue.bind(scene.audio);
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx').mockImplementation((params) => {
        callOrder.push(`elem:w${params.multiHitIndex ?? 'x'}`);
        return origElem(params);
      });
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockImplementation((cue, opts) => {
        callOrder.push(`cue:${cue}`);
        return origCue(cue, opts);
      });

      const runBase = makeRunBase(761);
      const prevBattle = makeThreeFoeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 80, shield: 5, isActive: true }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 80, shield: 10, isActive: false }),
        ],
      });
      const nextBattle = makeThreeFoeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 73, shield: 0, isActive: true }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 78, shield: 0, isActive: false }),
        ],
        recentEvents: [
          // f0 breaks shield on Wave 0 (0ms)
          { id: 'sim_161_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 1, effectiveness: 'neutral', label: '1' },
          { id: 'sim_161_1', kind: 'shield_break', sourceId: 'a0', targetId: 'f0', value: null, effectiveness: null, label: '破盾' },
          { id: 'sim_161_2', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
          // f1 breaks shield on Wave 1 (45ms)
          { id: 'sim_161_3', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 0, effectiveness: 'advantage', label: '0' },
          { id: 'sim_161_4', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 2, effectiveness: 'neutral', label: '2' },
          { id: 'sim_161_5', kind: 'shield_break', sourceId: 'a0', targetId: 'f1', value: null, effectiveness: null, label: '破盾' },
        ],
      });
      const simEvents: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 1, relation: 'neutral', isCrit: false, blockedByShield: 5 },
        { type: 'shield_broken', targetUid: 'f0' },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 0, relation: 'advantage', isCrit: false, blockedByShield: 6 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 2, relation: 'neutral', isCrit: false, blockedByShield: 4 },
        { type: 'shield_broken', targetUid: 'f1' },
      ];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 161, phase: 'battle', lastEvents: simEvents },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );

      expect(elemSfxSpy).toHaveBeenCalledTimes(2);
      expect(cueSpy).toHaveBeenCalledTimes(2);
      // Wave 0 (0ms, prio 0) -> Wave-0 shield_break (0ms, prio 1) -> Wave 1 (45ms, prio 0) -> Wave-1 shield_break (45ms, prio 1)
      expect(callOrder).toEqual(['elem:w0', 'cue:shield-break', 'elem:w1', 'cue:shield-break']);

      const earthSubOscs = mockCtx.oscillators.filter(
        (osc) => osc.type === 'sine' && osc.frequency.firstSetValue !== null && osc.frequency.firstSetValue >= 120 && osc.frequency.firstSetValue <= 155,
      );
      expect(earthSubOscs).toHaveLength(2);
      const wave0Osc = earthSubOscs[0]!;
      const wave1Osc = earthSubOscs[1]!;
      // Wave 0 fires at exact 4.000s & Wave 1 fires at exact 4.045s (NEVER pushed to 4.067s!)
      expect(wave0Osc.startTime).toBeCloseTo(4.0, 5);
      expect(wave1Osc.startTime).toBeCloseTo(4.045, 5);

      // Wave 0 (f1 advantage light, shieldAbsorbed bodyScale=0.86) keeps unattenuated 1.0x limiter headroom
      // (0.182 * 0.86 * 0.48 = 0.0751296, NOT cut to 0.6388x = 0.0480 by eager shield-break recordAccent!)
      const wave0Gain = wave0Osc.connectedTargets[0] as MockRecordingGainNode | undefined;
      expect(wave0Gain).toBeInstanceOf(MockRecordingGainNode);
      expect(wave0Gain!.gain.maxLinearTarget).toBeCloseTo(0.182 * 0.86 * 0.48, 5);

      // Both shield-break jade chime onsets (D5 ~587.33Hz sine, 1st chime of each shield-break) land strictly AFTER their waves!
      const shieldBreakD5Oscs = mockCtx.oscillators.filter(
        (osc) => osc.type === 'sine' && osc.frequency.firstSetValue !== null && osc.frequency.firstSetValue >= 575 && osc.frequency.firstSetValue <= 605,
      );
      expect(shieldBreakD5Oscs).toHaveLength(2);
      expect(shieldBreakD5Oscs[0]?.startTime).toBeCloseTo(4.022, 5);
      expect(shieldBreakD5Oscs[1]!.startTime!).toBeGreaterThan(wave1Osc.startTime! + 0.02);

      expect(scene.scratchDeferredAudioBeats.size).toBe(0);
      expect(scene.scratchDeferredAoeWaveSfx.length).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('[R8-P1] (c) orders full-motion echo_toll + Wave-1 shield_break + same-actor on_break passive (echo_knell_ring) strictly as Wave 0 (0ms) -> Wave 1 (45ms) -> shield-break (45ms) -> on_break passive (45ms)', () => {
    const scene = createBootedScene();
    scene.reducedMotion = false;
    scene.reducedStimulus = false;
    try {
      const { mockCtx } = attachRecordingAudio(scene, 4.0);
      const callOrder: string[] = [];
      const origElem = scene.audio.playElementalCombatSfx.bind(scene.audio);
      const origCue = scene.audio.playCue.bind(scene.audio);
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx').mockImplementation((params) => {
        callOrder.push(`elem:${params.element}:w${params.multiHitIndex ?? 'p'}`);
        return origElem(params);
      });
      const cueSpy = vi.spyOn(scene.audio, 'playCue').mockImplementation((cue, opts) => {
        callOrder.push(`cue:${cue}`);
        return origCue(cue, opts);
      });

      const runBase = makeRunBase(762);
      const prevBattle = makeThreeFoeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 80, shield: 10, isActive: true }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 80, shield: 0, isActive: false }),
        ],
      });
      const nextBattle = makeThreeFoeBattleView({
        foes: [
          makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 68, shield: 0, isActive: true }),
          makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 60, shield: 0, isActive: false }),
        ],
        recentEvents: [
          // Target-major: f0 Hit 0 (0ms), f0 Hit 1 (45ms -> breaks shield!), shield_break (45ms),
          // same-actor on_break passive echo_knell_ring (metal AoE @ 45ms) BEFORE f1 Hit 0 (0ms, advantage -> wins Wave 0!)
          { id: 'sim_162_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 0, effectiveness: 'neutral', label: '0' },
          { id: 'sim_162_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 2, effectiveness: 'neutral', label: '2' },
          { id: 'sim_162_2', kind: 'shield_break', sourceId: 'a0', targetId: 'f0', value: null, effectiveness: null, label: '破盾' },
          { id: 'sim_162_3', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 8, effectiveness: 'neutral', label: '8' },
          { id: 'sim_162_4', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 8, effectiveness: 'neutral', label: '8' },
          { id: 'sim_162_5', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 9, effectiveness: 'advantage', label: '9' },
          { id: 'sim_162_6', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 6, effectiveness: 'neutral', label: '6' },
        ],
      });
      const simEvents: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 0, relation: 'neutral', isCrit: false, blockedByShield: 6 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 2, relation: 'neutral', isCrit: false, blockedByShield: 4 },
        { type: 'shield_broken', targetUid: 'f0' },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_knell_ring', damage: 8, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_knell_ring', damage: 8, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 9, relation: 'advantage', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
      ];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 162, phase: 'battle', lastEvents: simEvents },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );

      expect(elemSfxSpy).toHaveBeenCalledTimes(4);
      expect(cueSpy).toHaveBeenCalledTimes(1);
      // Exact causal order: Wave 0 (0ms, prio 0) -> Wave 1 (45ms, prio 0) -> shield-break (45ms, prio 1) -> echo_knell_ring (45ms, prio 2)
      expect(callOrder).toEqual([
        'elem:earth:w0',
        'elem:earth:w1',
        'cue:shield-break',
        'elem:metal:wp',
        'elem:metal:wp',
      ]);

      // Real NightcodexAudio timestamps: Wave 0 @ 4.000s (1.0x), Wave 1 @ 4.045s, shield-break @ 4.067s, echo_knell_ring @ 4.089s
      const earthSubOscs = mockCtx.oscillators.filter(
        (osc) => osc.type === 'sine' && osc.frequency.firstSetValue !== null && osc.frequency.firstSetValue >= 120 && osc.frequency.firstSetValue <= 155,
      );
      expect(earthSubOscs).toHaveLength(2);
      expect(earthSubOscs[0]?.startTime).toBeCloseTo(4.0, 5);
      expect(earthSubOscs[1]?.startTime).toBeCloseTo(4.045, 5);
      const wave0Gain = earthSubOscs[0]?.connectedTargets[0] as MockRecordingGainNode | undefined;
      expect(wave0Gain).toBeInstanceOf(MockRecordingGainNode);
      expect(wave0Gain!.gain.maxLinearTarget).toBeCloseTo(0.182 * 0.48, 5);

      const metalOvertoneOscs = mockCtx.oscillators.filter(
        (osc) => osc.type === 'sine' && osc.frequency.firstSetValue !== null && osc.frequency.firstSetValue >= 1350 && osc.frequency.firstSetValue <= 1500,
      );
      expect(metalOvertoneOscs.length).toBeGreaterThanOrEqual(1);
      expect(metalOvertoneOscs[0]?.startTime).toBeCloseTo(4.089, 5);

      expect(scene.scratchDeferredAudioBeats.size).toBe(0);
      expect(scene.scratchDeferredAoeWaveSfx.length).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('[R8-P1] (d) defers calm-mode (reducedMotion & osReducedStimulus) Hit-0 shield_break behind Hit-1/Target-1 promoted crit so promoted crit fires first at 4.000s (1.0x headroom)', () => {
    const calmModes = [
      { label: 'reducedMotion', osReducedMotion: true, setReducedMotion: true },
      { label: 'osReducedStimulus', osReducedMotion: true, setReducedMotion: false },
    ] as const;

    for (const mode of calmModes) {
      const scene = createBootedScene({ osReducedMotion: mode.osReducedMotion });
      scene.reducedMotion = mode.setReducedMotion;
      try {
        expect(scene.reducedMotion || scene.reducedStimulus, `${mode.label} calm active`).toBe(true);
        const { mockCtx } = attachRecordingAudio(scene, 4.0);
        const callOrder: string[] = [];
        const origElem = scene.audio.playElementalCombatSfx.bind(scene.audio);
        const origCue = scene.audio.playCue.bind(scene.audio);
        const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx').mockImplementation((params) => {
          callOrder.push(`elem:${params.element}:${params.isCrit ? 'crit' : 'hit'}`);
          return origElem(params);
        });
        const cueSpy = vi.spyOn(scene.audio, 'playCue').mockImplementation((cue, opts) => {
          callOrder.push(`cue:${cue}`);
          return origCue(cue, opts);
        });

        const runBase = makeRunBase(763);

        // Case A1: Single-target echo_flute where Hit 0 breaks shield at 0ms and Hit 1 crits at 0ms
        const prevSingleShield = makeThreeFoeBattleView({
          foes: [
            makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 80, shield: 6, isActive: true }),
          ],
        });
        const nextSingleShield = makeThreeFoeBattleView({
          foes: [
            makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 55, shield: 0, isActive: true }),
          ],
          recentEvents: [
            { id: 'sim_163_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 0, effectiveness: 'neutral', label: '0' },
            { id: 'sim_163_1', kind: 'shield_break', sourceId: 'a0', targetId: 'f0', value: null, effectiveness: null, label: '破盾' },
            { id: 'sim_163_2', kind: 'crit', sourceId: 'a0', targetId: 'f0', value: 16, effectiveness: 'neutral', label: '16!' },
            { id: 'sim_163_3', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 9, effectiveness: 'neutral', label: '9' },
          ],
        });
        const singleSim: SimEvent[] = [
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 0, relation: 'neutral', isCrit: false, blockedByShield: 6 },
          { type: 'shield_broken', targetUid: 'f0' },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 16, relation: 'neutral', isCrit: true, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_flute', damage: 9, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        ];

        scene.triggerFeedbackForStep(
          { ...runBase, tick: 163, phase: 'battle', lastEvents: singleSim },
          { ...scene.currentVm, phase: 'battle', battle: nextSingleShield },
          prevSingleShield,
        );

        expect(elemSfxSpy, `${mode.label} A1 1 calm crit voice`).toHaveBeenCalledTimes(1);
        expect(cueSpy, `${mode.label} A1 1 shield-break`).toHaveBeenCalledTimes(1);
        expect(callOrder, `${mode.label} A1 promoted crit before shield-break`).toEqual([
          'elem:wood:crit',
          'cue:shield-break',
        ]);

        const woodBodyOscs = mockCtx.oscillators.filter(
          (osc) => osc.type === 'triangle' && osc.frequency.firstSetValue !== null && osc.frequency.firstSetValue >= 180 && osc.frequency.firstSetValue <= 220,
        );
        expect(woodBodyOscs, `${mode.label} A1 1 wood body`).toHaveLength(1);
        expect(woodBodyOscs[0]?.startTime, `${mode.label} A1 crit at 4.000s`).toBeCloseTo(4.0, 5);
        const woodGain = woodBodyOscs[0]?.connectedTargets[0] as MockRecordingGainNode | undefined;
        expect(woodGain).toBeInstanceOf(MockRecordingGainNode);
        // Unattenuated neutral-light crit wood body peak: 0.194 * 0.48 = 0.09312
        expect(woodGain!.gain.maxLinearTarget, `${mode.label} A1 unattenuated 1.0x headroom`).toBeCloseTo(0.194 * 0.48, 5);

        const a1BreakD5 = mockCtx.oscillators.filter(
          (osc) => osc.type === 'sine' && osc.frequency.firstSetValue !== null && osc.frequency.firstSetValue >= 575 && osc.frequency.firstSetValue <= 605,
        );
        expect(a1BreakD5, `${mode.label} A1 shield-break staggered after crit`).toHaveLength(1);
        expect(a1BreakD5[0]?.startTime).toBeCloseTo(4.022, 5);

        // Case A2: Multi-hit AoE echo_toll where Target-0 Hit-0 breaks shield at 0ms and Target-1 Hit-0 crits at 0ms
        mockCtx.currentTime = 5.0;
        const oscOffsetBeforeA2 = mockCtx.oscillators.length;
        callOrder.length = 0;
        elemSfxSpy.mockClear();
        cueSpy.mockClear();
        const prevAoeShield = makeThreeFoeBattleView({
          foes: [
            makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 80, shield: 5, isActive: true }),
            makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 80, shield: 0, isActive: false }),
          ],
        });
        const nextAoeShield = makeThreeFoeBattleView({
          foes: [
            makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 73, shield: 0, isActive: true }),
            makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 62, shield: 0, isActive: false }),
          ],
          recentEvents: [
            { id: 'sim_164_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 1, effectiveness: 'neutral', label: '1' },
            { id: 'sim_164_1', kind: 'shield_break', sourceId: 'a0', targetId: 'f0', value: null, effectiveness: null, label: '破盾' },
            { id: 'sim_164_2', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 6, effectiveness: 'neutral', label: '6' },
            { id: 'sim_164_3', kind: 'crit', sourceId: 'a0', targetId: 'f1', value: 12, effectiveness: 'neutral', label: '12!' },
            { id: 'sim_164_4', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 6, effectiveness: 'neutral', label: '6' },
          ],
        });
        const aoeSim: SimEvent[] = [
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 1, relation: 'neutral', isCrit: false, blockedByShield: 5 },
          { type: 'shield_broken', targetUid: 'f0' },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 12, relation: 'neutral', isCrit: true, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_toll', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        ];

        scene.triggerFeedbackForStep(
          { ...runBase, tick: 164, phase: 'battle', lastEvents: aoeSim },
          { ...scene.currentVm, phase: 'battle', battle: nextAoeShield },
          prevAoeShield,
        );

        expect(elemSfxSpy, `${mode.label} A2 1 calm AoE crit voice`).toHaveBeenCalledTimes(1);
        expect(cueSpy, `${mode.label} A2 1 shield-break`).toHaveBeenCalledTimes(1);
        expect(callOrder, `${mode.label} A2 promoted AoE crit before shield-break`).toEqual([
          'elem:earth:crit',
          'cue:shield-break',
        ]);

        const a2EarthSubOscs = mockCtx.oscillators
          .slice(oscOffsetBeforeA2)
          .filter(
            (osc) => osc.type === 'sine' && osc.frequency.firstSetValue !== null && osc.frequency.firstSetValue >= 120 && osc.frequency.firstSetValue <= 155,
          );
        expect(a2EarthSubOscs, `${mode.label} A2 1 earth sub`).toHaveLength(1);
        expect(a2EarthSubOscs[0]?.startTime, `${mode.label} A2 crit at 5.000s`).toBeCloseTo(5.0, 5);
        const a2EarthGain = a2EarthSubOscs[0]?.connectedTargets[0] as MockRecordingGainNode | undefined;
        expect(a2EarthGain).toBeInstanceOf(MockRecordingGainNode);
        expect(a2EarthGain!.gain.maxLinearTarget, `${mode.label} A2 unattenuated 1.0x headroom`).toBeCloseTo(0.194 * 0.48, 5);

        const a2BreakD5 = mockCtx.oscillators
          .slice(oscOffsetBeforeA2)
          .filter(
            (osc) => osc.type === 'sine' && osc.frequency.firstSetValue !== null && osc.frequency.firstSetValue >= 575 && osc.frequency.firstSetValue <= 605,
          );
        expect(a2BreakD5, `${mode.label} A2 shield-break staggered after crit`).toHaveLength(1);
        expect(a2BreakD5[0]?.startTime).toBeCloseTo(5.022, 5);

        expect(scene.scratchDeferredAudioBeats.size).toBe(0);
        expect(scene.scratchDeferredAoeWaveSfx.length).toBe(0);
      } finally {
        scene.dispose();
      }
    }
  });
});
