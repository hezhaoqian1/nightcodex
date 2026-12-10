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
import type { BossStageDirector } from '../src/render/bossStage';
import { VIEWPORT } from '../src/render/coords';
import { PALETTE, type ElementId } from '../src/render/palette';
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

// =============================================================================
// Strict Mock WebAudio Harness (for end-to-end NightcodexAudio verification)
// =============================================================================

interface ScheduledPoint {
  readonly kind: 'set' | 'linear' | 'exp' | 'hold';
  readonly value: number;
  readonly time: number;
}

class StrictMockAudioParam {
  public readonly name: string;
  private readonly getCurrentTime: () => number;
  private readonly onViolation: (msg: string) => void;
  private intrinsicValue: number;
  private schedule: ScheduledPoint[] = [];

  constructor(
    name: string,
    defaultValue: number,
    getCurrentTime: () => number,
    onViolation: (msg: string) => void,
  ) {
    this.name = name;
    this.intrinsicValue = defaultValue;
    this.getCurrentTime = getCurrentTime;
    this.onViolation = onViolation;
  }

  public get value(): number {
    return this.evaluateAt(this.getCurrentTime());
  }

  public set value(next: number) {
    if (!Number.isFinite(next)) {
      const msg = `Non-finite AudioParam.value=${String(next)} on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.intrinsicValue = next;
  }

  public setValueAtTime(value: number, startTime: number): StrictMockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(startTime) || startTime < 0) {
      const msg = `Invalid setValueAtTime(${String(value)}, ${String(startTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.insertPoint({ kind: 'set', value, time: startTime });
    return this;
  }

  public linearRampToValueAtTime(value: number, endTime: number): StrictMockAudioParam {
    if (!Number.isFinite(value) || !Number.isFinite(endTime) || endTime < 0) {
      const msg = `Invalid linearRamp(${String(value)}, ${String(endTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new TypeError(msg);
    }
    this.insertPoint({ kind: 'linear', value, time: endTime });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, endTime: number): StrictMockAudioParam {
    if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(endTime) || endTime < 0) {
      const msg = `Invalid expRamp(${String(value)}, ${String(endTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    this.insertPoint({ kind: 'exp', value, time: endTime });
    return this;
  }

  public cancelAndHoldAtTime(cancelTime: number): StrictMockAudioParam {
    if (!Number.isFinite(cancelTime) || cancelTime < 0) {
      const msg = `Invalid cancelAndHoldAtTime(${String(cancelTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    const held = this.evaluateAt(cancelTime);
    this.schedule = this.schedule.filter((pt) => pt.time <= cancelTime);
    this.insertPoint({ kind: 'hold', value: held, time: cancelTime });
    return this;
  }

  public cancelScheduledValues(cancelTime: number): StrictMockAudioParam {
    if (!Number.isFinite(cancelTime) || cancelTime < 0) {
      const msg = `Invalid cancelScheduledValues(${String(cancelTime)}) on ${this.name}`;
      this.onViolation(msg);
      throw new RangeError(msg);
    }
    this.schedule = this.schedule.filter((pt) => pt.time < cancelTime);
    return this;
  }

  public evaluateAt(timeSec: number): number {
    let prevValue = this.intrinsicValue;
    let prevTime = 0;
    for (const point of this.schedule) {
      if (point.time <= timeSec) {
        prevValue = point.value;
        prevTime = point.time;
        continue;
      }
      if (point.kind === 'linear' && point.time > prevTime) {
        const frac = (timeSec - prevTime) / (point.time - prevTime);
        return prevValue + (point.value - prevValue) * frac;
      }
      if (point.kind === 'exp' && point.time > prevTime && prevValue > 0 && point.value > 0) {
        const frac = (timeSec - prevTime) / (point.time - prevTime);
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

class MockAudioNode {
  public readonly kind: string;
  public readonly activeConnections = new Set<unknown>();
  public disconnectCount = 0;

  constructor(kind: string) {
    this.kind = kind;
  }

  public connect(dest: unknown): unknown {
    this.activeConnections.add(dest);
    return dest;
  }

  public disconnect(dest?: unknown): void {
    this.disconnectCount += 1;
    if (dest === undefined) {
      this.activeConnections.clear();
    } else {
      this.activeConnections.delete(dest);
    }
  }
}

class MockGainNode extends MockAudioNode {
  public readonly gain: StrictMockAudioParam;
  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('gain');
    this.gain = new StrictMockAudioParam('gain', 1, getCurrentTime, onViolation);
  }
}

class MockBiquadFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency: StrictMockAudioParam;
  public readonly Q: StrictMockAudioParam;
  public readonly gain: StrictMockAudioParam;
  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('biquadFilter');
    this.frequency = new StrictMockAudioParam('frequency', 350, getCurrentTime, onViolation);
    this.Q = new StrictMockAudioParam('Q', 1, getCurrentTime, onViolation);
    this.gain = new StrictMockAudioParam('filter.gain', 0, getCurrentTime, onViolation);
  }
}

class MockCompressorNode extends MockAudioNode {
  public readonly threshold: StrictMockAudioParam;
  public readonly knee: StrictMockAudioParam;
  public readonly ratio: StrictMockAudioParam;
  public readonly attack: StrictMockAudioParam;
  public readonly release: StrictMockAudioParam;
  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('compressor');
    this.threshold = new StrictMockAudioParam('threshold', -24, getCurrentTime, onViolation);
    this.knee = new StrictMockAudioParam('knee', 30, getCurrentTime, onViolation);
    this.ratio = new StrictMockAudioParam('ratio', 12, getCurrentTime, onViolation);
    this.attack = new StrictMockAudioParam('attack', 0.003, getCurrentTime, onViolation);
    this.release = new StrictMockAudioParam('release', 0.25, getCurrentTime, onViolation);
  }
}

class MockOscillatorNode extends MockAudioNode {
  public type: OscillatorType = 'sine';
  public readonly frequency: StrictMockAudioParam;
  public readonly detune: StrictMockAudioParam;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public stopCallCount = 0;

  constructor(getCurrentTime: () => number, onViolation: (msg: string) => void) {
    super('oscillator');
    this.frequency = new StrictMockAudioParam('osc.frequency', 440, getCurrentTime, onViolation);
    this.detune = new StrictMockAudioParam('osc.detune', 0, getCurrentTime, onViolation);
  }

  public start(when = 0): void {
    if (this.started) throw new Error('Oscillator started twice');
    this.started = true;
    this.startTime = when;
  }

  public stop(_when?: number): void {
    if (!this.started) throw new Error('Oscillator stopped before start');
    this.stopCallCount += 1;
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
    this.channels = [];
    for (let i = 0; i < numberOfChannels; i += 1) {
      this.channels.push(new Float32Array(length));
    }
  }

  public getChannelData(channel: number): Float32Array {
    const ch = this.channels[channel];
    if (ch === undefined) {
      throw new RangeError(`Invalid channel ${channel}`);
    }
    return ch;
  }
}

class MockBufferSourceNode extends MockAudioNode {
  public buffer: MockAudioBuffer | null = null;
  public loop = false;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public started = false;
  public startTime: number | null = null;
  public stopCallCount = 0;

  constructor() {
    super('bufferSource');
  }

  public start(when = 0): void {
    if (this.started) throw new Error('BufferSource started twice');
    this.started = true;
    this.startTime = when;
  }

  public stop(_when?: number): void {
    if (!this.started) throw new Error('BufferSource stopped before start');
    this.stopCallCount += 1;
  }
}

class StrictMockAudioContext {
  public state: AudioContextState = 'running';
  public currentTime: number;
  public readonly sampleRate = 48000;
  public readonly destination = new MockAudioNode('destination');
  public readonly violations: string[] = [];

  constructor(initialTimeSec = 2.0) {
    this.currentTime = initialTimeSec;
  }

  public createGain(): MockGainNode {
    return new MockGainNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
    );
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    return new MockBiquadFilterNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
    );
  }

  public createOscillator(): MockOscillatorNode {
    return new MockOscillatorNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
    );
  }

  public createBufferSource(): MockBufferSourceNode {
    return new MockBufferSourceNode();
  }

  public createDynamicsCompressor(): MockCompressorNode {
    return new MockCompressorNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
    );
  }

  public createBuffer(channels: number, length: number, sampleRate: number): MockAudioBuffer {
    return new MockAudioBuffer(channels, length, sampleRate);
  }

  public resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }

  public close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }

  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }
}

interface VoiceRecordAccess {
  readonly startSec?: number;
  disposed: boolean;
}

interface AudioInternalsAccess {
  readonly activeVoices: Set<VoiceRecordAccess>;
  readonly ambienceVoices: Set<VoiceRecordAccess>;
}

// =============================================================================
// ExploreScene Access & Fixtures
// =============================================================================

interface PendingBossCeremonyEntry {
  remainingSec: number;
  run: () => void;
  isVictoryCeremony?: boolean;
  audioCue?: SfxCueId;
  audioElement?: ElementId;
  audioRemainingSec?: number;
}

interface BootedSceneAccess {
  create(): void;
  dispose(): void;
  update(time: number, delta: number): void;
  audio: NightcodexAudio;
  bossStageDirector: BossStageDirector;
  currentVm: UiViewModel;
  runState: RunState | null;
  storedMotionChoice: 'full' | 'reduced' | null;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  battleOutroView: BattleView | null;
  battleOutroRemainingSec: number;
  pendingBossCeremonies: PendingBossCeremonyEntry[];
  syncMotionStimulusMode(): void;
  scheduleBossCeremony(
    delayMs: number,
    run: () => void,
    options?: {
      readonly isVictoryCeremony?: boolean;
      readonly audioCue?: SfxCueId;
      readonly audioElement?: ElementId;
      readonly audioDelaySec?: number;
    },
  ): void;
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
}

interface BootedEnv {
  readonly scene: BootedSceneAccess;
  triggerOsReducedMotion(matches: boolean): void;
}

let restoreDom: (() => void) | null = null;
afterEach(() => {
  vi.restoreAllMocks();
  if (restoreDom !== null) {
    restoreDom();
    restoreDom = null;
  }
});

function bootExploreScene(options?: {
  readonly osReducedMotion?: boolean;
}): BootedEnv {
  const keys = ['document', 'window', 'localStorage'] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of keys) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));

  let osMatches = options?.osReducedMotion ?? false;
  const mqlListeners = new Set<(ev: MediaQueryListEvent) => void>();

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
        search: '?new=1&seed=20261223',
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
        get matches(): boolean {
          return query.includes('prefers-reduced-motion') ? osMatches : false;
        },
        media: query,
        addEventListener: (_type: string, cb: (ev: MediaQueryListEvent) => void) => {
          mqlListeners.add(cb);
        },
        removeEventListener: (_type: string, cb: (ev: MediaQueryListEvent) => void) => {
          mqlListeners.delete(cb);
        },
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

  return {
    scene,
    triggerOsReducedMotion(matches: boolean): void {
      osMatches = matches;
      const ev = { matches } as MediaQueryListEvent;
      for (const cb of [...mqlListeners]) {
        cb(ev);
      }
    },
  };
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

function makeBossBattleView(
  recentEvents: readonly BattleEventView[],
  bossElement: ElementId = 'fire',
): BattleView {
  return {
    turn: 5,
    isBoss: true,
    allies: [makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', element: 'metal' })],
    foes: [
      makeUnit({
        instanceId: 'f0',
        speciesId: 'corrode_abyss',
        name: '渊蚀兽',
        clan: 'corrode',
        element: bossElement,
        side: 'foe',
        row: 'front',
        isBoss: true,
        isActive: true,
        hp: 40,
        maxHp: 140,
      }),
    ],
    activeSkills: [],
    binding: {
      targetInstanceId: 'f0',
      targetSpeciesId: 'corrode_abyss',
      targetName: '渊蚀兽',
      chancePct: 60,
      breakdown: {
        basePct: 50,
        weaknessBonusPct: 10,
        sameClanCount: 0,
        sameClanBonusPct: 0,
        hostilityPenaltyPct: 0,
      },
      bondConditionLabel: null,
      conditionMet: false,
    },
    recentEvents,
  };
}

function buildDelayedBossDefeatFixture(): {
  readonly prevBattleRun: RunState;
  readonly postVictoryRun: RunState;
  readonly closingBattle: BattleView;
} {
  const runBase = createRun(20261223, {
    starterParty: [{ speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
  });

  // Staged bind_attempt -> bind_fail_rage (440ms -> postBindDelayFloorMs=600ms) -> lethal hit on boss ('f0', 600ms)
  // -> unit_fainted -> bossDefeatCueDelayMs = 635ms (0.635s > BOTH 0.42s reducedMotion & 0.56s reducedStimulus outro caps!).
  const closingEvents: BattleEventView[] = [
    {
      id: 'sim_60_0',
      kind: 'bind_attempt',
      sourceId: 'a0',
      targetId: 'f0',
      value: null,
      effectiveness: null,
      label: '结契',
    },
    {
      id: 'sim_60_1',
      kind: 'bind_fail_rage',
      sourceId: 'f0',
      targetId: 'f0',
      value: null,
      effectiveness: null,
      label: '激怒',
    },
    {
      id: 'sim_60_2',
      kind: 'hit',
      sourceId: 'a0',
      targetId: 'f0',
      value: 32,
      effectiveness: 'advantage',
      label: '32',
    },
  ];
  const closingBattle = makeBossBattleView(closingEvents, 'water');

  const lastEvents: SimEvent[] = [
    {
      type: 'pact_attempted',
      speciesId: 'corrode_abyss',
      targetUid: 'f0',
      chanceBp: 5000,
    },
    {
      type: 'pact_resolved',
      speciesId: 'corrode_abyss',
      succeeded: false,
      chanceBp: 5000,
      enraged: true,
    },
    {
      type: 'attack_resolved',
      actorUid: 'a0',
      targetUid: 'f0',
      skillId: 'echo_bell',
      damage: 32,
      relation: 'advantage',
      isCrit: false,
      blockedByShield: 0,
    },
    {
      type: 'unit_fainted',
      uid: 'f0',
      side: 'enemy',
    },
    {
      type: 'boss_defeated',
      bossUid: 'f0',
      archetypeId: 'f3_abyss',
      floor: 3,
      finalPhase: 2,
      outcome: 'slain',
      partyHealAmount: 24,
      relicRewardGranted: false,
    },
  ];

  const prevBattleRun: RunState = { ...runBase, tick: 59, phase: 'battle', battle: null };
  const postVictoryRun: RunState = {
    ...runBase,
    tick: 60,
    phase: 'explore',
    battle: null,
    lastEvents,
  };

  return { prevBattleRun, postVictoryRun, closingBattle };
}

function attachMockAudio(scene: BootedSceneAccess, initialTimeSec = 2.0): {
  readonly ctx: StrictMockAudioContext;
  readonly audio: NightcodexAudio;
  readonly internals: AudioInternalsAccess;
  readonly restore: () => void;
} {
  const prevAudio = scene.audio;
  const ctx = new StrictMockAudioContext(initialTimeSec);
  const audio = new NightcodexAudio({
    createContext: () => ctx.asAudioContext(),
    reducedStimulus: false,
  });
  expect(audio.unlock()).toBe(true);
  scene.audio = audio;
  const internals = audio as unknown as AudioInternalsAccess;
  return {
    ctx,
    audio,
    internals,
    restore: () => {
      audio.dispose();
      scene.audio = prevAudio;
    },
  };
}

// =============================================================================
// [AUD-F5][P2]: Live calm clamp & audio re-sync for pendingBossCeremonies
// =============================================================================

describe('[R23 AUD-F5][P2] ExploreScene syncMotionStimulusMode() clamps pendingBossCeremonies and re-syncs cancelled calm audio', () => {
  it('clamps delayed boss_defeated ceremony inside reducedMotion (0.16s < 0.42s) and re-cues cancelled unlock-chime once so victory fires on the battle stage with live calm audio', () => {
    const { scene } = bootExploreScene({ osReducedMotion: false });
    const mockAudio = attachMockAudio(scene, 2.0);
    try {
      const { prevBattleRun, postVictoryRun, closingBattle } = buildDelayedBossDefeatFixture();
      const defeatSpy = vi.spyOn(scene.bossStageDirector, 'triggerBossDefeated');
      const playCueSpy = vi.spyOn(mockAudio.audio, 'playCue');

      scene.runState = postVictoryRun;
      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        prevBattleRun,
        postVictoryRun,
        closingBattle,
      );
      scene.triggerFeedbackForStep(
        postVictoryRun,
        { ...scene.currentVm, phase: 'explore', battle: null },
        closingBattle,
      );

      // Delayed boss_defeated ceremony scheduled > 0.56s, outro extended past ceremony + 0.42s
      expect(scene.pendingBossCeremonies.length).toBe(1);
      const initialDelaySec = scene.pendingBossCeremonies[0]!.remainingSec;
      expect(initialDelaySec).toBeGreaterThan(0.56);
      expect(scene.battleOutroRemainingSec).toBeGreaterThanOrEqual(initialDelaySec + 0.42 - 1e-4);

      const originalFutureVoices = [...mockAudio.internals.activeVoices].filter(
        (v) =>
          !mockAudio.internals.ambienceVoices.has(v) &&
          Number.isFinite(v.startSec) &&
          v.startSec! > mockAudio.ctx.currentTime + 0.02,
      );
      expect(originalFutureVoices.length).toBeGreaterThanOrEqual(1);

      // Advance 50ms -> ceremony still > 0.42s and > 0.56s
      scene.update(1000, 50);
      mockAudio.ctx.currentTime += 0.05;
      expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeGreaterThan(0.50);
      expect(defeatSpy).not.toHaveBeenCalled();

      // Toggle explicit reducedMotion ON mid-outro
      playCueSpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();

      expect(scene.reducedMotion).toBe(true);
      expect(scene.reducedStimulus).toBe(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.42, 4);
      expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeCloseTo(0.16, 4);
      expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeLessThan(
        scene.battleOutroRemainingSec,
      );

      // Original future unlock-chime was disposed by setReducedStimulus(true), and exactly ONE calm replacement was re-cued at delaySec=0.16
      for (const oldVoice of originalFutureVoices) {
        expect(oldVoice.disposed).toBe(true);
      }
      const unlockReCues = playCueSpy.mock.calls.filter(([cue]) => cue === 'unlock-chime');
      expect(unlockReCues).toHaveLength(1);
      expect(unlockReCues[0]![1]).toEqual({ delaySec: 0.16 });

      const calmFutureVoices = [...mockAudio.internals.activeVoices].filter(
        (v) =>
          !mockAudio.internals.ambienceVoices.has(v) &&
          !v.disposed &&
          Number.isFinite(v.startSec) &&
          v.startSec! > mockAudio.ctx.currentTime + 0.02,
      );
      expect(calmFutureVoices).toHaveLength(1);
      expect(calmFutureVoices[0]!.startSec).toBeCloseTo(mockAudio.ctx.currentTime + 0.16, 3);

      // Step 200ms (4 x 50ms): ceremony MUST fire ON the battle stage while outro still has >= 0.22s left!
      for (let i = 1; i <= 4; i += 1) {
        scene.update(1000 + i * 50, 50);
      }
      expect(defeatSpy).toHaveBeenCalledTimes(1);
      expect(scene.pendingBossCeremonies.length).toBe(0);
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.20);
      expect(scene.battleOutroView).not.toBeNull();

      // Step remaining 250ms: outro expires cleanly without re-firing triggerBossDefeated
      for (let i = 5; i <= 9; i += 1) {
        scene.update(1000 + i * 50, 50);
      }
      expect(scene.battleOutroRemainingSec).toBe(0);
      expect(scene.battleOutroView).toBeNull();
      expect(defeatSpy).toHaveBeenCalledTimes(1);
      expect(mockAudio.ctx.violations).toEqual([]);
    } finally {
      mockAudio.restore();
      scene.dispose();
    }
  });

  it('clamps boss_defeated to 0.28s under live OS reducedStimulus with calm unlock-chime re-sync, then tightens to 0.16s under explicit reducedMotion with ZERO double-play', () => {
    const { scene, triggerOsReducedMotion } = bootExploreScene({ osReducedMotion: false });
    const mockAudio = attachMockAudio(scene, 3.0);
    try {
      const { prevBattleRun, postVictoryRun, closingBattle } = buildDelayedBossDefeatFixture();
      const defeatSpy = vi.spyOn(scene.bossStageDirector, 'triggerBossDefeated');
      const playCueSpy = vi.spyOn(mockAudio.audio, 'playCue');

      scene.runState = postVictoryRun;
      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        prevBattleRun,
        postVictoryRun,
        closingBattle,
      );
      scene.triggerFeedbackForStep(
        postVictoryRun,
        { ...scene.currentVm, phase: 'explore', battle: null },
        closingBattle,
      );
      expect(scene.pendingBossCeremonies.length).toBe(1);

      scene.update(1000, 50);
      mockAudio.ctx.currentTime += 0.05;

      // Step 1: OS reducedStimulus ON (false -> true) -> clamps outro 0.56s, ceremony 0.28s, re-cues unlock-chime once
      playCueSpy.mockClear();
      triggerOsReducedMotion(true);
      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.56, 4);
      expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeCloseTo(0.28, 4);

      const osUnlockCues = playCueSpy.mock.calls.filter(([cue]) => cue === 'unlock-chime');
      expect(osUnlockCues).toHaveLength(1);
      expect(osUnlockCues[0]![1]).toEqual({ delaySec: 0.28 });

      const voicesAfterOs = [...mockAudio.internals.activeVoices].filter(
        (v) =>
          !mockAudio.internals.ambienceVoices.has(v) &&
          !v.disposed &&
          Number.isFinite(v.startSec) &&
          v.startSec! > mockAudio.ctx.currentTime + 0.02,
      );
      expect(voicesAfterOs).toHaveLength(1);

      // Step 2: Explicit reducedMotion ON while ALREADY in reducedStimulus -> tightens 0.28 -> 0.16, ZERO audio double-play!
      playCueSpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(scene.reducedMotion).toBe(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.42, 4);
      expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeCloseTo(0.16, 4);
      expect(playCueSpy).not.toHaveBeenCalled();

      // Same single calm voice remains alive and un-duplicated
      const voicesAfterTighten = [...mockAudio.internals.activeVoices].filter(
        (v) =>
          !mockAudio.internals.ambienceVoices.has(v) &&
          !v.disposed &&
          Number.isFinite(v.startSec) &&
          v.startSec! > mockAudio.ctx.currentTime + 0.02,
      );
      expect(voicesAfterTighten).toHaveLength(1);
      expect(voicesAfterTighten[0]).toBe(voicesAfterOs[0]);

      // Fire on battle stage within 200ms while outro is still active
      for (let i = 1; i <= 4; i += 1) {
        scene.update(1050 + i * 50, 50);
      }
      expect(defeatSpy).toHaveBeenCalledTimes(1);
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.20);
      expect(mockAudio.ctx.violations).toEqual([]);
    } finally {
      mockAudio.restore();
      scene.dispose();
    }
  });

  it('clamps and re-syncs mid-battle delayed ceremonies (phase_changed, charge_interrupted with element, summoned with element, element_shifted) without duplicating suppressed boss-gong cues', () => {
    const { scene, triggerOsReducedMotion } = bootExploreScene({ osReducedMotion: false });
    const mockAudio = attachMockAudio(scene, 4.0);
    try {
      const phaseSpy = vi.spyOn(scene.bossStageDirector, 'triggerPhaseChange');
      const interruptSpy = vi.spyOn(scene.bossStageDirector, 'triggerChargeInterrupt');
      const summonSpy = vi.spyOn(scene.bossStageDirector, 'triggerSummonArrival');
      const shiftSpy = vi.spyOn(scene.bossStageDirector, 'triggerElementShift');
      const playCueSpy = vi.spyOn(mockAudio.audio, 'playCue');

      const runBase = createRun(20261224, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      const summonedSpecies = CONTENT_PACK.species.find((s) => s.id === 'corrode_moss') ?? CONTENT_PACK.species[0]!;
      const battleEvents: BattleEventView[] = [
        {
          id: 'sim_70_0',
          kind: 'hit',
          sourceId: 'f0',
          targetId: 'a0',
          value: 8,
          effectiveness: 'neutral',
          label: '8',
        },
        {
          id: 'sim_70_1',
          kind: 'hit',
          sourceId: 'a0',
          targetId: 'f0',
          value: 14,
          effectiveness: 'neutral',
          label: '14',
        },
        {
          id: 'sim_70_2',
          kind: 'hit',
          sourceId: 'f0',
          targetId: 'a0',
          value: 8,
          effectiveness: 'neutral',
          label: '8',
        },
        {
          id: 'sim_70_3',
          kind: 'hit',
          sourceId: 'a0',
          targetId: 'f0',
          value: 26,
          effectiveness: 'advantage',
          label: '26',
        },
      ];
      const activeBattle = makeBossBattleView(battleEvents, 'fire');
      const midBattleState: RunState = {
        ...runBase,
        tick: 70,
        phase: 'battle',
        battle: null,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'f0',
            targetUid: 'a0',
            skillId: 'corrode_spore',
            damage: 8,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: 'a0',
            targetUid: 'f0',
            skillId: 'echo_bell',
            damage: 14,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: 'f0',
            targetUid: 'a0',
            skillId: 'corrode_spore',
            damage: 8,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: 'a0',
            targetUid: 'f0',
            skillId: 'echo_bell',
            damage: 26,
            relation: 'advantage',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'boss_charge_interrupted',
            bossUid: 'f0',
            ultimateId: 'kiln_inferno',
            reason: 'shield_break',
            selfDamage: 12,
            weaknessApplied: 1,
            vulnerableApplied: 2,
          },
          {
            type: 'boss_phase_changed',
            bossUid: 'f0',
            archetypeId: 'f3_kiln',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 18,
            spdDelta: 2,
          },
          {
            type: 'boss_summoned',
            bossUid: 'f0',
            summonedUid: 'f_add_1',
            speciesId: summonedSpecies.id,
            row: 'back',
            scaleBp: 8500,
          },
          {
            type: 'boss_element_shifted',
            bossUid: 'f0',
            fromElement: 'fire',
            toElement: 'earth',
            phase: 2,
          },
        ],
      };

      scene.triggerFeedbackForStep(
        midBattleState,
        { ...scene.currentVm, phase: 'battle', battle: activeBattle },
        activeBattle,
      );

      // All 4 delayed ceremonies queued (> 0.28s)
      expect(scene.pendingBossCeremonies).toHaveLength(4);
      for (const entry of scene.pendingBossCeremonies) {
        expect(entry.remainingSec).toBeGreaterThan(0.28);
      }

      // Live OS reducedStimulus toggle ON -> all 4 clamp to 0.28s; paired SFX re-cued cleanly
      playCueSpy.mockClear();
      triggerOsReducedMotion(true);
      for (const entry of scene.pendingBossCeremonies) {
        expect(entry.remainingSec).toBeCloseTo(0.28, 4);
      }

      // boss-gong played ONCE (boss_phase_changed owned it; boss_element_shifted did NOT play a 2nd gong so must NOT re-cue one)
      const gongCalls = playCueSpy.mock.calls.filter(([cue]) => cue === 'boss-gong');
      const shieldBreakCalls = playCueSpy.mock.calls.filter(([cue]) => cue === 'shield-break');
      const unitSwapCalls = playCueSpy.mock.calls.filter(([cue]) => cue === 'unit-swap');

      expect(gongCalls).toHaveLength(1);
      expect(gongCalls[0]![1]).toEqual({ delaySec: 0.28 });

      expect(shieldBreakCalls).toHaveLength(1);
      expect(shieldBreakCalls[0]![1]).toEqual({ element: 'fire', delaySec: 0.28 });

      expect(unitSwapCalls).toHaveLength(1);
      expect(unitSwapCalls[0]![1]).toEqual({ element: summonedSpecies.element, delaySec: 0.28 });

      // Idempotent repeated syncMotionStimulusMode() MUST NOT double-play any cue
      playCueSpy.mockClear();
      scene.syncMotionStimulusMode();
      scene.syncMotionStimulusMode();
      expect(playCueSpy).not.toHaveBeenCalled();

      // Advance 300ms -> all 4 visual ceremonies fire cleanly
      for (let i = 1; i <= 6; i += 1) {
        scene.update(1000 + i * 50, 50);
      }
      expect(interruptSpy).toHaveBeenCalledTimes(1);
      expect(phaseSpy).toHaveBeenCalledTimes(1);
      expect(summonSpy).toHaveBeenCalledTimes(1);
      expect(shiftSpy).toHaveBeenCalledTimes(1);
      expect(scene.pendingBossCeremonies).toHaveLength(0);

      // Part B: Solo boss_element_shifted (playedBossGong === false) DOES pair & re-cue 'boss-gong'
      triggerOsReducedMotion(false);
      const soloShiftState: RunState = {
        ...midBattleState,
        tick: 71,
        lastEvents: [
          ...midBattleState.lastEvents.slice(0, 4),
          {
            type: 'boss_element_shifted',
            bossUid: 'f0',
            fromElement: 'earth',
            toElement: 'metal',
            phase: 3,
          },
        ],
      };
      scene.triggerFeedbackForStep(
        soloShiftState,
        { ...scene.currentVm, phase: 'battle', battle: activeBattle },
        activeBattle,
      );
      expect(scene.pendingBossCeremonies).toHaveLength(1);
      expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeGreaterThan(0.28);

      playCueSpy.mockClear();
      triggerOsReducedMotion(true);
      expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeCloseTo(0.28, 4);
      expect(playCueSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('boss-gong', { delaySec: 0.28 });
      expect(mockAudio.ctx.violations).toEqual([]);
    } finally {
      mockAudio.restore();
      scene.dispose();
    }
  });

  it('never inflates shorter timers, never double-cues immediate <=0.02s or capped >0.85s already-imminent audio, handles calm->full->calm cleanly, and never throws on partial audio stubs', () => {
    const { scene, triggerOsReducedMotion } = bootExploreScene({ osReducedMotion: false });
    const mockAudio = attachMockAudio(scene, 5.0);
    try {
      const playCueSpy = vi.spyOn(mockAudio.audio, 'playCue');

      // 1. Shorter timer (0.08s <= 0.16s) is NEVER inflated, yet its cancelled >0.02s audio IS re-cued at 0.08s
      const shortRun = vi.fn();
      scene.scheduleBossCeremony(80, shortRun, {
        isVictoryCeremony: true,
        audioCue: 'unlock-chime',
        audioDelaySec: 0.08,
      });
      mockAudio.audio.playCue('unlock-chime', { delaySec: 0.08 });

      // 2. Immediate-window entries (0.02s boundary and 0.015s) are NOT cancelled by synth.ts:1063 and MUST NOT be double-cued
      const exactBoundaryRun = vi.fn();
      scene.scheduleBossCeremony(20, exactBoundaryRun, {
        audioCue: 'boss-gong',
        audioDelaySec: 0.02,
      });
      mockAudio.audio.playCue('boss-gong', { delaySec: 0.02 });

      const immediateRun = vi.fn();
      scene.scheduleBossCeremony(15, immediateRun, {
        audioCue: 'shield-break',
        audioElement: 'water',
        audioDelaySec: 0.015,
      });

      const immediateVoicesBefore = [...mockAudio.internals.activeVoices].filter(
        (v) =>
          !mockAudio.internals.ambienceVoices.has(v) &&
          Number.isFinite(v.startSec) &&
          v.startSec! <= mockAudio.ctx.currentTime + 0.02 + 1e-6,
      );
      expect(immediateVoicesBefore).toHaveLength(1);

      // 3. Capped >0.85s ceremony (1000ms visual, 850ms audio) whose audio has drifted into <=0.02s window (e.g. after 0.84s elapsed)
      const driftedRun = vi.fn();
      scene.pendingBossCeremonies.push({
        remainingSec: 0.16,
        run: driftedRun,
        audioCue: 'unlock-chime',
        audioRemainingSec: 0.01,
      });

      playCueSpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();

      expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeCloseTo(0.08, 4);
      expect(scene.pendingBossCeremonies[1]!.remainingSec).toBeCloseTo(0.02, 4);
      expect(scene.pendingBossCeremonies[2]!.remainingSec).toBeCloseTo(0.015, 4);
      expect(scene.pendingBossCeremonies[3]!.remainingSec).toBeCloseTo(0.16, 4);

      // ONLY the 0.08s cancelled entry was re-cued! Immediate (0.02s / 0.015s) and drifted (0.01s) were NOT double-cued!
      expect(playCueSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('unlock-chime', { delaySec: 0.08 });

      // The exact-boundary 0.02s immediate voice survived setReducedStimulus(true) untouched
      for (const iv of immediateVoicesBefore) {
        expect(iv.disposed).toBe(false);
      }

      // 4. Calm -> full -> calm cycle:
      //    - calm -> full MUST NOT call playCue
      //    - full -> calm AGAIN while 0.08s > 0.02s DOES re-sync the cancelled voice cleanly
      playCueSpy.mockClear();
      scene.storedMotionChoice = 'full';
      scene.syncMotionStimulusMode();
      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(false);
      expect(playCueSpy).not.toHaveBeenCalled();

      playCueSpy.mockClear();
      triggerOsReducedMotion(true);
      expect(scene.reducedStimulus).toBe(true);
      expect(playCueSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('unlock-chime', { delaySec: 0.08 });
      expect(mockAudio.ctx.violations).toEqual([]);

      // 5. Partial audio stubs (missing setReducedStimulus, missing playCue, or empty object) NEVER throw
      const stubs: readonly Partial<NightcodexAudio>[] = [
        {},
        { setReducedStimulus: vi.fn() },
        { playCue: vi.fn() },
      ];
      for (const stub of stubs) {
        scene.audio = stub as unknown as NightcodexAudio;
        scene.storedMotionChoice = 'full';
        triggerOsReducedMotion(false);
        scene.pendingBossCeremonies.length = 0;
        scene.scheduleBossCeremony(500, () => {}, {
          isVictoryCeremony: true,
          audioCue: 'unlock-chime',
          audioDelaySec: 0.5,
        });
        expect(() => {
          scene.storedMotionChoice = 'reduced';
          scene.syncMotionStimulusMode();
        }).not.toThrow();
        expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeCloseTo(0.16, 4);
      }

      // 6. [REV-F1] skipBattleEntrance() flushing a deferred battle-start ceremony during full -> reducedMotion
      //    MUST NOT double-play the newly scheduled calm ceremony SFX!
      const freshAudio = attachMockAudio(scene, 6.0);
      try {
        scene.storedMotionChoice = 'full';
        triggerOsReducedMotion(false);
        scene.pendingBossCeremonies.length = 0;
        const freshPlaySpy = vi.spyOn(freshAudio.audio, 'playCue');
        const flushedRun = vi.fn();
        const sceneWithEntrance = scene as unknown as {
          battleEntrance: { isActive: () => boolean; getSnapshot: () => { mode: string } };
          skipBattleEntrance: () => void;
        };
        const origBattleEntrance = sceneWithEntrance.battleEntrance;
        const origSkipBattleEntrance = sceneWithEntrance.skipBattleEntrance;
        try {
          sceneWithEntrance.battleEntrance = {
            isActive: () => true,
            getSnapshot: () => ({ mode: 'full' }),
          };
          sceneWithEntrance.skipBattleEntrance = () => {
            // Simulate flushPendingBattleStartFeedback() pushing a brand-new ceremony + calm playCue
            scene.scheduleBossCeremony(240, flushedRun, {
              audioCue: 'boss-gong',
              audioDelaySec: 0.24,
            });
            scene.audio.playCue('boss-gong', { delaySec: 0.24 });
          };
          scene.storedMotionChoice = 'reduced';
          scene.syncMotionStimulusMode();
          expect(freshPlaySpy).toHaveBeenCalledTimes(1);
          expect(freshPlaySpy).toHaveBeenCalledWith('boss-gong', { delaySec: 0.24 });
          expect(scene.pendingBossCeremonies).toHaveLength(1);
          expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeCloseTo(0.24, 4);
        } finally {
          sceneWithEntrance.battleEntrance = origBattleEntrance;
          sceneWithEntrance.skipBattleEntrance = origSkipBattleEntrance;
        }
      } finally {
        freshAudio.restore();
      }

      // 7. [R69-6] Object.create(ExploreScene.prototype) stub with undefined pendingBossCeremonies & battleEntrance NEVER throws
      const protoStub = Object.create(ExploreScene.prototype) as Record<string, unknown>;
      protoStub['storedMotionChoice'] = 'reduced';
      protoStub['osReducedMotion'] = false;
      protoStub['vfx'] = { setReducedMotion: () => {}, setReducedStimulus: () => {} };
      protoStub['bossStageDirector'] = { setReducedMotion: () => {}, setReducedStimulus: () => {} };
      protoStub['audio'] = { setReducedStimulus: () => {} };
      protoStub['syncContainerMotionClasses'] = () => {};
      protoStub['shrineBurst'] = null;
      protoStub['trapBurst'] = null;
      protoStub['tideSurgeBurst'] = null;
      protoStub['altarBurst'] = null;
      protoStub['secretRevealBurst'] = null;
      protoStub['foeTrailHpByUid'] = new Map();
      protoStub['foeTrailToneByUid'] = new Map();
      protoStub['refreshViewModel'] = () => {};
      expect(() =>
        (protoStub as unknown as { syncMotionStimulusMode: () => void }).syncMotionStimulusMode(),
      ).not.toThrow();
      expect(protoStub['reducedMotion']).toBe(true);
    } finally {
      mockAudio.restore();
      scene.dispose();
    }
  });
});
