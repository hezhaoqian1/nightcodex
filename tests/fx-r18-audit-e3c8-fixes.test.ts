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

import { buildElementalCombatVoice } from '../src/audio/elementSfx';
import { NightcodexAudio } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  drawCastSigil,
  drawElementProjectile,
  drawMetalStrike,
  drawWaterStrike,
  type ElementalDrawOptions,
  type ElementalEffectView,
} from '../src/render/vfxElements';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type Input, type RunState } from '../src/sim/index';
import type { BattleEventView } from '../src/ui/viewModel';

interface TrackedGradient {
  readonly stops: string[];
  addColorStop(_offset: number, color: string): void;
}

type PaintStyle = string | TrackedGradient;

interface PaintOp {
  readonly op: 'stroke' | 'fill';
  readonly style: PaintStyle;
}

function createTrackedGradient(): TrackedGradient {
  const stops: string[] = [];
  return {
    stops,
    addColorStop(_offset: number, color: string): void {
      stops.push(color);
    },
  };
}

function createPaintRecorder() {
  const paints: PaintOp[] = [];
  let strokeStyle: PaintStyle = '';
  let fillStyle: PaintStyle = '';
  const noop = (): void => {};
  const ctx = {
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '14px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    get strokeStyle(): PaintStyle {
      return strokeStyle;
    },
    set strokeStyle(v: PaintStyle) {
      strokeStyle = v;
    },
    get fillStyle(): PaintStyle {
      return fillStyle;
    },
    set fillStyle(v: PaintStyle) {
      fillStyle = v;
    },
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    setTransform: noop,
    resetTransform: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    setLineDash: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    drawImage: noop,
    fillText: noop,
    strokeText: noop,
    measureText: (t: string) => ({ width: t.length * 10 }),
    createLinearGradient: () => createTrackedGradient(),
    createRadialGradient: () => createTrackedGradient(),
    stroke(): void {
      paints.push({ op: 'stroke', style: strokeStyle });
    },
    fill(): void {
      paints.push({ op: 'fill', style: fillStyle });
    },
  } as unknown as CanvasRenderingContext2D;
  return { ctx, paints };
}

function isWarmIvoryColorString(style: string): boolean {
  const normalized = style.trim().toLowerCase();
  return normalized === '#fff6df' || normalized.includes('255, 246, 223');
}

function isWarmIvoryStyle(style: unknown): boolean {
  if (typeof style === 'string') {
    return isWarmIvoryColorString(style);
  }
  if (
    typeof style === 'object' &&
    style !== null &&
    'stops' in style &&
    Array.isArray((style as { stops: unknown }).stops)
  ) {
    return (style as { stops: unknown[] }).stops.some(
      (stop) => typeof stop === 'string' && isWarmIvoryColorString(stop),
    );
  }
  return false;
}

interface StrictParam {
  value: number;
  readonly writes: Array<{ readonly kind: string; readonly value: number; readonly time: number }>;
  setValueAtTime(v: number, t: number): void;
  linearRampToValueAtTime(v: number, t: number): void;
  exponentialRampToValueAtTime(v: number, t: number): void;
  cancelScheduledValues(t: number): void;
  cancelAndHoldAtTime(t: number): void;
}

function createStrictParam(initial: number): StrictParam {
  let current = initial;
  const writes: Array<{ readonly kind: string; readonly value: number; readonly time: number }> = [];
  const checkFinite = (v: number): void => {
    if (!Number.isFinite(v)) {
      throw new TypeError(`Non-finite AudioParam float: ${String(v)}`);
    }
  };
  return {
    get value(): number {
      return current;
    },
    set value(v: number) {
      checkFinite(v);
      current = v;
      writes.push({ kind: 'value', value: v, time: -1 });
    },
    writes,
    setValueAtTime(v: number, t: number): void {
      checkFinite(v);
      checkFinite(t);
      current = v;
      writes.push({ kind: 'set', value: v, time: t });
    },
    linearRampToValueAtTime(v: number, t: number): void {
      checkFinite(v);
      checkFinite(t);
      current = v;
      writes.push({ kind: 'linear', value: v, time: t });
    },
    exponentialRampToValueAtTime(v: number, t: number): void {
      checkFinite(v);
      checkFinite(t);
      if (v <= 0) {
        throw new RangeError(`Non-positive exp ramp target: ${String(v)}`);
      }
      current = v;
      writes.push({ kind: 'exp', value: v, time: t });
    },
    cancelScheduledValues(t: number): void {
      checkFinite(t);
    },
    cancelAndHoldAtTime(t: number): void {
      checkFinite(t);
    },
  };
}

function createStrictAudioCtx(sampleRate = 48000, initialTimeSec = 2.0) {
  let now = initialTimeSec;
  const oscillators: Array<{
    type: OscillatorType;
    frequency: StrictParam;
    starts: number[];
    stops: number[];
  }> = [];
  const filters: Array<{ type: BiquadFilterType; frequency: StrictParam; Q: StrictParam }> = [];
  const gains: Array<{ gain: StrictParam }> = [];

  const ctx = {
    state: 'running' as AudioContextState,
    sampleRate,
    get currentTime(): number {
      return now;
    },
    destination: {} as AudioDestinationNode,
    resume: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
    createGain(): GainNode {
      const node = { gain: createStrictParam(1), connect(): void {}, disconnect(): void {} };
      gains.push(node);
      return node as unknown as GainNode;
    },
    createOscillator(): OscillatorNode {
      const starts: number[] = [];
      const stops: number[] = [];
      const osc = {
        type: 'sine' as OscillatorType,
        frequency: createStrictParam(440),
        starts,
        stops,
        onended: null as (() => void) | null,
        connect(): void {},
        disconnect(): void {},
        start(when = 0): void {
          starts.push(when);
        },
        stop(when = 0): void {
          stops.push(when);
        },
      };
      oscillators.push(osc);
      return osc as unknown as OscillatorNode;
    },
    createBiquadFilter(): BiquadFilterNode {
      const filter = {
        type: 'lowpass' as BiquadFilterType,
        frequency: createStrictParam(1000),
        Q: createStrictParam(1),
        connect(): void {},
        disconnect(): void {},
      };
      filters.push(filter);
      return filter as unknown as BiquadFilterNode;
    },
    createBuffer(channels: number, length: number, rate: number): AudioBuffer {
      const data = new Float32Array(length);
      return {
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        duration: rate > 0 ? length / rate : 0,
        getChannelData: () => data,
      } as unknown as AudioBuffer;
    },
    createBufferSource(): AudioBufferSourceNode {
      return {
        buffer: null,
        loop: false,
        playbackRate: createStrictParam(1),
        onended: null as (() => void) | null,
        connect(): void {},
        disconnect(): void {},
        start(): void {},
        stop(): void {},
      } as unknown as AudioBufferSourceNode;
    },
    createDynamicsCompressor(): DynamicsCompressorNode {
      return {
        threshold: createStrictParam(-24),
        knee: createStrictParam(30),
        ratio: createStrictParam(12),
        attack: createStrictParam(0.003),
        release: createStrictParam(0.25),
        connect(): void {},
        disconnect(): void {},
      } as unknown as DynamicsCompressorNode;
    },
  } as unknown as AudioContext;

  return {
    ctx,
    oscillators,
    filters,
    gains,
    advance(sec: number): void {
      now += sec;
    },
  };
}

describe('[e3c8-2][P1] Zero #FFF6DF ivory leaks across suppressed vfxElements paths', () => {
  it('emits strictly 0 #FFF6DF paints when suppressCoreFlare === true across castSigil, projectile, waterStrike, and metalStrike', () => {
    const opts: ElementalDrawOptions = { reducedMotion: false, reducedStimulus: false };
    const baseEffect: ElementalEffectView = {
      x: BATTLE_STAGE_SLOTS.foeFront.x,
      y: BATTLE_STAGE_SLOTS.foeFront.y,
      sourceX: BATTLE_STAGE_SLOTS.allyFront.x,
      sourceY: BATTLE_STAGE_SLOTS.allyFront.y,
      color: PALETTE.elMetal,
      secondaryColor: PALETTE.amberBright,
      ageMs: 90,
      durationMs: 260,
      angle: 0,
      scale: 1.15,
      seedPhase: 0.25,
      isHeavy: true,
      skillTier: 'ultimate',
      element: 'metal',
      suppressCoreFlare: true,
    };

    for (const element of ['metal', 'water', 'fire'] as const) {
      const eff: ElementalEffectView = { ...baseEffect, element };
      const sigilRec = createPaintRecorder();
      drawCastSigil(sigilRec.ctx, eff, opts);
      expect(sigilRec.paints.length, `drawCastSigil(${element}) must actually draw`).toBeGreaterThan(0);
      expect(
        sigilRec.paints.filter((p) => isWarmIvoryStyle(p.style)),
        `suppressed drawCastSigil(${element}) must emit 0 #FFF6DF`,
      ).toHaveLength(0);

      const projRec = createPaintRecorder();
      drawElementProjectile(projRec.ctx, eff, opts);
      expect(projRec.paints.length, `drawElementProjectile(${element}) must actually draw`).toBeGreaterThan(0);
      expect(
        projRec.paints.filter((p) => isWarmIvoryStyle(p.style)),
        `suppressed drawElementProjectile(${element}) must emit 0 #FFF6DF`,
      ).toHaveLength(0);
    }

    const metalRec = createPaintRecorder();
    drawMetalStrike(metalRec.ctx, { ...baseEffect, element: 'metal' }, 0.25, 0.55, 0.92, opts);
    expect(metalRec.paints.length).toBeGreaterThan(0);
    expect(metalRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);

    const waterRec = createPaintRecorder();
    drawWaterStrike(waterRec.ctx, { ...baseEffect, element: 'water' }, 0.25, 0.55, 0.92, opts);
    expect(waterRec.paints.length).toBeGreaterThan(0);
    expect(waterRec.paints.filter((p) => isWarmIvoryStyle(p.style))).toHaveLength(0);
  });
});

describe('[e3c8-3][P1] detuneFreq() Nyquist clamping on low-sample-rate contexts with pitchDetuneRatio === 1.0', () => {
  it('clamps every oscillator frequency strictly <= sampleRate * 0.45 across 3000/4000/4800Hz contexts on uncontended metal crit & shield overlays', () => {
    for (const sampleRate of [3000, 4000, 4800] as const) {
      const safeCap = sampleRate * 0.45;
      for (const flags of [
        { element: 'metal' as const, tier: 'ultimate' as const, isCrit: true },
        { element: 'metal' as const, tier: 'heavy' as const, shieldAbsorbed: true },
        { element: 'fire' as const, tier: 'heavy' as const, piercesShield: true },
      ]) {
        const mock = createStrictAudioCtx(sampleRate, 1.0);
        const buf = mock.ctx.createBuffer(1, 2048, sampleRate);
        const sources: AudioScheduledSourceNode[] = [];
        const nodes: AudioNode[] = [];
        buildElementalCombatVoice({
          ctx: mock.ctx,
          dest: mock.ctx.createGain(),
          startTimeSec: 1.0,
          params: {
            relation: 'advantage',
            isCrit: false,
            ...flags,
          },
          gainScale: 1.0,
          pitchDetuneRatio: 1.0,
          reducedStimulus: false,
          whiteNoiseBuffer: buf,
          pinkNoiseBuffer: buf,
          rng: () => 0.5,
          sources,
          nodes,
        });
        for (const osc of mock.oscillators) {
          for (const w of osc.frequency.writes) {
            expect(
              w.value,
              `sr=${sampleRate}Hz ${flags.element} osc frequency write ${w.value}Hz exceeded 0.45*sr (${safeCap}Hz)`,
            ).toBeLessThanOrEqual(safeCap + 1e-6);
            expect(w.value).toBeGreaterThan(0);
          }
        }
      }
    }
  });
});

describe('[e3c8-5][P1] Busy-turn & reverse-order bind-success / unlock-chime separation and 3+ hero fanfare headroom', () => {
  it('maintains >= 240ms separation between bind-success and unlock-chime under heavy same-beat combat clutter and in reverse call order', () => {
    const mock = createStrictAudioCtx(48000, 2.0);
    const audio = new NightcodexAudio({ createContext: () => mock.ctx });
    expect(audio.unlock()).toBe(true);

    // 1. Busy combat turn at delaySec = 0 pushes bind-success > +120ms via cross-cue stagger
    audio.playElementalCombatSfx({ element: 'fire', tier: 'ultimate', relation: 'advantage', isCrit: true });
    audio.playCue('shield-break');
    audio.playCue('unit-defeat');
    audio.playCue('weakness-add', { element: 'metal' });
    audio.playCue('unit-swap', { element: 'wood' });
    audio.playLevelUpCue(0);

    const beforeBind = mock.oscillators.length;
    expect(audio.playCue('bind-success', { element: 'water' })).toBe(true);
    const bindStart = Math.min(...mock.oscillators.slice(beforeBind).flatMap((o) => o.starts));

    const beforeUnlock = mock.oscillators.length;
    expect(audio.playCue('unlock-chime')).toBe(true);
    const unlockStart = Math.min(...mock.oscillators.slice(beforeUnlock).flatMap((o) => o.starts));

    expect(
      unlockStart - bindStart,
      'unlock-chime must stay >= 240ms clear of bind-success even when combat clutter shifted bind-success > 120ms',
    ).toBeGreaterThanOrEqual(0.24);

    // 2. Reverse arrival order: unlock-chime first, then bind-success at identical delaySec = 0.44
    mock.advance(3.0);
    const beforeRevUnlock = mock.oscillators.length;
    expect(audio.playCue('unlock-chime', { delaySec: 0.44 })).toBe(true);
    const revUnlockStart = Math.min(...mock.oscillators.slice(beforeRevUnlock).flatMap((o) => o.starts));

    const beforeRevBind = mock.oscillators.length;
    expect(audio.playCue('bind-success', { delaySec: 0.44, element: 'earth' })).toBe(true);
    const revBindStart = Math.min(...mock.oscillators.slice(beforeRevBind).flatMap((o) => o.starts));

    expect(
      revBindStart - revUnlockStart,
      'Reverse-order bind-success must stay >= 240ms clear of concurrent unlock-chime',
    ).toBeGreaterThanOrEqual(0.24);

    // 3. Three overlapping distinct hero fanfares (bind-success + boss-gong + level-up) attenuate peak gain below solo level-up * 0.50
    mock.advance(3.0);
    const beforeSoloLvl = mock.gains.length;
    expect(audio.playLevelUpCue(0)).toBe(true);
    const soloLvlPeak = Math.max(
      ...mock.gains.slice(beforeSoloLvl).flatMap((g) => g.gain.writes.map((w) => w.value)),
    );

    mock.advance(3.0);
    audio.playCue('bind-success', { delaySec: 0.44, element: 'fire' });
    audio.playCue('boss-gong', { delaySec: 0.44 });
    const beforeTripleLvl = mock.gains.length;
    expect(audio.playLevelUpCue(0.44)).toBe(true);
    const tripleLvlPeak = Math.max(
      ...mock.gains.slice(beforeTripleLvl).flatMap((g) => g.gain.writes.map((w) => w.value)),
    );
    expect(
      tripleLvlPeak,
      '3rd concurrent hero fanfare must apply extra 0.72x concurrency headroom trim (strictly below 0.40x solo)',
    ).toBeLessThan(soloLvlPeak * 0.4);

    audio.dispose();
  });
});

describe('[e3c8-6][P1] Live BattleVfxDirector.setReducedStimulus(true) suppresses in-flight flares & ivory particles', () => {
  it('immediately stamps suppressCoreFlare on active stage effects & particles and emits 0 #FFF6DF on the next frame', () => {
    const dir = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: false, maxParticles: 40 });
    const ev: BattleEventView = {
      id: 'ev_live_rs_toggle',
      kind: 'crit',
      sourceId: 'ally_1',
      targetId: 'foe_1',
      value: 88,
      effectiveness: 'advantage',
      label: '88 暴击 克▲',
    };
    dir.trigger(ev, {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      skillTier: 'ultimate',
    });

    // Live mid-battle toggle into reducedStimulus
    dir.setReducedStimulus(true);
    dir.update(0.016);
    const rec = createPaintRecorder();
    dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    expect(rec.paints.length, 'In-flight crit/impact_flash must still paint non-ivory geometry').toBeGreaterThan(0);
    const ivoryOps = rec.paints.filter((p) => isWarmIvoryStyle(p.style));
    expect(ivoryOps, 'Next world frame after setReducedStimulus(true) must emit 0 #FFF6DF (including gradients)').toHaveLength(0);

    // Toggle back to full mid-effect: stamped suppressCoreFlare === true must stay suppressed (no ivory pop-back)
    dir.setReducedStimulus(false);
    dir.update(0.016);
    const recAfterToggleBack = createPaintRecorder();
    dir.draw(recAfterToggleBack.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(recAfterToggleBack.paints.length).toBeGreaterThan(0);
    expect(
      recAfterToggleBack.paints.filter((p) => isWarmIvoryStyle(p.style)),
      'Toggling setReducedStimulus(false) mid-effect must NOT pop suppressed impact_flash/particles back to #FFF6DF',
    ).toHaveLength(0);
  });
});

// =============================================================================
// Minimal Headless DOM Harness for [e3c8-7][P1] ExploreScene Teardown Tests
// =============================================================================

interface MiniDomEl {
  tagName: string;
  className: string;
  id: string;
  textContent: string;
  innerHTML: string;
  dataset: Record<string, string>;
  style: Record<string, string>;
  children: MiniDomEl[];
  parentNode: MiniDomEl | null;
  classList: {
    add: (...t: string[]) => void;
    remove: (...t: string[]) => void;
    toggle: (t: string, f?: boolean) => boolean;
    contains: (t: string) => boolean;
  };
  appendChild: (c: MiniDomEl) => MiniDomEl;
  removeChild: (c: MiniDomEl) => MiniDomEl;
  replaceChildren: (...n: Array<MiniDomEl | string>) => void;
  insertBefore: (c: MiniDomEl, r: MiniDomEl | null) => MiniDomEl;
  remove: () => void;
  focus: () => void;
  blur: () => void;
  setAttribute: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
  getAttribute: (k: string) => string | null;
  addEventListener: () => void;
  removeEventListener: () => void;
  querySelector: () => null;
  querySelectorAll: () => never[];
  getBoundingClientRect: () => DOMRect;
  getContext?: () => CanvasRenderingContext2D;
  width?: number;
  height?: number;
}

function makeMiniEl(tag: string): MiniDomEl {
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const el: MiniDomEl = {
    tagName: tag.toUpperCase(),
    className: '',
    id: '',
    textContent: '',
    innerHTML: '',
    dataset: {},
    style: {},
    children: [],
    parentNode: null,
    classList: {
      add: (...ts: string[]) => ts.forEach((t) => classes.add(t)),
      remove: (...ts: string[]) => ts.forEach((t) => classes.delete(t)),
      toggle: (t: string, f?: boolean) => {
        const next = f !== undefined ? f : !classes.has(t);
        if (next) classes.add(t);
        else classes.delete(t);
        return next;
      },
      contains: (t: string) => classes.has(t),
    },
    appendChild(c: MiniDomEl): MiniDomEl {
      c.parentNode = el;
      el.children.push(c);
      return c;
    },
    removeChild(c: MiniDomEl): MiniDomEl {
      const idx = el.children.indexOf(c);
      if (idx >= 0) el.children.splice(idx, 1);
      c.parentNode = null;
      return c;
    },
    replaceChildren(...nodes: Array<MiniDomEl | string>): void {
      el.children.forEach((ch) => {
        ch.parentNode = null;
      });
      el.children.length = 0;
      for (const n of nodes) {
        if (typeof n !== 'string') {
          n.parentNode = el;
          el.children.push(n);
        }
      }
    },
    insertBefore(c: MiniDomEl, r: MiniDomEl | null): MiniDomEl {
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
        right: 1280,
        bottom: 720,
        width: 1280,
        height: 720,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect,
  };
  if (tag.toLowerCase() === 'canvas') {
    el.width = 1280;
    el.height = 720;
    el.getContext = () => createPaintRecorder().ctx;
  }
  return el;
}

let restoreDom: (() => void) | null = null;
afterEach(() => {
  if (restoreDom !== null) {
    restoreDom();
    restoreDom = null;
  }
});

describe('[e3c8-7][P1] ExploreScene stops SFX & resets bossStageDirector on floor descent and early outro dismiss', () => {
  it('invokes stopAllSfx on floor_descended and resets bossStageDirector + stops SFX on early battleOutroRemainingSec dismissal', () => {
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
        location: { search: '', href: 'http://127.0.0.1:16791/' },
        innerWidth: 1280,
        innerHeight: 720,
        devicePixelRatio: 1,
        addEventListener: () => {},
        removeEventListener: () => {},
        setTimeout: () => 1,
        clearTimeout: () => {},
        matchMedia: () => ({
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
        localStorage: fakeStorage,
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
        if (desc === undefined) Reflect.deleteProperty(globalThis, k);
        else Object.defineProperty(globalThis, k, desc);
      }
    };

    const scene = new ExploreScene({
      uiContainer: host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      audio: NightcodexAudio;
      bossStageDirector: { reset(): void; triggerChargeInterrupt(p: unknown): void; isActive(): boolean };
      battleOutroRemainingSec: number;
      runState: RunState;
      dispatch(input: Input): void;
      updatePresentationState(input: Input, prev: RunState, next: RunState, prevBattle?: null): void;
    };
    scene.create();
    try {
      const stopSpy = vi.spyOn(scene.audio, 'stopAllSfx');
      const bossResetSpy = vi.spyOn(scene.bossStageDirector, 'reset');

      // 1. Floor descent stops lingering SFX cleanly
      const prevFloor = createRun(20261208, { starterParty: [{ speciesId: 'echo_eave' }], content: CONTENT_PACK });
      const nextFloor: RunState = {
        ...prevFloor,
        floor: prevFloor.floor + 1,
        tick: prevFloor.tick + 1,
        lastEvents: [{ type: 'floor_descended', floor: prevFloor.floor + 1, isBossFloor: false }],
      };
      scene.updatePresentationState({ type: 'descend' }, prevFloor, nextFloor, null);
      expect(stopSpy).toHaveBeenCalledTimes(1);

      // 2. Early dismissal of normal (non-boss) battleOutroRemainingSec resets bossStageDirector AND stops lingering SFX
      scene.battleOutroRemainingSec = 0.5;
      bossResetSpy.mockClear();
      scene.dispatch({ type: 'wait' });
      expect(bossResetSpy).toHaveBeenCalledTimes(1);
      expect(stopSpy).toHaveBeenCalledTimes(2);

      // 3. Boss Victory outro with bossDefeatCueDelayMs === 0 (live banner already fired, pendingBossCeremonies empty):
      // early non-restart dismissal MUST preserve live victory banner & unlock-chime
      const bossScene = scene as unknown as {
        pendingBossCeremonies: Array<{ delaySec: number; action: () => void; isVictoryCeremony: boolean }>;
        scheduleBossCeremony(delayMs: number, action: () => void, opts?: { isVictoryCeremony?: boolean }): void;
        update(time: number, delta: number): void;
      };
      const bossVictoryState: RunState = {
        ...scene.runState,
        lastEvents: [
          {
            type: 'boss_defeated',
            floor: 3,
            archetypeId: 'f3_kiln',
            finalPhase: 2,
            outcome: 'defeated',
            partyHealAmount: 20,
            relicRewardGranted: false,
          } as unknown as RunState['lastEvents'][number],
        ],
      };
      scene.runState = bossVictoryState;
      bossScene.scheduleBossCeremony(
        0,
        () => {
          scene.bossStageDirector.triggerChargeInterrupt({
            bossName: '窑火镇守',
            viewportWidth: VIEWPORT.width,
            viewportHeight: VIEWPORT.height,
          });
        },
        { isVictoryCeremony: true },
      );
      expect(bossScene.pendingBossCeremonies.length).toBe(0);
      scene.battleOutroRemainingSec = 0.74;
      bossResetSpy.mockClear();
      stopSpy.mockClear();
      scene.dispatch({ type: 'wait' });
      expect(
        bossResetSpy,
        'Sync Boss Victory outro (delay=0) must NOT reset live bossStageDirector on early non-restart dispatch',
      ).not.toHaveBeenCalled();
      expect(
        stopSpy,
        'Sync Boss Victory outro (delay=0) must NOT clip unlock-chime on early non-restart dispatch',
      ).not.toHaveBeenCalled();

      // 4. Delayed multi-beat Boss Victory outro AFTER update() fires the ceremony (0.42s remaining, queue now empty):
      // early non-restart dismissal MUST still preserve live victory banner & unlock-chime
      scene.runState = bossVictoryState;
      let firedDelayed = false;
      bossScene.scheduleBossCeremony(
        200,
        () => {
          firedDelayed = true;
        },
        { isVictoryCeremony: true },
      );
      expect(bossScene.pendingBossCeremonies.length).toBe(1);
      scene.battleOutroRemainingSec = 0.62;
      for (let frame = 1; frame <= 5; frame += 1) {
        bossScene.update(frame * 50, 50);
      }
      expect(firedDelayed).toBe(true);
      expect(bossScene.pendingBossCeremonies.length).toBe(0);
      expect(scene.battleOutroRemainingSec).toBeGreaterThan(0);
      bossResetSpy.mockClear();
      stopSpy.mockClear();
      scene.dispatch({ type: 'wait' });
      expect(
        bossResetSpy,
        'Post-fire delayed Boss Victory outro (0.42s window) must NOT reset live bossStageDirector',
      ).not.toHaveBeenCalled();
      expect(
        stopSpy,
        'Post-fire delayed Boss Victory outro (0.42s window) must NOT clip unlock-chime',
      ).not.toHaveBeenCalled();

      // 5. Explicit restart during Boss Victory outro MUST still reset bossStageDirector & stopAllSfx
      scene.runState = bossVictoryState;
      scene.battleOutroRemainingSec = 0.5;
      bossResetSpy.mockClear();
      stopSpy.mockClear();
      scene.dispatch({ type: 'restart' });
      expect(bossResetSpy).toHaveBeenCalled();
      expect(stopSpy).toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });
});

describe('[R64-Main-1/2][P2] Extreme ultra-low sampleRate Nyquist cap & prototype-key playCue safety', () => {
  it('never exceeds sampleRate * 0.45 even on degenerate ultra-low sampleRate (0 < sr < 40 & sr = 0.0001) and rejects prototype-key cues without throwing', () => {
    for (const ultraLowSr of [20, 0.0001] as const) {
      const cap = ultraLowSr * 0.45;
      const mock = createStrictAudioCtx(ultraLowSr, 1.0);
      const buf = mock.ctx.createBuffer(1, 64, Math.max(1, Math.round(ultraLowSr)));
      const sources: AudioScheduledSourceNode[] = [];
      const nodes: AudioNode[] = [];
      buildElementalCombatVoice({
        ctx: mock.ctx,
        dest: mock.ctx.createGain(),
        startTimeSec: 1.0,
        params: { element: 'metal', tier: 'ultimate', relation: 'advantage', isCrit: true },
        gainScale: 1.0,
        pitchDetuneRatio: 1.0,
        reducedStimulus: false,
        whiteNoiseBuffer: buf,
        pinkNoiseBuffer: buf,
        rng: () => 0.5,
        sources,
        nodes,
      });
      for (const osc of mock.oscillators) {
        for (const w of osc.frequency.writes) {
          expect(w.value).toBeGreaterThan(0);
          expect(w.value).toBeLessThanOrEqual(cap + 1e-12);
        }
      }
      for (const f of mock.filters) {
        for (const w of f.frequency.writes) {
          expect(w.value).toBeGreaterThan(0);
          expect(w.value).toBeLessThanOrEqual(cap + 1e-12);
        }
      }

      const audio = new NightcodexAudio({ createContext: () => mock.ctx });
      expect(audio.unlock()).toBe(true);
      const filterStartIdx = mock.filters.length;
      expect(audio.playCue('hit-heavy', { element: 'fire' })).toBe(true);
      expect(audio.playCue('weakness-add', { element: 'metal' })).toBe(true);
      expect(audio.playCue('boss-gong')).toBe(true);
      const rampedFilterWrites = mock.filters
        .slice(filterStartIdx)
        .flatMap((f) => f.frequency.writes)
        .filter((w) => w.kind === 'exp');
      expect(rampedFilterWrites.length).toBeGreaterThan(0);
      for (const f of mock.filters) {
        for (const w of f.frequency.writes) {
          expect(w.value).toBeGreaterThan(0);
          expect(w.value).toBeLessThanOrEqual(cap + 1e-12);
        }
      }
      // Prototype-key cues ('toString', 'constructor', '__proto__', 'valueOf') must safely return false without throwing
      for (const badCue of ['toString', 'constructor', '__proto__', 'valueOf'] as const) {
        expect(() => audio.playCue(badCue as unknown as 'hit-light')).not.toThrow();
        expect(audio.playCue(badCue as unknown as 'hit-light')).toBe(false);
      }
      audio.dispose();
    }
  });
});

describe('[e3c8-5 R2] Cross-cue push into [-0.25, -0.12), dual paired entries, and staggered 3-hero 0.72x headroom', () => {
  it('enforces >= 240ms separation when cross-cue stagger pushes unlock-chime into [-0.25, -0.12) of bind-success and across dual paired entries', () => {
    const mock = createStrictAudioCtx(48000, 2.0);
    const audio = new NightcodexAudio({ createContext: () => mock.ctx });
    expect(audio.unlock()).toBe(true);

    // 1. bind-success at 2.44; clutter at 2.16..2.248 pushes unlock-chime (req 2.16, deltaReqSched=-0.28) into [-0.25, -0.12)
    const beforeBind = mock.oscillators.length;
    expect(audio.playCue('bind-success', { delaySec: 0.44, element: 'water' })).toBe(true);
    const bindStart = Math.min(...mock.oscillators.slice(beforeBind).flatMap((o) => o.starts));

    audio.playCue('shield-break', { delaySec: 0.16 });
    audio.playCue('unit-defeat', { delaySec: 0.16 });
    audio.playCue('weakness-add', { delaySec: 0.16, element: 'metal' });
    audio.playCue('unit-swap', { delaySec: 0.16, element: 'wood' });
    audio.playCue('hit-heavy', { delaySec: 0.16, element: 'fire' });

    const beforeUnlock = mock.oscillators.length;
    expect(audio.playCue('unlock-chime', { delaySec: 0.16 })).toBe(true);
    const unlockStart = Math.min(...mock.oscillators.slice(beforeUnlock).flatMap((o) => o.starts));
    expect(
      Math.abs(unlockStart - bindStart),
      'Cross-cue stagger pushing unlock-chime into [-0.25, -0.12) must jump clear >= 240ms of bind-success',
    ).toBeGreaterThanOrEqual(0.24);

    // 2. Dual paired bind-success entries (out-of-order: 2.44 then 2.00); unlock-chime at 2.00 must clear BOTH by >= 240ms
    mock.advance(3.0);
    const beforeBindA = mock.oscillators.length;
    expect(audio.playCue('bind-success', { delaySec: 0.44, element: 'fire' })).toBe(true);
    const bindAStart = Math.min(...mock.oscillators.slice(beforeBindA).flatMap((o) => o.starts));

    const beforeBindB = mock.oscillators.length;
    expect(audio.playCue('bind-success', { delaySec: 0.0, element: 'earth' })).toBe(true);
    const bindBStart = Math.min(...mock.oscillators.slice(beforeBindB).flatMap((o) => o.starts));

    const beforeDualUnlock = mock.oscillators.length;
    expect(audio.playCue('unlock-chime', { delaySec: 0.0 })).toBe(true);
    const dualUnlockStart = Math.min(
      ...mock.oscillators.slice(beforeDualUnlock).flatMap((o) => o.starts),
    );
    expect(Math.abs(dualUnlockStart - bindAStart)).toBeGreaterThanOrEqual(0.24);
    expect(Math.abs(dualUnlockStart - bindBStart)).toBeGreaterThanOrEqual(0.24);

    audio.dispose();
  });

  it('applies the extra 0.72x 3+ hero trim even when unlock-chime or bind-success is pair-staggered +0.26s', () => {
    const mock = createStrictAudioCtx(48000, 2.0);
    const audio = new NightcodexAudio({ createContext: () => mock.ctx });
    expect(audio.unlock()).toBe(true);

    // Baseline: 2 non-hero combat accents + level-up (should NOT get 0.72x hero trim)
    audio.playCue('hit-heavy', { delaySec: 0.44, element: 'fire' });
    audio.playCue('shield-break', { delaySec: 0.44 });
    const beforeNonHeroLvl = mock.gains.length;
    expect(audio.playLevelUpCue(0.44)).toBe(true);
    const nonHeroLvlPeak = Math.max(
      ...mock.gains.slice(beforeNonHeroLvl).flatMap((g) => g.gain.writes.map((w) => w.value)),
    );

    // 3-hero: bind-success + boss-gong + level-up must be strictly trimmed (~0.72x) relative to 2 non-hero accents
    mock.advance(3.0);
    audio.playCue('bind-success', { delaySec: 0.44, element: 'fire' });
    audio.playCue('boss-gong', { delaySec: 0.44 });
    const beforeHeroLvl = mock.gains.length;
    expect(audio.playLevelUpCue(0.44)).toBe(true);
    const heroLvlPeak = Math.max(
      ...mock.gains.slice(beforeHeroLvl).flatMap((g) => g.gain.writes.map((w) => w.value)),
    );
    expect(heroLvlPeak).toBeLessThan(nonHeroLvlPeak * 0.78);

    // Baseline 2-hero: bind-success + unlock-chime (pair-staggered +0.26s, NO 0.72x)
    mock.advance(3.0);
    audio.playCue('bind-success', { delaySec: 0.44, element: 'water' });
    const beforeTwoHeroUnlock = mock.gains.length;
    expect(audio.playCue('unlock-chime', { delaySec: 0.44 })).toBe(true);
    const twoHeroUnlockPeak = Math.max(
      ...mock.gains.slice(beforeTwoHeroUnlock).flatMap((g) => g.gain.writes.map((w) => w.value)),
    );

    // 3-hero ending in pair-staggered unlock-chime: bind-success + level-up + unlock-chime
    mock.advance(3.0);
    audio.playCue('bind-success', { delaySec: 0.44, element: 'water' });
    audio.playLevelUpCue(0.44);
    const beforeThreeHeroUnlock = mock.gains.length;
    expect(audio.playCue('unlock-chime', { delaySec: 0.44 })).toBe(true);
    const threeHeroUnlockPeak = Math.max(
      ...mock.gains.slice(beforeThreeHeroUnlock).flatMap((g) => g.gain.writes.map((w) => w.value)),
    );
    expect(
      threeHeroUnlockPeak,
      'Boss Pact + Level-Up + staggered unlock-chime must still receive 0.72x 3-hero headroom trim',
    ).toBeLessThan(twoHeroUnlockPeak * 0.78);

    // Baseline 2-hero reverse: unlock-chime + bind-success (pair-staggered +0.26s, NO 0.72x)
    mock.advance(3.0);
    audio.playCue('unlock-chime', { delaySec: 0.44 });
    const beforeTwoHeroBind = mock.gains.length;
    expect(audio.playCue('bind-success', { delaySec: 0.44, element: 'earth' })).toBe(true);
    const twoHeroBindPeak = Math.max(
      ...mock.gains.slice(beforeTwoHeroBind).flatMap((g) => g.gain.writes.map((w) => w.value)),
    );

    // 3-hero reverse ending in pair-staggered bind-success: unlock-chime + boss-gong + bind-success
    mock.advance(3.0);
    audio.playCue('unlock-chime', { delaySec: 0.44 });
    audio.playCue('boss-gong', { delaySec: 0.44 });
    const beforeThreeHeroBind = mock.gains.length;
    expect(audio.playCue('bind-success', { delaySec: 0.44, element: 'earth' })).toBe(true);
    const threeHeroBindPeak = Math.max(
      ...mock.gains.slice(beforeThreeHeroBind).flatMap((g) => g.gain.writes.map((w) => w.value)),
    );
    expect(
      threeHeroBindPeak,
      'Reverse unlock-chime + boss-gong + staggered bind-success must still receive 0.72x 3-hero headroom trim',
    ).toBeLessThan(twoHeroBindPeak * 0.78);

    audio.dispose();
  });
});
