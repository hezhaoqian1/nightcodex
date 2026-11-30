import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NightcodexAudio, PENTATONIC_D_HZ } from '../src/audio/synth';
import { findForbiddenTerm } from '../src/data/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { SettlementView } from '../src/ui/viewModel';

// =============================================================================
// Minimal WebAudio Mock for 'card-flip' and 'unlock-chime' Verification
// =============================================================================

interface RecordedParamPoint {
  readonly kind: 'set' | 'linear' | 'exp' | 'cancelHold' | 'cancel';
  readonly value: number | null;
  readonly time: number;
}

class StubAudioParam {
  public value: number;
  public readonly events: RecordedParamPoint[] = [];

  constructor(defaultValue: number) {
    this.value = defaultValue;
  }

  public setValueAtTime(val: number, time: number): this {
    this.value = val;
    this.events.push({ kind: 'set', value: val, time });
    return this;
  }

  public linearRampToValueAtTime(val: number, time: number): this {
    this.value = val;
    this.events.push({ kind: 'linear', value: val, time });
    return this;
  }

  public exponentialRampToValueAtTime(val: number, time: number): this {
    if (!Number.isFinite(val) || val <= 0) {
      throw new RangeError(`Invalid exponential ramp target: ${val}`);
    }
    this.value = val;
    this.events.push({ kind: 'exp', value: val, time });
    return this;
  }

  public cancelAndHoldAtTime(time: number): this {
    this.events.push({ kind: 'cancelHold', value: null, time });
    return this;
  }

  public cancelScheduledValues(time: number): this {
    this.events.push({ kind: 'cancel', value: null, time });
    return this;
  }
}

class StubAudioNode {
  public readonly kind: string;
  public readonly connections = new Set<unknown>();
  public readonly connectionHistory: unknown[] = [];
  public disconnectCount = 0;

  constructor(kind: string) {
    this.kind = kind;
  }

  public connect<T>(dest: T): T {
    this.connections.add(dest);
    this.connectionHistory.push(dest);
    return dest;
  }

  public disconnect(): void {
    this.disconnectCount += 1;
    this.connections.clear();
  }
}

class StubGainNode extends StubAudioNode {
  public readonly gain = new StubAudioParam(1);
  constructor() {
    super('gain');
  }
}

class StubCompressorNode extends StubAudioNode {
  public readonly threshold = new StubAudioParam(-24);
  public readonly knee = new StubAudioParam(30);
  public readonly ratio = new StubAudioParam(12);
  public readonly attack = new StubAudioParam(0.003);
  public readonly release = new StubAudioParam(0.25);
  constructor() {
    super('compressor');
  }
}

class StubFilterNode extends StubAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency = new StubAudioParam(350);
  public readonly Q = new StubAudioParam(1);
  constructor() {
    super('biquadFilter');
  }
}

class StubOscillatorNode extends StubAudioNode {
  public type: OscillatorType = 'sine';
  public readonly frequency = new StubAudioParam(440);
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public startTime: number | null = null;
  public stopTime: number | null = null;

  constructor() {
    super('oscillator');
  }

  public start(when = 0): void {
    this.startTime = when;
  }

  public stop(when = 0): void {
    this.stopTime = when;
  }

  public triggerEnded(): void {
    this.onended?.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
  }
}

class StubBufferSourceNode extends StubAudioNode {
  public buffer: { duration: number } | null = null;
  public loop = false;
  public onended: ((this: AudioScheduledSourceNode, ev: Event) => unknown) | null = null;
  public startTime: number | null = null;
  public startDuration: number | undefined;

  constructor() {
    super('bufferSource');
  }

  public start(when = 0, _offset = 0, duration?: number): void {
    this.startTime = when;
    this.startDuration = duration;
  }

  public stop(): void {}

  public triggerEnded(): void {
    this.onended?.call(this as unknown as AudioScheduledSourceNode, new Event('ended'));
  }
}

class StubAudioContext {
  public state: AudioContextState = 'running';
  public currentTime = 2.0;
  public readonly sampleRate = 44100;
  public readonly destination = new StubAudioNode('destination');
  public readonly gains: StubGainNode[] = [];
  public readonly filters: StubFilterNode[] = [];
  public readonly oscillators: StubOscillatorNode[] = [];
  public readonly bufferSources: StubBufferSourceNode[] = [];
  public readonly allNodes: StubAudioNode[] = [];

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

  public createGain(): StubGainNode {
    const g = new StubGainNode();
    this.gains.push(g);
    this.allNodes.push(g);
    return g;
  }

  public createDynamicsCompressor(): StubCompressorNode {
    const c = new StubCompressorNode();
    this.allNodes.push(c);
    return c;
  }

  public createBiquadFilter(): StubFilterNode {
    const f = new StubFilterNode();
    this.filters.push(f);
    this.allNodes.push(f);
    return f;
  }

  public createOscillator(): StubOscillatorNode {
    const o = new StubOscillatorNode();
    this.oscillators.push(o);
    this.allNodes.push(o);
    return o;
  }

  public createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
    const data = Array.from({ length: channels }, () => new Float32Array(length));
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: (idx: number) => data[idx]!,
    } as unknown as AudioBuffer;
  }

  public createBufferSource(): StubBufferSourceNode {
    const s = new StubBufferSourceNode();
    this.bufferSources.push(s);
    this.allNodes.push(s);
    return s;
  }
}

// =============================================================================
// Fake DOM Harness for Settlement Overlay Tests
// =============================================================================

interface ListenerRecord {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public parentNode: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly listeners: ListenerRecord[] = [];
  public focusCalls = 0;
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) {
        this.classList.toggle(token, true);
      }
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) {
        this.classList.toggle(token, false);
      }
    },
    toggle: (token: string, force?: boolean): boolean => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const next = force === undefined ? !has : force;
      if (next && !has) {
        list.push(token);
      } else if (!next && has) {
        list.splice(list.indexOf(token), 1);
      }
      this.className = list.join(' ');
      return next;
    },
    contains: (token: string): boolean =>
      this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._text;
    }
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._text = value;
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) {
        this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    const idx = this.listeners.findIndex(
      (entry) =>
        entry.type === type &&
        entry.listener === listener &&
        entry.capture === Boolean(capture),
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public dispatch(type: string, event: Record<string, unknown> = {}): void {
    for (const entry of [...this.listeners]) {
      if (entry.type === type) {
        entry.listener({ target: this, ...event });
      }
    }
  }

  public focus(): void {
    this.focusCalls += 1;
    const doc = (globalThis as { document?: { activeElement: unknown } }).document;
    if (doc) {
      doc.activeElement = this;
    }
  }

  public blur(): void {}

  public getContext(): null {
    return null;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') {
        return cur;
      }
      if (selector === '[hidden]' && cur.hidden) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (el: FakeElement): void => {
      if (selector === '[role="dialog"]' && el.getAttribute('role') === 'dialog') {
        out.push(el);
      }
      for (const child of el.children) {
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) {
        out.push(node);
      }
      for (const child of node.children) {
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }
}

const DOM_GLOBALS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface FakeDomEnv {
  readonly host: FakeElement;
  readonly doc: { activeElement: FakeElement | null; createElement: (tag: string) => FakeElement };
  readonly windowListeners: ListenerRecord[];
  readonly dispatchWindowTab: (shiftKey?: boolean) => { readonly defaultPrevented: boolean };
  readonly restore: () => void;
}

function installFakeDom(): FakeDomEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const windowListeners: ListenerRecord[] = [];
  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(
      type: string,
      listener: (event: unknown) => void,
      capture = false,
    ): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(
      type: string,
      listener: (event: unknown) => void,
      capture = false,
    ): void {
      const idx = windowListeners.findIndex(
        (entry) =>
          entry.type === type &&
          entry.listener === listener &&
          entry.capture === Boolean(capture),
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  const host = new FakeElement('div');
  return {
    host,
    doc,
    windowListeners,
    dispatchWindowTab(shiftKey = false) {
      let defaultPrevented = false;
      const ev = {
        key: 'Tab',
        shiftKey,
        preventDefault: () => {
          defaultPrevented = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(ev);
        }
      }
      return { defaultPrevented };
    },
    restore() {
      for (const key of DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

function makeRichSettlement(overrides?: Partial<SettlementView>): SettlementView {
  return {
    outcome: 'victory',
    floorReached: 5,
    maxFloor: 5,
    turnsElapsed: 84,
    battlesWon: 7,
    pactsSucceeded: 3,
    pactsAttempted: 4,
    relicsCollected: 3,
    codexBoundCount: 6,
    previousCodexBoundCount: 3,
    codexTotalSpecies: 48,
    nextRunBonusPct: 1.3,
    nextRunBonusLabel: '+1.3%',
    runBonusDeltaLabel: '+0.6%',
    newlyBoundSpecies: ['檐鸣兽', '苔蚀兽', '烛烬兽'],
    newlyBoundBeasts: [
      { speciesId: 'echo_eave', name: '檐鸣兽', clan: 'echo', element: 'metal' },
      { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' },
      { speciesId: 'ember_candle', name: '烛烬兽', clan: 'ember', element: 'fire' },
    ],
    ...overrides,
  };
}

let activeDom: FakeDomEnv | null = null;

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
  vi.useRealTimers();
});

// =============================================================================
// 1. NightcodexAudio: 'card-flip' & 'unlock-chime' ("叮")
// =============================================================================

describe('R28 Procedural WebAudio: card-flip & unlock-chime ("叮")', () => {
  it('synthesizes crisp tactile card-flip (noise unseal click + D4/A4 resonance ~110ms) with clean onended cleanup', () => {
    const ctx = new StubAudioContext();
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const baseOscs = ctx.oscillators.length;
    const baseBufs = ctx.bufferSources.length;
    const baseNodes = ctx.allNodes.length;

    expect(audio.playCue('card-flip')).toBe(true);

    const oscs = ctx.oscillators.slice(baseOscs);
    const bufs = ctx.bufferSources.slice(baseBufs);
    const nodes = ctx.allNodes.slice(baseNodes);

    expect(bufs.length).toBeGreaterThanOrEqual(1);
    expect(oscs).toHaveLength(2);
    expect(oscs.map((o) => o.frequency.value)).toEqual([
      PENTATONIC_D_HZ.D4,
      PENTATONIC_D_HZ.A4,
    ]);

    for (const osc of oscs) {
      expect(osc.type).toBe('sine');
      expect(osc.startTime).not.toBeNull();
      expect(osc.stopTime).not.toBeNull();
      const duration = (osc.stopTime ?? 0) - (osc.startTime ?? 0);
      expect(duration).toBeGreaterThanOrEqual(0.08);
      expect(duration).toBeLessThanOrEqual(0.14);
    }

    // Back-to-back calls are never throttled
    expect(audio.playCue('card-flip')).toBe(true);

    // Trigger onended for first voice and confirm leak-free node disconnect
    for (const src of [...oscs, ...bufs]) {
      src.triggerEnded();
    }
    for (const node of nodes) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.connections.size).toBe(0);
    }

    audio.dispose();
  });

  it('synthesizes crystalline D-minor pentatonic unlock-chime ("叮": D5 587.33Hz + A5 880Hz + D6 1174.66Hz, ~720ms decay, filtered, zero clipping)', () => {
    const ctx = new StubAudioContext();
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    const baseOscs = ctx.oscillators.length;
    const baseFilters = ctx.filters.length;
    const baseGains = ctx.gains.length;
    const baseBufs = ctx.bufferSources.length;
    const baseNodes = ctx.allNodes.length;

    expect(audio.playCue('unlock-chime')).toBe(true);

    const oscs = ctx.oscillators.slice(baseOscs);
    const filters = ctx.filters.slice(baseFilters);
    const gains = ctx.gains.slice(baseGains);
    const bufs = ctx.bufferSources.slice(baseBufs);
    const nodes = ctx.allNodes.slice(baseNodes);

    // Exact D5 (587.33Hz) + A5 (880.00Hz) + D6 (1174.66Hz) harmonics
    expect(oscs).toHaveLength(3);
    const freqs = oscs.map((o) => o.frequency.value);
    expect(freqs[0]).toBeCloseTo(587.33, 2);
    expect(freqs[1]).toBeCloseTo(880.0, 2);
    expect(freqs[2]).toBeCloseTo(1174.66, 2);

    // Fundamental D5 exponential decay ~720ms
    const d5Osc = oscs[0]!;
    const d5Duration = (d5Osc.stopTime ?? 0) - (d5Osc.startTime ?? 0);
    expect(d5Duration).toBeGreaterThanOrEqual(0.7);
    expect(d5Duration).toBeLessThanOrEqual(0.76);

    // Filtered through lowpass to stay warm & crystalline without harshness
    expect(filters.some((f) => f.type === 'lowpass')).toBe(true);

    // Peak gain sum strictly bounded (< 0.5, zero clipping)
    const peakSum = gains.reduce((sum, g) => {
      const peak = Math.max(0, ...g.gain.events.map((e) => e.value ?? 0));
      return sum + peak;
    }, 0);
    expect(peakSum).toBeGreaterThan(0.2);
    expect(peakSum).toBeLessThan(0.5);

    // Leak-free cleanup on onended
    for (const src of [...oscs, ...bufs]) {
      src.triggerEnded();
    }
    for (const node of nodes) {
      expect(node.disconnectCount).toBeGreaterThanOrEqual(1);
      expect(node.connections.size).toBe(0);
    }

    audio.dispose();
  });

  it('respects mute/dispose and safely no-ops without AudioContext in headless Node/Vitest', () => {
    // 1. Headless without AudioContext
    const headless = new NightcodexAudio({ createContext: () => null });
    expect(headless.unlock()).toBe(false);
    expect(() => headless.playCue('card-flip')).not.toThrow();
    expect(() => headless.playCue('unlock-chime')).not.toThrow();
    expect(headless.playCue('card-flip')).toBe(false);
    expect(headless.playCue('unlock-chime')).toBe(false);
    headless.dispose();

    const defaultHeadless = new NightcodexAudio();
    expect(defaultHeadless.unlock()).toBe(false);
    expect(defaultHeadless.playCue('card-flip')).toBe(false);
    expect(defaultHeadless.playCue('unlock-chime')).toBe(false);
    defaultHeadless.dispose();

    // 2. Mute & dispose gating
    const ctx = new StubAudioContext();
    const audio = new NightcodexAudio({ createContext: () => ctx.asAudioContext() });
    expect(audio.unlock()).toBe(true);

    audio.setMuted(true);
    const nodesWhileMuted = ctx.allNodes.length;
    expect(audio.playCue('card-flip')).toBe(false);
    expect(audio.playCue('unlock-chime')).toBe(false);
    expect(ctx.allNodes.length).toBe(nodesWhileMuted);

    audio.setMuted(false);
    expect(audio.playCue('unlock-chime')).toBe(true);
    expect(ctx.allNodes.length).toBeGreaterThan(nodesWhileMuted);

    audio.dispose();
    const nodesAfterDispose = ctx.allNodes.length;
    expect(audio.playCue('card-flip')).toBe(false);
    expect(audio.playCue('unlock-chime')).toBe(false);
    expect(ctx.allNodes.length).toBe(nodesAfterDispose);
  });
});

// =============================================================================
// 2. Settlement Overlay: One-by-One Flip Reveal, "叮" Banner & Base Camp CTA
// =============================================================================

describe('R28 Settlement Overlay: Staggered Card Flip, "叮" Banner & Return-to-Base-Camp CTA', () => {
  it('flips newly bound cards one-by-one in exact index order (160ms + i*260ms) then triggers "--ding" banner + onUnlockHighlight', () => {
    vi.useFakeTimers();
    activeDom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;

    const revealedEvents: Array<{ index: number; speciesId: string }> = [];
    const unlockHighlights: number[] = [];

    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onCardReveal: (index, speciesId) => revealedEvents.push({ index, speciesId }),
      onUnlockHighlight: (count) => unlockHighlights.push(count),
    });

    overlay.update(makeRichSettlement(), codex, false, { reducedMotion: false });

    const chips = activeDom.host.findAllByClass('nc-settlement-beast-chip');
    const banner = activeDom.host.findByClass('nc-settlement-unlock-banner');
    expect(chips).toHaveLength(3);
    expect(banner).not.toBeNull();
    expect(banner?.hidden).toBe(false);
    expect(banner?.textContent).toContain('+3 种');
    expect(banner?.textContent).toContain('据点');

    // t = 0ms: all cards sealed, banner pending (no --ding yet)
    for (const chip of chips) {
      expect(chip.classList.contains('nc-settlement-beast-chip--sealed')).toBe(true);
      expect(chip.classList.contains('nc-settlement-beast-chip--revealed')).toBe(false);
      expect(chip.getAttribute('data-revealed')).toBe('false');
    }
    expect(banner?.classList.contains('nc-settlement-unlock-banner--ding')).toBe(false);
    expect(banner?.getAttribute('data-ding')).toBe('false');
    expect(revealedEvents).toEqual([]);
    expect(unlockHighlights).toEqual([]);

    // t = 159ms: still sealed
    vi.advanceTimersByTime(159);
    expect(revealedEvents).toEqual([]);
    expect(chips[0]?.classList.contains('nc-settlement-beast-chip--sealed')).toBe(true);

    // t = 160ms: Card 0 unseals
    vi.advanceTimersByTime(1);
    expect(chips[0]?.classList.contains('nc-settlement-beast-chip--sealed')).toBe(false);
    expect(chips[0]?.classList.contains('nc-settlement-beast-chip--revealed')).toBe(true);
    expect(chips[0]?.getAttribute('data-revealed')).toBe('true');
    expect(chips[1]?.classList.contains('nc-settlement-beast-chip--sealed')).toBe(true);
    expect(chips[2]?.classList.contains('nc-settlement-beast-chip--sealed')).toBe(true);
    expect(revealedEvents).toEqual([{ index: 0, speciesId: 'echo_eave' }]);

    // t = 420ms (+260ms): Card 1 unseals
    vi.advanceTimersByTime(260);
    expect(chips[1]?.classList.contains('nc-settlement-beast-chip--revealed')).toBe(true);
    expect(chips[1]?.getAttribute('data-revealed')).toBe('true');
    expect(chips[2]?.classList.contains('nc-settlement-beast-chip--sealed')).toBe(true);
    expect(revealedEvents).toEqual([
      { index: 0, speciesId: 'echo_eave' },
      { index: 1, speciesId: 'corrode_moss' },
    ]);

    // t = 680ms (+260ms): Card 2 unseals; banner still waiting for +180ms post-step beat
    vi.advanceTimersByTime(260);
    expect(chips[2]?.classList.contains('nc-settlement-beast-chip--revealed')).toBe(true);
    expect(chips[2]?.getAttribute('data-revealed')).toBe('true');
    expect(revealedEvents).toEqual([
      { index: 0, speciesId: 'echo_eave' },
      { index: 1, speciesId: 'corrode_moss' },
      { index: 2, speciesId: 'ember_candle' },
    ]);
    expect(banner?.classList.contains('nc-settlement-unlock-banner--ding')).toBe(false);
    expect(unlockHighlights).toEqual([]);

    // t = 1119ms (160 + 3*260 + 180 - 1 = 1119ms): still pre-ding
    vi.advanceTimersByTime(439);
    expect(banner?.classList.contains('nc-settlement-unlock-banner--ding')).toBe(false);
    expect(unlockHighlights).toEqual([]);

    // t = 1120ms: "叮" unlock highlight fires!
    vi.advanceTimersByTime(1);
    expect(banner?.classList.contains('nc-settlement-unlock-banner--ding')).toBe(true);
    expect(banner?.getAttribute('data-ding')).toBe('true');
    expect(unlockHighlights).toEqual([3]);
    expect(vi.getTimerCount()).toBe(0);

    // Resonance-delta-only settlement (0 new beasts, non-empty runBonusDeltaLabel)
    overlay.update(null, codex, false);
    unlockHighlights.length = 0;
    overlay.update(
      makeRichSettlement({
        newlyBoundSpecies: [],
        newlyBoundBeasts: [],
        runBonusDeltaLabel: '+0.4%',
      }),
      codex,
      false,
      { reducedMotion: false },
    );
    expect(banner?.hidden).toBe(false);
    expect(banner?.textContent).toContain('+0.4%');
    expect(banner?.classList.contains('nc-settlement-unlock-banner--ding')).toBe(false);
    vi.advanceTimersByTime(340); // 160 + 0*260 + 180
    expect(banner?.classList.contains('nc-settlement-unlock-banner--ding')).toBe(true);
    expect(unlockHighlights).toEqual([1]);

    // Zero newly bound beasts + no delta keeps unlock banner hidden
    overlay.update(null, codex, false);
    unlockHighlights.length = 0;
    overlay.update(
      makeRichSettlement({
        newlyBoundSpecies: [],
        newlyBoundBeasts: [],
        runBonusDeltaLabel: null,
      }),
      codex,
      false,
      { reducedMotion: false },
    );
    expect(banner?.hidden).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(unlockHighlights).toEqual([]);

    overlay.destroy();
  });

  it('immediately reveals all cards and unlock banner with zero pending timers in reducedMotion and isPreview modes', () => {
    vi.useFakeTimers();
    activeDom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;

    // 1. reducedMotion: true (live mode)
    const reducedReveals: Array<{ index: number; speciesId: string }> = [];
    const reducedUnlocks: number[] = [];
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onCardReveal: (index, speciesId) => reducedReveals.push({ index, speciesId }),
      onUnlockHighlight: (count) => reducedUnlocks.push(count),
    });

    overlay.update(makeRichSettlement(), codex, false, { reducedMotion: true });
    expect(vi.getTimerCount()).toBe(0);

    const chips = activeDom.host.findAllByClass('nc-settlement-beast-chip');
    expect(chips).toHaveLength(3);
    for (const chip of chips) {
      expect(chip.classList.contains('nc-settlement-beast-chip--revealed')).toBe(true);
      expect(chip.classList.contains('nc-settlement-beast-chip--sealed')).toBe(false);
      expect(chip.getAttribute('data-revealed')).toBe('true');
    }
    const banner = activeDom.host.findByClass('nc-settlement-unlock-banner');
    expect(banner?.hidden).toBe(false);
    expect(banner?.classList.contains('nc-settlement-unlock-banner--ding')).toBe(true);
    expect(reducedReveals).toEqual([
      { index: 0, speciesId: 'echo_eave' },
      { index: 1, speciesId: 'corrode_moss' },
      { index: 2, speciesId: 'ember_candle' },
    ]);
    expect(reducedUnlocks).toEqual([3]);

    // Unrelated presentation update on the same run while open must NOT re-trigger onCardReveal or onUnlockHighlight
    overlay.update(
      makeRichSettlement({ nextTargetHint: '第 2 层追寻未录夜兽' }),
      codex,
      false,
      { reducedMotion: true },
    );
    expect(reducedReveals).toHaveLength(3);
    expect(reducedUnlocks).toEqual([3]);
    expect(vi.getTimerCount()).toBe(0);

    // 2. isPreview: true (even with reducedMotion: false)
    overlay.update(null, codex, false);
    reducedReveals.length = 0;
    reducedUnlocks.length = 0;
    overlay.update(makeRichSettlement(), codex, true, { reducedMotion: false });
    expect(vi.getTimerCount()).toBe(0);
    const previewChips = activeDom.host.findAllByClass('nc-settlement-beast-chip');
    expect(previewChips.every((c) => c.classList.contains('nc-settlement-beast-chip--revealed'))).toBe(true);
    expect(banner?.classList.contains('nc-settlement-unlock-banner--ding')).toBe(true);
    expect(reducedReveals).toHaveLength(3);
    expect(reducedUnlocks).toEqual([3]);

    overlay.destroy();
  });

  it('cancels every pending reveal timer on close (update(null)) and destroy() with zero post-unmount callbacks', () => {
    vi.useFakeTimers();
    activeDom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;

    const onCardReveal = vi.fn();
    const onUnlockHighlight = vi.fn();
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onCardReveal,
      onUnlockHighlight,
    });

    // Open in full-motion -> 3 card timers + 1 banner timer = 4 pending timers
    overlay.update(makeRichSettlement(), codex, false, { reducedMotion: false });
    expect(vi.getTimerCount()).toBe(4);

    // Let Card 0 reveal at 160ms, then close before Cards 1, 2, or banner fire
    vi.advanceTimersByTime(160);
    expect(onCardReveal).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(3);

    overlay.update(null, codex, false);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5000);
    expect(onCardReveal).toHaveBeenCalledTimes(1);
    expect(onUnlockHighlight).toHaveBeenCalledTimes(0);

    // Reopen and destroy mid-animation -> zero timers remain and zero callbacks fire afterwards
    onCardReveal.mockClear();
    onUnlockHighlight.mockClear();
    overlay.update(makeRichSettlement(), codex, false, { reducedMotion: false });
    expect(vi.getTimerCount()).toBe(4);
    vi.advanceTimersByTime(100);
    overlay.destroy();
    expect(vi.getTimerCount()).toBe(0);

    vi.advanceTimersByTime(5000);
    expect(onCardReveal).not.toHaveBeenCalled();
    expect(onUnlockHighlight).not.toHaveBeenCalled();
  });

  it('renders [B] 返回据点 · 整备选阵 as primary CTA with Tab trap when onReturnToBaseCamp is provided, and preserves legacy CTA when omitted', () => {
    activeDom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;

    // 1. With onReturnToBaseCamp provided
    const onReturnToBaseCamp = vi.fn();
    const onRestartRun = vi.fn();
    const onOpenCodex = vi.fn();

    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp,
      onRestartRun,
      onOpenCodex,
    });
    overlay.update(makeRichSettlement(), codex, false, { reducedMotion: true });

    const baseCampBtn = activeDom.host.findByClass('nc-settlement-basecamp-btn');
    const restartBtn = activeDom.host.findByClass('nc-settlement-restart-btn');
    const codexBtn = activeDom.host
      .findAll((el) => el.tagName === 'BUTTON')
      .find((b) => b.textContent.includes('翻阅兽谱'));

    expect(baseCampBtn).not.toBeNull();
    expect(baseCampBtn?.hidden).toBe(false);
    expect(baseCampBtn?.textContent).toBe('[B] 返回据点 · 整备选阵');
    expect(baseCampBtn?.classList.contains('nc-btn--active')).toBe(true);
    expect(baseCampBtn?.classList.contains('nc-settlement-cta')).toBe(true);

    expect(restartBtn).not.toBeNull();
    expect(restartBtn?.textContent).toBe('[R] 原阵快速再潜');
    expect(restartBtn?.classList.contains('nc-btn--active')).toBe(false);

    // Opening focuses baseCampBtn
    expect(activeDom.doc.activeElement).toBe(baseCampBtn);

    // Click invokes onReturnToBaseCamp
    baseCampBtn?.dispatch('click');
    expect(onReturnToBaseCamp).toHaveBeenCalledTimes(1);

    restartBtn?.dispatch('click');
    expect(onRestartRun).toHaveBeenCalledTimes(1);

    // Tab focus trap includes baseCampBtn: Shift+Tab from first (baseCampBtn) wraps to last (codexBtn)
    baseCampBtn?.focus();
    const backWrap = activeDom.dispatchWindowTab(true);
    expect(backWrap.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).toBe(codexBtn);

    // Tab from last (codexBtn) wraps back to baseCampBtn
    const fwdWrap = activeDom.dispatchWindowTab(false);
    expect(fwdWrap.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).toBe(baseCampBtn);

    overlay.destroy();

    // 2. Without onReturnToBaseCamp: legacy primary CTA preserved 100% identically
    const legacyRestart = vi.fn();
    const legacyCodex = vi.fn();
    const legacyOverlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onRestartRun: legacyRestart,
      onOpenCodex: legacyCodex,
    });
    legacyOverlay.update(makeRichSettlement(), codex, false, { reducedMotion: true });

    const hiddenBaseCamp = activeDom.host.findByClass('nc-settlement-basecamp-btn');
    const legacyCta = activeDom.host.findByClass('nc-settlement-cta');
    const legacyCodexBtn = activeDom.host
      .findAll((el) => el.tagName === 'BUTTON')
      .find((b) => b.textContent.includes('翻阅兽谱'));

    expect(hiddenBaseCamp?.hidden).toBe(true);
    expect(hiddenBaseCamp?.classList.contains('nc-settlement-cta')).toBe(false);
    expect(legacyCta?.textContent).toBe('[R] 携兽谱再潜一夜');
    expect(legacyCta?.classList.contains('nc-btn--active')).toBe(true);
    expect(activeDom.doc.activeElement).toBe(legacyCta);

    legacyCta?.dispatch('click');
    expect(legacyRestart).toHaveBeenCalledTimes(1);

    // Legacy Tab trap skips hidden baseCampBtn
    legacyCodexBtn?.focus();
    const legacyWrap = activeDom.dispatchWindowTab(false);
    expect(legacyWrap.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).toBe(legacyCta);

    legacyOverlay.destroy();
  });

  it('safely operates on minimal fake DOM elements omitting classList and blur', () => {
    vi.useFakeTimers();
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const prevWin = (globalThis as Record<string, unknown>).window;
    const makeBareEl = (tag: string): Record<string, unknown> => {
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        hidden: false,
        disabled: false,
        type: '',
        tabIndex: -1,
        width: 0,
        height: 0,
        style: {},
        children: [] as unknown[],
        setAttribute: () => {},
        appendChild: (c: unknown) => {
          (el.children as unknown[]).push(c);
          return c;
        },
        replaceChildren: () => {
          (el.children as unknown[]).length = 0;
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        remove: () => {},
        getContext: () => null,
      };
      return el;
    };

    try {
      (globalThis as Record<string, unknown>).document = { createElement: makeBareEl };
      (globalThis as Record<string, unknown>).window = { devicePixelRatio: 1 };

      const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
      const host = makeBareEl('div');
      const onCardReveal = vi.fn();
      const onUnlockHighlight = vi.fn();
      const overlay = mountSettlementOverlay(host as unknown as HTMLElement, {
        onReturnToBaseCamp: vi.fn(),
        onCardReveal,
        onUnlockHighlight,
      });

      expect(() => overlay.update(makeRichSettlement(), codex, false)).not.toThrow();
      expect(() => vi.advanceTimersByTime(1500)).not.toThrow();
      expect(onCardReveal).toHaveBeenCalledTimes(3);
      expect(onUnlockHighlight).toHaveBeenCalledWith(3);
      expect(() => overlay.destroy()).not.toThrow();
    } finally {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
    }
  });

  it('enforces zero forbidden terms and zero pure white hex across synth.ts, settlementOverlay.ts, and this test', () => {
    const targets = [
      path.resolve(__dirname, '../src/audio/synth.ts'),
      path.resolve(__dirname, '../src/ui/settlementOverlay.ts'),
      path.resolve(__dirname, './r28-settlement-reveal-and-chime.test.ts'),
    ];
    const pureWhiteHex = `#${'FF'}${'FF'}${'FF'}`;
    const pureWhiteRegex = new RegExp(pureWhiteHex, 'i');

    for (const filePath of targets) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(findForbiddenTerm(content), `${path.basename(filePath)} contains forbidden term`).toBeNull();
      expect(pureWhiteRegex.test(content), `${path.basename(filePath)} contains pure white hex`).toBe(false);
    }
  });
});
