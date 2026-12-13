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

import { NightcodexAudio } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE, type ElementId } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type Input, type RunState, type SimEvent } from '../src/sim/index';
import type { BattleEventView, BattleView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Canvas Paint Recorder (counts strokes, fills, and #FFF6DF checks)
// =============================================================================

interface PaintRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: string[];
  readonly strokeStyles: string[];
  readonly reset: () => void;
}

function isWarmIvoryStyle(style: string): boolean {
  const lower = style.toLowerCase();
  return lower.includes('#fff6df') || lower.includes('255, 246, 223');
}

function createPaintRecorder(): PaintRecorder {
  const fills: string[] = [];
  const strokeStyles: string[] = [];
  const fakeGradient = { addColorStop: () => {} };

  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let globalAlpha = 1;
  let lineWidth = 1;
  let font = '700 14px sans-serif';
  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    font: string;
  }> = [];

  const ctxObj = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: string | CanvasGradient | CanvasPattern) {
      fillStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: string | CanvasGradient | CanvasPattern) {
      strokeStyle = typeof v === 'string' ? v : '[gradient]';
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get font(): string {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowBlur: 0,
    shadowColor: 'transparent',
    save: () => {
      stack.push({ fillStyle, strokeStyle, globalAlpha, lineWidth, font });
    },
    restore: () => {
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        globalAlpha = prev.globalAlpha;
        lineWidth = prev.lineWidth;
        font = prev.font;
      }
    },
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
    fill: () => {
      fills.push(fillStyle);
    },
    stroke: () => {
      strokeStyles.push(strokeStyle);
    },
    clip: () => {},
    fillRect: () => {
      fills.push(fillStyle);
    },
    strokeRect: () => {
      strokeStyles.push(strokeStyle);
    },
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

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    fills,
    strokeStyles,
    reset: () => {
      fills.length = 0;
      strokeStyles.length = 0;
    },
  };
}

// =============================================================================
// Minimal Headless DOM Harness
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
    el.getContext = () => createPaintRecorder().ctx;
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

interface PendingDelayedBossAudioEntry {
  remainingSec: number;
  rescheduleAudio: (delaySec: number) => void;
}

interface BootedSceneAccess {
  create(): void;
  dispose(): void;
  update(time: number, delta: number): void;
  audio: NightcodexAudio;
  vfx: BattleVfxDirector;
  currentVm: UiViewModel;
  runState: RunState | null;
  storedMotionChoice: 'full' | 'reduced' | null;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  battleOutroView: BattleView | null;
  battleOutroRemainingSec: number;
  pendingDelayedBossAudio: PendingDelayedBossAudioEntry[];
  syncMotionStimulusMode(): void;
  clearPendingBossCeremonies(options?: {
    readonly preserveVictoryCeremonies?: boolean;
    readonly flushVictoryCeremonies?: boolean;
  }): void;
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
        search: '?new=1&seed=20261229',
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

function advanceSceneMs(
  scene: BootedSceneAccess,
  totalMs: number,
  startTimeMs = 1000,
): number {
  let remaining = totalMs;
  let now = startTimeMs;
  while (remaining > 0) {
    const stepMs = Math.min(40, remaining);
    now += stepMs;
    scene.update(now, stepMs);
    remaining -= stepMs;
  }
  return now;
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

function buildBeat2LethalVictoryFixture(options?: {
  readonly foeElement?: ElementId;
}): {
  readonly prevBattleRun: RunState;
  readonly postVictoryRun: RunState;
  readonly closingBattle: BattleView;
} {
  const foeElement = options?.foeElement ?? 'water';
  const runBase = createRun(20261229, {
    starterParty: [{ speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
  });

  // 4 alternating hits (Beat 0 f0->a0, Beat 1 a0->f0, Beat 2 f0->a0, Beat 3 a0->f0 lethal)
  // produces defeatDelayMs >= 455ms (> 420ms reduced-motion victory outro!).
  const closingEvents: BattleEventView[] = [
    {
      id: 'sim_40_0',
      kind: 'hit',
      sourceId: 'f0',
      targetId: 'a0',
      value: 8,
      effectiveness: 'neutral',
      label: '8',
    },
    {
      id: 'sim_40_1',
      kind: 'hit',
      sourceId: 'a0',
      targetId: 'f0',
      value: 14,
      effectiveness: 'neutral',
      label: '14',
    },
    {
      id: 'sim_40_2',
      kind: 'hit',
      sourceId: 'f0',
      targetId: 'a0',
      value: 8,
      effectiveness: 'neutral',
      label: '8',
    },
    {
      id: 'sim_40_3',
      kind: 'hit',
      sourceId: 'a0',
      targetId: 'f0',
      value: 32,
      effectiveness: 'advantage',
      label: '32',
    },
  ];

  const closingBattle: BattleView = {
    turn: 4,
    isBoss: false,
    allies: [makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', element: 'metal' })],
    foes: [
      makeUnit({
        instanceId: 'f0',
        speciesId: 'corrode_abyss',
        name: '渊蚀兽',
        clan: 'corrode',
        element: foeElement,
        side: 'foe',
        row: 'front',
        isBoss: false,
        isActive: true,
        hp: 20,
        maxHp: 100,
      }),
    ],
    activeSkills: [],
    binding: null,
    recentEvents: closingEvents,
  };

  const lastEvents: SimEvent[] = [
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
      damage: 32,
      relation: 'advantage',
      isCrit: false,
      blockedByShield: 0,
    },
    { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
  ];

  const prevBattleRun: RunState = {
    ...runBase,
    tick: 39,
    floor: 1,
    maxFloors: 5,
    phase: 'battle',
    battle: null,
  };

  const postVictoryRun: RunState = {
    ...runBase,
    tick: 40,
    floor: 1,
    maxFloors: 5,
    phase: 'explore',
    battle: null,
    lastEvents,
  };

  return { prevBattleRun, postVictoryRun, closingBattle };
}

// =============================================================================
// [R25-P1-4] Live full -> reducedMotion Defeat VFX & Audio Sync
// =============================================================================

describe('[R25-P1-4] BattleVfxDirector.setReducedMotion(true) clamps queued defeat_ring and defeat_fade to <= 160ms', () => {
  it('clamps 500ms-delayed defeat_ring and defeat_fade to <= 160ms so defeat visuals render visibly inside the 0.42s reduced victory outro with 0 fills and 0 #FFF6DF', () => {
    const vfx = new BattleVfxDirector({ reducedMotion: false });
    vfx.triggerUnitDefeat('f0', BATTLE_STAGE_SLOTS.foeFront, 500, { element: 'water' });

    // Live toggle full -> reducedMotion while defeat visuals are queued at 500ms
    vfx.setReducedMotion(true);

    // At t = 200ms (activeAge = 40ms past the 160ms clamp): defeat_ring is actively rendering and defeat_fade has begun collapsing
    vfx.update(0.2);
    const rec200 = createPaintRecorder();
    vfx.draw(rec200.ctx, VIEWPORT.width, VIEWPORT.height);

    expect(rec200.strokeStyles.length).toBeGreaterThan(0);
    expect(rec200.fills).toHaveLength(0);
    expect(rec200.strokeStyles.some(isWarmIvoryStyle)).toBe(false);

    const xform200 = vfx.getUnitTransform('f0');
    expect(xform200.offsetY).toBeGreaterThan(0);
    expect(xform200.scaleY).toBeLessThan(1);

    // At t = 260ms (+60ms, activeAge = 100ms, still well inside 420ms reduced outro): defeat_fade is actively fading (alpha < 1) & collapsing
    vfx.update(0.06);
    const rec260 = createPaintRecorder();
    vfx.draw(rec260.ctx, VIEWPORT.width, VIEWPORT.height);

    expect(rec260.strokeStyles.length).toBeGreaterThan(0);
    expect(rec260.fills).toHaveLength(0);
    expect(rec260.strokeStyles.some(isWarmIvoryStyle)).toBe(false);

    const xform260 = vfx.getUnitTransform('f0');
    expect(xform260.alpha).toBeLessThan(1);
    expect(xform260.offsetY).toBeGreaterThan(3);
  });

  it('does NOT inflate shorter <= 160ms defeat delays (e.g. 80ms) to 160ms on live setReducedMotion(true)', () => {
    const vfx = new BattleVfxDirector({ reducedMotion: false });
    vfx.triggerUnitDefeat('f_short', BATTLE_STAGE_SLOTS.foeFront, 80, { element: 'fire' });

    vfx.setReducedMotion(true);

    // Advance 100ms (> 80ms, strictly < 160ms): MUST already render defeat_ring and collapse defeat_fade
    vfx.update(0.1);
    const rec = createPaintRecorder();
    vfx.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height);

    expect(rec.strokeStyles.length).toBeGreaterThan(0);
    expect(rec.fills).toHaveLength(0);
    expect(rec.strokeStyles.some(isWarmIvoryStyle)).toBe(false);

    const xform = vfx.getUnitTransform('f_short');
    expect(xform.offsetY).toBeGreaterThan(0);

    // Advance +50ms (total 150ms, still < 160ms, activeAge = 70ms > 60.8ms): alpha is already < 1!
    vfx.update(0.05);
    const xform150 = vfx.getUnitTransform('f_short');
    expect(xform150.alpha).toBeLessThan(1);
    expect(xform150.offsetY).toBeGreaterThan(3);

    // Partially-elapsed 500ms defeat (100ms elapsed -> 400ms remaining) also clamps to <= 160ms remaining
    const vfxMid = new BattleVfxDirector({ reducedMotion: false });
    vfxMid.triggerUnitDefeat('f_mid', BATTLE_STAGE_SLOTS.foeFront, 500, { element: 'earth' });
    vfxMid.update(0.1);
    vfxMid.setReducedMotion(true);
    vfxMid.update(0.2);
    const recMid = createPaintRecorder();
    vfxMid.draw(recMid.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recMid.strokeStyles.length).toBeGreaterThan(0);
    expect(recMid.fills).toHaveLength(0);
    expect(recMid.strokeStyles.some(isWarmIvoryStyle)).toBe(false);
    expect(vfxMid.getUnitTransform('f_mid').offsetY).toBeGreaterThan(0);
    vfxMid.update(0.06);
    expect(vfxMid.getUnitTransform('f_mid').alpha).toBeLessThan(1);
  });

  it('clamps 500ms & 650ms defeat_ring, defeat_fade, and matching defeat ash particles to <= 280ms on live setReducedStimulus(true) (reducedMotion: false) without inflating <= 280ms delays', () => {
    interface VfxInternalsAccess {
      stageEffects: Array<{ kind: string; ageMs: number; x: number; y: number }>;
      unitMotions: Array<{ kind: string; unitId: string; ageMs: number; delayMs: number }>;
      particles: Array<{ active: boolean; kind: string; ageMs: number; x: number; y: number }>;
    }

    for (const delayMs of [500, 650] as const) {
      const vfx = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
      vfx.triggerUnitDefeat('f_rs', BATTLE_STAGE_SLOTS.foeFront, delayMs, { element: 'water' });

      // Live OS reducedStimulus toggle (reducedMotion remains false)
      vfx.setReducedStimulus(true);

      const internals = vfx as unknown as VfxInternalsAccess;
      const ring = internals.stageEffects.find((e) => e.kind === 'defeat_ring');
      const fade = internals.unitMotions.find(
        (m) => m.kind === 'defeat_fade' && m.unitId === 'f_rs',
      );
      const ashParticles = internals.particles.filter(
        (p) => p !== undefined && p.active && (p.kind === 'shard' || p.kind === 'ink_drop'),
      );

      expect(ring).toBeDefined();
      expect(ring!.ageMs).toBe(-280);
      expect(fade).toBeDefined();
      expect(fade!.delayMs - fade!.ageMs).toBe(280);
      expect(ashParticles.length).toBe(10);
      for (const p of ashParticles) {
        expect(p.ageMs).toBe(-280);
      }

      // Just before 280ms (t = 270ms): ring, ash burst, and collapse have NOT started early
      vfx.update(0.27);
      const rec270 = createPaintRecorder();
      vfx.draw(rec270.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(rec270.strokeStyles).toHaveLength(0);
      expect(rec270.fills).toHaveLength(0);
      expect(vfx.getUnitTransform('f_rs').offsetY).toBe(0);

      // At t = 320ms (+50ms, activeAge = 40ms, well inside 560ms outro): ring, ash particles, and collapse all render in 0ms sync
      vfx.update(0.05);
      const rec320 = createPaintRecorder();
      vfx.draw(rec320.ctx, VIEWPORT.width, VIEWPORT.height);
      expect(rec320.strokeStyles.length).toBeGreaterThan(0);
      expect(rec320.fills.length).toBeGreaterThan(0);
      expect(rec320.strokeStyles.some(isWarmIvoryStyle)).toBe(false);
      expect(rec320.fills.some(isWarmIvoryStyle)).toBe(false);
      expect(vfx.getUnitTransform('f_rs').offsetY).toBeGreaterThan(0);

      // At t = 380ms (+60ms, activeAge = 100ms, still inside 560ms outro): alpha < 1 and visibly collapsing
      vfx.update(0.06);
      const xform380 = vfx.getUnitTransform('f_rs');
      expect(xform380.alpha).toBeLessThan(1);
      expect(xform380.offsetY).toBeGreaterThan(3);
    }

    // Shorter <= 280ms delay (120ms) MUST NOT be inflated to 280ms under live setReducedStimulus(true)
    const vfxShort = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    vfxShort.triggerUnitDefeat('f_rs_short', BATTLE_STAGE_SLOTS.foeFront, 120, { element: 'fire' });
    vfxShort.setReducedStimulus(true);
    const shortInternals = vfxShort as unknown as VfxInternalsAccess;
    expect(shortInternals.stageEffects.find((e) => e.kind === 'defeat_ring')?.ageMs).toBe(-120);
    expect(
      shortInternals.unitMotions.find((m) => m.kind === 'defeat_fade')?.delayMs,
    ).toBe(120);
    const shortAsh = shortInternals.particles.filter(
      (p) => p !== undefined && p.active && (p.kind === 'shard' || p.kind === 'ink_drop'),
    );
    expect(shortAsh.length).toBe(10);
    for (const p of shortAsh) {
      expect(p.ageMs).toBe(-120);
    }
    vfxShort.update(0.16);
    const recShort = createPaintRecorder();
    vfxShort.draw(recShort.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recShort.strokeStyles.length).toBeGreaterThan(0);
    expect(recShort.fills.length).toBeGreaterThan(0);
    expect(vfxShort.getUnitTransform('f_rs_short').offsetY).toBeGreaterThan(0);

    // Partially-elapsed 650ms defeat (100ms elapsed -> 550ms remaining) clamps ring, fade, and ash particles to 280ms remaining
    const vfxMid = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    vfxMid.triggerUnitDefeat('f_rs_mid', BATTLE_STAGE_SLOTS.foeFront, 650, { element: 'earth' });
    vfxMid.update(0.1);
    vfxMid.setReducedStimulus(true);
    const midInternals = vfxMid as unknown as VfxInternalsAccess;
    expect(midInternals.stageEffects.find((e) => e.kind === 'defeat_ring')?.ageMs).toBe(-280);
    const midFade = midInternals.unitMotions.find((m) => m.kind === 'defeat_fade');
    expect(midFade).toBeDefined();
    expect(midFade!.delayMs - midFade!.ageMs).toBe(280);
    const midAsh = midInternals.particles.filter(
      (p) => p !== undefined && p.active && (p.kind === 'shard' || p.kind === 'ink_drop'),
    );
    expect(midAsh.length).toBe(10);
    for (const p of midAsh) {
      expect(p.ageMs).toBe(-280);
    }
  });

  it('never rewinds or resets an already-started defeat (ageMs >= 0 / m.ageMs >= m.delayMs) on live setReducedMotion(true) or setReducedStimulus(true)', () => {
    interface VfxInternalsAccess {
      stageEffects: Array<{ kind: string; ageMs: number }>;
      unitMotions: Array<{ kind: string; unitId: string; ageMs: number; delayMs: number }>;
      particles: Array<{ active: boolean; kind: string; ageMs: number }>;
    }

    // Subcase A: live setReducedStimulus(true) after defeat already started (activeAge = 100ms)
    const vfxRs = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    vfxRs.triggerUnitDefeat('f_started_rs', BATTLE_STAGE_SLOTS.foeFront, 500, { element: 'water' });
    vfxRs.update(0.6); // 500ms delay + 100ms active collapse

    const rsInternals = vfxRs as unknown as VfxInternalsAccess;
    const rsRingBefore = rsInternals.stageEffects.find((e) => e.kind === 'defeat_ring')!;
    const rsFadeBefore = rsInternals.unitMotions.find((m) => m.kind === 'defeat_fade')!;
    const rsAshAgesBefore = rsInternals.particles
      .filter((p) => p !== undefined && p.active && (p.kind === 'shard' || p.kind === 'ink_drop'))
      .map((p) => p.ageMs);
    const rsXformBefore = { ...vfxRs.getUnitTransform('f_started_rs') };

    expect(rsRingBefore.ageMs).toBeCloseTo(100, 3);
    expect(rsFadeBefore.ageMs).toBeCloseTo(600, 3);
    expect(rsFadeBefore.delayMs).toBe(500);
    expect(rsXformBefore.alpha).toBeLessThan(1);
    expect(rsXformBefore.offsetY).toBeGreaterThan(3);
    expect(rsAshAgesBefore).toHaveLength(10);

    vfxRs.setReducedStimulus(true);

    expect(rsRingBefore.ageMs).toBeCloseTo(100, 3);
    expect(rsFadeBefore.ageMs).toBeCloseTo(600, 3);
    expect(rsFadeBefore.delayMs).toBe(500);
    const rsAshAgesAfter = rsInternals.particles
      .filter((p) => p !== undefined && p.active && (p.kind === 'shard' || p.kind === 'ink_drop'))
      .map((p) => p.ageMs);
    expect(rsAshAgesAfter).toEqual(rsAshAgesBefore);
    const rsXformImmediatelyAfter = vfxRs.getUnitTransform('f_started_rs');
    expect(rsXformImmediatelyAfter.alpha).toBeCloseTo(rsXformBefore.alpha, 5);
    expect(rsXformImmediatelyAfter.offsetY).toBeCloseTo(rsXformBefore.offsetY, 5);

    vfxRs.update(0.06);
    const rsXformProgressed = vfxRs.getUnitTransform('f_started_rs');
    expect(rsXformProgressed.alpha).toBeLessThan(rsXformBefore.alpha);
    expect(rsXformProgressed.offsetY).toBeGreaterThan(rsXformBefore.offsetY);

    // Subcase B: live setReducedMotion(true) after defeat already started (activeAge = 100ms)
    const vfxRm = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false });
    vfxRm.triggerUnitDefeat('f_started_rm', BATTLE_STAGE_SLOTS.foeFront, 500, { element: 'metal' });
    vfxRm.update(0.6); // 500ms delay + 100ms active collapse

    const rmInternals = vfxRm as unknown as VfxInternalsAccess;
    const rmRingBefore = rmInternals.stageEffects.find((e) => e.kind === 'defeat_ring')!;
    const rmFadeBefore = rmInternals.unitMotions.find((m) => m.kind === 'defeat_fade')!;
    const rmXformBefore = { ...vfxRm.getUnitTransform('f_started_rm') };

    expect(rmRingBefore.ageMs).toBeCloseTo(100, 3);
    expect(rmFadeBefore.ageMs).toBeCloseTo(600, 3);
    expect(rmFadeBefore.delayMs).toBe(500);
    expect(rmXformBefore.alpha).toBeLessThan(1);
    expect(rmXformBefore.offsetY).toBeGreaterThan(3);

    vfxRm.setReducedMotion(true);

    expect(rmRingBefore.ageMs).toBeCloseTo(100, 3);
    expect(rmFadeBefore.ageMs).toBeCloseTo(600, 3);
    expect(rmFadeBefore.delayMs).toBe(500);
    const rmXformImmediatelyAfter = vfxRm.getUnitTransform('f_started_rm');
    expect(rmXformImmediatelyAfter.alpha).toBeCloseTo(rmXformBefore.alpha, 5);
    expect(rmXformImmediatelyAfter.offsetY).toBeCloseTo(rmXformBefore.offsetY, 5);

    vfxRm.update(0.06);
    const rmXformProgressed = vfxRm.getUnitTransform('f_started_rm');
    expect(rmXformProgressed.alpha).toBeLessThan(rmXformBefore.alpha);
    expect(rmXformProgressed.offsetY).toBeGreaterThan(rmXformBefore.offsetY);
    const recRm = createPaintRecorder();
    vfxRm.draw(recRm.ctx, VIEWPORT.width, VIEWPORT.height);
    expect(recRm.strokeStyles.length).toBeGreaterThan(0);
    expect(recRm.fills).toHaveLength(0);
    expect(recRm.strokeStyles.some(isWarmIvoryStyle)).toBe(false);
  });
});

describe('[R25-P1-4] ExploreScene + NightcodexAudio live calm toggle synchronizes queued unit_fainted visuals and unit-defeat SFX', () => {
  it('disposes old future unit-defeat voice, replays unit-defeat at 0.16s, and renders clamped defeat_ring & defeat_fade inside the 0.42s reduced victory outro', () => {
    const { scene } = bootExploreScene({ osReducedMotion: false });
    const mockAudio = attachMockAudio(scene, 2.0);
    try {
      const { prevBattleRun, postVictoryRun, closingBattle } = buildBeat2LethalVictoryFixture({
        foeElement: 'water',
      });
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

      // Beat-2/3 lethal hit schedules delayed unit-defeat (>= 455ms) and keeps victory outro active
      const initialDefeatCalls = playCueSpy.mock.calls.filter(([cue]) => cue === 'unit-defeat');
      expect(initialDefeatCalls).toHaveLength(1);
      expect(initialDefeatCalls[0]![1]?.delaySec).toBeGreaterThanOrEqual(0.455);
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.8);

      const originalFutureVoices = listLiveFutureSfxVoices(
        mockAudio.internals,
        mockAudio.ctx.currentTime,
      );
      expect(originalFutureVoices.length).toBeGreaterThanOrEqual(1);

      // Advance 10ms -> still pending well past the 0.02s cancellation cutoff
      scene.update(1000, 10);
      mockAudio.ctx.currentTime += 0.01;

      // Live toggle full -> reducedMotion
      playCueSpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();

      expect(scene.reducedMotion).toBe(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.42, 4);

      // Old future WebAudio voices (including unit-defeat) MUST be disposed
      for (const oldVoice of originalFutureVoices) {
        expect(oldVoice.disposed).toBe(true);
      }

      // unit-defeat MUST be replayed cleanly at delaySec=0.16 in lockstep with clamped defeat visuals
      expect(playCueSpy).toHaveBeenCalledWith('unit-defeat', { delaySec: 0.16 });
      const calmFutureVoices = listLiveFutureSfxVoices(
        mockAudio.internals,
        mockAudio.ctx.currentTime,
      );
      expect(calmFutureVoices.length).toBeGreaterThanOrEqual(1);

      // Advance 200ms inside the 420ms reduced outro: defeat_ring draws visibly (0 fills, 0 #FFF6DF) and defeat_fade is collapsing
      const tAfter200 = advanceSceneMs(scene, 200, 1010);
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.15);

      const rec200 = createPaintRecorder();
      scene.vfx.draw(rec200.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      const vfxInternal = scene.vfx as unknown as {
        stageEffects: Array<{ kind: string; ageMs: number; suppressCoreFlare?: boolean }>;
      };
      const defeatRing200 = vfxInternal.stageEffects.find((e) => e.kind === 'defeat_ring');
      expect(defeatRing200).toBeDefined();
      expect(defeatRing200!.ageMs).toBeGreaterThan(0);
      expect(defeatRing200!.suppressCoreFlare).toBe(true);
      expect(rec200.strokeStyles.length).toBeGreaterThan(0);
      expect(rec200.strokeStyles.some(isWarmIvoryStyle)).toBe(false);
      expect(scene.vfx.getUnitTransform('f0').offsetY).toBeGreaterThan(0);

      // Advance +60ms (total 260ms, still inside 420ms reduced outro): defeat_fade alpha < 1 and defeat_ring still visible
      advanceSceneMs(scene, 60, tAfter200);
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.05);

      const xform260 = scene.vfx.getUnitTransform('f0');
      expect(xform260.alpha).toBeLessThan(1);
      expect(xform260.offsetY).toBeGreaterThan(3);

      const rec260 = createPaintRecorder();
      scene.vfx.draw(rec260.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(rec260.strokeStyles.length).toBeGreaterThan(0);
      expect(rec260.strokeStyles.some(isWarmIvoryStyle)).toBe(false);

      expect(mockAudio.ctx.violations).toEqual([]);
    } finally {
      mockAudio.restore();
      scene.dispose();
    }
  });

  it('replays unit-defeat at <= 0.28s under live OS reducedStimulus, avoids double-play when already calm or <= 0.02s, does not inflate short delays, and never throws on partial audio stubs', () => {
    const { scene, triggerOsReducedMotion } = bootExploreScene({ osReducedMotion: false });
    const mockAudio = attachMockAudio(scene, 4.0);
    try {
      const playCueSpy = vi.spyOn(mockAudio.audio, 'playCue');

      // 1. Live OS reducedStimulus toggle on a beat-2/3 lethal victory turn -> replays unit-defeat at <= 0.28s
      const fixture = buildBeat2LethalVictoryFixture({ foeElement: 'fire' });
      scene.runState = fixture.postVictoryRun;
      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        fixture.prevBattleRun,
        fixture.postVictoryRun,
        fixture.closingBattle,
      );
      scene.triggerFeedbackForStep(
        fixture.postVictoryRun,
        { ...scene.currentVm, phase: 'explore', battle: null },
        fixture.closingBattle,
      );

      const originalFutureVoices = listLiveFutureSfxVoices(
        mockAudio.internals,
        mockAudio.ctx.currentTime,
      );
      expect(originalFutureVoices.length).toBeGreaterThanOrEqual(1);

      scene.update(1000, 10);
      mockAudio.ctx.currentTime += 0.01;

      playCueSpy.mockClear();
      triggerOsReducedMotion(true);

      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(true);
      for (const oldVoice of originalFutureVoices) {
        expect(oldVoice.disposed).toBe(true);
      }

      const unitDefeatReplays = playCueSpy.mock.calls.filter(([cue]) => cue === 'unit-defeat');
      expect(unitDefeatReplays).toHaveLength(1);
      expect(unitDefeatReplays[0]![1]?.delaySec).toBeCloseTo(0.28, 4);

      const calmFutureVoices = listLiveFutureSfxVoices(
        mockAudio.internals,
        mockAudio.ctx.currentTime,
      );
      expect(calmFutureVoices.length).toBeGreaterThanOrEqual(1);

      // 2. Repeated calm toggle (already in reducedStimulus -> explicit reducedMotion) MUST NOT double-play unit-defeat
      playCueSpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(scene.reducedMotion).toBe(true);
      expect(playCueSpy).not.toHaveBeenCalled();

      // 3. Beat-0 short defeat delay (35ms = 0.035s <= 0.16s):
      //    - After 5ms (remaining 0.030s > 0.02s): replayed at 0.030s (NOT inflated to 0.16s)
      //    - After 20ms (remaining 0.015s <= 0.02s): voice survived cutoff -> NOT double-played
      const runBase = createRun(20261230, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const beat0Battle: BattleView = {
        turn: 1,
        isBoss: false,
        allies: [makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', element: 'metal' })],
        foes: [
          makeUnit({
            instanceId: 'f0',
            speciesId: 'corrode_abyss',
            name: '渊蚀兽',
            clan: 'corrode',
            element: 'water',
            side: 'foe',
            row: 'front',
            isBoss: false,
            isActive: true,
            hp: 10,
            maxHp: 100,
          }),
        ],
        activeSkills: [],
        binding: null,
        recentEvents: [
          {
            id: 'sim_50_0',
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 30,
            effectiveness: 'advantage',
            label: '30',
          },
        ],
      };
      const beat0PrevRun: RunState = {
        ...runBase,
        tick: 49,
        floor: 1,
        maxFloors: 5,
        phase: 'battle',
        battle: null,
      };
      const beat0VictoryRun: RunState = {
        ...runBase,
        tick: 50,
        floor: 1,
        maxFloors: 5,
        phase: 'explore',
        battle: null,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'a0',
            targetUid: 'f0',
            skillId: 'echo_bell',
            damage: 30,
            relation: 'advantage',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
        ],
      };

      // Subcase 3a: 5ms elapsed (0.030s > 0.02s) -> replayed at ~0.030s without inflating to 0.16s
      scene.storedMotionChoice = 'full';
      triggerOsReducedMotion(false);
      scene.clearPendingBossCeremonies();
      scene.runState = beat0VictoryRun;
      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        beat0PrevRun,
        beat0VictoryRun,
        beat0Battle,
      );
      scene.triggerFeedbackForStep(
        beat0VictoryRun,
        { ...scene.currentVm, phase: 'explore', battle: null },
        beat0Battle,
      );
      scene.update(2000, 5);
      mockAudio.ctx.currentTime += 0.005;
      playCueSpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      const shortReplays = playCueSpy.mock.calls.filter(([cue]) => cue === 'unit-defeat');
      expect(shortReplays).toHaveLength(1);
      expect(shortReplays[0]![1]?.delaySec).toBeCloseTo(0.03, 3);

      // Subcase 3b: 20ms elapsed (0.015s <= 0.02s) -> NOT double-played
      scene.storedMotionChoice = 'full';
      triggerOsReducedMotion(false);
      scene.clearPendingBossCeremonies();
      scene.runState = beat0VictoryRun;
      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        beat0PrevRun,
        beat0VictoryRun,
        beat0Battle,
      );
      scene.triggerFeedbackForStep(
        beat0VictoryRun,
        { ...scene.currentVm, phase: 'explore', battle: null },
        beat0Battle,
      );
      scene.update(2020, 20);
      mockAudio.ctx.currentTime += 0.02;
      playCueSpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(playCueSpy.mock.calls.filter(([cue]) => cue === 'unit-defeat')).toHaveLength(0);

      // 4. Partial audio stub `{}` NEVER throws on live calm toggle with pending unit-defeat
      scene.storedMotionChoice = 'full';
      triggerOsReducedMotion(false);
      scene.clearPendingBossCeremonies();
      scene.audio = mockAudio.audio;

      const normalFixture = buildBeat2LethalVictoryFixture({ foeElement: 'wood' });
      scene.runState = normalFixture.postVictoryRun;
      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        normalFixture.prevBattleRun,
        normalFixture.postVictoryRun,
        normalFixture.closingBattle,
      );
      scene.triggerFeedbackForStep(
        normalFixture.postVictoryRun,
        { ...scene.currentVm, phase: 'explore', battle: null },
        normalFixture.closingBattle,
      );
      expect(scene.pendingDelayedBossAudio.length).toBeGreaterThanOrEqual(1);

      scene.audio = {} as unknown as NightcodexAudio;
      expect(() => {
        scene.storedMotionChoice = 'reduced';
        scene.syncMotionStimulusMode();
      }).not.toThrow();

      expect(mockAudio.ctx.violations).toEqual([]);
    } finally {
      mockAudio.restore();
      scene.dispose();
    }
  });

  it('preserves and replays unit-defeat alongside boss ceremony audio on same-step boss_defeated (non-boss add) / boss_charge_interrupted live calm toggles, while avoiding redundant unit-defeat stacking on same-UID slain boss_defeated', () => {
    const { scene, triggerOsReducedMotion } = bootExploreScene({ osReducedMotion: false });
    const mockAudio = attachMockAudio(scene, 6.0);
    try {
      const playCueSpy = vi.spyOn(mockAudio.audio, 'playCue');
      const playVictoryFanfareSpy = vi.spyOn(mockAudio.audio, 'playVictoryFanfare');
      const playInterruptPayoffSpy = vi.spyOn(mockAudio.audio, 'playBossInterruptPayoffSfx');

      const runBase = createRun(20261231, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      const buildBossDefeatStep = (tick: number, includeAddFaint: boolean) => {
        const closingEvents: BattleEventView[] = [
          {
            id: `sim_${tick}_0`,
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 10,
            effectiveness: 'neutral',
            label: '10',
          },
          {
            id: `sim_${tick}_1`,
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 16,
            effectiveness: 'neutral',
            label: '16',
          },
          {
            id: `sim_${tick}_2`,
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 10,
            effectiveness: 'neutral',
            label: '10',
          },
          {
            id: `sim_${tick}_3`,
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 44,
            effectiveness: 'advantage',
            label: '44',
          },
          ...(includeAddFaint
            ? [
                {
                  id: `sim_${tick}_4`,
                  kind: 'hit' as const,
                  sourceId: 'a0',
                  targetId: 'f1',
                  value: 34,
                  effectiveness: 'advantage' as const,
                  label: '34',
                },
              ]
            : []),
        ];
        const closingBattle: BattleView = {
          turn: 5,
          isBoss: true,
          allies: [makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', element: 'metal' })],
          foes: [
            makeUnit({
              instanceId: 'f0',
              speciesId: 'corrode_abyss',
              name: '渊蚀兽',
              clan: 'corrode',
              element: 'water',
              side: 'foe',
              row: 'front',
              isBoss: true,
              isActive: true,
              hp: 30,
              maxHp: 140,
            }),
            ...(includeAddFaint
              ? [
                  makeUnit({
                    instanceId: 'f1',
                    speciesId: 'corrode_abyss',
                    name: '护阵侍从',
                    clan: 'corrode',
                    element: 'wood',
                    side: 'foe',
                    row: 'back',
                    isBoss: false,
                    isActive: false,
                    hp: 24,
                    maxHp: 60,
                  }),
                ]
              : []),
          ],
          activeSkills: [],
          binding: null,
          recentEvents: closingEvents,
        };
        const lastEvents: SimEvent[] = [
          {
            type: 'attack_resolved',
            actorUid: 'f0',
            targetUid: 'a0',
            skillId: 'corrode_spore',
            damage: 10,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: 'a0',
            targetUid: 'f0',
            skillId: 'echo_bell',
            damage: 16,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: 'f0',
            targetUid: 'a0',
            skillId: 'corrode_spore',
            damage: 10,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: 'a0',
            targetUid: 'f0',
            skillId: 'echo_bell',
            damage: 44,
            relation: 'advantage',
            isCrit: false,
            blockedByShield: 0,
          },
          ...(includeAddFaint
            ? [
                {
                  type: 'attack_resolved' as const,
                  actorUid: 'a0',
                  targetUid: 'f1',
                  skillId: 'echo_bell',
                  damage: 34,
                  relation: 'advantage' as const,
                  isCrit: false,
                  blockedByShield: 0,
                },
              ]
            : []),
          { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
          ...(includeAddFaint ? [{ type: 'unit_fainted' as const, uid: 'f1', side: 'enemy' as const }] : []),
          {
            type: 'boss_defeated',
            bossUid: 'f0',
            archetypeId: 'f5_abyss_fume',
            floor: 5,
            finalPhase: 3,
            outcome: 'slain',
            partyHealAmount: 0,
            relicRewardGranted: false,
          },
        ];
        const prevBattleRun: RunState = {
          ...runBase,
          tick: tick - 1,
          floor: 5,
          maxFloors: 5,
          phase: 'battle',
          battle: null,
        };
        const postVictoryRun: RunState = {
          ...runBase,
          tick,
          floor: 5,
          maxFloors: 5,
          phase: 'explore',
          battle: null,
          lastEvents,
        };
        return { prevBattleRun, postVictoryRun, closingBattle };
      };

      const buildInterruptAndAddFaintStep = (tick: number) => {
        const recentEvents: BattleEventView[] = [
          {
            id: `sim_${tick}_0`,
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 9,
            effectiveness: 'neutral',
            label: '9',
          },
          {
            id: `sim_${tick}_1`,
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f1',
            value: 12,
            effectiveness: 'neutral',
            label: '12',
          },
          {
            id: `sim_${tick}_2`,
            kind: 'hit',
            sourceId: 'f1',
            targetId: 'a0',
            value: 7,
            effectiveness: 'neutral',
            label: '7',
          },
          {
            id: `sim_${tick}_3`,
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f1',
            value: 30,
            effectiveness: 'advantage',
            label: '30',
          },
        ];
        const prevBattle: BattleView = {
          turn: 4,
          isBoss: true,
          allies: [makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', element: 'metal' })],
          foes: [
            makeUnit({
              instanceId: 'f0',
              speciesId: 'corrode_abyss',
              name: '渊蚀兽',
              clan: 'corrode',
              element: 'fire',
              side: 'foe',
              row: 'front',
              isBoss: true,
              isActive: true,
              hp: 90,
              maxHp: 140,
            }),
            makeUnit({
              instanceId: 'f1',
              speciesId: 'corrode_abyss',
              name: '护阵侍从',
              clan: 'corrode',
              element: 'wood',
              side: 'foe',
              row: 'back',
              isBoss: false,
              isActive: false,
              hp: 24,
              maxHp: 60,
            }),
          ],
          activeSkills: [],
          binding: null,
          recentEvents,
        };
        const nextBattle: BattleView = {
          ...prevBattle,
          foes: [prevBattle.foes[0]!],
          recentEvents,
        };
        const lastEvents: SimEvent[] = [
          {
            type: 'attack_resolved',
            actorUid: 'f0',
            targetUid: 'a0',
            skillId: 'corrode_spore',
            damage: 9,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: 'a0',
            targetUid: 'f1',
            skillId: 'echo_bell',
            damage: 12,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: 'f1',
            targetUid: 'a0',
            skillId: 'corrode_spore',
            damage: 7,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'attack_resolved',
            actorUid: 'a0',
            targetUid: 'f1',
            skillId: 'echo_bell',
            damage: 30,
            relation: 'advantage',
            isCrit: false,
            blockedByShield: 0,
          },
          { type: 'unit_fainted', uid: 'f1', side: 'enemy' },
          {
            type: 'boss_charge_interrupted',
            bossUid: 'f0',
            ultimateId: 'kiln_inferno',
            reason: 'clear_adds',
            selfDamage: 14,
            weaknessApplied: 1,
            vulnerableApplied: 2,
          },
        ];
        const nextRun: RunState = {
          ...runBase,
          tick,
          floor: 3,
          maxFloors: 5,
          phase: 'battle',
          battle: null,
          lastEvents,
        };
        return { prevBattle, nextBattle, nextRun };
      };

      // Case 1a & 1b: AoE finish with BOTH boss f0 (slain boss_defeated) AND add f1 (unit_fainted)
      // under reducedMotion (0.16s) AND OS reducedStimulus (0.28s):
      // - f1's unit-defeat MUST survive hasBossStageEvents and replay cleanly (length 1)
      // - f0's redundant unit-defeat MUST NOT stack on top of unlock-chime / playVictoryFanfare
      for (const mode of ['reducedMotion', 'reducedStimulus'] as const) {
        scene.storedMotionChoice = 'full';
        triggerOsReducedMotion(false);
        scene.syncMotionStimulusMode();
        scene.clearPendingBossCeremonies();
        scene.vfx.clear();
        mockAudio.audio.stopAllSfx();
        mockAudio.ctx.currentTime += 1.0;

        const fixture = buildBossDefeatStep(mode === 'reducedMotion' ? 60 : 62, true);
        scene.runState = fixture.postVictoryRun;
        scene.updatePresentationState(
          { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
          fixture.prevBattleRun,
          fixture.postVictoryRun,
          fixture.closingBattle,
        );
        scene.triggerFeedbackForStep(
          fixture.postVictoryRun,
          { ...scene.currentVm, phase: 'explore', battle: null },
          fixture.closingBattle,
        );

        // Add f1's unit-defeat survives (1 entry), while slain boss f0 avoids redundant stacking
        expect(scene.pendingDelayedBossAudio.length).toBe(1);

        scene.update(mode === 'reducedMotion' ? 1000 : 1200, 10);
        mockAudio.ctx.currentTime += 0.01;

        playCueSpy.mockClear();
        playVictoryFanfareSpy.mockClear();
        if (mode === 'reducedMotion') {
          scene.storedMotionChoice = 'reduced';
          scene.syncMotionStimulusMode();
        } else {
          triggerOsReducedMotion(true);
        }

        const expectedDelay = mode === 'reducedMotion' ? 0.16 : 0.28;
        const unitDefeatReplays = playCueSpy.mock.calls.filter(([cue]) => cue === 'unit-defeat');
        const unlockChimeReplays = playCueSpy.mock.calls.filter(([cue]) => cue === 'unlock-chime');
        expect(unitDefeatReplays).toHaveLength(1);
        expect(unitDefeatReplays[0]![1]?.delaySec).toBeCloseTo(expectedDelay, 4);
        expect(unlockChimeReplays).toHaveLength(1);
        expect(unlockChimeReplays[0]![1]?.delaySec).toBeCloseTo(expectedDelay, 4);
        expect(playVictoryFanfareSpy).toHaveBeenCalledTimes(1);
        expect(playVictoryFanfareSpy).toHaveBeenCalledWith({
          isFinalBoss: true,
          delaySec: expectedDelay,
        });
      }

      // Case 1c: Solo same-UID unit_fainted(f0) + slain boss_defeated(f0) MUST NOT stack redundant
      // unit-defeat on top of unlock-chime during calm replay (unlock-chime owns the calm boss climax)
      for (const mode of ['reducedMotion', 'reducedStimulus'] as const) {
        scene.storedMotionChoice = 'full';
        triggerOsReducedMotion(false);
        scene.syncMotionStimulusMode();
        scene.clearPendingBossCeremonies();
        scene.vfx.clear();
        mockAudio.audio.stopAllSfx();
        mockAudio.ctx.currentTime += 1.0;

        const soloFixture = buildBossDefeatStep(mode === 'reducedMotion' ? 61 : 63, false);
        scene.runState = soloFixture.postVictoryRun;
        scene.updatePresentationState(
          { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
          soloFixture.prevBattleRun,
          soloFixture.postVictoryRun,
          soloFixture.closingBattle,
        );
        scene.triggerFeedbackForStep(
          soloFixture.postVictoryRun,
          { ...scene.currentVm, phase: 'explore', battle: null },
          soloFixture.closingBattle,
        );
        expect(scene.pendingDelayedBossAudio).toHaveLength(0);

        scene.update(mode === 'reducedMotion' ? 1250 : 1350, 10);
        mockAudio.ctx.currentTime += 0.01;

        playCueSpy.mockClear();
        playVictoryFanfareSpy.mockClear();
        if (mode === 'reducedMotion') {
          scene.storedMotionChoice = 'reduced';
          scene.syncMotionStimulusMode();
        } else {
          triggerOsReducedMotion(true);
        }

        const expectedDelay = mode === 'reducedMotion' ? 0.16 : 0.28;
        expect(playCueSpy.mock.calls.filter(([cue]) => cue === 'unit-defeat')).toHaveLength(0);
        const unlockChimeReplays = playCueSpy.mock.calls.filter(([cue]) => cue === 'unlock-chime');
        expect(unlockChimeReplays).toHaveLength(1);
        expect(unlockChimeReplays[0]![1]?.delaySec).toBeCloseTo(expectedDelay, 4);
        expect(playVictoryFanfareSpy).toHaveBeenCalledTimes(1);
        expect(playVictoryFanfareSpy).toHaveBeenCalledWith({
          isFinalBoss: true,
          delaySec: expectedDelay,
        });
      }

      // Case 2a & 2b: unit_fainted(f1) + boss_charge_interrupted(f0) under reducedMotion (0.16s) AND OS reducedStimulus (0.28s)
      for (const mode of ['reducedMotion', 'reducedStimulus'] as const) {
        scene.storedMotionChoice = 'full';
        triggerOsReducedMotion(false);
        scene.syncMotionStimulusMode();
        scene.clearPendingBossCeremonies();
        scene.vfx.clear();
        mockAudio.audio.stopAllSfx();
        mockAudio.ctx.currentTime += 1.0;

        const fixture = buildInterruptAndAddFaintStep(mode === 'reducedMotion' ? 64 : 66);
        scene.runState = fixture.nextRun;
        scene.triggerFeedbackForStep(
          fixture.nextRun,
          { ...scene.currentVm, phase: 'battle', battle: fixture.nextBattle },
          fixture.prevBattle,
        );

        expect(scene.pendingDelayedBossAudio.length).toBe(1);

        scene.update(mode === 'reducedMotion' ? 1400 : 1600, 10);
        mockAudio.ctx.currentTime += 0.01;

        playCueSpy.mockClear();
        playInterruptPayoffSpy.mockClear();
        if (mode === 'reducedMotion') {
          scene.storedMotionChoice = 'reduced';
          scene.syncMotionStimulusMode();
        } else {
          triggerOsReducedMotion(true);
        }

        const expectedDelay = mode === 'reducedMotion' ? 0.16 : 0.28;
        const unitDefeatReplays = playCueSpy.mock.calls.filter(([cue]) => cue === 'unit-defeat');
        const shieldBreakReplays = playCueSpy.mock.calls.filter(([cue]) => cue === 'shield-break');
        expect(unitDefeatReplays).toHaveLength(1);
        expect(unitDefeatReplays[0]![1]?.delaySec).toBeCloseTo(expectedDelay, 4);
        expect(shieldBreakReplays).toHaveLength(1);
        expect(shieldBreakReplays[0]![1]?.delaySec).toBeCloseTo(expectedDelay, 4);
        expect(playInterruptPayoffSpy).toHaveBeenCalledTimes(1);
        expect(playInterruptPayoffSpy).toHaveBeenCalledWith({
          element: 'fire',
          delaySec: expectedDelay,
        });
      }

      // Case 3: Ongoing battle with empty recentEvents (hasRenderableEvents=false) + unit_fainted + boss_charge_interrupted
      // (e.g. backlash/status faint with no projected battle events) MUST clear stale prior-turn ceremonies once BEFORE
      // unit_fainted enqueues and MUST NOT wipe unit-defeat at hasBossStageEvents!
      scene.storedMotionChoice = 'full';
      triggerOsReducedMotion(false);
      scene.syncMotionStimulusMode();
      scene.clearPendingBossCeremonies();
      mockAudio.audio.stopAllSfx();
      mockAudio.ctx.currentTime += 1.0;

      // Seed a stale prior-turn delayed audio entry to verify it gets cleared once before new entries enqueue
      let stalePriorCallbackCalled = false;
      scene.pendingDelayedBossAudio.push({
        remainingSec: 0.4,
        rescheduleAudio: () => {
          stalePriorCallbackCalled = true;
        },
      });

      const emptyEventsBossBattle: BattleView = {
        turn: 6,
        isBoss: true,
        allies: [makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', element: 'metal' })],
        foes: [
          makeUnit({
            instanceId: 'f0',
            speciesId: 'corrode_abyss',
            name: '渊蚀兽',
            clan: 'corrode',
            element: 'water',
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
        recentEvents: [],
      };
      const emptyEventsRun: RunState = {
        ...runBase,
        tick: 68,
        floor: 3,
        maxFloors: 5,
        phase: 'battle',
        battle: null,
        lastEvents: [
          { type: 'unit_fainted', uid: 'f1', side: 'enemy' },
          {
            type: 'boss_charge_interrupted',
            bossUid: 'f0',
            ultimateId: 'kiln_inferno',
            reason: 'clear_adds',
            selfDamage: 12,
            weaknessApplied: 1,
            vulnerableApplied: 2,
          },
        ],
      };
      scene.runState = emptyEventsRun;
      scene.triggerFeedbackForStep(
        emptyEventsRun,
        { ...scene.currentVm, phase: 'battle', battle: emptyEventsBossBattle },
        emptyEventsBossBattle,
      );
      // Stale prior entry cleared, and new 35ms unit-defeat (0.035s > 0.02s) MUST survive hasBossStageEvents!
      expect(scene.pendingDelayedBossAudio).toHaveLength(1);
      scene.update(1800, 5);
      mockAudio.ctx.currentTime += 0.005;
      playCueSpy.mockClear();
      playInterruptPayoffSpy.mockClear();
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(stalePriorCallbackCalled).toBe(false);
      const emptyEventsDefeatReplays = playCueSpy.mock.calls.filter(([cue]) => cue === 'unit-defeat');
      expect(emptyEventsDefeatReplays).toHaveLength(1);
      expect(emptyEventsDefeatReplays[0]![1]?.delaySec).toBeCloseTo(0.03, 3);
      expect(playInterruptPayoffSpy).toHaveBeenCalledTimes(1);
      expect(playInterruptPayoffSpy).toHaveBeenCalledWith({
        element: 'water',
        delaySec: expect.closeTo(0.03, 3),
      });

      expect(mockAudio.ctx.violations).toEqual([]);
    } finally {
      mockAudio.restore();
      scene.dispose();
    }
  });

  it('syncs live OS reducedStimulus defeat visuals (635ms > 560ms outro) to 280ms in lockstep with 0.28s unit-defeat SFX so defeat_ring, ash particles, and defeat_fade collapse visibly inside the 0.56s outro', () => {
    const { scene, triggerOsReducedMotion } = bootExploreScene({ osReducedMotion: false });
    const mockAudio = attachMockAudio(scene, 8.0);
    try {
      const playCueSpy = vi.spyOn(mockAudio.audio, 'playCue');
      const runBase = createRun(20261232, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      // bind_attempt + bind_fail_rage sets postBindDelayFloorMs = 600ms -> follow-up lethal hit yields defeatDelayMs = 635ms (> 560ms reducedStimulus outro clamp!)
      const closingEvents: BattleEventView[] = [
        {
          id: 'sim_70_0',
          kind: 'bind_attempt',
          sourceId: 'a0',
          targetId: 'f0',
          value: null,
          effectiveness: null,
          label: '结契',
        },
        {
          id: 'sim_70_1',
          kind: 'bind_fail_rage',
          sourceId: 'f0',
          targetId: 'f0',
          value: null,
          effectiveness: null,
          label: '激怒',
        },
        {
          id: 'sim_70_2',
          kind: 'hit',
          sourceId: 'a0',
          targetId: 'f0',
          value: 48,
          effectiveness: 'advantage',
          label: '48',
        },
      ];
      const closingBattle: BattleView = {
        turn: 5,
        isBoss: false,
        allies: [makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', element: 'metal' })],
        foes: [
          makeUnit({
            instanceId: 'f0',
            speciesId: 'corrode_abyss',
            name: '渊蚀兽',
            clan: 'corrode',
            element: 'water',
            side: 'foe',
            row: 'front',
            isBoss: false,
            isActive: true,
            hp: 20,
            maxHp: 100,
          }),
        ],
        activeSkills: [],
        binding: null,
        recentEvents: closingEvents,
      };
      const prevBattleRun: RunState = {
        ...runBase,
        tick: 69,
        floor: 1,
        maxFloors: 5,
        phase: 'battle',
        battle: null,
      };
      const postVictoryRun: RunState = {
        ...runBase,
        tick: 70,
        floor: 1,
        maxFloors: 5,
        phase: 'explore',
        battle: null,
        lastEvents: [
          { type: 'pact_attempted', speciesId: 'corrode_abyss', targetUid: 'f0', chanceBp: 4000 },
          {
            type: 'pact_resolved',
            speciesId: 'corrode_abyss',
            succeeded: false,
            chanceBp: 4000,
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
        ],
      };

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

      // Verify initial defeat delay is > 560ms (635ms) — previously dropped completely by the 0.56s outro clamp!
      const initialDefeatCalls = playCueSpy.mock.calls.filter(([cue]) => cue === 'unit-defeat');
      expect(initialDefeatCalls).toHaveLength(1);
      expect(initialDefeatCalls[0]![1]?.delaySec).toBeCloseTo(0.635, 3);

      scene.update(1000, 10);
      mockAudio.ctx.currentTime += 0.01;

      playCueSpy.mockClear();
      triggerOsReducedMotion(true);

      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.56, 4);

      // unit-defeat SFX clamped & replayed at 0.28s
      const replayCalls = playCueSpy.mock.calls.filter(([cue]) => cue === 'unit-defeat');
      expect(replayCalls).toHaveLength(1);
      expect(replayCalls[0]![1]?.delaySec).toBeCloseTo(0.28, 4);

      // VFX defeat_ring, defeat_fade, and defeat ash particles clamped to exact 280ms (0ms sync with 0.28s SFX!)
      const vfxInternal = scene.vfx as unknown as {
        stageEffects: Array<{ kind: string; ageMs: number; x: number; y: number }>;
        unitMotions: Array<{ kind: string; unitId: string; ageMs: number; delayMs: number }>;
        particles: Array<{ active: boolean; kind: string; ageMs: number; x: number; y: number }>;
      };
      const ringAtToggle = vfxInternal.stageEffects.find((e) => e.kind === 'defeat_ring')!;
      const fadeAtToggle = vfxInternal.unitMotions.find(
        (m) => m.kind === 'defeat_fade' && m.unitId === 'f0',
      )!;
      const ashAtToggle = vfxInternal.particles.filter(
        (p) =>
          p !== undefined &&
          p.active &&
          (p.kind === 'shard' || p.kind === 'ink_drop') &&
          Math.hypot(p.x - ringAtToggle.x, p.y - ringAtToggle.y) <= 80 &&
          p.ageMs === -280,
      );
      expect(ringAtToggle.ageMs).toBe(-280);
      expect(fadeAtToggle.delayMs - fadeAtToggle.ageMs).toBe(280);
      expect(ashAtToggle.length).toBe(10);

      // Advance 320ms inside the 560ms outro: defeat_ring renders strokes > 0, ash particles are active, collapse started
      const tAfter320 = advanceSceneMs(scene, 320, 1010);
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.2);
      expect(ringAtToggle.ageMs).toBeGreaterThan(0);
      const rec320 = createPaintRecorder();
      scene.vfx.draw(rec320.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(rec320.strokeStyles.length).toBeGreaterThan(0);
      expect(rec320.strokeStyles.some(isWarmIvoryStyle)).toBe(false);
      expect(scene.vfx.getUnitTransform('f0').offsetY).toBeGreaterThan(0);

      // Advance +60ms (total 380ms, still inside 560ms outro): defeat_fade visibly collapsing (alpha < 1, offsetY > 3)
      advanceSceneMs(scene, 60, tAfter320);
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0.12);
      const xform380 = scene.vfx.getUnitTransform('f0');
      expect(xform380.alpha).toBeLessThan(1);
      expect(xform380.offsetY).toBeGreaterThan(3);

      expect(mockAudio.ctx.violations).toEqual([]);
    } finally {
      mockAudio.restore();
      scene.dispose();
    }
  });

  it('replays BOTH unit-defeat cues with NightcodexAudio anti-stack stagger and 0 WebAudio violations on simultaneous 2-unit AoE faint live calm toggle', () => {
    const { scene, triggerOsReducedMotion } = bootExploreScene({ osReducedMotion: false });
    const mockAudio = attachMockAudio(scene, 10.0);
    try {
      const playCueSpy = vi.spyOn(mockAudio.audio, 'playCue');
      const runBase = createRun(20261233, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });

      const buildDualAoeFaintFixture = (tick: number) => {
        const closingEvents: BattleEventView[] = [
          {
            id: `sim_${tick}_0`,
            kind: 'hit',
            sourceId: 'f0',
            targetId: 'a0',
            value: 8,
            effectiveness: 'neutral',
            label: '8',
          },
          {
            id: `sim_${tick}_1`,
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 14,
            effectiveness: 'neutral',
            label: '14',
          },
          {
            id: `sim_${tick}_2`,
            kind: 'hit',
            sourceId: 'f1',
            targetId: 'a0',
            value: 8,
            effectiveness: 'neutral',
            label: '8',
          },
          {
            id: `sim_${tick}_3`,
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f0',
            value: 34,
            effectiveness: 'advantage',
            label: '34',
          },
          {
            id: `sim_${tick}_4`,
            kind: 'hit',
            sourceId: 'a0',
            targetId: 'f1',
            value: 34,
            effectiveness: 'advantage',
            label: '34',
          },
        ];
        const closingBattle: BattleView = {
          turn: 4,
          isBoss: false,
          allies: [makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', element: 'metal' })],
          foes: [
            makeUnit({
              instanceId: 'f0',
              speciesId: 'corrode_abyss',
              name: '渊蚀兽甲',
              clan: 'corrode',
              element: 'water',
              side: 'foe',
              row: 'front',
              isBoss: false,
              isActive: true,
              hp: 20,
              maxHp: 100,
            }),
            makeUnit({
              instanceId: 'f1',
              speciesId: 'corrode_abyss',
              name: '渊蚀兽乙',
              clan: 'corrode',
              element: 'wood',
              side: 'foe',
              row: 'back',
              isBoss: false,
              isActive: false,
              hp: 20,
              maxHp: 100,
            }),
          ],
          activeSkills: [],
          binding: null,
          recentEvents: closingEvents,
        };
        const prevBattleRun: RunState = {
          ...runBase,
          tick: tick - 1,
          floor: 1,
          maxFloors: 5,
          phase: 'battle',
          battle: null,
        };
        const postVictoryRun: RunState = {
          ...runBase,
          tick,
          floor: 1,
          maxFloors: 5,
          phase: 'explore',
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
              actorUid: 'f1',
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
              damage: 34,
              relation: 'advantage',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'attack_resolved',
              actorUid: 'a0',
              targetUid: 'f1',
              skillId: 'echo_bell',
              damage: 34,
              relation: 'advantage',
              isCrit: false,
              blockedByShield: 0,
            },
            { type: 'unit_fainted', uid: 'f0', side: 'enemy' },
            { type: 'unit_fainted', uid: 'f1', side: 'enemy' },
          ],
        };
        return { prevBattleRun, postVictoryRun, closingBattle };
      };

      for (const mode of ['reducedMotion', 'reducedStimulus'] as const) {
        scene.storedMotionChoice = 'full';
        triggerOsReducedMotion(false);
        scene.syncMotionStimulusMode();
        scene.clearPendingBossCeremonies();
        scene.vfx.clear();
        mockAudio.audio.stopAllSfx();
        mockAudio.ctx.currentTime += 2.0;

        const fixture = buildDualAoeFaintFixture(mode === 'reducedMotion' ? 80 : 82);
        scene.runState = fixture.postVictoryRun;
        scene.updatePresentationState(
          { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
          fixture.prevBattleRun,
          fixture.postVictoryRun,
          fixture.closingBattle,
        );
        scene.triggerFeedbackForStep(
          fixture.postVictoryRun,
          { ...scene.currentVm, phase: 'explore', battle: null },
          fixture.closingBattle,
        );

        expect(scene.pendingDelayedBossAudio).toHaveLength(2);

        scene.update(mode === 'reducedMotion' ? 1000 : 2000, 10);
        mockAudio.ctx.currentTime += 0.01;
        const toggleCtxNow = mockAudio.ctx.currentTime;
        const originalFutureVoices = listLiveFutureSfxVoices(mockAudio.internals, toggleCtxNow);
        expect(originalFutureVoices.length).toBeGreaterThanOrEqual(2);

        playCueSpy.mockClear();
        if (mode === 'reducedMotion') {
          scene.storedMotionChoice = 'reduced';
          scene.syncMotionStimulusMode();
        } else {
          triggerOsReducedMotion(true);
        }

        for (const oldVoice of originalFutureVoices) {
          expect(oldVoice.disposed).toBe(true);
        }

        const expectedDelay = mode === 'reducedMotion' ? 0.16 : 0.28;
        const unitDefeatReplays = playCueSpy.mock.calls.filter(([cue]) => cue === 'unit-defeat');
        expect(unitDefeatReplays).toHaveLength(2);
        expect(unitDefeatReplays[0]![1]?.delaySec).toBeCloseTo(expectedDelay, 4);
        expect(unitDefeatReplays[1]![1]?.delaySec).toBeCloseTo(expectedDelay, 4);

        // Verify NightcodexAudio anti-stack stagger produces two distinct staggered onset groups (~65ms apart)
        const calmFutureVoices = listLiveFutureSfxVoices(mockAudio.internals, toggleCtxNow);
        const onsetClusters: number[] = [];
        for (const v of calmFutureVoices) {
          const onset = v.startSec!;
          if (!onsetClusters.some((c) => Math.abs(c - onset) < 0.02)) {
            onsetClusters.push(onset);
          }
        }
        onsetClusters.sort((a, b) => a - b);
        expect(onsetClusters.length).toBeGreaterThanOrEqual(2);
        expect(onsetClusters[0]! - toggleCtxNow).toBeCloseTo(expectedDelay, 2);
        expect(onsetClusters[1]! - onsetClusters[0]!).toBeGreaterThanOrEqual(0.055);
        expect(onsetClusters[1]! - onsetClusters[0]!).toBeLessThanOrEqual(0.08);

        // Advance inside the clamped outro and verify BOTH f0 and f1 collapse visibly
        const advanceMs = mode === 'reducedMotion' ? 260 : 380;
        advanceSceneMs(scene, advanceMs, mode === 'reducedMotion' ? 1010 : 2010);
        expect(scene.vfx.getUnitTransform('f0').alpha).toBeLessThan(1);
        expect(scene.vfx.getUnitTransform('f1').alpha).toBeLessThan(1);
        expect(scene.vfx.getUnitTransform('f0').offsetY).toBeGreaterThan(3);
        expect(scene.vfx.getUnitTransform('f1').offsetY).toBeGreaterThan(3);
      }

      expect(mockAudio.ctx.violations).toEqual([]);
    } finally {
      mockAudio.restore();
      scene.dispose();
    }
  });
});
