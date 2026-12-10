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

import { CombatBurstLimiter } from '../src/audio/elementSfx';
import { CONTENT_PACK } from '../src/data/content-pack';
import { VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type Input, type RunState } from '../src/sim/index';
import type { BattleView, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM / Canvas Harness for ExploreScene (zero `any`)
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

interface BootedSceneAccess {
  create(): void;
  dispose(): void;
  update(time: number, delta: number): void;
  storedMotionChoice: 'full' | 'reduced' | null;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  battleOutroHideFoePlate: boolean;
  battleOutroNonStagedPact: boolean;
  battleOutroRemainingSec: number;
  boundOutroConvergeRemainingSec: number;
  battleOutroView: BattleView | null;
  syncMotionStimulusMode(): void;
  clearBattleOutroState(policy?: 'clear' | 'preserve' | 'flush'): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView?: BattleView | null,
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
        search: '?new=1&seed=20261222',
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
    shield: 12,
    weakness: 0,
    hostility: 0,
    charge: 0,
    maxCharge: null,
    spd: 12,
    affixes: [],
    statuses: [],
    clanTelemetry: {
      corrodeStacks: 0,
      corrodeDefShred: 0,
      corrodeEotDamage: 0,
      sealStacks: 0,
      sealSlow: 0,
      echoStacks: 0,
      pendingEcho: 0,
      emberStacks: 0,
      emberBonusPct: 0,
    },
    ...overrides,
  };
}

function makeBattleView(): BattleView {
  const ally = makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', element: 'metal' });
  const foeFront = makeUnit({
    instanceId: 'f0',
    speciesId: 'ember_candle',
    name: '残烛兽',
    clan: 'ember',
    element: 'fire',
    side: 'foe',
    row: 'front',
    isActive: true,
  });
  return {
    turn: 1,
    isBoss: false,
    allies: [ally],
    foes: [foeFront],
    activeSkills: [],
    binding: {
      targetInstanceId: 'f0',
      targetSpeciesId: 'ember_candle',
      targetName: '残烛兽',
      chancePct: 75,
      breakdown: {
        basePct: 50,
        weaknessBonusPct: 25,
        sameClanCount: 0,
        sameClanBonusPct: 0,
        hostilityPenaltyPct: 0,
      },
      bondConditionLabel: null,
      conditionMet: false,
    },
    recentEvents: [],
  };
}

// =============================================================================
// [R72-4][P2]: CombatBurstLimiter.pruneAfter non-finite & negative cutoff guards
// =============================================================================

describe('[R72-4][P2] CombatBurstLimiter.pruneAfter cutoff edge semantics', () => {
  it('treats NaN and +Infinity as strict no-ops without wiping active entries or accents', () => {
    const limiter = new CombatBurstLimiter({
      windowSec: 0.085,
      maxSameElementInWindow: 2,
      maxTotalCombatInWindow: 4,
    });

    const first = limiter.tryAcquire('fire', 5.0, 'normal', 5.0);
    const second = limiter.tryAcquire('fire', 5.01, 'normal', 5.0);
    limiter.recordAccent(5.02, 5.0);
    expect(first.allowed).toBe(true);
    expect(second.allowed).toBe(true);

    const prePruneAccentScale = limiter.getAccentGainScale(5.02, 5.0);
    expect(prePruneAccentScale).toBeLessThan(1.0);

    // NaN must be a no-op (must NOT sanitize to 0 and wipe t=5.0..5.02)
    limiter.pruneAfter(Number.NaN);
    expect(limiter.getAccentGainScale(5.02, 5.0)).toBeCloseTo(prePruneAccentScale, 6);
    expect(limiter.tryAcquire('fire', 5.015, 'normal', 5.0).allowed).toBe(false);

    // +Infinity must be a no-op (must NOT sanitize to 0 and wipe t=5.0..5.02)
    limiter.pruneAfter(Number.POSITIVE_INFINITY);
    expect(limiter.getAccentGainScale(5.02, 5.0)).toBeCloseTo(prePruneAccentScale, 6);
    expect(limiter.tryAcquire('fire', 5.015, 'normal', 5.0).allowed).toBe(false);
  });

  it('clears all entries including t===0 and resets lastSeenSec for -Infinity and negative finite cutoffs', () => {
    for (const cutoff of [-5, -1e-7, Number.NEGATIVE_INFINITY]) {
      const limiter = new CombatBurstLimiter({
        windowSec: 0.085,
        maxSameElementInWindow: 2,
        maxTotalCombatInWindow: 4,
      });

      expect(limiter.tryAcquire('fire', 0, 'normal', 0).allowed).toBe(true);
      expect(limiter.tryAcquire('fire', 0, 'normal', 0).allowed).toBe(true);
      limiter.recordAccent(0, 0);

      // Saturated before prune
      expect(limiter.tryAcquire('fire', 0, 'normal', 0).allowed).toBe(false);
      expect(limiter.getAccentGainScale(0, 0)).toBeLessThan(1.0);

      limiter.pruneAfter(cutoff);

      // Every entry (including t===0) must be cleared
      expect(limiter.getAccentGainScale(0, 0)).toBe(1.0);
      const after = limiter.tryAcquire('fire', 0, 'normal', 0);
      expect(after.allowed).toBe(true);
      expect(after.gainScale).toBe(1.0);
      expect(after.pitchDetuneRatio).toBe(1.0);
    }

    // Negative cutoff must also clear stale lastSeenSec so future calls do not falsely trigger clock-reset
    const limiter = new CombatBurstLimiter();
    expect(limiter.tryAcquire('fire', 10.0, 'normal', 10.0).allowed).toBe(true);
    limiter.pruneAfter(-5);
    expect(limiter.tryAcquire('fire', 9.8, 'normal', 9.8).allowed).toBe(true);
    // baseClockSec = 9.45 is within 0.5s of 9.8 (NOT a reset), whereas stale lastSeenSec=10.0 would trip 9.45 < 10.0 - 0.5
    const next = limiter.tryAcquire('water', 9.82, 'normal', 9.45);
    expect(next.allowed).toBe(true);
    expect(next.gainScale).toBeLessThan(1.0);
  });

  it('retains entries <= cutoffSec + 1e-6 (including 0 and -0) and updates stale future lastSeenSec cleanly', () => {
    // 1. cutoffSec = 0 and -0 retain t === 0 while pruning future entries > 1e-6
    for (const zeroCutoff of [0, -0]) {
      const limiter = new CombatBurstLimiter({
        windowSec: 0.085,
        maxSameElementInWindow: 2,
        maxTotalCombatInWindow: 4,
      });
      expect(limiter.tryAcquire('fire', 0, 'normal', 0).allowed).toBe(true);
      expect(limiter.tryAcquire('fire', 0.05, 'normal', 0).allowed).toBe(true);
      limiter.recordAccent(0, 0);
      limiter.recordAccent(0.05, 0);

      limiter.pruneAfter(zeroCutoff);

      // t === 0 entry + accent remain active, while t === 0.05 entry + accent were pruned:
      // At t=0.20 (0.20 - 0 > 0.18 accent window, while 0.20 - 0.05 = 0.15 < 0.18), must be uncontended (1.0)
      expect(limiter.getAccentGainScale(0.20, 0)).toBe(1.0);
      // At t=0, both retained t=0 elemental entry and t=0 accent remain active (2 active items)
      expect(limiter.getAccentGainScale(0, 0)).toBeCloseTo(1 / Math.sqrt(1 + 2 * 1.65), 6);
      // At t=0.10 (0.10 - 0 > 0.085 element window, while 0.10 - 0.05 < 0.085), zero elemental overlap -> pitchDetuneRatio === 1.0
      const at010 = limiter.tryAcquire('water', 0.10, 'normal', 0);
      expect(at010.allowed).toBe(true);
      expect(at010.pitchDetuneRatio).toBe(1.0);
    }

    // 2. Finite positive cutoff parity with synth.ts (+1e-6 epsilon)
    const epsilonLimiter = new CombatBurstLimiter({
      windowSec: 0.085,
      maxSameElementInWindow: 2,
      maxTotalCombatInWindow: 4,
    });
    expect(epsilonLimiter.tryAcquire('fire', 10.0, 'normal', 10.0).allowed).toBe(true);
    expect(epsilonLimiter.tryAcquire('water', 10.02 + 5e-7, 'normal', 10.0).allowed).toBe(true);
    expect(epsilonLimiter.tryAcquire('wood', 10.02 + 2e-5, 'normal', 10.0).allowed).toBe(true);
    expect(epsilonLimiter.tryAcquire('earth', 10.12, 'normal', 10.0).allowed).toBe(true);
    epsilonLimiter.recordAccent(10.01, 10.0);
    epsilonLimiter.recordAccent(10.15, 10.0);

    epsilonLimiter.pruneAfter(10.02);

    // Entries at 10.02 + 2e-5 and 10.12 are pruned, so t=10.12 sees zero overlapping elemental voices (10.12 - 10.0200005 > 0.085)
    // and accent at 10.15 is pruned while accent at 10.01 is kept (10.22 - 10.01 > 0.18 -> uncontended at 10.22).
    expect(epsilonLimiter.getAccentGainScale(10.22, 10.02)).toBe(1.0);
    // Retained 10.0 and 10.02+5e-7 + accent 10.01 still overlap at 10.02 (3 active items -> gainScale = 1/sqrt(1 + 3*1.65))
    expect(epsilonLimiter.getAccentGainScale(10.02, 10.02)).toBeCloseTo(
      1 / Math.sqrt(1 + 3 * 1.65),
      6,
    );

    // 3. Stale future lastSeenSec with retained entry must NOT falsely wipe retained entry on next acquisition
    const staleWithRetained = new CombatBurstLimiter();
    expect(staleWithRetained.tryAcquire('fire', 10.0, 'normal', 10.0).allowed).toBe(true);
    expect(staleWithRetained.tryAcquire('water', 10.6, 'normal', 10.0).allowed).toBe(true);
    // Advance lastSeenSec to 10.6 while pruneRefSec=min(10.0, 10.6)=10.0 keeps entry 10.0
    staleWithRetained.getAccentGainScale(10.0, 10.6);
    staleWithRetained.pruneAfter(10.02);
    // Next call at 10.04: if lastSeenSec stayed 10.6, 10.04 < 10.6 - 0.5 would wipe retained entry 10.0!
    const followUp = staleWithRetained.tryAcquire('metal', 10.04, 'normal', 10.04);
    expect(followUp.allowed).toBe(true);
    expect(followUp.gainScale).toBeLessThan(1.0);
    expect(followUp.pitchDetuneRatio).not.toBe(1.0);

    // 4. Stale future lastSeenSec when all entries are pruned by finite cutoff resets to null
    const staleEmpty = new CombatBurstLimiter();
    expect(staleEmpty.tryAcquire('fire', 10.0, 'normal', 10.0).allowed).toBe(true);
    staleEmpty.pruneAfter(5.0);
    expect(staleEmpty.tryAcquire('fire', 9.8, 'normal', 9.8).allowed).toBe(true);
    const followUpEmpty = staleEmpty.tryAcquire('water', 9.82, 'normal', 9.45);
    expect(followUpEmpty.allowed).toBe(true);
    expect(followUpEmpty.gainScale).toBeLessThan(1.0);
  });

  it('[R78-1][P2] treats non-number runtime cutoffs (undefined, null, string, object) as strict no-ops', () => {
    const nonNumberCutoffs: readonly number[] = [
      undefined as unknown as number,
      null as unknown as number,
      '1' as unknown as number,
      {} as unknown as number,
    ];

    for (const badCutoff of nonNumberCutoffs) {
      // 1. Active elemental entries (> '10.000001' so string '1' + 1e-6 cannot mask the bug),
      //    accent entries, and gainScale remain completely intact.
      const limiter = new CombatBurstLimiter({
        windowSec: 0.085,
        maxSameElementInWindow: 2,
        maxTotalCombatInWindow: 4,
      });

      expect(limiter.tryAcquire('fire', 12.0, 'normal', 12.0).allowed).toBe(true);
      expect(limiter.tryAcquire('fire', 12.01, 'normal', 12.0).allowed).toBe(true);
      limiter.recordAccent(12.02, 12.0);

      const prePruneAccentScale = limiter.getAccentGainScale(12.02, 12.0);
      expect(prePruneAccentScale).toBeCloseTo(1 / Math.sqrt(1 + 3 * 1.65), 6);

      limiter.pruneAfter(badCutoff);

      expect(limiter.getAccentGainScale(12.02, 12.0)).toBeCloseTo(prePruneAccentScale, 6);
      expect(limiter.tryAcquire('fire', 12.015, 'normal', 12.0).allowed).toBe(false);

      const next = limiter.tryAcquire('water', 12.015, 'normal', 11.6);
      expect(next.allowed).toBe(true);
      expect(next.gainScale).toBeCloseTo(1 / Math.sqrt(1 + 2 * 0.75 + 1.45), 6);
      expect(next.pitchDetuneRatio).not.toBe(1.0);

      // 2. High-water lastSeenSec remains intact (not clamped to 0 or reset to null).
      const clockLimiter = new CombatBurstLimiter({
        windowSec: 0.085,
        maxSameElementInWindow: 2,
        maxTotalCombatInWindow: 4,
      });
      expect(clockLimiter.tryAcquire('fire', 0, 'normal', 0).allowed).toBe(true);
      clockLimiter.recordAccent(0, 0);
      // Advance lastSeenSec to 12.6 while pruneRefSec=min(0, 12.6)=0 keeps t=0 entries active
      expect(clockLimiter.getAccentGainScale(0, 12.6)).toBeCloseTo(
        1 / Math.sqrt(1 + 2 * 1.65),
        6,
      );

      clockLimiter.pruneAfter(badCutoff);

      // If lastSeenSec stayed 12.6, baseClockSec=0 (< 12.6 - 0.5) triggers clock-reset and clears t=0 entries.
      // If null or '1' clobbered lastSeenSec down to 0, clock-reset would NOT fire and gainScale would stay < 1.0.
      const clockResetCheck = clockLimiter.tryAcquire('water', 0.01, 'normal', 0);
      expect(clockResetCheck.allowed).toBe(true);
      expect(clockResetCheck.gainScale).toBe(1.0);
      expect(clockResetCheck.pitchDetuneRatio).toBe(1.0);
    }
  });
});

// =============================================================================
// [R72-5][P2]: ExploreScene non-staged pact live outro clamp
// =============================================================================

describe('[R72-5][P2] ExploreScene non-staged pact live outro clamp in syncMotionStimulusMode()', () => {
  it('clamps active non-staged pact outro (bind_success without prior bind_attempt) to 0.64s under live reducedStimulus and 0.46s under live reducedMotion without inflating shorter timers', () => {
    const { scene, triggerOsReducedMotion } = bootExploreScene({ osReducedMotion: false });
    try {
      const runBase = createRun(2201, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const prevBattleState: RunState = { ...runBase, phase: 'battle' };
      const nonStagedPactState: RunState = {
        ...runBase,
        phase: 'explore',
        battle: null,
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: 'ember_candle',
            succeeded: true,
            chanceBp: 10000,
            enraged: false,
          },
        ],
      };

      // Full-motion non-staged pact exit -> 0.82s outro, hideFoePlate=true
      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 0 },
        prevBattleState,
        nonStagedPactState,
        makeBattleView(),
      );
      expect(scene.battleOutroHideFoePlate).toBe(true);
      expect(scene.boundOutroConvergeRemainingSec).toBe(0);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.82, 4);

      // 1. Live OS prefers-reduced-motion ON -> clamps 0.82s -> 0.64s (NOT 0.96s!)
      triggerOsReducedMotion(true);
      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.64, 4);
      expect(scene.battleOutroNonStagedPact).toBe(true);

      // 2. Live explicit reducedMotion ON -> clamps 0.64s -> 0.46s (NOT 0.62s!)
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(scene.reducedMotion).toBe(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.46, 4);

      // 3. Direct jump from full-motion non-staged pact (0.82s) -> explicit reducedMotion clamps to 0.46s
      scene.storedMotionChoice = 'full';
      triggerOsReducedMotion(false);
      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 0 },
        prevBattleState,
        nonStagedPactState,
        makeBattleView(),
      );
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.82, 4);
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.46, 4);

      // 4. Shorter remaining timers and zero timers are never inflated
      scene.battleOutroRemainingSec = 0.25;
      scene.syncMotionStimulusMode();
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.25, 4);
      scene.storedMotionChoice = null;
      triggerOsReducedMotion(true);
      expect(scene.reducedMotion).toBe(false);
      expect(scene.reducedStimulus).toBe(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.25, 4);
    } finally {
      scene.dispose();
    }
  });

  it('preserves staged pact (1.18 -> 0.96 -> 0.62) and non-pact (0.74 -> 0.56 -> 0.42) live clamps and resets battleOutroNonStagedPact on expiry, clearBattleOutroState, and dispose', () => {
    const { scene, triggerOsReducedMotion } = bootExploreScene({ osReducedMotion: false });
    try {
      const runBase = createRun(2202, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const prevBattleState: RunState = { ...runBase, phase: 'battle' };

      // 1. Staged pact (pact_attempted + pact_resolved succeeded) -> 1.18 -> 0.96 -> 0.62
      const stagedPactState: RunState = {
        ...runBase,
        phase: 'explore',
        battle: null,
        lastEvents: [
          {
            type: 'pact_attempted',
            speciesId: 'ember_candle',
            targetUid: 'f0',
            chanceBp: 7500,
          },
          {
            type: 'pact_resolved',
            speciesId: 'ember_candle',
            succeeded: true,
            chanceBp: 7500,
            enraged: false,
          },
        ],
      };
      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 0 },
        prevBattleState,
        stagedPactState,
        makeBattleView(),
      );
      expect(scene.battleOutroHideFoePlate).toBe(true);
      expect(scene.battleOutroNonStagedPact).toBe(false);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(1.18, 4);

      triggerOsReducedMotion(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.96, 4);

      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.62, 4);

      // 2. Non-pact defeat -> 0.74 -> 0.56 -> 0.42
      scene.storedMotionChoice = null;
      triggerOsReducedMotion(false);
      const nonPactState: RunState = {
        ...runBase,
        phase: 'explore',
        battle: null,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'a0',
            targetUid: 'f0',
            skillId: CONTENT_PACK.skills[0]?.id ?? 'strike',
            damage: 100,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
          {
            type: 'unit_fainted',
            uid: 'f0',
            side: 'enemy',
          },
        ],
      };
      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
        prevBattleState,
        nonPactState,
        makeBattleView(),
      );
      expect(scene.battleOutroHideFoePlate).toBe(false);
      expect(scene.battleOutroNonStagedPact).toBe(false);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.74, 4);

      triggerOsReducedMotion(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.56, 4);

      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.42, 4);

      // 3. Non-staged pact -> natural expiry resets battleOutroNonStagedPact to false so legacy/staged clamp stays 0.96/0.62
      scene.storedMotionChoice = null;
      triggerOsReducedMotion(false);
      const nonStagedPactState: RunState = {
        ...runBase,
        phase: 'explore',
        battle: null,
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: 'ember_candle',
            succeeded: true,
            chanceBp: 10000,
            enraged: false,
          },
        ],
      };
      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 0 },
        prevBattleState,
        nonStagedPactState,
        makeBattleView(),
      );
      expect(scene.battleOutroNonStagedPact).toBe(true);

      // Advance time past 0.82s to expire outro naturally
      scene.battleOutroRemainingSec = 0.03;
      scene.update(1000, 50);
      expect(scene.battleOutroRemainingSec).toBe(0);
      expect(scene.battleOutroHideFoePlate).toBe(false);
      expect(scene.battleOutroNonStagedPact).toBe(false);

      // Verify legacy direct-set staged pact test pattern (hideFoePlate=true, no nonStagedPact override) still clamps to 0.96 / 0.62
      scene.battleOutroHideFoePlate = true;
      scene.battleOutroRemainingSec = 1.18;
      triggerOsReducedMotion(true);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.96, 4);
      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.62, 4);

      // 4. clearBattleOutroState resets battleOutroNonStagedPact to false
      scene.storedMotionChoice = null;
      triggerOsReducedMotion(false);
      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 0 },
        prevBattleState,
        nonStagedPactState,
        makeBattleView(),
      );
      expect(scene.battleOutroNonStagedPact).toBe(true);
      scene.clearBattleOutroState();
      expect(scene.battleOutroHideFoePlate).toBe(false);
      expect(scene.battleOutroNonStagedPact).toBe(false);

      // 5. dispose resets battleOutroNonStagedPact to false
      scene.updatePresentationState(
        { type: 'attempt_pact', targetIndex: 0 },
        prevBattleState,
        nonStagedPactState,
        makeBattleView(),
      );
      expect(scene.battleOutroNonStagedPact).toBe(true);
      scene.dispose();
      expect(scene.battleOutroHideFoePlate).toBe(false);
      expect(scene.battleOutroNonStagedPact).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});
