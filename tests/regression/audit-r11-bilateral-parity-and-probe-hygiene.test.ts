/**
 * Audit R11 Regression Guards (closing strict 4-category Red-Team audit `a6d0f823` Findings #1–#5):
 * 1. [P0/#1 + P1/#2] True bilateral engine-mirror parity directly against live `ExploreScene.ts`:
 *    - `ExploreScene.resolveDuplicateAwarePactReplaceSlot` === `strategy.resolveEngineExpectedPactReplaceSlot`
 *      across living-active duplicate (`-1`), bench duplicate, fainted active, BigInt HP tiebreak,
 *      non-array, sparse/null member, and NaN/Infinity HP.
 *    - `ExploreScene.resolveSelectedTargetIndex` === `BattleUiMirror.resolveSelectedTargetIndex`
 *      across 2-foe manual lock -> escort kill (`livingFoeCount < 2` clears `hasManualTargetSelection`)
 *      -> Phase-2 summon back-row add (stays auto-snipe `false`) -> dead-target fallback -> empty/null battle.
 * 2. [P1/#3] Zero Forced Synchronous Layout Reflow in default `PASSIVE_PROBE_SCRIPT.readDom()`:
 *    - Getter spy proves default `readDom()` performs 0 geometry reads (`clientWidth`/`scrollWidth`/etc.)
 *      while explicit `readUiLayoutOverflows()` skips intentional `overflow-x: auto` (verified against
 *      real `src/ui/styles.css`) and still catches real clipping.
 * 3. [P1/#4] `markGameplayReadyAndAnchor(page)` after `resetPerfBuffers(page)` anchors `prevRafTs >= gameplayReadyTs`
 *    even under BeginMainFrame clock skew (`ts < performance.now()`), ensuring an immediate Run 2 `[Enter]`
 *    embark stall lands in `gameplayFrameDeltas` (never dropped and never misrouted into `bootFrameDeltas`).
 * 4. [P2/#5] Symmetric `matchesPerfPauseRange` tail boundary: a gameplay LongTask starting `0.5ms` before
 *    `wEnd` and running `79.5ms` into live gameplay MUST NOT be erased, while pause-dominated LongTasks ARE filtered.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../../src/data/content-pack';
import {
  ExploreScene,
  resolveDuplicateAwarePactReplaceSlot,
} from '../../src/scenes/ExploreScene';
import { getBossArchetypeSpec } from '../../src/sim/boss/registry';
import {
  type BossChargeState,
  type CreatureInstance,
  type Rarity,
  type RelicInstance,
  type RunState,
} from '../../src/sim/index';
import { mountHud } from '../../src/ui/hud';
import { projectRunStateToViewModel } from '../../src/ui/liveAdapter';
import type { BattleView } from '../../src/ui/viewModel';
import { SHOTS_ON_NON_COMPARABLE_TAG, type CdpPage } from '../../tools/playtest/cdp';
import {
  PASSIVE_PROBE_SCRIPT,
  aggregateProbeTelemetry,
  markGameplayReady,
  markGameplayReadyAndAnchor,
  pausePerfRecording,
  resetPerfBuffers,
  resumePerfRecordingWithStatus,
  type DomSnapshot,
  type FramePacingSummary,
  type LongTaskSummary,
  type ProbeTelemetrySegment,
  type UiLayoutOverflowSample,
} from '../../tools/playtest/probe';
import {
  resolveBattleAutoScreenshotName,
  validateRunPerfBudget,
} from '../../tools/playtest/playthrough';
import { formatReloadSegmentsLine, parseCliArgs } from '../../tools/playtest/run';
import {
  BattleUiMirror,
  chooseBestShrineOptionIndex,
  createShadowRun,
  decideBattleAction,
  decideExploreAction,
  getActiveSkillSlots,
  resolveEngineExpectedPactReplaceSlot,
  shouldAcceptBloodPactAltar,
  shouldAcceptEliteTrial,
  stepShadow,
  verifyDomMatchesShadow,
} from '../../tools/playtest/strategy';

interface ExploreSceneTargetAccess {
  isPreview: boolean;
  runState: RunState | null;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  resolveSelectedTargetIndex(battle: BattleView | null): number;
  cycleBattleTarget(): void;
  refreshViewModel: () => void;
  redrawStage: () => void;
}

const RARITY_BY_SPECIES: ReadonlyMap<string, Rarity> = new Map(
  CONTENT_PACK.species.map((s) => [s.id, s.rarity]),
);

function mkUnit(
  uid: string,
  speciesId: string,
  row: 'front' | 'back',
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!sp) {
    throw new Error(`Unknown speciesId in test fixture: ${speciesId}`);
  }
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
}

interface ControlledProbeEnv {
  readonly page: CdpPage;
  readonly tickRaf: (deltaMs: number, tsOverride?: number) => void;
  readonly emitLongTask: (startTime: number, duration: number) => void;
  readonly advanceNow: (ms: number) => void;
  readonly getNow: () => number;
  readonly getTelemetry: () => {
    readonly framePacing: FramePacingSummary;
    readonly longTasks: LongTaskSummary;
    readonly resumeTimeoutCount?: number;
    readonly battleEntries?: readonly { readonly entranceDurationMs: number }[];
  };
  readonly getRawFrames: () => {
    readonly gameplayFrameDeltas: readonly number[];
    readonly bootFrameDeltas: readonly number[];
  };
  readonly restore: () => void;
}

function installControlledProbeEnv(): ControlledProbeEnv {
  const g = globalThis as Record<string, unknown>;
  const prevWin = g.window;
  const prevDoc = g.document;
  const prevPerf = g.performance;
  const prevRaf = g.requestAnimationFrame;
  const prevPerfObs = g.PerformanceObserver;

  let nowMs = 1000;
  let rafQueue: Array<(ts: number) => void> = [];
  let ltCallback: ((list: { getEntries: () => Array<{ startTime: number; duration: number; name?: string }> }) => void) | null =
    null;

  class FakePerformanceObserver {
    private readonly cb: (list: { getEntries: () => Array<{ startTime: number; duration: number; name?: string }> }) => void;
    constructor(cb: (list: { getEntries: () => Array<{ startTime: number; duration: number; name?: string }> }) => void) {
      this.cb = cb;
    }
    observe(opts: { type?: string; entryTypes?: readonly string[] }): void {
      if (opts.type === 'longtask' || opts.entryTypes?.includes('longtask')) {
        ltCallback = this.cb;
      }
    }
  }

  const fakeDoc = {
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const fakePerf = { now: () => nowMs };
  const fakeRaf = (cb: (ts: number) => void): number => {
    rafQueue.push(cb);
    return rafQueue.length;
  };
  const fakeWin: Record<string, unknown> = {
    document: fakeDoc,
    performance: fakePerf,
    requestAnimationFrame: fakeRaf,
    PerformanceObserver: FakePerformanceObserver,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  g.window = fakeWin;
  g.document = fakeDoc;
  g.performance = fakePerf;
  g.requestAnimationFrame = fakeRaf;
  g.PerformanceObserver = FakePerformanceObserver;

  new Function(PASSIVE_PROBE_SCRIPT)();

  const page = {
    evaluate: async <T>(expression: string, awaitPromise = false): Promise<T> => {
      const fn = new Function(`return (${expression});`);
      const res = fn();
      return awaitPromise ? await res : res;
    },
  } as unknown as CdpPage;

  const probe = fakeWin.__ncPlaytestProbe as {
    readonly getTelemetry: () => {
      readonly framePacing: FramePacingSummary;
      readonly longTasks: LongTaskSummary;
    };
    readonly getRawFrameDeltas: () => {
      readonly gameplayFrameDeltas: readonly number[];
      readonly bootFrameDeltas: readonly number[];
    };
  };

  return {
    page,
    tickRaf(deltaMs: number, tsOverride?: number) {
      nowMs += deltaMs;
      const batch = rafQueue;
      rafQueue = [];
      const ts = tsOverride ?? nowMs;
      for (const cb of batch) {
        cb(ts);
      }
    },
    emitLongTask(startTime: number, duration: number) {
      if (ltCallback) {
        ltCallback({ getEntries: () => [{ startTime, duration, name: 'self' }] });
      }
    },
    advanceNow(ms: number) {
      nowMs += ms;
    },
    getNow: () => nowMs,
    getTelemetry: () => probe.getTelemetry(),
    getRawFrames: () => probe.getRawFrameDeltas(),
    restore() {
      if (prevWin === undefined) delete g.window;
      else g.window = prevWin;
      if (prevDoc === undefined) delete g.document;
      else g.document = prevDoc;
      if (prevPerf === undefined) delete g.performance;
      else g.performance = prevPerf;
      if (prevRaf === undefined) delete g.requestAnimationFrame;
      else g.requestAnimationFrame = prevRaf;
      if (prevPerfObs === undefined) delete g.PerformanceObserver;
      else g.PerformanceObserver = prevPerfObs;
    },
  };
}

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
  readonly readDom: () => DomSnapshot;
  readonly restore: () => void;
}

function installMountedUiEnv(): MountedUiEnv {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const prevWin = g.window;
  const prevPerf = g.performance;
  const prevRaf = g.requestAnimationFrame;
  const prevHtmlEl = g.HTMLElement;
  const prevHtmlBtn = g.HTMLButtonElement;
  const prevCanvas = g.HTMLCanvasElement;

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

  g.document = doc;
  g.window = win;
  g.HTMLElement = MiniElement;
  g.HTMLButtonElement = MiniElement;
  g.HTMLCanvasElement = MiniElement;
  g.requestAnimationFrame = () => 0;
  if (!g.performance) {
    g.performance = { now: () => 1000 };
  }

  new Function(PASSIVE_PROBE_SCRIPT)();
  const probe = win.__ncPlaytestProbe as {
    readonly readDom: () => DomSnapshot;
  };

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

describe('Audit R11: Bilateral ExploreScene Parity, Zero-Reflow Polling, Embark Anchor & Tail LongTask Symmetry', () => {
  let probeEnv: ControlledProbeEnv | null = null;
  let mountedEnv: MountedUiEnv | null = null;
  let activeHud: { destroy(): void } | null = null;

  afterEach(() => {
    if (activeHud !== null) {
      activeHud.destroy();
      activeHud = null;
    }
    if (mountedEnv !== null) {
      mountedEnv.restore();
      mountedEnv = null;
    }
    if (probeEnv !== null) {
      probeEnv.restore();
      probeEnv = null;
    }
    vi.useRealTimers();
  });

  it('Finding #1/#2 [P0/P1]: strategy.resolveEngineExpectedPactReplaceSlot matches live ExploreScene.resolveDuplicateAwarePactReplaceSlot 1:1 across full matrix', () => {
    const rareThree = CONTENT_PACK.species.filter((s) => s.rarity === 'rare').slice(0, 3);
    expect(rareThree.length).toBe(3);

    const cases: ReadonlyArray<{
      readonly label: string;
      readonly members: readonly CreatureInstance[];
      readonly activeIndex: number;
      readonly targetSpeciesId?: string;
      readonly expected: number;
    }> = [
      {
        label: 'living-active duplicate ONLY -> -1 ([0] codex only)',
        members: [
          mkUnit('m0', 'echo_eave', 'front', { hp: 78, maxHp: 78 }),
          mkUnit('m1', 'corrode_moss', 'back', { hp: 80, maxHp: 84 }),
          mkUnit('m2', 'ember_candle', 'back', { hp: 70, maxHp: 84 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'echo_eave',
        expected: -1,
      },
      {
        label: 'living active + bench duplicate -> bench duplicate slot 2',
        members: [
          mkUnit('m0', 'echo_eave', 'front', { hp: 78, maxHp: 78 }),
          mkUnit('m1', 'corrode_moss', 'back', { hp: 80, maxHp: 84 }),
          mkUnit('m2', 'echo_eave', 'back', { hp: 78, maxHp: 78 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'echo_eave',
        expected: 2,
      },
      {
        label: 'fainted active duplicate -> slot 0',
        members: [
          mkUnit('m0', 'echo_eave', 'front', { hp: 0, maxHp: 78 }),
          mkUnit('m1', 'corrode_moss', 'back', { hp: 80, maxHp: 84 }),
          mkUnit('m2', 'ember_candle', 'back', { hp: 70, maxHp: 84 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'echo_eave',
        expected: 0,
      },
      {
        label: 'two bench duplicates -> exact BigInt lower HP ratio wins',
        members: [
          mkUnit('m0', 'seal_stele', 'front', { hp: 90, maxHp: 90 }),
          mkUnit('m1', 'echo_eave', 'back', { hp: 31, maxHp: 100 }),
          mkUnit('m2', 'echo_eave', 'back', { hp: 30, maxHp: 100 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'echo_eave',
        expected: 2,
      },
      {
        label: 'no duplicate, all alive -> lower rarity bench wins',
        members: [
          mkUnit('m0', 'seal_stele', 'front', { hp: 90, maxHp: 90 }),
          mkUnit('m1', rareThree[0]!.id, 'back', { hp: 40, maxHp: 100 }),
          mkUnit('m2', 'echo_eave', 'back', { hp: 78, maxHp: 78 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'corrode_moss',
        expected: 2,
      },
      {
        label: 'non-array members -> -1',
        members: null as unknown as CreatureInstance[],
        activeIndex: 0,
        targetSpeciesId: 'echo_eave',
        expected: -1,
      },
      {
        label: 'sparse/null bench slot -> skips null without throwing',
        members: [
          mkUnit('m0', rareThree[0]!.id, 'front', { hp: 100, maxHp: 100 }),
          null as unknown as CreatureInstance,
          mkUnit('m2', rareThree[1]!.id, 'back', { hp: 100, maxHp: 100 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'echo_eave',
        expected: 2,
      },
      {
        label: 'NaN/Infinity hp boundary -> NaN active treated as fainted first',
        members: [
          mkUnit('m0', rareThree[0]!.id, 'front', { hp: Number.NaN, maxHp: 100 }),
          mkUnit('m1', rareThree[1]!.id, 'back', { hp: Number.POSITIVE_INFINITY, maxHp: Number.NaN }),
          mkUnit('m2', rareThree[2]!.id, 'back', { hp: 100, maxHp: 100 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'echo_eave',
        expected: 0,
      },
    ];

    for (const c of cases) {
      const engineSlot = resolveDuplicateAwarePactReplaceSlot(
        c.members,
        c.activeIndex,
        RARITY_BY_SPECIES,
        c.targetSpeciesId,
      );
      const strategySlot = resolveEngineExpectedPactReplaceSlot(
        c.members,
        c.activeIndex,
        c.targetSpeciesId,
      );
      expect(engineSlot, `${c.label} (ExploreScene)`).toBe(c.expected);
      expect(strategySlot, `${c.label} (strategy === ExploreScene)`).toBe(engineSlot);
    }
  });

  it('Finding #1/#2 [P0/P1]: BattleUiMirror.resolveSelectedTargetIndex stays 1:1 synced with live ExploreScene.resolveSelectedTargetIndex through R64-1 boss summon lifecycle', () => {
    const scene = new ExploreScene() as unknown as ExploreSceneTargetAccess;
    const mirror = new BattleUiMirror();
    const base = createShadowRun(42, 5);

    const buildBattleState = (enemies: readonly CreatureInstance[]): RunState => ({
      ...base,
      phase: 'battle',
      battle: {
        encounterId: 'enc_f3_boss_fume',
        isBoss: true,
        turn: 2,
        enemies: [...enemies],
        enemyIntents: [],
        pactTargetUid: enemies[0]?.uid ?? '',
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 3000,
          breakdown: { baseBp: 3000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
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
    });

    const assertSynced = (state: RunState | null, label: string): void => {
      const battleView =
        state === null
          ? null
          : projectRunStateToViewModel(state, { content: CONTENT_PACK }).battle;
      const sceneIdx = scene.resolveSelectedTargetIndex(battleView);
      const mirrorIdx = mirror.resolveSelectedTargetIndex(state?.battle ?? null);
      expect(mirrorIdx, `${label}: selectedTargetIndex`).toBe(sceneIdx);
      expect(mirror.hasManualTargetSelection, `${label}: hasManualTargetSelection`).toBe(
        scene.hasManualTargetSelection,
      );
    };

    // Step 1: 2 living foes -> player manually [Tab]-locks front boss idx=0
    scene.selectedTargetIndex = 0;
    scene.hasManualTargetSelection = true;
    mirror.selectedTargetIndex = 0;
    mirror.hasManualTargetSelection = true;

    const twoLiving = buildBattleState([
      mkUnit('boss0', 'corrode_fume', 'front', { hp: 120, maxHp: 120 }),
      mkUnit('add1', 'corrode_thorn', 'back', { hp: 50, maxHp: 50 }),
    ]);
    assertSynced(twoLiving, '2 living foes manual lock preserved');
    expect(scene.hasManualTargetSelection).toBe(true);

    // Step 2: Back-row escort dies -> livingFoeCount === 1 < 2 -> BOTH clear manual lock!
    const escortDead = buildBattleState([
      mkUnit('boss0', 'corrode_fume', 'front', { hp: 90, maxHp: 120 }),
      mkUnit('add1', 'corrode_thorn', 'back', { hp: 0, maxHp: 50 }),
    ]);
    assertSynced(escortDead, '1 living foe clears stale manual lock (R64-1)');
    expect(scene.hasManualTargetSelection).toBe(false);
    expect(mirror.hasManualTargetSelection).toBe(false);

    // Step 3: Phase-2 boss summons a fresh back-row add -> BOTH remain unlocked (auto-back-snipe restored!)
    const phase2Summon = buildBattleState([
      mkUnit('boss0', 'corrode_fume', 'front', { hp: 60, maxHp: 120 }),
      mkUnit('add2', 'corrode_thorn', 'back', { hp: 60, maxHp: 60 }),
    ]);
    assertSynced(phase2Summon, 'Phase-2 summon stays unlocked');
    expect(scene.hasManualTargetSelection).toBe(false);
    expect(mirror.hasManualTargetSelection).toBe(false);

    // Step 4: Manual lock on dead target with 2+ living others -> BOTH fall back to first living & clear lock
    scene.selectedTargetIndex = 1;
    scene.hasManualTargetSelection = true;
    mirror.selectedTargetIndex = 1;
    mirror.hasManualTargetSelection = true;
    const deadTargetFallback = buildBattleState([
      mkUnit('boss0', 'corrode_fume', 'front', { hp: 60, maxHp: 120 }),
      mkUnit('add2', 'corrode_thorn', 'back', { hp: 0, maxHp: 60 }),
      mkUnit('add3', 'corrode_moss', 'back', { hp: 40, maxHp: 40 }),
    ]);
    assertSynced(deadTargetFallback, 'dead locked target falls back to index 0 and clears lock');
    expect(mirror.selectedTargetIndex).toBe(0);
    expect(mirror.hasManualTargetSelection).toBe(false);

    // Step 5: Null battle resets both cleanly
    scene.hasManualTargetSelection = true;
    mirror.hasManualTargetSelection = true;
    assertSynced(null, 'null battle clears manual lock');
    expect(mirror.hasManualTargetSelection).toBe(false);
  });

  it('Finding #3 [P1]: default PASSIVE_PROBE_SCRIPT.readDom() performs 0 layout geometry reads (zero forced reflow), while readUiLayoutOverflows() honors styles.css overflow-x: auto', () => {
    const stylesCss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/ui/styles.css'),
      'utf8',
    );
    const synergyRule = /\.nc-synergy-strip\s*\{[\s\S]*?\}/.exec(stylesCss);
    expect(synergyRule).not.toBeNull();
    expect(synergyRule![0]).toMatch(/overflow-x:\s*auto/);

    const g = globalThis as Record<string, unknown>;
    const prevWin = g.window;
    const prevDoc = g.document;
    const prevPerf = g.performance;
    const prevRaf = g.requestAnimationFrame;

    let layoutReads = 0;
    const makeTrackedEl = (opts: {
      readonly textContent?: string;
      readonly clientWidth: number;
      readonly scrollWidth: number;
      readonly clientHeight: number;
      readonly scrollHeight: number;
      readonly overflowX?: string;
      readonly overflowY?: string;
      readonly pills?: number;
    }) => {
      const el: Record<string, unknown> = {
        hidden: false,
        textContent: opts.textContent ?? 'sample',
        style: {
          overflowX: opts.overflowX ?? 'hidden',
          overflowY: opts.overflowY ?? 'hidden',
        },
        classList: { contains: () => false },
        closest: () => null,
        getAttribute: () => null,
        querySelector: () => null,
        querySelectorAll: (sel: string) =>
          sel === '.nc-synergy-pill' ? new Array(opts.pills ?? 0).fill({}) : [],
      };
      for (const prop of ['clientWidth', 'scrollWidth', 'clientHeight', 'scrollHeight'] as const) {
        Object.defineProperty(el, prop, {
          get() {
            layoutReads += 1;
            return opts[prop];
          },
        });
      }
      return el;
    };

    const whisperEl = makeTrackedEl({
      textContent: '长低语文案溢出检测',
      clientWidth: 360,
      scrollWidth: 440,
      clientHeight: 24,
      scrollHeight: 24,
      overflowX: 'hidden',
    });
    const synergyEl = makeTrackedEl({
      clientWidth: 410,
      scrollWidth: 540,
      clientHeight: 28,
      scrollHeight: 28,
      overflowX: 'auto', // matches src/ui/styles.css!
      overflowY: 'hidden',
      pills: 8,
    });
    const floorTelemetryEl = {
      hidden: false,
      closest: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const chipEl = makeTrackedEl({
      textContent: '秘境 1/1',
      clientWidth: 50,
      scrollWidth: 64,
      clientHeight: 20,
      scrollHeight: 20,
      overflowX: 'hidden',
    });

    try {
      const fakeDoc = {
        querySelector: (sel: string) => {
          if (sel === '.nc-whisper-bar') return whisperEl;
          if (sel === '.nc-synergy-strip') return synergyEl;
          if (sel === '.nc-floor-telemetry') return floorTelemetryEl;
          return null;
        },
        querySelectorAll: (sel: string) => {
          if (sel === '.nc-floor-telemetry .nc-floor-chip') return [chipEl];
          return [];
        },
      };
      const fakeWin: Record<string, unknown> = {
        document: fakeDoc,
        performance: { now: () => 1000 },
        requestAnimationFrame: () => 0,
        addEventListener: () => {},
        removeEventListener: () => {},
        getComputedStyle: (el: { style?: { overflowX?: string; overflowY?: string } }) => ({
          overflowX: el?.style?.overflowX ?? 'visible',
          overflowY: el?.style?.overflowY ?? 'visible',
        }),
      };
      g.window = fakeWin;
      g.document = fakeDoc;
      g.performance = fakeWin.performance;
      g.requestAnimationFrame = fakeWin.requestAnimationFrame;

      new Function(PASSIVE_PROBE_SCRIPT)();
      const probe = fakeWin.__ncPlaytestProbe as {
        readonly readDom: (includeLayoutCheck?: boolean) => { readonly uiLayoutOverflows?: readonly UiLayoutOverflowSample[] };
        readonly readUiLayoutOverflows: () => readonly UiLayoutOverflowSample[];
      };

      // Default readDom() (used by runWalkBurst / waitForDomSync / outroDeadline) MUST do ZERO geometry reads!
      const domDefault = probe.readDom();
      expect(domDefault.uiLayoutOverflows).toBeUndefined();
      expect(layoutReads).toBe(0);

      // Explicit readUiLayoutOverflows() catches whisper & floor chip, and SKIPS .nc-synergy-strip overflow-x: auto!
      const samples = probe.readUiLayoutOverflows();
      expect(layoutReads).toBeGreaterThan(0);
      const kinds = samples.map((s) => s.kind);
      expect(kinds).toContain('whisper_overflow');
      expect(kinds).toContain('floor_chip_overflow');
      expect(kinds).not.toContain('synergy_strip_overflow');
    } finally {
      if (prevWin === undefined) delete g.window;
      else g.window = prevWin;
      if (prevDoc === undefined) delete g.document;
      else g.document = prevDoc;
      if (prevPerf === undefined) delete g.performance;
      else g.performance = prevPerf;
      if (prevRaf === undefined) delete g.requestAnimationFrame;
      else g.requestAnimationFrame = prevRaf;
    }
  });

  it('Finding #4 [P1]: markGameplayReadyAndAnchor after resetPerfBuffers handles BeginMainFrame clock skew so immediate Run 2 [Enter] embark stall lands in gameplayFrameDeltas', async () => {
    vi.useFakeTimers();
    probeEnv = installControlledProbeEnv();

    // Base Camp F5 frames accumulate before Run 2 embark
    probeEnv.tickRaf(16.7);
    probeEnv.tickRaf(16.7);

    // Mirror campaign.ts:1364-1365 right before pressing [Enter]
    await resetPerfBuffers(probeEnv.page);
    let anchorSettled = false;
    const anchorPromise = markGameplayReadyAndAnchor(probeEnv.page, 500).then((ok) => {
      anchorSettled = true;
      return ok;
    });

    // With 0 rAFs since resetPerfBuffers (prevRafTs === null), anchor MUST remain pending!
    await vi.advanceTimersByTimeAsync(0);
    expect(anchorSettled).toBe(false);

    // Frame 1 suffers Chromium BeginMainFrame clock skew (ts = gameplayReadyTs - 1.5ms):
    // must STILL remain pending because prevRafTs < gameplayReadyTs would misroute embark into bootFrameDeltas!
    const skewedTs = probeEnv.getNow() - 1.5;
    probeEnv.tickRaf(16.7, skewedTs);
    await vi.advanceTimersByTimeAsync(0);
    expect(anchorSettled).toBe(false);

    // Frame 2 advances ts >= gameplayReadyTs: anchor MUST now settle true
    probeEnv.tickRaf(16.7);
    await expect(anchorPromise).resolves.toBe(true);
    expect(anchorSettled).toBe(true);

    // Now simulate pressing [Enter] to embark Run 2 -> 68ms embark stall frame!
    probeEnv.tickRaf(68.0);

    const raw = probeEnv.getRawFrames();
    expect(raw.gameplayFrameDeltas.some((d) => d >= 67.5)).toBe(true);
    expect(raw.bootFrameDeltas.every((d) => d < 50)).toBe(true);
    expect(probeEnv.getTelemetry().framePacing.maxFrameMs).toBeGreaterThanOrEqual(68);
  });

  it('Finding #5 [P2]: matchesPerfPauseRange tail boundary is symmetric — live gameplay LongTask starting 0.5ms before wEnd is preserved while pause-dominated LongTask is filtered', async () => {
    vi.useFakeTimers();
    probeEnv = installControlledProbeEnv();

    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(16.7);

    // Pause perf recording around a simulated screenshot capture
    await pausePerfRecording(probeEnv.page); // wStart = 1016.7
    const pauseStart = probeEnv.getNow();

    // Emit a genuine 80ms screenshot readback LongTask fully inside the pause window
    probeEnv.emitLongTask(pauseStart + 10, 80);
    probeEnv.advanceNow(100);

    const resumePromise = resumePerfRecordingWithStatus(probeEnv.page, 600);
    // Single post-pause rAF closes the pause window at wEnd = 1133.4
    probeEnv.tickRaf(16.7);
    const wEnd = probeEnv.getNow();
    await expect(resumePromise).resolves.toBe(true);

    // Emit a real 80ms gameplay LongTask that starts 0.5ms before wEnd and runs 79.5ms in live gameplay!
    // Overlap with pause window is 0.5ms / 80ms = 0.625% <= 50% -> MUST be preserved as gameplay LongTask!
    probeEnv.emitLongTask(wEnd - 0.5, 80);

    const lt = probeEnv.getTelemetry().longTasks;
    expect(lt.gameplayCount).toBe(1);
    expect(lt.gameplayMaxMs).toBe(80);
  });

  it(
    'Core [R66-3a/3b] + cycleBattleTarget Bilateral Parity + Default-11 maxSteps=1200 + 100% 5F Boss (f5_warden_brazier): sparse/non-array ExploreScene===BattleUiMirror, living-order Tab cycle & playthrough-aligned seed=7 termination',
    () => {
      // (1) True bilateral [R66-3a/3b]: ExploreScene.resolveSelectedTargetIndex === BattleUiMirror on non-array & sparse/null enemies
      const scene = new ExploreScene() as unknown as ExploreSceneTargetAccess;
      scene.isPreview = false;
      scene.refreshViewModel = () => {};
      scene.redrawStage = () => {};
      const mirror = new BattleUiMirror();
      scene.selectedTargetIndex = 1;
      scene.hasManualTargetSelection = true;
      mirror.selectedTargetIndex = 1;
      mirror.hasManualTargetSelection = true;

      const nonArrayBattle = {
        encounterId: 'enc_malformed',
        isBoss: false,
        turn: 1,
        enemies: null as unknown as CreatureInstance[],
        enemyIntents: [],
        pactTargetUid: '',
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 3000,
          breakdown: { baseBp: 3000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player' as const,
        skillCooldowns: {},
      };
      const nonArrayView = { foes: null } as unknown as BattleView;
      expect(mirror.resolveSelectedTargetIndex(nonArrayBattle)).toBe(
        scene.resolveSelectedTargetIndex(nonArrayView),
      );
      expect(mirror.selectedTargetIndex).toBe(0);
      expect(mirror.hasManualTargetSelection).toBe(scene.hasManualTargetSelection);
      expect(mirror.hasManualTargetSelection).toBe(false);

      const sparseEnemies = new Array<CreatureInstance>(3);
      sparseEnemies[0] = null as unknown as CreatureInstance;
      sparseEnemies[2] = mkUnit('b2', 'corrode_fume', 'front', { hp: 80, maxHp: 80 });
      const sparseFoesView = {
        foes: [null, undefined, { hp: 80, row: 'front' }],
      } as unknown as BattleView;
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = true;
      mirror.selectedTargetIndex = 0;
      mirror.hasManualTargetSelection = true;
      expect(mirror.resolveSelectedTargetIndex({ ...nonArrayBattle, enemies: sparseEnemies })).toBe(
        scene.resolveSelectedTargetIndex(sparseFoesView),
      );
      expect(mirror.selectedTargetIndex).toBe(2);
      expect(mirror.hasManualTargetSelection).toBe(scene.hasManualTargetSelection);
      expect(mirror.hasManualTargetSelection).toBe(false);

      // (2) True bilateral `ExploreScene.cycleBattleTarget()` living-order Tab cycle (skipping dead middle foe & clearing lock at <2 living)
      const base = createShadowRun(42, 5);
      const cycleState: RunState = {
        ...base,
        phase: 'battle',
        battle: {
          ...nonArrayBattle,
          enemies: [
            mkUnit('e0', 'corrode_fume', 'front', { hp: 90, maxHp: 90 }),
            mkUnit('e1', 'corrode_thorn', 'back', { hp: 0, maxHp: 50 }),
            mkUnit('e2', 'corrode_abyss', 'back', { hp: 60, maxHp: 60 }),
          ],
        },
      };
      scene.runState = cycleState;
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.cycleBattleTarget(); // living=[0,2]: 0 -> 2
      expect(scene.selectedTargetIndex).toBe(2);
      expect(scene.hasManualTargetSelection).toBe(true);
      scene.cycleBattleTarget(); // living=[0,2]: 2 -> 0
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
      // Drop to 1 living foe -> cycleBattleTarget MUST clear hasManualTargetSelection and focus sole survivor!
      scene.runState = {
        ...cycleState,
        battle: {
          ...cycleState.battle!,
          enemies: [
            mkUnit('e0', 'corrode_fume', 'front', { hp: 0, maxHp: 90 }),
            mkUnit('e1', 'corrode_thorn', 'back', { hp: 0, maxHp: 50 }),
            mkUnit('e2', 'corrode_abyss', 'back', { hp: 60, maxHp: 60 }),
          ],
        },
      };
      scene.cycleBattleTarget();
      expect(scene.selectedTargetIndex).toBe(2);
      expect(scene.hasManualTargetSelection).toBe(false);

      // (3) Default maxSteps === 1200 AND CLI rejects dead `--campaign --seed` / `--campaign --seeds` combinations
      const defaultOpts = parseCliArgs([]);
      expect(defaultOpts.maxSteps).toBe(1200);
      expect(parseCliArgs(['--campaign', '--floors=5']).campaign).toBe(true);
      expect(() => parseCliArgs(['--campaign', '--seed=42'])).toThrow(/--campaign/i);
      expect(() => parseCliArgs(['--campaign', '--seeds=1,2'])).toThrow(/--campaign/i);

      // (4) Exact playthrough.ts-aligned explore loop on seed=7: deterministically reaches 5F `f5_warden_brazier` under the 120-relic pool with 0 action_ignored within default maxSteps
      let st = createShadowRun(7, 5);
      const runMirror = new BattleUiMirror();
      const recentExplorePos: string[] = [];
      let acts = 0;
      let stepsOnFloor = 0;
      let battlesOnFloor = 0;
      let actionIgnoredCount = 0;
      let saw5FBossArchetype: string | null = null;
      while (acts < defaultOpts.maxSteps && st.phase !== 'victory' && st.phase !== 'gameover') {
        const curPosKey = `${st.floor}:${st.dungeon.playerPos.x},${st.dungeon.playerPos.y}`;
        const isOsc = recentExplorePos.filter((k) => k === curPosKey).length >= 2;
        const plan =
          st.phase === 'battle'
            ? decideBattleAction(st, runMirror)
            : decideExploreAction(st, { stepsOnFloor, battlesOnFloor, avoidEncounters: !isOsc });
        const next = stepShadow(st, plan.simInput);
        if (next.lastEvents.some((ev) => ev.type === 'action_ignored')) {
          actionIgnoredCount += 1;
        }
        const enteringBattle = st.phase !== 'battle' && next.phase === 'battle';
        const leavingBattle = st.phase === 'battle' && next.phase === 'explore';
        if (enteringBattle) {
          runMirror.reset();
          battlesOnFloor += 1;
          if (next.floor === 5 && next.battle?.isBoss) {
            saw5FBossArchetype = next.battle.bossState?.archetypeId ?? null;
          }
        } else if (leavingBattle) {
          runMirror.reset();
        } else if (next.floor > st.floor) {
          stepsOnFloor = 0;
          battlesOnFloor = 0;
          recentExplorePos.length = 0;
        } else if (st.phase === 'explore' && next.phase === 'explore' && plan.simInput.type === 'move') {
          stepsOnFloor += 1;
          const revealedSecret = next.lastEvents.some((ev) => ev.type === 'secret_room_revealed');
          if (!revealedSecret) {
            recentExplorePos.push(`${next.floor}:${next.dungeon.playerPos.x},${next.dungeon.playerPos.y}`);
            if (recentExplorePos.length > 8) {
              recentExplorePos.shift();
            }
          }
        }
        st = next;
        acts += 1;
      }
      expect(actionIgnoredCount).toBe(0);
      expect(st.phase === 'victory' || st.phase === 'gameover').toBe(true);
      expect(st.floor).toBe(5);
      expect(acts).toBeLessThan(defaultOpts.maxSteps);
      expect(saw5FBossArchetype).toBe('f5_warden_brazier');
    },
    15_000,
  );

  it('Audit R12 Finding #2 [P1]: f5_abyss_fume tactical safety — P3 bench Metal interrupter beats risky pact AND P1 bench Water interrupter emits clean DigitN without bogus Tab focus pollution', () => {
    const baseRaw = createShadowRun(42, 5);
    const spec = getBossArchetypeSpec('f5_abyss_fume');
    expect(spec).toBeDefined();

    // Scenario A: f5_abyss_fume Phase 3 (wood, 440 pierceShield ultimate, remainingTurns=2, pact unlocked at P3,
    // high pact chance >=45%), active cannot interrupt (corrode_moss wood), bench slot 2 has healthy Metal
    // interrupter (echo_eave) with confirmed followInterrupt -> MUST switch slot 2 instead of risking attempt_pact!
    const p3ChargeSpec = spec!.phaseCharges[3]!;
    const p3Charge: BossChargeState = {
      ultimateId: p3ChargeSpec.ultimateId,
      element: p3ChargeSpec.element,
      remainingTurns: 2,
      totalTurns: p3ChargeSpec.chargeTurns,
      interruptKinds: [...p3ChargeSpec.interruptKinds],
      targetRow: p3ChargeSpec.targetRow,
      basePower: p3ChargeSpec.basePower,
      pierceShield: p3ChargeSpec.pierceShield,
      backlashDamageBp: p3ChargeSpec.backlashDamageBp,
      backlashWeakness: p3ChargeSpec.backlashWeakness,
      backlashVulnerable: p3ChargeSpec.backlashVulnerable,
    };
    const p3Boss = mkUnit('boss_f5_p3', 'corrode_fume', 'front', {
      element: 'wood',
      level: 5,
      maxHp: 220,
      hp: 70,
      atk: 24,
      def: 16,
      spd: 14,
      shield: 44,
      weakness: 4,
    });
    const p3Active = mkUnit('p0', 'corrode_moss', 'front', {
      level: 5,
      maxHp: 140,
      hp: 130,
      atk: 20,
      def: 16,
      spd: 12,
      charge: 2,
    });
    const p3MetalBench = mkUnit('p1', 'echo_eave', 'back', {
      level: 5,
      maxHp: 140,
      hp: 140,
      atk: 26,
      def: 16,
      spd: 18,
      charge: 2,
    });
    const p3State: RunState = {
      ...baseRaw,
      floor: 5,
      phase: 'battle',
      codex: { ...baseRaw.codex, entries: {}, pactedSpeciesCount: 0 },
      party: { activeIndex: 0, maxSize: 3, members: [p3Active, p3MetalBench] },
      battle: {
        encounterId: 'enc_f5_elite_abyss_fume',
        isBoss: true,
        turn: 6,
        enemies: [p3Boss],
        enemyIntents: [],
        pactTargetUid: p3Boss.uid,
        pactFactors: {
          weakness: 4,
          sameClanCount: 1,
          hostility: 0,
          chanceBp: 5500,
          breakdown: { baseBp: 3000, weaknessBp: 2500, sameClanBp: 0, hostilityPenaltyBp: 0 },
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
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: p3Boss.uid,
          phase: 3,
          maxPhases: 3,
          phaseThresholdsBp: [6500, 3500],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: p3Charge,
        },
      },
    };
    const p3Mirror = new BattleUiMirror();
    const p3Plan = decideBattleAction(p3State, p3Mirror);
    expect(p3Plan.simInput).toEqual({ type: 'switch_active', memberIndex: 1 });
    expect(p3Plan.keys).toEqual(['Digit2']);

    // Scenario B: f5_abyss_fume Phase 1 (fire, ['clear_adds', 'counter_element'], remainingTurns=2) with
    // sole unbound add `corrode_abyss` (high pact chance >=45%) and healthy Water bench interrupter `seal_ink`!
    // Section 2 MUST NOT pollute Section 4c with bogus `['Tab', 'Digit2']` or lock manual target onto the add!
    const p1ChargeSpec = spec!.phaseCharges[1]!;
    const p1Charge: BossChargeState = {
      ultimateId: p1ChargeSpec.ultimateId,
      element: p1ChargeSpec.element,
      remainingTurns: 2,
      totalTurns: p1ChargeSpec.chargeTurns,
      interruptKinds: [...p1ChargeSpec.interruptKinds],
      targetRow: p1ChargeSpec.targetRow,
      basePower: p1ChargeSpec.basePower,
      pierceShield: p1ChargeSpec.pierceShield,
      backlashDamageBp: p1ChargeSpec.backlashDamageBp,
      backlashWeakness: p1ChargeSpec.backlashWeakness,
      backlashVulnerable: p1ChargeSpec.backlashVulnerable,
    };
    const p1Boss = mkUnit('boss_f5_p1', 'corrode_fume', 'front', {
      element: 'fire',
      level: 5,
      maxHp: 220,
      hp: 200,
      atk: 24,
      def: 16,
      spd: 14,
      shield: 48,
      weakness: 0,
    });
    const p1Add = mkUnit('add_f5_p1', 'corrode_abyss', 'back', {
      level: 5,
      maxHp: 110,
      hp: 65,
      atk: 16,
      def: 12,
      spd: 12,
      shield: 0,
      weakness: 4,
    });
    const p1Active = mkUnit('a0', 'ember_candle', 'front', {
      level: 5,
      maxHp: 140,
      hp: 130,
      atk: 20,
      def: 14,
      spd: 12,
      charge: 1,
    });
    const p1WaterBench = mkUnit('a1', 'seal_ink', 'back', {
      level: 5,
      maxHp: 150,
      hp: 150,
      atk: 24,
      def: 18,
      spd: 14,
      charge: 2,
    });
    const p1State: RunState = {
      ...p3State,
      party: { activeIndex: 0, maxSize: 3, members: [p1Active, p1WaterBench] },
      battle: {
        ...p3State.battle!,
        turn: 2,
        enemies: [p1Boss, p1Add],
        pactTargetUid: p1Boss.uid,
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: p1Boss.uid,
          phase: 1,
          maxPhases: 3,
          phaseThresholdsBp: [6500, 3500],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: p1Charge,
        },
      },
    };
    const p1Mirror = new BattleUiMirror();
    const p1Plan = decideBattleAction(p1State, p1Mirror);
    expect(p1Plan.simInput).toEqual({ type: 'switch_active', memberIndex: 1 });
    // MUST emit clean `['Digit2']` (ZERO bogus `'Tab'` prefix!) and leave mirror unpolluted!
    expect(p1Plan.keys).toEqual(['Digit2']);
    expect(p1Mirror.selectedTargetIndex).toBe(0);
    expect(p1Mirror.hasManualTargetSelection).toBe(false);
  });

  it('Core [R67-4a][P1] + [R68-6][P2] + [R69-7][P2]: back-to-back pausePerfRecording before onRaf preserves unpaused 55ms gameplay LongTask & strategy guards undefined/null/sparse battle/party', async () => {
    // (1) [R67-4a]: pause #1 -> resume (before onRaf!) -> 55ms unpaused gameplay LongTask -> pause #2 -> resume + onRaf
    vi.useFakeTimers();
    probeEnv = installControlledProbeEnv();
    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(16.7); // prevRafTs = 1016.7

    await pausePerfRecording(probeEnv.page); // pause #1 starts at 1016.7
    probeEnv.advanceNow(10); // 1026.7
    // Call raw resumePerfRecording() directly (no onRaf fired yet -> skipGameplayRafRemaining=1, activePerfResumeTs=1026.7)
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');

    // Unpaused live gameplay gap [1026.7, 1110]: genuine 55ms LongTask at [1040, 1095]!
    probeEnv.emitLongTask(1040, 55);
    probeEnv.advanceNow(83.3); // now = 1110

    // Pause #2 arrives BEFORE any onRaf drained pause #1's skip!
    await pausePerfRecording(probeEnv.page); // MUST flush pause #1 [1016.7, 1026.7] and open pause #2 at 1110!
    probeEnv.advanceNow(15); // 1125
    const resume2 = resumePerfRecordingWithStatus(probeEnv.page, 600);
    probeEnv.tickRaf(16.7); // closes pause #2 at 1141.7
    await expect(resume2).resolves.toBe(true);

    const lt = probeEnv.getTelemetry().longTasks;
    expect(lt.gameplayCount).toBe(1);
    expect(lt.gameplayMaxMs).toBe(55);
    const pauseState = await probeEnv.page.evaluate<{
      readonly pauseWindowCount: number;
      readonly resumeTimeoutCount: number;
    }>('window.__ncPlaytestProbe.getPerfPauseState()');
    expect(pauseState.pauseWindowCount).toBe(2);
    expect(pauseState.resumeTimeoutCount).toBe(0);

    // Also guard stale waitResumeSettled timer from pause #A expiring after pause #B starts (pauseEpoch):
    const beforeStaleCount = (
      await probeEnv.page.evaluate<{ readonly pauseWindowCount: number }>(
        'window.__ncPlaytestProbe.getPerfPauseState()',
      )
    ).pauseWindowCount;
    await pausePerfRecording(probeEnv.page);
    const staleResumeA = resumePerfRecordingWithStatus(probeEnv.page, 50);
    await pausePerfRecording(probeEnv.page); // increments pauseEpoch and flushes pause #A!
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    await vi.advanceTimersByTimeAsync(60); // pause #A timer fires during pause #B's drain wait
    await expect(staleResumeA).resolves.toBe(true);
    const afterStaleState = await probeEnv.page.evaluate<{
      readonly resumeTimeoutCount: number;
      readonly skipGameplayRafRemaining: number;
      readonly pauseActive: boolean;
      readonly pauseWindowCount: number;
    }>('window.__ncPlaytestProbe.getPerfPauseState()');
    expect(afterStaleState.resumeTimeoutCount).toBe(0);
    expect(afterStaleState.skipGameplayRafRemaining).toBe(1);
    expect(afterStaleState.pauseActive).toBe(true);
    expect(afterStaleState.pauseWindowCount).toBe(beforeStaleCount + 1);
    probeEnv.tickRaf(16.7);
    const afterDrainB = await probeEnv.page.evaluate<{
      readonly skipGameplayRafRemaining: number;
      readonly pauseActive: boolean;
      readonly pauseWindowCount: number;
    }>('window.__ncPlaytestProbe.getPerfPauseState()');
    expect(afterDrainB.skipGameplayRafRemaining).toBe(0);
    expect(afterDrainB.pauseActive).toBe(false);
    expect(afterDrainB.pauseWindowCount).toBe(beforeStaleCount + 2);

    // (2) [R68-6]: BattleUiMirror.resolveSelectedTargetIndex accepts undefined (matches ExploreScene battle == null)
    const mirror = new BattleUiMirror();
    mirror.selectedTargetIndex = 2;
    mirror.hasManualTargetSelection = true;
    expect(mirror.resolveSelectedTargetIndex(undefined)).toBe(0);
    expect(mirror.selectedTargetIndex).toBe(0);
    expect(mirror.hasManualTargetSelection).toBe(false);

    // (3) [R69-7]: decideBattleAction survives battle.enemies=null & sparse [null, null, unit] party (chooseBestBenchMember),
    //     and shouldAcceptBloodPactAltar/getPartyHealthSummary return false without throwing on null/sparse party
    const base = createShadowRun(42, 5);
    expect(base.altarMode).toBe(true);
    const nullEnemiesState = {
      ...base,
      phase: 'battle' as const,
      battle: {
        encounterId: 'enc_null_foes',
        isBoss: false,
        turn: 1,
        enemies: null as unknown as CreatureInstance[],
        enemyIntents: [],
        pactTargetUid: '',
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 0,
          breakdown: { baseBp: 0, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: false,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player' as const,
        skillCooldowns: {},
      },
    };
    const fallbackPlan = decideBattleAction(nullEnemiesState, new BattleUiMirror());
    expect(fallbackPlan.reason).toBe('fallback_no_living_enemies');

    const sparseFaintedPartyBattle: RunState = {
      ...nullEnemiesState,
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [null, null, mkUnit('s2', 'echo_eave', 'back', { hp: 70, maxHp: 78 })] as unknown as CreatureInstance[],
      },
      battle: {
        ...nullEnemiesState.battle,
        enemies: [null, mkUnit('e1', 'corrode_moss', 'front', { hp: 60, maxHp: 60 })] as unknown as CreatureInstance[],
      },
    };
    const sparseSwitchPlan = decideBattleAction(sparseFaintedPartyBattle, new BattleUiMirror());
    expect(sparseSwitchPlan.simInput).toEqual({ type: 'switch_active', memberIndex: 2 });

    const nullPartyState = { ...base, party: null as unknown as RunState['party'] };
    const altarArg = {
      kind: 'vitality_pact',
      hpCostPct: 20,
      offerId: 'alt_null',
      title: 'test',
      summary: 'test',
    } as unknown as Parameters<typeof shouldAcceptBloodPactAltar>[1];
    expect(shouldAcceptBloodPactAltar(nullPartyState, altarArg)).toBe(false);
    expect(
      shouldAcceptBloodPactAltar(
        { ...base, party: { activeIndex: 0, maxSize: 3, members: null as unknown as CreatureInstance[] } },
        altarArg,
      ),
    ).toBe(false);

    const sparsePartyState: RunState = {
      ...base,
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [null, undefined, mkUnit('s2', 'echo_eave', 'back', { hp: 70, maxHp: 78 })] as unknown as CreatureInstance[],
      },
    };
    expect(shouldAcceptBloodPactAltar(sparsePartyState, altarArg)).toBe(false);
  });

  it('Audit R13 [#1][P1] + [#2][P1] + [#4][P2] + [#5][P2] + [#6][P2]: post-resume LongTask preservation without pause #2, resumeTimeoutCount telemetry & budget failure, merged pause overlap, living-active sparse party guards, validPartyCount/isBossTargetEnemy parity & --campaign CLI rejections', async () => {
    // (1) [#1][P1]: pause -> resume (NO pause #2!) -> genuine 55ms post-resume gameplay LongTask
    //     MUST be preserved before onRaf AND after waitResumeSettled timeout (keeping normal 1-rAF compositor drain contract)!
    vi.useFakeTimers();
    probeEnv = installControlledProbeEnv();
    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(16.7); // now = 1016.7

    await pausePerfRecording(probeEnv.page); // pause [1016.7, 1026.7]
    probeEnv.advanceNow(10); // 1026.7
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    probeEnv.emitLongTask(1040, 55); // strictly AFTER resumeTs = 1026.7!
    probeEnv.advanceNow(73.3); // now = 1100

    // Before onRaf: getTelemetry() MUST NOT swallow [1040, 1095] (activeEnd clamped to activePerfResumeTs=1026.7)!
    expect(probeEnv.getTelemetry().longTasks.gameplayCount).toBe(1);
    expect(probeEnv.getTelemetry().longTasks.gameplayMaxMs).toBe(55);

    // Wait-resume timeout (600ms stalled rAF): close window at resumeFloor (NOT +600ms now),
    // preserving genuine post-resume 70ms freeze LongTask AND exporting resumeTimeoutCount=1!
    await resetPerfBuffers(probeEnv.page);
    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(16.7); // 1116.7
    await pausePerfRecording(probeEnv.page); // 1116.7
    probeEnv.advanceNow(10); // 1126.7
    const primaryWait = resumePerfRecordingWithStatus(probeEnv.page, 600);
    // Nit B: redundant shorter waiter while already waiting on the same epoch MUST share primaryWait (never fire at 50ms!)
    const redundantWait = resumePerfRecordingWithStatus(probeEnv.page, 50);
    await vi.advanceTimersByTimeAsync(60);
    expect(probeEnv.getTelemetry().resumeTimeoutCount).toBe(0);

    probeEnv.emitLongTask(1200, 70); // genuine freeze inside [1126.7, 1726.7]
    probeEnv.advanceNow(600); // 1726.7
    await vi.advanceTimersByTimeAsync(550);
    await expect(primaryWait).resolves.toBe(false);
    await expect(redundantWait).resolves.toBe(false);
    const afterTimeoutTel = probeEnv.getTelemetry();
    expect(afterTimeoutTel.resumeTimeoutCount).toBe(1);
    expect(afterTimeoutTel.longTasks.gameplayCount).toBe(1);
    expect(afterTimeoutTel.longTasks.gameplayMaxMs).toBe(70);

    // aggregateProbeTelemetry sums resumeTimeoutCount across segments & validateRunPerfBudget rejects > 0!
    const mkSeg = (rtc: number): ProbeTelemetrySegment => ({
      errors: [],
      warnings: [],
      framePacing: {
        totalFrames: 10,
        medianMs: 16.7,
        effectiveHz: 60,
        maxFrameMs: 16.8,
        p95Ms: 16.8,
        p99Ms: 16.8,
        over20ms: 0,
        over33ms: 0,
        over50ms: 0,
        droppedFramesVsMedian: 0,
        maxExcessOverMedianMs: 0.1,
        bootFrames: 0,
        bootMaxFrameMs: 0,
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
      resumeTimeoutCount: rtc,
      rawFrames: { gameplayFrameDeltas: [16.7, 16.7, 16.7], bootFrameDeltas: [] },
    });
    const agg = aggregateProbeTelemetry([mkSeg(1), mkSeg(2)]);
    expect(agg.resumeTimeoutCount).toBe(3);
    const budgetErrs = validateRunPerfBudget({
      runLabel: 'r13-timeout-check',
      framePacing: agg.framePacing,
      longTasks: agg.longTasks,
      resumeTimeoutCount: agg.resumeTimeoutCount,
    });
    expect(budgetErrs.some((e) => e.includes('timed out 3 time(s)'))).toBe(true);

    // (2) [#5][P2]: Adjacent pauses summed (60/80 = 75% > 50% -> filtered), overlapping pauses merged (no double-subtraction),
    //     and non-finite NaN duration NOT falsely matched!
    await resetPerfBuffers(probeEnv.page);
    await markGameplayReady(probeEnv.page);
    probeEnv.tickRaf(16.7);
    const tBase = probeEnv.getNow();
    // Two adjacent pauses [tBase, tBase+30] (closed via back-to-back flush at resumeTs) + [tBase+35, tBase+65]
    await pausePerfRecording(probeEnv.page); // [tBase, tBase+30]
    probeEnv.advanceNow(30);
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    probeEnv.advanceNow(5); // tBase+35 (gap = 5ms)
    await pausePerfRecording(probeEnv.page); // flushes [tBase, tBase+30], opens [tBase+35, tBase+65]
    probeEnv.advanceNow(30); // tBase+65
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    probeEnv.advanceNow(15); // tBase+80 (before onRaf -> activeEnd clamped to tBase+65)
    probeEnv.emitLongTask(tBase, 80); // 30ms + 30ms = 60ms paused / 80ms = 75% (each alone 37.5% <= 50%!) -> MUST be filtered!
    expect(probeEnv.getTelemetry().longTasks.gameplayCount).toBe(0);

    // NaN duration must NOT be classified as a 0ms paused point inside [tBase, tBase+30]!
    probeEnv.emitLongTask(tBase + 5, Number.NaN);
    expect(probeEnv.getTelemetry().longTasks.totalCount).toBe(1);

    // Positive Chromium vsync skew overlapping pauses inside a 100ms battle entry:
    // Pause #1 [b0+20, b0+40] drains via onRaf with positive-skew ts = b0+50 -> window [b0+20, b0+50] (30ms)
    // Pause #2 opens at now = b0+42, resumes at b0+60 -> window [b0+42, b0+60] (18ms)
    // Merged union = [b0+20, b0+60] = 40ms -> unpaused = 60ms (NOT 100 - 30 - 18 = 52ms!)
    probeEnv.tickRaf(1); // drain pause #2 above cleanly
    const b0 = probeEnv.getNow();
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.beginBattleEntry()');
    probeEnv.advanceNow(20); // b0+20
    await pausePerfRecording(probeEnv.page);
    probeEnv.advanceNow(20); // b0+40
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    probeEnv.tickRaf(2, b0 + 50); // now = b0+42, positive-skew rAF ts = b0+50 -> closes [b0+20, b0+50]
    await pausePerfRecording(probeEnv.page); // opens at b0+42
    probeEnv.advanceNow(18); // b0+60
    await probeEnv.page.evaluate('window.__ncPlaytestProbe.resumePerfRecording()');
    probeEnv.advanceNow(40); // b0+100 (also verifies post-resume unpaused gap [b0+60, b0+100] is NOT swallowed before onRaf!)
    const entryMetric = await probeEnv.page.evaluate<{ readonly entranceDurationMs: number }>(
      'window.__ncPlaytestProbe.endBattleEntry()',
    );
    expect(entryMetric.entranceDurationMs).toBe(60);

    // Nit C: awaitGameplayRafAnchor MUST NOT return true via `prevRafTs >= null` after resetPerfBuffers()
    await resetPerfBuffers(probeEnv.page);
    probeEnv.tickRaf(16.7);
    probeEnv.advanceNow(5); // gameplayReadyTs = prevRafTs + 5 -> anchorPromise is genuinely pending
    const anchorPromise = markGameplayReadyAndAnchor(probeEnv.page, 50);
    await resetPerfBuffers(probeEnv.page); // resets gameplayReadyTs = null
    probeEnv.tickRaf(16.7); // prevRafTs is now non-null while gameplayReadyTs === null!
    await vi.advanceTimersByTimeAsync(60);
    await expect(anchorPromise).resolves.toBe(false);

    // (3) [#2][P1] + [#4][P2] + Nit D: Living-active sparse party & enemy guards across all deep branches!
    const base = createShadowRun(42, 5);
    const livingActive = mkUnit('a0', 'echo_eave', 'front', { hp: 70, maxHp: 78, charge: 1 });
    const livingBench = mkUnit('a2', 'corrode_moss', 'back', { hp: 80, maxHp: 84, charge: 2 });
    const sparseE1 = mkUnit('e1', 'ember_candle', 'front', { hp: 80, maxHp: 84, weakness: 0, hostility: 20 });
    const sparseE2 = mkUnit('e2', 'seal_ink', 'back', { hp: 70, maxHp: 80, weakness: 1, hostility: 10 });
    const mkSparseBattle = (overrides: Partial<NonNullable<RunState['battle']>> = {}, partyOverrides?: Partial<RunState['party']>): RunState => ({
      ...base,
      phase: 'battle',
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [livingActive, null, livingBench] as unknown as CreatureInstance[],
        ...partyOverrides,
      },
      battle: {
        encounterId: 'enc_r13_sparse',
        isBoss: false,
        turn: 1,
        enemies: [null, sparseE1, sparseE2] as unknown as CreatureInstance[],
        enemyIntents: [],
        pactTargetUid: sparseE2.uid, // forces computeEffectivePactFactorsForTarget recomputation on sparseE1!
        pactFactors: {
          weakness: 1,
          sameClanCount: 0,
          hostility: 10,
          chanceBp: 2800,
          breakdown: { baseBp: 2500, weaknessBp: 800, sameClanBp: 0, hostilityPenaltyBp: 500 },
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
        ...overrides,
      },
    });

    // (a) Turn 1 findBenchPactSetupMember + computeEffectivePactFactorsForTarget
    expect(() => decideBattleAction(mkSparseBattle(), new BattleUiMirror())).not.toThrow();
    // (b) Low-HP switch loop (active hpRatio = 0.25)
    expect(() =>
      decideBattleAction(
        mkSparseBattle({}, { members: [{ ...livingActive, hp: 18 }, null, livingBench] as unknown as CreatureInstance[] }),
        new BattleUiMirror(),
      ),
    ).not.toThrow();
    // (c) Turn-12 stalemate breaker loop
    expect(() => decideBattleAction(mkSparseBattle({ turn: 12 }), new BattleUiMirror())).not.toThrow();
    // (d) Charging boss (plannedBossSwitchIdx remainingTurns=2 & urgentBossOnEnterSwitchIdx remainingTurns=1)
    const kilnSpec = getBossArchetypeSpec('f3_kiln')!;
    const kilnChargeSpec = kilnSpec.phaseCharges[2]!;
    const sparseBossCharge: BossChargeState = {
      ultimateId: kilnChargeSpec.ultimateId,
      element: kilnChargeSpec.element,
      remainingTurns: 2,
      totalTurns: kilnChargeSpec.chargeTurns,
      interruptKinds: [...kilnChargeSpec.interruptKinds],
      targetRow: kilnChargeSpec.targetRow,
      basePower: kilnChargeSpec.basePower,
      pierceShield: kilnChargeSpec.pierceShield,
      backlashDamageBp: kilnChargeSpec.backlashDamageBp,
      backlashWeakness: kilnChargeSpec.backlashWeakness,
      backlashVulnerable: kilnChargeSpec.backlashVulnerable,
    };
    const mkBossState = (remainingTurns: number) =>
      mkSparseBattle({
        isBoss: true,
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: sparseE1.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: { ...sparseBossCharge, remainingTurns },
        },
      });
    expect(() => decideBattleAction(mkBossState(2), new BattleUiMirror())).not.toThrow();
    expect(() => decideBattleAction(mkBossState(1), new BattleUiMirror())).not.toThrow();

    // (e) chooseBestShrineOptionIndex with filtered relic + sparse party, shouldAcceptEliteTrial(null), decideExploreAction sparse
    const filteredRelic = CONTENT_PACK.relics.find((r) =>
      r.effects.some((ef) => ef.clanFilter !== undefined || ef.elementFilter !== undefined),
    )!;
    const sparseMembers = [livingActive, null, livingBench] as unknown as CreatureInstance[];
    expect(() => chooseBestShrineOptionIndex([filteredRelic.id], sparseMembers)).not.toThrow();
    expect(
      shouldAcceptEliteTrial(
        null as unknown as RunState,
        { kind: 'blood_duel', rewardKind: 'relic', resolved: false } as unknown as Parameters<typeof shouldAcceptEliteTrial>[1],
      ),
    ).toBe(false);
    expect(
      shouldAcceptEliteTrial(
        base,
        null as unknown as Parameters<typeof shouldAcceptEliteTrial>[1],
      ),
    ).toBe(false);
    expect(() =>
      decideExploreAction(
        {
          ...base,
          party: {
            activeIndex: 0,
            maxSize: 3,
            members: [{ ...livingActive, hp: 10 }, null, livingBench] as unknown as CreatureInstance[],
          },
        },
        { stepsOnFloor: 1, battlesOnFloor: 0, avoidEncounters: false },
      ),
    ).not.toThrow();

    // Nit D: getActiveSkillSlots tolerates non-array / empty / non-string skillIds
    expect(
      getActiveSkillSlots({ ...livingActive, skillIds: null as unknown as string[] }).map((s) => s.skillId),
    ).toEqual(['basic_strike', 'probe_weakness']);
    expect(
      getActiveSkillSlots({ ...livingActive, skillIds: ['', null as unknown as string, 'basic_strike'] }).map(
        (s) => s.skillId,
      ),
    ).toEqual(['basic_strike']);

    // (4) [#4][P2]: validPartyCount === 2 (< maxSize 3) on sparse [active, null, bench] -> direct KeyP, NO replace modal!
    const highPactSparse = mkSparseBattle({
      enemies: [null, sparseE2] as unknown as CreatureInstance[],
      pactTargetUid: sparseE2.uid,
      pactFactors: {
        weakness: 4,
        sameClanCount: 1,
        hostility: 0,
        chanceBp: 8500,
        breakdown: { baseBp: 4500, weaknessBp: 3200, sameClanBp: 800, hostilityPenaltyBp: 0 },
        bondCondition: null,
        conditionMet: true,
      },
    });
    const highPactPlan = decideBattleAction(highPactSparse, new BattleUiMirror());
    expect(highPactPlan.expectsPactReplaceModal).toBe(false);
    expect(highPactPlan.keys).toEqual(['KeyP']);
    expect(highPactPlan.simInput).toEqual({ type: 'attempt_pact', targetIndex: 1 });

    // [#4][P2]: isBossTargetEnemy parity on sparse boss `[null, bossWithoutBondCond]` -> requires `shield_broken` (`unmet`)!
    const noCondSpecies = CONTENT_PACK.species.find((s) => s.bondCondition === undefined)!;
    const sparseBossUnit = mkUnit('boss_at_1', noCondSpecies.id, 'front', { hp: 90, maxHp: 120, weakness: 4 });
    const sparseBossState = mkSparseBattle({
      isBoss: true,
      enemies: [null, sparseBossUnit] as unknown as CreatureInstance[],
      pactTargetUid: 'other_uid', // force recomputation via computeEffectivePactFactorsForTarget
      enemyShieldBroken: false,
      brokenEnemyUids: [],
    });
    const dummyDom: DomSnapshot = {
      ready: true,
      floorBadgeText: '第 1/5 层',
      floor: 1,
      maxFloors: 5,
      stepCount: 0,
      relicCount: 0,
      relicIds: [],
      codexPactedCount: 3,
      minimapHidden: true,
      floorTelemetryVisible: false,
      playerX: null,
      playerY: null,
      motionBtnText: '动画：完整',
      motionBtnTitle: '',
      motionAttr: 'full',
      osReducedMedia: false,
      bindingBarVisible: true,
      bindingTargetName: noCondSpecies.name,
      bindingChancePct: 57,
      conditionPillState: 'unmet',
      battleChasePillVisible: false,
      baseCampOpen: false,
      shrineOpen: false,
      sanctuaryOpen: false,
      pactReplaceOpen: false,
      settlementOpen: false,
      settlementOutcome: null,
      partySlots: [],
    };
    const bossCondErrors = verifyDomMatchesShadow(dummyDom, sparseBossState, {
      selectedTargetIndex: 1,
      checkBindingChance: false,
    });
    expect(bossCondErrors.filter((e) => e.includes('condition pill state'))).toEqual([]);
    // Negative control: reverting isBossTargetEnemy or passing 'hidden' MUST trigger 'condition pill state mismatch'!
    expect(
      verifyDomMatchesShadow({ ...dummyDom, conditionPillState: 'hidden' }, sparseBossState, {
        selectedTargetIndex: 1,
        checkBindingChance: false,
      }).some((e) => e.includes('condition pill state mismatch')),
    ).toBe(true);
    // [R2-#2]: verifyDomMatchesShadow survives party=null / members=null across BOTH party-slot loops
    expect(() =>
      verifyDomMatchesShadow(
        dummyDom,
        { ...sparseBossState, party: { activeIndex: 0, maxSize: 3, members: null as unknown as CreatureInstance[] } },
        { selectedTargetIndex: 1, checkBindingChance: false },
      ),
    ).not.toThrow();

    // (5) [#6][P2] + Nit F: --campaign rejects ignored CLI flags & formatReloadSegmentsLine stamps SHOTS_ON tag!
    expect(() => parseCliArgs(['--campaign', '--verify-determinism'])).toThrow(/--campaign/i);
    expect(() => parseCliArgs(['--campaign', '--stop-after-floor=2'])).toThrow(/--campaign/i);
    expect(() => parseCliArgs(['--campaign', '--stop-after-floors=2'])).toThrow(/--campaign/i);
    expect(() => parseCliArgs(['--campaign', '--target-floor=2'])).toThrow(/--campaign/i);

    const sampleSeg = {
      frames: 100,
      medianMs: 16.7,
      effectiveHz: 60,
      maxFrameMs: 16.8,
      p95Ms: 16.8,
      p99Ms: 16.8,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      bootMaxFrameMs: 50,
      gameplayLongTasks: 0,
      bootLongTasks: 0,
    };
    const shotReloadLine = formatReloadSegmentsLine(
      { preReload: sampleSeg, postReload: sampleSeg },
      { screenshotsEnabled: true },
    );
    expect(shotReloadLine).toContain(SHOTS_ON_NON_COMPARABLE_TAG);
    const cleanReloadLine = formatReloadSegmentsLine(
      { preReload: sampleSeg, postReload: sampleSeg },
      { screenshotsEnabled: false },
    );
    expect(cleanReloadLine).not.toContain(SHOTS_ON_NON_COMPARABLE_TAG);
  });

  it('Core [R72-1][P1] + [R72-6][P2]: bossState.charge.interruptKinds=null does not throw, and switch_pact_setup restores pre-boss focus without bogus Tab prefix', () => {
    const base = createShadowRun(42, 5);
    const kilnSpec = getBossArchetypeSpec('f3_kiln')!;
    const kilnCharge = kilnSpec.phaseCharges[2]!;
    const active = mkUnit('a0', 'echo_eave', 'front', { hp: 78, maxHp: 78, charge: 0 });
    const setupBench = mkUnit('a1', 'corrode_moss', 'back', { hp: 84, maxHp: 84, charge: 0 });
    const boss = mkUnit('b0', 'ember_kiln', 'front', { hp: 160, maxHp: 180, shield: 20 });

    // (1) [R72-1][P1]: malformed `interruptKinds: null` (matches sibling @mon-boss [R71-5] hardening)
    const nullKindsState: RunState = {
      ...base,
      floor: 3,
      phase: 'battle',
      party: { activeIndex: 0, maxSize: 3, members: [active, setupBench] },
      battle: {
        encounterId: 'enc_r72_null_kinds',
        isBoss: true,
        turn: 2,
        enemies: [boss],
        enemyIntents: [],
        pactTargetUid: boss.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 10,
          chanceBp: 1500,
          breakdown: { baseBp: 2000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 500 },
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
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: {
            ultimateId: kilnCharge.ultimateId,
            element: kilnCharge.element,
            remainingTurns: 2,
            totalTurns: kilnCharge.chargeTurns,
            interruptKinds: null as unknown as BossChargeState['interruptKinds'],
            targetRow: kilnCharge.targetRow,
            basePower: kilnCharge.basePower,
            pierceShield: kilnCharge.pierceShield,
            backlashDamageBp: kilnCharge.backlashDamageBp,
            backlashWeakness: kilnCharge.backlashWeakness,
            backlashVulnerable: kilnCharge.backlashVulnerable,
          },
        },
      },
    };
    expect(() => decideBattleAction(nullKindsState, new BattleUiMirror())).not.toThrow();

    // (2) [R72-6][P2]: front enemy is already bound in Codex -> Section 2 tabs to unbound back enemy;
    //     when Section 5 (`switch_pact_setup`) switches in `corrode_moss`, MUST restore pre-focus -> clean ['Digit2']!
    const boundFront = mkUnit('f0', 'echo_eave', 'front', { element: 'earth', hp: 70, maxHp: 78, weakness: 0 });
    const unboundBack = mkUnit('f1', 'seal_ink', 'back', { element: 'water', hp: 80, maxHp: 80, weakness: 0, hostility: 45 });
    const activeNoSetup = mkUnit('a0_ns', 'ember_candle', 'front', {
      element: 'earth',
      hp: 120,
      maxHp: 120,
      charge: 0,
      skillIds: ['basic_strike'],
    });
    const mossSetup = mkUnit('a1_ms', 'corrode_moss', 'back', { element: 'wood', hp: 200, maxHp: 200, charge: 0 });
    const setupTabState: RunState = {
      ...base,
      floor: 1,
      phase: 'battle',
      party: { activeIndex: 0, maxSize: 3, members: [activeNoSetup, mossSetup] },
      battle: {
        encounterId: 'enc_r72_setup_tab',
        isBoss: false,
        turn: 1,
        enemies: [boundFront, unboundBack],
        enemyIntents: [],
        pactTargetUid: boundFront.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 2500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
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
    const setupMirror = new BattleUiMirror();
    const setupPlan = decideBattleAction(setupTabState, setupMirror);
    expect(setupPlan.reason).toBe('switch_pact_setup_to_slot_2');
    expect(setupPlan.simInput).toEqual({ type: 'switch_active', memberIndex: 1 });
    expect(setupPlan.keys).toEqual(['Digit2']);
    expect(setupMirror.selectedTargetIndex).toBe(0);
    expect(setupMirror.hasManualTargetSelection).toBe(false);
  });

  it('Red-Team [P1] playthrough.ts: F5 first boss battle captures boss-battle-f5 immediately on entry without skipping or mislabeling', () => {
    // Reload / direct entry into F5 boss as the very first boss battle -> MUST return 'boss-battle-f5'!
    expect(
      resolveBattleAutoScreenshotName({
        isBossBattle: true,
        floor: 5,
        flags: { capturedBattleShot: true, capturedBossShot: false, capturedFinalBossShot: false },
      }),
    ).toBe('boss-battle-f5');

    // Second F5 boss battle after final boss shot already captured -> MUST NOT fall back to 'boss-battle'!
    expect(
      resolveBattleAutoScreenshotName({
        isBossBattle: true,
        floor: 5,
        flags: { capturedBattleShot: true, capturedBossShot: false, capturedFinalBossShot: true },
      }),
    ).toBeNull();

    // Standard 5-floor run sequence: F1 normal -> F3 boss -> F5 boss
    expect(
      resolveBattleAutoScreenshotName({
        isBossBattle: false,
        floor: 1,
        flags: { capturedBattleShot: false, capturedBossShot: false, capturedFinalBossShot: false },
      }),
    ).toBe('battle-ready');
    expect(
      resolveBattleAutoScreenshotName({
        isBossBattle: true,
        floor: 3,
        flags: { capturedBattleShot: true, capturedBossShot: false, capturedFinalBossShot: false },
      }),
    ).toBe('boss-battle');
    expect(
      resolveBattleAutoScreenshotName({
        isBossBattle: true,
        floor: 5,
        flags: { capturedBattleShot: true, capturedBossShot: true, capturedFinalBossShot: false },
      }),
    ).toBe('boss-battle-f5');
  });

  it('Red-Team [P1] strategy.ts verifyDomMatchesShadow: sparse [m0, null, m2] projected via liveAdapter + mountHud + readDom compacts cleanly with exact activeIndex parity', () => {
    mountedEnv = installMountedUiEnv();
    const hud = mountHud(mountedEnv.root as unknown as HTMLElement);
    activeHud = hud;

    const base = createShadowRun(42, 5);
    const m0 = mkUnit('sp_m0', 'echo_eave', 'front', { hp: 62, maxHp: 78 });
    const m2 = mkUnit('sp_m2', 'corrode_moss', 'back', { hp: 71, maxHp: 84 });

    const renderAndRead = (state: RunState): DomSnapshot => {
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      hud.update(vm);
      return mountedEnv!.readDom();
    };

    // Case 1: activeIndex === 0 on sparse [m0, null, m2]
    const sparseActive0: RunState = {
      ...base,
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [m0, null, m2] as unknown as CreatureInstance[],
      },
    };
    const dom0 = renderAndRead(sparseActive0);
    expect(dom0.partySlots.length).toBe(3);
    expect(dom0.partySlots[0]?.empty).toBe(false);
    expect(dom0.partySlots[0]?.active).toBe(true);
    expect(dom0.partySlots[1]?.empty).toBe(false);
    expect(dom0.partySlots[1]?.active).toBe(false);
    expect(dom0.partySlots[2]?.empty).toBe(true);
    expect(verifyDomMatchesShadow(dom0, sparseActive0)).toEqual([]);

    // Case 2: activeIndex === 2 on sparse [m0, null, m2] -> DOM compacted slot 1 MUST be active!
    const sparseActive2: RunState = {
      ...sparseActive0,
      party: {
        ...sparseActive0.party,
        activeIndex: 2,
      },
    };
    const dom2 = renderAndRead(sparseActive2);
    expect(dom2.partySlots[0]?.active).toBe(false);
    expect(dom2.partySlots[1]?.active).toBe(true);
    expect(dom2.partySlots[2]?.empty).toBe(true);
    expect(verifyDomMatchesShadow(dom2, sparseActive2)).toEqual([]);

    // Negative controls: extra occupied slot beyond compacted count OR wrong active flag MUST fail!
    const corruptedExtraDom: DomSnapshot = {
      ...dom0,
      partySlots: [
        dom0.partySlots[0]!,
        dom0.partySlots[1]!,
        { ...dom0.partySlots[2]!, empty: false, name: '幽灵单位' },
      ],
    };
    expect(
      verifyDomMatchesShadow(corruptedExtraDom, sparseActive0).some((e) =>
        e.includes('party slot 2 expected empty'),
      ),
    ).toBe(true);
    const corruptedActiveDom: DomSnapshot = {
      ...dom2,
      partySlots: [
        dom2.partySlots[0]!,
        { ...dom2.partySlots[1]!, active: false },
        dom2.partySlots[2]!,
      ],
    };
    expect(
      verifyDomMatchesShadow(corruptedActiveDom, sparseActive2).some((e) =>
        e.includes('party slot 1 active flag mismatch'),
      ),
    ).toBe(true);
  });

  it('Red-Team [P1] strategy.ts decideBattleAction & chooseBestShrineOptionIndex: turn=16 null skillIds never throws TypeError', () => {
    const base = createShadowRun(42, 5);

    // Case A: Turn >= 16 deep stalemate with non-array member.skillIds (hits L2021 & L2047)
    const shieldFoe = mkUnit('sh0', 'seal_stele', 'front', { hp: 120, maxHp: 120, shield: 30 });
    const nullSkillsActive = mkUnit('ns_a0', 'echo_eave', 'front', {
      hp: 78,
      maxHp: 78,
      skillIds: null as unknown as string[],
    });
    const nullSkillsBench = mkUnit('ns_a1', 'corrode_moss', 'back', {
      hp: 84,
      maxHp: 84,
      skillIds: null as unknown as string[],
    });
    const turn16State: RunState = {
      ...base,
      phase: 'battle',
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [nullSkillsActive, nullSkillsBench],
      },
      battle: {
        encounterId: 'enc_redteam_turn16_null_skills',
        isBoss: false,
        turn: 16,
        enemies: [shieldFoe],
        enemyIntents: [],
        pactTargetUid: shieldFoe.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 20,
          chanceBp: 1500,
          breakdown: { baseBp: 2000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 500 },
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
    expect(() => decideBattleAction(turn16State, new BattleUiMirror())).not.toThrow();

    // Also guard chooseBestShrineOptionIndex with member.skillIds = null
    const elemRelic = CONTENT_PACK.relics.find((r) =>
      r.effects.some((ef) => ef.elementFilter !== undefined || ef.triggerStatusId !== undefined),
    )!;
    expect(() =>
      chooseBestShrineOptionIndex([elemRelic.id], [nullSkillsActive, nullSkillsBench]),
    ).not.toThrow();
  });

  it('Red-Team [P1] strategy.ts decideBattleAction: sparse [null, chargingBoss, backAdd] never throws TypeError in boss-charge / preview .enemies.find branches', () => {
    const base = createShadowRun(42, 5);

    // Sparse `[null, chargingBoss, backAdd]` with malformed rngState so previewSkillCast
    // returns sparse `preview.battle.enemies` intact, exercising L1186/L1311/L1335/L1375/L1386/L1561/L2240/L2383/L2404!
    const fumeSpec = getBossArchetypeSpec('f3_fume')!;
    const fumeChargeSpec = fumeSpec.phaseCharges[1]!;
    const chargingBoss = mkUnit('sp_boss', 'corrode_fume', 'front', {
      hp: 180,
      maxHp: 200,
      shield: 40,
      weakness: 0,
    });
    const backAdd = mkUnit('sp_add', 'corrode_thorn', 'back', {
      hp: 60,
      maxHp: 60,
      shield: 0,
    });
    const backSniperActive = mkUnit('sp_sniper', 'ember_candle', 'front', {
      hp: 90,
      maxHp: 90,
      skillIds: ['ember_wisp', 'basic_strike'],
    });
    const mkSparseChargingBossState = (
      enemiesArr: CreatureInstance[],
      interruptKinds: BossChargeState['interruptKinds'],
    ): RunState => ({
      ...base,
      rngState: null as unknown as RunState['rngState'],
      floor: 3,
      phase: 'battle',
      party: { activeIndex: 0, maxSize: 3, members: [backSniperActive] },
      battle: {
        encounterId: 'enc_redteam_sparse_boss',
        isBoss: true,
        turn: 2,
        enemies: enemiesArr,
        enemyIntents: [],
        pactTargetUid: chargingBoss.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 20,
          chanceBp: 1500,
          breakdown: { baseBp: 2000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 500 },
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
          archetypeId: 'f3_fume',
          bossUid: chargingBoss.uid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: {
            ultimateId: fumeChargeSpec.ultimateId,
            element: fumeChargeSpec.element,
            remainingTurns: 2,
            totalTurns: fumeChargeSpec.chargeTurns,
            interruptKinds,
            targetRow: fumeChargeSpec.targetRow,
            basePower: fumeChargeSpec.basePower,
            pierceShield: fumeChargeSpec.pierceShield,
            backlashDamageBp: fumeChargeSpec.backlashDamageBp,
            backlashWeakness: fumeChargeSpec.backlashWeakness,
            backlashVulnerable: fumeChargeSpec.backlashVulnerable,
          },
        },
      },
    });

    // Subcase B1: clear_adds + shield_break + min_weakness with [null, chargingBoss, backAdd]
    expect(() =>
      decideBattleAction(
        mkSparseChargingBossState(
          [null, chargingBoss, backAdd] as unknown as CreatureInstance[],
          ['clear_adds', 'shield_break', 'min_weakness'],
        ),
        new BattleUiMirror(),
      ),
    ).not.toThrow();

    // Subcase B2: shield_break + min_weakness with [null, chargingBoss, backAdd] (hits rowTarget='back' lockTargetOnChargingBoss L1375/L1386 + L1561/L2240/L2383/L2404)
    expect(() =>
      decideBattleAction(
        mkSparseChargingBossState(
          [null, chargingBoss, backAdd] as unknown as CreatureInstance[],
          ['shield_break', 'min_weakness'],
        ),
        new BattleUiMirror(),
      ),
    ).not.toThrow();

    // Subcase B3: sole sparse [null, chargingBoss]
    expect(() =>
      decideBattleAction(
        mkSparseChargingBossState(
          [null, chargingBoss] as unknown as CreatureInstance[],
          ['shield_break', 'min_weakness'],
        ),
        new BattleUiMirror(),
      ),
    ).not.toThrow();
  });

  it('Red-Team [P1-3 #1] strategy.ts: sparse/non-array encounters & relics in Floor-1 elite tactical retreat and pact bonus never throw TypeError', () => {
    const base = createShadowRun(42, 5);
    const active = mkUnit('f1_a0', 'echo_eave', 'front', { hp: 40, maxHp: 78 });
    const faintedBench = mkUnit('f1_a1', 'corrode_moss', 'back', { hp: 0, maxHp: 84 });
    const eliteFront = mkUnit('f1_e0', 'ember_candle', 'front', { hp: 80, maxHp: 80 });
    const eliteBack = mkUnit('f1_e1', 'seal_stele', 'back', { hp: 90, maxHp: 90 });

    const eliteEncId = 'enc_f1_sparse_elite';
    const baseEncounter = base.dungeon.encounters[0]!;
    const eliteEncounter = {
      ...baseEncounter,
      id: eliteEncId,
      tier: 'elite' as const,
      resolved: false,
    };

    const mkF1EliteState = (
      encounters: RunState['dungeon']['encounters'],
      relics: RunState['relics'],
    ): RunState => ({
      ...base,
      floor: 1,
      floorHostility: 0,
      phase: 'battle',
      stats: { ...base.stats, encountersAvoided: 0 },
      dungeon: {
        ...base.dungeon,
        encounters,
      },
      relics,
      party: {
        activeIndex: 0,
        maxSize: 3,
        members: [active, faintedBench],
      },
      battle: {
        encounterId: eliteEncId,
        isBoss: false,
        turn: 1,
        enemies: [eliteFront, eliteBack],
        enemyIntents: [],
        pactTargetUid: eliteFront.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 20,
          chanceBp: 1500,
          breakdown: { baseBp: 2000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 500 },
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
      },
    });

    // Sparse encounters `[null, eliteEncounter]` + sparse relics `[null, relic_night_lantern]`
    // exercises L599-601 (computeRelicAndAffixPactBonusBp) and L1506-1508 (F1 elite tactical flee).
    const sparseEliteState = mkF1EliteState(
      [null, eliteEncounter] as unknown as RunState['dungeon']['encounters'],
      [
        null,
        { id: 'relic_night_lantern', active: true } as RelicInstance,
      ] as unknown as RunState['relics'],
    );
    const sparsePlan = decideBattleAction(sparseEliteState, new BattleUiMirror());
    expect(sparsePlan.simInput).toEqual({ type: 'flee' });
    expect(sparsePlan.reason).toBe('flee_floor1_elite_tactical');

    // Non-array encounters/relics (`null`) must not throw either.
    const nullArraysState = mkF1EliteState(
      null as unknown as RunState['dungeon']['encounters'],
      null as unknown as RunState['relics'],
    );
    expect(() => decideBattleAction(nullArraysState, new BattleUiMirror())).not.toThrow();
  });

  it('Red-Team [P1-3 #2] strategy.ts getStatusStacks: detonate_status with statuses=null and sparse [null, st] never throws TypeError', () => {
    const base = createShadowRun(42, 5);

    const buildDetonateState = (
      activeSkills: string[],
      activeStatuses: CreatureInstance['statuses'],
      enemyStatuses: CreatureInstance['statuses'],
    ): RunState => {
      const hero = mkUnit('det_hero', 'ember_candle', 'front', {
        hp: 50,
        maxHp: 90,
        skillIds: activeSkills,
        statuses: activeStatuses,
      });
      const foe = mkUnit('det_foe', 'corrode_moss', 'front', {
        hp: 95,
        maxHp: 95,
        statuses: enemyStatuses,
      });
      return {
        ...base,
        phase: 'battle',
        party: { activeIndex: 0, maxSize: 3, members: [hero] },
        battle: {
          encounterId: 'enc_redteam_detonate_sparse_statuses',
          isBoss: false,
          turn: 2,
          enemies: [foe],
          enemyIntents: [],
          pactTargetUid: foe.uid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 25,
            chanceBp: 1800,
            breakdown: { baseBp: 2000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 200 },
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
        },
      };
    };

    // Case 2a: detonate_status from self (`ember_mound_vent`, shield bonus) with statuses = null & sparse [null, st]
    expect(() =>
      decideBattleAction(
        buildDetonateState(
          ['ember_mound_vent', 'basic_strike'],
          null as unknown as CreatureInstance['statuses'],
          [],
        ),
        new BattleUiMirror(),
      ),
    ).not.toThrow();
    expect(() =>
      decideBattleAction(
        buildDetonateState(
          ['ember_mound_vent', 'basic_strike'],
          [null, { id: 'ember', stacks: 2 }] as unknown as CreatureInstance['statuses'],
          [],
        ),
        new BattleUiMirror(),
      ),
    ).not.toThrow();

    // Case 2b: detonate_status from target (`echo_anvil_toll` + `corrode_bloom`, damage & weakness bonus)
    // with enemy.statuses = null and sparse [null, corrode, echo]
    expect(() =>
      decideBattleAction(
        buildDetonateState(
          ['echo_anvil_toll', 'corrode_bloom', 'basic_strike'],
          [],
          null as unknown as CreatureInstance['statuses'],
        ),
        new BattleUiMirror(),
      ),
    ).not.toThrow();
    expect(() =>
      decideBattleAction(
        buildDetonateState(
          ['echo_anvil_toll', 'corrode_bloom', 'basic_strike'],
          [],
          [
            null,
            { id: 'corrode', stacks: 3 },
            { id: 'echo', stacks: 2 },
          ] as unknown as CreatureInstance['statuses'],
        ),
        new BattleUiMirror(),
      ),
    ).not.toThrow();
  });

  it('Red-Team [P1-3 #3] strategy.ts chooseBestShrineOptionIndex & verifyDomMatchesShadow: sparse/non-array relics never throw and keep 1:1 liveAdapter parity', () => {
    const mkRelic = (id: string): RelicInstance => ({
      id,
      charges: 0,
      maxCharges: 0,
      active: true,
      triggeredCount: 0,
    });
    const synergyRelics = CONTENT_PACK.relics.filter((r) => r.synergyTags.length > 0);
    expect(synergyRelics.length).toBeGreaterThanOrEqual(3);
    const owned0 = synergyRelics[0]!;
    const candA = synergyRelics[1]!;
    const candB = synergyRelics[2]!;

    const cleanIdx = chooseBestShrineOptionIndex([candA.id, candB.id], undefined, undefined, {
      relicSynergyMode: true,
      ownedRelics: [mkRelic(owned0.id)],
    });
    const sparseIdx = chooseBestShrineOptionIndex([candA.id, candB.id], undefined, undefined, {
      relicSynergyMode: true,
      ownedRelics: [null, mkRelic(owned0.id), undefined] as unknown as RelicInstance[],
    });
    expect(sparseIdx).toBe(cleanIdx);
    expect(() =>
      chooseBestShrineOptionIndex([candA.id, candB.id], undefined, undefined, {
        relicSynergyMode: true,
        ownedRelics: null as unknown as RelicInstance[],
      }),
    ).not.toThrow();

    // Bilateral HUD parity: sparse shadow.relics `[null, r0, null, r1]` projected via liveAdapter + mountHud + readDom
    mountedEnv = installMountedUiEnv();
    const hud = mountHud(mountedEnv.root as unknown as HTMLElement);
    activeHud = hud;

    const base = createShadowRun(42, 5);
    const sparseRelicsState: RunState = {
      ...base,
      relicSynergyMode: true,
      relics: [
        null,
        mkRelic(owned0.id),
        null,
        mkRelic(candA.id),
      ] as unknown as RunState['relics'],
    };
    const vm = projectRunStateToViewModel(sparseRelicsState, { content: CONTENT_PACK });
    hud.update(vm);
    const dom = mountedEnv.readDom();
    expect(dom.relicCount).toBe(2);
    expect([...dom.relicIds].sort()).toEqual([owned0.id, candA.id].sort());
    expect(verifyDomMatchesShadow(dom, sparseRelicsState)).toEqual([]);

    // Non-array shadow.relics = null also aligns with 0 rendered DOM relics
    const nullRelicsState: RunState = {
      ...base,
      relicSynergyMode: true,
      relics: null as unknown as RunState['relics'],
    };
    hud.update(projectRunStateToViewModel(nullRelicsState, { content: CONTENT_PACK }));
    const nullDom = mountedEnv.readDom();
    expect(nullDom.relicCount).toBe(0);
    expect(verifyDomMatchesShadow(nullDom, nullRelicsState)).toEqual([]);

    // Negative control: mismatched DOM relicCount must still fail verification
    const badDom: DomSnapshot = { ...dom, relicCount: 3 };
    expect(
      verifyDomMatchesShadow(badDom, sparseRelicsState).some((e) =>
        e.includes('relic count mismatch'),
      ),
    ).toBe(true);
  });

  it('Red-Team [P1-3 #4] strategy.ts decideBattleAction: [livingAdd, deadBoss] & missing bossUid never misidentify add as charging boss, and sparse bossState=undefined aligns isEffBossTarget', () => {
    const base = createShadowRun(42, 5);
    const fumeSpec = getBossArchetypeSpec('f3_fume')!;
    const fumeChargeSpec = fumeSpec.phaseCharges[1]!;

    // Case 4a: `[livingAdd, deadBoss]` where `livingAdd` at index 0 is unbound & capturable (high pact chance)
    // and `bossState.charge` is stale with either missing `bossUid` or `deadBoss.uid` (hp=0).
    // If `bossIdx` falls back to 0, `livingAdd` is misidentified as a charging boss, killing it looks like a
    // boss-charge interrupt, suppressing pact (`suppressPactForBossInterrupt = true`) instead of pacting!
    const hero = mkUnit('bi_hero', 'echo_eave', 'front', {
      hp: 78,
      maxHp: 78,
      skillIds: ['basic_strike'],
    });
    const livingAdd = mkUnit('bi_add0', 'corrode_moss', 'front', {
      hp: 4,
      maxHp: 84,
      weakness: 4,
      hostility: 0,
    });
    const deadBoss = mkUnit('bi_dead_boss', 'corrode_fume', 'front', {
      hp: 0,
      maxHp: 200,
    });

    const mkDeadOrMissingBossState = (bossUid: string): RunState => ({
      ...base,
      floor: 3,
      phase: 'battle',
      codex: { ...base.codex, entries: {}, pactedSpeciesCount: 0 },
      party: { activeIndex: 0, maxSize: 3, members: [hero] },
      battle: {
        encounterId: 'enc_redteam_dead_boss_charge',
        isBoss: true,
        turn: 4,
        enemies: [livingAdd, deadBoss],
        enemyIntents: [],
        pactTargetUid: livingAdd.uid,
        pactFactors: {
          weakness: 4,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 7200,
          breakdown: { baseBp: 3200, weaknessBp: 4000, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: true,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        awaitingAction: 'player',
        skillCooldowns: {},
        bossState: {
          archetypeId: 'f3_fume',
          bossUid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: {
            ultimateId: fumeChargeSpec.ultimateId,
            element: fumeChargeSpec.element,
            remainingTurns: 1,
            totalTurns: fumeChargeSpec.chargeTurns,
            interruptKinds: ['shield_break'],
            targetRow: fumeChargeSpec.targetRow,
            basePower: fumeChargeSpec.basePower,
            pierceShield: fumeChargeSpec.pierceShield,
            backlashDamageBp: fumeChargeSpec.backlashDamageBp,
            backlashWeakness: fumeChargeSpec.backlashWeakness,
            backlashVulnerable: fumeChargeSpec.backlashVulnerable,
          },
        },
      },
    });

    // Missing bossUid (boss removed/despawned): MUST NOT fall back to enemies[0] (`livingAdd`)!
    const missingUidPlan = decideBattleAction(
      mkDeadOrMissingBossState('boss_uid_not_in_enemies'),
      new BattleUiMirror(),
    );
    expect(missingUidPlan.simInput.type).toBe('attempt_pact');

    // Dead boss at index 1 (`[livingAdd, deadBoss]`): MUST NOT misidentify `livingAdd` as charging boss!
    const deadBossPlan = decideBattleAction(
      mkDeadOrMissingBossState(deadBoss.uid),
      new BattleUiMirror(),
    );
    expect(deadBossPlan.simInput.type).toBe('attempt_pact');

    // Case 4b: `bossState === undefined` on sparse `[null, lowPactBoss, backAdd]` (L2311).
    // `lowPactBoss` is killable by `basic_strike` (`slot 0`) with low pact chance (< 3800) while `backAdd`
    // keeps `preview.phase === 'battle'`. Because `isEffBossTarget` must identify the first non-null enemy
    // (`lowPactBoss` at index 1) rather than hardcoding `effTargetIdx === 0`, the bot MUST take the +400
    // guaranteed boss kill (`basic_strike`) instead of stalling with zero-damage setup (`uni_moss_dew`).
    const lowHpHero = mkUnit('bi_hero2', 'echo_eave', 'front', {
      hp: 70,
      maxHp: 150,
      spd: 99,
      skillIds: ['basic_strike', 'uni_moss_dew'],
    });
    const lowPactBoss = mkUnit('bi_sparse_boss', 'corrode_fume', 'front', {
      hp: 4,
      maxHp: 200,
      weakness: 0,
      hostility: 80,
    });
    const backAdd = mkUnit('bi_back_add', 'corrode_thorn', 'back', {
      hp: 70,
      maxHp: 70,
    });
    const sparseNoBossState: RunState = {
      ...base,
      floor: 3,
      phase: 'battle',
      codex: { ...base.codex, entries: {}, pactedSpeciesCount: 0 },
      party: { activeIndex: 0, maxSize: 3, members: [lowHpHero] },
      battle: {
        encounterId: 'enc_redteam_sparse_boss_no_state',
        isBoss: true,
        turn: 3,
        enemies: [null, lowPactBoss, backAdd] as unknown as CreatureInstance[],
        enemyIntents: [],
        pactTargetUid: lowPactBoss.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 80,
          chanceBp: 800,
          breakdown: { baseBp: 2000, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 1200 },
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
      },
    };
    const killPlan = decideBattleAction(sparseNoBossState, new BattleUiMirror());
    expect(killPlan.simInput).toEqual({ type: 'use_skill', skillIndex: 0, targetIndex: 1 });
  });
});
