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
// Minimal Headless DOM / Canvas Harness (strict TS, zero `any`)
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
// Strict Mock WebAudio Harness (end-to-end NightcodexAudio voice lifecycle)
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
  rescheduleAudio?: (delaySec: number) => void;
}

interface PendingDelayedBossAudioEntry {
  remainingSec: number;
  rescheduleAudio: (delaySec: number) => void;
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
  pendingDelayedBossAudio: PendingDelayedBossAudioEntry[];
  syncMotionStimulusMode(): void;
  clearPendingBossCeremonies(options?: {
    readonly preserveVictoryCeremonies?: boolean;
    readonly flushVictoryCeremonies?: boolean;
  }): void;
  scheduleBossCeremony(
    delayMs: number,
    run: () => void,
    options?: {
      readonly isVictoryCeremony?: boolean;
      readonly audioCue?: SfxCueId;
      readonly audioElement?: ElementId;
      readonly audioDelaySec?: number;
      readonly rescheduleAudio?: (delaySec: number) => void;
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

function bootExploreScene(options?: { readonly osReducedMotion?: boolean }): BootedEnv {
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

function listLiveFutureSfxVoices(
  internals: AudioInternalsAccess,
  nowCtx: number,
): VoiceRecordAccess[] {
  return [...internals.activeVoices].filter(
    (v) =>
      !internals.ambienceVoices.has(v) &&
      !v.disposed &&
      Number.isFinite(v.startSec) &&
      v.startSec! > nowCtx + 0.02 + 1e-6,
  );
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
    allies: [
      makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', element: 'metal', shield: 0 }),
      makeUnit({
        instanceId: 'a1',
        speciesId: 'ember_candle',
        name: '烛烬兽',
        clan: 'ember',
        side: 'ally',
        row: 'back',
        element: 'fire',
        isActive: false,
        shield: 0,
      }),
    ],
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
    binding: null,
    recentEvents,
  };
}

function buildDelayedFinalBossDefeatFixture(options?: {
  readonly floor?: number;
  readonly maxFloors?: number;
  readonly outcome?: 'slain' | 'pacted';
}): {
  readonly prevBattleRun: RunState;
  readonly postVictoryRun: RunState;
  readonly closingBattle: BattleView;
} {
  const floor = options?.floor ?? 5;
  const maxFloors = options?.maxFloors ?? 5;
  const outcome = options?.outcome ?? 'slain';
  const runBase = createRun(20261224, {
    starterParty: [{ speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
  });

  const closingEvents: BattleEventView[] =
    outcome === 'pacted'
      ? [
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
            kind: 'bind_success',
            sourceId: null,
            targetId: 'f0',
            value: null,
            effectiveness: null,
            label: '结契成功',
          },
        ]
      : [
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
            value: 48,
            effectiveness: 'advantage',
            label: '48',
          },
        ];

  const closingBattle = makeBossBattleView(closingEvents, 'water');

  const lastEvents: SimEvent[] =
    outcome === 'pacted'
      ? [
          { type: 'pact_attempted', speciesId: 'corrode_abyss', targetUid: 'f0', chanceBp: 8000 },
          {
            type: 'pact_resolved',
            speciesId: 'corrode_abyss',
            succeeded: true,
            chanceBp: 8000,
            enraged: false,
          },
          {
            type: 'boss_defeated',
            bossUid: 'f0',
            archetypeId: floor >= maxFloors ? 'f5_abyss_fume' : 'f3_abyss',
            floor,
            finalPhase: floor >= maxFloors ? 3 : 2,
            outcome: 'pacted',
            partyHealAmount: 0,
            relicRewardGranted: false,
          },
        ]
      : [
          { type: 'pact_attempted', speciesId: 'corrode_abyss', targetUid: 'f0', chanceBp: 5000 },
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
            damage: 48,
            relation: 'advantage',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
          {
            type: 'boss_defeated',
            bossUid: 'f0',
            archetypeId: floor >= maxFloors ? 'f5_abyss_fume' : 'f3_abyss',
            floor,
            finalPhase: floor >= maxFloors ? 3 : 2,
            outcome: 'slain',
            partyHealAmount: 0,
            relicRewardGranted: false,
          },
        ];

  const prevBattleRun: RunState = {
    ...runBase,
    tick: 59,
    floor,
    maxFloors,
    phase: 'battle',
    battle: null,
  };
  const postVictoryRun: RunState = {
    ...runBase,
    tick: 60,
    floor,
    maxFloors,
    phase: 'explore',
    battle: null,
    lastEvents,
  };

  return { prevBattleRun, postVictoryRun, closingBattle };
}

function buildMultiBeatHitPrefix(): {
  readonly recentEvents: BattleEventView[];
  readonly simEvents: SimEvent[];
} {
  // 4 alternating hits -> maxStepMotionDelayMs >= 600ms (> both 280ms reducedStimulus & 160ms reducedMotion caps)
  return {
    recentEvents: [
      { id: 'sim_70_0', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 8, effectiveness: 'neutral', label: '8' },
      { id: 'sim_70_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 14, effectiveness: 'neutral', label: '14' },
      { id: 'sim_70_2', kind: 'hit', sourceId: 'f0', targetId: 'a0', value: 8, effectiveness: 'neutral', label: '8' },
      { id: 'sim_70_3', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 26, effectiveness: 'advantage', label: '26' },
    ],
    simEvents: [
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
    ],
  };
}

// =============================================================================
// [F2][P1] Preserve Paired Boss Ceremony Audio on Live Calm-Mode Toggle
// =============================================================================

describe('[R24 F2][P1] ExploreScene syncMotionStimulusMode() preserves paired boss ceremony secondary audio on live calm toggle', () => {
  it('reschedules delayed final-boss boss_defeated playVictoryFanfare at <=0.28s (reducedStimulus) and <=0.16s (reducedMotion), updates audioRemainingSec, and never double-plays when already calm', () => {
    const { scene, triggerOsReducedMotion } = bootExploreScene({ osReducedMotion: false });
    const mockAudio = attachMockAudio(scene, 2.0);
    try {
      const { prevBattleRun, postVictoryRun, closingBattle } = buildDelayedFinalBossDefeatFixture({
        floor: 5,
        maxFloors: 5,
        outcome: 'slain',
      });
      const playCueSpy = vi.spyOn(mockAudio.audio, 'playCue');
      const victorySpy = vi.spyOn(mockAudio.audio, 'playVictoryFanfare');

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

      expect(scene.pendingBossCeremonies).toHaveLength(1);
      expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeGreaterThanOrEqual(0.2);
      expect(victorySpy).toHaveBeenCalledTimes(1);
      expect(victorySpy.mock.calls[0]![0]).toMatchObject({ isFinalBoss: true });

      const originalFutureVoices = listLiveFutureSfxVoices(
        mockAudio.internals,
        mockAudio.ctx.currentTime,
      );
      expect(originalFutureVoices.length).toBeGreaterThanOrEqual(2);

      // Advance 10ms -> still pending well past the 0.02s cutoff
      scene.update(1000, 10);
      mockAudio.ctx.currentTime += 0.01;

      // Live toggle 1: OS reducedStimulus ON (false -> true)
      playCueSpy.mockClear();
      victorySpy.mockClear();
      triggerOsReducedMotion(true);

      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(true);
      expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeCloseTo(0.28, 4);
      expect(scene.pendingBossCeremonies[0]!.audioRemainingSec).toBeCloseTo(0.28, 4);

      for (const oldVoice of originalFutureVoices) {
        expect(oldVoice.disposed).toBe(true);
      }

      expect(playCueSpy).toHaveBeenCalledWith('unlock-chime', { delaySec: 0.28 });
      expect(victorySpy).toHaveBeenCalledTimes(1);
      expect(victorySpy).toHaveBeenCalledWith({ isFinalBoss: true, delaySec: 0.28 });

      const calmFutureVoicesAfterOs = listLiveFutureSfxVoices(
        mockAudio.internals,
        mockAudio.ctx.currentTime,
      );
      expect(calmFutureVoicesAfterOs.length).toBeGreaterThanOrEqual(2);

      // Live toggle 2: Explicit reducedMotion ON while ALREADY in calm mode (!enteredCalm) -> ZERO double-play
      playCueSpy.mockClear();
      victorySpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();

      expect(scene.reducedMotion).toBe(true);
      expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeCloseTo(0.16, 4);
      expect(playCueSpy).not.toHaveBeenCalled();
      expect(victorySpy).not.toHaveBeenCalled();

      // Now test direct normal -> explicit reducedMotion toggle on pacted final-boss defeat (440ms -> 0.16s)
      scene.storedMotionChoice = 'full';
      triggerOsReducedMotion(false);
      scene.clearPendingBossCeremonies();
      const pactedFixture = buildDelayedFinalBossDefeatFixture({
        floor: 5,
        maxFloors: 5,
        outcome: 'pacted',
      });
      scene.runState = pactedFixture.postVictoryRun;
      scene.updatePresentationState(
        { type: 'attempt_pact' },
        pactedFixture.prevBattleRun,
        pactedFixture.postVictoryRun,
        pactedFixture.closingBattle,
      );
      scene.triggerFeedbackForStep(
        pactedFixture.postVictoryRun,
        { ...scene.currentVm, phase: 'explore', battle: null },
        pactedFixture.closingBattle,
      );

      expect(scene.pendingBossCeremonies).toHaveLength(1);
      expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeGreaterThanOrEqual(0.4);

      scene.update(1010, 10);
      mockAudio.ctx.currentTime += 0.01;

      playCueSpy.mockClear();
      victorySpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();

      expect(scene.reducedMotion).toBe(true);
      expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeCloseTo(0.16, 4);
      expect(scene.pendingBossCeremonies[0]!.audioRemainingSec).toBeCloseTo(0.16, 4);
      expect(playCueSpy).toHaveBeenCalledWith('unlock-chime', { delaySec: 0.16 });
      expect(victorySpy).toHaveBeenCalledTimes(1);
      expect(victorySpy).toHaveBeenCalledWith({ isFinalBoss: true, delaySec: 0.16 });

      // Negative control: Floor-3 non-final boss_defeated NEVER replays playVictoryFanfare
      scene.storedMotionChoice = 'full';
      triggerOsReducedMotion(false);
      scene.clearPendingBossCeremonies();
      const f3Fixture = buildDelayedFinalBossDefeatFixture({
        floor: 3,
        maxFloors: 5,
        outcome: 'slain',
      });
      scene.runState = f3Fixture.postVictoryRun;
      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        f3Fixture.prevBattleRun,
        f3Fixture.postVictoryRun,
        f3Fixture.closingBattle,
      );
      scene.triggerFeedbackForStep(
        f3Fixture.postVictoryRun,
        { ...scene.currentVm, phase: 'explore', battle: null },
        f3Fixture.closingBattle,
      );

      scene.update(1020, 10);
      mockAudio.ctx.currentTime += 0.01;
      victorySpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(victorySpy).not.toHaveBeenCalled();

      expect(mockAudio.ctx.violations).toEqual([]);
    } finally {
      mockAudio.restore();
      scene.dispose();
    }
  });

  it('replays paired playBossInterruptPayoffSfx, playBossElementShiftSfx, and playBossChargeSfx at clamped calm delays (even when primary audioCue was deduplicated to undefined)', () => {
    const { scene, triggerOsReducedMotion } = bootExploreScene({ osReducedMotion: false });
    const mockAudio = attachMockAudio(scene, 4.0);
    try {
      const playCueSpy = vi.spyOn(mockAudio.audio, 'playCue');
      const interruptSfxSpy = vi.spyOn(mockAudio.audio, 'playBossInterruptPayoffSfx');
      const shiftSfxSpy = vi.spyOn(mockAudio.audio, 'playBossElementShiftSfx');
      const chargeSfxSpy = vi.spyOn(mockAudio.audio, 'playBossChargeSfx');

      const runBase = createRun(20261225, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const prefix = buildMultiBeatHitPrefix();

      // Part A: Combined turn where shield_break already ran in recentEvents (playedShieldBreakInStep=true -> audioCue=undefined on boss_charge_interrupted)
      // AND boss_phase_changed owns boss-gong (playedBossGong=true -> audioCue=undefined on boss_element_shifted & boss_charge_started)!
      const combinedBattle = makeBossBattleView(
        [
          ...prefix.recentEvents,
          {
            id: 'sim_70_4',
            kind: 'shield_break',
            sourceId: null,
            targetId: 'f0',
            value: null,
            effectiveness: null,
            label: '破盾',
          },
        ],
        'fire',
      );
      const combinedState: RunState = {
        ...runBase,
        tick: 70,
        phase: 'battle',
        battle: null,
        lastEvents: [
          ...prefix.simEvents,
          { type: 'shield_broken', targetUid: 'f0' },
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
            type: 'boss_element_shifted',
            bossUid: 'f0',
            fromElement: 'fire',
            toElement: 'earth',
            phase: 2,
          },
          {
            type: 'boss_charge_started',
            bossUid: 'f0',
            ultimateId: 'kiln_inferno',
            element: 'earth',
            remainingTurns: 2,
            shieldGained: 24,
            interruptKinds: ['shield_break'],
          },
        ],
      };

      scene.triggerFeedbackForStep(
        combinedState,
        { ...scene.currentVm, phase: 'battle', battle: combinedBattle },
        combinedBattle,
      );

      // Verify all 3 secondary-only boss audio entries are scheduled cleanly
      // (interrupt + element_shift on pendingBossCeremonies with audioCue=undefined, charge on pendingDelayedBossAudio)
      const secondaryOnlyEntries = scene.pendingBossCeremonies.filter(
        (e) => e.audioCue === undefined && e.rescheduleAudio !== undefined,
      );
      expect(secondaryOnlyEntries).toHaveLength(2);
      expect(scene.pendingDelayedBossAudio).toHaveLength(1);

      const originalFutureVoices = listLiveFutureSfxVoices(
        mockAudio.internals,
        mockAudio.ctx.currentTime,
      );
      expect(originalFutureVoices.length).toBeGreaterThanOrEqual(4);

      scene.update(1000, 10);
      mockAudio.ctx.currentTime += 0.01;

      playCueSpy.mockClear();
      interruptSfxSpy.mockClear();
      shiftSfxSpy.mockClear();
      chargeSfxSpy.mockClear();

      // Toggle OS reducedStimulus ON -> clamp to 0.28s
      triggerOsReducedMotion(true);

      // boss-gong replayed ONCE (owned by boss_phase_changed); shield-break NOT duplicated!
      expect(playCueSpy.mock.calls.filter(([cue]) => cue === 'boss-gong')).toHaveLength(1);
      expect(playCueSpy.mock.calls.filter(([cue]) => cue === 'shield-break')).toHaveLength(0);

      // ALL THREE secondary boss SFX replayed cleanly at delaySec=0.28!
      expect(interruptSfxSpy).toHaveBeenCalledTimes(1);
      expect(interruptSfxSpy).toHaveBeenCalledWith({ element: 'fire', delaySec: 0.28 });

      expect(shiftSfxSpy).toHaveBeenCalledTimes(1);
      expect(shiftSfxSpy).toHaveBeenCalledWith({ toElement: 'earth', delaySec: 0.28 });

      expect(chargeSfxSpy).toHaveBeenCalledTimes(1);
      expect(chargeSfxSpy).toHaveBeenCalledWith({ element: 'earth', delaySec: 0.28 });

      for (const entry of scene.pendingBossCeremonies) {
        expect(entry.remainingSec).toBeCloseTo(0.28, 4);
        expect(entry.audioRemainingSec).toBeCloseTo(0.28, 4);
      }
      for (const delayedEntry of scene.pendingDelayedBossAudio) {
        expect(delayedEntry.remainingSec).toBeCloseTo(0.28, 4);
      }

      for (const oldVoice of originalFutureVoices) {
        expect(oldVoice.disposed).toBe(true);
      }
      const calmFutureVoices = listLiveFutureSfxVoices(
        mockAudio.internals,
        mockAudio.ctx.currentTime,
      );
      expect(calmFutureVoices.length).toBeGreaterThanOrEqual(4);

      // Already calm -> repeated sync or tightening to reducedMotion MUST NOT double-play
      playCueSpy.mockClear();
      interruptSfxSpy.mockClear();
      shiftSfxSpy.mockClear();
      chargeSfxSpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(playCueSpy).not.toHaveBeenCalled();
      expect(interruptSfxSpy).not.toHaveBeenCalled();
      expect(shiftSfxSpy).not.toHaveBeenCalled();
      expect(chargeSfxSpy).not.toHaveBeenCalled();

      // Part B: Solo boss_charge_started (owns boss-gong) under direct normal -> reducedMotion (0.16s)
      scene.storedMotionChoice = 'full';
      triggerOsReducedMotion(false);
      scene.clearPendingBossCeremonies();

      const soloChargeBattle = makeBossBattleView(prefix.recentEvents, 'water');
      scene.triggerFeedbackForStep(
        {
          ...runBase,
          tick: 71,
          phase: 'battle',
          battle: null,
          lastEvents: [
            ...prefix.simEvents,
            {
              type: 'boss_charge_started',
              bossUid: 'f0',
              ultimateId: 'abyss_deluge',
              element: 'water',
              remainingTurns: 2,
              shieldGained: 24,
              interruptKinds: ['shield_break'],
            },
          ],
        },
        { ...scene.currentVm, phase: 'battle', battle: soloChargeBattle },
        soloChargeBattle,
      );

      scene.update(1010, 10);
      mockAudio.ctx.currentTime += 0.01;
      playCueSpy.mockClear();
      chargeSfxSpy.mockClear();

      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();

      expect(playCueSpy).toHaveBeenCalledTimes(1);
      expect(playCueSpy).toHaveBeenCalledWith('boss-gong', { delaySec: 0.16 });
      expect(chargeSfxSpy).toHaveBeenCalledTimes(1);
      expect(chargeSfxSpy).toHaveBeenCalledWith({ element: 'water', delaySec: 0.16 });
      expect(scene.pendingDelayedBossAudio).toHaveLength(1);
      expect(scene.pendingDelayedBossAudio[0]!.remainingSec).toBeCloseTo(0.16, 4);

      expect(mockAudio.ctx.violations).toEqual([]);
    } finally {
      mockAudio.restore();
      scene.dispose();
    }
  });

  it('replays delayed boss_ultimate_unleashed playElementalCombatSfx (no entry.audioCue) at <=0.28s (reducedStimulus) and <=0.16s (reducedMotion) preserving tier/isAoe/shield flags', () => {
    const { scene, triggerOsReducedMotion } = bootExploreScene({ osReducedMotion: false });
    const mockAudio = attachMockAudio(scene, 6.0);
    try {
      const elementalSpy = vi.spyOn(mockAudio.audio, 'playElementalCombatSfx');
      const playCueSpy = vi.spyOn(mockAudio.audio, 'playCue');
      const runBase = createRun(20261226, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      // Post-failed-pact boss ultimate (600ms delay) hitting both allies -> tier='ultimate', isAoe=true, shieldAbsorbed=true
      const ultBattle = makeBossBattleView(
        [
          {
            id: 'sim_80_0',
            kind: 'bind_attempt',
            sourceId: 'a0',
            targetId: 'f0',
            value: null,
            effectiveness: null,
            label: '结契',
          },
          {
            id: 'sim_80_1',
            kind: 'bind_fail_rage',
            sourceId: 'f0',
            targetId: 'f0',
            value: null,
            effectiveness: null,
            label: '激怒',
          },
          {
            id: 'sim_80_2',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 34,
            effectiveness: 'neutral',
            label: '34',
          },
          {
            id: 'sim_80_3',
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a1',
            value: 28,
            effectiveness: 'neutral',
            label: '28',
          },
        ],
        'water',
      );
      const ultState: RunState = {
        ...runBase,
        tick: 80,
        phase: 'battle',
        battle: null,
        lastEvents: [
          { type: 'pact_attempted', speciesId: 'corrode_abyss', targetUid: 'f0', chanceBp: 5000 },
          {
            type: 'pact_resolved',
            speciesId: 'corrode_abyss',
            succeeded: false,
            chanceBp: 5000,
            enraged: true,
          },
          {
            type: 'attack_resolved',
            actorUid: 'f0',
            targetUid: 'a0',
            skillId: 'abyss_deluge',
            damage: 34,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 10,
          },
          {
            type: 'attack_resolved',
            actorUid: 'f0',
            targetUid: 'a1',
            skillId: 'abyss_deluge',
            damage: 28,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'boss_ultimate_unleashed',
            bossUid: 'f0',
            ultimateId: 'abyss_deluge',
            element: 'water',
            totalDamage: 62,
            targetsHit: 2,
            targetRow: 'all',
          },
        ],
      };

      // Pass 1: Live OS reducedStimulus toggle (0.60s -> 0.28s)
      scene.triggerFeedbackForStep(
        ultState,
        { ...scene.currentVm, phase: 'battle', battle: ultBattle },
        ultBattle,
      );

      expect(scene.pendingDelayedBossAudio).toHaveLength(1);
      expect(scene.pendingDelayedBossAudio[0]!.remainingSec).toBeCloseTo(0.6, 3);

      const originalFutureVoices = listLiveFutureSfxVoices(
        mockAudio.internals,
        mockAudio.ctx.currentTime,
      );
      expect(originalFutureVoices.length).toBeGreaterThanOrEqual(1);

      scene.update(1000, 10);
      mockAudio.ctx.currentTime += 0.01;

      elementalSpy.mockClear();
      playCueSpy.mockClear();
      triggerOsReducedMotion(true);

      expect(playCueSpy).not.toHaveBeenCalled();
      expect(elementalSpy).toHaveBeenCalledTimes(1);
      expect(elementalSpy).toHaveBeenCalledWith({
        element: 'water',
        tier: 'ultimate',
        isAoe: true,
        shieldAbsorbed: true,
        delaySec: 0.28,
      });
      expect(scene.pendingDelayedBossAudio[0]!.remainingSec).toBeCloseTo(0.28, 4);

      for (const oldVoice of originalFutureVoices) {
        expect(oldVoice.disposed).toBe(true);
      }
      const calmFutureVoices = listLiveFutureSfxVoices(
        mockAudio.internals,
        mockAudio.ctx.currentTime,
      );
      expect(calmFutureVoices.length).toBeGreaterThanOrEqual(1);

      // Pass 2: Live explicit reducedMotion toggle directly from normal mode (0.60s -> 0.16s)
      scene.storedMotionChoice = 'full';
      triggerOsReducedMotion(false);
      scene.clearPendingBossCeremonies();

      scene.triggerFeedbackForStep(
        ultState,
        { ...scene.currentVm, phase: 'battle', battle: ultBattle },
        ultBattle,
      );
      scene.update(1010, 10);
      mockAudio.ctx.currentTime += 0.01;

      elementalSpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();

      expect(elementalSpy).toHaveBeenCalledTimes(1);
      expect(elementalSpy).toHaveBeenCalledWith({
        element: 'water',
        tier: 'ultimate',
        isAoe: true,
        shieldAbsorbed: true,
        delaySec: 0.16,
      });
      expect(scene.pendingDelayedBossAudio[0]!.remainingSec).toBeCloseTo(0.16, 4);
      expect(mockAudio.ctx.violations).toEqual([]);
    } finally {
      mockAudio.restore();
      scene.dispose();
    }
  });

  it('never replays secondary audio when prevAudioRemainingSec <= 0.02 or !enteredCalm, preserves shorter <=0.16s delays without inflation, handles calm->full->calm cleanly, and never throws on partial audio stubs', () => {
    const { scene, triggerOsReducedMotion } = bootExploreScene({ osReducedMotion: false });
    const mockAudio = attachMockAudio(scene, 8.0);
    try {
      const victorySpy = vi.spyOn(mockAudio.audio, 'playVictoryFanfare');
      const interruptSpy = vi.spyOn(mockAudio.audio, 'playBossInterruptPayoffSfx');
      const shiftSpy = vi.spyOn(mockAudio.audio, 'playBossElementShiftSfx');
      const chargeSpy = vi.spyOn(mockAudio.audio, 'playBossChargeSfx');
      const elementalSpy = vi.spyOn(mockAudio.audio, 'playElementalCombatSfx');

      // 1. Shorter timer (80ms <= 160ms) is NOT inflated, yet >0.02s secondary audio IS replayed at 0.08s
      const replayShort = vi.fn((d: number) => {
        mockAudio.audio.playVictoryFanfare({ isFinalBoss: true, delaySec: d });
      });
      scene.scheduleBossCeremony(80, () => {}, {
        isVictoryCeremony: true,
        audioDelaySec: 0.08,
        rescheduleAudio: replayShort,
      });
      mockAudio.audio.playVictoryFanfare({ isFinalBoss: true, delaySec: 0.08 });

      // 2. Exact 0.02s boundary and 0.015s immediate entries MUST NOT replay secondary audio
      const replayBoundary = vi.fn((d: number) => {
        mockAudio.audio.playBossInterruptPayoffSfx({ element: 'fire', delaySec: d });
      });
      scene.scheduleBossCeremony(20, () => {}, {
        audioDelaySec: 0.02,
        rescheduleAudio: replayBoundary,
      });
      mockAudio.audio.playBossInterruptPayoffSfx({ element: 'fire', delaySec: 0.02 });

      const replayImmediate = vi.fn((d: number) => {
        mockAudio.audio.playBossElementShiftSfx({ toElement: 'wood', delaySec: d });
      });
      scene.scheduleBossCeremony(15, () => {}, {
        audioDelaySec: 0.015,
        rescheduleAudio: replayImmediate,
      });

      // 3. Drifted >0.85s capped audio whose audioRemainingSec has reached 0.01s (<= 0.02s) MUST NOT replay
      const replayDrifted = vi.fn((d: number) => {
        mockAudio.audio.playBossChargeSfx({ element: 'earth', delaySec: d });
      });
      scene.pendingBossCeremonies.push({
        remainingSec: 0.16,
        run: () => {},
        audioRemainingSec: 0.01,
        rescheduleAudio: replayDrifted,
      });

      // 4. Real end-to-end final-boss defeat whose remainingSec has elapsed down to <= 0.02s before toggle
      const immediateVoicesBefore = [...mockAudio.internals.activeVoices].filter(
        (v) =>
          !mockAudio.internals.ambienceVoices.has(v) &&
          Number.isFinite(v.startSec) &&
          v.startSec! <= mockAudio.ctx.currentTime + 0.02 + 1e-6,
      );
      expect(immediateVoicesBefore).toHaveLength(1);

      victorySpy.mockClear();
      interruptSpy.mockClear();
      shiftSpy.mockClear();
      chargeSpy.mockClear();
      elementalSpy.mockClear();

      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();

      expect(scene.pendingBossCeremonies[0]!.remainingSec).toBeCloseTo(0.08, 4);
      expect(scene.pendingBossCeremonies[0]!.audioRemainingSec).toBeCloseTo(0.08, 4);
      expect(replayShort).toHaveBeenCalledTimes(1);
      expect(replayShort).toHaveBeenCalledWith(0.08);
      expect(victorySpy).toHaveBeenCalledTimes(1);
      expect(victorySpy).toHaveBeenCalledWith({ isFinalBoss: true, delaySec: 0.08 });

      expect(replayBoundary).not.toHaveBeenCalled();
      expect(replayImmediate).not.toHaveBeenCalled();
      expect(replayDrifted).not.toHaveBeenCalled();
      expect(interruptSpy).not.toHaveBeenCalled();
      expect(shiftSpy).not.toHaveBeenCalled();
      expect(chargeSpy).not.toHaveBeenCalled();
      expect(elementalSpy).not.toHaveBeenCalled();

      // Exact 0.02s voice survived setReducedStimulus(true) untouched
      for (const iv of immediateVoicesBefore) {
        expect(iv.disposed).toBe(false);
      }

      // 5. Calm -> full -> calm cycle:
      //    - calm -> full MUST NOT replay
      //    - full -> calm AGAIN while 0.08s > 0.02s DOES replay cleanly once
      replayShort.mockClear();
      victorySpy.mockClear();
      scene.storedMotionChoice = 'full';
      scene.syncMotionStimulusMode();
      expect(replayShort).not.toHaveBeenCalled();
      expect(victorySpy).not.toHaveBeenCalled();

      triggerOsReducedMotion(true);
      expect(replayShort).toHaveBeenCalledTimes(1);
      expect(replayShort).toHaveBeenCalledWith(0.08);
      expect(victorySpy).toHaveBeenCalledTimes(1);

      // 6. Advancing past 0.16s (4 x 50ms frames, since update() caps dtSec at 0.05s) drains pendingBossCeremonies cleanly (zero retained closures)
      for (let i = 1; i <= 4; i += 1) {
        scene.update(1000 + i * 50, 50);
      }
      expect(scene.pendingBossCeremonies).toHaveLength(0);

      // 7. Partial audio stubs lacking secondary methods NEVER throw on live calm toggle
      //    across ALL 5 boss ceremony types (boss_defeated, boss_charge_interrupted, boss_element_shifted, boss_charge_started, boss_ultimate_unleashed)
      const stubs: readonly Partial<NightcodexAudio>[] = [
        {},
        { setReducedStimulus: vi.fn() },
        { playCue: vi.fn() },
      ];
      const { prevBattleRun, postVictoryRun, closingBattle } = buildDelayedFinalBossDefeatFixture({
        floor: 5,
        maxFloors: 5,
        outcome: 'slain',
      });
      const stubRunBase = createRun(20261227, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const stubPrefix = buildMultiBeatHitPrefix();
      const stubMidBattle = makeBossBattleView(stubPrefix.recentEvents, 'fire');
      for (const stub of stubs) {
        scene.audio = mockAudio.audio;
        scene.storedMotionChoice = 'full';
        triggerOsReducedMotion(false);
        scene.clearPendingBossCeremonies();

        // Schedule delayed final-boss defeat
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
        const defeatCeremonies = [...scene.pendingBossCeremonies];

        // Also schedule delayed interrupt + element shift + charge + ultimate in mid-battle
        scene.triggerFeedbackForStep(
          {
            ...stubRunBase,
            tick: 90,
            phase: 'battle',
            battle: null,
            lastEvents: [
              ...stubPrefix.simEvents,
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
                type: 'boss_element_shifted',
                bossUid: 'f0',
                fromElement: 'fire',
                toElement: 'earth',
                phase: 2,
              },
              {
                type: 'boss_charge_started',
                bossUid: 'f0',
                ultimateId: 'kiln_inferno',
                element: 'earth',
                remainingTurns: 2,
                shieldGained: 24,
                interruptKinds: ['shield_break'],
              },
              {
                type: 'boss_ultimate_unleashed',
                bossUid: 'f0',
                ultimateId: 'kiln_inferno',
                element: 'fire',
                totalDamage: 30,
                targetsHit: 1,
                targetRow: 'all',
              },
            ],
          },
          { ...scene.currentVm, phase: 'battle', battle: stubMidBattle },
          stubMidBattle,
        );
        scene.pendingBossCeremonies.push(...defeatCeremonies);
        expect(
          scene.pendingBossCeremonies.length + scene.pendingDelayedBossAudio.length,
        ).toBeGreaterThanOrEqual(4);

        scene.audio = stub as unknown as NightcodexAudio;
        expect(() => {
          scene.storedMotionChoice = 'reduced';
          scene.syncMotionStimulusMode();
        }).not.toThrow();
        for (const entry of scene.pendingBossCeremonies) {
          expect(entry.remainingSec).toBeLessThanOrEqual(0.16 + 1e-6);
        }
        for (const delayedEntry of scene.pendingDelayedBossAudio) {
          expect(delayedEntry.remainingSec).toBeLessThanOrEqual(0.16 + 1e-6);
        }
      }

      expect(mockAudio.ctx.violations).toEqual([]);
    } finally {
      mockAudio.restore();
      scene.dispose();
    }
  });
});
