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

import { AUDIO_GAIN_DEFAULTS, NightcodexAudio } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { VIEWPORT } from '../src/render/coords';
import { PALETTE, withAlpha } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type Input, type RunState, type TrapKind } from '../src/sim/index';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Canvas Stroke Recorder (zero `any`, zero ctor param props)
// =============================================================================

interface RecordedStroke {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly lineDash: readonly number[];
  readonly arc: { readonly x: number; readonly y: number; readonly r: number } | null;
}

interface StrokeRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly strokes: RecordedStroke[];
  readonly nonFinite: string[];
  saveDepth(): number;
  currentLineDash(): readonly number[];
}

function createStrokeRecorder(): StrokeRecorder {
  const strokes: RecordedStroke[] = [];
  const nonFinite: string[] = [];
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let globalAlpha = 1;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let lineDash: number[] = [];
  let font = '14px sans-serif';
  let textAlign = 'left';
  let textBaseline = 'alphabetic';
  let shadowBlur = 0;
  let shadowColor = 'transparent';
  let currentArc: { readonly x: number; readonly y: number; readonly r: number } | null = null;
  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    lineDash: number[];
    font: string;
    textAlign: string;
    textBaseline: string;
  }> = [];

  const checkFinite = (label: string, ...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        nonFinite.push(`${label}=${String(v)}`);
      }
    }
  };

  const fakeGradient = { addColorStop: () => {} };

  const ctx = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', v);
      globalAlpha = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', v);
      lineWidth = v;
    },
    get lineCap(): string {
      return lineCap;
    },
    set lineCap(v: string) {
      lineCap = v;
    },
    get lineJoin(): string {
      return lineJoin;
    },
    set lineJoin(v: string) {
      lineJoin = v;
    },
    get font(): string {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get textAlign(): string {
      return textAlign;
    },
    set textAlign(v: string) {
      textAlign = v;
    },
    get textBaseline(): string {
      return textBaseline;
    },
    set textBaseline(v: string) {
      textBaseline = v;
    },
    get shadowBlur(): number {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
    },
    get shadowColor(): string {
      return shadowColor;
    },
    set shadowColor(v: string) {
      shadowColor = v;
    },
    save(): void {
      stack.push({
        fillStyle,
        strokeStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        lineDash: [...lineDash],
        font,
        textAlign,
        textBaseline,
      });
    },
    restore(): void {
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        globalAlpha = prev.globalAlpha;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        lineDash = prev.lineDash;
        font = prev.font;
        textAlign = prev.textAlign;
        textBaseline = prev.textBaseline;
      }
    },
    setLineDash(segments: Iterable<number>): void {
      lineDash = Array.from(segments);
    },
    getLineDash(): number[] {
      return [...lineDash];
    },
    beginPath(): void {
      currentArc = null;
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', x, y);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', x, y);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', cpx, cpy, x, y);
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      checkFinite('bezierCurveTo', cp1x, cp1y, cp2x, cp2y, x, y);
    },
    arc(x: number, y: number, r: number, start: number, end: number): void {
      checkFinite('arc', x, y, r, start, end);
      currentArc = { x, y, r };
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number): void {
      checkFinite('ellipse', x, y, rx, ry, rot, s, e);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', x, y, w, h);
    },
    roundRect(x: number, y: number, w: number, h: number): void {
      checkFinite('roundRect', x, y, w, h);
    },
    clip(): void {},
    fill(): void {},
    stroke(): void {
      strokes.push({
        strokeStyle,
        lineWidth,
        lineDash: [...lineDash],
        arc: currentArc,
      });
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', x, y, w, h);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', x, y, w, h);
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', x, y, w, h);
    },
    fillText(_text: string, x: number, y: number): void {
      checkFinite('fillText', x, y);
    },
    strokeText(_text: string, x: number, y: number): void {
      checkFinite('strokeText', x, y);
    },
    measureText(text: string): TextMetrics {
      return { width: text.length * 8 } as TextMetrics;
    },
    translate(x: number, y: number): void {
      checkFinite('translate', x, y);
    },
    rotate(angle: number): void {
      checkFinite('rotate', angle);
    },
    scale(x: number, y: number): void {
      checkFinite('scale', x, y);
    },
    setTransform(): void {},
    drawImage(): void {},
    createLinearGradient(): CanvasGradient {
      return fakeGradient as unknown as CanvasGradient;
    },
    createRadialGradient(): CanvasGradient {
      return fakeGradient as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    strokes,
    nonFinite,
    saveDepth: () => stack.length,
    currentLineDash: () => [...lineDash],
  };
}

// =============================================================================
// Minimal Fake DOM for ExploreScene Boot
// =============================================================================

interface MiniEl {
  tagName: string;
  id: string;
  className: string;
  textContent: string | null;
  innerHTML: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  children: MiniEl[];
  parentNode: MiniEl | null;
  width?: number;
  height?: number;
  getContext?: () => CanvasRenderingContext2D;
  classList: {
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    toggle: (c: string, f?: boolean) => boolean;
    contains: (c: string) => boolean;
  };
  appendChild: (c: MiniEl) => MiniEl;
  removeChild: (c: MiniEl) => MiniEl;
  replaceChildren: (...n: Array<MiniEl | string>) => void;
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
    el.getContext = () => createStrokeRecorder().ctx;
  }
  return el;
}

interface BootedSceneAccess {
  create(): void;
  dispose(): void;
  audio: NightcodexAudio;
  vfx: BattleVfxDirector;
  runState: RunState | null;
  currentVm: UiViewModel;
  storedMotionChoice: 'full' | 'reduced' | null;
  osReducedMotion: boolean;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  battleOutroHideFoePlate: boolean;
  battleOutroRemainingSec: number;
  boundOutroConvergeRemainingSec: number;
  battleOutroView: BattleView | null;
  trapBurst: {
    x: number;
    y: number;
    kind: TrapKind;
    elapsedSec: number;
    durationSec: number;
  } | null;
  tideSurgeBurst: {
    x: number;
    y: number;
    elapsedSec: number;
    durationSec: number;
  } | null;
  altarBurst: {
    x: number;
    y: number;
    elapsedSec: number;
    durationSec: number;
  } | null;
  syncMotionStimulusMode(): void;
  refreshViewModel(): void;
  renderExploreStage(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    width: number,
    height: number,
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
    prevBattleView?: BattleView | null,
  ): void;
}

interface BootedEnv {
  readonly scene: BootedSceneAccess;
  triggerOsReducedMotion(matches: boolean): void;
}

let restoreDom: (() => void) | null = null;
afterEach(() => {
  vi.useRealTimers();
  if (restoreDom !== null) {
    restoreDom();
    restoreDom = null;
  }
});

function bootExploreScene(options?: {
  readonly search?: string;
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
        search: options?.search ?? '?new=1&seed=20261220&trap=1&floorTheme=1',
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

// =============================================================================
// Strict Mock WebAudio Harness for F6 Part B (zero `any`, zero ctor param props)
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

interface MockScheduledSource {
  readonly kind: string;
  readonly activeConnections: Set<unknown>;
  started: boolean;
  startTime: number | null;
  stopCallCount: number;
  onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null;
}

class MockOscillatorNode extends MockAudioNode implements MockScheduledSource {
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
    for (let i = 0; i < numberOfChannels; i++) {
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

class MockBufferSourceNode extends MockAudioNode implements MockScheduledSource {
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
  public readonly gains: MockGainNode[] = [];
  public readonly biquadFilters: MockBiquadFilterNode[] = [];
  public readonly oscillators: MockOscillatorNode[] = [];
  public readonly bufferSources: MockBufferSourceNode[] = [];
  public readonly violations: string[] = [];

  constructor(initialTimeSec = 2.0) {
    this.currentTime = initialTimeSec;
  }

  public createGain(): MockGainNode {
    const node = new MockGainNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
    );
    this.gains.push(node);
    return node;
  }

  public createBiquadFilter(): MockBiquadFilterNode {
    const node = new MockBiquadFilterNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
    );
    this.biquadFilters.push(node);
    return node;
  }

  public createOscillator(): MockOscillatorNode {
    const node = new MockOscillatorNode(
      () => this.currentTime,
      (msg) => this.violations.push(msg),
    );
    this.oscillators.push(node);
    return node;
  }

  public createBufferSource(): MockBufferSourceNode {
    const node = new MockBufferSourceNode();
    this.bufferSources.push(node);
    return node;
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
  readonly sources: MockScheduledSource[];
  readonly nodes: MockAudioNode[];
  readonly startSec?: number;
  disposed: boolean;
}

interface AudioInternalsAccess {
  readonly activeVoices: Set<VoiceRecordAccess>;
  readonly ambienceVoices: Set<VoiceRecordAccess>;
  readonly activeSecretRevealEntries: Array<{
    readonly voice: VoiceRecordAccess;
    readonly startSec: number;
    readonly endSec: number;
  }>;
}

// =============================================================================
// F5 Part A [P1]: Live reducedStimulus mid-outro clamp in syncMotionStimulusMode
// =============================================================================

describe('[R20 F5-A][P1] Live reducedStimulus mid-outro clamp in syncMotionStimulusMode()', () => {
  it('clamps active battleOutroRemainingSec to <= 0.96 (pact) / <= 0.56 (non-pact) when OS reducedStimulus switches ON mid-outro without inflating shorter timers', () => {
    const { scene, triggerOsReducedMotion } = bootExploreScene({ osReducedMotion: false });
    try {
      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(false);

      // 1. Live OS prefers-reduced-motion ON during full-motion staged pact outro (1.18s -> 0.96s)
      scene.battleOutroHideFoePlate = true;
      scene.battleOutroRemainingSec = 1.18;
      triggerOsReducedMotion(true);
      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.96, 4);

      // 2. Live OS prefers-reduced-motion ON during full-motion non-pact outro (0.74s -> 0.56s)
      triggerOsReducedMotion(false);
      expect(scene.reducedStimulus).toBe(false);
      scene.battleOutroHideFoePlate = false;
      scene.battleOutroRemainingSec = 0.74;
      triggerOsReducedMotion(true);
      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.56, 4);

      // 3. Shorter remaining timers and zero timers are never inflated
      scene.battleOutroHideFoePlate = true;
      scene.battleOutroRemainingSec = 0.28;
      scene.syncMotionStimulusMode();
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.28, 4);

      scene.battleOutroHideFoePlate = false;
      scene.battleOutroRemainingSec = 0;
      scene.syncMotionStimulusMode();
      expect(scene.battleOutroRemainingSec).toBe(0);

      // 4. Explicit reducedMotion still applies tighter 0.62 / 0.42 clamp
      scene.battleOutroHideFoePlate = true;
      scene.battleOutroRemainingSec = 0.96;
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(scene.reducedMotion).toBe(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.62, 4);
    } finally {
      scene.dispose();
    }
  });

  it('[Quality-Audit R-P2-1] clamps non-staged pact outro (0.82s) to <= 0.64s under live reducedStimulus and <= 0.46s under live reducedMotion', () => {
    const { scene, triggerOsReducedMotion } = bootExploreScene({ osReducedMotion: false });
    try {
      const baseState = scene.runState!;
      const prevState = {
        ...baseState,
        phase: 'battle' as const,
        battle: {
          turn: 1,
          allies: [],
          foes: [],
          activeAllyIndex: 0,
        },
      } as unknown as RunState;
      const nextState = {
        ...baseState,
        phase: 'explore' as const,
        battle: null,
        lastEvents: [
          { type: 'pact_resolved', succeeded: true, targetId: 'foe_1' },
        ],
      } as unknown as RunState;
      const prevBattleView = {
        turn: 1,
        allies: [],
        foes: [],
        activeSkills: [],
      } as unknown as BattleView;

      // Full-motion non-staged pact outro starts at 0.82s (no bind_attempt event)
      scene.updatePresentationState({ type: 'attempt_pact' }, prevState, nextState, prevBattleView);
      expect(scene.battleOutroHideFoePlate).toBe(true);
      expect(scene.boundOutroConvergeRemainingSec).toBe(0);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.82, 4);

      // Switching OS reducedStimulus ON mid-outro clamps 0.82s -> 0.64s
      triggerOsReducedMotion(true);
      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.64, 4);

      // Switching explicit reducedMotion ON mid-outro clamps 0.64s -> 0.46s
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(scene.reducedMotion).toBe(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.46, 4);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// F5 Part B [P1]: trapBurst & tideSurgeBurst calm-stimulus alpha softening
// =============================================================================

describe('[R20 F5-B][P1] trapBurst & tideSurgeBurst calm-stimulus alpha softening with static geometry & R49 reducedMotion preservation', () => {
  it('softens trapBurst (all 3 kinds) and tideSurgeBurst ring alphas to 0.78 / 0.62 under reducedStimulus && !reducedMotion while keeping static geometry identical across elapsedSec=0.02 vs 0.18 and preserving R49 0.92 / 0.88 under reducedMotion', () => {
    const { scene } = bootExploreScene({
      search: '?new=1&seed=20261201&trap=1&floorTheme=1',
      osReducedMotion: true,
    });
    try {
      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(true);
      const pPos = scene.runState!.dungeon.playerPos;

      // Baseline render with neither burst active
      scene.trapBurst = null;
      scene.tideSurgeBurst = null;
      const baseRec = createStrokeRecorder();
      scene.renderExploreStage(baseRec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      const baseStrokeCount = baseRec.strokes.length;

      const expectedCalmBacking = withAlpha(PALETTE.inkDeep, 0.78);
      const trapSpecs: readonly {
        readonly kind: TrapKind;
        readonly primary: string;
        readonly secondary: string;
      }[] = [
        { kind: 'spike_plate', primary: PALETTE.dangerCoral, secondary: PALETTE.textPrimary },
        { kind: 'ember_vent', primary: PALETTE.amberPrimary, secondary: PALETTE.amberBright },
        { kind: 'corrode_snare', primary: PALETTE.jadeBright, secondary: PALETTE.weaknessViolet },
      ];

      for (const spec of trapSpecs) {
        const renderAt = (elapsedSec: number): readonly RecordedStroke[] => {
          scene.trapBurst = {
            x: pPos.x,
            y: pPos.y,
            kind: spec.kind,
            elapsedSec,
            durationSec: 0.24,
          };
          scene.tideSurgeBurst = null;
          const rec = createStrokeRecorder();
          scene.renderExploreStage(rec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
          expect(rec.saveDepth()).toBe(0);
          expect(rec.nonFinite).toEqual([]);
          expect(rec.currentLineDash()).toEqual([]);
          return rec.strokes.slice(baseStrokeCount);
        };

        const early = renderAt(0.02);
        const late = renderAt(0.18);
        expect(early, `calm trapBurst(${spec.kind}) emits 4 strokes`).toHaveLength(4);
        expect(early, `calm trapBurst(${spec.kind}) static across elapsedSec`).toEqual(late);
        expect(early[0]!.strokeStyle).toBe(expectedCalmBacking);
        expect(early[1]!.strokeStyle).toBe(withAlpha(spec.primary, 0.62));
        expect(early[2]!.strokeStyle).toBe(expectedCalmBacking);
        expect(early[3]!.strokeStyle).toBe(withAlpha(spec.secondary, 0.62));
      }

      // Check calm tideSurgeBurst
      const renderTideAt = (elapsedSec: number): readonly RecordedStroke[] => {
        scene.trapBurst = null;
        scene.tideSurgeBurst = {
          x: pPos.x,
          y: pPos.y,
          elapsedSec,
          durationSec: 0.24,
        };
        const rec = createStrokeRecorder();
        scene.renderExploreStage(rec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
        expect(rec.saveDepth()).toBe(0);
        expect(rec.nonFinite).toEqual([]);
        expect(rec.currentLineDash()).toEqual([]);
        return rec.strokes.slice(baseStrokeCount);
      };

      const tideEarly = renderTideAt(0.02);
      const tideLate = renderTideAt(0.18);
      expect(tideEarly, 'calm tideSurgeBurst emits 4 strokes').toHaveLength(4);
      expect(tideEarly, 'calm tideSurgeBurst static across elapsedSec').toEqual(tideLate);
      expect(tideEarly[0]!.strokeStyle).toBe(expectedCalmBacking);
      expect(tideEarly[1]!.strokeStyle).toBe(withAlpha(PALETTE.jadeBright, 0.62));
      expect(tideEarly[2]!.strokeStyle).toBe(expectedCalmBacking);
      expect(tideEarly[3]!.strokeStyle).toBe(withAlpha(PALETTE.elWater, 0.62));

      // Verify explicit reducedMotion preserves locked R49 high-contrast 0.92 / 0.88 contract
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(scene.reducedMotion).toBe(true);
      scene.trapBurst = { x: pPos.x, y: pPos.y, kind: 'spike_plate', elapsedSec: 0.05, durationSec: 0.24 };
      scene.tideSurgeBurst = null;
      const r49Rec = createStrokeRecorder();
      scene.renderExploreStage(r49Rec.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height);
      const r49Added = r49Rec.strokes.slice(baseStrokeCount);
      expect(r49Added).toHaveLength(4);
      expect(r49Added[0]!.strokeStyle).toBe(withAlpha(PALETTE.inkDeep, 0.92));
      expect(r49Added[1]!.strokeStyle).toBe(withAlpha(PALETTE.dangerCoral, 0.88));
    } finally {
      scene.dispose();
    }
  });

  it('[Quality-Audit R-P1-2] trapBurst, tideSurgeBurst, and altarBurst render cleanly on minimal Canvas2D mock missing setLineDash with balanced saveDepth===0', () => {
    const { scene } = bootExploreScene({
      search: '?new=1&seed=20261201&trap=1&floorTheme=1',
      osReducedMotion: true,
    });
    try {
      const pPos = scene.runState!.dungeon.playerPos;
      const makeNoDashRecorder = () => {
        const rec = createStrokeRecorder();
        delete (rec.ctx as unknown as Record<string, unknown>).setLineDash;
        return rec;
      };

      scene.trapBurst = { x: pPos.x, y: pPos.y, kind: 'spike_plate', elapsedSec: 0.05, durationSec: 0.24 };
      scene.tideSurgeBurst = null;
      scene.altarBurst = null;
      const recTrap = makeNoDashRecorder();
      expect(() =>
        scene.renderExploreStage(recTrap.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();
      expect(recTrap.saveDepth()).toBe(0);

      scene.trapBurst = null;
      scene.tideSurgeBurst = { x: pPos.x, y: pPos.y, elapsedSec: 0.05, durationSec: 0.24 };
      scene.altarBurst = null;
      const recTide = makeNoDashRecorder();
      expect(() =>
        scene.renderExploreStage(recTide.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();
      expect(recTide.saveDepth()).toBe(0);

      scene.trapBurst = null;
      scene.tideSurgeBurst = null;
      scene.altarBurst = { x: pPos.x, y: pPos.y, elapsedSec: 0.05, durationSec: 0.24 };
      const recAltar = makeNoDashRecorder();
      expect(() =>
        scene.renderExploreStage(recAltar.ctx, scene.currentVm, VIEWPORT.width, VIEWPORT.height),
      ).not.toThrow();
      expect(recAltar.saveDepth()).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// F6 Part A [P2]: Non-outro battle-exit stopAllSfx() in ExploreScene
// =============================================================================

describe('[R20 F6-A][P2] ExploreScene invokes audio.stopAllSfx() on ALL non-outro battle-exit paths', () => {
  it('calls stopAllSfx() on both keepOutro-with-zero-closingEvents AND !keepOutro battle exits (elite reward / empty battle exit) while preserving normal outro and partial audio stubs', () => {
    const { scene } = bootExploreScene({ osReducedMotion: false });
    try {
      const stopSpy = vi.spyOn(scene.audio, 'stopAllSfx');
      const vfxClearSpy = vi.spyOn(scene.vfx, 'clear');

      const baseRun = createRun(20261221, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const fakeBattle = {
        turn: 2,
        isBoss: false,
        encounterId: 'enc_r20',
        enemies: [],
        turnOrder: [],
        activeActorUid: 'ally_1',
        pactAttempts: 0,
      } as unknown as NonNullable<RunState['battle']>;
      const fakeBattleView = {
        turn: 2,
        isBoss: false,
        encounterId: 'enc_r20',
        allies: [],
        foes: [],
        recentEvents: [],
      } as unknown as BattleView;

      const battleState: RunState = {
        ...baseRun,
        tick: 10,
        phase: 'battle',
        battle: fakeBattle,
        lastEvents: [],
      };

      // 1. keepOutro === true BUT closingEvents.length === 0 (zero-damage corrode status_damage sets hadBattleFinishStrike=true yet projects 0 BattleEventViews)
      const zeroClosingExplore: RunState = {
        ...baseRun,
        tick: 11,
        phase: 'explore',
        battle: null,
        pendingBattleReward: undefined,
        lastEvents: [
          {
            type: 'status_damage',
            targetUid: 'f0',
            statusId: 'corrode',
            damage: 0,
            blockedByShield: 0,
          } as unknown as RunState['lastEvents'][number],
        ],
      };
      stopSpy.mockClear();
      vfxClearSpy.mockClear();
      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0 },
        battleState,
        zeroClosingExplore,
        fakeBattleView,
      );
      expect(vfxClearSpy).toHaveBeenCalledTimes(1);
      expect(
        stopSpy,
        'keepOutro with closingEvents.length === 0 must stop lingering battle SFX',
      ).toHaveBeenCalledTimes(1);
      expect(scene.battleOutroView).toBeNull();

      // 2. !keepOutro && hadBattleOrOutro: Elite victory with synchronous pendingBattleReward (source !== 'boss')
      const eliteRewardExplore: RunState = {
        ...baseRun,
        tick: 12,
        phase: 'explore',
        battle: null,
        battleRewardMode: true,
        pendingBattleReward: {
          source: 'elite',
          encounterId: 'enc_r20',
          options: [],
        } as unknown as RunState['pendingBattleReward'],
        lastEvents: [
          {
            type: 'unit_fainted',
            uid: 'f0',
            side: 'enemy',
          } as unknown as RunState['lastEvents'][number],
        ],
      };
      stopSpy.mockClear();
      vfxClearSpy.mockClear();
      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0 },
        battleState,
        eliteRewardExplore,
        fakeBattleView,
      );
      expect(vfxClearSpy).toHaveBeenCalledTimes(1);
      expect(
        stopSpy,
        'Elite battle exit with synchronous pendingBattleReward (!keepOutro) must stop lingering battle SFX',
      ).toHaveBeenCalledTimes(1);

      // 3. !keepOutro && hadBattleOrOutro: Non-flee battle->explore exit without finish strike / pact
      const cleanExitExplore: RunState = {
        ...baseRun,
        tick: 13,
        phase: 'explore',
        battle: null,
        lastEvents: [],
      };
      stopSpy.mockClear();
      vfxClearSpy.mockClear();
      scene.updatePresentationState(
        { type: 'wait' },
        battleState,
        cleanExitExplore,
        null,
      );
      expect(vfxClearSpy).toHaveBeenCalledTimes(1);
      expect(
        stopSpy,
        'Non-flee battle->explore exit with no outro must stop lingering battle SFX',
      ).toHaveBeenCalledTimes(1);

      // 4. Normal explore->explore step (hadBattleOrOutro === false) MUST NOT call stopAllSfx()
      stopSpy.mockClear();
      scene.updatePresentationState(
        { type: 'wait' },
        cleanExitExplore,
        { ...cleanExitExplore, tick: 14 },
        null,
      );
      expect(stopSpy, 'Explore->explore step must not call stopAllSfx()').not.toHaveBeenCalled();

      // 5. Normal battle outro (keepOutro === true && closingEvents.length > 0) MUST NOT call stopAllSfx()
      const outroExplore: RunState = {
        ...baseRun,
        tick: 15,
        phase: 'explore',
        battle: null,
        pendingBattleReward: undefined,
        lastEvents: [
          {
            type: 'pact_resolved',
            targetUid: 'f0',
            succeeded: true,
            chanceBp: 8000,
          } as unknown as RunState['lastEvents'][number],
        ],
      };
      stopSpy.mockClear();
      scene.updatePresentationState(
        { type: 'attempt_pact' },
        battleState,
        outroExplore,
        fakeBattleView,
      );
      expect(scene.battleOutroView).not.toBeNull();
      expect(stopSpy, 'Active battle outro must NOT stop its own closing cues').not.toHaveBeenCalled();

      // 6. Partial audio stub without stopAllSfx must not throw on either non-outro battle exit path
      const realAudio = scene.audio;
      scene.audio = { playCue: vi.fn() } as unknown as NightcodexAudio;
      try {
        expect(() =>
          scene.updatePresentationState(
            { type: 'use_skill', skillIndex: 0 },
            battleState,
            zeroClosingExplore,
            fakeBattleView,
          ),
        ).not.toThrow();
        expect(() =>
          scene.updatePresentationState(
            { type: 'use_skill', skillIndex: 0 },
            battleState,
            eliteRewardExplore,
            fakeBattleView,
          ),
        ).not.toThrow();
      } finally {
        scene.audio = realAudio;
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// F6 Part B [P2]: Live setReducedStimulus(true) cancels future unstarted SFX only
// =============================================================================

describe('[R20 F6-B][P2] NightcodexAudio.setReducedStimulus(true) cancels unstarted future non-ambience voices while preserving ambience & immediate voices', () => {
  it('stores finite startSec on TrackedVoice and cancels only unstarted future non-ambience voices (startSec > nowCtx + 0.02) + cleans activeSecretRevealEntries on false->true transition', () => {
    vi.useFakeTimers();
    const ctx = new StrictMockAudioContext(2.0);
    const audio = new NightcodexAudio({
      createContext: () => ctx.asAudioContext(),
      reducedStimulus: false,
    });
    const internals = audio as unknown as AudioInternalsAccess;

    try {
      expect(audio.unlock()).toBe(true);
      expect(audio.startAmbience('normal')).toBe(true);

      // Advance fake timers so an ambience guqin harmonic voice is tracked in ambienceVoices
      vi.advanceTimersByTime(15_000);
      expect(internals.ambienceVoices.size).toBeGreaterThanOrEqual(1);
      const ambienceVoicesSnapshot = [...internals.ambienceVoices];
      const ambienceStopBefore = new Map<MockScheduledSource, number>();
      for (const av of ambienceVoicesSnapshot) {
        for (const s of av.sources) {
          ambienceStopBefore.set(s, s.stopCallCount);
        }
      }

      // 1. Immediate voices (startSec <= nowCtx + 0.02): MUST survive setReducedStimulus(true)
      expect(audio.playCue('ui-click', { variant: 'confirm' })).toBe(true);
      expect(audio.playCue('footstep', { delaySec: 0.01 })).toBe(true);
      const immediateVoices = [...internals.activeVoices].filter(
        (v) => !internals.ambienceVoices.has(v),
      );
      expect(immediateVoices.length).toBe(2);
      for (const v of immediateVoices) {
        expect(Number.isFinite(v.startSec)).toBe(true);
        expect(v.startSec!).toBeLessThanOrEqual(ctx.currentTime + 0.02 + 1e-6);
      }

      // 2. Unstarted future non-ambience voices (startSec > nowCtx + 0.02): MUST be cancelled
      expect(audio.playCue('hit-heavy', { element: 'metal', delaySec: 0.25 })).toBe(true);
      expect(
        audio.playElementalCombatSfx({
          element: 'fire',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          delaySec: 0.3,
        }),
      ).toBe(true);
      expect(audio.playLevelUpCue(0.35)).toBe(true);
      expect(audio.playSecretRevealSfx({ delaySec: 0.4 })).toBe(true);

      const futureVoices = [...internals.activeVoices].filter(
        (v) => !internals.ambienceVoices.has(v) && !immediateVoices.includes(v),
      );
      expect(futureVoices.length).toBe(4);
      expect(internals.activeSecretRevealEntries.length).toBe(1);

      const futureStopBefore = new Map<MockScheduledSource, number>();
      for (const fv of futureVoices) {
        expect(Number.isFinite(fv.startSec)).toBe(true);
        expect(fv.startSec!).toBeGreaterThan(ctx.currentTime + 0.02);
        for (const s of fv.sources) {
          futureStopBefore.set(s, s.stopCallCount);
        }
      }

      const immediateStopBefore = new Map<MockScheduledSource, number>();
      for (const iv of immediateVoices) {
        for (const s of iv.sources) {
          immediateStopBefore.set(s, s.stopCallCount);
        }
      }

      // 3. Live transition false -> true
      audio.setReducedStimulus(true);

      // Every future unstarted non-ambience voice is disposed, stopped, disconnected, and evicted
      for (const fv of futureVoices) {
        expect(fv.disposed, 'future unstarted SFX voice must be disposed').toBe(true);
        expect(internals.activeVoices.has(fv)).toBe(false);
        for (const s of fv.sources) {
          expect(s.stopCallCount).toBeGreaterThan(futureStopBefore.get(s) ?? 0);
          expect(s.activeConnections.size).toBe(0);
          expect(s.onended).toBeNull();
        }
        for (const n of fv.nodes) {
          expect(n.activeConnections.size).toBe(0);
        }
      }
      expect(
        internals.activeSecretRevealEntries.length,
        'cancelled future secret reveal must be removed from activeSecretRevealEntries',
      ).toBe(0);

      // Immediate voices (<= nowCtx + 0.02) remain completely untouched
      for (const iv of immediateVoices) {
        expect(iv.disposed, 'immediate SFX voice must NOT be disposed').toBe(false);
        expect(internals.activeVoices.has(iv)).toBe(true);
        for (const s of iv.sources) {
          expect(s.stopCallCount).toBe(immediateStopBefore.get(s));
        }
      }

      // Ambience stays running and ambience voices remain untouched
      expect(audio.isAmbienceRunning()).toBe(true);
      for (const av of ambienceVoicesSnapshot) {
        expect(av.disposed, 'ambience voice must NOT be disposed').toBe(false);
        expect(internals.ambienceVoices.has(av)).toBe(true);
        for (const s of av.sources) {
          expect(s.stopCallCount).toBe(ambienceStopBefore.get(s));
        }
      }

      // 4. Scheduling a new future calm cue while already in reducedStimulus and toggling true -> false MUST NOT cancel it
      expect(audio.playCue('unlock-chime', { delaySec: 0.3 })).toBe(true);
      const calmFutureVoice = [...internals.activeVoices].find(
        (v) => !internals.ambienceVoices.has(v) && !immediateVoices.includes(v),
      );
      expect(calmFutureVoice).toBeDefined();
      audio.setReducedStimulus(true); // idempotent no-op
      expect(calmFutureVoice!.disposed).toBe(false);
      audio.setReducedStimulus(false); // true -> false must not cancel
      expect(calmFutureVoice!.disposed).toBe(false);

      expect(ctx.violations).toEqual([]);
    } finally {
      audio.dispose();
    }
  });

  it('cancels phantom future ambience ducking, preserves active immediate ducks, prunes future scheduling queues for clean calm re-scheduling, handles null/closed/disposed contexts safely, and guards playBattleEvent(null) [R67-7]', () => {
    const baseAmbience = AUDIO_GAIN_DEFAULTS.ambience;

    // 1. Future-only ducking voices (ultimate + level-up) cancelled on setReducedStimulus(true):
    // zero phantom -50% ambience dip at t=2.55s and ambienceDuckKnots cleared
    const ctx1 = new StrictMockAudioContext(2.0);
    const audio1 = new NightcodexAudio({
      createContext: () => ctx1.asAudioContext(),
      reducedStimulus: false,
    });
    const int1 = audio1 as unknown as {
      ambienceGain: { gain: StrictMockAudioParam } | null;
      ambienceDuckKnots: unknown[];
      recentDeepDuckTimesSec: number[];
      recentElementalDuckTimesSec: number[];
    };
    try {
      expect(audio1.unlock()).toBe(true);
      expect(audio1.startAmbience('normal')).toBe(true);
      expect(
        audio1.playElementalCombatSfx({
          element: 'fire',
          tier: 'ultimate',
          relation: 'advantage',
          isCrit: true,
          delaySec: 0.3,
        }),
      ).toBe(true);
      expect(audio1.playLevelUpCue(0.35)).toBe(true);
      expect(int1.ambienceGain!.gain.evaluateAt(2.55)).toBeLessThan(baseAmbience * 0.7);

      audio1.setReducedStimulus(true);
      expect(int1.ambienceDuckKnots).toHaveLength(0);
      expect(int1.recentDeepDuckTimesSec).toHaveLength(0);
      expect(int1.recentElementalDuckTimesSec).toHaveLength(0);
      expect(int1.ambienceGain!.gain.evaluateAt(2.55)).toBeCloseTo(baseAmbience, 4);
      expect(ctx1.violations).toEqual([]);
    } finally {
      audio1.dispose();
    }

    // 2. Active immediate duck (boss-gong at t=2.00) + cancelled future duck (level-up at t=2.35):
    // immediate dip at t=2.20 is preserved while cancelled t=2.35 re-dip is stripped
    const ctx2 = new StrictMockAudioContext(2.0);
    const audio2 = new NightcodexAudio({
      createContext: () => ctx2.asAudioContext(),
      reducedStimulus: false,
    });
    const int2 = audio2 as unknown as {
      ambienceGain: { gain: StrictMockAudioParam } | null;
    };
    try {
      expect(audio2.unlock()).toBe(true);
      expect(audio2.startAmbience('normal')).toBe(true);
      expect(audio2.playCue('boss-gong')).toBe(true);
      expect(audio2.playLevelUpCue(0.35)).toBe(true);
      audio2.setReducedStimulus(true);
      // Immediate boss-gong dip at t=2.20 preserved (~0.125), then smoothly recovers toward base by t=2.65
      expect(int2.ambienceGain!.gain.evaluateAt(2.2)).toBeLessThan(baseAmbience * 0.6);
      expect(int2.ambienceGain!.gain.evaluateAt(2.55)).toBeGreaterThan(
        int2.ambienceGain!.gain.evaluateAt(2.2) + 0.05,
      );
      expect(int2.ambienceGain!.gain.evaluateAt(2.66)).toBeCloseTo(baseAmbience, 4);
      expect(ctx2.violations).toEqual([]);
    } finally {
      audio2.dispose();
    }

    // 3. Saturated future queues (secretReveal, 2x unlock-chime, 2x elemental, hit-light) pruned on
    // setReducedStimulus(true) so subsequent calm cues re-schedule cleanly (=== true, never silently dropped)
    const ctx3 = new StrictMockAudioContext(2.0);
    const audio3 = new NightcodexAudio({
      createContext: () => ctx3.asAudioContext(),
      reducedStimulus: false,
    });
    try {
      expect(audio3.unlock()).toBe(true);
      expect(audio3.playSecretRevealSfx({ delaySec: 0.4 })).toBe(true);
      expect(audio3.playCue('unlock-chime', { delaySec: 0.3 })).toBe(true);
      expect(audio3.playCue('unlock-chime', { delaySec: 0.32 })).toBe(true);
      expect(
        audio3.playElementalCombatSfx({
          element: 'fire',
          tier: 'light',
          relation: 'neutral',
          delaySec: 0.25,
        }),
      ).toBe(true);
      expect(
        audio3.playElementalCombatSfx({
          element: 'fire',
          tier: 'light',
          relation: 'neutral',
          delaySec: 0.26,
        }),
      ).toBe(true);
      expect(audio3.playCue('hit-light', { delaySec: 0.25 })).toBe(true);

      audio3.setReducedStimulus(true);

      ctx3.currentTime = 2.24;
      expect(audio3.playCue('hit-light'), 'calm hit-light must not be blocked by cancelled future 2.25s stamp').toBe(
        true,
      );
      ctx3.currentTime = 2.25;
      expect(
        audio3.playCue('unlock-chime'),
        'calm unlock-chime must not be dropped by cancelled future cueStackEntries',
      ).toBe(true);
      expect(
        audio3.playElementalCombatSfx({ element: 'fire', tier: 'light', relation: 'neutral' }),
        'calm elemental SFX must not be dropped by cancelled future combatLimiter entries',
      ).toBe(true);
      ctx3.currentTime = 2.3;
      expect(
        audio3.playSecretRevealSfx(),
        'calm secretReveal must not be blocked by cancelled future recentSecretRevealTimesSec',
      ).toBe(true);
      expect(ctx3.violations).toEqual([]);
    } finally {
      audio3.dispose();
    }

    // 4. Null, closed, and disposed context transitions + [R67-7] playBattleEvent(null) safety
    const nullAudio = new NightcodexAudio({ createContext: () => null, reducedStimulus: false });
    expect(() => nullAudio.setReducedStimulus(true)).not.toThrow();
    expect(nullAudio.isReducedStimulus()).toBe(true);
    expect(() => nullAudio.playBattleEvent(null as unknown as Parameters<NightcodexAudio['playBattleEvent']>[0])).not.toThrow();
    expect(nullAudio.playBattleEvent(null as unknown as Parameters<NightcodexAudio['playBattleEvent']>[0])).toBe(false);
    nullAudio.dispose();

    const closedCtx = new StrictMockAudioContext(2.0);
    const closedAudio = new NightcodexAudio({
      createContext: () => closedCtx.asAudioContext(),
      reducedStimulus: false,
    });
    expect(closedAudio.unlock()).toBe(true);
    closedCtx.state = 'closed';
    expect(() => closedAudio.setReducedStimulus(true)).not.toThrow();
    expect(closedAudio.isReducedStimulus()).toBe(true);
    closedAudio.dispose();
    expect(() => closedAudio.setReducedStimulus(false)).not.toThrow();
    expect(() => closedAudio.setReducedStimulus(true)).not.toThrow();
  });
});
