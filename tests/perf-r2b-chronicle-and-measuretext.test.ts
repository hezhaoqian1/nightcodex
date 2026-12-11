import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import {
  BossStageDirector,
  drawBossEntranceWarning,
  drawBossHudBar,
  type BossStageHudView,
} from '../src/render/bossStage';
import { BattleVfxDirector } from '../src/render/vfx';
import type { MetaChronicleSummary } from '../src/save/chronicle';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import type { BattleEventView } from '../src/ui/viewModel';

// =============================================================================
// Instrumented Headless DOM Harness (tracks DOM writes & FocusOptions calls)
// =============================================================================

interface FocusCallRecord {
  readonly target: InstrumentedElement;
  readonly argCount: number;
  readonly options: FocusOptions | undefined;
}

interface InstrumentationStats {
  domWrites: number;
  readonly focusCalls: FocusCallRecord[];
}

interface ListenerRecord {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class InstrumentedClassList {
  private readonly tokens = new Set<string>();

  constructor(private readonly owner: InstrumentedElement) {}

  public syncFromString(raw: string): void {
    this.tokens.clear();
    for (const part of raw.split(/\s+/)) {
      if (part.length > 0) {
        this.tokens.add(part);
      }
    }
  }

  public add(...names: string[]): void {
    this.owner.recordWrite();
    for (const name of names) {
      if (name.length > 0) {
        this.tokens.add(name);
      }
    }
    this.owner.syncClassNameInternal([...this.tokens].join(' '));
  }

  public remove(...names: string[]): void {
    this.owner.recordWrite();
    for (const name of names) {
      this.tokens.delete(name);
    }
    this.owner.syncClassNameInternal([...this.tokens].join(' '));
  }

  public toggle(name: string, force?: boolean): boolean {
    this.owner.recordWrite();
    const shouldAdd = force !== undefined ? force : !this.tokens.has(name);
    if (shouldAdd) {
      this.tokens.add(name);
    } else {
      this.tokens.delete(name);
    }
    this.owner.syncClassNameInternal([...this.tokens].join(' '));
    return shouldAdd;
  }

  public contains(name: string): boolean {
    return this.tokens.has(name);
  }
}

class InstrumentedElement {
  public readonly tagName: string;
  public parentNode: InstrumentedElement | null = null;
  public readonly children: InstrumentedElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly listeners: ListenerRecord[] = [];
  public readonly classList: InstrumentedClassList;
  public readonly dataset: Record<string, string>;
  public readonly style: Record<string, string>;
  public id = '';
  public type = '';
  public rows = 0;
  public tabIndex = 0;
  public isConnected: boolean | undefined = true;
  public isContentEditable = false;
  public throwOnFocusOptions = false;
  public throwAlwaysOnFocus = false;
  public focusCount = 0;
  public blurCount = 0;
  private _hidden = false;
  private _disabled = false;
  private _readOnly = false;
  private _className = '';
  private _textContent = '';
  private _value = '';
  private _placeholder = '';

  constructor(
    tagName: string,
    private readonly env: InstrumentedDomEnv,
  ) {
    this.tagName = tagName.toUpperCase();
    this.classList = new InstrumentedClassList(this);
    const owner = this;
    this.dataset = new Proxy<Record<string, string>>(
      {},
      {
        set(target, prop, value) {
          if (typeof prop === 'string') {
            owner.recordWrite();
            target[prop] = String(value);
          }
          return true;
        },
      },
    );
    this.style = new Proxy<Record<string, string>>(
      {},
      {
        set(target, prop, value) {
          if (typeof prop === 'string') {
            owner.recordWrite();
            target[prop] = String(value);
          }
          return true;
        },
      },
    );
  }

  public recordWrite(): void {
    this.env.stats.domWrites += 1;
  }

  public syncClassNameInternal(next: string): void {
    this._className = next;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this.recordWrite();
    this._hidden = Boolean(val);
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public set disabled(val: boolean) {
    this.recordWrite();
    this._disabled = Boolean(val);
  }

  public get readOnly(): boolean {
    return this._readOnly;
  }

  public set readOnly(val: boolean) {
    this.recordWrite();
    this._readOnly = Boolean(val);
  }

  public get value(): string {
    return this._value;
  }

  public set value(val: string) {
    this.recordWrite();
    this._value = String(val);
  }

  public get placeholder(): string {
    return this._placeholder;
  }

  public set placeholder(val: string) {
    this.recordWrite();
    this._placeholder = String(val);
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this.recordWrite();
    this._className = val;
    this.classList.syncFromString(val);
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.recordWrite();
    this._textContent = val;
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
  }

  public setAttribute(name: string, value: string): void {
    this.recordWrite();
    this.attributes.set(name, String(value));
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.recordWrite();
    this.attributes.delete(name);
  }

  public appendChild<T extends InstrumentedElement>(child: T): T {
    this.recordWrite();
    if (child.parentNode && child.parentNode !== this) {
      child.parentNode.removeChild(child);
    }
    const existingIdx = this.children.indexOf(child);
    if (existingIdx >= 0) {
      this.children.splice(existingIdx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild<T extends InstrumentedElement>(child: T): T {
    this.recordWrite();
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  public replaceChildren(...nodes: InstrumentedElement[]): void {
    this.recordWrite();
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
    this._textContent = '';
    for (const node of nodes) {
      node.parentNode = this;
      this.children.push(node);
    }
  }

  public remove(): void {
    this.recordWrite();
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
    this.isConnected = false;
  }

  public contains(target: unknown): boolean {
    if (target === this) {
      return true;
    }
    for (const child of this.children) {
      if (child.contains(target)) {
        return true;
      }
    }
    return false;
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel === '[role="dialog"]') {
      return this.getAttribute('role') === 'dialog';
    }
    if (sel === '[hidden]') {
      return this._hidden;
    }
    if (sel.startsWith('.')) {
      return this.classList.contains(sel.slice(1));
    }
    return this.tagName === sel.toUpperCase();
  }

  public closest(selector: string): InstrumentedElement | null {
    let cur: InstrumentedElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): InstrumentedElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const found: InstrumentedElement[] = [];
    const walk = (node: InstrumentedElement): void => {
      for (const child of node.children) {
        if (parts.some((p) => child.matches(p))) {
          found.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    this.listeners.push({ type, listener, capture });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const idx = this.listeners.findIndex(
      (entry) =>
        entry.type === type && entry.listener === listener && entry.capture === capture,
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public focus(options?: FocusOptions): void {
    const argCount = arguments.length;
    this.env.stats.focusCalls.push({ target: this, argCount, options });
    if (this.throwAlwaysOnFocus) {
      throw new Error('unconditional focus failure');
    }
    if (this.throwOnFocusOptions && argCount > 0 && options !== undefined) {
      throw new TypeError('legacy focus() rejects options argument');
    }
    this.focusCount += 1;
    this.env.doc.activeElement = this;
  }

  public blur(): void {
    this.blurCount += 1;
    if (this.env.doc.activeElement === this) {
      this.env.doc.activeElement = this.env.doc.body;
    }
  }

  public select(): void {}

  public findByClass(token: string): InstrumentedElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public findAll(predicate: (el: InstrumentedElement) => boolean): InstrumentedElement[] {
    const out: InstrumentedElement[] = [];
    const visit = (node: InstrumentedElement): void => {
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
}

interface InstrumentedDomEnv {
  readonly host: InstrumentedElement;
  readonly body: InstrumentedElement;
  readonly documentElement: InstrumentedElement;
  readonly doc: {
    activeElement: unknown;
    readonly body: InstrumentedElement;
    readonly documentElement: InstrumentedElement;
    createElement(tag: string): InstrumentedElement;
  };
  readonly stats: InstrumentationStats;
  resetCounters(): void;
  dispatchWindowKeyDown(init: {
    readonly key: string;
    readonly code?: string;
    readonly shiftKey?: boolean;
    readonly target?: unknown;
  }): void;
  restore(): void;
}

const GLOBAL_KEYS = ['document', 'window', 'HTMLElement', 'HTMLButtonElement'] as const;

function installInstrumentedDom(): InstrumentedDomEnv {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const stats: InstrumentationStats = {
    domWrites: 0,
    focusCalls: [],
  };
  const windowListeners: ListenerRecord[] = [];

  const env = {
    stats,
    host: null as unknown as InstrumentedElement,
    body: null as unknown as InstrumentedElement,
    documentElement: null as unknown as InstrumentedElement,
    doc: null as unknown as InstrumentedDomEnv['doc'],
    resetCounters() {
      stats.domWrites = 0;
      stats.focusCalls.length = 0;
    },
    dispatchWindowKeyDown(init: {
      readonly key: string;
      readonly code?: string;
      readonly shiftKey?: boolean;
      readonly target?: unknown;
    }) {
      const event = {
        key: init.key,
        code: init.code ?? init.key,
        shiftKey: Boolean(init.shiftKey),
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        isComposing: false,
        defaultPrevented: false,
        target: init.target ?? env.doc.activeElement ?? env.body,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(event);
        }
      }
    },
    restore() {
      for (const key of GLOBAL_KEYS) {
        const desc = prevDescriptors.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  } as unknown as InstrumentedDomEnv & {
    host: InstrumentedElement;
    body: InstrumentedElement;
    documentElement: InstrumentedElement;
    doc: InstrumentedDomEnv['doc'];
  };

  env.documentElement = new InstrumentedElement('html', env);
  env.body = new InstrumentedElement('body', env);
  env.host = new InstrumentedElement('div', env);
  env.documentElement.appendChild(env.body);
  env.body.appendChild(env.host);

  env.doc = {
    activeElement: env.body,
    body: env.body,
    documentElement: env.documentElement,
    createElement(tag: string) {
      return new InstrumentedElement(tag, env);
    },
  };

  const fakeWin = {
    addEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      const idx = windowListeners.findIndex(
        (entry) =>
          entry.type === type && entry.listener === listener && entry.capture === Boolean(capture),
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  Object.defineProperty(globalThis, 'document', {
    value: env.doc,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: fakeWin,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: InstrumentedElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: InstrumentedElement,
    configurable: true,
    writable: true,
  });

  env.resetCounters();
  return env;
}

function makeChronicleSummary(overrides: Partial<MetaChronicleSummary> = {}): MetaChronicleSummary {
  return {
    totalRuns: 5,
    totalVictories: 3,
    winRateBp: 6000,
    bestFloor: 5,
    bestWinStreak: 2,
    currentBestStreak: 1,
    fastestVictoryTurns: 18,
    clearedDifficultyCount: 1,
    totalDifficultyCount: 3,
    difficulties: [
      {
        difficulty: 'standard',
        unlocked: true,
        cleared: true,
        runs: 4,
        victories: 3,
        winRateBp: 7500,
        currentStreak: 1,
        bestStreak: 2,
        bestFloor: 5,
        fastestVictoryTurns: 18,
      },
      {
        difficulty: 'ashen',
        unlocked: true,
        cleared: false,
        runs: 1,
        victories: 0,
        winRateBp: 0,
        currentStreak: 0,
        bestStreak: 0,
        bestFloor: 3,
        fastestVictoryTurns: null,
      },
      {
        difficulty: 'abyssal',
        unlocked: false,
        cleared: false,
        runs: 0,
        victories: 0,
        winRateBp: 0,
        currentStreak: 0,
        bestStreak: 0,
        bestFloor: 0,
        fastestVictoryTurns: null,
      },
    ],
    recentRuns: [
      {
        runNumber: 5,
        seed: 42,
        outcome: 'victory',
        difficulty: 'standard',
        maxFloor: 5,
        turns: 18,
        defeatedCount: 9,
        bondedCount: 2,
        partySpeciesIds: ['echo_eave', 'corrode_moss'],
        relicIds: [],
      },
    ],
    ...overrides,
  };
}

// =============================================================================
// Instrumented Canvas2D Harness (tracks measureText, ctx.font get/set, isolation)
// =============================================================================

interface MeasureTextCall {
  readonly text: string;
  readonly font: string;
}

interface TrackedCanvas2D {
  readonly ctx: CanvasRenderingContext2D;
  readonly measureCalls: MeasureTextCall[];
  readonly measuredWidths: Map<string, number>;
  fontGetCount: number;
  fontSetCount: number;
  setMeasureMode(mode: 'normal' | 'nan' | 'infinity' | 'negative' | 'throw'): void;
  setWidthScale(scale: number): void;
  resetCounts(): void;
}

function createTrackedCanvas2D(options?: {
  readonly omitMeasureText?: boolean;
  readonly widthScale?: number;
}): TrackedCanvas2D {
  const measureCalls: MeasureTextCall[] = [];
  const measuredWidths = new Map<string, number>();
  let currentFont = '700 14px sans-serif';
  let mode: 'normal' | 'nan' | 'infinity' | 'negative' | 'throw' = 'normal';
  let widthScale = options?.widthScale ?? 1;
  const fontStack: string[] = [];

  const tracker: TrackedCanvas2D = {
    ctx: null as unknown as CanvasRenderingContext2D,
    measureCalls,
    measuredWidths,
    fontGetCount: 0,
    fontSetCount: 0,
    setMeasureMode(next) {
      mode = next;
    },
    setWidthScale(next) {
      widthScale = next;
    },
    resetCounts() {
      measureCalls.length = 0;
      tracker.fontGetCount = 0;
      tracker.fontSetCount = 0;
    },
  };

  const noop = (): void => {};
  const grad = { addColorStop: noop };

  const raw: Record<string, unknown> = {
    get font(): string {
      tracker.fontGetCount += 1;
      return currentFont;
    },
    set font(v: string) {
      tracker.fontSetCount += 1;
      currentFont = v;
    },
    fillStyle: '#0E1422',
    strokeStyle: '#0E1422',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    lineWidth: 1,
    lineJoin: 'round',
    lineCap: 'round',
    miterLimit: 2,
    textAlign: 'left',
    textBaseline: 'middle',
    save() {
      fontStack.push(currentFont);
    },
    restore() {
      const prev = fontStack.pop();
      if (prev !== undefined) {
        currentFont = prev;
      }
    },
    translate: noop,
    scale: noop,
    rotate: noop,
    setTransform: noop,
    clearRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    fillText: noop,
    strokeText: noop,
    setLineDash: noop,
    drawImage: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
  };

  if (!options?.omitMeasureText) {
    raw.measureText = (text: string): { readonly width: number } => {
      measureCalls.push({ text, font: currentFont });
      if (mode === 'throw') {
        throw new Error('simulated measureText failure');
      }
      if (mode === 'nan') {
        return { width: Number.NaN };
      }
      if (mode === 'infinity') {
        return { width: Number.POSITIVE_INFINITY };
      }
      if (mode === 'negative') {
        return { width: -12 };
      }
      const pxMatch = /(\d+(?:\.\d+)?)px/.exec(currentFont);
      const px = pxMatch ? Number.parseFloat(pxMatch[1]!) : 14;
      let units = 0;
      for (let i = 0; i < text.length; i += 1) {
        units += text.charCodeAt(i) > 0x2e7f ? 1.0 : 0.6;
      }
      const width = Math.round(units * px * widthScale * 10) / 10;
      measuredWidths.set(`${currentFont}\0${text}`, width);
      return { width };
    };
  }

  (tracker as { ctx: CanvasRenderingContext2D }).ctx = raw as unknown as CanvasRenderingContext2D;
  return tracker;
}

function makeHitEvent(
  id: string,
  value: number | null,
  label = '',
  kind: 'hit' | 'crit' | 'boss_intro' = 'hit',
): BattleEventView {
  return {
    id,
    kind,
    sourceId: 'ally-1',
    targetId: 'foe-1',
    value,
    effectiveness: 'neutral',
    label,
  };
}

function makeBossHudView(overrides: Partial<BossStageHudView> = {}): BossStageHudView {
  return {
    archetypeId: 'f3_abyss',
    bossName: '渊蚀兽',
    bossTitle: '渊蚀守坛',
    clan: 'corrode',
    element: 'water',
    hp: 96,
    maxHp: 500,
    shield: 25,
    phase: 1,
    maxPhases: 2,
    phaseTitle: '渊潮凝盾',
    phaseThresholdsBp: [5000],
    weakness: 2,
    enrageStacks: 0,
    effectiveHostility: 15,
    intentSummary: null,
    charge: {
      ultimateId: 'abyss_deluge',
      ultimateName: '渊潮覆坛',
      element: 'water',
      remainingTurns: 1,
      interruptLabel: '打断：击破护盾',
      targetSummary: '全阵',
      estimatedPower: 26,
    },
    ...overrides,
  };
}

// =============================================================================
// Part 1: chronicleModal Focus Governance & Closed-State Zero-Write Regression
// =============================================================================

describe('R2-B Final Closure: chronicleModal Focus Governance & Zero-Write Closed Updates', () => {
  let activeEnv: InstrumentedDomEnv | null = null;

  afterEach(() => {
    activeEnv?.restore();
    activeEnv = null;
  });

  it('routes all 6 focus paths with { preventScroll: true } and short-circuits already-focused or disconnected targets', () => {
    activeEnv = installInstrumentedDom();
    const host = activeEnv.host as unknown as HTMLElement;
    const opener = activeEnv.doc.createElement('button');
    activeEnv.body.appendChild(opener);
    opener.focus();

    const modal = mountChronicleModal(host, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-AAAA' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
      onClose: vi.fn(),
    });

    const summary = makeChronicleSummary();
    const dialog = activeEnv.host.findByClass('nc-chronicle-card')!;
    const closeBtn = activeEnv.host.findByClass('nc-chronicle-close-btn')!;
    const backupInput = activeEnv.host.findByClass('nc-chronicle-backup-input')!;
    const exportBtn = activeEnv.host.findByClass('nc-chronicle-export-btn')!;
    const mergeBtn = activeEnv.host.findByClass('nc-chronicle-import-merge-btn')!;
    const replaceBtn = activeEnv.host.findByClass('nc-chronicle-import-replace-btn')!;

    // 1. open() -> focuses closeBtn with { preventScroll: true }
    activeEnv.resetCounters();
    modal.open(summary);
    expect(activeEnv.stats.focusCalls).toHaveLength(1);
    expect(activeEnv.stats.focusCalls[0]!.target).toBe(closeBtn);
    expect(activeEnv.stats.focusCalls[0]!.options).toEqual({ preventScroll: true });

    // 2. Shift+Tab wrap from first (closeBtn) -> focuses last (replaceBtn) with { preventScroll: true }
    activeEnv.resetCounters();
    activeEnv.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
    expect(activeEnv.stats.focusCalls).toHaveLength(1);
    expect(activeEnv.stats.focusCalls[0]!.target).toBe(replaceBtn);
    expect(activeEnv.stats.focusCalls[0]!.options).toEqual({ preventScroll: true });

    // 3. Tab wrap from last (replaceBtn) -> focuses first (closeBtn) with { preventScroll: true }
    activeEnv.resetCounters();
    activeEnv.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: false });
    expect(activeEnv.stats.focusCalls).toHaveLength(1);
    expect(activeEnv.stats.focusCalls[0]!.target).toBe(closeBtn);
    expect(activeEnv.stats.focusCalls[0]!.options).toEqual({ preventScroll: true });

    // 4. Escape inside backupInput -> blurs textarea & focuses closeBtn with { preventScroll: true }
    backupInput.focus();
    activeEnv.resetCounters();
    activeEnv.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape', target: backupInput });
    expect(backupInput.blurCount).toBe(1);
    expect(activeEnv.stats.focusCalls).toHaveLength(1);
    expect(activeEnv.stats.focusCalls[0]!.target).toBe(closeBtn);
    expect(activeEnv.stats.focusCalls[0]!.options).toEqual({ preventScroll: true });

    // 5. Tab when 0 focusables enabled -> focuses dialog with { preventScroll: true }, and 2nd Tab short-circuits
    closeBtn.disabled = true;
    backupInput.disabled = true;
    exportBtn.disabled = true;
    mergeBtn.disabled = true;
    replaceBtn.disabled = true;
    activeEnv.resetCounters();
    activeEnv.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(activeEnv.stats.focusCalls).toHaveLength(1);
    expect(activeEnv.stats.focusCalls[0]!.target).toBe(dialog);
    expect(activeEnv.stats.focusCalls[0]!.options).toEqual({ preventScroll: true });

    // Already focused on dialog -> short-circuit (0 extra focus calls)
    activeEnv.resetCounters();
    activeEnv.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(activeEnv.stats.focusCalls).toHaveLength(0);

    closeBtn.disabled = false;
    backupInput.disabled = false;
    exportBtn.disabled = false;
    mergeBtn.disabled = false;
    replaceBtn.disabled = false;

    // 6. close() -> restores opener with { preventScroll: true }
    activeEnv.resetCounters();
    modal.close();
    expect(activeEnv.stats.focusCalls).toHaveLength(1);
    expect(activeEnv.stats.focusCalls[0]!.target).toBe(opener);
    expect(activeEnv.stats.focusCalls[0]!.options).toEqual({ preventScroll: true });

    // 7. Disconnected opener is skipped on close (0 focus calls)
    opener.focus();
    modal.open(summary);
    opener.isConnected = false;
    activeEnv.resetCounters();
    modal.close();
    expect(activeEnv.stats.focusCalls).toHaveLength(0);

    modal.destroy();
  });

  it('supports non-HTMLElement focusable stubs, strict contains() fallback, missing blur, and legacy focus(options) fallback', () => {
    activeEnv = installInstrumentedDom();
    const host = activeEnv.host as unknown as HTMLElement;
    const origCreateElement = activeEnv.doc.createElement.bind(activeEnv.doc);

    // 1. Non-HTMLElement opener stub while global HTMLElement IS defined
    const nonHtmlCalls: Array<FocusOptions | undefined> = [];
    const nonHtmlOpener = {
      isConnected: true,
      parentNode: null as unknown,
      focus(options?: FocusOptions) {
        nonHtmlCalls.push(options);
        activeEnv!.doc.activeElement = nonHtmlOpener;
      },
    };
    expect(nonHtmlOpener instanceof HTMLElement).toBe(false);

    // Strict DOM-like contains() that throws TypeError for non-Node objects
    activeEnv.doc.createElement = (tag: string) => {
      const el = origCreateElement(tag);
      const origContains = el.contains.bind(el);
      el.contains = (target: unknown): boolean => {
        if (!(target instanceof InstrumentedElement)) {
          throw new TypeError("Failed to execute 'contains' on 'Node': parameter 1 is not of type 'Node'.");
        }
        return origContains(target);
      };
      return el;
    };

    const modal = mountChronicleModal(host, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-AAAA' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
      onClose: vi.fn(),
    });

    activeEnv.doc.activeElement = nonHtmlOpener;
    modal.open(makeChronicleSummary());
    modal.close();
    expect(nonHtmlCalls).toHaveLength(1);
    expect(nonHtmlCalls[0]).toEqual({ preventScroll: true });
    expect(activeEnv.doc.activeElement).toBe(nonHtmlOpener);

    // Non-Node activeElement on close/destroy must NOT throw with strict contains()
    const nonHtmlExternal = {
      isConnected: true,
      parentNode: null as unknown,
      focus: vi.fn(),
    };
    modal.open(makeChronicleSummary());
    activeEnv.doc.activeElement = nonHtmlExternal;
    expect(() => modal.close()).not.toThrow();
    expect(activeEnv.doc.activeElement).toBe(nonHtmlExternal);

    // Non-Node stub with parentNode pointing into modal backdrop -> parentNode fallback recognizes inside-modal
    const backdrop = activeEnv.host.findByClass('nc-chronicle-backdrop')!;
    const insideNonNodeStub = {
      isConnected: true,
      parentNode: backdrop,
      focus: vi.fn(),
    };
    nonHtmlCalls.length = 0;
    activeEnv.doc.activeElement = nonHtmlOpener;
    modal.open(makeChronicleSummary());
    activeEnv.doc.activeElement = insideNonNodeStub;
    expect(() => modal.close()).not.toThrow();
    expect(nonHtmlCalls).toHaveLength(1);
    expect(activeEnv.doc.activeElement).toBe(nonHtmlOpener);

    // 2. Legacy focus(options) throws -> falls back to 0-arg focus()
    const legacyOpener = origCreateElement('button');
    legacyOpener.throwOnFocusOptions = true;
    activeEnv.body.appendChild(legacyOpener);
    legacyOpener.focus();
    modal.open(makeChronicleSummary());
    activeEnv.resetCounters();
    expect(() => modal.close()).not.toThrow();
    expect(activeEnv.stats.focusCalls).toHaveLength(2);
    expect(activeEnv.stats.focusCalls[0]!.options).toEqual({ preventScroll: true });
    expect(activeEnv.stats.focusCalls[1]!.argCount).toBe(0);
    expect(activeEnv.doc.activeElement).toBe(legacyOpener);

    // 3. Unconditional focus() throw is swallowed safely
    const brokenOpener = origCreateElement('button');
    activeEnv.body.appendChild(brokenOpener);
    brokenOpener.focus();
    modal.open(makeChronicleSummary());
    brokenOpener.throwAlwaysOnFocus = true;
    expect(() => modal.close()).not.toThrow();

    // 4. Missing .blur on textarea does not throw on Escape
    const backupInput = activeEnv.host.findByClass('nc-chronicle-backup-input')!;
    const closeBtn = activeEnv.host.findByClass('nc-chronicle-close-btn')!;
    Object.defineProperty(backupInput, 'blur', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    modal.open(makeChronicleSummary());
    backupInput.focus();
    expect(() =>
      activeEnv!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape', target: backupInput }),
    ).not.toThrow();
    expect(activeEnv.doc.activeElement).toBe(closeBtn);

    modal.destroy();
    activeEnv.doc.createElement = origCreateElement;
  });

  it('never steals external focus on close/update(null)/destroy, never focuses document.body, and performs 0 DOM writes & 0 focus on closed update()', () => {
    activeEnv = installInstrumentedDom();
    const host = activeEnv.host as unknown as HTMLElement;
    const opener = activeEnv.doc.createElement('button');
    const outsideBtn = activeEnv.doc.createElement('button');
    activeEnv.body.appendChild(opener);
    activeEnv.body.appendChild(outsideBtn);

    const summary = makeChronicleSummary();
    const modal = mountChronicleModal(host, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-AAAA' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
      onClose: vi.fn(),
    });

    // 1. Closed-state repeated update(null), update(summary), and preview flips -> 0 DOM writes & 0 focus calls
    activeEnv.resetCounters();
    modal.update(null);
    modal.update(null);
    modal.update(summary);
    modal.update(summary, { isPreview: true });
    modal.update(summary, { isPreview: false });
    modal.update(null);
    expect(activeEnv.stats.domWrites).toBe(0);
    expect(activeEnv.stats.focusCalls).toHaveLength(0);

    // 2. Never falls back to document.body.focus() or document.documentElement.focus()
    activeEnv.doc.activeElement = activeEnv.body;
    modal.open(summary);
    activeEnv.resetCounters();
    modal.close();
    expect(activeEnv.stats.focusCalls).toHaveLength(0);

    activeEnv.doc.activeElement = activeEnv.documentElement;
    modal.open(summary);
    activeEnv.resetCounters();
    modal.close();
    expect(activeEnv.stats.focusCalls).toHaveLength(0);

    // 3. External focus is NOT stolen on close(), update(null), or live open() re-render
    opener.focus();
    modal.open(summary);
    outsideBtn.focus();
    activeEnv.resetCounters();
    modal.open({ ...summary, totalRuns: 6 });
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.doc.activeElement).toBe(outsideBtn);

    activeEnv.resetCounters();
    modal.close();
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.doc.activeElement).toBe(outsideBtn);

    opener.focus();
    modal.open(summary);
    outsideBtn.focus();
    activeEnv.resetCounters();
    modal.update(null);
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.doc.activeElement).toBe(outsideBtn);

    // 4. Open-state destroy() with external focus does NOT steal focus
    opener.focus();
    modal.open(summary);
    outsideBtn.focus();
    activeEnv.resetCounters();
    modal.destroy();
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.doc.activeElement).toBe(outsideBtn);

    // 5. Closed-state destroy() issues 0 focus calls & preserves outside focus
    const modal2 = mountChronicleModal(host, { onClose: vi.fn() });
    opener.focus();
    modal2.open(summary);
    modal2.close();
    outsideBtn.focus();
    activeEnv.resetCounters();
    modal2.destroy();
    expect(activeEnv.stats.focusCalls).toHaveLength(0);
    expect(activeEnv.doc.activeElement).toBe(outsideBtn);

    // 6. Open-state destroy() with internal focus restores opener with { preventScroll: true }
    const modal3 = mountChronicleModal(host, { onClose: vi.fn() });
    opener.focus();
    modal3.open(summary);
    activeEnv.resetCounters();
    modal3.destroy();
    expect(activeEnv.stats.focusCalls).toHaveLength(1);
    expect(activeEnv.stats.focusCalls[0]!.target).toBe(opener);
    expect(activeEnv.stats.focusCalls[0]!.options).toEqual({ preventScroll: true });
  });

  it('[Audit-D3] survives globalThis.document === null across open(), close(), Tab/Escape keydown, and destroy()', () => {
    activeEnv = installInstrumentedDom();
    const host = activeEnv.host as unknown as HTMLElement;
    const summary = makeChronicleSummary();
    const modal = mountChronicleModal(host, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-AAAA' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
      onClose: vi.fn(),
    });
    modal.open(summary);

    const prevDoc = globalThis.document;
    Object.defineProperty(globalThis, 'document', {
      value: null,
      configurable: true,
      writable: true,
    });
    try {
      expect(() => activeEnv!.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' })).not.toThrow();
      expect(() =>
        activeEnv!.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' }),
      ).not.toThrow();
      expect(() => modal.open(summary)).not.toThrow();
      expect(() => modal.close()).not.toThrow();
      expect(() => modal.open(summary)).not.toThrow();
      expect(() => modal.destroy()).not.toThrow();
    } finally {
      Object.defineProperty(globalThis, 'document', {
        value: prevDoc,
        configurable: true,
        writable: true,
      });
    }
  });
});

// =============================================================================
// Part 2: src/render/vfx.ts Bounded LRU measureText Width Cache
// =============================================================================

describe('R2-B MeasureText Cache: src/render/vfx.ts', () => {
  it('hits measureText exactly once for repeated font+text across frames, respawned callouts, and boss_intro without reading ctx.font getter', () => {
    const director = new BattleVfxDirector();
    const tracked = createTrackedCanvas2D();

    // Frame 1..5 of first callout ("42")
    director.trigger(makeHitEvent('hit-1', 42));
    director.update(0.05);
    director.draw(tracked.ctx, 1280, 720);
    expect(tracked.measureCalls).toHaveLength(1);
    expect(tracked.measureCalls[0]!.text).toBe('42');
    expect(tracked.fontGetCount).toBe(0);

    for (let i = 0; i < 4; i += 1) {
      director.update(0.03);
      director.draw(tracked.ctx, 1280, 720);
    }
    expect(tracked.measureCalls).toHaveLength(1);
    expect(tracked.fontGetCount).toBe(0);

    // Clear and respawn brand-new callouts with identical font+text -> MUST hit per-ctx cache (0 new measureText calls)
    for (let n = 2; n <= 6; n += 1) {
      director.clear();
      director.trigger(makeHitEvent(`hit-${n}`, 42));
      director.update(0.05);
      director.draw(tracked.ctx, 1280, 720);
    }
    expect(tracked.measureCalls).toHaveLength(1);
    expect(tracked.fontGetCount).toBe(0);

    // Boss intro seal badge ('镇庭首领') across separate boss_intro triggers -> measured once total
    director.clear();
    director.trigger(makeHitEvent('boss-1', null, '渊蚀守坛', 'boss_intro'));
    director.update(0.45);
    director.draw(tracked.ctx, 1280, 720);
    const badgeCallsAfterFirst = tracked.measureCalls.filter((c) => c.text === '镇庭首领');
    expect(badgeCallsAfterFirst).toHaveLength(1);

    director.clear();
    director.trigger(makeHitEvent('boss-2', null, '古窑残主', 'boss_intro'));
    director.update(0.45);
    director.draw(tracked.ctx, 1280, 720);
    const badgeCallsAfterSecond = tracked.measureCalls.filter((c) => c.text === '镇庭首领');
    expect(badgeCallsAfterSecond).toHaveLength(1);
    expect(tracked.fontGetCount).toBe(0);
  });

  it('strictly isolates cache entries across different fonts and across different ctx instances', () => {
    const director = new BattleVfxDirector();
    const c1 = createTrackedCanvas2D({ widthScale: 1 });
    const c2 = createTrackedCanvas2D({ widthScale: 1.5 });

    // Same text '暴击' rendered with 20px hit font vs 30px crit font on c1 -> 2 distinct measurements
    director.trigger(makeHitEvent('font-hit', null, '暴击', 'hit'));
    director.update(0.05);
    director.draw(c1.ctx, 1280, 720);
    expect(c1.measureCalls).toHaveLength(1);
    const hitFont = c1.measureCalls[0]!.font;

    director.clear();
    director.trigger(makeHitEvent('font-crit', null, '', 'crit'));
    director.update(0.05);
    director.draw(c1.ctx, 1280, 720);
    expect(c1.measureCalls).toHaveLength(2);
    const critFont = c1.measureCalls[1]!.font;
    expect(critFont).not.toBe(hitFont);
    expect(c1.measureCalls[0]!.text).toBe('暴击');
    expect(c1.measureCalls[1]!.text).toBe('暴击');

    // Re-trigger both on c1 -> 0 additional calls (both fonts remain cached independently)
    director.clear();
    director.trigger(makeHitEvent('font-hit-2', null, '暴击', 'hit'));
    director.update(0.05);
    director.draw(c1.ctx, 1280, 720);
    director.clear();
    director.trigger(makeHitEvent('font-crit-2', null, '', 'crit'));
    director.update(0.05);
    director.draw(c1.ctx, 1280, 720);
    expect(c1.measureCalls).toHaveLength(2);

    // Same text & font on distinct context c2 -> isolated WeakMap entry, measures once on c2
    director.clear();
    director.trigger(makeHitEvent('ctx2-hit', null, '暴击', 'hit'));
    director.update(0.05);
    director.draw(c2.ctx, 1280, 720);
    expect(c2.measureCalls).toHaveLength(1);
    expect(c1.measureCalls).toHaveLength(2);
  });

  it('evicts bounded LRU entries past 256 cap without leaking unbounded cache entries', () => {
    const director = new BattleVfxDirector();
    const tracked = createTrackedCanvas2D();

    // Fill cache to exact capacity 256 with unique texts "-1" .. "-256"
    for (let i = 1; i <= 256; i += 1) {
      director.clear();
      director.trigger(makeHitEvent(`cap-${i}`, i));
      director.update(0.05);
      director.draw(tracked.ctx, 1280, 720);
    }
    expect(tracked.measureCalls).toHaveLength(256);

    // Touch "-1" to promote it to MRU -> cache HIT (0 new calls)
    director.clear();
    director.trigger(makeHitEvent('touch-1', 1));
    director.update(0.05);
    director.draw(tracked.ctx, 1280, 720);
    expect(tracked.measureCalls).toHaveLength(256);

    // Insert 257th unique text "-257" -> must evict LRU ("-2"), keeping "-1" hot
    director.clear();
    director.trigger(makeHitEvent('cap-257', 257));
    director.update(0.05);
    director.draw(tracked.ctx, 1280, 720);
    expect(tracked.measureCalls).toHaveLength(257);

    // "-1" stays cached (LRU preserved it) -> 0 new calls
    director.clear();
    director.trigger(makeHitEvent('recheck-1', 1));
    director.update(0.05);
    director.draw(tracked.ctx, 1280, 720);
    expect(tracked.measureCalls).toHaveLength(257);

    // "-2" was evicted by cap 256 -> re-measured (+1 call)
    director.clear();
    director.trigger(makeHitEvent('recheck-2', 2));
    director.update(0.05);
    director.draw(tracked.ctx, 1280, 720);
    expect(tracked.measureCalls).toHaveLength(258);
  });

  it('handles missing measureText without crashing and never caches non-finite/negative/throwing measurements', () => {
    const director = new BattleVfxDirector();

    // 1. Missing measureText completely
    const noMeasure = createTrackedCanvas2D({ omitMeasureText: true });
    director.trigger(makeHitEvent('no-mt-1', 77));
    director.trigger(makeHitEvent('no-mt-boss', null, '渊蚀守坛', 'boss_intro'));
    director.update(0.2);
    expect(() => director.draw(noMeasure.ctx, 1280, 720)).not.toThrow();

    // 2. Non-finite / negative / throwing measureText returns must NOT be cached
    const flaky = createTrackedCanvas2D();
    for (const badMode of ['nan', 'infinity', 'negative', 'throw'] as const) {
      flaky.setMeasureMode(badMode);
      director.clear();
      director.trigger(makeHitEvent(`bad-${badMode}`, 88));
      director.update(0.05);
      expect(() => director.draw(flaky.ctx, 1280, 720)).not.toThrow();
    }
    expect(flaky.measureCalls).toHaveLength(4);

    // Once measureText recovers, it must re-measure & cache valid width, then hit cache next call
    flaky.setMeasureMode('normal');
    director.clear();
    director.trigger(makeHitEvent('recover-1', 88));
    director.update(0.05);
    director.draw(flaky.ctx, 1280, 720);
    expect(flaky.measureCalls).toHaveLength(5);

    director.clear();
    director.trigger(makeHitEvent('recover-2', 88));
    director.update(0.05);
    director.draw(flaky.ctx, 1280, 720);
    expect(flaky.measureCalls).toHaveLength(5);
  });
});

// =============================================================================
// Part 3: src/render/bossStage.ts Bounded LRU measureText Width Cache
// =============================================================================

describe('R2-B MeasureText Cache: src/render/bossStage.ts', () => {
  it('measures each (font, text) once on frame 1, zero times on steady-state frames, skips redundant ctx.font writes on hits, and never reads ctx.font getter', () => {
    const tracked = createTrackedCanvas2D();
    const view = makeBossHudView();

    drawBossHudBar(tracked.ctx, view, 0.2, false, 1280);
    const frame1MeasureCount = tracked.measureCalls.length;
    const frame1FontSets = tracked.fontSetCount;
    expect(frame1MeasureCount).toBeGreaterThan(0);
    expect(tracked.fontGetCount).toBe(0);

    // Consecutive frames: 0 measureText calls, 0 ctx.font getter reads, strictly fewer ctx.font setter writes
    tracked.resetCounts();
    drawBossHudBar(tracked.ctx, view, 0.216, false, 1280);
    const frame2FontSets = tracked.fontSetCount;
    expect(tracked.measureCalls).toHaveLength(0);
    expect(tracked.fontGetCount).toBe(0);
    expect(frame2FontSets).toBeLessThan(frame1FontSets);

    for (let f = 3; f <= 8; f += 1) {
      drawBossHudBar(tracked.ctx, view, 0.2 + f * 0.016, false, 1280);
    }
    expect(tracked.measureCalls).toHaveLength(0);
    expect(tracked.fontGetCount).toBe(0);

    // BossStageDirector overlay ceremonies across frames also hit cache after frame 1
    const director = new BossStageDirector();
    const overlayCanvas = createTrackedCanvas2D();
    director.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '浊渊唤潮',
      detailTag: '护盾重置 · 蓄力加速',
    });
    director.update(60);
    director.drawOverlay(overlayCanvas.ctx, 1280, 720);
    const overlayFrame1 = overlayCanvas.measureCalls.length;
    expect(overlayFrame1).toBeGreaterThan(0);
    expect(overlayCanvas.fontGetCount).toBe(0);

    for (let f = 0; f < 5; f += 1) {
      director.update(16);
      director.drawOverlay(overlayCanvas.ctx, 1280, 720);
    }
    expect(overlayCanvas.measureCalls).toHaveLength(overlayFrame1);
    expect(overlayCanvas.fontGetCount).toBe(0);
    director.reset();
  });

  it('strictly isolates cache entries across different fonts and different ctx instances', () => {
    const c1 = createTrackedCanvas2D();
    const c2 = createTrackedCanvas2D();
    const director = new BossStageDirector();

    // Same text '浊渊唤潮' in FONT_SANS_12_M (HUD phaseTitle) vs FONT_SERIF_24 (phase card) on c1
    const view = makeBossHudView({ phaseTitle: '浊渊唤潮' });
    drawBossHudBar(c1.ctx, view, 0.1, false, 1280);
    const hudPhaseCalls = c1.measureCalls.filter((c) => c.text === '浊渊唤潮');
    expect(hudPhaseCalls).toHaveLength(1);

    director.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: 'Ⅱ · 浊渊唤潮',
      detailTag: '浊渊唤潮',
    });
    director.update(100);
    director.drawOverlay(c1.ctx, 1280, 720);
    // Detail tag uses FONT_SANS_13_B while HUD used FONT_SANS_12_M -> distinct fonts measured separately
    const allPhaseTextCalls = c1.measureCalls.filter((c) => c.text === '浊渊唤潮');
    expect(allPhaseTextCalls).toHaveLength(2);
    expect(allPhaseTextCalls[0]!.font).not.toBe(allPhaseTextCalls[1]!.font);

    // Distinct context c2 measures independently (WeakMap isolation)
    drawBossHudBar(c2.ctx, view, 0.1, false, 1280);
    expect(c2.measureCalls.filter((c) => c.text === '浊渊唤潮')).toHaveLength(1);
    director.reset();
  });

  it('uses bounded 256-entry true LRU cache: hot labels survive >260 transient HP changes while cold HP entries evict', () => {
    const tracked = createTrackedCanvas2D();
    const baseView = makeBossHudView({ maxHp: 500, shield: 0, weakness: 0, charge: null });

    // Stream 270 distinct HP strings while keeping boss name & counter tag accessed every frame
    for (let hp = 1; hp <= 270; hp += 1) {
      drawBossHudBar(tracked.ctx, { ...baseView, hp }, 0.1, true, 1280);
    }

    // Hot static labels must NEVER be evicted across 270 frames (true LRU + 256 cap!)
    const bossNameCalls = tracked.measureCalls.filter((c) => c.text === '渊蚀守坛 · 渊蚀兽');
    const counterCalls = tracked.measureCalls.filter((c) => c.text === '惧土');
    expect(bossNameCalls).toHaveLength(1);
    expect(counterCalls).toHaveLength(1);

    // Cold HP string '气血 1/500' was pushed past 256 capacity -> must be evicted & re-measured once
    const hp1CallsBefore = tracked.measureCalls.filter((c) => c.text === '气血 1/500').length;
    expect(hp1CallsBefore).toBe(1);
    drawBossHudBar(tracked.ctx, { ...baseView, hp: 1 }, 0.1, true, 1280);
    const hp1CallsAfter = tracked.measureCalls.filter((c) => c.text === '气血 1/500').length;
    expect(hp1CallsAfter).toBe(2);

    // Recent HP string '气血 270/500' stays cached -> 0 new calls
    const hp270Before = tracked.measureCalls.filter((c) => c.text === '气血 270/500').length;
    drawBossHudBar(tracked.ctx, { ...baseView, hp: 270 }, 0.1, true, 1280);
    const hp270After = tracked.measureCalls.filter((c) => c.text === '气血 270/500').length;
    expect(hp270After).toBe(hp270Before);
  });

  it('handles missing measureText safely and never caches non-finite, negative, or throwing measureText results', () => {
    const view = makeBossHudView();

    // 1. Missing measureText across drawBossHudBar, drawBossEntranceWarning, and BossStageDirector
    const noMeasure = createTrackedCanvas2D({ omitMeasureText: true });
    const director = new BossStageDirector();
    director.triggerPhaseChange({
      fromPhase: 1,
      toPhase: 2,
      phaseTitle: '浊渊唤潮',
      detailTag: '护盾重置',
    });
    director.update(100);
    expect(() => drawBossHudBar(noMeasure.ctx, view, 0.2, false, 1280)).not.toThrow();
    expect(() => drawBossEntranceWarning(noMeasure.ctx, 'f3_abyss', 0.2, false, 1280, 720)).not.toThrow();
    expect(() => director.drawOverlay(noMeasure.ctx, 1280, 720)).not.toThrow();
    director.reset();

    // 2. Non-finite / negative / throwing measureText results must NOT poison cache
    const flaky = createTrackedCanvas2D();
    const simpleView = makeBossHudView({ charge: null, shield: 0, weakness: 0 });
    for (const badMode of ['nan', 'infinity', 'negative', 'throw'] as const) {
      flaky.setMeasureMode(badMode);
      expect(() => drawBossHudBar(flaky.ctx, simpleView, 0.2, true, 1280)).not.toThrow();
    }
    const callsDuringBadModes = flaky.measureCalls.length;
    expect(callsDuringBadModes).toBeGreaterThan(0);

    // Once measureText recovers, Frame N MUST re-measure (proving fallback was NOT cached), then Frame N+1 hits cache
    flaky.setMeasureMode('normal');
    drawBossHudBar(flaky.ctx, simpleView, 0.2, true, 1280);
    const callsAfterRecovery = flaky.measureCalls.length;
    expect(callsAfterRecovery).toBeGreaterThan(callsDuringBadModes);

    drawBossHudBar(flaky.ctx, simpleView, 0.3, true, 1280);
    expect(flaky.measureCalls.length).toBe(callsAfterRecovery);
  });
});

// =============================================================================
// Part 4: Static Redlines & Centralization Audit
// =============================================================================

describe('R2-B Static Hygiene & Focus Centralization Scan', () => {
  it('enforces focus centralization in chronicleModal.ts and strict hygiene redlines across all owned files', () => {
    const ownedFiles = [
      'src/ui/chronicleModal.ts',
      'src/render/vfx.ts',
      'src/render/bossStage.ts',
      'tests/perf-r2b-chronicle-and-measuretext.test.ts',
    ] as const;

    const explicitAnyRegex = new RegExp(
      [':\\s*an', 'y\\b|\\bas\\s+an', 'y\\b|<an', 'y>'].join(''),
    );
    const suppressionsRegex = new RegExp(
      [
        ['@ts', '-ignore'].join(''),
        ['@ts', '-expect-error'].join(''),
        ['eslint', '-disable'].join(''),
      ].join('|'),
    );
    const blurToken = ['shadow', 'Blur'].join('');
    const pureHexRegex = new RegExp(['#(?:f', 'ff(?:f', 'ff)?|0', '00(?:0', '00)?)\\b'].join(''), 'i');
    const mathRandomToken = ['Math', '.random'].join('');

    for (const relPath of ownedFiles) {
      const src = readFileSync(resolve(process.cwd(), relPath), 'utf8');
      const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(src, `${relPath} zero explicit any`).not.toMatch(explicitAnyRegex);
      expect(src, `${relPath} zero lint/ts suppression`).not.toMatch(suppressionsRegex);
      expect(src, `${relPath} zero shadow blur`).not.toContain(blurToken);
      expect(codeOnly, `${relPath} zero pure hex`).not.toMatch(pureHexRegex);
      expect(src, `${relPath} zero non-deterministic rng`).not.toContain(mathRandomToken);
      expect(findForbiddenTerm(src), `${relPath} zero forbidden term`).toBeNull();
    }

    // chronicleModal.ts strict focus centralization check
    const chronicleSrc = readFileSync(resolve(process.cwd(), 'src/ui/chronicleModal.ts'), 'utf8');
    expect(chronicleSrc).toContain('preventScroll: true');
    const focusMatches = chronicleSrc.match(/\.focus(?:\?\.)?\(/g) ?? [];
    expect(focusMatches, 'all .focus( calls must reside inside focusElementSafely').toHaveLength(2);
    // Zero bare .blur( (must be .blur?.() if present)
    expect(chronicleSrc.match(/\.blur\(/g) ?? []).toHaveLength(0);
    // All .contains( calls must reside inside isNodeInside (at most 1 guarded root.contains)
    const containsMatches = chronicleSrc.match(/\.contains\(/g) ?? [];
    expect(containsMatches.length).toBeLessThanOrEqual(1);
    expect(chronicleSrc).toContain('function focusElementSafely(');
    expect(chronicleSrc).toContain('function isNodeInside(');
    expect(chronicleSrc).toContain('function isDocumentRootElement(');
    expect(chronicleSrc).toContain('function isFocusableLike(');
  });
});
