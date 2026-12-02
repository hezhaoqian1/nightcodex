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

import { NightcodexAudio, type SfxCueId } from '../src/audio/synth';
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

  public maxScheduledValue(): number {
    let best = this.intrinsicValue;
    for (const ev of this.events) {
      if (ev.value !== null && ev.value > best) {
        best = ev.value;
      }
    }
    return best;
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

function captureVoice(mockCtx: MockAudioContext, invoke: () => boolean): CapturedVoice {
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

function collectSourceGainChainsToTarget(
  source: MockAudioNode,
  target: MockAudioNode,
): readonly (readonly MockGainNode[])[] {
  const chains: MockGainNode[][] = [];
  const walk = (
    node: MockAudioNode,
    gains: readonly MockGainNode[],
    visited: Set<MockAudioNode>,
  ): void => {
    if (node === target) {
      chains.push([...gains]);
      return;
    }
    if (visited.has(node)) return;
    visited.add(node);
    const nextGains = node instanceof MockGainNode ? [...gains, node] : gains;
    for (const dest of node.connectionHistory) {
      if (dest instanceof MockAudioNode) {
        walk(dest, nextGains, visited);
      }
    }
    visited.delete(node);
  };
  walk(source, [], new Set<MockAudioNode>());
  return chains;
}

function measureSummedPeakIntoSfxBus(mockCtx: MockAudioContext, voice: CapturedVoice): number {
  const sfxGain = mockCtx.getSfxGain();
  interface ActiveBranch {
    readonly start: number;
    readonly end: number;
    readonly gains: readonly MockGainNode[];
  }
  const branches: ActiveBranch[] = [];
  const sampleTimes = new Set<number>();
  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = 0;

  for (const src of voice.sources) {
    const start = src.startTime ?? 0;
    const end =
      src instanceof MockAudioBufferSourceNode
        ? start + (src.startDuration ?? 0)
        : (src.stopTime ?? start);
    if (end <= start) continue;
    minStart = Math.min(minStart, start);
    maxEnd = Math.max(maxEnd, end);
    for (const gains of collectSourceGainChainsToTarget(src, sfxGain)) {
      branches.push({ start, end, gains });
      sampleTimes.add(start);
      for (const g of gains) {
        for (const ev of g.gain.events) {
          if (ev.time >= start && ev.time <= end) {
            sampleTimes.add(ev.time);
          }
        }
      }
    }
  }
  if (branches.length === 0 || !Number.isFinite(minStart)) return 0;
  for (let t = minStart; t <= maxEnd + 1e-9; t += 0.001) {
    sampleTimes.add(t);
  }
  let peak = 0;
  for (const t of sampleTimes) {
    let sum = 0;
    for (const b of branches) {
      if (t < b.start - 1e-9 || t > b.end + 1e-9) continue;
      let product = 1;
      for (const g of b.gains) {
        product *= Math.max(0, g.gain.evaluateAt(t));
      }
      sum += product;
    }
    if (sum > peak) peak = sum;
  }
  return peak;
}

/**
 * Returns the tightest (lowest) peak lowpass cutoff Hz along the active audio path
 * into `sfxGain` across the voice's filters (the effective HF ceiling entering the bus).
 */
function resolveEffectiveLowpassCutoffHz(voice: CapturedVoice): number {
  const lowpasses = voice.filters.filter((f) => f.type === 'lowpass');
  if (lowpasses.length === 0) return Number.POSITIVE_INFINITY;
  return Math.min(...lowpasses.map((f) => f.frequency.maxScheduledValue()));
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
  triggerBattleEventFeedback(
    battleEv: BattleEventView,
    battle: BattleView,
    posById: ReadonlyMap<string, Point2D>,
    fallbackPosById: ReadonlyMap<string, Point2D>,
    prevPosById: ReadonlyMap<string, Point2D>,
    elemById: ReadonlyMap<string, ElementId>,
    skipAudio?: boolean,
    audioDelaySec?: number,
    motionDelayMs?: number,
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

afterEach(() => {
  vi.restoreAllMocks();
  activeRestoreEnv?.();
  activeRestoreEnv = null;
});

// =============================================================================
// Defect 1 [P1-1]: Battle `swap` advances `exchangeBeat` cleanly
// =============================================================================

describe('R12 Audit [P1-1]: Battle swap exchangeBeat separation', () => {
  it('staggers [swap(a0 -> a1), hit(f0 -> a1)] so swap fires at Beat 0 (0ms/0s) and enemy counterattack lands at Beat 1 (>=200ms / >=0.2s)', () => {
    const scene = createBootedScene();
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const playCueSpy = vi.spyOn(scene.audio, 'playCue');
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const runBase = createRun(1201, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      const prevBattle = makeBattleView();
      const nextBattle = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'metal', row: 'back', isActive: false }),
          makeUnit({ instanceId: 'a1', element: 'fire', row: 'front', isActive: true, hp: 66 }),
          makeUnit({ instanceId: 'a2', element: 'earth', row: 'back', isActive: false }),
        ],
        recentEvents: [
          {
            id: 'sim_20_0',
            kind: 'swap',
            sourceId: 'a0',
            targetId: 'a1',
            value: 1,
            effectiveness: null,
            label: '换阵',
          },
          {
            id: 'sim_20_1',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a1',
            value: 14,
            effectiveness: 'neutral',
            label: '14',
          },
        ],
      });
      const simEvents: SimEvent[] = [
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
        {
          type: 'attack_resolved',
          actorUid: 'f0',
          targetUid: 'a1',
          skillId: 'corrode_spores',
          damage: 14,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
      ];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 20, phase: 'battle', lastEvents: simEvents },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );

      const swapVfxCall = vfxSpy.mock.calls.find(([ev]) => ev.kind === 'swap');
      const hitVfxCall = vfxSpy.mock.calls.find(([ev]) => ev.kind === 'hit');
      expect(swapVfxCall).toBeDefined();
      expect(hitVfxCall).toBeDefined();

      // Swap fires immediately at Beat 0
      expect(swapVfxCall?.[1]?.delayMs ?? 0).toBe(0);
      const swapCueCall = playCueSpy.mock.calls.find(([cue]) => cue === 'unit-swap');
      expect(swapCueCall).toBeDefined();
      expect(swapCueCall?.[1]?.delaySec ?? 0).toBe(0);

      // Enemy counterattack fires at Beat 1 (>= 200ms / >= 0.2s), strictly after swap's 120ms cue & 190ms enter
      expect(hitVfxCall?.[1]?.delayMs ?? 0).toBeGreaterThanOrEqual(200);
      expect(elemSfxSpy).toHaveBeenCalledTimes(1);
      expect(elemSfxSpy.mock.calls[0]?.[0]?.delaySec ?? 0).toBeGreaterThanOrEqual(0.2);
    } finally {
      scene.dispose();
    }
  });

  it('staggers reverse [hit(f0 -> a0), swap(a0 -> a1)] so enemy hit fires at Beat 0 (0ms/0s) and swap fires at Beat 1 (>=200ms / >=0.2s), cleanly after KO defeatDelayMs', () => {
    const scene = createBootedScene();
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const defeatSpy = vi.spyOn(scene.vfx, 'triggerUnitDefeat');
      const playCueSpy = vi.spyOn(scene.audio, 'playCue');
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const runBase = createRun(1202, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      const prevBattle = makeBattleView();
      const nextBattle = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'metal', row: 'back', isActive: false, hp: 0 }),
          makeUnit({ instanceId: 'a1', element: 'fire', row: 'front', isActive: true, hp: 80 }),
          makeUnit({ instanceId: 'a2', element: 'earth', row: 'back', isActive: false }),
        ],
        recentEvents: [
          {
            id: 'sim_21_0',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 80,
            effectiveness: 'neutral',
            label: '80',
          },
          {
            id: 'sim_21_1',
            kind: 'swap',
            sourceId: 'a0',
            targetId: 'a1',
            value: 1,
            effectiveness: null,
            label: '换阵',
          },
        ],
      });
      const simEvents: SimEvent[] = [
        {
          type: 'attack_resolved',
          actorUid: 'f0',
          targetUid: 'a0',
          skillId: 'corrode_spores',
          damage: 80,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        { type: 'unit_fainted', uid: 'a0', side: 'player' },
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
      ];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 21, phase: 'battle', lastEvents: simEvents },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );

      const hitVfxCall = vfxSpy.mock.calls.find(([ev]) => ev.kind === 'hit');
      const swapVfxCall = vfxSpy.mock.calls.find(([ev]) => ev.kind === 'swap');
      expect(hitVfxCall).toBeDefined();
      expect(swapVfxCall).toBeDefined();

      // Enemy hit fires at Beat 0
      expect(hitVfxCall?.[1]?.delayMs ?? 0).toBe(0);
      expect(elemSfxSpy).toHaveBeenCalledTimes(1);
      expect(elemSfxSpy.mock.calls[0]?.[0]?.delaySec ?? 0).toBe(0);

      // KO defeat trigger lands at 35ms, before the Beat-1 swap at 200ms
      expect(defeatSpy).toHaveBeenCalledTimes(1);
      const defeatDelayMs = defeatSpy.mock.calls[0]?.[2] ?? 0;
      expect(defeatDelayMs).toBeGreaterThanOrEqual(35);

      // Swap fires at Beat 1 (>= 200ms / >= 0.2s), strictly after hit and KO defeat trigger
      const swapDelayMs = swapVfxCall?.[1]?.delayMs ?? 0;
      expect(swapDelayMs).toBeGreaterThanOrEqual(200);
      expect(swapDelayMs).toBeGreaterThan(defeatDelayMs);
      const swapCueCall = playCueSpy.mock.calls.find(([cue]) => cue === 'unit-swap');
      expect(swapCueCall).toBeDefined();
      expect(swapCueCall?.[1]?.element).toBe('fire');
      expect(swapCueCall?.[1]?.delaySec ?? 0).toBeGreaterThanOrEqual(0.2);
    } finally {
      scene.dispose();
    }
  });

  it('keeps standalone [swap] at Beat 0 (0ms/0s) and synchronizes pre-pass multi-hit beat keys across [swap, multi-hit counterattack]', () => {
    const scene = createBootedScene();
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const playCueSpy = vi.spyOn(scene.audio, 'playCue');
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const runBase = createRun(1203, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      const prevBattle = makeBattleView();
      const standaloneNext = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'metal', row: 'back', isActive: false }),
          makeUnit({ instanceId: 'a1', element: 'fire', row: 'front', isActive: true }),
          makeUnit({ instanceId: 'a2', element: 'earth', row: 'back', isActive: false }),
        ],
        recentEvents: [
          {
            id: 'sim_22_0',
            kind: 'swap',
            sourceId: 'a0',
            targetId: 'a1',
            value: 1,
            effectiveness: null,
            label: '换阵',
          },
        ],
      });

      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 22,
          phase: 'battle',
          lastEvents: [{ type: 'active_switched', fromIndex: 0, toIndex: 1 }],
        },
        { ...scene.currentVm, phase: 'battle', battle: standaloneNext },
        prevBattle,
      );

      expect(vfxSpy).toHaveBeenCalledTimes(1);
      expect(vfxSpy.mock.calls[0]?.[1]?.delayMs).toBeUndefined();
      const soloSwapCue = playCueSpy.mock.calls.find(([cue]) => cue === 'unit-swap');
      expect(soloSwapCue?.[1]?.delaySec).toBeUndefined();

      // Now verify pre-pass beat counter matches main loop on [swap(a0 -> a1), 3-hit echo_flute(f0 -> a1)]
      vfxSpy.mockClear();
      playCueSpy.mockClear();
      elemSfxSpy.mockClear();
      const multiCounterNext = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'metal', row: 'back', isActive: false }),
          makeUnit({ instanceId: 'a1', element: 'fire', row: 'front', isActive: true, hp: 50 }),
          makeUnit({ instanceId: 'a2', element: 'earth', row: 'back', isActive: false }),
        ],
        recentEvents: [
          {
            id: 'sim_23_0',
            kind: 'swap',
            sourceId: 'a0',
            targetId: 'a1',
            value: 1,
            effectiveness: null,
            label: '换阵',
          },
          {
            id: 'sim_23_1',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a1',
            value: 10,
            effectiveness: 'neutral',
            label: '10',
          },
          {
            id: 'sim_23_2',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a1',
            value: 10,
            effectiveness: 'neutral',
            label: '10',
          },
          {
            id: 'sim_23_3',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a1',
            value: 10,
            effectiveness: 'neutral',
            label: '10',
          },
        ],
      });
      const multiCounterSim: SimEvent[] = [
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
        {
          type: 'attack_resolved',
          actorUid: 'f0',
          targetUid: 'a1',
          skillId: 'echo_flute',
          damage: 10,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'f0',
          targetUid: 'a1',
          skillId: 'echo_flute',
          damage: 10,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'f0',
          targetUid: 'a1',
          skillId: 'echo_flute',
          damage: 10,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
      ];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 23, phase: 'battle', lastEvents: multiCounterSim },
        { ...scene.currentVm, phase: 'battle', battle: multiCounterNext },
        prevBattle,
      );

      const hitCalls = vfxSpy.mock.calls.filter(([ev]) => ev.kind === 'hit');
      expect(hitCalls).toHaveLength(3);
      expect(hitCalls[0]?.[1]).toMatchObject({ delayMs: 200, multiHitIndex: 0, multiHitTotal: 3 });
      expect(hitCalls[1]?.[1]).toMatchObject({ delayMs: 245, multiHitIndex: 1, multiHitTotal: 3 });
      expect(hitCalls[2]?.[1]).toMatchObject({ delayMs: 290, multiHitIndex: 2, multiHitTotal: 3 });
      expect(elemSfxSpy).toHaveBeenCalledTimes(3);
      expect(elemSfxSpy.mock.calls[0]?.[0]?.delaySec).toBeCloseTo(0.2, 5);
      expect(elemSfxSpy.mock.calls[1]?.[0]?.delaySec).toBeCloseTo(0.245, 5);
      expect(elemSfxSpy.mock.calls[2]?.[0]?.delaySec).toBeCloseTo(0.29, 5);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Defect 2 [P2-1]: `resolveSwapBackRowPos` never lets `fallbackPosById` shadow `posById`
// =============================================================================

describe('R12 Audit [P2-1]: resolveSwapBackRowPos avoids fallbackPosById ?? posById shadowing', () => {
  it('resolves allyBackSlots[1] (256, 318) instead of degrading to allyBackSlots[0] (196, 222) when fallbackPosById holds allyFront and posById holds allyBackSlots[1]', () => {
    const scene = createBootedScene();
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const runBase = createRun(1204, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      // (a) Two-swap turn where Swap 2 runs with passedSwap=true -> posById=nextPos, fallbackPosById=prevPos.
      //     a0 was at allyFront in prevPos (non-separated) and sits at allyBackSlots[1] (256, 318) in nextPos.
      const prevBattle = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a0', element: 'metal', row: 'front', isActive: true }),
          makeUnit({ instanceId: 'a1', element: 'fire', row: 'back', isActive: false }),
        ],
      });
      const nextBattle = makeBattleView({
        allies: [
          makeUnit({ instanceId: 'a3', element: 'water', row: 'front', isActive: true }),
          makeUnit({ instanceId: 'a1', element: 'fire', row: 'back', isActive: false }),
          makeUnit({ instanceId: 'a0', element: 'metal', row: 'back', isActive: false }),
        ],
        recentEvents: [
          {
            id: 'sim_30_0',
            kind: 'swap',
            sourceId: 'a0',
            targetId: 'a1',
            value: 1,
            effectiveness: null,
            label: '换阵',
          },
          {
            id: 'sim_30_1',
            kind: 'swap',
            sourceId: 'a0',
            targetId: 'a3',
            value: 0,
            effectiveness: null,
            label: '换阵',
          },
        ],
      });

      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 30,
          phase: 'battle',
          lastEvents: [
            { type: 'active_switched', fromIndex: 0, toIndex: 1 },
            { type: 'active_switched', fromIndex: 1, toIndex: 0 },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: nextBattle },
        prevBattle,
      );

      expect(vfxSpy).toHaveBeenCalledTimes(2);
      const swap2Ctx = vfxSpy.mock.calls[1]?.[1] as VfxTriggerContext | undefined;
      expect(swap2Ctx?.sourcePos).toEqual(BATTLE_FIXED_ANCHORS.swapLanding);
      expect(swap2Ctx?.targetPos).toEqual(BATTLE_STAGE_SLOTS.allyBackSlots[1]);
      expect(swap2Ctx?.targetPos).toEqual({ x: 256, y: 318 });

      // (b) Direct verification for BOTH sourceId and targetId branches when fallbackPosById holds allyFront
      vfxSpy.mockClear();
      const prevPos = new Map<string, Point2D>([['a0', BATTLE_STAGE_SLOTS.allyFront]]);
      const fallbackPos = new Map<string, Point2D>([['a0', BATTLE_STAGE_SLOTS.allyFront]]);
      const currentPos = new Map<string, Point2D>([['a0', BATTLE_STAGE_SLOTS.allyBackSlots[1]]]);
      const elemMap = new Map<string, ElementId>([
        ['a0', 'metal'],
        ['a3', 'water'],
      ]);

      scene.triggerBattleEventFeedback(
        {
          id: 'direct_src',
          kind: 'swap',
          sourceId: 'a0',
          targetId: 'a3',
          value: 0,
          effectiveness: null,
          label: '换阵',
        },
        nextBattle,
        currentPos,
        fallbackPos,
        prevPos,
        elemMap,
        true,
      );
      expect(vfxSpy.mock.calls[0]?.[1]?.targetPos).toEqual(BATTLE_STAGE_SLOTS.allyBackSlots[1]);

      vfxSpy.mockClear();
      scene.triggerBattleEventFeedback(
        {
          id: 'direct_tgt',
          kind: 'swap',
          sourceId: null,
          targetId: 'a0',
          value: 0,
          effectiveness: null,
          label: '换阵',
        },
        nextBattle,
        currentPos,
        fallbackPos,
        prevPos,
        elemMap,
        true,
      );
      expect(vfxSpy.mock.calls[0]?.[1]?.targetPos).toEqual(BATTLE_STAGE_SLOTS.allyBackSlots[1]);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Defect 3 [P2-2]: ExploreScene audio constructor/recreate reducedStimulus + calm softening
// =============================================================================

describe('R12 Audit [P2-2]: ExploreScene reducedStimulus audio init & calm combat SFX softening', () => {
  it('initializes scene.audio with reducedStimulus=true in constructor BEFORE create() and preserves it across dispose()->create() recreate', () => {
    const host = installEnv({ osReducedMotion: true });
    const scene = new ExploreScene({
      uiContainer: host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    try {
      // Immediately after constructor, BEFORE create() is ever invoked:
      expect(scene.reducedStimulus).toBe(true);
      expect(scene.audio.isReducedStimulus()).toBe(true);

      // Across create() -> dispose() -> create() audio recreate path:
      scene.create();
      expect(scene.audio.isReducedStimulus()).toBe(true);
      const firstAudio = scene.audio;
      scene.dispose();
      scene.create();
      expect(scene.audio).not.toBe(firstAudio);
      expect(scene.audio.isReducedStimulus()).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('attenuates peak gain (<0.85x) and softens HF lowpass cutoff under reducedStimulus=true for combat cues & playElementalCombatSfx while keeping reducedStimulus=false unchanged and leak-free', () => {
    const cuesToCheck: readonly {
      readonly label: string;
      readonly invoke: (audio: NightcodexAudio) => boolean;
      readonly expectedNormalLpHz: number;
    }[] = [
      {
        label: 'shield-break',
        invoke: (a) => a.playCue('shield-break'),
        expectedNormalLpHz: 7200,
      },
      {
        label: 'weakness-add',
        invoke: (a) => a.playCue('weakness-add'),
        expectedNormalLpHz: 700,
      },
      {
        label: 'boss-gong',
        invoke: (a) => a.playCue('boss-gong'),
        expectedNormalLpHz: 1100,
      },
      {
        label: 'hit-crit',
        invoke: (a) => a.playCue('hit-crit'),
        expectedNormalLpHz: 650,
      },
      {
        label: 'hit-heavy',
        invoke: (a) => a.playCue('hit-heavy'),
        expectedNormalLpHz: 650,
      },
      {
        label: 'unit-defeat',
        invoke: (a) => a.playCue('unit-defeat'),
        expectedNormalLpHz: 620,
      },
      {
        label: 'elemental metal heavy',
        invoke: (a) => a.playElementalCombatSfx({ element: 'metal', tier: 'heavy' }),
        expectedNormalLpHz: 5400,
      },
    ];

    for (const item of cuesToCheck) {
      const normalCtx = new MockAudioContext();
      const normalAudio = new NightcodexAudio({
        createContext: () => normalCtx.asAudioContext(),
        reducedStimulus: false,
      });
      expect(normalAudio.unlock()).toBe(true);
      expect(normalAudio.isReducedStimulus()).toBe(false);
      const normalVoice = captureVoice(normalCtx, () => item.invoke(normalAudio));
      expect(normalVoice.played, `${item.label} normal played`).toBe(true);
      const normalPeak = measureSummedPeakIntoSfxBus(normalCtx, normalVoice);
      const normalLpHz = resolveEffectiveLowpassCutoffHz(normalVoice);
      expect(normalLpHz, `${item.label} normal LP parity`).toBeCloseTo(item.expectedNormalLpHz, 3);

      const calmCtx = new MockAudioContext();
      const calmAudio = new NightcodexAudio({
        createContext: () => calmCtx.asAudioContext(),
        reducedStimulus: true,
      });
      expect(calmAudio.unlock()).toBe(true);
      expect(calmAudio.isReducedStimulus()).toBe(true);
      const calmVoice = captureVoice(calmCtx, () => item.invoke(calmAudio));
      expect(calmVoice.played, `${item.label} calm played`).toBe(true);
      const calmPeak = measureSummedPeakIntoSfxBus(calmCtx, calmVoice);
      const calmLpHz = resolveEffectiveLowpassCutoffHz(calmVoice);

      expect(calmPeak, `${item.label} calm peak > 0`).toBeGreaterThan(0);
      expect(calmPeak, `${item.label} calm peak < 0.85x normal`).toBeLessThan(normalPeak * 0.85);
      expect(calmLpHz, `${item.label} calm LP strictly softer than normal`).toBeLessThan(
        normalLpHz,
      );

      // Leak-free onended cleanup on calm voice
      for (const src of calmVoice.sources) {
        expect(src.onended).not.toBeNull();
        src.triggerEnded();
      }
      for (const node of calmVoice.nodes) {
        expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
        expect(node.activeConnections.size).toBe(0);
      }

      normalAudio.dispose();
      calmAudio.dispose();
    }

    // Per-call options.reducedStimulus=true on a normal-mode engine also softens playCue
    const perCallNormalCtx = new MockAudioContext();
    const perCallNormalAudio = new NightcodexAudio({
      createContext: () => perCallNormalCtx.asAudioContext(),
    });
    expect(perCallNormalAudio.unlock()).toBe(true);
    const baseBreak = captureVoice(perCallNormalCtx, () =>
      perCallNormalAudio.playCue('shield-break'),
    );
    perCallNormalCtx.advanceTime(0.6);
    const optCalmBreak = captureVoice(perCallNormalCtx, () =>
      perCallNormalAudio.playCue('shield-break', { reducedStimulus: true }),
    );
    expect(measureSummedPeakIntoSfxBus(perCallNormalCtx, optCalmBreak)).toBeLessThan(
      measureSummedPeakIntoSfxBus(perCallNormalCtx, baseBreak) * 0.85,
    );
    expect(resolveEffectiveLowpassCutoffHz(optCalmBreak)).toBeLessThan(
      resolveEffectiveLowpassCutoffHz(baseBreak),
    );
    perCallNormalAudio.dispose();

    // MAX_ACTIVE_VOICES = 24 eviction & zero node leaks across 30 calm combat & elemental voices
    const burstCtx = new MockAudioContext();
    const burstAudio = new NightcodexAudio({
      createContext: () => burstCtx.asAudioContext(),
      reducedStimulus: true,
    });
    expect(burstAudio.unlock()).toBe(true);
    const burstVoices: CapturedVoice[] = [];
    const cycleCues: readonly SfxCueId[] = ['shield-break', 'weakness-add', 'boss-gong', 'hit-crit'];
    for (let i = 0; i < 30; i += 1) {
      burstCtx.advanceTime(0.4);
      const voice =
        i % 2 === 0
          ? captureVoice(burstCtx, () =>
              burstAudio.playElementalCombatSfx({ element: 'metal', tier: 'heavy' }),
            )
          : captureVoice(burstCtx, () => burstAudio.playCue(cycleCues[i % cycleCues.length]!));
      expect(voice.played).toBe(true);
      burstVoices.push(voice);
    }
    // Earliest 6 voices (> 24 cap) MUST already be evicted & disconnected with zero active connections
    for (let i = 0; i < 6; i += 1) {
      for (const node of burstVoices[i]!.nodes) {
        expect(node.activeConnections.size).toBe(0);
      }
    }
    burstAudio.dispose();
    for (const v of burstVoices) {
      for (const node of v.nodes) {
        expect(node.activeConnections.size).toBe(0);
      }
    }
  });

  it('[R48-4][P2] rejects non-finite Infinity/NaN swap endpoints and guards non-array state.party.members on explore active_switched', () => {
    const scene = createBootedScene();
    try {
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const playCueSpy = vi.spyOn(scene.audio, 'playCue');
      const battle = makeBattleView();
      const swapEv: BattleEventView = {
        id: 'r48_nonfinite_swap',
        kind: 'swap',
        sourceId: 'a0',
        targetId: 'a2',
        value: 1,
        effectiveness: null,
        label: '换阵',
      };
      const prevPos = new Map<string, Point2D>([
        ['a2', { x: Number.POSITIVE_INFINITY, y: 222 }],
      ]);
      const fallbackPos = new Map<string, Point2D>([
        ['a2', { x: Number.NaN, y: 318 }],
      ]);
      const nextPos = new Map<string, Point2D>([
        ['a0', BATTLE_STAGE_SLOTS.allyBackSlots[1]],
        ['a2', BATTLE_STAGE_SLOTS.allyFront],
      ]);
      const elemById = new Map<string, ElementId>([
        ['a0', 'metal'],
        ['a2', 'earth'],
      ]);
      scene.triggerBattleEventFeedback(swapEv, battle, nextPos, fallbackPos, prevPos, elemById);
      const swapCall = vfxSpy.mock.calls.find(([ev]) => ev.id === 'r48_nonfinite_swap');
      expect(swapCall?.[1]?.targetPos).toEqual(BATTLE_STAGE_SLOTS.allyBackSlots[1]);

      // Explore active_switched with malformed non-array state.party.members must not throw
      const runBase = createRun(1209, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });
      const malformedState = {
        ...runBase,
        tick: 99,
        phase: 'explore' as const,
        party: { ...runBase.party, members: null as unknown as typeof runBase.party.members },
        lastEvents: [{ type: 'active_switched', fromIndex: 0, toIndex: 1 }] as SimEvent[],
      };
      playCueSpy.mockClear();
      expect(() => {
        scene.triggerFeedbackForStep(
          malformedState,
          { ...scene.currentVm, phase: 'explore', battle: null },
          null,
        );
      }).not.toThrow();
      expect(playCueSpy).toHaveBeenCalledWith('unit-swap');
    } finally {
      scene.dispose();
    }
  });
});
