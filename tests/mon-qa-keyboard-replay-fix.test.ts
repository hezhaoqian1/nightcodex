import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Phaser Mock with Faithful Phaser 3.90 KeyboardManager.queue Replay Behavior
// =============================================================================

interface KeyboardEventLike {
  readonly type: 'keydown' | 'keyup';
  readonly code: string;
  readonly key: string;
  readonly keyCode: number;
  readonly timeStamp: number;
  readonly repeat: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly isComposing: boolean;
  readonly target: unknown;
  defaultPrevented: boolean;
  cancelled?: number;
  preventDefault: () => void;
  stopPropagation: () => void;
}

const phaserMockState: {
  keyboardListeners: Map<string, Set<(ev: KeyboardEventLike) => void>>;
  sceneEvents: Map<string, Set<() => void>>;
  phaserQueue: KeyboardEventLike[];
  prevCode: number;
  prevTime: number;
  prevType: string;
} = {
  keyboardListeners: new Map(),
  sceneEvents: new Map(),
  phaserQueue: [],
  prevCode: -1,
  prevTime: -1,
  prevType: '',
};

/**
 * Faithful reproduction of Phaser 3.90 KeyboardManager.startListeners() + KeyboardPlugin.update()
 * (node_modules/phaser/src/input/keyboard/KeyboardManager.js:186-224 & KeyboardPlugin.js:735-838):
 * pushes each keydown/keyup into `queue` (only cleared on POST_STEP) and replays `queue[0..n]`
 * with only a 1-slot (prevCode, prevTime, prevType) dedup guard.
 */
function dispatchThroughPhaser390Queue(event: KeyboardEventLike): void {
  if (event.defaultPrevented) {
    return;
  }
  phaserMockState.phaserQueue.push(event);
  for (let i = 0; i < phaserMockState.phaserQueue.length; i += 1) {
    const queued = phaserMockState.phaserQueue[i]!;
    const code = queued.keyCode;
    if (
      code === phaserMockState.prevCode &&
      queued.timeStamp === phaserMockState.prevTime &&
      queued.type === phaserMockState.prevType
    ) {
      continue;
    }
    phaserMockState.prevCode = code;
    phaserMockState.prevTime = queued.timeStamp;
    phaserMockState.prevType = queued.type;

    const listeners = phaserMockState.keyboardListeners.get(queued.type);
    if (listeners) {
      for (const fn of [...listeners]) {
        fn(queued);
      }
    }
  }
}

function resetPhaserMockState(): void {
  phaserMockState.keyboardListeners = new Map();
  phaserMockState.sceneEvents = new Map();
  phaserMockState.phaserQueue = [];
  phaserMockState.prevCode = -1;
  phaserMockState.prevTime = -1;
  phaserMockState.prevType = '';
}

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
        keyboard: {
          on: (event: string, fn: (ev: KeyboardEventLike) => void) => {
            let set = phaserMockState.keyboardListeners.get(event);
            if (!set) {
              set = new Set();
              phaserMockState.keyboardListeners.set(event, set);
            }
            set.add(fn);
          },
          off: (event: string, fn: (ev: KeyboardEventLike) => void) => {
            phaserMockState.keyboardListeners.get(event)?.delete(fn);
          },
        },
      };
      public readonly events = {
        off: (event: string, fn: () => void) => {
          const set = phaserMockState.sceneEvents.get(event);
          if (!set) return;
          set.delete(fn);
          for (const h of [...set]) {
            if ((h as unknown as { __orig?: () => void }).__orig === fn) {
              set.delete(h);
            }
          }
        },
        once: (event: string, fn: () => void) => {
          let set = phaserMockState.sceneEvents.get(event);
          if (!set) {
            set = new Set();
            phaserMockState.sceneEvents.set(event, set);
          }
          const wrapped = () => {
            set?.delete(wrapped);
            fn();
          };
          (wrapped as unknown as { __orig?: () => void }).__orig = fn;
          set.add(wrapped);
        },
        emit: (event: string) => {
          const set = phaserMockState.sceneEvents.get(event);
          if (!set) return;
          for (const h of [...set]) {
            h();
          }
        },
      };
      public readonly game = { canvas: { style: { cursor: '' } } };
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

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { shouldPreventStageKeyDefault } from '../src/scenes/sceneHelpers';
import type { CreatureInstance, RunState } from '../src/sim/index';

// =============================================================================
// Headless DOM Harness (with separate Capture vs Bubble window listener phases)
// =============================================================================

class FakeEl {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public parentNode: FakeEl | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeEl[] = [];
  public readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  private _text = '';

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
    if (this.tagName === 'BUTTON' || this.tagName === 'A') {
      this.tabIndex = 0;
    }
  }

  public get textContent(): string {
    return this.children.length === 0
      ? this._text
      : this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(v: string) {
    this._text = v;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends FakeEl>(c: T): T {
    c.parentNode = this;
    this.children.push(c);
    return c;
  }

  public removeChild(c: FakeEl): void {
    const idx = this.children.indexOf(c);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      c.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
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

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  public focus(): void {}
  public blur(): void {}
  public scrollIntoView(): void {}

  public closest(sel: string): FakeEl | null {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (sel === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      if (sel === '[hidden]' && cur.hidden) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const visit = (n: FakeEl): void => {
      if (sel === '[role="dialog"]' && n.getAttribute('role') === 'dialog') out.push(n);
      else if (sel.startsWith('.') && n.classList.contains(sel.slice(1))) out.push(n);
      else if (sel.toLowerCase() === 'button' && n.tagName === 'BUTTON') out.push(n);
      for (const c of n.children) visit(c);
    };
    visit(this);
    return out;
  }

  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 120,
      bottom: 36,
      width: 120,
      height: 36,
      toJSON: () => ({}),
    };
  }

  public getContext(): CanvasRenderingContext2D {
    const noop = () => {};
    return new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
            return () => ({ addColorStop: noop });
          }
          if (prop === 'measureText') return () => ({ width: 40 });
          if (prop === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
          return noop;
        },
        set() {
          return true;
        },
      },
    ) as unknown as CanvasRenderingContext2D;
  }
}

class FakeButtonEl extends FakeEl {
  constructor() {
    super('button');
  }
}

const GLOBAL_KEYS = [
  'document',
  'window',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
  'Node',
] as const;

interface WindowListenerEntry {
  readonly type: string;
  readonly fn: (ev: KeyboardEventLike) => void;
  readonly capture: boolean;
}

interface KeyboardTestEnv {
  readonly host: FakeEl;
  readonly windowListeners: WindowListenerEntry[];
  readonly dispatchWindowKey: (ev: KeyboardEventLike) => void;
  readonly restore: () => void;
}

let activeEnv: KeyboardTestEnv | null = null;

function installKeyboardEnv(search = '?fresh=1'): KeyboardTestEnv {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of GLOBAL_KEYS) {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }

  const host = new FakeEl('div');
  const windowListeners: WindowListenerEntry[] = [];

  const doc = {
    activeElement: null as FakeEl | null,
    head: new FakeEl('head'),
    body: host,
    visibilityState: 'visible',
    createElement: (tag: string) =>
      tag.toLowerCase() === 'button' ? new FakeButtonEl() : new FakeEl(tag),
    getElementById: () => null,
    querySelectorAll: (sel: string) => host.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };

  const normalizeCapture = (opts?: boolean | { capture?: boolean }): boolean =>
    typeof opts === 'boolean' ? opts : Boolean(opts?.capture);

  const win = {
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    location: { search },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: (
      type: string,
      fn: (ev: KeyboardEventLike) => void,
      opts?: boolean | { capture?: boolean },
    ) => {
      const capture = normalizeCapture(opts);
      const exists = windowListeners.some(
        (l) => l.type === type && l.fn === fn && l.capture === capture,
      );
      if (!exists) {
        windowListeners.push({ type, fn, capture });
      }
    },
    removeEventListener: (
      type: string,
      fn: (ev: KeyboardEventLike) => void,
      opts?: boolean | { capture?: boolean },
    ) => {
      const capture = normalizeCapture(opts);
      const idx = windowListeners.findIndex(
        (l) => l.type === type && l.fn === fn && l.capture === capture,
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout,
    clearTimeout,
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonEl,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLInputElement', {
    value: FakeEl,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', { value: FakeEl, configurable: true, writable: true });

  const dispatchWindowKey = (ev: KeyboardEventLike): void => {
    // 1. Capture-phase listeners (DOM modals/overlays)
    for (const entry of [...windowListeners]) {
      if (entry.type === ev.type && entry.capture) {
        entry.fn(ev);
      }
    }
    // 2. Phaser 3.90 KeyboardManager bubble-phase listener (registered at game boot before scene.create)
    dispatchThroughPhaser390Queue(ev);
    // 3. Bubble-phase listeners (HUD & ExploreScene native window listeners)
    for (const entry of [...windowListeners]) {
      if (entry.type === ev.type && !entry.capture) {
        entry.fn(ev);
      }
    }
  };

  const env: KeyboardTestEnv = {
    host,
    windowListeners,
    dispatchWindowKey,
    restore: () => {
      for (const k of GLOBAL_KEYS) {
        const d = prev.get(k);
        if (d === undefined) Reflect.deleteProperty(globalThis, k);
        else Object.defineProperty(globalThis, k, d);
      }
    },
  };
  activeEnv = env;
  return env;
}

afterEach(() => {
  vi.restoreAllMocks();
  resetPhaserMockState();
  activeEnv?.restore();
  activeEnv = null;
});

let nextTimestamp = 1000;

function makeKey(
  code: string,
  opts?: {
    type?: 'keydown' | 'keyup';
    key?: string;
    keyCode?: number;
    timeStamp?: number;
    repeat?: boolean;
    target?: unknown;
  },
): KeyboardEventLike {
  const defaultKey =
    code === 'Space'
      ? ' '
      : code === 'Enter' || code === 'NumpadEnter'
        ? 'Enter'
        : code === 'Escape'
          ? 'Escape'
          : code === 'Tab'
            ? 'Tab'
            : code.startsWith('Key')
              ? code.slice(3).toLowerCase()
              : code.startsWith('Digit')
                ? code.slice(5)
                : code;
  const defaultKeyCode =
    code === 'Space'
      ? 32
      : code === 'Enter' || code === 'NumpadEnter'
        ? 13
        : code === 'Escape'
          ? 27
          : code === 'Tab'
            ? 9
            : code.startsWith('Key')
              ? code.charCodeAt(3)
              : code.startsWith('Digit')
                ? code.charCodeAt(5)
                : 40;
  const ev: KeyboardEventLike = {
    type: opts?.type ?? 'keydown',
    code,
    key: opts?.key ?? defaultKey,
    keyCode: opts?.keyCode ?? defaultKeyCode,
    timeStamp: opts?.timeStamp ?? nextTimestamp++,
    repeat: opts?.repeat ?? false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    target: opts?.target ?? null,
    defaultPrevented: false,
    preventDefault() {
      ev.defaultPrevented = true;
    },
    stopPropagation() {},
  };
  return ev;
}

function makeEnemy(speciesId: string, uid: string, row: 'front' | 'back'): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId)!;
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row,
    level: 1,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    charge: 1,
    maxCharge: 3,
    weakness: 0,
    hostility: sp.baseHostility,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
  };
}

function attachSyntheticBattle(state: RunState): RunState {
  const f0 = makeEnemy('corrode_moss', 'foe_front', 'front');
  const f1 = makeEnemy('seal_stele', 'foe_back', 'back');
  return {
    ...state,
    phase: 'battle',
    battle: {
      encounterId: 'enc_kb_test',
      isBoss: false,
      turn: 1,
      enemies: [f0, f1],
      enemyIntents: [],
      pactTargetUid: f0.uid,
      pactAttempts: 0,
      maxPactAttempts: 3,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      enemyEnrageStacks: 0,
      skillCooldowns: {},
      awaitingAction: 'player',
      pactFactors: {
        weakness: 1,
        sameClanCount: 1,
        hostility: 0,
        chanceBp: 5500,
        bondCondition: null,
        conditionMet: true,
        breakdown: {
          baseBp: 2500,
          weaknessBp: 800,
          sameClanBp: 800,
          hostilityPenaltyBp: 0,
        },
      },
      triggeredOnceKeys: [],
    },
  };
}

// =============================================================================
// Commit 2 Tests: mon-qa P1 Phaser 3.90 KeyboardManager.queue Same-Frame Replay
// + R20 Finding 2 [P1] Focused HUD <button> [Enter]/[Space] Hijack
// =============================================================================

describe('mon-qa P1: Phaser 3.90 KeyboardManager.queue same-frame replay fix & native window keyboard lifecycle', () => {
  it('bypasses Phaser input.keyboard completely (uses native bubble-phase window listeners) so rapid same-frame WASD double-tap fires exact 2 moves, never 3 replays', () => {
    const env = installKeyboardEnv('?fresh=1');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    const priv = scene as unknown as {
      dispatch: (input: { type: string; dir?: string }) => void;
      handleKeyDown: (ev: KeyboardEventLike) => void;
      handleKeyUp: (ev: KeyboardEventLike) => void;
    };

    try {
      scene.create();

      // ExploreScene MUST NOT register keydown/keyup on Phaser's broken input.keyboard plugin
      expect(phaserMockState.keyboardListeners.get('keydown')?.size ?? 0).toBe(0);
      expect(phaserMockState.keyboardListeners.get('keyup')?.size ?? 0).toBe(0);

      // ExploreScene MUST register bubble-phase keydown & keyup on native window
      expect(
        env.windowListeners.some(
          (l) => l.type === 'keydown' && !l.capture && l.fn === priv.handleKeyDown,
        ),
      ).toBe(true);
      expect(
        env.windowListeners.some(
          (l) => l.type === 'keyup' && !l.capture && l.fn === priv.handleKeyUp,
        ),
      ).toBe(true);

      const dispatchSpy = vi.spyOn(priv, 'dispatch');

      // Same-frame rapid WASD double-tap: down1 -> up1 -> down2 (3 events before POST_STEP!)
      // Under Phaser 3.90 KeyboardManager.queue, event #3 replayed event #1, firing 3 moves!
      const down1 = makeKey('KeyD', { type: 'keydown', timeStamp: 5001 });
      const up1 = makeKey('KeyD', { type: 'keyup', timeStamp: 5004 });
      const down2 = makeKey('KeyD', { type: 'keydown', timeStamp: 5008 });
      env.dispatchWindowKey(down1);
      env.dispatchWindowKey(up1);
      env.dispatchWindowKey(down2);

      const moveCalls = dispatchSpy.mock.calls.filter((c) => c[0].type === 'move');
      expect(moveCalls).toHaveLength(2);
      expect(down1.defaultPrevented).toBe(true);
      expect(down2.defaultPrevented).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('prevents same-frame battle KeyJ+KeyK replay, deduplicates duplicate KeyboardEvent instances via WeakSet, and calls preventDefault() on every handled game hotkey', () => {
    const env = installKeyboardEnv('?fresh=1');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    const priv = scene as unknown as {
      runState: RunState | null;
      refreshViewModel: () => void;
      dispatch: (input: { type: string; skillIndex?: number; memberIndex?: number }) => void;
      onKeyDown: (ev: KeyboardEvent) => void;
      onKeyUp: (ev: KeyboardEvent) => void;
      heldMoveDirs: Array<{ readonly code: string; readonly dir: string }>;
      requestAttemptPact: () => void;
      handleRestartRequest: () => void;
    };

    try {
      scene.create();
      const dispatchSpy = vi.spyOn(priv, 'dispatch').mockImplementation(() => {});
      const pactSpy = vi.spyOn(priv, 'requestAttemptPact').mockImplementation(() => {});
      const restartSpy = vi.spyOn(priv, 'handleRestartRequest').mockImplementation(() => {});

      // Explore hotkeys: KeyE -> Escape same-frame, plus duplicate KeyboardEvent replay guard
      const evE = makeKey('KeyE', { type: 'keydown', timeStamp: 6001 });
      const evEUp = makeKey('KeyE', { type: 'keyup', timeStamp: 6002 });
      const evEsc = makeKey('Escape', { type: 'keydown', timeStamp: 6003 });
      env.dispatchWindowKey(evE);
      env.dispatchWindowKey(evEUp);
      env.dispatchWindowKey(evEsc);
      // Re-invoking onKeyDown with the exact same KeyboardEvent instance MUST be a strict no-op (WeakSet dedup)
      priv.onKeyDown(evE as unknown as KeyboardEvent);

      expect(dispatchSpy.mock.calls.filter((c) => c[0].type === 'interact')).toHaveLength(1);
      expect(evE.defaultPrevented).toBe(true);
      expect(evEsc.defaultPrevented).toBe(true);

      // Battle same-frame combo: KeyJ -> up -> KeyK -> up -> KeyP -> up -> Digit2 -> up -> KeyF -> up -> KeyR
      dispatchSpy.mockClear();
      priv.runState = attachSyntheticBattle(priv.runState!);
      priv.refreshViewModel();

      const evJ = makeKey('KeyJ', { type: 'keydown', timeStamp: 6101 });
      const evJUp = makeKey('KeyJ', { type: 'keyup', timeStamp: 6102 });
      const evK = makeKey('KeyK', { type: 'keydown', timeStamp: 6103 });
      const evKUp = makeKey('KeyK', { type: 'keyup', timeStamp: 6104 });
      const evP = makeKey('KeyP', { type: 'keydown', timeStamp: 6105 });
      const evPUp = makeKey('KeyP', { type: 'keyup', timeStamp: 6106 });
      const ev2 = makeKey('Digit2', { type: 'keydown', timeStamp: 6107 });
      const evF = makeKey('KeyF', { type: 'keydown', timeStamp: 6108 });
      const evR = makeKey('KeyR', { type: 'keydown', timeStamp: 6109 });

      for (const ev of [evJ, evJUp, evK, evKUp, evP, evPUp, ev2, evF, evR]) {
        env.dispatchWindowKey(ev);
      }
      // Duplicate replay of evJ & evR MUST be ignored
      priv.onKeyDown(evJ as unknown as KeyboardEvent);
      priv.onKeyDown(evR as unknown as KeyboardEvent);

      const skillCalls = dispatchSpy.mock.calls.filter((c) => c[0].type === 'use_skill');
      expect(skillCalls).toHaveLength(2);
      expect(skillCalls[0]![0].skillIndex).toBe(0);
      expect(skillCalls[1]![0].skillIndex).toBe(1);
      expect(pactSpy).toHaveBeenCalledTimes(1);
      expect(dispatchSpy.mock.calls.filter((c) => c[0].type === 'switch_active')).toHaveLength(1);
      expect(dispatchSpy.mock.calls.filter((c) => c[0].type === 'flee')).toHaveLength(1);
      expect(restartSpy).toHaveBeenCalledTimes(1);

      // Every handled battle hotkey MUST call preventDefault()
      for (const handled of [evJ, evK, evP, ev2, evF, evR]) {
        expect(handled.defaultPrevented, `${handled.code} must preventDefault`).toBe(true);
      }
    } finally {
      scene.dispose();
    }
  });

  it('prevents KeyC -> Enter same-frame replay and guards Base Camp overlay with shouldPreventStageKeyDefault()', () => {
    const env = installKeyboardEnv('?fresh=1');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    const priv = scene as unknown as {
      baseCampOpen: boolean;
      codexModal: { isOpen: () => boolean; close: () => void } | null;
      dispatch: (input: { type: string }) => void;
    };

    try {
      scene.create();
      const dispatchSpy = vi.spyOn(priv, 'dispatch');

      // Same-frame KeyC -> up -> Enter: Codex opens on KeyC and Enter MUST NOT dispatch explore interact!
      env.dispatchWindowKey(makeKey('KeyC', { type: 'keydown', timeStamp: 7001 }));
      env.dispatchWindowKey(makeKey('KeyC', { type: 'keyup', timeStamp: 7002 }));
      env.dispatchWindowKey(makeKey('Enter', { type: 'keydown', timeStamp: 7003 }));
      expect(priv.codexModal?.isOpen()).toBe(true);
      expect(dispatchSpy).not.toHaveBeenCalled();

      priv.codexModal?.close();

      // Base Camp open: Space on non-interactive backdrop MUST call preventDefault (no page scroll),
      // while Space on focused Base Camp <button> MUST NOT call preventDefault (preserves native click)!
      priv.baseCampOpen = true;
      const spaceBackdrop = makeKey('Space', { target: new FakeEl('div') });
      env.dispatchWindowKey(spaceBackdrop);
      expect(spaceBackdrop.defaultPrevented).toBe(true);

      const spaceButton = makeKey('Space', { target: new FakeButtonEl() });
      env.dispatchWindowKey(spaceButton);
      expect(spaceButton.defaultPrevented).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('cleanly detaches native window keydown/keyup listeners on SHUTDOWN and DESTROY with zero duplicate accumulation across SHUTDOWN -> create()', () => {
    const env = installKeyboardEnv('?fresh=1');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    const priv = scene as unknown as {
      handleKeyDown: (ev: KeyboardEventLike) => void;
      handleKeyUp: (ev: KeyboardEventLike) => void;
      dispatch: (input: { type: string }) => void;
      events: { emit: (ev: string) => void };
    };

    const countSceneKeyListeners = () =>
      env.windowListeners.filter(
        (l) => l.fn === priv.handleKeyDown || l.fn === priv.handleKeyUp,
      ).length;

    try {
      scene.create();
      expect(countSceneKeyListeners()).toBe(2);

      // Emit SHUTDOWN -> both window keyboard listeners MUST be removed!
      priv.events.emit('shutdown');
      expect(countSceneKeyListeners()).toBe(0);

      const dispatchSpy = vi.spyOn(priv, 'dispatch');
      env.dispatchWindowKey(makeKey('KeyD'));
      expect(dispatchSpy).not.toHaveBeenCalled();

      // Restart via create() -> exactly 2 listeners (never duplicates!), then DESTROY -> 0 listeners!
      scene.create();
      expect(countSceneKeyListeners()).toBe(2);
      priv.events.emit('destroy');
      expect(countSceneKeyListeners()).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});

describe('R20 Finding 2 [P1]: Focused HUD <button> + [Enter]/[Space] preserves native activation without stage hijack', () => {
  it('shouldPreventStageKeyDefault returns false for Space whenever isInteractiveTarget is true (even with no modal open), while still preventing Space on non-interactive targets', () => {
    expect(
      shouldPreventStageKeyDefault('Space', {
        codexOpen: false,
        settlementOpen: false,
        isInteractiveTarget: true,
      }),
    ).toBe(false);

    expect(
      shouldPreventStageKeyDefault('Space', {
        codexOpen: false,
        settlementOpen: false,
        isInteractiveTarget: false,
      }),
    ).toBe(true);
  });

  it('does NOT call preventDefault() or hijack into Skill 0 / interact / wait when a focused HUD <button> receives Enter, NumpadEnter, or Space', () => {
    const env = installKeyboardEnv('?fresh=1');
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    });
    const priv = scene as unknown as {
      runState: RunState | null;
      refreshViewModel: () => void;
      dispatch: (input: { type: string; skillIndex?: number }) => void;
    };

    try {
      scene.create();
      const dispatchSpy = vi.spyOn(priv, 'dispatch').mockImplementation(() => {});

      // 1. Explore phase with focused HUD <button> (e.g. codexBtn / saveBtn / muteBtn)
      const focusedExploreBtn = new FakeButtonEl();
      for (const code of ['Enter', 'NumpadEnter', 'Space'] as const) {
        const ev = makeKey(code, { target: focusedExploreBtn });
        env.dispatchWindowKey(ev);
        expect(ev.defaultPrevented, `explore focused button ${code} must not preventDefault`).toBe(
          false,
        );
      }
      expect(dispatchSpy).not.toHaveBeenCalled();

      // Contrast: Explore phase with non-interactive target (canvas / body) STILL dispatches wait & interact!
      const spaceStage = makeKey('Space', { target: new FakeEl('div') });
      const enterStage = makeKey('Enter', { target: new FakeEl('div') });
      env.dispatchWindowKey(spaceStage);
      env.dispatchWindowKey(enterStage);
      expect(spaceStage.defaultPrevented).toBe(true);
      expect(enterStage.defaultPrevented).toBe(true);
      expect(dispatchSpy.mock.calls.map((c) => c[0].type)).toEqual(['wait', 'interact']);

      // 2. Battle phase with focused HUD <button> (e.g. fleeBtn / skillBtn1 / muteBtn)
      dispatchSpy.mockClear();
      priv.runState = attachSyntheticBattle(priv.runState!);
      priv.refreshViewModel();

      const focusedBattleBtn = new FakeButtonEl();
      for (const code of ['Enter', 'NumpadEnter', 'Space'] as const) {
        const ev = makeKey(code, { target: focusedBattleBtn });
        env.dispatchWindowKey(ev);
        expect(ev.defaultPrevented, `battle focused button ${code} must not preventDefault`).toBe(
          false,
        );
      }
      // MUST NOT hijack into Skill 0!
      expect(dispatchSpy).not.toHaveBeenCalled();

      // Contrast: Battle phase with non-interactive target STILL casts Skill 0 on Space & Enter!
      const battleSpace = makeKey('Space', { target: null });
      env.dispatchWindowKey(battleSpace);
      expect(battleSpace.defaultPrevented).toBe(true);
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      expect(dispatchSpy.mock.calls[0]![0]).toMatchObject({ type: 'use_skill', skillIndex: 0 });
    } finally {
      scene.dispose();
    }
  });

  it('enforces zero forbidden terms across touched files (ExploreScene.ts & sceneHelpers.ts)', () => {
    for (const rel of ['src/scenes/ExploreScene.ts', 'src/scenes/sceneHelpers.ts']) {
      const content = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(findForbiddenTerm(content), `Zero forbidden terms in ${rel}`).toBeNull();
    }
  });
});
