/**
 * Round 10 + Audit R9 Regression Guards (`HEAD` merged with `github/main @ cdac3cb` default 11-mode):
 * - Finding #1 [P0] + QA-R9-05/06/07/08: `captureTaggedScreenshot()` / `resumePerfRecording(page)`
 *   drains 2-rAF cooldown with `awaitPromise: true`; `settleBeforeMs` runs BEFORE `pausePerfRecording`;
 *   `waitResumeSettled` timeout & `resetPerfBuffers` both reset `prevRafTs = null` (zero fake stall leak);
 *   zero real `setTimeout` timer flakes (`vi.useFakeTimers`).
 * - Finding #2 [P1] + QA-R9-01/02/03/04: 11-mode default (`altarMode` + `secretRoomMode`) CLI/query/summary
 *   round-trip through live `resolveBrowserRunModeFlags`, anti-spoiler `.nc-floor-chip--secret-room` real-DOM
 *   parity, `6b2` interior bounds `1..w-2` + 4F `corrode_tide` warning guard, `findFloor1WalkCorridor`
 *   cracked-wall hazard exclusion, and 11-mode `shouldAcceptBloodPactAltar` safety thresholds.
 * - Bonus QA-R9-10 [P0]: Multi-phase boss Phase-1 pact lock (`cdac3cb` `isBossPhaseLockedForPact`)
 *   real-DOM `mountHud` + `verifyDomMatchesShadow` + `decideBattleAction` parity.
 */

import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../../src/data/content-pack';
import { resolveEffectiveMotionMode } from '../../src/scenes/sceneHelpers';
import {
  DEFAULT_BROWSER_RUN_MODE_FLAGS,
  resolveBrowserRunModeFlags,
} from '../../src/save/browserModes';
import {
  buildHubRunLoadout,
  createDefaultMetaProgress,
  evaluateMetaProgress,
} from '../../src/save/progression';
import { getBossArchetypeSpec } from '../../src/sim/boss/registry';
import {
  step,
  type CreatureInstance,
  type Direction,
  type Point,
  type RelicDef,
  type RunState,
  type SecretRoomNode,
} from '../../src/sim/index';
import { mountAltarOfferModal } from '../../src/ui/altarOfferModal';
import { mountHud } from '../../src/ui/hud';
import { projectRunStateToViewModel } from '../../src/ui/liveAdapter';
import { mountPactReplaceModal } from '../../src/ui/pactReplaceModal';
import { mountSanctuaryModal } from '../../src/ui/sanctuaryModal';
import { mountShrineOfferModal } from '../../src/ui/shrineOfferModal';
import { mountVaultOfferModal } from '../../src/ui/vaultOfferModal';
import type { CdpPage } from '../../tools/playtest/cdp';
import {
  BATTLE_SAME_ACTION_MIN_GAP_NORMAL_MS,
  BATTLE_SAME_ACTION_MIN_GAP_REDUCED_MS,
  BattleSameActionCadenceTracker,
  PHASER_STARTUP_COOLDOWN_RAF_LIMIT,
  captureTaggedScreenshot,
  computeMedianRafPeriodMs,
  isR48PactSetupHint,
  resolveBattleSameActionCadenceWaitMs,
  resolveLowHzStartupExtraCadenceFrames,
  resolveStepSyncTimeoutMs,
  serializeBattleTurnActionSignature,
  serializeDomCheckpoint,
  verifyPactReplaceRecommendedSlot,
  waitForBattleSameActionCadence,
} from '../../tools/playtest/playthrough';
import { validateSettlementUnlockContracts } from '../../tools/playtest/campaign';
import {
  PASSIVE_PROBE_SCRIPT,
  aggregateProbeTelemetry,
  pausePerfRecording,
  resumePerfRecording,
  resumePerfRecordingWithStatus,
  type BattleEntryMetric,
  type DomSnapshot,
  type FramePacingSummary,
  type LongTaskSummary,
  type ProbeTelemetrySegment,
  type UiLayoutOverflowSample,
} from '../../tools/playtest/probe';
import {
  formatCampaignSuiteHeaderLines,
  parseCliArgs,
  resolveModeSummary,
} from '../../tools/playtest/run';
import {
  BattleUiMirror,
  chooseBestShrineOptionIndex,
  createShadowRun,
  decideBattleAction,
  decideExploreAction,
  findFloor1WalkCorridor,
  resolveEngineExpectedPactReplaceSlot,
  resolveRecommendedPactReplaceSlot,
  serializeBrowserRunModeQuery,
  shouldAcceptBloodPactAltar,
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
  public clientWidth = 0;
  public scrollWidth = 0;
  public clientHeight = 0;
  public scrollHeight = 0;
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
  readonly readDom: (includeLayoutCheck?: boolean) => DomSnapshot;
  readonly readUiLayoutOverflows: () => readonly UiLayoutOverflowSample[];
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
    getComputedStyle: (el: MiniElement) => ({
      overflowX: el?.style?.overflowX || 'visible',
      overflowY: el?.style?.overflowY || 'visible',
    }),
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
  const probe = win.__ncPlaytestProbe as {
    readonly readDom: (includeLayoutCheck?: boolean) => DomSnapshot;
    readonly readUiLayoutOverflows: () => readonly UiLayoutOverflowSample[];
  };

  return {
    root,
    readDom: (includeLayoutCheck = false) => probe.readDom(includeLayoutCheck),
    readUiLayoutOverflows: () => probe.readUiLayoutOverflows(),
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
// Controlled Probe + Mock CdpPage Harness for Probe/Pause/Reset Tests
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
    readonly resetPerfBuffers: () => boolean;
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
      readonly resumeTimeoutCount?: number;
    };
  };
}

function createProbeRuntimeHarness(options?: {
  readonly autoTickRafOnScreenshot?: boolean;
  readonly screenshotDurationMs?: number;
  readonly autoTickRafIntervalMs?: number;
  readonly rafTimestampOffsetMs?: number;
  readonly stallRaf?: boolean;
  readonly onScreenshotCapture?: () => void;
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

  const rafTimestampOffsetMs = options?.rafTimestampOffsetMs ?? 0;
  const tickRaf = (deltaMs: number): void => {
    nowMs += deltaMs;
    const batch = rafQueue;
    rafQueue = [];
    for (const cb of batch) {
      cb(nowMs + rafTimestampOffsetMs);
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
  const screenshotDurationMs = options?.screenshotDurationMs ?? 120;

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
      return raw as T;
    },
    async captureScreenshot(_outPath: string): Promise<void> {
      options?.onScreenshotCapture?.();
      nowMs += screenshotDurationMs;
      if (options?.autoTickRafOnScreenshot === true) {
        tickRaf(16.67);
      }
    },
  } as unknown as CdpPage;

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

describe('Round 10 + Audit R9 Regression Guards (11-Mode Default, Probe Integrity, Secret Room & Phase-1 Boss Lock)', () => {
  let mountedEnv: MountedUiEnv | null = null;
  let activeHud: { destroy(): void } | null = null;

  afterEach(() => {
    activeHud?.destroy();
    activeHud = null;
    mountedEnv?.restore();
    mountedEnv = null;
    vi.useRealTimers();
  });

  it('Finding #1 [P0] + QA-R9-05: captureTaggedScreenshot() with zero rAFs during 120ms PNG readback excludes the 120ms pause delta yet drains cooldown BEFORE returning so immediate Turn-1 / Elite-Trial spikes are recorded', async () => {
    // autoTickRafOnScreenshot: false ensures the 120ms PNG capture spans directly into rAF #1 of resume!
    const h = createProbeRuntimeHarness({
      autoTickRafOnScreenshot: false,
      screenshotDurationMs: 120,
    });
    const probe = h.getProbe();

    const pauseStart = h.getNow();
    const outPath = await captureTaggedScreenshot(
      h.page,
      'D:/learn-data/.tmp/fake-shots',
      'seed42',
      'elite-trial',
    );
    expect(outPath).toContain('seed42-elite-trial.png');
    // Negative control: a LongTask that occurred *during* the paused screenshot capture MUST be filtered out
    h.emitLongTask(pauseStart + 10, 65);

    const pauseState = probe.getPerfPauseState!();
    expect(pauseState.pauseDepth).toBe(0);
    expect(pauseState.skipGameplayRafRemaining).toBe(0);
    expect(pauseState.pauseActive).toBe(false);
    expect(pauseState.pauseWindowCount).toBe(1);
    // 120ms screenshot readback delta MUST NOT leak into gameplayFrameDeltas
    expect(probe.getTelemetry().framePacing.over50ms).toBe(0);

    // Immediately launch battle entry + keypress + emit 75ms frame spike & 70ms cold-VFX LongTask on next rAF!
    probe.beginBattleEntry(1020, 820, { floor: 2, isBoss: false, speciesId: 'echo_warden' });
    h.fireKeydown();
    h.setBattleHudVisible(true);
    const ltStart = h.getNow() + 1;
    h.tickRaf(75);
    h.emitLongTask(ltStart, 70);
    h.tickRaf(16.67);
    const entry = probe.endBattleEntry();

    const telemetry = probe.getTelemetry();
    expect(telemetry.framePacing.over50ms).toBe(1);
    expect(telemetry.framePacing.maxFrameMs).toBeGreaterThanOrEqual(75);
    expect(telemetry.framePacing.maxFrameMs).toBeLessThan(100);
    expect(telemetry.longTasks.gameplayCount).toBe(1);
    expect(telemetry.longTasks.gameplayMaxMs).toBe(70);
    expect(entry).not.toBeNull();
    expect(entry!.frameCount).toBe(2);
    expect(entry!.framesOver50ms).toBe(1);
    expect(entry!.maxFrameMs).toBeGreaterThanOrEqual(75);
    expect(entry!.longTasksCount).toBe(1);
    expect(entry!.longTasksMaxMs).toBe(70);
    expect(entry!.entranceDurationMs).toBeGreaterThanOrEqual(90);
  });

  it('QA-R9-05 + QA-R9-06 [P0]: nested pause, fake-timer stalled-rAF timeout failsafe resets prevRafTs so the next rAF NEVER injects a fake 600ms+ gameplay stall', async () => {
    vi.useFakeTimers();
    const h = createProbeRuntimeHarness();
    const probe = h.getProbe();

    // Nested pause: depth 0 -> 1 -> 2 -> 1 (stays paused) -> 0 (drains 2 rAFs)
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

    // QA-R9-06 [P0] + Audit a7ef3e7f #2/#4: rAF stalls across pause + 600ms timeout -> deterministic
    // fake timer triggers failsafe, surfaces drainedByRaf=false AND increments resumeTimeoutCount!
    const stalled = createProbeRuntimeHarness({ stallRaf: true, autoTickRafOnScreenshot: false });
    await pausePerfRecording(stalled.page);
    stalled.advanceNow(600);
    const resumePromise = resumePerfRecordingWithStatus(stalled.page, 600);
    await vi.advanceTimersByTimeAsync(600);
    const drainedByRaf = await resumePromise;
    expect(drainedByRaf).toBe(false);

    const stState = stalled.getProbe().getPerfPauseState!();
    expect(stState.pauseDepth).toBe(0);
    expect(stState.skipGameplayRafRemaining).toBe(0);
    expect(stState.pauseActive).toBe(false);
    expect(stState.pauseWindowCount).toBe(1);
    expect(stState.resumeTimeoutCount).toBe(1);

    // Next rAF after recovery (10ms later, then steady 16.67ms): MUST NOT synthesize a 610ms+ fake stall!
    stalled.tickRaf(10);
    stalled.tickRaf(16.67);
    const fp = stalled.getProbe().getTelemetry().framePacing;
    expect(fp.over50ms).toBe(0);
    expect(fp.maxFrameMs).toBeLessThan(25);
  });

  it('Audit cea7679f #3 & a7ef3e7f #2/#4 [P1]: single-rAF resume drain preserves immediate live frame & LongTask, clock-skew ts < performance.now() still filters pause LongTasks, pre-pause LongTask ending 0.1ms past pauseStart is NOT erased, and boundary-spanning LongTask counts as gameplay', async () => {
    // (a) Clock skew (BeginMainFrame ts lags performance.now() by -15ms):
    //     Pause LongTask inside [pauseStart, resumeNow] MUST still be filtered via performance.now() domain,
    //     while a real pre-pause gameplay LongTask ending 0.1ms past pauseStart MUST NOT be erased,
    //     AND the very FIRST unpaused live frame (rAF #2) after single-frame skip MUST record stalls & LongTasks!
    const h = createProbeRuntimeHarness({
      autoTickRafOnScreenshot: false,
      screenshotDurationMs: 100,
      rafTimestampOffsetMs: -15,
    });
    const probe = h.getProbe();

    const pauseStart = h.getNow();
    // Pre-pause real gameplay LongTask ending 0.1ms past pauseStart (59.9ms before pause, 0.1ms overlap): MUST be kept!
    h.emitLongTask(pauseStart - 59.9, 60);

    await pausePerfRecording(h.page);
    h.advanceNow(100);
    // Genuine screenshot-pause LongTask strictly inside [pauseStart, resumeNow]: MUST be filtered!
    h.emitLongTask(pauseStart + 15, 70);

    // Call raw resumePerfRecording() directly so we control rAF #1 (pause-spanning) vs rAF #2 (first live frame!)
    await h.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    expect(probe.getPerfPauseState!().skipGameplayRafRemaining).toBe(1);
    expect(probe.getPerfPauseState!().pauseActive).toBe(true);

    // rAF #1 skips ONLY the 100ms pause-spanning delta and closes the window at max(pauseStart, resumeNow, ts1)
    h.tickRaf(16.67);
    expect(probe.getPerfPauseState!().skipGameplayRafRemaining).toBe(0);
    expect(probe.getPerfPauseState!().pauseActive).toBe(false);
    expect(probe.getPerfPauseState!().pauseWindowCount).toBe(1);
    // rAF #2 is a REAL 78ms live stall + 68ms LongTask -> MUST be recorded!
    const postResumeLtStart = h.getNow() + 1;
    h.tickRaf(78);
    h.emitLongTask(postResumeLtStart, 68);

    const tel = probe.getTelemetry();
    expect(tel.framePacing.over50ms).toBe(1);
    expect(tel.framePacing.maxFrameMs).toBeGreaterThanOrEqual(78);
    expect(tel.framePacing.maxFrameMs).toBeLessThan(100);
    // Both pre-pause 60ms LongTask AND immediate post-resume 68ms LongTask MUST be kept (pause 70ms filtered)
    expect(tel.longTasks.gameplayCount).toBe(2);
    expect(tel.longTasks.gameplayMaxMs).toBe(68);

    // (b) Boundary-spanning LongTask (`startTime < gameplayReadyTs < startTime + duration`) MUST classify as gameplay!
    probe.resetPerfBuffers();
    const resetNow = h.getNow();
    h.emitLongTask(resetNow + 5, 80); // spans [resetNow+5, resetNow+85]
    h.advanceNow(20); // now = resetNow + 20
    probe.markGameplayReady(); // gameplayReadyTs = resetNow + 20 (< resetNow + 85!)
    h.tickRaf(16.67);
    const boundaryTel = probe.getTelemetry();
    expect(boundaryTel.longTasks.gameplayCount).toBe(1);
    expect(boundaryTel.longTasks.gameplayMaxMs).toBe(80);
    expect(boundaryTel.longTasks.bootCount).toBe(0);

    // (c) `ui-reduced` awaitFinalHudFrame MUST update entranceFinishedAtMs to include the post-HUD paint stall!
    probe.beginBattleEntry(220, 120, {
      floor: 1,
      isBoss: false,
      speciesId: 'echo_eave',
      expectedInputUnlockMs: 80,
    });
    h.fireKeydown();
    h.tickRaf(90); // pre-HUD frame >= 80ms so effectiveRemainingAfterHudMs === 0 -> sets awaitFinalHudFrame = true
    h.setBattleHudVisible(true);
    h.tickRaf(65); // post-HUD paint stall captured by awaitFinalHudFrame!
    const reducedEntry = probe.endBattleEntry();
    expect(reducedEntry).not.toBeNull();
    expect(reducedEntry!.maxFrameMs).toBeGreaterThanOrEqual(65);
    expect(reducedEntry!.entranceDurationMs).toBeGreaterThanOrEqual(150);
  });

  it('QA-R9-07 [P1]: captureTaggedScreenshot runs settleBeforeMs BEFORE pausePerfRecording so post-floor-transition / post-VFX live frames & LongTasks are NOT blacked out', async () => {
    vi.useFakeTimers();
    let pauseStateDuringCapture = false;
    const h = createProbeRuntimeHarness({
      autoTickRafOnScreenshot: false,
      screenshotDurationMs: 100,
      onScreenshotCapture: () => {
        pauseStateDuringCapture = h.getProbe().getPerfPauseState!().pauseActive;
      },
    });
    const probe = h.getProbe();

    const shotPromise = captureTaggedScreenshot(
      h.page,
      'D:/learn-data/.tmp/fake-shots',
      'seed42',
      'floor-2',
      80,
    );

    // Mid-settle (at t=40ms of the 80ms settle window): game is still rendering live floor-transition frames!
    await vi.advanceTimersByTimeAsync(40);
    expect(probe.getPerfPauseState!().pauseActive).toBe(false);
    const ltStart = h.getNow() + 1;
    h.tickRaf(65);
    h.emitLongTask(ltStart, 60);

    // Finish settle window -> now captureScreenshot pauses, captures PNG, and drains cooldown
    await vi.advanceTimersByTimeAsync(50);
    await shotPromise;

    expect(pauseStateDuringCapture).toBe(true);
    const telemetry = probe.getTelemetry();
    expect(telemetry.framePacing.over50ms).toBe(1);
    expect(telemetry.framePacing.maxFrameMs).toBeGreaterThanOrEqual(65);
    expect(telemetry.framePacing.maxFrameMs).toBeLessThan(90);
    expect(telemetry.longTasks.gameplayCount).toBe(1);
    expect(telemetry.longTasks.gameplayMaxMs).toBe(60);
  });

  it('QA-R9-08 [P1]: resetPerfBuffers() resets prevRafTs so cross-phase Base Camp delay NEVER bleeds into Run 2 bootFrameDeltas', () => {
    const h = createProbeRuntimeHarness();
    const probe = h.getProbe();

    // Simulate 250ms Base Camp teardown & IPC delay before Run 2 embark resets perf buffers
    h.advanceNow(250);
    probe.resetPerfBuffers();

    // First two rAFs of Run 2 boot
    h.tickRaf(16.67);
    h.tickRaf(16.67);
    const fp = probe.getTelemetry().framePacing;
    expect(fp.bootFrames).toBe(1);
    expect(fp.bootMaxFrameMs).toBeLessThan(25);
  });

  it('Finding #2 [P1] + QA-R9-04 [P0]: real mountHud + projectRunStateToViewModel + PASSIVE_PROBE_SCRIPT enforce 1:1 secretRoomMode anti-spoiler parity across all 5 states (default 11-mode)', () => {
    mountedEnv = installMountedUiEnv();
    const hud = mountHud(mountedEnv.root as unknown as HTMLElement);
    activeHud = hud;

    const renderAndRead = (state: RunState): DomSnapshot => {
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      hud.update(vm);
      return mountedEnv!.readDom();
    };

    // Default browser run now enables all 11 mature modes (incl. altarMode + secretRoomMode)
    const default11 = createShadowRun(42, 5);
    expect(default11.altarMode).toBe(true);
    expect(default11.secretRoomMode).toBe(true);

    // State 1: Explicitly disabled (`secretRoomMode: false`) -> 0 secret room chips
    const disabledRun = createShadowRun(42, 5, { secretRoomMode: false });
    expect(disabledRun.secretRoomMode).not.toBe(true);
    const domDisabled = renderAndRead(disabledRun);
    expect(domDisabled.floorTelemetrySecretRoomCount).toBe(0);
    expect(verifyDomMatchesShadow(domDisabled, disabledRun)).toEqual([]);
    expect(
      verifyDomMatchesShadow(
        { ...domDisabled, floorTelemetrySecretRoomCount: 1 },
        disabledRun,
      ).some((e) => e.includes('floor telemetry secret room count')),
    ).toBe(true);

    // Find a seed with a Floor 1 secretRoom under default 11-mode (`secretRoomMode: true`)
    let secretRun: RunState | null = null;
    for (let s = 1; s <= 50; s += 1) {
      const cand = createShadowRun(s, 5);
      if ((cand.dungeon.secretRooms?.length ?? 0) > 0) {
        secretRun = cand;
        break;
      }
    }
    expect(secretRun).not.toBeNull();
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

    // State 4: Revealed (via real sim bump into crackedWallPos) & unclaimed -> chip still "暗室 1"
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

  it('Finding #2 [P1] + QA-R9-02 [P1]: decideExploreAction reveals+claims interior secret rooms, skips perimeter walls (1..w-2), and steps off flooded tile on 4F corrode_tide warning', () => {
    let secretRun: RunState | null = null;
    for (let s = 1; s <= 50; s += 1) {
      const cand = createShadowRun(s, 5);
      if ((cand.dungeon.secretRooms?.length ?? 0) > 0) {
        secretRun = cand;
        break;
      }
    }
    expect(secretRun).not.toBeNull();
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
      if (state.lastEvents.some((ev) => ev.type === 'action_ignored')) sawIgnored = true;
      if (state.lastEvents.some((ev) => ev.type === 'secret_room_revealed')) sawReveal = true;
      if (state.lastEvents.some((ev) => ev.type === 'secret_room_claimed')) sawClaim = true;
    }
    expect(sawIgnored).toBe(false);
    expect(sawReveal).toBe(true);
    expect(sawClaim).toBe(true);
    expect(state.dungeon.secretRooms!.every((sr) => sr.revealed && sr.claimed)).toBe(true);

    // QA-R9-02 Part A: perimeter crackedWallPos (x=0) MUST be ignored (matches sim isInteriorPointInBounds 1..w-2)
    const width = 9;
    const height = 9;
    const tiles: RunState['dungeon']['tiles'][number][] = new Array(width * height).fill('wall');
    const explored: boolean[] = new Array(width * height).fill(true);
    const visible: boolean[] = new Array(width * height).fill(true);
    for (let x = 1; x <= 4; x += 1) tiles[4 * width + x] = 'floor';
    const perimeterSecret: SecretRoomNode = {
      id: 'sr_perimeter',
      kind: 'relic_cache',
      pos: { x: 0, y: 4 },
      crackedWallPos: { x: 0, y: 4 },
      chamberTiles: [{ x: 0, y: 4 }],
      revealed: false,
      claimed: false,
    };
    const perimeterState: RunState = {
      ...state,
      floor: 2,
      dungeon: {
        ...state.dungeon,
        width,
        height,
        tiles,
        explored,
        visible,
        playerPos: { x: 1, y: 4 },
        stairsPos: { x: 4, y: 4 },
        stairsUnlocked: true,
        encounters: [],
        shrines: [],
        sanctuaries: [],
        vaults: [],
        traps: [],
        altars: [],
        eliteTrials: [],
        secretRooms: [perimeterSecret],
      },
    };
    const perimPlan = decideExploreAction(perimeterState, {
      stepsOnFloor: 5,
      battlesOnFloor: 1,
      avoidEncounters: true,
    });
    expect(perimPlan.reason).not.toBe('reveal_secret_room');
    expect(perimPlan.reason).not.toBe('seek_secret_room_wall');

    // QA-R9-02 Part B: 4F corrode_tide warning while standing on flooded exterior tile (3,4) next to
    // interior crackedWallPos (4,4) with dry walkable neighbor (2,4) MUST step onto dry (2,4) first!
    const tideTiles: RunState['dungeon']['tiles'][number][] = new Array(width * height).fill('wall');
    tideTiles[4 * width + 2] = 'floor'; // dry
    tideTiles[4 * width + 3] = 'floor'; // flooded exterior approach tile
    tideTiles[4 * width + 5] = 'floor'; // chamber behind crackedWallPos (4,4)
    const floodedMask: boolean[] = new Array(width * height).fill(false);
    floodedMask[4 * width + 3] = true; // player standing on flooded tile!
    const tideSecret: SecretRoomNode = {
      id: 'sr_tide',
      kind: 'relic_cache',
      pos: { x: 5, y: 4 },
      crackedWallPos: { x: 4, y: 4 },
      chamberTiles: [{ x: 5, y: 4 }],
      revealed: false,
      claimed: false,
    };
    const tideState: RunState = {
      ...perimeterState,
      floor: 4,
      floorThemeMode: true,
      floorTheme: {
        ruleId: 'corrode_tide',
        turn: 2,
        corrodeTide: {
          period: 4,
          turn: 2,
          phase: 'warning',
          floodedMask,
        },
      },
      dungeon: {
        ...perimeterState.dungeon,
        tiles: tideTiles,
        playerPos: { x: 3, y: 4 },
        stairsPos: { x: 2, y: 4 },
        stairsUnlocked: false,
        secretRooms: [tideSecret],
      },
    };
    const tidePlan = decideExploreAction(tideState, {
      stepsOnFloor: 10,
      battlesOnFloor: 1,
      avoidEncounters: true,
    });
    expect(tidePlan.reason).not.toBe('reveal_secret_room');
    expect(tidePlan.simInput).toEqual({ type: 'move', dir: 'left' });
  });

  it('QA-R9-03 [P1]: shouldAcceptBloodPactAltar avoids over-sacrificing HP under default 11-mode (sight_pact & early-floor boss-unresolved guards)', () => {
    const baseRaw = createShadowRun(42, 5);
    const base: RunState = {
      ...baseRaw,
      party: {
        ...baseRaw.party,
        members: baseRaw.party.members.map((m) => ({ ...m, affixes: [] })),
      },
    };
    const makeStateAtHpPct = (
      hpRatio: number,
      opts?: { readonly floor?: number; readonly hasSanctuary?: boolean; readonly hasLantern?: boolean },
    ): RunState => ({
      ...base,
      altarMode: true,
      floor: opts?.floor ?? 2,
      relics: opts?.hasLantern
        ? [{ id: 'relic_night_lantern', active: true, charges: 0, maxCharges: null, triggeredCount: 0 }]
        : [],
      party: {
        ...base.party,
        members: base.party.members.map((m) => ({
          ...m,
          hp: Math.max(1, Math.round(m.maxHp * hpRatio)),
        })),
      },
      dungeon: {
        ...base.dungeon,
        stairsUnlocked: false,
        sanctuaries: opts?.hasSanctuary
          ? [{ id: 'sanc_1', pos: { x: 2, y: 2 }, used: false }]
          : [],
      },
    });

    // 1. sight_pact (+1 floor vision only) MUST be declined at 72% HP (post ~52%) AND when night lantern is already held
    expect(
      shouldAcceptBloodPactAltar(makeStateAtHpPct(0.72), { kind: 'sight_pact', hpCostPct: 20 }),
    ).toBe(false);
    expect(
      shouldAcceptBloodPactAltar(makeStateAtHpPct(1.0, { hasLantern: true }), {
        kind: 'sight_pact',
        hpCostPct: 20,
      }),
    ).toBe(false);
    // Very healthy party (>=95% -> >=75% post) without vision relic may still accept sight_pact
    expect(
      shouldAcceptBloodPactAltar(makeStateAtHpPct(0.98), { kind: 'sight_pact', hpCostPct: 20 }),
    ).toBe(true);

    // 2. charge_pact on Floor 2 with boss unresolved & no unused sanctuary MUST decline at 72% HP (post ~52%)
    expect(
      shouldAcceptBloodPactAltar(makeStateAtHpPct(0.72, { floor: 2, hasSanctuary: false }), {
        kind: 'charge_pact',
        hpCostPct: 20,
      }),
    ).toBe(false);
    // Healthy (>=85% -> >=65% post) OR with an unused sanctuary on the floor can safely accept charge_pact
    expect(
      shouldAcceptBloodPactAltar(makeStateAtHpPct(0.86, { floor: 2, hasSanctuary: false }), {
        kind: 'charge_pact',
        hpCostPct: 20,
      }),
    ).toBe(true);
    expect(
      shouldAcceptBloodPactAltar(makeStateAtHpPct(0.72, { floor: 2, hasSanctuary: true }), {
        kind: 'charge_pact',
        hpCostPct: 20,
      }),
    ).toBe(true);
  });

  it('Finding #2 [P1]: findFloor1WalkCorridor treats unrevealed crackedWallPos overshoot as a hazard so runWalkBurst never desyncs stepsTaken', () => {
    const baseRaw = createShadowRun(42, 5);
    const base: RunState = {
      ...baseRaw,
      party: {
        ...baseRaw.party,
        members: baseRaw.party.members.map((m) => ({ ...m, affixes: [] })),
      },
    };
    const width = 9;
    const height = 9;
    const tiles: RunState['dungeon']['tiles'][number][] = new Array(width * height).fill('wall');
    const explored: boolean[] = new Array(width * height).fill(true);
    const visible: boolean[] = new Array(width * height).fill(true);
    const setFloor = (x: number, y: number): void => {
      tiles[y * width + x] = 'floor';
    };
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
    expect(plan!.holdDir).not.toBe('right');
    let cur = syntheticState;
    for (const dir of [...plan!.approachMoves, ...plan!.singleStepMoves]) {
      cur = step(cur, { type: 'move', dir }, CONTENT_PACK);
      expect(
        cur.lastEvents.some(
          (ev) => ev.type === 'secret_room_revealed' || ev.type === 'secret_room_claimed',
        ),
      ).toBe(false);
    }
    for (let k = 0; k <= plan!.holdMaxTiles; k += 1) {
      cur = step(cur, { type: 'move', dir: plan!.holdDir }, CONTENT_PACK);
      expect(
        cur.lastEvents.some(
          (ev) => ev.type === 'secret_room_revealed' || ev.type === 'secret_room_claimed',
        ),
      ).toBe(false);
    }
  });

  it('QA-R9-01 + QA-R9-04 [P0]: 11-mode CLI flags, tri-state query serialization round-trip through live resolveBrowserRunModeFlags, and default-11 resolveModeSummary', () => {
    const defaultOpts = parseCliArgs([]);
    expect(defaultOpts.altarMode).toBe(true);
    expect(defaultOpts.secretRoomMode).toBe(true);
    expect(defaultOpts.browserModes.altarMode).toBe(true);
    expect(defaultOpts.browserModes.secretRoomMode).toBe(true);

    const disabledSecret = parseCliArgs(['--no-secret-room']);
    expect(disabledSecret.secretRoomMode).toBe(false);
    expect(disabledSecret.browserModes.secretRoomMode).toBe(false);
    const disabledSecretQuery = serializeBrowserRunModeQuery(disabledSecret.browserModes);
    expect(disabledSecretQuery).toBe('secretRoom=0');
    expect(resolveBrowserRunModeFlags(`?${disabledSecretQuery}`).secretRoomMode).toBe(false);

    const disabledAltar = parseCliArgs(['--no-altar']);
    expect(disabledAltar.altarMode).toBe(false);
    expect(serializeBrowserRunModeQuery(disabledAltar.browserModes)).toBe('altar=0');
    expect(resolveBrowserRunModeFlags('?altar=0').altarMode).toBe(false);

    // Default 11-mode serializes to empty query "" so `/` stays query-free
    expect(serializeBrowserRunModeQuery(DEFAULT_BROWSER_RUN_MODE_FLAGS)).toBe('');
    expect(resolveBrowserRunModeFlags('').secretRoomMode).toBe(true);
    expect(resolveBrowserRunModeFlags('').altarMode).toBe(true);

    // Tri-state extra overrides: disabling on default-11 emits =0; enabling on legacy emits =1
    expect(
      serializeBrowserRunModeQuery(DEFAULT_BROWSER_RUN_MODE_FLAGS, { secretRoomMode: false }),
    ).toBe('secretRoom=0');
    const legacyFlags = resolveBrowserRunModeFlags('?legacy=1');
    const legacyWithSecret = serializeBrowserRunModeQuery(legacyFlags, { secretRoomMode: true });
    expect(legacyWithSecret).toBe('legacy=1&secretRoom=1');
    const parsedLegacySecret = resolveBrowserRunModeFlags(`?${legacyWithSecret}`);
    expect(parsedLegacySecret.legacy).toBe(true);
    expect(parsedLegacySecret.secretRoomMode).toBe(true);
    expect(parsedLegacySecret.altarMode).toBe(false);

    expect(
      resolveModeSummary({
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
      }),
    ).toContain('default-11');

    expect(
      resolveModeSummary({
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
        secretRoomMode: false,
      }),
    ).toContain('custom-10');
  });

  it('QA-R9-10 [P0]: multi-phase boss Phase-1 pact lock (cdac3cb) stays 100% synced across real mountHud, verifyDomMatchesShadow (incl. [Tab] & kind=none), and decideBattleAction', () => {
    mountedEnv = installMountedUiEnv();
    const hud = mountHud(mountedEnv.root as unknown as HTMLElement, {
      onUseSkill() {},
      onAttemptPact() {},
    });
    activeHud = hud;
    const baseRaw = createShadowRun(42, 5);
    const base: RunState = {
      ...baseRaw,
      party: {
        ...baseRaw.party,
        members: baseRaw.party.members.map((m) => ({ ...m, affixes: [] })),
      },
    };
    const bossSpecies = CONTENT_PACK.species.find((s) => s.id === 'corrode_abyss')!;
    const addSpecies = CONTENT_PACK.species.find((s) => s.id === 'corrode_rust')!;

    const bossUnit = {
      uid: 'boss_abyss_1',
      speciesId: bossSpecies.id,
      clan: bossSpecies.clan,
      element: bossSpecies.element,
      row: 'front' as const,
      level: 3,
      maxHp: 120,
      hp: 100,
      atk: 20,
      def: 12,
      spd: 14,
      shield: 0,
      weakness: 4, // Exceeds min_weakness=3 bondCondition!
      charge: 0,
      maxCharge: 4,
      hostility: 0,
      skillIds: [...bossSpecies.skillIds],
      statuses: [],
      affixes: [],
    };
    const addUnit = {
      ...bossUnit,
      uid: 'add_rust_1',
      speciesId: addSpecies.id,
      clan: addSpecies.clan,
      element: addSpecies.element,
      row: 'back' as const,
      maxHp: 60,
      hp: 60,
      weakness: 0,
      skillIds: [...addSpecies.skillIds],
    };

    const phase1BattleState: RunState = {
      ...base,
      phase: 'battle',
      floor: 3,
      battle: {
        encounterId: 'enc_f3_boss_abyss',
        isBoss: true,
        turn: 2,
        enemies: [bossUnit, addUnit],
        pactTargetUid: addUnit.uid, // Force `[Tab]` non-default lookup on bossUnit (index 0)!
        enemyIntents: [],
        awaitingAction: 'player',
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyEnrageStacks: 0,
        enemyShieldBroken: true,
        brokenEnemyUids: [bossUnit.uid],
        enemyAdvantageHits: 2,
        enemyAdvantageHitsByUid: { [bossUnit.uid]: 2 },
        bossState: {
          archetypeId: 'f3_abyss',
          bossUid: bossUnit.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
        skillCooldowns: {},
        pactFactors: {
          weakness: 0,
          sameClanCount: 1,
          hostility: 0,
          chanceBp: 5000,
          breakdown: { baseBp: 3000, weaknessBp: 0, sameClanBp: 800, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
      },
    };

    // (1) Real mountHud with selectedTargetIndex=0 (Phase-1 boss with 4 weakness stacks!):
    //     liveAdapter MUST render `conditionPillState === 'unmet'` (Phase-1 lock!), and verifyDomMatchesShadow MUST agree!
    const vmPhase1 = projectRunStateToViewModel(phase1BattleState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    hud.update(vmPhase1);
    const domPhase1 = mountedEnv.readDom();
    expect(domPhase1.conditionPillState).toBe('unmet');
    expect(
      verifyDomMatchesShadow(domPhase1, phase1BattleState, {
        selectedTargetIndex: 0,
        checkBindingChance: true,
      }),
    ).toEqual([]);
    expect(
      verifyDomMatchesShadow({ ...domPhase1, conditionPillState: 'met' }, phase1BattleState, {
        selectedTargetIndex: 0,
        checkBindingChance: true,
      }).some((e) => e.includes('condition pill state mismatch')),
    ).toBe(true);

    // (2) Phase-1 boss whose species has NO bondCondition (`kind === 'none'` / `null`):
    //     liveAdapter STILL sets showPhaseLockLabel=true -> `conditionPillState === 'unmet'` (NOT `'hidden'`)!
    const noCondSpecies = CONTENT_PACK.species.find((s) => s.bondCondition == null)!;
    expect(noCondSpecies).toBeDefined();
    const noCondBossState: RunState = {
      ...phase1BattleState,
      battle: {
        ...phase1BattleState.battle!,
        enemies: [{ ...bossUnit, speciesId: noCondSpecies.id, skillIds: [...noCondSpecies.skillIds] }],
        pactTargetUid: bossUnit.uid,
        pactFactors: {
          ...phase1BattleState.battle!.pactFactors,
          bondCondition: null,
          conditionMet: false,
        },
      },
    };
    const vmNoCond = projectRunStateToViewModel(noCondBossState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    hud.update(vmNoCond);
    const domNoCond = mountedEnv.readDom();
    expect(domNoCond.conditionPillState).toBe('unmet');
    expect(
      verifyDomMatchesShadow(domNoCond, noCondBossState, {
        selectedTargetIndex: 0,
        checkBindingChance: true,
      }),
    ).toEqual([]);

    // (3) decideBattleAction exercises the `[Tab]` non-default `computeEffectivePactFactorsForTarget` path:
    //     with `addUnit` already bound in codex and `bossUnit` unbound at weakness=4 (high confidence >=50%),
    //     Phase 1 MUST NOT emit `'attempt_pact'` on the boss, while Phase 2 (positive control on identical state)
    //     MUST emit `'attempt_pact'` targeting `bossUnit` (index 0)!
    const pactChoiceBaseState: RunState = {
      ...phase1BattleState,
      codex: {
        ...phase1BattleState.codex,
        entries: {
          ...phase1BattleState.codex.entries,
          [addSpecies.id]: {
            speciesId: addSpecies.id,
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        },
      },
      battle: {
        ...phase1BattleState.battle!,
        enemies: [bossUnit, addUnit],
        pactTargetUid: addUnit.uid,
      },
    };
    const mirrorPhase1 = new BattleUiMirror();
    mirrorPhase1.selectedTargetIndex = 0;
    mirrorPhase1.hasManualTargetSelection = true;
    const planPhase1 = decideBattleAction(pactChoiceBaseState, mirrorPhase1);
    expect(planPhase1.simInput.type).not.toBe('attempt_pact');

    // Defensive fast-path check ([P2]): even with primary target & synthetic `conditionMet: true` in Phase 1,
    // `computeEffectivePactFactorsForTarget` clamps `conditionMet: false` and refuses `'attempt_pact'`!
    const primaryPhase1State: RunState = {
      ...pactChoiceBaseState,
      battle: {
        ...pactChoiceBaseState.battle!,
        enemies: [bossUnit],
        pactTargetUid: bossUnit.uid,
        pactFactors: {
          weakness: 4,
          sameClanCount: 1,
          hostility: 0,
          chanceBp: 9000,
          breakdown: { baseBp: 3000, weaknessBp: 3200, sameClanBp: 800, hostilityPenaltyBp: 0 },
          bondCondition: bossSpecies.bondCondition ?? null,
          conditionMet: true,
        },
      },
    };
    const planPrimaryPhase1 = decideBattleAction(primaryPhase1State, new BattleUiMirror());
    expect(planPrimaryPhase1.simInput.type).not.toBe('attempt_pact');

    // Positive control: identical `[Tab]` state in Phase 2 (final phase) MUST emit `'attempt_pact'` on boss (index 0)!
    const phase2BattleState: RunState = {
      ...pactChoiceBaseState,
      battle: {
        ...pactChoiceBaseState.battle!,
        bossState: {
          ...pactChoiceBaseState.battle!.bossState!,
          phase: 2,
          maxPhases: 2,
        },
      },
    };
    const mirrorPhase2 = new BattleUiMirror();
    mirrorPhase2.selectedTargetIndex = 0;
    mirrorPhase2.hasManualTargetSelection = true;
    const planPhase2 = decideBattleAction(phase2BattleState, mirrorPhase2);
    expect(planPhase2.simInput.type).toBe('attempt_pact');
    if (planPhase2.simInput.type === 'attempt_pact') {
      expect(planPhase2.simInput.targetIndex).toBe(0);
    }
  });

  it('Live Default-11 Smoke Regression (seed=101): clean termination, zero action_ignored, <35t max battle turns, and <=2 stalemate switches', () => {
    let s = createShadowRun(101, 5);
    const mirror = new BattleUiMirror();
    let stepsOnFloor = 0;
    let battlesOnFloor = 0;
    let maxBattleTurns = 0;
    let actionIgnoredCount = 0;
    let switchesInCurrentBattle = 0;
    let maxStalemateSwitchesInBattle = 0;
    const recentPos: string[] = [];
    for (let i = 0; i < 900; i += 1) {
      if (s.phase === 'victory' || s.phase === 'gameover') break;
      const curKey = `${s.floor}:${s.dungeon.playerPos.x},${s.dungeon.playerPos.y}`;
      const isOsc = recentPos.filter((k) => k === curKey).length >= 2;
      const plan =
        s.phase === 'battle'
          ? decideBattleAction(s, mirror)
          : decideExploreAction(s, {
              stepsOnFloor,
              battlesOnFloor,
              avoidEncounters: !isOsc,
            });
      if (plan.reason.startsWith('switch_stalemate_breaker_to_slot_')) {
        switchesInCurrentBattle += 1;
        if (switchesInCurrentBattle > maxStalemateSwitchesInBattle) {
          maxStalemateSwitchesInBattle = switchesInCurrentBattle;
        }
      }
      const next = step(s, plan.simInput, CONTENT_PACK);
      if (next.lastEvents.some((ev) => ev.type === 'action_ignored')) {
        actionIgnoredCount += 1;
      }
      if (next.phase === 'battle' && next.battle !== null) {
        if (next.battle.turn > maxBattleTurns) {
          maxBattleTurns = next.battle.turn;
        }
      }
      const rev = next.lastEvents.some((ev) => ev.type === 'secret_room_revealed');
      if (s.phase !== 'battle' && next.phase === 'battle') {
        battlesOnFloor += 1;
        mirror.reset();
        switchesInCurrentBattle = 0;
      } else if (s.phase === 'battle' && next.phase !== 'battle') {
        mirror.reset();
        switchesInCurrentBattle = 0;
      } else {
        if (next.phase === 'explore' && plan.simInput.type === 'move') {
          stepsOnFloor += 1;
          if (!rev) {
            recentPos.push(`${next.floor}:${next.dungeon.playerPos.x},${next.dungeon.playerPos.y}`);
            if (recentPos.length > 8) recentPos.shift();
          }
        }
        if (next.floor > s.floor) {
          stepsOnFloor = 0;
          battlesOnFloor = 0;
          recentPos.length = 0;
        }
      }
      s = next;
    }
    // Decoupled from content-pack encounter expansions (Batch 7C/8B): assert clean termination
    // well below 900-step cap with zero long battle stalls, zero action_ignored, and zero oscillation.
    expect(s.phase === 'victory' || s.phase === 'gameover').toBe(true);
    expect(maxBattleTurns).toBeLessThan(35);
    expect(actionIgnoredCount).toBe(0);
    expect(maxStalemateSwitchesInBattle).toBeLessThanOrEqual(2);
  }, 15_000);

  it('Audit Red-Team 4b Deep-Stalemate Invariants: turn-invariant stripBonus (zero shield-toggle oscillation), strict active direct damage (excludes stack-detonator/on_enter passives), and activeBossCharge preemption guard', () => {
    const mkUnit = (
      uid: string,
      speciesId: string,
      overrides: Partial<CreatureInstance> = {},
    ): CreatureInstance => {
      const sp = CONTENT_PACK.species.find((x) => x.id === speciesId);
      if (sp === undefined) throw new Error(`missing species ${speciesId}`);
      return {
        uid,
        speciesId: sp.id,
        element: sp.element,
        clan: sp.clan,
        level: 3,
        maxHp: sp.baseStats.maxHp,
        hp: sp.baseStats.maxHp,
        atk: sp.baseStats.atk,
        def: sp.baseStats.def,
        spd: sp.baseStats.spd,
        shield: sp.startingShield ?? 0,
        weakness: 0,
        charge: 0,
        maxCharge: 4,
        hostility: sp.baseHostility,
        row: sp.preferredRow,
        statuses: [],
        affixes: [],
        skillIds: [...sp.skillIds],
        ...overrides,
      };
    };

    const baseRun = createShadowRun(101, 5);
    const makeBattleState = (
      members: readonly CreatureInstance[],
      activeIndex: number,
      enemies: readonly CreatureInstance[],
      extraBattle: Partial<NonNullable<RunState['battle']>> = {},
    ): RunState => ({
      ...baseRun,
      phase: 'battle',
      party: {
        ...baseRun.party,
        members: [...members],
        activeIndex,
      },
      battle: {
        encounterId: 'enc_test_4b',
        isBoss: false,
        turn: 16,
        enemies: [...enemies],
        enemyIntents: [],
        awaitingAction: 'player',
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
        skillCooldowns: {},
        pactTargetUid: enemies[0]!.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 80,
          chanceBp: 0,
          breakdown: { baseBp: 0, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: -8000 },
          bondCondition: null,
          conditionMet: false,
        },
        ...extraBattle,
      },
    });

    // (0) Content-pack-independent repro of the exact `seed=101` Battle #15 stalemate:
    // low-power support `corrode_mire` active vs `seal_inscribe` (shield tank) + `echo_string` (Fire),
    // with healthy high-offense strip-shield bench strikers (`echo_knell`, `ember_pine`).
    // At turn >= 16, `4b` MUST break the stalemate by switching to a bench striker AND NEVER bounce back.
    const mire = mkUnit('p_mire', 'corrode_mire');
    const knell = mkUnit('p_knell', 'echo_knell');
    const pineBench = mkUnit('p_pine_b15', 'ember_pine');
    const inscribe = mkUnit('e_inscribe', 'seal_inscribe', { shield: 14 });
    const echoString = mkUnit('e_string', 'echo_string');
    const planB15Break = decideBattleAction(
      makeBattleState([mire, knell, pineBench], 0, [inscribe, echoString]),
      new BattleUiMirror(),
    );
    expect(planB15Break.reason).toMatch(/^switch_stalemate_breaker_to_slot_[23]$/);
    const chosenSlot = planB15Break.simInput.type === 'switch_active' ? planB15Break.simInput.memberIndex : -1;
    expect(chosenSlot === 1 || chosenSlot === 2).toBe(true);
    const planB15AfterBreak = decideBattleAction(
      makeBattleState([mire, knell, pineBench], chosenSlot, [{ ...inscribe, shield: 0 }, echoString]),
      new BattleUiMirror(),
    );
    expect(planB15AfterBreak.reason).not.toBe('switch_stalemate_breaker_to_slot_1');

    // (a) Non-oscillation when `target.shield` toggles `>0 <-> 0`:
    // Pair 1: `corrode_moss` vs `ember_pine` against Earth shield-tank `seal_stele`.
    const moss = mkUnit('p_moss', 'corrode_moss');
    const pine = mkUnit('p_pine', 'ember_pine');
    const steleShielded = mkUnit('e_stele', 'seal_stele', { shield: 20 });
    const steleBroken = mkUnit('e_stele', 'seal_stele', { shield: 0 });
    const planShieldOn = decideBattleAction(
      makeBattleState([moss, pine], 0, [steleShielded]),
      new BattleUiMirror(),
    );
    const planShieldOffAfterSwitch = decideBattleAction(
      makeBattleState([moss, pine], 1, [steleBroken]),
      new BattleUiMirror(),
    );
    // If shielded switched moss -> pine, breaking shield MUST NOT bounce pine -> moss!
    expect(planShieldOn.simInput).toEqual({ type: 'switch_active', memberIndex: 1 });
    expect(planShieldOffAfterSwitch.reason).not.toBe('switch_stalemate_breaker_to_slot_1');

    // Pair 2: `ember_candle` vs `corrode_mercury` against Earth shield-tank `seal_stele`.
    // `corrode_mercury`'s `corrode_quell` is stack-gated (`cost.type === 'stacks'`), so neither
    // shielded nor broken state should trigger a spurious stalemate switch between them.
    const candle = mkUnit('p_candle', 'ember_candle');
    const mercury = mkUnit('p_mercury', 'corrode_mercury');
    const planCandleOn = decideBattleAction(
      makeBattleState([candle, mercury], 0, [steleShielded]),
      new BattleUiMirror(),
    );
    expect(planCandleOn.reason).not.toBe('switch_stalemate_breaker_to_slot_2');
    const planMercOff = decideBattleAction(
      makeBattleState([candle, mercury], 1, [steleBroken]),
      new BattleUiMirror(),
    );
    expect(planMercOff.reason).not.toBe('switch_stalemate_breaker_to_slot_1');

    // Pair 3 (exact [4, 6] oscillation danger band): `A` has NO strip_shield and +5 higher raw offense than `B`
    // (with active strip_shield). Turn-invariant `targetHasShieldKit` switches A -> B once and NEVER bounces B -> A when shield hits 0!
    const highRawNoStrip = mkUnit('p_raw', 'ember_shrine', {
      element: 'earth',
      atk: 23,
      skillIds: ['ember_kindle'], // active direct dmg 15 -> 23 + 12 = 35
    });
    const stripStriker = mkUnit('p_strip', 'ember_pine', {
      element: 'earth',
      atk: 18,
      skillIds: ['ember_resin', 'ember_char'], // active direct dmg 15 + active strip_shield -> 18 + 12 + 10 = 40
    });
    const planBandOn = decideBattleAction(
      makeBattleState([highRawNoStrip, stripStriker], 0, [steleShielded]),
      new BattleUiMirror(),
    );
    expect(planBandOn.simInput).toEqual({ type: 'switch_active', memberIndex: 1 });
    const planBandOff = decideBattleAction(
      makeBattleState([highRawNoStrip, stripStriker], 1, [steleBroken]),
      new BattleUiMirror(),
    );
    expect(planBandOff.reason).not.toBe('switch_stalemate_breaker_to_slot_1');

    // (b) Stack-gated detonator (`corrode_bloom` on `corrode_moss`) and `on_enter` passive (`ember_quench`)
    // MUST NOT inflate direct offense or displace stronger active strikers (`ember_shrine`).
    const shrine = mkUnit('p_shrine', 'ember_shrine');
    const neutralFoe = mkUnit('e_neutral', 'seal_stele', { shield: 0 });
    const planShrineVsMoss = decideBattleAction(
      makeBattleState([shrine, moss], 0, [neutralFoe]),
      new BattleUiMirror(),
    );
    expect(planShrineVsMoss.reason).not.toBe('switch_stalemate_breaker_to_slot_2');

    // Passive `ember_quench` (`trigger: 'on_enter'`) alone must NOT grant active strip_shield bonus:
    const activeLowNoStrip = mkUnit('p_active', 'corrode_mire', {
      element: 'earth',
      atk: 15,
      skillIds: ['corrode_ooze'],
    });
    const passiveQuenchOnly = mkUnit('p_quench', 'corrode_mire', {
      element: 'earth',
      atk: 15,
      skillIds: ['corrode_ooze', 'ember_quench'],
    });
    const planQuenchPassive = decideBattleAction(
      makeBattleState([activeLowNoStrip, passiveQuenchOnly], 0, [steleShielded]),
      new BattleUiMirror(),
    );
    expect(planQuenchPassive.reason).not.toBe('switch_stalemate_breaker_to_slot_2');

    // (c) `activeBossCharge !== null` (`remainingTurns === 2`): `4b` MUST yield to `4c` boss-interrupt logic.
    const bossKiln = mkUnit('b_kiln', 'ember_kiln', {
      shield: 30,
      maxHp: 300,
      hp: 250,
    });
    const weakActive = mkUnit('p_weak', 'corrode_mire', {
      maxHp: 120,
      hp: 120,
      atk: 10,
      skillIds: ['corrode_ooze'],
    });
    const nonInterrupterStriker = mkUnit('p_striker', 'echo_knell', {
      maxHp: 140,
      hp: 140,
      atk: 26,
    });
    const bossChargeState = makeBattleState(
      [weakActive, nonInterrupterStriker],
      0,
      [bossKiln],
      {
        isBoss: true,
        turn: 16,
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: bossKiln.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: {
            ultimateId: 'ult_kiln_blast',
            element: 'earth',
            targetRow: 'all',
            basePower: 40,
            pierceShield: false,
            remainingTurns: 2,
            totalTurns: 2,
            interruptKinds: ['min_weakness'],
            interruptMinWeakness: 3,
            backlashDamageBp: 800,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    );
    const planDuringBossCharge = decideBattleAction(bossChargeState, new BattleUiMirror());
    expect(planDuringBossCharge.reason).not.toMatch(/^switch_stalemate_breaker_to_slot_/);
    // Positive control: identical state with `charge: null` DOES trigger `4b` stalemate breaker to slot 2!
    const bossNoChargeState: RunState = {
      ...bossChargeState,
      battle: {
        ...bossChargeState.battle!,
        bossState: {
          ...bossChargeState.battle!.bossState!,
          charge: null,
        },
      },
    };
    const planWithoutBossCharge = decideBattleAction(bossNoChargeState, new BattleUiMirror());
    expect(planWithoutBossCharge.reason).toBe('switch_stalemate_breaker_to_slot_2');
  });

  it('Post-713198e Audit #1 [P1]: verifyDomMatchesShadow matches R58-A strict 4-mode telemetry & modal gating (sanctuary/vault/trap/altar off with POIs/pending IDs present)', () => {
    const baseRaw = createShadowRun(42, 5);
    const base: RunState = {
      ...baseRaw,
      party: {
        ...baseRaw.party,
        members: baseRaw.party.members.map((m) => ({ ...m, affixes: [] })),
      },
    };
    const width = base.dungeon.width;
    const height = base.dungeon.height;
    const allExplored = new Array<boolean>(width * height).fill(true);
    const allVisible = new Array<boolean>(width * height).fill(true);
    const p = base.dungeon.playerPos;

    const syntheticSanctuary = {
      id: 'sanc_test_r58',
      pos: { x: p.x, y: p.y },
      used: false,
    };
    const syntheticVault = {
      id: 'vault_test_r58',
      pos: { x: p.x, y: p.y },
      opened: false,
      alertRadius: 3,
    };
    const syntheticTrap = {
      id: 'trap_test_r58',
      pos: { x: p.x, y: p.y },
      kind: 'spike_plate' as const,
      damagePctBp: 800,
      triggered: false,
      disarmed: false,
      visible: true,
    };
    const syntheticAltar = {
      id: 'altar_test_r58',
      pos: { x: p.x, y: p.y },
      kind: 'vitality_pact' as const,
      hpCostPct: 20,
      used: false,
    };

    // Case A: All 4 optional modes OFF (`false`), yet dungeon carries residual explored POIs AND stale `pending*Id`s.
    // Real R58-A `projectRunStateToViewModel` + `mountHud` renders 0 chips and closed modals; `verifyDomMatchesShadow` MUST agree (0 mismatches).
    const modesOffState: RunState = {
      ...base,
      phase: 'explore',
      sanctuaryMode: false,
      vaultMode: false,
      trapMode: false,
      altarMode: false,
      pendingSanctuaryId: syntheticSanctuary.id,
      pendingVaultId: syntheticVault.id,
      pendingAltarId: syntheticAltar.id,
      dungeon: {
        ...base.dungeon,
        explored: allExplored,
        visible: allVisible,
        sanctuaries: [syntheticSanctuary],
        vaults: [syntheticVault],
        traps: [syntheticTrap],
        altars: [syntheticAltar],
      },
    };

    mountedEnv = installMountedUiEnv();
    const hud = mountHud(mountedEnv.root as unknown as HTMLElement);
    activeHud = hud;
    const sanctuaryModal = mountSanctuaryModal(mountedEnv.root as unknown as HTMLElement, {
      onChoose: () => {},
    });
    const vaultModal = mountVaultOfferModal(mountedEnv.root as unknown as HTMLElement, {
      onChoose: () => {},
    });
    const altarModal = mountAltarOfferModal(mountedEnv.root as unknown as HTMLElement, {
      onChoose: () => {},
    });
    const renderAll = (state: RunState) => {
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      hud.update(vm);
      sanctuaryModal.update(vm.sanctuaryPrompt ?? null);
      vaultModal.update(vm.pendingVault ?? null);
      altarModal.update(vm.altarOffer ?? null);
      return { vm, dom: mountedEnv!.readDom() };
    };
    try {
      const { vm: vmOff, dom: domOff } = renderAll(modesOffState);
      expect(vmOff.sanctuaryPrompt ?? null).toBeNull();
      expect(vmOff.pendingVault ?? null).toBeNull();
      expect(vmOff.altarOffer ?? null).toBeNull();
      expect(domOff.sanctuaryOpen).toBe(false);
      expect(domOff.vaultOpen).toBe(false);
      expect(domOff.altarOpen).toBe(false);
      expect(domOff.floorTelemetryVaultCount).toBe(0);
      expect(domOff.floorTelemetryTrapCount).toBe(0);
      expect(domOff.floorTelemetryAltarCount).toBe(0);
      expect(verifyDomMatchesShadow(domOff, modesOffState)).toEqual([]);

      // Case B: Modes ON (`true`), but pending IDs reference already-used/opened nodes -> modals MUST stay closed!
      const staleUsedModalState: RunState = {
        ...modesOffState,
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        altarMode: true,
        dungeon: {
          ...modesOffState.dungeon,
          sanctuaries: [{ ...syntheticSanctuary, used: true }],
          vaults: [{ ...syntheticVault, opened: true }],
          altars: [{ ...syntheticAltar, used: true }],
        },
      };
      const { vm: vmStaleUsed, dom: domStaleUsed } = renderAll(staleUsedModalState);
      expect(vmStaleUsed.sanctuaryPrompt ?? null).toBeNull();
      expect(vmStaleUsed.pendingVault ?? null).toBeNull();
      expect(vmStaleUsed.altarOffer ?? null).toBeNull();
      expect(domStaleUsed.sanctuaryOpen).toBe(false);
      expect(domStaleUsed.vaultOpen).toBe(false);
      expect(domStaleUsed.altarOpen).toBe(false);
      expect(verifyDomMatchesShadow(domStaleUsed, staleUsedModalState)).toEqual([]);

      // Case C (positive control with REAL mounted modals — zero synthetic DOM overrides!):
      // Modes ON with active unused/unopened Vault -> real mountVaultOfferModal opens in DOM!
      const modesOnState: RunState = {
        ...modesOffState,
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        altarMode: true,
        pendingSanctuaryId: undefined,
        pendingVaultId: syntheticVault.id,
        pendingAltarId: undefined,
      };
      const { vm: vmOn, dom: domOn } = renderAll(modesOnState);
      expect(vmOn.pendingVault ?? null).not.toBeNull();
      expect(domOn.vaultOpen).toBe(true);
      expect(domOn.vaultOptionCount).toBe(2);
      expect(domOn.whisperBarVisible).toBe(false);
      expect(domOn.floorTelemetryVaultCount).toBe(1);
      expect(domOn.floorTelemetryTrapCount).toBe(1);
      expect(domOn.floorTelemetryAltarCount).toBe(1);
      expect(verifyDomMatchesShadow(domOn, modesOnState)).toEqual([]);
      // Negative control: mutating real mounted DOM to pretend vault is closed MUST fail!
      expect(
        verifyDomMatchesShadow({ ...domOn, vaultOpen: false }, modesOnState).some((e) =>
          e.includes('vault modal mismatch'),
        ),
      ).toBe(true);
    } finally {
      sanctuaryModal.destroy();
      vaultModal.destroy();
      altarModal.destroy();
    }
  });

  it('Post-713198e Audit #2 [P1]: decideExploreAction gates sanctuary interact & all 4 pending modal dispatches on *Mode === true (zero action_ignored loops)', () => {
    const baseRaw = createShadowRun(42, 5);
    const base: RunState = {
      ...baseRaw,
      party: {
        ...baseRaw.party,
        members: baseRaw.party.members.map((m) => ({ ...m, affixes: [] })),
      },
    };
    const p = base.dungeon.playerPos;
    const hurtParty = {
      ...base.party,
      members: base.party.members.map((m) => ({ ...m, hp: Math.max(1, Math.floor(m.maxHp * 0.4)) })),
    };

    // (a) Standing on an unused sanctuary while hurt with `sanctuaryMode: false` MUST NOT emit `interact_sanctuary`!
    const sancOffState: RunState = {
      ...base,
      phase: 'explore',
      sanctuaryMode: false,
      party: hurtParty,
      dungeon: {
        ...base.dungeon,
        sanctuaries: [{ id: 'sanc_disabled', pos: { x: p.x, y: p.y }, used: false }],
      },
    };
    const planSancOff = decideExploreAction(sancOffState, { stepsOnFloor: 0, battlesOnFloor: 0 });
    expect(planSancOff.reason).not.toBe('interact_sanctuary');
    const stepSancOff = step(sancOffState, planSancOff.simInput, CONTENT_PACK);
    expect(stepSancOff.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);

    // Positive control: identical state with `sanctuaryMode: true` DOES emit `interact_sanctuary`!
    const planSancOn = decideExploreAction(
      { ...sancOffState, sanctuaryMode: true },
      { stepsOnFloor: 0, battlesOnFloor: 0 },
    );
    expect(planSancOn.reason).toBe('interact_sanctuary');

    // (b) Residual `pending*Id`s while their `*Mode` is `false` MUST NOT dispatch `choose_*` (which sim rejects with `action_ignored`).
    const pendingDisabledCases: Array<{ readonly label: string; readonly state: RunState }> = [
      {
        label: 'sanctuary',
        state: {
          ...base,
          phase: 'explore',
          sanctuaryMode: false,
          pendingSanctuaryId: 'sanc_stale',
          dungeon: {
            ...base.dungeon,
            sanctuaries: [{ id: 'sanc_stale', pos: { x: p.x, y: p.y }, used: false }],
          },
        },
      },
      {
        label: 'vault',
        state: {
          ...base,
          phase: 'explore',
          vaultMode: false,
          pendingVaultId: 'vault_stale',
          dungeon: {
            ...base.dungeon,
            vaults: [{ id: 'vault_stale', pos: { x: p.x, y: p.y }, opened: false, alertRadius: 3 }],
          },
        },
      },
      {
        label: 'altar',
        state: {
          ...base,
          phase: 'explore',
          altarMode: false,
          pendingAltarId: 'altar_stale',
          dungeon: {
            ...base.dungeon,
            altars: [
              { id: 'altar_stale', pos: { x: p.x, y: p.y }, kind: 'vitality_pact', hpCostPct: 20, used: false },
            ],
          },
        },
      },
      {
        label: 'elite_trial',
        state: {
          ...base,
          phase: 'explore',
          eliteTrialMode: false,
          pendingEliteTrialId: 'trial_stale',
          dungeon: {
            ...base.dungeon,
            eliteTrials: [
              {
                id: 'trial_stale',
                pos: { x: p.x, y: p.y },
                kind: 'ember_crucible',
                rewardKind: 'rare_relic',
                resolved: false,
              },
            ],
          },
        },
      },
    ];

    for (const tc of pendingDisabledCases) {
      const plan = decideExploreAction(tc.state, { stepsOnFloor: 0, battlesOnFloor: 0 });
      expect(plan.simInput.type, `${tc.label} disabled mode must not dispatch choose_*`).not.toMatch(
        /^choose_(sanctuary|vault|altar|elite_trial)$/,
      );
      const next = step(tc.state, plan.simInput, CONTENT_PACK);
      expect(
        next.lastEvents.some((ev) => ev.type === 'action_ignored'),
        `${tc.label} disabled mode must not emit action_ignored`,
      ).toBe(false);
    }
  });

  it('Post-c156017 Audit QA-1 [P1]: pendingBattleReward gated strictly on battleRewardMode === true & non-empty valid relicIds in decideExploreAction and verifyDomMatchesShadow', () => {
    const baseRaw = createShadowRun(42, 5);
    const base: RunState = {
      ...baseRaw,
      party: {
        ...baseRaw.party,
        members: baseRaw.party.members.map((m) => ({ ...m, affixes: [] })),
      },
    };
    const staleRewardState: RunState = {
      ...base,
      phase: 'explore',
      battleRewardMode: false,
      pendingBattleReward: {
        encounterId: 'enc-1-1',
        source: 'elite',
        relicIds: ['relic_night_lantern'],
      },
    };
    const planDisabled = decideExploreAction(staleRewardState, { stepsOnFloor: 0, battlesOnFloor: 0 });
    expect(planDisabled.simInput.type).not.toBe('choose_reward');
    const nextDisabled = step(staleRewardState, planDisabled.simInput, CONTENT_PACK);
    expect(nextDisabled.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);

    // Verify REAL mountShrineOfferModal + verifyDomMatchesShadow agree shrine modal stays closed when
    // battleRewardMode=false or relicIds is empty, and OPENS when battleRewardMode=true (zero fake overrides!).
    mountedEnv = installMountedUiEnv();
    const hud = mountHud(mountedEnv.root as unknown as HTMLElement);
    activeHud = hud;
    const shrineModal = mountShrineOfferModal(mountedEnv.root as unknown as HTMLElement, {
      onPick: () => {},
      onSkip: () => {},
    });
    const renderShrine = (state: RunState) => {
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      hud.update(vm);
      shrineModal.update(vm.shrineOffer ?? null);
      return { vm, dom: mountedEnv!.readDom() };
    };
    try {
      const { vm: vmDisabled, dom: domDisabled } = renderShrine(staleRewardState);
      expect(vmDisabled.shrineOffer ?? null).toBeNull();
      expect(domDisabled.shrineOpen).toBe(false);
      expect(verifyDomMatchesShadow(domDisabled, staleRewardState)).toEqual([]);

      const emptyOfferState: RunState = {
        ...base,
        phase: 'explore',
        battleRewardMode: true,
        pendingShrineOffer: { shrineId: 'shrine-empty', relicIds: [] },
        pendingBattleReward: { encounterId: 'enc-empty', source: 'elite', relicIds: [] },
      };
      const planEmpty = decideExploreAction(emptyOfferState, { stepsOnFloor: 0, battlesOnFloor: 0 });
      expect(planEmpty.simInput.type).not.toBe('choose_reward');
      const { vm: vmEmpty, dom: domEmpty } = renderShrine(emptyOfferState);
      expect(vmEmpty.shrineOffer ?? null).toBeNull();
      expect(domEmpty.shrineOpen).toBe(false);
      expect(verifyDomMatchesShadow(domEmpty, emptyOfferState)).toEqual([]);

      // Positive control: battleRewardMode: true with valid relicIds DOES dispatch choose_reward,
      // real mountShrineOfferModal opens in DOM, and faking shrineOpen=false fails verifyDomMatchesShadow!
      const validRewardState: RunState = {
        ...staleRewardState,
        battleRewardMode: true,
      };
      const planValid = decideExploreAction(validRewardState, { stepsOnFloor: 0, battlesOnFloor: 0 });
      expect(planValid.simInput.type).toBe('choose_reward');
      const { vm: vmValid, dom: domValid } = renderShrine(validRewardState);
      expect(vmValid.shrineOffer ?? null).not.toBeNull();
      expect(domValid.shrineOpen).toBe(true);
      expect(verifyDomMatchesShadow(domValid, validRewardState)).toEqual([]);
      expect(
        verifyDomMatchesShadow({ ...domValid, shrineOpen: false }, validRewardState).some((e) =>
          e.includes('shrine modal mismatch'),
        ),
      ).toBe(true);
    } finally {
      shrineModal.destroy();
    }
  });

  it('Post-c156017 Audit QA-2 [P1]: chooseBestShrineOptionIndex honors triggerStatusId, skill-level elementFilter, scaled add_damage_bp, and modify_echo_ratio_bp on 108 relics', () => {
    const baseRaw = createShadowRun(42, 5);
    const base: RunState = {
      ...baseRaw,
      party: {
        ...baseRaw.party,
        members: baseRaw.party.members.map((m) => ({ ...m, affixes: [] })),
      },
    };
    const starterParty = base.party.members; // [echo_eave (metal + earth echo_shatter), corrode_moss (wood), ember_candle (fire)]

    // (a) `triggerStatusId` mismatch: starter party has 0 `vulnerable` skills -> MUST skip pure self-nerf `relic_serrated_pike`!
    expect(
      chooseBestShrineOptionIndex(['relic_serrated_pike'], starterParty, undefined, {
        relicSynergyMode: true,
      }),
    ).toBe(-1);

    // `seal_stele` alone has 0 `charge_lock` skills -> MUST skip `relic_calm_pendant` (`triggerStatusId: 'charge_lock'`, hostility +8)!
    const sealSteleSp = CONTENT_PACK.species.find((s) => s.id === 'seal_stele')!;
    const sealSteleOnly: CreatureInstance[] = [
      {
        uid: 'p_stele',
        speciesId: sealSteleSp.id,
        element: sealSteleSp.element,
        clan: sealSteleSp.clan,
        level: 1,
        maxHp: sealSteleSp.baseStats.maxHp,
        hp: sealSteleSp.baseStats.maxHp,
        atk: sealSteleSp.baseStats.atk,
        def: sealSteleSp.baseStats.def,
        spd: sealSteleSp.baseStats.spd,
        shield: sealSteleSp.startingShield ?? 0,
        weakness: 0,
        charge: 0,
        maxCharge: 4,
        hostility: sealSteleSp.baseHostility,
        row: sealSteleSp.preferredRow,
        statuses: [],
        affixes: [],
        skillIds: [...sealSteleSp.skillIds],
      },
    ];
    expect(
      chooseBestShrineOptionIndex(['relic_calm_pendant'], sealSteleOnly, undefined, {
        relicSynergyMode: true,
      }),
    ).toBe(-1);

    // (b) Skill-level `elementFilter`: starter `echo_eave` (metal body) owns Earth skill `echo_shatter` ->
    // MUST pick Batch 7B-Part2 `relic_earth_cong` (`elementFilter: 'earth'`, +44% earth dmg, -9% maxHp) instead of skipping!
    expect(chooseBestShrineOptionIndex(['relic_earth_cong'], starterParty)).toBe(0);

    // Water skill holder offered Batch 7B-Part2 `relic_spring_huang` (`elementFilter: 'water'`, +48% water dmg, +9% incoming dmg) -> MUST pick!
    const mireSp = CONTENT_PACK.species.find((s) => s.id === 'corrode_mire')!;
    const waterParty: CreatureInstance[] = [
      { ...sealSteleOnly[0]!, uid: 'p_mire', speciesId: mireSp.id, element: mireSp.element, clan: mireSp.clan, skillIds: [...mireSp.skillIds] },
    ];
    expect(chooseBestShrineOptionIndex(['relic_spring_huang'], waterParty)).toBe(0);

    // (c) `modify_echo_ratio_bp` upside & downside scoring:
    const echoUpRelic: RelicDef = {
      id: 'synth_echo_up',
      name: '回声增幅',
      description: '回声倍率 +30%',
      upsideSummary: '回声倍率 +30%',
      downsideSummary: '无',
      rarity: 'uncommon',
      category: 'combat',
      synergyTags: ['echo'],
      effects: [{ hook: 'on_hit', op: { op: 'modify_echo_ratio_bp', value: 3000 } }],
    };
    const echoDownRelic: RelicDef = {
      id: 'synth_echo_down',
      name: '回声衰减',
      description: '回声倍率 -30%',
      upsideSummary: '护盾 +4',
      downsideSummary: '回声倍率 -30%',
      rarity: 'uncommon',
      category: 'combat',
      synergyTags: ['echo'],
      effects: [{ hook: 'on_hit', op: { op: 'add_shield', amount: 4, target: 'self' } }],
      downside: { hook: 'on_hit', op: { op: 'modify_echo_ratio_bp', value: -3000 } },
    };
    const synthMap = new Map<string, RelicDef>([
      [echoUpRelic.id, echoUpRelic],
      [echoDownRelic.id, echoDownRelic],
    ]);
    expect(chooseBestShrineOptionIndex([echoDownRelic.id, echoUpRelic.id], starterParty, synthMap)).toBe(1);

    // (d) R2-1 [P1]: `memberAppliesStatus('weakness')` MUST recognize `detonate_status { bonusEffect: 'weakness' }` / `weaknessStacks > 0`
    // so signature weakness species (`ember_chain`, `corrode_fume`) pick `relic_ember_cord` & `relic_brine_clasp` instead of `-45` auto-skip!
    const emberChainSp = CONTENT_PACK.species.find((s) => s.id === 'ember_chain')!;
    const emberChainOnly: CreatureInstance[] = [
      {
        ...sealSteleOnly[0]!,
        uid: 'p_chain',
        speciesId: emberChainSp.id,
        element: emberChainSp.element,
        clan: emberChainSp.clan,
        skillIds: [...emberChainSp.skillIds],
      },
    ];
    expect(chooseBestShrineOptionIndex(['relic_ember_cord'], emberChainOnly)).toBe(0);

    const corrodeFumeSp = CONTENT_PACK.species.find((s) => s.id === 'corrode_fume')!;
    const corrodeFumeOnly: CreatureInstance[] = [
      {
        ...sealSteleOnly[0]!,
        uid: 'p_fume',
        speciesId: corrodeFumeSp.id,
        element: corrodeFumeSp.element,
        clan: corrodeFumeSp.clan,
        skillIds: [...corrodeFumeSp.skillIds],
      },
    ];
    expect(chooseBestShrineOptionIndex(['relic_brine_clasp'], corrodeFumeOnly)).toBe(0);

    // (e) R2-2 [P2]: `add_damage_bp` elementFilter MUST NOT match zero-damage enemy-targeted utility skills (`uni_moss_dew` on `corrode_bronze`),
    // otherwise `corrode_bronze` picks pure `-5%` heal self-nerf `relic_wither_staff` despite dealing 0 wood damage!
    const corrodeBronzeSp = CONTENT_PACK.species.find((s) => s.id === 'corrode_bronze')!;
    const corrodeBronzeOnly: CreatureInstance[] = [
      {
        ...sealSteleOnly[0]!,
        uid: 'p_bronze',
        speciesId: corrodeBronzeSp.id,
        element: corrodeBronzeSp.element,
        clan: corrodeBronzeSp.clan,
        skillIds: [...corrodeBronzeSp.skillIds],
      },
    ];
    expect(chooseBestShrineOptionIndex(['relic_wither_staff'], corrodeBronzeOnly)).toBe(-1);
  });

  it('Post-c156017 Audit QA-3 [P2]: allowEvade === false blocks flee in decideBattleAction and PASSIVE_PROBE_SCRIPT extracts battleFleeDisabled from real mountHud', () => {
    const baseRaw = createShadowRun(42, 5);
    const base: RunState = {
      ...baseRaw,
      party: {
        ...baseRaw.party,
        members: baseRaw.party.members.map((m) => ({ ...m, affixes: [] })),
      },
    };
    const foe = CONTENT_PACK.species.find((s) => s.id === 'seal_edict')!;
    const enemyUnit: CreatureInstance = {
      uid: 'e_f5_noevade',
      speciesId: foe.id,
      element: foe.element,
      clan: foe.clan,
      level: 5,
      maxHp: foe.baseStats.maxHp,
      hp: foe.baseStats.maxHp,
      atk: foe.baseStats.atk,
      def: foe.baseStats.def,
      spd: foe.baseStats.spd,
      shield: foe.startingShield ?? 0,
      weakness: 0,
      charge: 0,
      maxCharge: 4,
      hostility: 80,
      row: 'front',
      statuses: [],
      affixes: [],
      skillIds: [...foe.skillIds],
    };
    const criticalParty = base.party.members.map((m, idx) => ({
      ...m,
      hp: idx === 0 ? Math.max(1, Math.floor(m.maxHp * 0.15)) : 0,
    }));
    // Branch A (strategy.ts:1376-1407): 1F tactical elite retreat — positive control (`allowEvade: true` -> flee)
    // vs negative guard (`allowEvade: false` -> MUST NOT flee, zero `action_ignored`).
    const f1EliteNode = base.dungeon.encounters.find((e) => e.tier === 'elite');
    const f1Template = base.dungeon.encounters[0]!;
    const f1EliteEncId = f1EliteNode?.id ?? f1Template.id;
    const f1Encounters =
      f1EliteNode !== undefined
        ? base.dungeon.encounters
        : base.dungeon.encounters.map((enc, idx) =>
            idx === 0 ? { ...enc, tier: 'elite' as const } : enc,
          );
    const f1EliteCanEvade: RunState = {
      ...base,
      phase: 'battle',
      floor: 1,
      floorHostility: 0,
      dungeon: { ...base.dungeon, encounters: f1Encounters },
      party: { ...base.party, members: criticalParty, activeIndex: 0 },
      battle: {
        encounterId: f1EliteEncId,
        isBoss: false,
        allowEvade: true,
        turn: 1,
        enemies: [enemyUnit],
        enemyIntents: [],
        awaitingAction: 'player',
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
        skillCooldowns: {},
        pactTargetUid: enemyUnit.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 80,
          chanceBp: 0,
          breakdown: { baseBp: 0, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: -8000 },
          bondCondition: null,
          conditionMet: false,
        },
      },
    };
    const planF1CanEvade = decideBattleAction(f1EliteCanEvade, new BattleUiMirror());
    expect(planF1CanEvade.simInput.type).toBe('flee');
    expect(planF1CanEvade.reason).toBe('flee_floor1_elite_tactical');

    const f1EliteNoEvade: RunState = {
      ...f1EliteCanEvade,
      battle: { ...f1EliteCanEvade.battle!, allowEvade: false },
    };
    const planF1NoEvade = decideBattleAction(f1EliteNoEvade, new BattleUiMirror());
    expect(planF1NoEvade.simInput.type).not.toBe('flee');
    const f1StepRes = step(f1EliteNoEvade, planF1NoEvade.simInput, CONTENT_PACK);
    expect(f1StepRes.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);

    // Branch B (strategy.ts:2311-2321): 5F zero-castable-skill fallback (all active skills on cooldown, no living bench)
    // — positive control (`allowEvade: true` -> `flee_no_castable_skill`) vs negative guard (`allowEvade: false` -> NOT `flee`).
    const allLockedCooldowns: Record<string, number> = {};
    for (const skId of criticalParty[0]!.skillIds) {
      allLockedCooldowns[`${criticalParty[0]!.uid}:${skId}`] = 2;
    }
    const f5LockedCanEvade: RunState = {
      ...base,
      phase: 'battle',
      floor: 5,
      party: { ...base.party, members: criticalParty, activeIndex: 0 },
      battle: {
        encounterId: 'enc_f5_no_evade',
        isBoss: false,
        allowEvade: true,
        turn: 1,
        enemies: [enemyUnit],
        enemyIntents: [],
        awaitingAction: 'player',
        pactAttempts: 3,
        maxPactAttempts: 3,
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
        skillCooldowns: allLockedCooldowns,
        pactTargetUid: enemyUnit.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 80,
          chanceBp: 0,
          breakdown: { baseBp: 0, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: -8000 },
          bondCondition: null,
          conditionMet: false,
        },
      },
    };
    const planF5CanEvade = decideBattleAction(f5LockedCanEvade, new BattleUiMirror());
    expect(planF5CanEvade.simInput.type).toBe('flee');
    expect(planF5CanEvade.reason).toBe('flee_no_castable_skill');

    const noEvadeBattle: RunState = {
      ...f5LockedCanEvade,
      battle: { ...f5LockedCanEvade.battle!, allowEvade: false },
    };
    const planNoEvade = decideBattleAction(noEvadeBattle, new BattleUiMirror());
    expect(planNoEvade.simInput.type).not.toBe('flee');

    // Real mountHud + PASSIVE_PROBE_SCRIPT extracts `battleFleeDisabled` accurately when interactive battle actions are mounted
    // (true on Boss/Elite Trial, false on fleeable regular fight; and null when battle actions are hidden/non-interactive)
    mountedEnv = installMountedUiEnv();
    const hud = mountHud(mountedEnv.root as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
      onCycleTarget: () => {},
    });
    activeHud = hud;

    const bossBattle: RunState = {
      ...noEvadeBattle,
      battle: { ...noEvadeBattle.battle!, isBoss: true },
    };
    hud.update(projectRunStateToViewModel(bossBattle, { content: CONTENT_PACK }));
    const domBoss = mountedEnv.readDom();
    expect(domBoss.battleFleeDisabled).toBe(true);
    expect(verifyDomMatchesShadow(domBoss, bossBattle)).toEqual([]);
    expect(
      verifyDomMatchesShadow({ ...domBoss, battleFleeDisabled: false }, bossBattle).some((e) =>
        e.includes('flee'),
      ),
    ).toBe(true);

    // Non-boss `allowEvade: false` (5F R60-C) MUST also disable `.nc-battle-action-btn--flee` in real mountHud!
    hud.update(projectRunStateToViewModel(noEvadeBattle, { content: CONTENT_PACK }));
    const domNoEvade = mountedEnv.readDom();
    expect(domNoEvade.battleFleeDisabled).toBe(true);
    expect(verifyDomMatchesShadow(domNoEvade, noEvadeBattle)).toEqual([]);
    expect(
      verifyDomMatchesShadow({ ...domNoEvade, battleFleeDisabled: false }, noEvadeBattle).some((e) =>
        e.includes('flee'),
      ),
    ).toBe(true);

    const eliteTrialBattle: RunState = {
      ...noEvadeBattle,
      battle: { ...noEvadeBattle.battle!, isBoss: false, allowEvade: true, eliteTrialId: 'trial_f1_0' },
    };
    hud.update(projectRunStateToViewModel(eliteTrialBattle, { content: CONTENT_PACK }));
    const domTrial = mountedEnv.readDom();
    expect(domTrial.battleFleeDisabled).toBe(true);
    expect(verifyDomMatchesShadow(domTrial, eliteTrialBattle)).toEqual([]);

    const fleeableBattle: RunState = {
      ...noEvadeBattle,
      battle: { ...noEvadeBattle.battle!, isBoss: false, allowEvade: true },
    };
    hud.update(projectRunStateToViewModel(fleeableBattle, { content: CONTENT_PACK }));
    const domFleeable = mountedEnv.readDom();
    expect(domFleeable.battleFleeDisabled).toBe(false);
    expect(verifyDomMatchesShadow(domFleeable, fleeableBattle)).toEqual([]);
    expect(
      verifyDomMatchesShadow({ ...domFleeable, battleFleeDisabled: true }, fleeableBattle).some((e) =>
        e.includes('flee'),
      ),
    ).toBe(true);
  });

  it('Core b39afbc Battle Input-Buffer Support: PASSIVE_PROBE_SCRIPT extracts battleTurn & whisperTick from real mountHud and verifyDomMatchesShadow catches stale turn/tick', () => {
    const baseRaw = createShadowRun(42, 5);
    const base: RunState = {
      ...baseRaw,
      party: {
        ...baseRaw.party,
        members: baseRaw.party.members.map((m) => ({ ...m, affixes: [] })),
      },
    };
    const foe = CONTENT_PACK.species.find((s) => s.id === 'seal_ink')!;
    const enemyUnit: CreatureInstance = {
      uid: 'e_turn_lockstep',
      speciesId: foe.id,
      element: foe.element,
      clan: foe.clan,
      level: 1,
      maxHp: foe.baseStats.maxHp,
      hp: foe.baseStats.maxHp,
      atk: foe.baseStats.atk,
      def: foe.baseStats.def,
      spd: foe.baseStats.spd,
      shield: 0,
      weakness: 0,
      charge: 0,
      maxCharge: 4,
      hostility: 20,
      row: 'front',
      statuses: [],
      affixes: [],
      skillIds: [...foe.skillIds],
    };
    const turn3Battle: RunState = {
      ...base,
      tick: 42,
      phase: 'battle',
      lastEvents: [
        {
          type: 'encounter_triggered',
          encounterId: 'enc-1-0',
          speciesId: foe.id,
          tier: 'common',
          initiatedBy: 'player',
        },
      ],
      battle: {
        encounterId: 'enc-1-0',
        isBoss: false,
        allowEvade: true,
        enemies: [enemyUnit],
        enemyIntents: [],
        turn: 3,
        awaitingAction: 'player',
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
        skillCooldowns: {},
        pactTargetUid: enemyUnit.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 20,
          chanceBp: 2200,
          breakdown: { baseBp: 2200, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
      },
    };

    mountedEnv = installMountedUiEnv();
    const hud = mountHud(mountedEnv.root as unknown as HTMLElement, {
      onUseSkill() {},
      onAttemptPact() {},
    });
    activeHud = hud;

    const vm = projectRunStateToViewModel(turn3Battle, { content: CONTENT_PACK });
    hud.update(vm);
    const domSynced = mountedEnv.readDom();
    expect(domSynced.battleTurn).toBe(3);
    expect(domSynced.whisperTick).toBe(42);
    expect(verifyDomMatchesShadow(domSynced, turn3Battle)).toEqual([]);

    // Stale or missing battleTurn (e.g. buffered next-frame input has not committed turn 3 yet) MUST fail verifyDomMatchesShadow
    const staleTurnErrs = verifyDomMatchesShadow({ ...domSynced, battleTurn: 2 }, turn3Battle);
    expect(staleTurnErrs.some((e) => e.includes('battle turn mismatch'))).toBe(true);
    const missingTurnErrs = verifyDomMatchesShadow({ ...domSynced, battleTurn: null }, turn3Battle);
    expect(missingTurnErrs.some((e) => e.includes('battle turn mismatch'))).toBe(true);

    // Stale whisperTick (same-turn or delayed buffered battle input still on tick 41) MUST fail verifyDomMatchesShadow
    const staleTickErrs = verifyDomMatchesShadow({ ...domSynced, whisperTick: 41 }, turn3Battle);
    expect(staleTickErrs.some((e) => e.includes('whisper tick mismatch'))).toBe(true);

    // Save-notice banner (`nc-whisper-bar--saved`) without `#<tick>` yields whisperTick = null and does NOT false-fail
    hud.update({ ...vm, saveNotice: { text: '已自动存档', tone: 'saved' } });
    const domSaveNotice = mountedEnv.readDom();
    expect(domSaveNotice.whisperTick).toBeNull();
    expect(verifyDomMatchesShadow(domSaveNotice, turn3Battle)).toEqual([]);
  });

  it('5F 3-phase Boss #4 f5_warden_brazier (44122ae) & R39 relics (3943d00): 3-phase DOM pact lock, P2 bench water interrupt past earth add, P3 lethal kill & gameover avoidance', () => {
    const baseRaw = createShadowRun(42, 5);
    const base: RunState = {
      ...baseRaw,
      party: {
        ...baseRaw.party,
        members: baseRaw.party.members.map((m) => ({ ...m, affixes: [] })),
      },
    };
    const makeUnit = (
      uid: string,
      speciesId: string,
      row: 'front' | 'back',
      overrides?: Partial<CreatureInstance>,
    ): CreatureInstance => {
      const sp = CONTENT_PACK.species.find((s) => s.id === speciesId)!;
      return {
        uid,
        speciesId: sp.id,
        element: sp.element,
        clan: sp.clan,
        level: 5,
        maxHp: sp.baseStats.maxHp + 40,
        hp: sp.baseStats.maxHp + 40,
        atk: sp.baseStats.atk + 6,
        def: sp.baseStats.def + 4,
        spd: sp.baseStats.spd,
        shield: 0,
        weakness: 0,
        charge: 2,
        maxCharge: 4,
        hostility: sp.baseHostility,
        row,
        statuses: [],
        affixes: [],
        skillIds: [...sp.skillIds],
        ...overrides,
      };
    };

    const brazierP1 = makeUnit('boss_brazier', 'ember_brazier', 'front', {
      element: 'metal',
      maxHp: 220,
      hp: 200,
      shield: 20,
      hostility: 50,
    });
    const edictBack = makeUnit('add_edict', 'seal_edict', 'back', {
      element: 'earth',
      maxHp: 110,
      hp: 110,
    });
    const activeMetal = makeUnit('ally_0', 'echo_eave', 'front', { hp: 120, maxHp: 120, charge: 1 });
    const benchWater = makeUnit('ally_1', 'echo_well', 'back', { hp: 130, maxHp: 130, charge: 3 });
    const benchWood = makeUnit('ally_2', 'corrode_moss', 'back', { hp: 120, maxHp: 120, charge: 2 });

    const makeBrazierRun = (
      phase: 1 | 2 | 3,
      bossOverrides: Partial<CreatureInstance>,
      charge: NonNullable<NonNullable<RunState['battle']>['bossState']>['charge'],
      partyMembers: readonly CreatureInstance[] = [activeMetal, benchWater, benchWood],
      activeIndex = 0,
      enemies: readonly CreatureInstance[] = [
        { ...brazierP1, ...bossOverrides },
        edictBack,
      ],
    ): RunState => {
      const bossUnit = enemies[0]!;
      const condMet = bossUnit.hp * 100 < bossUnit.maxHp * 50;
      return {
        ...base,
        tick: 90,
        phase: 'battle',
        party: {
          ...base.party,
          activeIndex,
          members: [...partyMembers],
        },
        lastEvents: [
          {
            type: 'encounter_triggered',
            encounterId: 'enc-5-0',
            speciesId: 'ember_brazier',
            tier: 'boss',
            initiatedBy: 'player',
          },
        ],
        battle: {
          encounterId: 'enc-5-0',
          isBoss: true,
          allowEvade: false,
          enemies: [...enemies],
          enemyIntents: [
            {
              actorUid: bossUnit.uid,
              skillId: charge ? charge.ultimateId : bossUnit.skillIds[0]!,
              targetSide: 'player',
              targetRow: charge ? charge.targetRow : 'front',
              estimatedDamage: charge ? 60 : 16,
            },
            ...(enemies[1]
              ? [
                  {
                    actorUid: enemies[1].uid,
                    skillId: enemies[1].skillIds[0]!,
                    targetSide: 'player' as const,
                    targetRow: 'front' as const,
                    estimatedDamage: 12,
                  },
                ]
              : []),
          ],
          turn: phase + 2,
          awaitingAction: 'player',
          pactAttempts: 0,
          maxPactAttempts: 3,
          enemyEnrageStacks: 0,
          enemyShieldBroken: false,
          brokenEnemyUids: [],
          enemyAdvantageHits: 0,
          enemyAdvantageHitsByUid: {},
          skillCooldowns: {},
          pactTargetUid: bossUnit.uid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: bossUnit.hostility,
            chanceBp: 500,
            breakdown: { baseBp: 1900, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: -2500 },
            bondCondition: { kind: 'hp_below_pct', value: 50 },
            conditionMet: condMet,
          },
          bossState: {
            archetypeId: 'f5_warden_brazier',
            bossUid: bossUnit.uid,
            phase,
            maxPhases: 3,
            phaseThresholdsBp: [6500, 3000],
            turnsSinceCharge: charge ? 0 : 1,
            summonCount: phase >= 2 ? 1 : 0,
            charge,
          },
        },
      };
    };

    // (a) Real mountHud + verifyDomMatchesShadow 3-phase pact lock:
    // P1 (1/3) & P2 (2/3 even with 30% < hp < 50% where hp_below_pct(50) is met!) MUST stay 'unmet'; P3 (3/3) unlocks to 'met'.
    mountedEnv = installMountedUiEnv();
    const hud = mountHud(mountedEnv.root as unknown as HTMLElement, {
      onUseSkill() {},
      onAttemptPact() {},
    });
    activeHud = hud;

    const p1State = makeBrazierRun(1, { element: 'metal', hp: 180 }, null);
    hud.update(projectRunStateToViewModel(p1State, { content: CONTENT_PACK }));
    const domP1 = mountedEnv.readDom();
    expect(domP1.conditionPillState).toBe('unmet');
    expect(verifyDomMatchesShadow(domP1, p1State)).toEqual([]);

    const p2LockedState = makeBrazierRun(2, { element: 'fire', hp: 88, shield: 10 }, null);
    hud.update(projectRunStateToViewModel(p2LockedState, { content: CONTENT_PACK }));
    const domP2 = mountedEnv.readDom();
    expect(domP2.conditionPillState).toBe('unmet');
    expect(verifyDomMatchesShadow(domP2, p2LockedState)).toEqual([]);

    const p3UnlockedState = makeBrazierRun(3, { element: 'earth', hp: 50, shield: 0 }, null);
    hud.update(projectRunStateToViewModel(p3UnlockedState, { content: CONTENT_PACK }));
    const domP3 = mountedEnv.readDom();
    expect(domP3.conditionPillState).toBe('met');
    expect(verifyDomMatchesShadow(domP3, p3UnlockedState)).toEqual([]);

    // (b) Audit Cat-1 #1 [P1]: P2 `f5_warden_brazier` (fire, charging `brazier_cataclysm` 2t) with `seal_edict` (earth) alive:
    // Bot MUST NOT let earth add's WuXing advantage veto switching in `echo_well` (water) to counter-interrupt!
    const p2ChargingState = makeBrazierRun(
      2,
      { element: 'fire', hp: 120, shield: 36, spd: 12 },
      {
        ultimateId: 'brazier_cataclysm',
        element: 'fire',
        targetRow: 'all',
        basePower: 280,
        pierceShield: true,
        remainingTurns: 2,
        totalTurns: 2,
        interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
        interruptMinWeakness: 2,
        backlashDamageBp: 1200,
        backlashWeakness: 2,
        backlashVulnerable: 2,
      },
      [
        makeUnit('ally_metal', 'echo_eave', 'front', { hp: 110, maxHp: 120, charge: 1 }),
        makeUnit('ally_water', 'echo_well', 'back', { hp: 130, maxHp: 130, charge: 3 }),
      ],
      0,
    );
    const p2Plan = decideBattleAction(p2ChargingState, new BattleUiMirror());
    expect(p2Plan.simInput).toEqual({ type: 'switch_active', memberIndex: 1 });
    expect(p2Plan.reason).toContain('boss_charge_interrupter');

    // (c) Audit Cat-1 #2 [P1]: P3 `f5_warden_brazier` (earth, HP=8, shield=0, chanceBp=500 < 3800):
    // Active `corrode_moss` MUST finish the boss with lethal wood attack instead of stalling with `uni_moss_dew`
    // BOTH solo (`preview.phase === 'explore'`) AND with a living back-row add (`preview.phase === 'battle'`)!
    const p3LowHpBoss = makeUnit('boss_brazier', 'ember_brazier', 'front', {
      element: 'earth',
      maxHp: 220,
      hp: 8,
      shield: 0,
      hostility: 50,
    });
    const p3KillState = makeBrazierRun(
      3,
      {},
      null,
      [makeUnit('ally_moss', 'corrode_moss', 'front', { hp: 100, maxHp: 110, charge: 2 })],
      0,
      [p3LowHpBoss],
    );
    const p3KillPlan = decideBattleAction(p3KillState, new BattleUiMirror());
    expect(p3KillPlan.simInput.type).toBe('use_skill');
    const p3KillNext = step(p3KillState, p3KillPlan.simInput, CONTENT_PACK);
    expect(p3KillNext.phase).toBe('explore');

    const p3KillWithAddState = makeBrazierRun(
      3,
      {},
      null,
      [makeUnit('ally_moss', 'corrode_moss', 'front', { hp: 100, maxHp: 110, charge: 2 })],
      0,
      [p3LowHpBoss, edictBack],
    );
    const p3KillWithAddPlan = decideBattleAction(p3KillWithAddState, new BattleUiMirror());
    expect(p3KillWithAddPlan.simInput.type).toBe('use_skill');
    const p3KillWithAddNext = step(p3KillWithAddState, p3KillWithAddPlan.simInput, CONTENT_PACK);
    expect(p3KillWithAddNext.phase).toBe('battle');
    expect(p3KillWithAddNext.battle?.enemies.find((e) => e.uid === 'boss_brazier')?.hp ?? 0).toBeLessThanOrEqual(0);

    // (c2) Section 6 `preview.phase === 'gameover'` `-5000` avoidance:
    // Last survivor `seal_stele` (hp=8, shield=12 so `seal_bulwark` scores below attack without `-5000`) vs `ember_brazier` (atk=28, charge=0):
    // `seal_etch` (slot 0) ends in `gameover`, while `seal_bulwark` (slot 1, +22 shield) survives!
    const survivalBoss = makeUnit('boss_brazier', 'ember_brazier', 'front', {
      element: 'earth',
      maxHp: 220,
      hp: 180,
      atk: 28,
      spd: 8,
      shield: 0,
      charge: 0,
    });
    const lastSurvivorStele = makeUnit('ally_stele_surv', 'seal_stele', 'front', {
      hp: 8,
      maxHp: 110,
      def: 10,
      spd: 18,
      shield: 12,
      charge: 2,
    });
    const rawSurviveState = makeBrazierRun(3, {}, null, [lastSurvivorStele], 0, [survivalBoss]);
    const surviveOrDieState: RunState = {
      ...rawSurviveState,
      codex: {
        ...rawSurviveState.codex,
        entries: {
          ...rawSurviveState.codex.entries,
          ember_brazier: {
            speciesId: 'ember_brazier',
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        },
      },
    };
    const etchPreview = step(
      surviveOrDieState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    const bulwarkPreview = step(
      surviveOrDieState,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(etchPreview.phase).toBe('gameover');
    expect(bulwarkPreview.phase).not.toBe('gameover');
    const survPlan = decideBattleAction(surviveOrDieState, new BattleUiMirror());
    const survAfter = step(surviveOrDieState, survPlan.simInput, CONTENT_PACK);
    expect(survAfter.phase).not.toBe('gameover');

    // (d) R39 calibrated relics (`3943d00`): `relic_hush_talisman`, `relic_stone_mirror`, `relic_hanging_chime`
    const starterParty = base.party.members;
    const sealVulnParty = [makeUnit('p_seal_v', 'seal_gouge', 'front')];
    expect(chooseBestShrineOptionIndex(['relic_stone_mirror'], starterParty)).toBe(0);
    expect(chooseBestShrineOptionIndex(['relic_hanging_chime'], starterParty)).toBe(-1);
    expect(chooseBestShrineOptionIndex(['relic_hanging_chime'], sealVulnParty)).toBe(0);
    expect(chooseBestShrineOptionIndex(['relic_hush_talisman'], [makeUnit('p_moss', 'corrode_moss', 'front')])).toBe(0);
  });

  it('Post-363ac35 Audit #1/#2/#4: duplicate-aware pact replace + explicit Digit key, R61 [Shift+P] pactHint exclusion, Batch 8B v2 84/180/150 passives & Run-1 seal_stele@4 contract', () => {
    const baseRaw = createShadowRun(42, 5);
    const base: RunState = {
      ...baseRaw,
      party: {
        ...baseRaw.party,
        members: baseRaw.party.members.map((m) => ({ ...m, affixes: [] })),
      },
    };
    const makeMember = (
      uid: string,
      speciesId: string,
      row: 'front' | 'back',
      overrides?: Partial<CreatureInstance>,
    ): CreatureInstance => {
      const sp = CONTENT_PACK.species.find((s) => s.id === speciesId)!;
      return {
        uid,
        speciesId: sp.id,
        element: sp.element,
        clan: sp.clan,
        level: 2,
        maxHp: sp.baseStats.maxHp,
        hp: sp.baseStats.maxHp,
        atk: sp.baseStats.atk,
        def: sp.baseStats.def,
        spd: sp.baseStats.spd,
        shield: 0,
        weakness: 0,
        charge: 1,
        maxCharge: 4,
        hostility: sp.baseHostility,
        row,
        statuses: [],
        affixes: [],
        skillIds: [...sp.skillIds],
        ...overrides,
      };
    };

    // (a) Audit #1 [P1]: Duplicate-species priority matches `ExploreScene.ts:resolveDuplicateAwarePactReplaceSlot`
    // Party: [echo_eave (active), corrode_moss (slot 1, full HP), ember_candle (slot 2, low HP)] pacting `corrode_moss` ->
    // MUST pick slot 1 (duplicate bench slot), NOT slot 2 (lowest HP)!
    const dupParty: CreatureInstance[] = [
      makeMember('m0', 'echo_eave', 'front', { hp: 80, maxHp: 80 }),
      makeMember('m1', 'corrode_moss', 'back', { hp: 90, maxHp: 90 }),
      makeMember('m2', 'ember_candle', 'back', { hp: 20, maxHp: 80 }),
    ];
    expect(resolveRecommendedPactReplaceSlot(dupParty, 0, 'corrode_moss')).toBe(1);

    // And `decideBattleAction` emits explicit `Digit2` (NOT fragile `'Enter'`) when replacing slot 1!
    const unboundMossFoe = makeMember('e_moss', 'corrode_moss', 'front', {
      hp: 40,
      maxHp: 90,
      weakness: 3,
      hostility: 0,
    });
    const pactReplaceState: RunState = {
      ...base,
      tick: 30,
      phase: 'battle',
      codex: { ...base.codex, entries: {} },
      party: { ...base.party, activeIndex: 0, maxSize: 3, members: dupParty },
      lastEvents: [
        {
          type: 'encounter_triggered',
          encounterId: 'enc-1-0',
          speciesId: 'corrode_moss',
          tier: 'common',
          initiatedBy: 'player',
        },
      ],
      battle: {
        encounterId: 'enc-1-0',
        isBoss: false,
        allowEvade: true,
        enemies: [unboundMossFoe],
        enemyIntents: [
          {
            actorUid: unboundMossFoe.uid,
            skillId: unboundMossFoe.skillIds[0]!,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 8,
          },
        ],
        turn: 2,
        awaitingAction: 'player',
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemyAdvantageHits: 0,
        enemyAdvantageHitsByUid: {},
        skillCooldowns: {},
        pactTargetUid: unboundMossFoe.uid,
        pactFactors: {
          weakness: 3,
          sameClanCount: 1,
          hostility: 0,
          chanceBp: 7200,
          breakdown: { baseBp: 2200, weaknessBp: 3600, sameClanBp: 1400, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
      },
    };
    const pactPlan = decideBattleAction(pactReplaceState, new BattleUiMirror());
    expect(pactPlan.simInput).toEqual({
      type: 'attempt_pact',
      targetIndex: 0,
      replaceSlotIndex: 1,
    });
    expect(pactPlan.keys).toEqual(['KeyP', 'Digit2']);

    // (b) Audit #2 [P2]: R61 `.nc-pact-hint-strip` `[Shift+P]` fallback MUST NOT count as an R48 coaching hint!
    mountedEnv = installMountedUiEnv();
    const hud = mountHud(mountedEnv.root as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
      onCycleTarget: () => {},
    });
    activeHud = hud;
    const vmFullPartyCanPact = projectRunStateToViewModel(pactReplaceState, { content: CONTENT_PACK });
    expect(vmFullPartyCanPact.battle?.binding).toBeDefined();
    hud.update({
      ...vmFullPartyCanPact,
      battle: {
        ...vmFullPartyCanPact.battle!,
        binding: { ...vmFullPartyCanPact.battle!.binding!, pactSetupHint: undefined },
      },
    });
    const domShiftPFallback = mountedEnv.readDom();
    expect(domShiftPFallback.pactHintVisible).toBe(true);
    expect(domShiftPFallback.pactHintText).toContain('[Shift+P]');
    expect(isR48PactSetupHint(domShiftPFallback)).toBe(false);
    expect(
      isR48PactSetupHint({
        pactHintVisible: true,
        pactHintText: '◇ 提契：切「苔蚀兽」施放「苔露蚀」叠弱降敌意',
      }),
    ).toBe(true);

    // (c) Audit #4 [P1]: Batch 8B v2 `84/180/150` + 4 new passives cleanly supported in `CONTENT_PACK` & `strategy.ts`
    const passiveIds = ['corrode_niter_flare', 'seal_arch_seal', 'echo_xiao_lull', 'ember_steam_surge'];
    for (const pid of passiveIds) {
      expect(CONTENT_PACK.skills.some((sk) => sk.id === pid && sk.trigger !== 'active')).toBe(true);
    }
    const batch8bPassiveOwners = ['corrode_niter', 'seal_gate', 'echo_xiao', 'ember_billow'] as const;
    for (const activeSid of batch8bPassiveOwners) {
      const soloActive = { ...makeMember(`b8b_front_${activeSid}`, activeSid, 'front'), charge: 2 };
      const b8bState: RunState = {
        ...pactReplaceState,
        party: { ...pactReplaceState.party, members: [soloActive], activeIndex: 0 },
        battle: {
          ...pactReplaceState.battle!,
          pactAttempts: pactReplaceState.battle!.maxPactAttempts,
        },
      };
      const b8bPlan = decideBattleAction(b8bState, new BattleUiMirror());
      expect(b8bPlan.simInput.type).toBe('use_skill');
      if (b8bPlan.simInput.type !== 'use_skill') {
        throw new Error(`Expected use_skill for ${activeSid}, got ${b8bPlan.simInput.type}`);
      }
      const chosenSkillId = soloActive.skillIds[b8bPlan.simInput.skillIndex];
      expect(chosenSkillId).toBeDefined();
      expect(passiveIds).not.toContain(chosenSkillId);
      expect(b8bPlan.keys).toHaveLength(1);
      expect(['KeyJ', 'KeyK']).toContain(b8bPlan.keys[0]);
      const stepped = step(b8bState, b8bPlan.simInput, CONTENT_PACK);
      expect(stepped.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    }

    // (d) Audit #4 [P1]: `validateSettlementUnlockContracts` enforces Run-1 `starter_seal_stele` at `4` bound species (`a6116dc`)
    const unlockCheck = validateSettlementUnlockContracts({
      settlement: {
        open: true,
        outcome: 'gameover',
        title: '止步第 2/5 层',
        unrevealedCardCount: 0,
        revealedCardCount: 1,
        unlockBannerVisible: false,
        unlockBannerDing: false,
        unlockBannerText: '',
        baseCampBtnVisible: true,
      },
      metaBefore: null,
      metaAfter: {
        schemaVersion: 2,
        savedAt: 1,
        metaHash: '0000000000000000',
        codex: {
          entries: {
            echo_eave: { speciesId: 'echo_eave', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
            corrode_moss: { speciesId: 'corrode_moss', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
            ember_candle: { speciesId: 'ember_candle', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
            seal_ink: { speciesId: 'seal_ink', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
          },
          pactedSpeciesCount: 4,
          totalSpeciesCount: CONTENT_PACK.species.length,
          globalBonusBp: 50,
        },
        unlockedRelicIds: [],
        bestFloor: 2,
        runsCompleted: 0,
        runsAttempted: 1,
        unlockedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        unlockedStartingRelicIds: [],
        unlockedDifficultyIds: ['standard'],
        unlockedRuleIds: [],
        lastRunUnlocks: [],
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        selectedStartingRelicId: null,
        selectedDifficultyId: 'standard',
        lastRunSummary: null,
      },
      outcome: 'gameover',
      context: 'audit-4-stele-at-4',
    });
    expect(unlockCheck.errors.some((e) => e.includes('starter_seal_stele'))).toBe(true);

    // Also verify the explicit flagship guard triggers on `pactedSpeciesCount >= 4` even when `entries` lags
    const explicitGuardCheck = validateSettlementUnlockContracts({
      settlement: {
        open: true,
        outcome: 'gameover',
        title: '止步第 2/5 层',
        unrevealedCardCount: 0,
        revealedCardCount: 1,
        unlockBannerVisible: false,
        unlockBannerDing: false,
        unlockBannerText: '',
        baseCampBtnVisible: true,
      },
      metaBefore: null,
      metaAfter: {
        schemaVersion: 2,
        savedAt: 1,
        metaHash: '0000000000000000',
        codex: {
          entries: {},
          pactedSpeciesCount: 4,
          totalSpeciesCount: CONTENT_PACK.species.length,
          globalBonusBp: 50,
        },
        unlockedRelicIds: [],
        bestFloor: 2,
        runsCompleted: 0,
        runsAttempted: 1,
        unlockedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        unlockedStartingRelicIds: [],
        unlockedDifficultyIds: ['standard'],
        unlockedRuleIds: [],
        lastRunUnlocks: [],
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        selectedStartingRelicId: null,
        selectedDifficultyId: 'standard',
        lastRunSummary: null,
      },
      outcome: 'gameover',
      context: 'audit-4-stele-flagship-guard',
    });
    expect(
      explicitGuardCheck.errors.some((e) => e.includes('codex crossed 4') && e.includes('starter_seal_stele')),
    ).toBe(true);
  });

  it('Core [00:10] Same-Key Double-Tap Discard Alignment: playthrough battle cadence wait strictly clears ExploreScene 0.18s/0.08s window on 60Hz & 24Hz without delaying distinct actions', async () => {
    // Parse ExploreScene live cadence constants without importing Phaser into Node test env.
    const exploreSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const normalMatch = exploreSrc.match(/export const BATTLE_TURN_CADENCE_SEC\s*=\s*([0-9.]+)/);
    const reducedMatch = exploreSrc.match(/export const BATTLE_TURN_CADENCE_REDUCED_SEC\s*=\s*([0-9.]+)/);
    expect(normalMatch).not.toBeNull();
    expect(reducedMatch).not.toBeNull();
    const exploreNormalMs = Math.round(Number(normalMatch![1]) * 1000);
    const exploreReducedMs = Math.round(Number(reducedMatch![1]) * 1000);
    // Margins must strictly exceed ExploreScene live cadence by >= 50ms (> 42.3ms 24Hz --gpu single frame).
    expect(BATTLE_SAME_ACTION_MIN_GAP_NORMAL_MS).toBeGreaterThanOrEqual(exploreNormalMs + 50);
    expect(BATTLE_SAME_ACTION_MIN_GAP_REDUCED_MS).toBeGreaterThanOrEqual(exploreReducedMs + 50);

    // Signatures cover all 3 cadence-guarded turn-advancing battle actions (including Tab-prefixed skills & Shift+P/P) and exclude flee/explore.
    const skill0J = serializeBattleTurnActionSignature({
      simInput: { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      keys: ['Tab', 'KeyJ'],
    });
    const skill1J = serializeBattleTurnActionSignature({
      simInput: { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      keys: ['KeyJ'],
    });
    const skill1K = serializeBattleTurnActionSignature({
      simInput: { type: 'use_skill', skillIndex: 1, targetIndex: 1 },
      keys: ['KeyK'],
    });
    const switch2 = serializeBattleTurnActionSignature({
      simInput: { type: 'switch_active', memberIndex: 2 },
      keys: ['Digit3'],
    });
    const pactModal = serializeBattleTurnActionSignature({
      simInput: { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: 1 },
      keys: ['KeyP', 'Digit2'],
    });
    const pactCodex = serializeBattleTurnActionSignature({
      simInput: { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
      keys: ['Shift+KeyP'],
    });
    expect(skill0J).toEqual({ actionSig: 'skill:0', primaryKey: 'KeyJ' });
    expect(skill1K).toEqual({ actionSig: 'skill:1', primaryKey: 'KeyK' });
    expect(switch2).toEqual({ actionSig: 'switch:2', primaryKey: 'Digit3' });
    expect(pactModal).toEqual({ actionSig: 'pact', primaryKey: 'KeyP' });
    expect(pactCodex).toEqual({ actionSig: 'pact', primaryKey: 'KeyP' });
    expect(
      serializeBattleTurnActionSignature({ simInput: { type: 'flee' }, keys: ['KeyF'] }),
    ).toBeNull();
    expect(
      serializeBattleTurnActionSignature({ simInput: { type: 'move', dir: 'up' }, keys: ['KeyW'] }),
    ).toBeNull();

    // Audit 2ebedb7e [P0]: Verify ExploreScene effective motion mode parity — `os-reduced` keeps
    // `reducedMotion === false` (`full` -> 180ms cadence), ONLY `ui-reduced` uses 80ms cadence!
    expect(resolveEffectiveMotionMode(null, true)).toBe('full');
    expect(resolveEffectiveMotionMode('reduced', false)).toBe('reduced');

    // Consecutive identical turn-advancing actions (same actionSig OR same physical key across auto-promote) wait remaining cadence margin.
    expect(
      resolveBattleSameActionCadenceWaitMs({
        preset: 'normal',
        prevAction: skill0J,
        nextAction: skill0J,
        elapsedSinceLastDispatchMs: 25,
      }),
    ).toBe(BATTLE_SAME_ACTION_MIN_GAP_NORMAL_MS - 25);
    expect(
      resolveBattleSameActionCadenceWaitMs({
        preset: 'normal',
        prevAction: skill0J,
        nextAction: skill1J,
        elapsedSinceLastDispatchMs: 30,
      }),
    ).toBe(BATTLE_SAME_ACTION_MIN_GAP_NORMAL_MS - 30);
    // `os-reduced` MUST wait the full NORMAL cadence (`230ms`), NOT `130ms`!
    expect(
      resolveBattleSameActionCadenceWaitMs({
        preset: 'os-reduced',
        prevAction: pactModal,
        nextAction: pactCodex,
        elapsedSinceLastDispatchMs: 30,
      }),
    ).toBe(BATTLE_SAME_ACTION_MIN_GAP_NORMAL_MS - 30);
    // ONLY `ui-reduced` uses the reduced cadence (`130ms`).
    expect(
      resolveBattleSameActionCadenceWaitMs({
        preset: 'ui-reduced',
        prevAction: pactModal,
        nextAction: pactCodex,
        elapsedSinceLastDispatchMs: 30,
      }),
    ).toBe(BATTLE_SAME_ACTION_MIN_GAP_REDUCED_MS - 30);
    expect(
      resolveBattleSameActionCadenceWaitMs({
        preset: 'ui-reduced',
        prevAction: switch2,
        nextAction: switch2,
        elapsedSinceLastDispatchMs: BATTLE_SAME_ACTION_MIN_GAP_REDUCED_MS,
      }),
    ).toBe(0);

    // Distinct actions, first turn (`prevAction: null`), flee (`nextAction: null`), and elapsed >= minGap never wait.
    expect(
      resolveBattleSameActionCadenceWaitMs({
        preset: 'normal',
        prevAction: skill0J,
        nextAction: skill1K,
        elapsedSinceLastDispatchMs: 10,
      }),
    ).toBe(0);
    expect(
      resolveBattleSameActionCadenceWaitMs({
        preset: 'normal',
        prevAction: null,
        nextAction: skill0J,
        elapsedSinceLastDispatchMs: 0,
      }),
    ).toBe(0);
    expect(
      resolveBattleSameActionCadenceWaitMs({
        preset: 'normal',
        prevAction: skill0J,
        nextAction: null,
        elapsedSinceLastDispatchMs: 0,
      }),
    ).toBe(0);
    expect(
      resolveBattleSameActionCadenceWaitMs({
        preset: 'normal',
        prevAction: skill0J,
        nextAction: skill0J,
        elapsedSinceLastDispatchMs: Number.NaN,
      }),
    ).toBe(BATTLE_SAME_ACTION_MIN_GAP_NORMAL_MS);
    expect(
      resolveBattleSameActionCadenceWaitMs({
        preset: 'normal',
        prevAction: skill0J,
        nextAction: skill0J,
        elapsedSinceLastDispatchMs: -50,
      }),
    ).toBe(BATTLE_SAME_ACTION_MIN_GAP_NORMAL_MS);

    // Audit d3b265f7 [P0]/[P1]: A -> B (deferred ~180ms by ExploreScene) -> B sequence MUST anchor
    // B's cooldown strictly AFTER waitForDomSync commits B, NOT when B was initially pressed.
    const normalTracker = new BattleSameActionCadenceTracker('normal');
    // Turn 1: A (skill1K) committed at t=20ms.
    expect(normalTracker.computePreDispatchWaitMs(skill1K, 0)).toBe(0);
    normalTracker.recordCommitted(skill1K, 20);
    // Turn 2: Distinct B (skill0J) pressed at t=25ms -> 0 wait, ExploreScene defers B until t=183ms,
    // waitForDomSync observes B's committed turn at t=195ms.
    expect(normalTracker.computePreDispatchWaitMs(skill0J, 25)).toBe(0);
    normalTracker.recordCommitted(skill0J, 195);
    // Turn 3: Same B (skill0J) at t=198ms -> MUST wait full remaining 227ms (NOT 74ms from t=42ms!).
    expect(normalTracker.computePreDispatchWaitMs(skill0J, 198)).toBe(
      BATTLE_SAME_ACTION_MIN_GAP_NORMAL_MS - 3,
    );
    // Leaving battle / reset clears anchor immediately so next battle Turn 1 never waits.
    normalTracker.reset();
    expect(normalTracker.computePreDispatchWaitMs(skill0J, 200)).toBe(0);

    // Same A -> B (deferred 180ms/80ms) -> B guard for `os-reduced` (full 230ms) & `ui-reduced` (130ms).
    const osReducedTracker = new BattleSameActionCadenceTracker('os-reduced');
    osReducedTracker.recordCommitted(switch2, 10);
    expect(osReducedTracker.computePreDispatchWaitMs(pactCodex, 15)).toBe(0);
    osReducedTracker.recordCommitted(pactCodex, 195);
    expect(osReducedTracker.computePreDispatchWaitMs(pactModal, 200)).toBe(
      BATTLE_SAME_ACTION_MIN_GAP_NORMAL_MS - 5,
    );

    const uiReducedTracker = new BattleSameActionCadenceTracker('ui-reduced');
    uiReducedTracker.recordCommitted(switch2, 10);
    expect(uiReducedTracker.computePreDispatchWaitMs(pactCodex, 15)).toBe(0);
    uiReducedTracker.recordCommitted(pactCodex, 100);
    expect(uiReducedTracker.computePreDispatchWaitMs(pactModal, 105)).toBe(
      BATTLE_SAME_ACTION_MIN_GAP_REDUCED_MS - 5,
    );

    // Audit 2ebedb7e [P2] #4: Low-Hz (24Hz `--gpu`) Phaser 120-frame startup frame-floor guard
    // adds 0 frames at 60Hz and covers 12 frames (full/os-reduced) or 6 frames (ui-reduced) at 24Hz.
    expect(
      resolveLowHzStartupExtraCadenceFrames({
        preset: 'normal',
        measuredRafMs: 16.7,
        totalElapsedSinceCommitMs: 250,
      }),
    ).toBe(0);
    expect(
      resolveLowHzStartupExtraCadenceFrames({
        preset: 'normal',
        measuredRafMs: 42.3,
        totalElapsedSinceCommitMs: 254,
      }),
    ).toBe(6); // floor(254/42.3) = 6 elapsed -> 12 - 6 = 6 extra frames
    expect(
      resolveLowHzStartupExtraCadenceFrames({
        preset: 'os-reduced',
        measuredRafMs: 42.3,
        totalElapsedSinceCommitMs: 254,
      }),
    ).toBe(6);
    expect(
      resolveLowHzStartupExtraCadenceFrames({
        preset: 'ui-reduced',
        measuredRafMs: 42.3,
        totalElapsedSinceCommitMs: 170,
      }),
    ).toBe(2); // floor(170/42.3) = 4 elapsed -> 6 - 4 = 2 extra frames

    // Audit cea7679f #2 & #5 [P1]: Real behavioral cadence helper verification (replaces brittle indexOf!)
    // 1. Median of 3 rAF deltas resists single compressed <30ms vsync jitter tick
    expect(computeMedianRafPeriodMs([24.5, 42.3, 42.6])).toBeCloseTo(42.3, 2);
    expect(computeMedianRafPeriodMs([16.6, 16.7, 33.4])).toBeCloseTo(16.7, 2);

    // 2. Exact rafSeq gating covers initial boot, early Battle #2+, AND post-F5 reload (rafSeq resets to 0)
    expect(
      resolveLowHzStartupExtraCadenceFrames({
        preset: 'normal',
        measuredRafMs: 42.3,
        totalElapsedSinceCommitMs: 254,
        currentRafSeq: 40, // early Battle #2 (< 160)
        lastCommittedRafSeq: 34, // 6 frames elapsed -> needs 6 more to hit 12!
      }),
    ).toBe(6);
    expect(
      resolveLowHzStartupExtraCadenceFrames({
        preset: 'normal',
        measuredRafMs: 42.3,
        totalElapsedSinceCommitMs: 254,
        currentRafSeq: PHASER_STARTUP_COOLDOWN_RAF_LIMIT, // >= 160: past Phaser startup clamp -> 0 overhead!
        lastCommittedRafSeq: PHASER_STARTUP_COOLDOWN_RAF_LIMIT - 4,
      }),
    ).toBe(0);

    // 3. Simulated post-F5 reload (`rafSeq` resets 220 -> 5, cached period cleared) MUST re-arm 24Hz startup floor!
    const reloadTracker = new BattleSameActionCadenceTracker('normal');
    let simNow = 1000;
    let simRafSeq = 220;
    let cachedRafPeriod: number | null = 42.3;
    let sampleCount = 0;
    // Before reload (rafSeq=220 >= 160): steady-state needs only wall wait + 1 rAF (0 startup sampling!)
    reloadTracker.recordCommitted(skill0J, simNow, simRafSeq);
    simNow += 100;
    simRafSeq += 2;
    const preReloadWait = await waitForBattleSameActionCadence({
      preset: 'normal',
      cadence: reloadTracker,
      nextAction: skill0J,
      readRafSeq: async () => simRafSeq,
      sampleThreeRafDeltas: async () => {
        sampleCount += 1;
        return [24.0, 42.3, 42.6];
      },
      waitAnimationFrame: async () => {
        simRafSeq += 1;
        simNow += 42.3;
      },
      sleepMs: async (ms) => {
        simNow += ms;
        simRafSeq += Math.floor(ms / 42.3);
      },
      nowMs: () => simNow,
      getCachedStartupRafPeriodMs: () => cachedRafPeriod,
      setCachedStartupRafPeriodMs: (ms) => {
        cachedRafPeriod = ms;
      },
    });
    expect(sampleCount).toBe(0);
    expect(preReloadWait.extraFramesWaited).toBe(1);

    // Mid-run F5 reload resets Phaser (`rafSeq = 5`), tracker, and cached period!
    reloadTracker.reset();
    cachedRafPeriod = null;
    simRafSeq = 5;
    reloadTracker.recordCommitted(skill0J, simNow, simRafSeq);
    simNow += 40;
    simRafSeq += 1;
    const postReloadWait = await waitForBattleSameActionCadence({
      preset: 'normal',
      cadence: reloadTracker,
      nextAction: skill0J,
      readRafSeq: async () => simRafSeq,
      sampleThreeRafDeltas: async () => {
        sampleCount += 1;
        simRafSeq += 3; // 3 rAFs elapsed while sampling (with 1 jittered <30ms frame!)
        simNow += 24.0 + 42.3 + 42.6;
        return [24.0, 42.3, 42.6];
      },
      waitAnimationFrame: async () => {
        simRafSeq += 1;
        simNow += 42.3;
      },
      sleepMs: async (ms) => {
        simNow += ms;
        simRafSeq += Math.floor(ms / 42.3);
      },
      nowMs: () => simNow,
      getCachedStartupRafPeriodMs: () => cachedRafPeriod,
      setCachedStartupRafPeriodMs: (ms) => {
        cachedRafPeriod = ms;
      },
    });
    expect(sampleCount).toBe(1);
    expect(cachedRafPeriod).toBeCloseTo(42.3, 2);
    expect(simRafSeq - 5).toBeGreaterThanOrEqual(12); // Guaranteed >=12 frames across post-F5 startup!
    expect(postReloadWait.extraFramesWaited).toBeGreaterThan(0);

    // Audit 2ebedb7e [P1] #2: Run Node v26's native `stripTypeScriptTypes` across ALL `tools/playtest/*.ts`
    // files (7/7) — exact runtime parity, 0 FP on readonly type annotations, 0 FN on parameter properties / enums.
    expect(() =>
      stripTypeScriptTypes(
        'class Good { constructor(opts: { readonly port: number }, items: readonly string[]) {} }',
      ),
    ).not.toThrow();
    expect(() =>
      stripTypeScriptTypes('class Bad { constructor(cb: () => void, private x: number) {} }'),
    ).toThrow(/ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX|parameter property/i);

    const playtestDir = path.resolve(process.cwd(), 'tools/playtest');
    const playtestFiles = fs
      .readdirSync(playtestDir)
      .filter((f) => f.endsWith('.ts'))
      .sort();
    expect(playtestFiles.length).toBeGreaterThanOrEqual(7);
    for (const file of playtestFiles) {
      const src = fs.readFileSync(path.join(playtestDir, file), 'utf8');
      expect(() => stripTypeScriptTypes(src), `${file} must be Node strip-only compatible`).not.toThrow();
    }
  });

  it('Audit 2ebedb7e [P2] #5: after [W8e-1] chaser-interception battle leaves player standing on unresolved Sanctuary or Vault, decideExploreAction recovers via interact (Enter) with zero action_ignored', () => {
    // Scan deterministic seeds 1..64 instead of hardcoding seed=42 so dungeon-gen RNG changes never flake.
    let f1Run: RunState | null = null;
    let f2Run: RunState | null = null;
    for (let seed = 1; seed <= 64; seed += 1) {
      const cand1 = createShadowRun(seed, 5, { browserModes: DEFAULT_BROWSER_RUN_MODE_FLAGS });
      if ((cand1.dungeon.vaults ?? []).length === 0) continue;
      const cand2 = step(
        {
          ...cand1,
          dungeon: { ...cand1.dungeon, playerPos: { ...cand1.dungeon.stairsPos }, stairsUnlocked: true },
        },
        { type: 'descend' },
        CONTENT_PACK,
      );
      if ((cand2.dungeon.sanctuaries ?? []).length > 0) {
        f1Run = cand1;
        f2Run = cand2;
        break;
      }
    }
    expect(f1Run).not.toBeNull();
    expect(f2Run).not.toBeNull();
    const sanctuary = (f2Run!.dungeon.sanctuaries ?? [])[0];
    const vault = (f1Run!.dungeon.vaults ?? [])[0];
    expect(sanctuary).toBeDefined();
    expect(vault).toBeDefined();

    // (a) Post-[W8e-1] standing on unresolved Floor-2 Sanctuary with injured party -> interact opens Sanctuary modal.
    const injuredMembers = f2Run!.party.members.map((m) => ({
      ...m,
      hp: Math.max(1, Math.floor(m.maxHp * 0.5)),
    }));
    const standingOnUnresolvedSanctuary: RunState = {
      ...f2Run!,
      phase: 'explore',
      sanctuaryMode: true,
      party: { ...f2Run!.party, members: injuredMembers },
      dungeon: {
        ...f2Run!.dungeon,
        playerPos: { ...sanctuary!.pos },
        sanctuaries: f2Run!.dungeon.sanctuaries!.map((s, idx) =>
          idx === 0 ? { ...s, used: false } : s,
        ),
      },
    };
    const sancPlan = decideExploreAction(standingOnUnresolvedSanctuary, {
      stepsOnFloor: 10,
      battlesOnFloor: 2,
      avoidEncounters: true,
    });
    expect(sancPlan.simInput).toEqual({ type: 'interact' });
    expect(sancPlan.keys).toEqual(['Enter']);
    const afterSanc = step(standingOnUnresolvedSanctuary, sancPlan.simInput, CONTENT_PACK);
    expect(afterSanc.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect(afterSanc.pendingSanctuaryId).toBe(sanctuary!.id);

    // (b) Post-[W8e-1] standing on unopened Floor-1 Vault with healthy party -> interact opens Vault modal.
    const standingOnUnopenedVault: RunState = {
      ...f1Run!,
      phase: 'explore',
      vaultMode: true,
      dungeon: {
        ...f1Run!.dungeon,
        playerPos: { ...vault!.pos },
        vaults: f1Run!.dungeon.vaults!.map((v, idx) =>
          idx === 0 ? { ...v, opened: false } : v,
        ),
        shrines: f1Run!.dungeon.shrines.map((sh) => ({ ...sh, claimed: true })),
        encounters: f1Run!.dungeon.encounters.map((enc) => ({ ...enc, resolved: true })),
      },
    };
    const vaultPlan = decideExploreAction(standingOnUnopenedVault, {
      stepsOnFloor: 10,
      battlesOnFloor: 2,
      avoidEncounters: true,
    });
    expect(vaultPlan.simInput).toEqual({ type: 'interact' });
    expect(vaultPlan.keys).toEqual(['Enter']);
    const afterVault = step(standingOnUnopenedVault, vaultPlan.simInput, CONTENT_PACK);
    expect(afterVault.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    expect(afterVault.pendingVaultId).toBe(vault!.id);
  });

  it('Audit a7ef3e7f #5 [P1]: newly merged main commits (53c2a34 f3_kiln P2 60->36, af6369e target-switch cadence clear, b79f767 stale 72->84 meta codex healing) stay locked', () => {
    // (1) 53c2a34: f3_kiln Phase-2 chargeShieldGain === 36 prevents 35-turn shield stalemate under decideBattleAction
    const kilnSpec = getBossArchetypeSpec('f3_kiln');
    expect(kilnSpec?.phaseCharges[2]?.chargeShieldGain).toBe(36);
    const baseRaw = createShadowRun(42, 5);
    const kilnSp = CONTENT_PACK.species.find((s) => s.id === 'ember_kiln')!;
    const vermSp = CONTENT_PACK.species.find((s) => s.id === 'seal_vermilion')!;
    const mkUnit = (
      uid: string,
      spId: string,
      row: 'front' | 'back',
      overrides: Partial<CreatureInstance>,
    ): CreatureInstance => {
      const sp = CONTENT_PACK.species.find((s) => s.id === spId)!;
      return {
        uid,
        speciesId: sp.id,
        clan: sp.clan,
        element: sp.element,
        row,
        level: 3,
        maxHp: sp.baseStats.maxHp,
        hp: sp.baseStats.maxHp,
        atk: sp.baseStats.atk,
        def: sp.baseStats.def,
        spd: sp.baseStats.spd,
        shield: 0,
        weakness: 0,
        charge: 0,
        maxCharge: 4,
        hostility: 0,
        skillIds: [...sp.skillIds],
        statuses: [],
        affixes: [],
        ...overrides,
      };
    };
    const kilnParty = [
      mkUnit('p_echo', 'echo_eave', 'front', { level: 3, maxHp: 118, hp: 118, atk: 24, def: 14, spd: 16 }),
      mkUnit('p_abyss', 'corrode_abyss', 'front', { level: 3, maxHp: 124, hp: 124, atk: 25, def: 15, spd: 13 }),
      mkUnit('p_moss', 'corrode_moss', 'front', { level: 3, maxHp: 114, hp: 114, atk: 22, def: 13, spd: 14 }),
    ];
    // Start with shield=0, charge=null, turnsSinceCharge=1 so live `step()` -> `advanceBossTurnEnd`
    // genuinely arms Phase-2 `kiln_inferno` from `F3_KILN_SPEC` with `chargeShieldGain === 36`!
    let kilnState: RunState = {
      ...baseRaw,
      phase: 'battle',
      floor: 3,
      relics: [
        { id: 'relic_corrode_censer', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_ember_flint', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      party: { activeIndex: 0, maxSize: 3, members: kilnParty },
      battle: {
        encounterId: 'enc_f3_boss_kiln',
        isBoss: true,
        turn: 1,
        enemies: [
          mkUnit('boss_kiln', kilnSp.id, 'front', {
            maxHp: 220,
            hp: 105,
            atk: 26,
            def: 26,
            spd: 14,
            shield: 0,
            weakness: 0,
          }),
          mkUnit('add_verm', vermSp.id, 'back', {
            maxHp: 64,
            hp: 0,
          }),
        ],
        enemyIntents: [],
        pactTargetUid: 'boss_kiln',
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 2500,
          breakdown: { baseBp: 1500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: false,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: 'boss_kiln',
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 1,
          summonCount: 1,
          charge: null,
        },
      },
    };
    const kilnMirror = new BattleUiMirror();
    let kilnActions = 0;
    let kilnIgnored = 0;
    let sawLiveP2Charge36 = false;
    while (kilnState.phase === 'battle' && kilnActions < 25) {
      const plan = decideBattleAction(kilnState, kilnMirror);
      const next = step(kilnState, plan.simInput, CONTENT_PACK);
      if (next.lastEvents.some((ev) => ev.type === 'action_ignored')) {
        kilnIgnored += 1;
      }
      if (
        next.phase === 'battle' &&
        next.lastEvents.some((ev) => ev.type === 'boss_charge_started')
      ) {
        const liveBoss = next.battle?.enemies.find((e) => e.uid === 'boss_kiln');
        expect(next.battle?.bossState?.charge?.ultimateId).toBe(
          kilnSpec?.phaseCharges[2]?.ultimateId,
        );
        expect(liveBoss?.shield).toBe(36);
        sawLiveP2Charge36 = true;
      }
      kilnState = next;
      kilnActions += 1;
    }
    expect(kilnIgnored).toBe(0);
    expect(sawLiveP2Charge36).toBe(true);
    expect(kilnState.phase).toBe('explore'); // Genuine boss victory (never gameover or 35-turn stalemate!)

    // (2) af6369e: ExploreScene clears lastDispatchedBattleTurnAction on explicit manual target change
    const exploreSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(exploreSrc).toMatch(/if\s*\(\s*targetChanged\s*\)\s*\{\s*this\.lastDispatchedBattleTurnAction\s*=\s*null;/);
    const retargetAction = serializeBattleTurnActionSignature({
      simInput: { type: 'use_skill', skillIndex: 0 },
      keys: ['Tab', 'KeyJ'],
    });
    expect(retargetAction).toEqual({ actionSig: 'skill:0', primaryKey: 'KeyJ' });

    // (3) b79f767: stale totalSpeciesCount=72 heals cleanly to live CONTENT_PACK.species.length (84)
    const defaultMeta = createDefaultMetaProgress(CONTENT_PACK);
    const stale72Meta = {
      ...defaultMeta,
      codex: {
        ...defaultMeta.codex,
        totalSpeciesCount: 72,
      },
    };
    const evaluated = evaluateMetaProgress(stale72Meta, CONTENT_PACK);
    expect(evaluated.unlockedStarterIds.length).toBeGreaterThanOrEqual(3);
    const loadout = buildHubRunLoadout(stale72Meta, CONTENT_PACK);
    expect(loadout.codex?.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
    expect(loadout.codex?.totalSpeciesCount).toBeGreaterThanOrEqual(84);
    expect(loadout.starterParty.length).toBe(3);
  });

  it('eb25a0a + [R64-1] + Passive UI Layout Overflow Diagnostics: mirrors living-active duplicate -1, clears manual target lock at <2 living foes, reads real pactReplaceRecommendedSlot & detects DOM overflows', () => {
    const mkUnit = (
      uid: string,
      speciesId: string,
      row: 'front' | 'back',
      overrides: Partial<CreatureInstance> = {},
    ): CreatureInstance => {
      const sp = CONTENT_PACK.species.find((s) => s.id === speciesId)!;
      return {
        uid,
        speciesId: sp.id,
        clan: sp.clan,
        element: sp.element,
        row,
        level: 2,
        maxHp: sp.baseStats.maxHp,
        hp: sp.baseStats.maxHp,
        atk: sp.baseStats.atk,
        def: sp.baseStats.def,
        spd: sp.baseStats.spd,
        shield: 0,
        weakness: 0,
        charge: 0,
        maxCharge: 4,
        hostility: 0,
        skillIds: [...sp.skillIds],
        statuses: [],
        affixes: [],
        ...overrides,
      };
    };

    // (1) eb25a0a: living active duplicate ONLY -> returns -1 (`[0] 仅结契入谱`), never sacrifices distinct bench!
    const activeOnlyDupParty = [
      mkUnit('m0', 'echo_eave', 'front', { hp: 78, maxHp: 78 }),
      mkUnit('m1', 'corrode_moss', 'back', { hp: 80, maxHp: 84 }),
      mkUnit('m2', 'ember_candle', 'back', { hp: 70, maxHp: 84 }),
    ];
    expect(resolveEngineExpectedPactReplaceSlot(activeOnlyDupParty, 0, 'echo_eave')).toBe(-1);
    expect(resolveRecommendedPactReplaceSlot(activeOnlyDupParty, 0, 'echo_eave')).toBe(-1);

    // Bench duplicate present alongside living active duplicate -> still replaces bench duplicate (slot 2)!
    const bothDupParty = [
      mkUnit('m0', 'echo_eave', 'front', { hp: 78, maxHp: 78 }),
      mkUnit('m1', 'corrode_moss', 'back', { hp: 80, maxHp: 84 }),
      mkUnit('m2', 'echo_eave', 'back', { hp: 78, maxHp: 78 }),
    ];
    expect(resolveEngineExpectedPactReplaceSlot(bothDupParty, 0, 'echo_eave')).toBe(2);
    expect(resolveRecommendedPactReplaceSlot(bothDupParty, 0, 'echo_eave')).toBe(2);

    // Fainted active duplicate -> replaces fainted active slot (slot 0)!
    const faintedActiveDupParty = [
      mkUnit('m0', 'echo_eave', 'front', { hp: 0, maxHp: 78 }),
      mkUnit('m1', 'corrode_moss', 'back', { hp: 80, maxHp: 84 }),
      mkUnit('m2', 'ember_candle', 'back', { hp: 70, maxHp: 84 }),
    ];
    expect(resolveEngineExpectedPactReplaceSlot(faintedActiveDupParty, 0, 'echo_eave')).toBe(0);

    // `decideBattleAction` emits explicit `['KeyP', 'Digit0']` (`replaceSlotIndex: -1`) when pacting living active duplicate
    const baseRaw = createShadowRun(42, 5);
    const pactDupState: RunState = {
      ...baseRaw,
      phase: 'battle',
      codex: { ...baseRaw.codex, entries: {}, pactedSpeciesCount: 0 },
      party: { activeIndex: 0, maxSize: 3, members: activeOnlyDupParty },
      battle: {
        encounterId: 'enc_dup_test',
        isBoss: false,
        turn: 2,
        enemies: [mkUnit('e0', 'echo_eave', 'front', { hp: 18, maxHp: 78, weakness: 3 })],
        enemyIntents: [],
        pactTargetUid: 'e0',
        pactFactors: {
          weakness: 3,
          sameClanCount: 1,
          hostility: 0,
          chanceBp: 7600,
          breakdown: { baseBp: 4400, weaknessBp: 2400, sameClanBp: 800, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
      },
    };
    const dupPlan = decideBattleAction(pactDupState, new BattleUiMirror());
    expect(dupPlan.expectsPactReplaceModal).toBe(true);
    expect(dupPlan.keys).toEqual(['KeyP', 'Digit0']);
    expect(dupPlan.simInput).toEqual({ type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 });

    // (2) `@mon-core [R64-1]`: BattleUiMirror clears `hasManualTargetSelection` when <2 living foes remain
    const r64Mirror = new BattleUiMirror();
    r64Mirror.selectedTargetIndex = 0;
    r64Mirror.hasManualTargetSelection = true;
    // With 2 living enemies, manual target lock stays true
    expect(
      r64Mirror.resolveSelectedTargetIndex({
        ...pactDupState.battle!,
        enemies: [
          mkUnit('b0', 'corrode_fume', 'front', { hp: 100 }),
          mkUnit('a1', 'corrode_thorn', 'back', { hp: 50 }),
        ],
      }),
    ).toBe(0);
    expect(r64Mirror.hasManualTargetSelection).toBe(true);
    // Once escort dies (livingFoeCount = 1 < 2), manual target lock MUST clear while keeping selectedTargetIndex=0
    expect(
      r64Mirror.resolveSelectedTargetIndex({
        ...pactDupState.battle!,
        enemies: [
          mkUnit('b0', 'corrode_fume', 'front', { hp: 100 }),
          mkUnit('a1', 'corrode_thorn', 'back', { hp: 0 }),
        ],
      }),
    ).toBe(0);
    expect(r64Mirror.hasManualTargetSelection).toBe(false);
    // When Phase-2 boss later summons a fresh back-row add, `hasManualTargetSelection` remains false (restores auto-back-snipe!)
    expect(
      r64Mirror.resolveSelectedTargetIndex({
        ...pactDupState.battle!,
        enemies: [
          mkUnit('b0', 'corrode_fume', 'front', { hp: 100 }),
          mkUnit('a2', 'corrode_thorn', 'back', { hp: 60 }),
        ],
      }),
    ).toBe(0);
    expect(r64Mirror.hasManualTargetSelection).toBe(false);
    // Empty enemy list also clears manual lock cleanly
    r64Mirror.hasManualTargetSelection = true;
    expect(r64Mirror.resolveSelectedTargetIndex(null)).toBe(0);
    expect(r64Mirror.hasManualTargetSelection).toBe(false);

    // (3) Terminal step sync timeout guard & pactReplaceModal recommendedSlotIndex parity (incl. missing null marker)
    expect(resolveStepSyncTimeoutMs(true)).toBe(5000);
    expect(resolveStepSyncTimeoutMs(false)).toBe(1500);
    expect(verifyPactReplaceRecommendedSlot(-1, -1, 'test/act#1', 'echo_eave')).toBeNull();
    expect(verifyPactReplaceRecommendedSlot(undefined, -1, 'test/act#1', 'echo_eave')).toBeNull();
    expect(verifyPactReplaceRecommendedSlot(null, -1, 'test/act#1', 'echo_eave')).toContain(
      'DOM=null vs engine=-1',
    );
    expect(verifyPactReplaceRecommendedSlot(null, 1, 'test/act#1', 'seal_stele')).toContain(
      'DOM=null vs engine=1',
    );
    expect(verifyPactReplaceRecommendedSlot(2, -1, 'test/act#1', 'echo_eave')).toContain(
      'DOM=2 vs engine=-1',
    );

    // Defensive boundary parity with sceneHelpers.ts: non-array, sparse/null member, NaN/Infinity HP
    expect(
      resolveEngineExpectedPactReplaceSlot(null as unknown as CreatureInstance[], 0, 'echo_eave'),
    ).toBe(-1);
    expect(
      resolveRecommendedPactReplaceSlot(null as unknown as CreatureInstance[], 0, 'echo_eave'),
    ).toBe(-1);
    const rareThree = CONTENT_PACK.species.filter((s) => s.rarity === 'rare').slice(0, 3);
    expect(rareThree.length).toBe(3);
    const sparseParty = [
      mkUnit('m0', rareThree[0]!.id, 'front', { hp: 100, maxHp: 100 }),
      null as unknown as CreatureInstance,
      mkUnit('m2', rareThree[1]!.id, 'back', { hp: 100, maxHp: 100 }),
    ];
    expect(resolveEngineExpectedPactReplaceSlot(sparseParty, 0, 'echo_eave')).toBe(2);
    expect(resolveRecommendedPactReplaceSlot(sparseParty, 0, 'echo_eave')).toBe(2);
    const holeParty = new Array<CreatureInstance>(3);
    holeParty[0] = mkUnit('m0', rareThree[0]!.id, 'front', { hp: 100, maxHp: 100 });
    holeParty[2] = mkUnit('m2', rareThree[1]!.id, 'back', { hp: 100, maxHp: 100 });
    expect(resolveRecommendedPactReplaceSlot(holeParty, 0, 'echo_eave')).toBe(2);
    const nanHpParty = [
      mkUnit('m0', rareThree[0]!.id, 'front', { hp: Number.NaN, maxHp: 100 }),
      mkUnit('m1', rareThree[1]!.id, 'back', { hp: Number.POSITIVE_INFINITY, maxHp: Number.NaN }),
      mkUnit('m2', rareThree[2]!.id, 'back', { hp: 100, maxHp: 100 }),
    ];
    // Slot 0 has NaN hp -> !(NaN > 0) treated as fainted first
    expect(resolveEngineExpectedPactReplaceSlot(nanHpParty, 0, 'echo_eave')).toBe(0);
    expect(resolveRecommendedPactReplaceSlot(nanHpParty, 0, 'echo_eave')).toBe(0);

    // (4) Real mounted `mountHud` + `mountPactReplaceModal` + `PASSIVE_PROBE_SCRIPT.readDom()`:
    //     verifies `pactReplaceRecommendedSlot` (-1 and bench slot 1) AND passive DOM overflow detection!
    mountedEnv = installMountedUiEnv();
    const hud = mountHud(mountedEnv.root as unknown as HTMLElement, {
      onUseSkill() {},
      onAttemptPact() {},
    });
    activeHud = hud;
    const pactModal = mountPactReplaceModal(mountedEnv.root as unknown as HTMLElement, {
      onSelectSlot: () => {},
    });
    try {
      const exploreSynergyState: RunState = {
        ...baseRaw,
        phase: 'explore',
        relicSynergyMode: true,
        relics: [
          { id: 'relic_corrode_censer', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_shatter_net', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
      };
      const vmExplore = projectRunStateToViewModel(exploreSynergyState, { content: CONTENT_PACK });
      hud.update(vmExplore);
      const vmBattle = projectRunStateToViewModel(pactDupState, { content: CONTENT_PACK });
      const modalSlots = vmBattle.party.map((u, idx) => ({
        slotIndex: idx,
        unit: {
          ...u,
          affixes: [
            { id: 'a1', name: '疾风', polarity: 'positive' as const, summary: '速度 +3 · 先手压制' },
            { id: 'a2', name: '清露', polarity: 'tradeoff' as const, summary: '结契 +5% · 攻 -6%' },
          ],
        },
        isLivingActive: idx === 0,
        isRecommended: false,
      }));

      // (4a) recommendedSlotIndex === -1 -> DOM reads pactReplaceRecommendedSlot === -1
      pactModal.open({
        targetIndex: 0,
        targetName: '檐鸣兽',
        targetSpeciesId: 'echo_eave',
        targetClan: 'echo',
        targetElement: 'metal',
        chancePct: 76,
        slots: modalSlots,
        recommendedSlotIndex: -1,
      });
      // Positive control ([R134-Play-1] / R45): unsynced visible .nc-whisper-bar behind open modal is caught!
      expect(mountedEnv.readUiLayoutOverflows().some((o) => o.kind === 'whisper_bar_modal_bleed')).toBe(true);
      // Mirror ExploreScene.ts: sync HUD modal overlay visibility so .nc-whisper-bar hides cleanly
      hud.syncModalOverlayVisibility?.(true);
      const domNeg1 = mountedEnv.readDom();
      expect(domNeg1.pactReplaceOpen).toBe(true);
      expect(domNeg1.pactReplaceRecommendedSlot).toBe(-1);
      // Default hot-polling readDom() MUST NOT compute layout overflows (zero forced reflows)
      expect(domNeg1.uiLayoutOverflows).toBeUndefined();
      // Opt-in readUiLayoutOverflows() with synced hidden whisper & default dimensions -> zero false positives
      expect(mountedEnv.readUiLayoutOverflows()).toEqual([]);

      // (4b) recommendedSlotIndex === 1 -> DOM reads pactReplaceRecommendedSlot === 1
      pactModal.open({
        targetIndex: 0,
        targetName: '碑印兽',
        targetSpeciesId: 'seal_stele',
        targetClan: 'seal',
        targetElement: 'earth',
        chancePct: 68,
        slots: modalSlots.map((s) => ({ ...s, isRecommended: s.slotIndex === 1 })),
        recommendedSlotIndex: 1,
      });
      expect(mountedEnv.readDom().pactReplaceRecommendedSlot).toBe(1);

      // (4c) Inject realistic overflow dimensions on pact-replace affix summary while modal is open,
      //      then close modal + restore whisper ([R134-Play-1]) and test whisper/synergy/floor-chip overflows!
      const whisperEl = mountedEnv.root.querySelector('.nc-whisper-bar');
      const synergyEl = mountedEnv.root.querySelector('.nc-synergy-strip');
      const affixEl = mountedEnv.root.querySelector('.nc-pact-replace-affix-summary');
      const chipEl = mountedEnv.root.querySelector('.nc-floor-telemetry .nc-floor-chip');
      expect(whisperEl).not.toBeNull();
      expect(synergyEl).not.toBeNull();
      expect(affixEl).not.toBeNull();
      expect(chipEl).not.toBeNull();
      affixEl!.clientHeight = 28;
      affixEl!.scrollHeight = 46;
      expect(mountedEnv.readDom().uiLayoutOverflows).toBeUndefined();
      expect(mountedEnv.readUiLayoutOverflows().map((o) => o.kind)).toContain('pact_replace_affix_clipped');
      affixEl!.scrollHeight = 30;
      expect(mountedEnv.readUiLayoutOverflows()).toEqual([]);

      // Close pact-replace modal and restore HUD whisper bar (verifying [R134-Play-1] post-close restoration)
      pactModal.close();
      hud.syncModalOverlayVisibility?.(false);
      expect(whisperEl!.hidden).toBe(false);
      whisperEl!.clientWidth = 369;
      whisperEl!.scrollWidth = 453;
      synergyEl!.hidden = false;
      synergyEl!.clientWidth = 410;
      synergyEl!.scrollWidth = 486;
      // Intentional horizontal scroll (`overflow-x: auto` in styles.css:2069) MUST NOT false-alarm on X
      synergyEl!.style.overflowX = 'auto';
      chipEl!.clientWidth = 52;
      chipEl!.scrollWidth = 68;

      // Default readDom() stays reflow-free (undefined) even when overflow dimensions exist
      expect(mountedEnv.readDom().uiLayoutOverflows).toBeUndefined();

      const autoScrollSamples = mountedEnv.readUiLayoutOverflows();
      const autoKinds = autoScrollSamples.map((o) => o.kind);
      expect(autoKinds).toContain('whisper_overflow');
      expect(autoKinds).not.toContain('synergy_strip_overflow');
      expect(autoKinds).toContain('floor_chip_overflow');

      // Vertical clipping on .nc-synergy-strip (or non-auto overflow-x) IS still flagged!
      synergyEl!.clientHeight = 26;
      synergyEl!.scrollHeight = 42;
      const verticalOverflowSamples = mountedEnv.readDom(true).uiLayoutOverflows ?? [];
      expect(
        verticalOverflowSamples.some((o) => o.kind === 'synergy_strip_overflow' && o.axis === 'y'),
      ).toBe(true);
      synergyEl!.scrollHeight = 26;
      synergyEl!.style.overflowX = 'hidden';
      const clippedXSamples = mountedEnv.readUiLayoutOverflows();
      expect(
        clippedXSamples.some((o) => o.kind === 'synergy_strip_overflow' && o.axis === 'x'),
      ).toBe(true);

      // Negative control: within <= 2px tolerance -> zero overflow alerts!
      whisperEl!.scrollWidth = 371;
      synergyEl!.scrollWidth = 412;
      chipEl!.scrollWidth = 54;
      expect(mountedEnv.readUiLayoutOverflows()).toEqual([]);

      // (5) Audit R12 Finding #3 + Audit R13 Finding #3 [P1]: real mountHud + PASSIVE_PROBE_SCRIPT.readDom()
      //     + verifyDomMatchesShadow on 5th final boss `f5_abyss_fume` across P1 lock vs P3 unlock,
      //     AND a 2-enemy `[f5FumeBoss, add]` sub-case targeting `selectedTargetIndex: 1` (so
      //     `enemy.uid !== battle.pactTargetUid`, forcing REAL recomputation of R64 dual-hostility
      //     `max(0, floorHostility + enemy.hostility)` in BOTH `liveAdapter.ts` and `strategy.ts`!).
      const fumeSpecies = CONTENT_PACK.species.find((s) => s.id === 'corrode_fume')!;
      const abyssSpecies = CONTENT_PACK.species.find((s) => s.id === 'corrode_abyss')!;
      const cleanMembers = baseRaw.party.members.map((m) => ({ ...m, affixes: [] }));
      const fumeSameClan = cleanMembers.filter((m) => m.hp > 0 && m.clan === fumeSpecies.clan).length;
      const fumeBaseBp = fumeSpecies.basePactBp ?? 2500;
      const fumeWeaknessBp = 4 * 800;
      const fumeSameClanBp = fumeSameClan * 800;
      const fumeHostility = 18 + 10;
      const fumeHostilityPenaltyBp = fumeHostility * 50;
      const fumeChanceBp = Math.max(
        500,
        Math.min(9500, fumeBaseBp + fumeWeaknessBp + fumeSameClanBp - fumeHostilityPenaltyBp),
      );
      const f5FumeBoss: CreatureInstance = {
        ...mkUnit('f5_fume_0', 'corrode_fume', 'front', {
          level: 5,
          maxHp: 220,
          hp: 150,
          weakness: 4,
          hostility: 10,
        }),
        skillIds: [...fumeSpecies.skillIds],
      };
      const f5Add: CreatureInstance = {
        ...mkUnit('f5_abyss_1', 'corrode_abyss', 'back', {
          level: 5,
          maxHp: 140,
          hp: 110,
          weakness: 2,
          hostility: 10,
        }),
        skillIds: [...abyssSpecies.skillIds],
      };
      const f5FumeBase: RunState = {
        ...baseRaw,
        floor: 5,
        phase: 'battle',
        floorHostility: 18,
        party: {
          activeIndex: 0,
          maxSize: 3,
          members: cleanMembers,
        },
        battle: {
          encounterId: 'enc_f5_elite_abyss_fume',
          isBoss: true,
          turn: 3,
          enemies: [f5FumeBoss, f5Add],
          enemyIntents: [],
          pactTargetUid: f5FumeBoss.uid,
          pactFactors: {
            weakness: 4,
            sameClanCount: fumeSameClan,
            hostility: fumeHostility,
            chanceBp: fumeChanceBp,
            breakdown: {
              baseBp: fumeBaseBp,
              weaknessBp: fumeWeaknessBp,
              sameClanBp: fumeSameClanBp,
              hostilityPenaltyBp: fumeHostilityPenaltyBp,
            },
            bondCondition: fumeSpecies.bondCondition ?? null,
            conditionMet: true,
          },
          pactAttempts: 0,
          maxPactAttempts: 3,
          enemyShieldBroken: true,
          enemyAdvantageHits: 2,
          enemyAdvantageHitsByUid: { [f5FumeBoss.uid]: 2 },
          enemyEnrageStacks: 0,
          awaitingAction: 'player',
          skillCooldowns: {},
          bossState: {
            archetypeId: 'f5_abyss_fume',
            bossUid: f5FumeBoss.uid,
            phase: 1,
            maxPhases: 3,
            phaseThresholdsBp: [6500, 3500],
            turnsSinceCharge: 0,
            summonCount: 0,
            charge: null,
          },
        },
      };
      pactModal.close();
      hud.update(projectRunStateToViewModel(f5FumeBase, { content: CONTENT_PACK, selectedTargetIndex: 0 }));
      const domF5P1 = mountedEnv.readDom();
      expect(domF5P1.conditionPillState).toBe('unmet');
      expect(
        verifyDomMatchesShadow(domF5P1, f5FumeBase, {
          selectedTargetIndex: 0,
          checkBindingChance: true,
        }),
      ).toEqual([]);

      const f5FumeP3: RunState = {
        ...f5FumeBase,
        battle: {
          ...f5FumeBase.battle!,
          bossState: { ...f5FumeBase.battle!.bossState!, phase: 3 },
        },
      };
      hud.update(projectRunStateToViewModel(f5FumeP3, { content: CONTENT_PACK, selectedTargetIndex: 0 }));
      const domF5P3 = mountedEnv.readDom();
      expect(domF5P3.conditionPillState).toBe('met');
      expect(
        verifyDomMatchesShadow(domF5P3, f5FumeP3, {
          selectedTargetIndex: 0,
          checkBindingChance: true,
        }),
      ).toEqual([]);

      // Non-default target (selectedTargetIndex=1, uid='f5_abyss_1' !== pactTargetUid='f5_fume_0'):
      // forces live recomputation with positive dual-hostility (floorHostility=18 + enemy.hostility=10 = 28 -> -1400bp)
      const addSameClan = cleanMembers.filter((m) => m.hp > 0 && m.clan === abyssSpecies.clan).length;
      const addBaseBp = abyssSpecies.basePactBp ?? 2500;
      const expectedAddPosPct = Math.round(
        Math.max(500, Math.min(9500, addBaseBp + 2 * 800 + addSameClan * 800 - (18 + 10) * 50)) / 100,
      );
      hud.update(projectRunStateToViewModel(f5FumeP3, { content: CONTENT_PACK, selectedTargetIndex: 1 }));
      const domAddPos = mountedEnv.readDom();
      expect(domAddPos.bindingChancePct).toBe(expectedAddPosPct);
      expect(
        verifyDomMatchesShadow(domAddPos, f5FumeP3, {
          selectedTargetIndex: 1,
          checkBindingChance: true,
        }),
      ).toEqual([]);
      // Negative control: corrupting floorHostility in shadow MUST be caught by verifyDomMatchesShadow!
      expect(
        verifyDomMatchesShadow(domAddPos, { ...f5FumeP3, floorHostility: 0 }, {
          selectedTargetIndex: 1,
          checkBindingChance: true,
        }).length,
      ).toBeGreaterThan(0);

      // Negative floorHostility clamp parity (floorHostility=-15 + enemy.hostility=10 -> max(0, -5) = 0bp penalty)
      const f5NegHostility: RunState = { ...f5FumeP3, floorHostility: -15 };
      const expectedAddNegPct = Math.round(
        Math.max(500, Math.min(9500, addBaseBp + 2 * 800 + addSameClan * 800)) / 100,
      );
      expect(expectedAddNegPct).toBeGreaterThan(expectedAddPosPct);
      hud.update(projectRunStateToViewModel(f5NegHostility, { content: CONTENT_PACK, selectedTargetIndex: 1 }));
      const domAddNeg = mountedEnv.readDom();
      expect(domAddNeg.bindingChancePct).toBe(expectedAddNegPct);
      expect(
        verifyDomMatchesShadow(domAddNeg, f5NegHostility, {
          selectedTargetIndex: 1,
          checkBindingChance: true,
        }),
      ).toEqual([]);
    } finally {
      pactModal.destroy();
    }
  });

  it('Red-Team b49fd67 [P2]: waitResumeSettled settles immediately and clears its timeout when pausePerfRecording (depth=1) or resetPerfBuffers switches epoch', async () => {
    vi.useFakeTimers();
    const h = createProbeRuntimeHarness({ stallRaf: true, autoTickRafOnScreenshot: false });
    const probe = h.getProbe();

    // (1) Epoch switch via pausePerfRecording() at pauseDepth === 1
    await pausePerfRecording(h.page);
    h.advanceNow(50);
    let pauseSettled = false;
    const waitAcrossPause = resumePerfRecordingWithStatus(h.page, 5000).then((res) => {
      pauseSettled = true;
      return res;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(pauseSettled).toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    await pausePerfRecording(h.page);
    await Promise.resolve();
    await Promise.resolve();
    expect(pauseSettled).toBe(true);
    await expect(waitAcrossPause).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(probe.getPerfPauseState!().resumeTimeoutCount).toBe(0);

    // (2) Epoch switch via resetPerfBuffers()
    h.advanceNow(30);
    let resetSettled = false;
    const waitAcrossReset = resumePerfRecordingWithStatus(h.page, 5000).then((res) => {
      resetSettled = true;
      return res;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(resetSettled).toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    probe.resetPerfBuffers();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(resetSettled).toBe(true);
    await expect(waitAcrossReset).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(probe.getPerfPauseState!().resumeTimeoutCount).toBe(0);
  });

  it('Red-Team b49fd67 [P2]: aggregateProbeTelemetry enforces identical single/multi-segment sanitization (resumeTimeoutCount, totalFrames, medianMs) and avoids argument stack overflow on large rawFrames', () => {
    const mkSeg = (overrides?: {
      readonly framePacing?: Partial<FramePacingSummary>;
      readonly resumeTimeoutCount?: number;
      readonly gameplayFrameDeltas?: number[];
      readonly bootFrameDeltas?: number[];
    }): ProbeTelemetrySegment => ({
      errors: [],
      warnings: [],
      framePacing: {
        totalFrames: 3,
        medianMs: 16.67,
        effectiveHz: 60,
        maxFrameMs: 16.67,
        p95Ms: 16.67,
        p99Ms: 16.67,
        over20ms: 0,
        over33ms: 0,
        over50ms: 0,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0,
        bootFrames: 0,
        bootMaxFrameMs: 0,
        ...overrides?.framePacing,
      },
      longTasks: {
        supported: true,
        bootCount: 0,
        bootMaxMs: 0,
        gameplayCount: 0,
        gameplayMaxMs: 0,
        gameplayTotalMs: 0,
        totalCount: 0,
        maxDurationMs: 0,
      },
      battleEntries: [],
      resumeTimeoutCount: overrides?.resumeTimeoutCount ?? 0,
      rawFrames: {
        gameplayFrameDeltas: overrides?.gameplayFrameDeltas ?? [16.67, 16.67, 16.67],
        bootFrameDeltas: overrides?.bootFrameDeltas ?? [],
      },
    });

    // [QA-R44-1] Single-segment & multi-segment NaN / negative / Infinity resumeTimeoutCount MUST
    // preserve NaN fail-closed (never silently coercing corrupted telemetry to 0)
    expect(Number.isNaN(aggregateProbeTelemetry([mkSeg({ resumeTimeoutCount: Number.NaN })]).resumeTimeoutCount)).toBe(true);
    expect(Number.isNaN(aggregateProbeTelemetry([mkSeg({ resumeTimeoutCount: -4 })]).resumeTimeoutCount)).toBe(true);
    expect(
      Number.isNaN(
        aggregateProbeTelemetry([mkSeg({ resumeTimeoutCount: Number.POSITIVE_INFINITY })]).resumeTimeoutCount,
      ),
    ).toBe(true);
    expect(
      Number.isNaN(
        aggregateProbeTelemetry([mkSeg({ resumeTimeoutCount: Number.NaN }), mkSeg()]).resumeTimeoutCount,
      ),
    ).toBe(true);

    // Single-segment NaN / non-finite / negative totalFrames & invalid medianMs MUST emit segmentHzDriftWarning
    expect(
      aggregateProbeTelemetry([mkSeg({ framePacing: { totalFrames: Number.NaN } })]).segmentHzDriftWarning,
    ).toBeDefined();
    expect(
      aggregateProbeTelemetry([mkSeg({ framePacing: { totalFrames: Number.POSITIVE_INFINITY } })])
        .segmentHzDriftWarning,
    ).toBeDefined();
    expect(
      aggregateProbeTelemetry([mkSeg({ framePacing: { medianMs: Number.NaN } })]).segmentHzDriftWarning,
    ).toBeDefined();
    expect(
      aggregateProbeTelemetry([mkSeg({ framePacing: { medianMs: -1 } })]).segmentHzDriftWarning,
    ).toBeDefined();
    expect(
      aggregateProbeTelemetry([mkSeg({ framePacing: { medianMs: 0 } })]).segmentHzDriftWarning,
    ).toBeDefined();

    // Multi-segment invalid medianMs / NaN totalFrames MUST match single-segment & emit segmentHzDriftWarning
    expect(
      aggregateProbeTelemetry([
        mkSeg({ framePacing: { medianMs: Number.NaN } }),
        mkSeg(),
      ]).segmentHzDriftWarning,
    ).toBeDefined();
    expect(
      aggregateProbeTelemetry([
        mkSeg({ framePacing: { medianMs: -5 } }),
        mkSeg(),
      ]).segmentHzDriftWarning,
    ).toBeDefined();
    expect(
      aggregateProbeTelemetry([
        mkSeg({ framePacing: { totalFrames: Number.POSITIVE_INFINITY } }),
        mkSeg(),
      ]).segmentHzDriftWarning,
    ).toBeDefined();

    // Large rawFrames (160,000 frames) MUST NOT throw RangeError: Maximum call stack size exceeded
    const largeDeltas = new Array<number>(160_000).fill(16.67);
    const largeAgg = aggregateProbeTelemetry([
      mkSeg({ framePacing: { totalFrames: largeDeltas.length }, gameplayFrameDeltas: largeDeltas }),
      mkSeg({ framePacing: { totalFrames: 3 }, gameplayFrameDeltas: [16.67, 16.67, 16.67] }),
    ]);
    expect(largeAgg.framePacing.totalFrames).toBe(160_003);
    expect(largeAgg.segmentHzDriftWarning).toBeUndefined();
  });

  it('Red-Team b49fd67 [P2]: --campaign --motion=both human-readable suite header emits suite-level PerfNote lines', () => {
    const env = {
      gitSha: 'b49fd67',
      chromeVersion: 'Chrome/134.0',
      gpuDisabled: true,
      rendererMode: 'software-60hz' as const,
      viewport: '1280x720',
      devicePixelRatio: 1,
      measuredHz: 60,
    };
    const notes = [
      'campaign-suite (cross-motion): screenshotsEnabled=true [SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF] — run without --screenshots for canonical perf comparisons',
      'campaign-suite (cross-motion): mixed screenshotsEnabled across runs',
    ];
    const lines = formatCampaignSuiteHeaderLines(env, notes);
    expect(lines[0]).toContain('Environment: git=b49fd67');
    expect(lines.slice(1)).toEqual([
      `PerfNote: ${notes[0]}`,
      `PerfNote: ${notes[1]}`,
    ]);
    expect(formatCampaignSuiteHeaderLines(env, [])).toHaveLength(1);

    // Verify run.ts's `campaigns.length > 1` human-readable branch actually wires campaignPerfComparabilityNotes
    const runSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tools/playtest/run.ts'),
      'utf8',
    );
    expect(runSrc).toMatch(
      /if\s*\(\s*campaigns\.length\s*>\s*1\s*\)\s*\{\s*for\s*\(\s*const\s+line\s+of\s+formatCampaignSuiteHeaderLines\(\s*campaignEnv,\s*campaignPerfComparabilityNotes,\s*\)\s*\)/,
    );
  });
});
