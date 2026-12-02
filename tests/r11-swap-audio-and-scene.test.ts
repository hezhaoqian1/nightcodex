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

import {
  NightcodexAudio,
  PENTATONIC_D_HZ,
  mapBattleEventToSfx,
} from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  BATTLE_FIXED_ANCHORS,
  BATTLE_STAGE_SLOTS,
  VIEWPORT,
  type Point2D,
} from '../src/render/coords';
import type { ElementId } from '../src/render/palette';
import type { BattleVfxDirector, VfxTriggerContext } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type RunState, type SimEvent } from '../src/sim/index';
import type { BattleEventView, BattleView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Deterministic Mock WebAudio Harness (strict TS, zero `any`)
// =============================================================================

type ParamEventKind =
  | 'setValueAtTime'
  | 'linearRampToValueAtTime'
  | 'exponentialRampToValueAtTime'
  | 'cancelAndHoldAtTime'
  | 'cancelScheduledValues';

interface RecordedParamEvent {
  readonly kind: ParamEventKind;
  readonly value: number | null;
  readonly time: number;
}

interface ScheduledPoint {
  readonly kind: 'set' | 'linear' | 'exp' | 'hold';
  readonly value: number;
  readonly time: number;
}

class MockAudioParam {
  public readonly name: string;
  public readonly events: RecordedParamEvent[] = [];
  private readonly getCurrentTime: () => number;
  private intrinsicValue: number;
  private schedule: ScheduledPoint[] = [];

  constructor(name: string, defaultValue: number, getCurrentTime: () => number) {
    this.name = name;
    this.intrinsicValue = defaultValue;
    this.getCurrentTime = getCurrentTime;
  }

  public get value(): number {
    return this.evaluateAt(this.getCurrentTime());
  }

  public set value(next: number) {
    if (!Number.isFinite(next)) {
      throw new RangeError(`Invalid AudioParam.value (${next}) on ${this.name}`);
    }
    this.intrinsicValue = next;
  }

  public setValueAtTime(value: number, startTime: number): MockAudioParam {
    this.insertPoint({ kind: 'set', value, time: startTime });
    this.events.push({ kind: 'setValueAtTime', value, time: startTime });
    return this;
  }

  public linearRampToValueAtTime(value: number, endTime: number): MockAudioParam {
    this.insertPoint({ kind: 'linear', value, time: endTime });
    this.events.push({ kind: 'linearRampToValueAtTime', value, time: endTime });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, endTime: number): MockAudioParam {
    if (!Number.isFinite(value) || value <= 0) {
      throw new RangeError(`Invalid exp ramp value (${value}) on ${this.name}`);
    }
    this.insertPoint({ kind: 'exp', value, time: endTime });
    this.events.push({ kind: 'exponentialRampToValueAtTime', value, time: endTime });
    return this;
  }

  public cancelAndHoldAtTime(cancelTime: number): MockAudioParam {
    const held = this.evaluateAt(cancelTime);
    this.schedule = this.schedule.filter((pt) => pt.time <= cancelTime);
    this.insertPoint({ kind: 'hold', value: held, time: cancelTime });
    this.events.push({ kind: 'cancelAndHoldAtTime', value: null, time: cancelTime });
    return this;
  }

  public cancelScheduledValues(cancelTime: number): MockAudioParam {
    this.schedule = this.schedule.filter((pt) => pt.time < cancelTime);
    this.events.push({ kind: 'cancelScheduledValues', value: null, time: cancelTime });
    return this;
  }

  public evaluateAt(timeSec: number): number {
    const safeTime = Number.isFinite(timeSec) && timeSec >= 0 ? timeSec : 0;
    let prevValue = this.intrinsicValue;
    let prevTime = 0;

    for (const point of this.schedule) {
      if (point.time <= safeTime) {
        prevValue = point.value;
        prevTime = point.time;
        continue;
      }
      if (point.kind === 'linear') {
        if (point.time <= prevTime) return point.value;
        const frac = (safeTime - prevTime) / (point.time - prevTime);
        return prevValue + (point.value - prevValue) * frac;
      }
      if (point.kind === 'exp') {
        if (point.time <= prevTime || prevValue <= 0 || point.value <= 0) return point.value;
        const frac = (safeTime - prevTime) / (point.time - prevTime);
        return prevValue * Math.pow(point.value / prevValue, frac);
      }
      return prevValue;
    }
    return prevValue;
  }

  private insertPoint(point: ScheduledPoint): void {
    this.schedule.push(point);
    this.schedule.sort((a, b) => a.time - b.time);
  }
}

type ConnectionTarget = MockAudioNode | MockAudioParam;

class MockAudioNode {
  public readonly nodeKind: string;
  public readonly activeConnections = new Set<ConnectionTarget>();
  public readonly connectionHistory: ConnectionTarget[] = [];
  public disconnectCount = 0;

  constructor(nodeKind: string) {
    this.nodeKind = nodeKind;
  }

  public connect<T extends ConnectionTarget>(destination: T): T {
    this.activeConnections.add(destination);
    this.connectionHistory.push(destination);
    return destination;
  }

  public disconnect(): void {
    this.disconnectCount += 1;
    this.activeConnections.clear();
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain: MockAudioParam;
  constructor(getCurrentTime: () => number) {
    super('gain');
    this.gain = new MockAudioParam('gain', 1, getCurrentTime);
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency: MockAudioParam;
  public readonly Q: MockAudioParam;
  constructor(getCurrentTime: () => number) {
    super('biquadFilter');
    this.frequency = new MockAudioParam('frequency', 350, getCurrentTime);
    this.Q = new MockAudioParam('Q', 1, getCurrentTime);
  }
}

class MockDynamicsCompressorNode extends MockAudioNode {
  public readonly threshold: MockAudioParam;
  public readonly knee: MockAudioParam;
  public readonly ratio: MockAudioParam;
  public readonly attack: MockAudioParam;
  public readonly release: MockAudioParam;
  constructor(getCurrentTime: () => number) {
    super('compressor');
    this.threshold = new MockAudioParam('threshold', -24, getCurrentTime);
    this.knee = new MockAudioParam('knee', 30, getCurrentTime);
    this.ratio = new MockAudioParam('ratio', 12, getCurrentTime);
    this.attack = new MockAudioParam('attack', 0.003, getCurrentTime);
    this.release = new MockAudioParam('release', 0.25, getCurrentTime);
  }
}

interface MockScheduledSource extends MockAudioNode {
  onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null;
  readonly started: boolean;
  readonly startTime: number | null;
  readonly stopTime: number | null;
  triggerEnded(): void;
}

class MockOscillatorNode extends MockAudioNode implements MockScheduledSource {
  public type: OscillatorType = 'sine';
  public readonly frequency: MockAudioParam;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public stopTime: number | null = null;
  public ended = false;
  private readonly getCurrentTime: () => number;

  constructor(getCurrentTime: () => number) {
    super('oscillator');
    this.getCurrentTime = getCurrentTime;
    this.frequency = new MockAudioParam('frequency', 440, getCurrentTime);
  }

  public start(when = 0): void {
    this.started = true;
    this.startTime = when;
  }

  public stop(when?: number): void {
    if (when !== undefined || this.stopTime === null) {
      this.stopTime = when ?? this.getCurrentTime();
    }
  }

  public triggerEnded(): void {
    if (this.ended) return;
    this.ended = true;
    const h = this.onended;
    if (h !== null) {
      h.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
  }
}

class MockAudioBuffer {
  public readonly numberOfChannels: number;
  public readonly length: number;
  public readonly sampleRate: number;
  public readonly duration: number;
  private readonly channels: Float32Array[];

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }

  public getChannelData(ch: number): Float32Array {
    return this.channels[ch]!;
  }
}

class MockAudioBufferSourceNode extends MockAudioNode implements MockScheduledSource {
  public buffer: MockAudioBuffer | null = null;
  public loop = false;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public startOffset: number | null = null;
  public startDuration: number | undefined = undefined;
  public stopTime: number | null = null;
  public ended = false;
  private readonly getCurrentTime: () => number;

  constructor(getCurrentTime: () => number) {
    super('bufferSource');
    this.getCurrentTime = getCurrentTime;
  }

  public start(when = 0, offset = 0, duration?: number): void {
    this.started = true;
    this.startTime = when;
    this.startOffset = offset;
    this.startDuration = duration;
  }

  public stop(when?: number): void {
    if (when !== undefined || this.stopTime === null) {
      this.stopTime = when ?? this.getCurrentTime();
    }
  }

  public triggerEnded(): void {
    if (this.ended) return;
    this.ended = true;
    const h = this.onended;
    if (h !== null) {
      h.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
    }
  }
}

class MockAudioContext {
  public state: AudioContextState = 'running';
  public currentTime = 2.0;
  public readonly sampleRate = 44100;
  public readonly destination = new MockAudioNode('destination');
  public readonly gains: MockGainNode[] = [];
  public readonly compressors: MockDynamicsCompressorNode[] = [];
  public readonly biquadFilters: MockBiquadFilterNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockAudioBufferSourceNode[] = [];
  public readonly allNodes: MockAudioNode[] = [];

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }

  public advanceTime(deltaSec: number): void {
    this.currentTime += deltaSec;
  }

  public resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }

  public createGain(): MockGainNode {
    const node = new MockGainNode(() => this.currentTime);
    this.gains.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createDynamicsCompressor(): MockDynamicsCompressorNode {
    const node = new MockDynamicsCompressorNode(() => this.currentTime);
    this.compressors.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    const node = new MockBiquadFilterNode(() => this.currentTime);
    this.biquadFilters.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createOscillator(): MockOscillatorNode {
    const node = new MockOscillatorNode(() => this.currentTime);
    this.oscillators.push(node);
    this.allNodes.push(node);
    return node;
  }

  public createBuffer(channels: number, length: number, sampleRate: number): MockAudioBuffer {
    return new MockAudioBuffer(channels, length, sampleRate);
  }

  public createBufferSource(): MockAudioBufferSourceNode {
    const node = new MockAudioBufferSourceNode(() => this.currentTime);
    this.bufferSources.push(node);
    this.allNodes.push(node);
    return node;
  }

  public getSfxGain(): MockGainNode {
    const compressor = this.compressors[0]!;
    const masterGain = this.gains.find((g) => g.connectionHistory.includes(compressor))!;
    const busFeeders = this.gains.filter(
      (g) => g !== masterGain && g.connectionHistory.includes(masterGain),
    );
    return busFeeders.find((g) => Math.abs(g.gain.evaluateAt(0) - 0.7) < 1e-6)!;
  }
}

interface CapturedVoice {
  readonly played: boolean;
  readonly nodes: readonly MockAudioNode[];
  readonly oscs: readonly MockOscillatorNode[];
  readonly bufs: readonly MockAudioBufferSourceNode[];
  readonly filters: readonly MockBiquadFilterNode[];
  readonly gains: readonly MockGainNode[];
  readonly sources: readonly MockScheduledSource[];
  readonly minStartTime: number;
  readonly maxEndTime: number;
}

function captureSwapVoice(
  mockCtx: MockAudioContext,
  invoke: () => boolean,
): CapturedVoice {
  const baseNodes = mockCtx.allNodes.length;
  const baseOscs = mockCtx.oscillators.length;
  const baseBufs = mockCtx.bufferSources.length;
  const baseFilters = mockCtx.biquadFilters.length;
  const baseGains = mockCtx.gains.length;

  const played = invoke();

  const nodes = mockCtx.allNodes.slice(baseNodes);
  const oscs = mockCtx.oscillators.slice(baseOscs);
  const bufs = mockCtx.bufferSources.slice(baseBufs);
  const filters = mockCtx.biquadFilters.slice(baseFilters);
  const gains = mockCtx.gains.slice(baseGains);
  const sources: MockScheduledSource[] = [...oscs, ...bufs];

  const startTimes = sources.map((s) => s.startTime ?? Number.POSITIVE_INFINITY);
  const endTimes = [
    ...oscs.map((o) => o.stopTime ?? 0),
    ...bufs.map((b) => (b.startTime ?? 0) + (b.startDuration ?? 0)),
  ];

  return {
    played,
    nodes,
    oscs,
    bufs,
    filters,
    gains,
    sources,
    minStartTime: startTimes.length > 0 ? Math.min(...startTimes) : 0,
    maxEndTime: endTimes.length > 0 ? Math.max(...endTimes) : 0,
  };
}

function measureCombinedPeakIntoSfxBus(
  sfxGain: MockGainNode,
  voice: CapturedVoice,
): number {
  const busFeeders = voice.gains.filter((g) => g.connectionHistory.includes(sfxGain));
  if (busFeeders.length === 0) return 0;
  let peak = 0;
  const t0 = voice.minStartTime;
  const t1 = Math.max(t0 + 0.001, voice.maxEndTime);
  const step = 0.001;
  for (let t = t0; t <= t1 + 1e-6; t += step) {
    let sum = 0;
    for (const g of busFeeders) {
      sum += Math.max(0, g.gain.evaluateAt(t));
    }
    if (sum > peak) peak = sum;
  }
  return peak;
}

// =============================================================================
// Minimal Headless DOM & ExploreScene Harness (strict TS, zero `any`)
// =============================================================================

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
    location: { search: '?new=1&seed=20261202' },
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

function makeBattleView(overrides?: Partial<BattleView>): BattleView {
  return {
    turn: 1,
    isBoss: false,
    allies: [
      makeUnit({ instanceId: 'a0', element: 'metal', row: 'front', isActive: true }),
      makeUnit({
        instanceId: 'a1',
        speciesId: 'ember_candle',
        name: '残烛兽',
        clan: 'ember',
        element: 'fire',
        row: 'back',
        isActive: false,
      }),
      makeUnit({
        instanceId: 'a2',
        speciesId: 'seal_stone',
        name: '镇石兽',
        clan: 'seal',
        element: 'earth',
        row: 'back',
        isActive: false,
      }),
    ],
    foes: [
      makeUnit({
        instanceId: 'f0',
        speciesId: 'corrode_moss',
        name: '腐苔兽',
        clan: 'corrode',
        element: 'wood',
        side: 'foe',
        row: 'front',
        isActive: true,
      }),
    ],
    activeSkills: [],
    binding: null,
    recentEvents: [],
    ...overrides,
  };
}

function pointDist(a: Point2D | undefined, b: Point2D | undefined): number {
  if (a === undefined || b === undefined) return 0;
  return Math.hypot(a.x - b.x, a.y - b.y);
}

afterEach(() => {
  vi.restoreAllMocks();
  activeRestoreEnv?.();
  activeRestoreEnv = null;
});

// =============================================================================
// Upgrade 1: Scene Swap Endpoint & Element Plumbing (`src/scenes/ExploreScene.ts`)
// =============================================================================

describe('R11 Track B Upgrade 1: ExploreScene swap endpoint separation & incoming element plumbing', () => {
  it('resolves exact pre-swap back-row slot ([2] and [3], >= 100px from swapLanding) and incoming ally element into both vfx.trigger and audio.playCue', () => {
    const scene = createBootedScene();
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const playCueSpy = vi.spyOn(scene.audio, 'playCue');
      const runBase = createRun(1101, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      const prevBattle = makeBattleView();

      // (a) Swap front a0 (metal) -> back slot [2] a1 (fire) at allyBackSlots[0]
      const swapEv1: BattleEventView = {
        id: 'sim_5_0',
        kind: 'swap',
        sourceId: 'a0',
        targetId: 'a1',
        value: 1,
        effectiveness: null,
        label: '换阵',
      };
      const nextBattle1 = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'metal', row: 'back', isActive: false }),
          makeUnit({
            instanceId: 'a1',
            speciesId: 'ember_candle',
            name: '残烛兽',
            clan: 'ember',
            element: 'fire',
            row: 'front',
            isActive: true,
          }),
          makeUnit({
            instanceId: 'a2',
            speciesId: 'seal_stone',
            name: '镇石兽',
            clan: 'seal',
            element: 'earth',
            row: 'back',
            isActive: false,
          }),
        ],
        recentEvents: [swapEv1],
      });
      const simEv1: SimEvent[] = [{ type: 'active_switched', fromIndex: 0, toIndex: 1 }];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 5, phase: 'battle', lastEvents: simEv1 },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle1 },
        prevBattle,
      );

      expect(vfxSpy).toHaveBeenCalledTimes(1);
      const ctx1 = vfxSpy.mock.calls[0]?.[1] as VfxTriggerContext | undefined;
      expect(ctx1?.sourcePos).toEqual(BATTLE_FIXED_ANCHORS.swapLanding);
      expect(ctx1?.targetPos).toEqual(BATTLE_STAGE_SLOTS.allyBackSlots[0]);
      expect(pointDist(ctx1?.sourcePos, ctx1?.targetPos)).toBeGreaterThanOrEqual(100);
      expect(ctx1?.element).toBe('fire');

      const swapCue1 = playCueSpy.mock.calls.find(([cue]) => cue === 'unit-swap');
      expect(swapCue1?.[1]).toMatchObject({ element: 'fire' });

      // (b) Swap front a0 (metal) -> back slot [3] a2 (earth) at allyBackSlots[1]
      vfxSpy.mockClear();
      playCueSpy.mockClear();
      const swapEv2: BattleEventView = {
        id: 'sim_6_0',
        kind: 'swap',
        sourceId: 'a0',
        targetId: 'a2',
        value: 2,
        effectiveness: null,
        label: '换阵',
      };
      const nextBattle2 = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'metal', row: 'back', isActive: false }),
          makeUnit({
            instanceId: 'a1',
            speciesId: 'ember_candle',
            name: '残烛兽',
            clan: 'ember',
            element: 'fire',
            row: 'back',
            isActive: false,
          }),
          makeUnit({
            instanceId: 'a2',
            speciesId: 'seal_stone',
            name: '镇石兽',
            clan: 'seal',
            element: 'earth',
            row: 'front',
            isActive: true,
          }),
        ],
        recentEvents: [swapEv2],
      });
      const simEv2: SimEvent[] = [{ type: 'active_switched', fromIndex: 0, toIndex: 2 }];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 6, phase: 'battle', lastEvents: simEv2 },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle2 },
        prevBattle,
      );

      expect(vfxSpy).toHaveBeenCalledTimes(1);
      const ctx2 = vfxSpy.mock.calls[0]?.[1] as VfxTriggerContext | undefined;
      expect(ctx2?.sourcePos).toEqual(BATTLE_FIXED_ANCHORS.swapLanding);
      expect(ctx2?.targetPos).toEqual(BATTLE_STAGE_SLOTS.allyBackSlots[1]);
      expect(pointDist(ctx2?.sourcePos, ctx2?.targetPos)).toBeGreaterThanOrEqual(100);
      expect(ctx2?.element).toBe('earth');

      const swapCue2 = playCueSpy.mock.calls.find(([cue]) => cue === 'unit-swap');
      expect(swapCue2?.[1]).toMatchObject({ element: 'earth' });
    } finally {
      scene.dispose();
    }
  });

  it('never collapses swap sourcePos and targetPos when prevBattleView is post-swap, null, or has reversed sourceId/targetId', () => {
    const scene = createBootedScene();
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const runBase = createRun(1102, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      const postSwapBattle = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'metal', row: 'back', isActive: false }),
          makeUnit({ instanceId: 'a1', element: 'water', row: 'front', isActive: true }),
          makeUnit({ instanceId: 'a2', element: 'wood', row: 'back', isActive: false }),
        ],
        recentEvents: [
          {
            id: 'sim_10_0',
            kind: 'swap',
            sourceId: 'a0',
            targetId: 'a1',
            value: 1,
            effectiveness: null,
            label: '换阵',
          },
        ],
      });

      // (a) Post-swap battle accidentally passed as prevBattleView: a1 is ALREADY at allyFront!
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 10, phase: 'battle', lastEvents: [{ type: 'active_switched', fromIndex: 0, toIndex: 1 }] },
        { ...scene.currentVm, phase: 'battle', battle: postSwapBattle },
        postSwapBattle,
      );
      const ctxPostPrev = vfxSpy.mock.calls[0]?.[1] as VfxTriggerContext | undefined;
      expect(ctxPostPrev?.sourcePos).toEqual(BATTLE_FIXED_ANCHORS.swapLanding);
      expect(pointDist(ctxPostPrev?.sourcePos, ctxPostPrev?.targetPos)).toBeGreaterThanOrEqual(100);
      expect(ctxPostPrev?.targetPos).toEqual(BATTLE_STAGE_SLOTS.allyBackSlots[0]);
      expect(ctxPostPrev?.element).toBe('water');

      // (b) prevBattleView === null with outgoing ally a2 in allyBackSlots[1]
      vfxSpy.mockClear();
      const postSwapNullPrev = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a1', element: 'wood', row: 'back', isActive: false }),
          makeUnit({ instanceId: 'a0', element: 'fire', row: 'front', isActive: true }),
          makeUnit({ instanceId: 'a2', element: 'earth', row: 'back', isActive: false }),
        ],
        recentEvents: [
          {
            id: 'sim_11_0',
            kind: 'swap',
            sourceId: 'a2',
            targetId: 'a0',
            value: 1,
            effectiveness: null,
            label: '换阵',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 11, phase: 'battle', lastEvents: [{ type: 'active_switched', fromIndex: 2, toIndex: 1 }] },
        { ...scene.currentVm, phase: 'battle', battle: postSwapNullPrev },
        null,
      );
      const ctxNullPrev = vfxSpy.mock.calls[0]?.[1] as VfxTriggerContext | undefined;
      expect(ctxNullPrev?.sourcePos).toEqual(BATTLE_FIXED_ANCHORS.swapLanding);
      expect(ctxNullPrev?.targetPos).toEqual(BATTLE_STAGE_SLOTS.allyBackSlots[1]);
      expect(pointDist(ctxNullPrev?.sourcePos, ctxNullPrev?.targetPos)).toBeGreaterThanOrEqual(100);
      expect(ctxNullPrev?.element).toBe('fire');

      // (c) Inverted sourceId/targetId where targetId ('a0') was at allyFront in prevBattleView
      vfxSpy.mockClear();
      const prevForInverted = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'metal', row: 'front', isActive: true }),
          makeUnit({ instanceId: 'a1', element: 'wood', row: 'back', isActive: false }),
        ],
      });
      const nextForInverted = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a1', element: 'wood', row: 'front', isActive: true }),
          makeUnit({ instanceId: 'a0', element: 'metal', row: 'back', isActive: false }),
        ],
        recentEvents: [
          {
            id: 'sim_12_0',
            kind: 'swap',
            sourceId: 'a1',
            targetId: 'a0',
            value: null,
            effectiveness: null,
            label: '换阵',
          },
        ],
      });
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 12, phase: 'battle', lastEvents: [{ type: 'active_switched', fromIndex: 0, toIndex: 1 }] },
        { ...scene.currentVm, phase: 'battle', battle: nextForInverted },
        prevForInverted,
      );
      const ctxInverted = vfxSpy.mock.calls[0]?.[1] as VfxTriggerContext | undefined;
      expect(ctxInverted?.sourcePos).toEqual(BATTLE_FIXED_ANCHORS.swapLanding);
      expect(ctxInverted?.targetPos).toEqual(BATTLE_STAGE_SLOTS.allyBackSlots[0]);
      expect(pointDist(ctxInverted?.sourcePos, ctxInverted?.targetPos)).toBeGreaterThanOrEqual(100);
    } finally {
      scene.dispose();
    }
  });

  it('passes incoming ally element on explore-phase active_switched and syncs reducedStimulus into audio', () => {
    const scene = createBootedScene({ osReducedMotion: true });
    try {
      const audioWithReduced = scene.audio as NightcodexAudio & {
        isReducedStimulus?: () => boolean;
      };
      expect(typeof audioWithReduced.isReducedStimulus).toBe('function');
      expect(audioWithReduced.isReducedStimulus?.()).toBe(true);

      const playCueSpy = vi.spyOn(scene.audio, 'playCue');
      const runBase = createRun(1103, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });
      const incomingElem = runBase.party.members[1]?.element;
      expect(incomingElem).toBeDefined();

      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 2,
          phase: 'explore',
          lastEvents: [{ type: 'active_switched', fromIndex: 0, toIndex: 1 }],
        },
        { ...scene.currentVm, phase: 'explore', battle: null },
        null,
      );

      expect(playCueSpy).toHaveBeenCalledWith('unit-swap', { element: incomingElem });
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Upgrade 2: Crisp Two-Step Tactical Swap Cue (`src/audio/synth.ts`)
// =============================================================================

describe('R11 Track B Upgrade 2: Two-stage tactical unit-swap audio cue', () => {
  it('synthesizes a two-stage tactical cue (Stage 1 whoosh/slide at t=0 <= 0.14 + Stage 2 triangle chime & high-Q tick at t+55ms) within <= 180ms and <= 0.26 combined peak', () => {
    expect(mapBattleEventToSfx({ kind: 'swap', effectiveness: null, value: 1 })).toBe('unit-swap');

    const mockCtx = new MockAudioContext();
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const sfxGain = mockCtx.getSfxGain();

    const t0 = mockCtx.currentTime;
    const voice = captureSwapVoice(mockCtx, () => audio.playCue('unit-swap', { element: 'metal' }));
    expect(voice.played).toBe(true);

    // Stage 1: bandpass cloth/air whoosh at t0 (~75-80ms, gain <= 0.14)
    const stage1Buf = voice.bufs[0];
    expect(stage1Buf).toBeDefined();
    expect(stage1Buf?.startTime).toBeCloseTo(t0, 6);
    expect(stage1Buf?.startDuration ?? 0).toBeGreaterThanOrEqual(0.06);
    expect(stage1Buf?.startDuration ?? 0).toBeLessThanOrEqual(0.09);
    const stage1Bp = voice.filters.find((f) => f.type === 'bandpass' && f.Q.value < 4);
    expect(stage1Bp).toBeDefined();
    const stage1Peak = Math.max(...(voice.gains[0]?.gain.events.map((e) => e.value ?? 0) ?? [0]));
    expect(stage1Peak).toBeGreaterThan(0);
    expect(stage1Peak).toBeLessThanOrEqual(0.14);

    // Stage 2: grounded tactile jade-stone landing triangle chime at t0 + 55ms (~65ms duration)
    const landOsc = voice.oscs.find((o) => o.type === 'triangle');
    expect(landOsc).toBeDefined();
    expect(landOsc?.startTime).toBeCloseTo(t0 + 0.055, 6);
    expect((landOsc?.stopTime ?? 0) - (landOsc?.startTime ?? 0)).toBeCloseTo(0.065, 3);

    // Stage 2: crisp high-Q tick at t0 + 55ms
    const tickFilter = voice.filters.find((f) => f.type === 'bandpass' && f.Q.value >= 5);
    expect(tickFilter).toBeDefined();
    const tickBuf = voice.bufs.find(
      (b) => b.startTime !== null && Math.abs(b.startTime - (t0 + 0.055)) < 1e-6,
    );
    expect(tickBuf).toBeDefined();

    // Total duration <= 180ms and true combined peak entering sfxGain <= 0.26
    expect(voice.maxEndTime - t0).toBeLessThanOrEqual(0.18 + 1e-6);
    const combinedPeak = measureCombinedPeakIntoSfxBus(sfxGain, voice);
    expect(combinedPeak).toBeGreaterThan(0.03);
    expect(combinedPeak).toBeLessThanOrEqual(0.26);

    // Leak-free onended disposal of every source and intermediate node
    for (const src of voice.sources) {
      expect(src.onended).not.toBeNull();
      src.triggerEnded();
    }
    for (const node of voice.nodes) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.activeConnections.size).toBe(0);
    }

    audio.dispose();
  });

  it('pitch-tints Stage 2 landing chime and crisp tick distinctly across all 5 elements (earth lowest < water < wood < fire < metal highest)', () => {
    const mockCtx = new MockAudioContext();
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const elements: readonly ElementId[] = ['earth', 'water', 'wood', 'fire', 'metal'];
    const landingPitches: number[] = [];
    const tickFreqs: number[] = [];

    for (const element of elements) {
      mockCtx.advanceTime(0.5);
      const t0 = mockCtx.currentTime;
      const voice = captureSwapVoice(mockCtx, () => audio.playCue('unit-swap', { element }));
      expect(voice.played, element).toBe(true);

      const landOsc = voice.oscs.find((o) => o.type === 'triangle');
      expect(landOsc, `${element} triangle landing osc`).toBeDefined();
      landingPitches.push(landOsc!.frequency.evaluateAt(t0 + 0.055));

      const tickBp = voice.filters.find((f) => f.type === 'bandpass' && f.Q.value >= 5);
      expect(tickBp, `${element} high-Q tick filter`).toBeDefined();
      tickFreqs.push(tickBp!.frequency.evaluateAt(t0 + 0.055));
    }

    expect(landingPitches).toEqual([
      PENTATONIC_D_HZ.D4,
      PENTATONIC_D_HZ.F4,
      PENTATONIC_D_HZ.G4,
      PENTATONIC_D_HZ.A4,
      PENTATONIC_D_HZ.D5,
    ]);
    for (let i = 1; i < elements.length; i += 1) {
      expect(landingPitches[i]!, `pitch[${i}] > pitch[${i - 1}]`).toBeGreaterThan(
        landingPitches[i - 1]!,
      );
      expect(tickFreqs[i]!, `tick[${i}] > tick[${i - 1}]`).toBeGreaterThan(tickFreqs[i - 1]!);
    }

    audio.dispose();
  });

  it('respects mute, delaySec, reducedStimulus calm softening, and MAX_ACTIVE_VOICES=24 cleanup', () => {
    const mockCtx = new MockAudioContext();
    const audio = new NightcodexAudio({ createContext: () => mockCtx.asAudioContext() });
    expect(audio.unlock()).toBe(true);
    const sfxGain = mockCtx.getSfxGain();

    // 1. Muted no-op spawns 0 nodes
    audio.setMuted(true);
    const mutedVoice = captureSwapVoice(mockCtx, () =>
      audio.playCue('unit-swap', { element: 'fire' }),
    );
    expect(mutedVoice.played).toBe(false);
    expect(mutedVoice.nodes).toHaveLength(0);
    audio.setMuted(false);

    // 2. delaySec shifts both Stage 1 and Stage 2 cleanly and keeps pre-start gains at MIN_EXP_GAIN
    const tDelayBase = mockCtx.currentTime;
    const delayed = captureSwapVoice(mockCtx, () =>
      audio.playCue('unit-swap', { element: 'water', delaySec: 0.25 }),
    );
    expect(delayed.played).toBe(true);
    expect(delayed.bufs[0]?.startTime).toBeCloseTo(tDelayBase + 0.25, 6);
    const delayedLandOsc = delayed.oscs.find((o) => o.type === 'triangle');
    expect(delayedLandOsc?.startTime).toBeCloseTo(tDelayBase + 0.25 + 0.055, 6);
    for (const g of delayed.gains) {
      expect(g.gain.value).toBeCloseTo(0.0001, 6);
    }

    // 3. Normal vs reducedStimulus (via option AND via setReducedStimulus)
    mockCtx.advanceTime(0.6);
    const normal = captureSwapVoice(mockCtx, () =>
      audio.playCue('unit-swap', { element: 'metal' }),
    );
    const normalPeak = measureCombinedPeakIntoSfxBus(sfxGain, normal);

    mockCtx.advanceTime(0.6);
    const reducedAudio = audio as NightcodexAudio & {
      setReducedStimulus?: (enabled: boolean) => void;
    };
    expect(typeof reducedAudio.setReducedStimulus).toBe('function');
    reducedAudio.setReducedStimulus?.(true);
    const calm = captureSwapVoice(mockCtx, () =>
      audio.playCue('unit-swap', { element: 'metal' }),
    );
    expect(calm.played).toBe(true);
    const calmPeak = measureCombinedPeakIntoSfxBus(sfxGain, calm);
    expect(calmPeak).toBeGreaterThan(0);
    expect(calmPeak).toBeLessThan(normalPeak);
    // Calm mode omits the sharp high-Q transient click
    const calmHighQTick = calm.filters.find((f) => f.type === 'bandpass' && f.Q.value >= 5);
    expect(calmHighQTick).toBeUndefined();
    reducedAudio.setReducedStimulus?.(false);

    // 4. Voice cap: spawning 30 swap voices across windows evicts oldest cleanly via MAX_ACTIVE_VOICES=24
    const burstVoices: CapturedVoice[] = [];
    for (let i = 0; i < 30; i += 1) {
      mockCtx.advanceTime(0.35);
      const v = captureSwapVoice(mockCtx, () =>
        audio.playBattleEvent({ kind: 'swap', effectiveness: null, value: 1 }, 'wood'),
      );
      expect(v.played).toBe(true);
      burstVoices.push(v);
    }
    // Earliest evicted voices must already be disconnected with 0 leaked connections
    for (let i = 0; i < 6; i += 1) {
      const evicted = burstVoices[i]!;
      for (const node of evicted.nodes) {
        expect(node.activeConnections.size).toBe(0);
      }
    }

    audio.dispose();
    // After dispose, every single voice node from all 30 bursts is cleanly disconnected
    for (const v of burstVoices) {
      for (const node of v.nodes) {
        expect(node.activeConnections.size).toBe(0);
      }
    }
  });
});
