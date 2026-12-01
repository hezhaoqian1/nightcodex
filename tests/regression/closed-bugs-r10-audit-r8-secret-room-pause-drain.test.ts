/**
 * Round 10 Regression Guards — Strict Audit R8 Findings #1, #2, #3 (`HEAD = 2333682`):
 * - Finding #1 [P0]: `captureTaggedScreenshot()` / `resumePerfRecording(page)` MUST drain the 2-rAF
 *   post-pause cooldown window inside the browser (`awaitPromise: true`) BEFORE returning, so the very
 *   next gameplay frame, cold-VFX LongTask, or immediate `beginBattleEntry()` (e.g. Battle #1 Turn 1
 *   after `verifyCanvasPaused` or Elite Trial after `maybeShot('elite-trial')`) is NEVER swallowed.
 * - Finding #2 [P1]: Full `secretRoomMode` (`--secret-room` / `?secretRoom=1`) support across
 *   `probe.ts`, `strategy.ts`, `playthrough.ts`, `run.ts`, and `campaign.ts`, including anti-spoiler
 *   `.nc-floor-chip--secret-room` parity, explore reveal+claim routing, and `findFloor1WalkCorridor`
 *   cracked-wall overshoot hazard exclusion.
 * - Finding #3 [P1]: Real-mounted `mountHud` + `projectRunStateToViewModel` + `PASSIVE_PROBE_SCRIPT`
 *   coverage for `secretRoomMode` (all 5 anti-spoiler states + negative controls) and real
 *   `captureTaggedScreenshot` / `resumePerfRecording` lifecycle tests.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class {
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../../src/data/content-pack';
import { DEFAULT_BROWSER_RUN_MODE_FLAGS } from '../../src/save/browserModes';
import { parseSecretRoomModeQuery } from '../../src/scenes/ExploreScene';
import {
  step,
  type Direction,
  type Point,
  type RunState,
  type SecretRoomNode,
} from '../../src/sim/index';
import { mountHud } from '../../src/ui/hud';
import { projectRunStateToViewModel } from '../../src/ui/liveAdapter';
import type { CdpPage } from '../../tools/playtest/cdp';
import {
  captureTaggedScreenshot,
  serializeDomCheckpoint,
} from '../../tools/playtest/playthrough';
import {
  PASSIVE_PROBE_SCRIPT,
  pausePerfRecording,
  resumePerfRecording,
  type BattleEntryMetric,
  type DomSnapshot,
  type FramePacingSummary,
  type LongTaskSummary,
} from '../../tools/playtest/probe';
import { parseCliArgs, resolveModeSummary } from '../../tools/playtest/run';
import {
  createShadowRun,
  decideExploreAction,
  findFloor1WalkCorridor,
  serializeBrowserRunModeQuery,
  verifyDomMatchesShadow,
} from '../../tools/playtest/strategy';

// =============================================================================
// Minimal Real-Tree DOM Harness (with full comma, `>`, `:not(...)` support)
// =============================================================================

function createNoopCanvas2dContext(): CanvasRenderingContext2D {
  const base: Record<string, unknown> = {
    measureText: () => ({ width: 8 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    globalAlpha: 1,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'top',
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowColor: 'transparent',
    shadowBlur: 0,
  };
  return new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop as string];
      return () => {};
    },
    set(target, prop, value) {
      target[prop as string] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

function camelToKebab(prop: string): string {
  return prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

function kebabToCamel(attr: string): string {
  return attr.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

class MiniElement {
  public readonly tagName: string;
  public parentNode: MiniElement | null = null;
  public readonly children: MiniElement[] = [];
  public id = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = 0;
  public type = '';
  public title = '';
  public width = 0;
  public height = 0;
  public readonly style: Record<string, string> = {};
  private _textContent = '';
  private readonly _classes = new Set<string>();
  private readonly _attrs = new Map<string, string>();
  private readonly _datasetRaw: Record<string, string> = {};
  public readonly dataset: Record<string, string>;
  public readonly classList: {
    add(...tokens: string[]): void;
    remove(...tokens: string[]): void;
    toggle(token: string, force?: boolean): boolean;
    contains(token: string): boolean;
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    const self = this;
    this.classList = {
      add(...tokens: string[]) {
        for (const t of tokens) {
          for (const part of t.split(/\s+/)) {
            if (part.length > 0) self._classes.add(part);
          }
        }
      },
      remove(...tokens: string[]) {
        for (const t of tokens) self._classes.delete(t);
      },
      toggle(token: string, force?: boolean) {
        const next = force ?? !self._classes.has(token);
        if (next) self._classes.add(token);
        else self._classes.delete(token);
        return next;
      },
      contains(token: string) {
        return self._classes.has(token);
      },
    };
    this.dataset = new Proxy(this._datasetRaw, {
      get(target, prop) {
        if (typeof prop !== 'string') return undefined;
        return target[prop];
      },
      set(target, prop, value) {
        if (typeof prop === 'string') {
          const str = String(value);
          target[prop] = str;
          self._attrs.set(`data-${camelToKebab(prop)}`, str);
        }
        return true;
      },
      deleteProperty(target, prop) {
        if (typeof prop === 'string') {
          delete target[prop];
          self._attrs.delete(`data-${camelToKebab(prop)}`);
        }
        return true;
      },
    });
  }

  public get className(): string {
    return Array.from(this._classes).join(' ');
  }

  public set className(value: string) {
    this._classes.clear();
    for (const part of String(value ?? '').split(/\s+/)) {
      if (part.length > 0) this._classes.add(part);
    }
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string | null) {
    this.children.length = 0;
    this._textContent = value ?? '';
  }

  public appendChild<T extends MiniElement>(child: T): T {
    if (child.parentNode) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: MiniElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public setAttribute(name: string, value: string): void {
    this._attrs.set(name, String(value));
    if (name === 'id') this.id = String(value);
    if (name === 'hidden') this.hidden = true;
    if (name.startsWith('data-')) {
      this._datasetRaw[kebabToCamel(name.slice(5))] = String(value);
    }
  }

  public getAttribute(name: string): string | null {
    if (name === 'hidden') return this.hidden ? '' : null;
    return this._attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this._attrs.delete(name);
    if (name === 'hidden') this.hidden = false;
    if (name.startsWith('data-')) {
      delete this._datasetRaw[kebabToCamel(name.slice(5))];
    }
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}
  public focus(): void {}
  public blur(): void {}
  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 100, height: 32, right: 100, bottom: 32 };
  }
  public getContext(type: string): CanvasRenderingContext2D | null {
    return type === '2d' ? createNoopCanvas2dContext() : null;
  }

  public contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }

  public matchesSimple(part: string): boolean {
    let rest = part.trim();
    if (rest.length === 0) return false;
    // Support :not(...) negation pseudo-class
    const notRe = /:not\(([^)]+)\)/g;
    let notMatch: RegExpExecArray | null;
    while ((notMatch = notRe.exec(rest)) !== null) {
      if (this.matches(notMatch[1]!)) return false;
    }
    rest = rest.replace(notRe, '');
    if (rest.includes(':')) {
      throw new Error(`Unsupported pseudo-selector in MiniElement harness: "${part}"`);
    }
    const attrRe = /\[([^\]=]+)(?:=["']?([^\]"']+)["']?)?\]/g;
    let m: RegExpExecArray | null;
    while ((m = attrRe.exec(rest)) !== null) {
      const attrName = m[1]!;
      const expected = m[2];
      const actual = this.getAttribute(attrName);
      if (actual === null) return false;
      if (expected !== undefined && actual !== expected) return false;
    }
    rest = rest.replace(attrRe, '');
    const classes: string[] = [];
    rest = rest.replace(/\.([a-zA-Z0-9_-]+)/g, (_, cls: string) => {
      classes.push(cls);
      return '';
    });
    for (const cls of classes) {
      if (!this._classes.has(cls)) return false;
    }
    if (rest.length > 0 && rest !== '*') {
      if (this.tagName !== rest.toUpperCase()) return false;
    }
    return true;
  }

  private matchesSingleSelector(selector: string): boolean {
    const tokens = selector
      .trim()
      .replace(/\s*>\s*/g, ' > ')
      .split(/\s+/)
      .filter((t) => t.length > 0);
    if (tokens.length === 0) return false;
    let idx = tokens.length - 1;
    if (!this.matchesSimple(tokens[idx]!)) return false;
    idx -= 1;
    let cur: MiniElement | null = this.parentNode;
    while (idx >= 0) {
      if (tokens[idx] === '>') {
        idx -= 1;
        if (idx < 0 || cur === null || !cur.matchesSimple(tokens[idx]!)) {
          return false;
        }
        cur = cur.parentNode;
        idx -= 1;
      } else {
        const targetPart = tokens[idx]!;
        let found = false;
        while (cur !== null) {
          if (cur.matchesSimple(targetPart)) {
            found = true;
            cur = cur.parentNode;
            break;
          }
          cur = cur.parentNode;
        }
        if (!found) return false;
        idx -= 1;
      }
    }
    return true;
  }

  public matches(selector: string): boolean {
    return selector
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .some((branch) => this.matchesSingleSelector(branch));
  }

  public closest(selector: string): MiniElement | null {
    let cur: MiniElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniElement): void => {
      for (const c of node.children) {
        if (c.matches(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  public querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

interface MountedUiEnv {
  readonly root: MiniElement;
  readonly readDom: () => DomSnapshot;
  readonly restore: () => void;
}

function installMountedUiEnv(): MountedUiEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevPerf = (globalThis as Record<string, unknown>).performance;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;
  const prevHtmlBtn = (globalThis as Record<string, unknown>).HTMLButtonElement;
  const prevCanvas = (globalThis as Record<string, unknown>).HTMLCanvasElement;

  const docEl = new MiniElement('html');
  const root = new MiniElement('div');
  docEl.appendChild(root);

  const doc = {
    activeElement: null as MiniElement | null,
    documentElement: docEl,
    createElement: (tag: string) => new MiniElement(tag),
    querySelector: (sel: string) => root.querySelector(sel),
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win: Record<string, unknown> = {
    document: doc,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: () => 0,
    HTMLElement: MiniElement,
    HTMLButtonElement: MiniElement,
    HTMLCanvasElement: MiniElement,
    CanvasRenderingContext2D: undefined,
  };

  const g = globalThis as Record<string, unknown>;
  g.document = doc;
  g.window = win;
  g.HTMLElement = MiniElement;
  g.HTMLButtonElement = MiniElement;
  g.HTMLCanvasElement = MiniElement;
  g.requestAnimationFrame = () => 0;
  if (!g.performance) {
    g.performance = { now: () => 1000 };
  }

  const installProbe = new Function(PASSIVE_PROBE_SCRIPT);
  installProbe();
  const probe = win.__ncPlaytestProbe as { readonly readDom: () => DomSnapshot };

  return {
    root,
    readDom: () => probe.readDom(),
    restore() {
      if (prevDoc === undefined) delete g.document;
      else g.document = prevDoc;
      if (prevWin === undefined) delete g.window;
      else g.window = prevWin;
      if (prevPerf === undefined) delete g.performance;
      else g.performance = prevPerf;
      if (prevRaf === undefined) delete g.requestAnimationFrame;
      else g.requestAnimationFrame = prevRaf;
      if (prevHtmlEl === undefined) delete g.HTMLElement;
      else g.HTMLElement = prevHtmlEl;
      if (prevHtmlBtn === undefined) delete g.HTMLButtonElement;
      else g.HTMLButtonElement = prevHtmlBtn;
      if (prevCanvas === undefined) delete g.HTMLCanvasElement;
      else g.HTMLCanvasElement = prevCanvas;
    },
  };
}

// =============================================================================
// Controlled Probe + Mock CdpPage Harness for Finding #1 (Pause Cooldown Drain)
// =============================================================================

interface ProbeRuntimeHarness {
  readonly page: CdpPage;
  readonly tickRaf: (deltaMs: number) => void;
  readonly emitLongTask: (startTime: number, duration: number) => void;
  readonly fireKeydown: () => void;
  readonly setBattleHudVisible: (visible: boolean) => void;
  readonly getNow: () => number;
  readonly advanceNow: (ms: number) => void;
  readonly getProbe: () => {
    readonly markGameplayReady: () => number;
    readonly beginBattleEntry: (
      expectedTotalMs: number,
      exactHudThresholdMs: number,
      meta?: Record<string, unknown>,
    ) => number;
    readonly endBattleEntry: () => BattleEntryMetric | null;
    readonly getTelemetry: () => {
      readonly framePacing: FramePacingSummary;
      readonly longTasks: LongTaskSummary;
      readonly battleEntries: readonly BattleEntryMetric[];
    };
    readonly getPerfPauseState?: () => {
      readonly pauseDepth: number;
      readonly skipGameplayRafRemaining: number;
      readonly pauseActive: boolean;
      readonly pauseWindowCount: number;
    };
  };
}

function createProbeRuntimeHarness(options?: {
  readonly autoTickRafOnScreenshot?: boolean;
  readonly autoTickRafIntervalMs?: number;
  readonly stallRaf?: boolean;
}): ProbeRuntimeHarness {
  let nowMs = 1000;
  let rafQueue: Array<(ts: number) => void> = [];
  const keydownListeners: Array<() => void> = [];
  let longTaskObserverCb: ((list: { getEntries: () => Array<{ startTime: number; duration: number }> }) => void) | null =
    null;

  const minimapEl = { hidden: false };
  const bindingBarEl = {
    hidden: true,
    style: { opacity: '0', pointerEvents: 'none' },
  };
  const fakeDoc = {
    querySelector: (sel: string) => {
      if (sel === '.nc-minimap-panel') return minimapEl;
      if (sel === '.nc-binding-bar') return bindingBarEl;
      return null;
    },
    querySelectorAll: () => [],
  };

  class FakePerformanceObserver {
    private readonly cb: (list: { getEntries: () => Array<{ startTime: number; duration: number }> }) => void;
    constructor(cb: (list: { getEntries: () => Array<{ startTime: number; duration: number }> }) => void) {
      this.cb = cb;
    }
    observe(opts: { type?: string; entryTypes?: readonly string[] }): void {
      if (opts.type === 'longtask' || opts.entryTypes?.includes('longtask')) {
        longTaskObserverCb = this.cb;
      }
    }
  }

  const fakePerformance = { now: () => nowMs };
  const fakeRaf = (cb: (ts: number) => void): number => {
    rafQueue.push(cb);
    return rafQueue.length;
  };
  const fakeWin: Record<string, unknown> = {
    document: fakeDoc,
    performance: fakePerformance,
    requestAnimationFrame: fakeRaf,
    PerformanceObserver: FakePerformanceObserver,
    addEventListener: (type: string, fn: () => void) => {
      if (type === 'keydown') {
        keydownListeners.push(fn);
      }
    },
    removeEventListener: () => {},
  };

  const install = new Function(
    'window',
    'document',
    'performance',
    'requestAnimationFrame',
    'PerformanceObserver',
    'setTimeout',
    'clearTimeout',
    PASSIVE_PROBE_SCRIPT,
  );
  install(fakeWin, fakeDoc, fakePerformance, fakeRaf, FakePerformanceObserver, setTimeout, clearTimeout);

  const tickRaf = (deltaMs: number): void => {
    nowMs += deltaMs;
    const batch = rafQueue;
    rafQueue = [];
    for (const cb of batch) {
      cb(nowMs);
    }
  };

  const emitLongTask = (startTime: number, duration: number): void => {
    if (longTaskObserverCb !== null) {
      longTaskObserverCb({
        getEntries: () => [{ startTime, duration }],
      });
    }
  };

  const autoTickIntervalMs = options?.autoTickRafIntervalMs ?? 16.67;

  const mockPage = {
    async evaluate<T>(expression: string, awaitPromise = false): Promise<T> {
      const fn = new Function(
        'window',
        'document',
        'performance',
        'requestAnimationFrame',
        `return (${expression});`,
      );
      const raw = fn(fakeWin, fakeDoc, fakePerformance, fakeRaf);
      if (awaitPromise && raw && typeof (raw as Promise<T>).then === 'function') {
        // Drive rAF ticks while awaiting the in-browser promise unless stallRaf is enabled.
        if (options?.stallRaf !== true) {
          let settled = false;
          let resolvedValue: T | undefined;
          let rejectedErr: unknown;
          let hasErr = false;
          (raw as Promise<T>).then(
            (v) => {
              settled = true;
              resolvedValue = v;
            },
            (e) => {
              settled = true;
              hasErr = true;
              rejectedErr = e;
            },
          );
          for (let guard = 0; guard < 16 && !settled; guard += 1) {
            await Promise.resolve();
            if (settled) break;
            tickRaf(autoTickIntervalMs);
            await Promise.resolve();
          }
          if (hasErr) throw rejectedErr;
          if (settled) return resolvedValue as T;
        }
        return await (raw as Promise<T>);
      }
      // Mirror real CDP Runtime.evaluate(awaitPromise = false): do NOT await returned Promise!
      return raw as T;
    },
    async captureScreenshot(_outPath: string): Promise<void> {
      // Simulate real Chrome screenshot capture taking ~90ms while paused
      nowMs += 90;
      if (options?.autoTickRafOnScreenshot !== false) {
        tickRaf(16.67);
      }
    },
  } as unknown as CdpPage;

  // Prime rAF baseline and mark gameplay ready
  tickRaf(16.67);
  const probe = fakeWin.__ncPlaytestProbe as ProbeRuntimeHarness['getProbe'] extends () => infer R
    ? R
    : never;
  probe.markGameplayReady();
  tickRaf(16.67);

  return {
    page: mockPage,
    tickRaf,
    emitLongTask,
    fireKeydown: () => {
      for (const fn of keydownListeners) fn();
    },
    setBattleHudVisible: (visible: boolean) => {
      minimapEl.hidden = visible;
      bindingBarEl.hidden = !visible;
      bindingBarEl.style.opacity = visible ? '' : '0';
      bindingBarEl.style.pointerEvents = visible ? '' : 'none';
    },
    getNow: () => nowMs,
    advanceNow: (ms: number) => {
      nowMs += ms;
    },
    getProbe: () => probe,
  };
}

// =============================================================================
// Tests
// =============================================================================

describe('Round 10 Regression Guards — Strict Audit R8 Findings #1, #2, #3 (2333682)', () => {
  let mountedEnv: MountedUiEnv | null = null;

  afterEach(() => {
    mountedEnv?.restore();
    mountedEnv = null;
  });

  it('Finding #1 [P0]: captureTaggedScreenshot() & resumePerfRecording(page) drain 2-rAF cooldown BEFORE returning so immediate Turn-1 / Elite-Trial battle entry frames & LongTasks are NEVER swallowed', async () => {
    const h = createProbeRuntimeHarness();
    const probe = h.getProbe();

    // Execute REAL captureTaggedScreenshot (exact production path before Elite Trial accept or Turn 1)
    const pauseStart = h.getNow();
    const outPath = await captureTaggedScreenshot(h.page, 'D:/learn-data/.tmp/fake-shots', 'seed42', 'elite-trial');
    expect(outPath).toContain('seed42-elite-trial.png');
    // Negative control: a LongTask that occurred *during* the paused screenshot capture MUST be filtered out
    h.emitLongTask(pauseStart + 10, 65);

    // Immediately upon return (0 extra rAFs!), pause window MUST already be completely drained & closed
    expect(typeof probe.getPerfPauseState).toBe('function');
    const pauseState = probe.getPerfPauseState!();
    expect(pauseState.pauseDepth).toBe(0);
    expect(pauseState.skipGameplayRafRemaining).toBe(0);
    expect(pauseState.pauseActive).toBe(false);
    expect(pauseState.pauseWindowCount).toBe(1);

    // Immediately launch battle entry + keypress + emit 75ms frame spike & 70ms cold-VFX LongTask on rAF #1!
    probe.beginBattleEntry(1020, 820, { floor: 2, isBoss: false, speciesId: 'echo_warden' });
    h.fireKeydown();
    h.setBattleHudVisible(true);
    const ltStart = h.getNow() + 1;
    h.tickRaf(75);
    h.emitLongTask(ltStart, 70);
    h.tickRaf(16.67);
    const entry = probe.endBattleEntry();

    const telemetry = probe.getTelemetry();
    // NONE of these may be silently dropped by an undrained post-pause cooldown window!
    expect(telemetry.framePacing.over50ms).toBe(1);
    expect(telemetry.framePacing.maxFrameMs).toBeGreaterThanOrEqual(75);
    expect(telemetry.longTasks.gameplayCount).toBe(1);
    expect(telemetry.longTasks.gameplayMaxMs).toBe(70);
    expect(entry).not.toBeNull();
    expect(entry!.frameCount).toBe(2);
    expect(entry!.framesOver50ms).toBe(1);
    expect(entry!.maxFrameMs).toBeGreaterThanOrEqual(75);
    expect(entry!.longTasksCount).toBe(1);
    expect(entry!.longTasksMaxMs).toBe(70);
    // Entrance duration must reflect full ~91.67ms elapsed, NEVER shortened by a dangling pause window
    expect(entry!.entranceDurationMs).toBeGreaterThanOrEqual(90);
  });

  it('Finding #1 [P0] edge cases: nested pausePerfRecording resolves immediately until outermost resume, and stalled rAF closes pause window cleanly on timeout', async () => {
    const h = createProbeRuntimeHarness();
    const probe = h.getProbe();

    // Nested pause: depth 0 -> 1 -> 2 -> 1 (must NOT drain yet) -> 0 (MUST drain 2 rAFs)
    await pausePerfRecording(h.page);
    await pausePerfRecording(h.page);
    expect(probe.getPerfPauseState!().pauseDepth).toBe(2);

    await resumePerfRecording(h.page);
    expect(probe.getPerfPauseState!().pauseDepth).toBe(1);
    expect(probe.getPerfPauseState!().pauseActive).toBe(true);

    await resumePerfRecording(h.page);
    expect(probe.getPerfPauseState!().pauseDepth).toBe(0);
    expect(probe.getPerfPauseState!().skipGameplayRafRemaining).toBe(0);
    expect(probe.getPerfPauseState!().pauseActive).toBe(false);

    // Stalled rAF failsafe: even if rAF stops firing, resumePerfRecording times out cleanly and closes pause
    const stalled = createProbeRuntimeHarness({ stallRaf: true, autoTickRafOnScreenshot: false });
    await pausePerfRecording(stalled.page);
    await resumePerfRecording(stalled.page, 60);
    const stState = stalled.getProbe().getPerfPauseState!();
    expect(stState.pauseDepth).toBe(0);
    expect(stState.skipGameplayRafRemaining).toBe(0);
    expect(stState.pauseActive).toBe(false);
    expect(stState.pauseWindowCount).toBe(1);
  });

  it('Finding #2 [P1] + #3 [P1]: real mountHud + projectRunStateToViewModel + PASSIVE_PROBE_SCRIPT enforce 1:1 secretRoomMode anti-spoiler parity across all 5 states', () => {
    mountedEnv = installMountedUiEnv();
    const hud = mountHud(mountedEnv.root as unknown as HTMLElement);

    const renderAndRead = (state: RunState): DomSnapshot => {
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      hud.update(vm);
      return mountedEnv!.readDom();
    };

    // State 1: Default 9-mode (`secretRoomMode` OFF) -> 0 secret room chips
    const defaultRun = createShadowRun(42, 5);
    expect(defaultRun.secretRoomMode).not.toBe(true);
    const domDefault = renderAndRead(defaultRun);
    expect(domDefault.floorTelemetrySecretRoomCount).toBe(0);
    expect(verifyDomMatchesShadow(domDefault, defaultRun)).toEqual([]);
    expect(
      verifyDomMatchesShadow(
        { ...domDefault, floorTelemetrySecretRoomCount: 1 },
        defaultRun,
      ).some((e) => e.includes('floor telemetry secret room count')),
    ).toBe(true);

    // Find a seed with a Floor 1 secretRoom under `secretRoomMode: true`
    let secretRun: RunState | null = null;
    for (let s = 1; s <= 50; s += 1) {
      const cand = createShadowRun(s, 5, { secretRoomMode: true });
      if ((cand.dungeon.secretRooms?.length ?? 0) > 0) {
        secretRun = cand;
        break;
      }
    }
    expect(secretRun).not.toBeNull();
    expect(secretRun!.secretRoomMode).toBe(true);
    const sr = secretRun!.dungeon.secretRooms![0]!;
    const width = secretRun!.dungeon.width;
    const wallIdx = sr.crackedWallPos.y * width + sr.crackedWallPos.x;
    const posIdx = sr.pos.y * width + sr.pos.x;

    // State 2: Unrevealed secret room whose crackedWallPos is UNEXPLORED/HIDDEN (strict anti-spoiler!)
    const hiddenExplored = [...secretRun!.dungeon.explored];
    const hiddenVisible = [...secretRun!.dungeon.visible];
    hiddenExplored[wallIdx] = false;
    hiddenVisible[wallIdx] = false;
    hiddenExplored[posIdx] = false;
    hiddenVisible[posIdx] = false;
    const stateHidden: RunState = {
      ...secretRun!,
      dungeon: { ...secretRun!.dungeon, explored: hiddenExplored, visible: hiddenVisible },
    };
    const domHidden = renderAndRead(stateHidden);
    expect(domHidden.floorTelemetrySecretRoomCount).toBe(0);
    expect(verifyDomMatchesShadow(domHidden, stateHidden)).toEqual([]);
    expect(serializeDomCheckpoint('sr-hidden', domHidden)).not.toContain(':sr=');
    expect(
      verifyDomMatchesShadow(
        { ...domHidden, floorTelemetrySecretRoomCount: 1 },
        stateHidden,
      ).some((e) => e.includes('floor telemetry secret room count')),
    ).toBe(true);

    // State 3: Unrevealed secret room whose crackedWallPos IS EXPLORED -> chip shows "暗室 1"
    const exploredWall = [...hiddenExplored];
    exploredWall[wallIdx] = true;
    const stateWallKnown: RunState = {
      ...stateHidden,
      dungeon: { ...stateHidden.dungeon, explored: exploredWall },
    };
    const domWallKnown = renderAndRead(stateWallKnown);
    expect(domWallKnown.floorTelemetrySecretRoomCount).toBe(1);
    expect(verifyDomMatchesShadow(domWallKnown, stateWallKnown)).toEqual([]);
    expect(serializeDomCheckpoint('sr-wall-known', domWallKnown)).toContain(':sr=1');
    expect(
      verifyDomMatchesShadow(
        { ...domWallKnown, floorTelemetrySecretRoomCount: 0 },
        stateWallKnown,
      ).some((e) => e.includes('floor telemetry secret room count')),
    ).toBe(true);

    // State 4: Revealed (via real sim bump into crackedWallPos) & unclaimed -> chip still "暗室 1" (anchor = sr.pos)
    const dirs: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
      { dir: 'up', dx: 0, dy: -1 },
      { dir: 'down', dx: 0, dy: 1 },
      { dir: 'left', dx: -1, dy: 0 },
      { dir: 'right', dx: 1, dy: 0 },
    ];
    let adjPos: Point | null = null;
    let bumpDir: Direction | null = null;
    for (const d of dirs) {
      const nx = sr.crackedWallPos.x - d.dx;
      const ny = sr.crackedWallPos.y - d.dy;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < width &&
        ny < secretRun!.dungeon.height &&
        secretRun!.dungeon.tiles[ny * width + nx] !== 'wall' &&
        !sr.chamberTiles.some((ct) => ct.x === nx && ct.y === ny)
      ) {
        adjPos = { x: nx, y: ny };
        bumpDir = d.dir;
        break;
      }
    }
    expect(adjPos).not.toBeNull();
    expect(bumpDir).not.toBeNull();

    const preBumpState: RunState = {
      ...stateWallKnown,
      dungeon: {
        ...stateWallKnown.dungeon,
        playerPos: adjPos!,
        encounters: stateWallKnown.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    const revealedState = step(preBumpState, { type: 'move', dir: bumpDir! }, CONTENT_PACK);
    expect(revealedState.lastEvents.some((ev) => ev.type === 'secret_room_revealed')).toBe(true);
    const revealedNode = revealedState.dungeon.secretRooms!.find((n) => n.id === sr.id)!;
    expect(revealedNode.revealed).toBe(true);
    expect(revealedNode.claimed).toBe(false);
    // Ensure revealed chamber sr.pos is explored (as FOV reveals it)
    const revExplored = [...revealedState.dungeon.explored];
    revExplored[posIdx] = true;
    const revealedKnownState: RunState = {
      ...revealedState,
      dungeon: { ...revealedState.dungeon, explored: revExplored },
    };
    const domRevealed = renderAndRead(revealedKnownState);
    expect(domRevealed.floorTelemetrySecretRoomCount).toBe(1);
    expect(verifyDomMatchesShadow(domRevealed, revealedKnownState)).toEqual([]);
    expect(
      verifyDomMatchesShadow(
        { ...domRevealed, floorTelemetrySecretRoomCount: 0 },
        revealedKnownState,
      ).some((e) => e.includes('floor telemetry secret room count')),
    ).toBe(true);

    // State 5: Claimed -> chip disappears (`floorTelemetrySecretRoomCount === 0`)
    const claimedState: RunState = {
      ...revealedKnownState,
      dungeon: {
        ...revealedKnownState.dungeon,
        secretRooms: revealedKnownState.dungeon.secretRooms!.map((n) =>
          n.id === sr.id ? { ...n, claimed: true } : n,
        ),
      },
    };
    const domClaimed = renderAndRead(claimedState);
    expect(domClaimed.floorTelemetrySecretRoomCount).toBe(0);
    expect(verifyDomMatchesShadow(domClaimed, claimedState)).toEqual([]);
    expect(serializeDomCheckpoint('sr-claimed', domClaimed)).not.toContain(':sr=');
    expect(
      verifyDomMatchesShadow(
        { ...domClaimed, floorTelemetrySecretRoomCount: 1 },
        claimedState,
      ).some((e) => e.includes('floor telemetry secret room count')),
    ).toBe(true);
  });

  it('Finding #2 [P1]: decideExploreAction routes to secret room cracked wall, bumps to reveal, and steps onto sr.pos to claim with zero loops', () => {
    let secretRun: RunState | null = null;
    for (let s = 1; s <= 50; s += 1) {
      const cand = createShadowRun(s, 5, { secretRoomMode: true });
      if ((cand.dungeon.secretRooms?.length ?? 0) > 0) {
        secretRun = cand;
        break;
      }
    }
    expect(secretRun).not.toBeNull();
    // Clear shrines/vaults/altars/trials/encounters so explore AI cleanly demonstrates secret-room lifecycle
    let state: RunState = {
      ...secretRun!,
      dungeon: {
        ...secretRun!.dungeon,
        shrines: secretRun!.dungeon.shrines.map((s) => ({ ...s, claimed: true })),
        vaults: (secretRun!.dungeon.vaults ?? []).map((v) => ({ ...v, opened: true })),
        altars: (secretRun!.dungeon.altars ?? []).map((a) => ({ ...a, used: true })),
        eliteTrials: (secretRun!.dungeon.eliteTrials ?? []).map((t) => ({ ...t, resolved: true })),
        encounters: secretRun!.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };

    let sawReveal = false;
    let sawClaim = false;
    let sawIgnored = false;
    for (let i = 0; i < 60 && !sawClaim; i += 1) {
      const plan = decideExploreAction(state, {
        stepsOnFloor: i,
        battlesOnFloor: 1,
        avoidEncounters: true,
      });
      state = step(state, plan.simInput, CONTENT_PACK);
      if (state.lastEvents.some((ev) => ev.type === 'action_ignored')) {
        sawIgnored = true;
      }
      if (state.lastEvents.some((ev) => ev.type === 'secret_room_revealed')) {
        sawReveal = true;
      }
      if (state.lastEvents.some((ev) => ev.type === 'secret_room_claimed')) {
        sawClaim = true;
      }
    }

    expect(sawIgnored).toBe(false);
    expect(sawReveal).toBe(true);
    expect(sawClaim).toBe(true);
    expect(state.dungeon.secretRooms!.every((sr) => sr.revealed && sr.claimed)).toBe(true);
  });

  it('Finding #2 [P1]: findFloor1WalkCorridor treats unrevealed crackedWallPos overshoot as a hazard so runWalkBurst never desyncs stepsTaken', () => {
    const base = createShadowRun(42, 5, { secretRoomMode: true });
    // Build a minimal deterministic 9x9 Floor 1 layout from player start (1,4) with a single-step
    // approach to (2,4), then TWO identical-length 3-tile corridors:
    // - Right (3,4)->(4,4)->(5,4): terminates at an UNREVEALED crackedWallPos at (6,4) -> overshootHazard!
    // - Down  (2,5)->(2,6)->(2,7): terminates at a normal solid wall at (2,8) -> safe!
    // Note: starting from (1,4) makes `right` from (1,4) length 4 (into crackedWallPos!) vs `down` from (2,4) length 3,
    // so WITHOUT crackedWallPos hazard penalty, `right` scores much higher (+125 vs lower) and wins!
    // WITH crackedWallPos hazard penalty (-120), `right` is penalized and `down` (solid wall) wins!
    const width = 9;
    const height = 9;
    const tiles: RunState['dungeon']['tiles'][number][] = new Array(width * height).fill('wall');
    const explored: boolean[] = new Array(width * height).fill(true);
    const visible: boolean[] = new Array(width * height).fill(true);
    const setFloor = (x: number, y: number): void => {
      tiles[y * width + x] = 'floor';
    };
    // Start (2,4), right corridor (3,4)..(5,4) ending at cracked wall (6,4) + secret chamber (7,4),
    // and down corridor (2,5)..(2,7) ending at solid wall (2,8), plus 1-tile spur (2,3) for single-step approach!
    setFloor(2, 3);
    for (let x = 2; x <= 5; x += 1) setFloor(x, 4);
    setFloor(7, 4);
    for (let y = 5; y <= 7; y += 1) setFloor(2, y);

    const syntheticSecretRoom: SecretRoomNode = {
      id: 'sr_f1_hazard',
      kind: 'relic_cache',
      pos: { x: 7, y: 4 },
      crackedWallPos: { x: 6, y: 4 },
      chamberTiles: [{ x: 7, y: 4 }],
      revealed: false,
      claimed: false,
    };
    const syntheticState: RunState = {
      ...base,
      secretRoomMode: true,
      dungeon: {
        ...base.dungeon,
        width,
        height,
        tiles,
        explored,
        visible,
        playerPos: { x: 2, y: 3 },
        stairsPos: { x: 2, y: 3 },
        encounters: [],
        shrines: [],
        sanctuaries: [],
        vaults: [],
        traps: [],
        altars: [],
        eliteTrials: [],
        secretRooms: [syntheticSecretRoom],
      },
    };

    const plan = findFloor1WalkCorridor(syntheticState);
    expect(plan).not.toBeNull();
    // From (2,3) -> approach down to (2,4): `down` has 3 tiles ending at solid wall (2,8) with 0 hazard,
    // while `right` has 3 tiles ending at unrevealed crackedWallPos (6,4) -> MUST NOT pick `right`!
    expect(plan!.holdDir).not.toBe('right');
    // And verify the chosen hold corridor never reveals or claims a secret room even on +1 overshoot step!
    let cur = syntheticState;
    for (const dir of [...plan!.approachMoves, ...plan!.singleStepMoves]) {
      cur = step(cur, { type: 'move', dir }, CONTENT_PACK);
      expect(cur.lastEvents.some((ev) => ev.type === 'secret_room_revealed' || ev.type === 'secret_room_claimed')).toBe(false);
    }
    for (let k = 0; k <= plan!.holdMaxTiles; k += 1) {
      cur = step(cur, { type: 'move', dir: plan!.holdDir }, CONTENT_PACK);
      expect(cur.lastEvents.some((ev) => ev.type === 'secret_room_revealed' || ev.type === 'secret_room_claimed')).toBe(false);
    }
  });

  it('Finding #2 [P1]: CLI --secret-room / --no-secret-room, query serialization round-trip through parseSecretRoomModeQuery, and resolveModeSummary', () => {
    const defaultOpts = parseCliArgs([]);
    expect((defaultOpts as { secretRoomMode?: boolean }).secretRoomMode).toBe(false);

    const enabledOpts = parseCliArgs(['--secret-room']);
    expect((enabledOpts as { secretRoomMode?: boolean }).secretRoomMode).toBe(true);

    const disabledOpts = parseCliArgs(['--secret-room', '--no-secret-room']);
    expect((disabledOpts as { secretRoomMode?: boolean }).secretRoomMode).toBe(false);

    const query = serializeBrowserRunModeQuery(DEFAULT_BROWSER_RUN_MODE_FLAGS, {
      secretRoomMode: true,
    } as Parameters<typeof serializeBrowserRunModeQuery>[1]);
    expect(query).toBe('secretRoom=1');
    expect(parseSecretRoomModeQuery(`?${query}`)).toBe(true);

    const bothQuery = serializeBrowserRunModeQuery(DEFAULT_BROWSER_RUN_MODE_FLAGS, {
      altarMode: true,
      secretRoomMode: true,
    } as Parameters<typeof serializeBrowserRunModeQuery>[1]);
    expect(bothQuery).toBe('altar=1&secretRoom=1');
    expect(parseSecretRoomModeQuery(`?${bothQuery}`)).toBe(true);

    const summary9Secret = resolveModeSummary({
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      battleRewardMode: true,
      relicSynergyMode: true,
      eliteTrialMode: true,
      secretRoomMode: true,
    } as Parameters<typeof resolveModeSummary>[0]);
    expect(summary9Secret).toContain('default-9+secretRoom');
    expect(summary9Secret).toContain('secretRoom');

    const summary11 = resolveModeSummary({
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      battleRewardMode: true,
      relicSynergyMode: true,
      eliteTrialMode: true,
      altarMode: true,
      secretRoomMode: true,
    } as Parameters<typeof resolveModeSummary>[0]);
    expect(summary11).toContain('default-9+altar+secretRoom');
  });
});
