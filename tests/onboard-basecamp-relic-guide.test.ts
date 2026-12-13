/**
 * W4 Verification Suite: BaseCamp Unlocked Starting-Relic Readiness Guide
 *
 * Covers:
 * 1. Run 1 & Run 2 return with unlocked unequipped Starting Relic (pure resolver + live `buildLiveBaseCampView`).
 * 2. Equip / unequip transitions & 0-DOM-write idempotency in `mountBaseCampOverlay`.
 * 3. Strict priority ordering (`runsAttempted > 2` / preview -> `hasJustUnlockedStarter` -> unequipped starting relic -> standard readiness).
 * 4. Boundary resilience (sparse arrays, blank/non-string/overlong/prototype names, inherited prototype props,
 *    malformed `selectedStartingRelicId` pointing to locked/nonexistent relics) & copy hygiene redlines.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm, RELICS_BY_ID, SANCTUARY_UNLOCK_RULES } from '../src/data/index';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/storage';
import {
  mountBaseCampOverlay,
  resolveBaseCampOnboardingGuide,
  resolveVisibleSelectedStarterIds,
} from '../src/ui/baseCampOverlay';
import {
  buildBaseCampView,
  buildLiveBaseCampView,
  createPreviewBaseCampView,
  type BaseCampLastRunView,
  type BaseCampRelicOptionView,
  type BaseCampStarterOptionView,
  type BaseCampView,
} from '../src/ui/baseCampView';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const LEAK_TOKEN_RE = /\b(?:undefined|NaN|null|__proto__|constructor|prototype|toString|valueOf)\b/i;
const MISLEADING_FREE_RELIC_RE = /(?:免费|无代价|零代价|白拿|白送|助力\s*2[–-]3\s*层续航)/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} contains forbidden term`).toBeNull();
  expect(text, `${label} contains modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label} contains false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label} contains misleading free-relic claim`).not.toMatch(MISLEADING_FREE_RELIC_RE);
  expect(text, `${label} contains English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label} contains Western star ★`).not.toContain('★');
  expect(text, `${label} leaks runtime/prototype token`).not.toMatch(LEAK_TOKEN_RE);
  expect(text.length, `${label} should stay concise single-line friendly`).toBeLessThanOrEqual(76);
}

// =============================================================================
// Minimal Headless DOM Harness (tracks DOM write counts & listeners)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

function createNoopCanvasCtx(): CanvasRenderingContext2D {
  const noop = (): void => {};
  return new Proxy(
    {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    },
    {
      get(target, prop) {
        if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
          return () => ({ addColorStop: noop });
        }
        if (prop === 'measureText') {
          return (text: string) => ({ width: text.length * 7 });
        }
        return noop;
      },
      set(target, prop, value) {
        (target as Record<PropertyKey, unknown>)[prop] = value;
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string>;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public writeCount = 0;
  public readonly writeOps: string[] = [];
  private readonly _styleStore: Record<string, string> = {};
  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _title = '';
  private _textContent = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) {
        if (token) this.classList.toggle(token, true);
      }
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) {
        if (token) this.classList.toggle(token, false);
      }
    },
    contains: (token: string): boolean =>
      this._className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this._className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) tokens.push(token);
      if (!want && has) tokens.splice(tokens.indexOf(token), 1);
      this.className = tokens.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.style = new Proxy(this._styleStore, {
      set: (target, prop, value): boolean => {
        const key = String(prop);
        const strVal = String(value);
        this.writeCount += 1;
        this.writeOps.push(`style.${key}=${strVal}`);
        target[key] = strVal;
        return true;
      },
      get: (target, prop): unknown => target[String(prop)],
    });
    if (this.tagName === 'CANVAS') {
      this.width = 300;
      this.height = 150;
    }
  }

  public resetWritesRecursive(): void {
    this.writeCount = 0;
    this.writeOps.length = 0;
    for (const child of this.children) {
      child.resetWritesRecursive();
    }
  }

  public totalWritesRecursive(): number {
    let total = this.writeCount;
    for (const child of this.children) {
      total += child.totalWritesRecursive();
    }
    return total;
  }

  public get className(): string {
    return this._className;
  }

  public set className(value: string) {
    this.writeCount += 1;
    this.writeOps.push(`className=${value}`);
    this._className = value;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(value: boolean) {
    this.writeCount += 1;
    this.writeOps.push(`hidden=${value}`);
    this._hidden = Boolean(value);
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public set disabled(value: boolean) {
    this.writeCount += 1;
    this.writeOps.push(`disabled=${value}`);
    this._disabled = Boolean(value);
  }

  public get title(): string {
    return this._title;
  }

  public set title(value: string) {
    this.writeCount += 1;
    this.writeOps.push(`title=${value}`);
    this._title = value;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this.writeCount += 1;
    this.writeOps.push(`textContent=${value}`);
    this._textContent = value;
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const child of [...this.children]) {
      this.removeChild(child);
    }
    this._textContent = '';
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.writeCount += 1;
    this.writeOps.push(`attr:${name}=${value}`);
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean; passive?: boolean },
  ): void {
    const capture =
      typeof options === 'object' && options !== null ? Boolean(options.capture) : Boolean(options);
    this.listeners.push({ type, listener, capture });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean; passive?: boolean },
  ): void {
    const capture =
      typeof options === 'object' && options !== null ? Boolean(options.capture) : Boolean(options);
    const idx = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public click(): void {
    if (this.tagName === 'BUTTON' && this.disabled) return;
    const event = {
      type: 'click',
      target: this as FakeElement,
      currentTarget: this as FakeElement,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === 'click') {
          event.currentTarget = cur;
          entry.listener(event);
        }
      }
      cur = cur.parentNode;
    }
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return this.tagName === sel.toUpperCase();
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const found: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (parts.some((p) => child.matches(p))) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (pred(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    return this.tagName === 'CANVAS' && kind === '2d' ? createNoopCanvasCtx() : null;
  }
}

interface InstalledEnv {
  readonly container: FakeElement;
  readonly windowListeners: ListenerEntry[];
  readonly createdCanvases: FakeElement[];
  readonly restore: () => void;
}

const DOM_KEYS = [
  'document',
  'window',
  'HTMLElement',
  'HTMLButtonElement',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeEnv: InstalledEnv | null = null;

function installFakeDom(): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const container = new FakeElement('div');
  activeHost = container;
  const createdCanvases: FakeElement[] = [];
  const windowListeners: ListenerEntry[] = [];
  let nextRafId = 1;
  const rafs = new Map<number, FrameRequestCallback>();

  const rafStub = (cb: FrameRequestCallback): number => {
    const id = nextRafId++;
    rafs.set(id, cb);
    return id;
  };
  const cancelRafStub = (id: number): void => {
    rafs.delete(id);
  };

  const fakeDoc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      const el = new FakeElement(tag);
      if (el.tagName === 'CANVAS') createdCanvases.push(el);
      return el;
    },
  };
  activeDoc = fakeDoc;

  const fakeWin = {
    devicePixelRatio: 1,
    requestAnimationFrame: rafStub,
    cancelAnimationFrame: cancelRafStub,
    addEventListener(type: string, listener: (event: unknown) => void, capture?: boolean) {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture?: boolean) {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', { value: rafStub, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { value: cancelRafStub, configurable: true, writable: true });

  return {
    container,
    windowListeners,
    createdCanvases,
    restore() {
      activeHost = null;
      activeDoc = null;
      rafs.clear();
      for (const [key, desc] of saved.entries()) {
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  if (activeEnv !== null) {
    activeEnv.restore();
    activeEnv = null;
  }
});

// =============================================================================
// Fixture Helpers
// =============================================================================

function makeRelicOption(overrides: Partial<BaseCampRelicOptionView> & { readonly id: string }): BaseCampRelicOptionView {
  return {
    id: overrides.id,
    name: overrides.name ?? '夜巡竹灯',
    upside: overrides.upside ?? '探索视野 +1、撤退敌意增幅减半',
    downside: overrides.downside ?? '入战初始敌意 +5',
    unlocked: overrides.unlocked ?? true,
    selected: overrides.selected ?? false,
    conditionLabel: overrides.conditionLabel ?? '兽谱累计入谱 6 种夜兽',
    progressLabel: overrides.progressLabel ?? null,
  };
}

function makeRelicView(overrides: {
  readonly runsAttempted: number;
  readonly startingRelicOptions?: readonly BaseCampRelicOptionView[];
  readonly selectedStartingRelicId?: string | null;
  readonly boundSpeciesIds?: readonly string[];
  readonly selectedStarterIds?: readonly string[];
  readonly lastRun?: BaseCampLastRunView | null;
}): BaseCampView {
  const entries: Record<string, MetaProgress['codex']['entries'][string]> = {};
  for (const id of overrides.boundSpeciesIds ?? ['seal_stele']) {
    entries[id] = {
      speciesId: id,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  const boundCount = Object.keys(entries).length;
  const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
  const meta: MetaProgress = {
    ...baseMeta,
    runsAttempted: overrides.runsAttempted,
    bestFloor: overrides.runsAttempted > 0 ? 2 : 0,
    unlockedStarterIds: Array.from(
      new Set([...(baseMeta.unlockedStarterIds ?? []), ...(overrides.boundSpeciesIds ?? ['seal_stele'])]),
    ),
    codex: {
      entries,
      pactedSpeciesCount: boundCount,
      totalSpeciesCount: CONTENT_PACK.species.length,
      globalBonusBp: Math.floor((boundCount * 1000) / CONTENT_PACK.species.length),
    },
  };
  return buildBaseCampView({
    content: CONTENT_PACK,
    meta,
    selectedStarterIds: overrides.selectedStarterIds ?? ['echo_eave', 'corrode_moss', 'ember_candle'],
    startingRelicOptions: overrides.startingRelicOptions,
    selectedStartingRelicId: overrides.selectedStartingRelicId ?? null,
    lastRun: overrides.lastRun ?? null,
  });
}

function makeLiveMetaWithBoundCount(
  runsAttempted: number,
  boundCount: number,
  selectedStartingRelicId: string | null = null,
): MetaProgress {
  const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
  const speciesSlice = CONTENT_PACK.species.slice(0, boundCount);
  const entries: Record<string, MetaProgress['codex']['entries'][string]> = {};
  for (const sp of speciesSlice) {
    entries[sp.id] = {
      speciesId: sp.id,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  return {
    ...baseMeta,
    runsAttempted,
    bestFloor: runsAttempted > 0 ? 2 : 0,
    selectedStartingRelicId,
    codex: {
      entries,
      pactedSpeciesCount: speciesSlice.length,
      totalSpeciesCount: CONTENT_PACK.species.length,
      globalBonusBp: Math.floor((speciesSlice.length * 1000) / CONTENT_PACK.species.length),
    },
  };
}

// =============================================================================
// 1. Core Run 1 & Run 2 Unlocked Starting-Relic Readiness Guide
// =============================================================================

describe('[W4] BaseCamp unlocked starting-relic readiness guidance', () => {
  it('alerts Run 1 and Run 2 returns when an unlocked starting relic is unequipped (both single & multiple relics, live buildLiveBaseCampView)', () => {
    // Live M3 projection: 6 bound species unlocks `relic_night_lantern` (夜巡竹灯) with selectedStartingRelicId = null
    for (const runsAttempted of [1, 2] as const) {
      const liveView = buildLiveBaseCampView({
        content: CONTENT_PACK,
        meta: makeLiveMetaWithBoundCount(runsAttempted, 6, null),
      });
      const unlockedRelics = (liveView.startingRelicOptions ?? []).filter((r) => r.unlocked);
      expect(unlockedRelics.length).toBe(1);
      expect(unlockedRelics[0]!.id).toBe('relic_night_lantern');
      expect(liveView.selectedStartingRelicId).toBeNull();

      const guide = resolveBaseCampOnboardingGuide(liveView);
      expect(guide).not.toBeNull();
      expect(guide!).toContain('✦ 起始遗物已就绪');
      expect(guide!).toContain('左侧整备栏');
      expect(guide!).toContain('「夜巡竹灯」开局');
      expect(guide!).toContain('悬停查增益与代价');
      expect(guide!).toContain('亦可轻装');
      expect(guide!).not.toContain('等开局');
      expect(guide!).toContain('[Enter]');
      assertCleanPlayerCopy(guide!, `live single unlocked relic (run ${runsAttempted})`);
    }

    // Multiple unlocked starting relics (10 bound species unlocks 夜巡竹灯 + 朱砂契绳)
    const multiLiveView = buildLiveBaseCampView({
      content: CONTENT_PACK,
      meta: makeLiveMetaWithBoundCount(2, 10, null),
    });
    const multiUnlocked = (multiLiveView.startingRelicOptions ?? []).filter((r) => r.unlocked);
    expect(multiUnlocked.length).toBeGreaterThanOrEqual(2);
    const multiGuide = resolveBaseCampOnboardingGuide(multiLiveView);
    expect(multiGuide).not.toBeNull();
    expect(multiGuide!).toContain('✦ 起始遗物已就绪');
    expect(multiGuide!).toContain(`「${multiUnlocked[0]!.name}」等开局`);
    expect(multiGuide!).toContain('悬停查增益与代价');
    expect(multiGuide!).toContain('亦可轻装');
    expect(multiGuide!).toContain('[Enter]');
    assertCleanPlayerCopy(multiGuide!, 'live multiple unlocked relics');

    // Pre-Run 1 (runsAttempted = 0) retains fresh pre-run squad guide even if a relic option is unlocked
    const run0View = makeRelicView({
      runsAttempted: 0,
      startingRelicOptions: [makeRelicOption({ id: 'relic_night_lantern', name: '夜巡竹灯', unlocked: true, selected: false })],
      selectedStartingRelicId: null,
    });
    expect(resolveBaseCampOnboardingGuide(run0View)).toBe(
      '出征前可调整 [1][2][3] 首发阵容（[1] 号位为开场主战）；整备完毕按 [Enter] 提灯进入第 1 层。',
    );
  });

  it('transitions cleanly when equipping/unequipping a starting relic and performs 0 DOM writes on unchanged updates', () => {
    const unequippedView = buildLiveBaseCampView({
      content: CONTENT_PACK,
      meta: makeLiveMetaWithBoundCount(1, 6, null),
    });
    const equippedView = buildLiveBaseCampView({
      content: CONTENT_PACK,
      meta: makeLiveMetaWithBoundCount(1, 6, 'relic_night_lantern'),
    });

    // Pure check: equipping suppresses relic alert and returns standard readiness copy
    const equippedGuide = resolveBaseCampOnboardingGuide(equippedView);
    expect(equippedGuide).toBe(
      '兽谱共鸣已永久生效（下局全员受益）！右侧可查看新夜兽解锁进度或点击换阵，整备就绪后按 [Enter] 再潜第 1 层。',
    );
    assertCleanPlayerCopy(equippedGuide!, 'equipped relic fallback guide');

    // Partial consistency checks: either `selectedStartingRelicId` or `r.selected === true` on ANY unlocked relic marks equipped
    const selectedByIdOnly = resolveBaseCampOnboardingGuide(
      makeRelicView({
        runsAttempted: 1,
        startingRelicOptions: [
          makeRelicOption({ id: 'relic_night_lantern', name: '夜巡竹灯', unlocked: true, selected: false }),
        ],
        selectedStartingRelicId: 'relic_night_lantern',
      }),
    );
    expect(selectedByIdOnly).not.toContain('起始遗物已就绪');
    expect(selectedByIdOnly).toContain('兽谱共鸣已永久生效');

    // Partial consistency check on raw BaseCampView input (buildBaseCampView enforces strict selected/id sync,
    // while resolveBaseCampOnboardingGuide also defensively honors flag-only selected on raw hand-crafted views)
    const selectedByFlagOnly = resolveBaseCampOnboardingGuide({
      ...makeRelicView({ runsAttempted: 2 }),
      startingRelicOptions: [
        makeRelicOption({ id: 'relic_night_lantern', name: '夜巡竹灯', unlocked: true, selected: false }),
        makeRelicOption({ id: 'relic_vermilion_cord', name: '朱砂契绳', unlocked: true, selected: true }),
      ],
      selectedStartingRelicId: null,
    });
    expect(selectedByFlagOnly).not.toContain('起始遗物已就绪');
    expect(selectedByFlagOnly).toContain('兽谱共鸣已永久生效');

    // Live DOM mount & update lifecycle
    activeEnv = installFakeDom();
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onSelectStartingRelic: vi.fn(),
      onStartRun: vi.fn(),
    });
    try {
      const guideEl = activeEnv.container.findByClass('nc-basecamp-first-guide')!;
      const guideTextEl = activeEnv.container.findByClass('nc-basecamp-first-guide-text')!;
      const dismissBtn = activeEnv.container.findByClass('nc-basecamp-first-guide-dismiss')!;

      // 1. Open with unlocked unequipped relic -> renders relic prompt
      ctrl.update(unequippedView, { isPreview: false, reducedMotion: true });
      expect(guideEl.hidden).toBe(false);
      expect(dismissBtn.disabled).toBe(false);
      expect(guideTextEl.textContent).toContain('✦ 起始遗物已就绪');
      expect(guideTextEl.textContent).toContain('夜巡竹灯');

      // 2. Unchanged update -> strictly 0 DOM writes across guide nodes & entire container
      activeEnv.container.resetWritesRecursive();
      ctrl.update(unequippedView, { isPreview: false, reducedMotion: true });
      expect(guideEl.writeCount).toBe(0);
      expect(guideTextEl.writeCount).toBe(0);
      expect(dismissBtn.writeCount).toBe(0);
      expect(activeEnv.container.totalWritesRecursive()).toBe(0);

      // 3. Equipping the starting relic -> transitions cleanly to standard readiness copy
      ctrl.update(equippedView, { isPreview: false, reducedMotion: true });
      expect(guideEl.hidden).toBe(false);
      expect(guideTextEl.textContent).not.toContain('起始遗物已就绪');
      expect(guideTextEl.textContent).toContain('兽谱共鸣已永久生效');

      // 4. Unchanged equipped update -> 0 DOM writes
      activeEnv.container.resetWritesRecursive();
      ctrl.update(equippedView, { isPreview: false, reducedMotion: true });
      expect(guideEl.writeCount).toBe(0);
      expect(guideTextEl.writeCount).toBe(0);
      expect(activeEnv.container.totalWritesRecursive()).toBe(0);

      // 5. Unequipping back to null -> restores starting-relic readiness prompt
      ctrl.update(unequippedView, { isPreview: false, reducedMotion: true });
      expect(guideEl.hidden).toBe(false);
      expect(guideTextEl.textContent).toContain('✦ 起始遗物已就绪');
      expect(guideTextEl.textContent).toContain('夜巡竹灯');

      // 6. Dismissing hides guide across updates; update(null) resets dismiss state
      dismissBtn.click();
      expect(guideEl.hidden).toBe(true);
      expect(dismissBtn.disabled).toBe(true);
      ctrl.update(unequippedView, { isPreview: false, reducedMotion: true });
      expect(guideEl.hidden).toBe(true);

      ctrl.update(null);
      ctrl.update(unequippedView, { isPreview: false, reducedMotion: true });
      expect(guideEl.hidden).toBe(false);
      expect(guideTextEl.textContent).toContain('✦ 起始遗物已就绪');
    } finally {
      ctrl.destroy();
    }
    expect(activeEnv.windowListeners).toHaveLength(0);
    expect(activeEnv.createdCanvases.filter((c) => c.width > 0 || c.height > 0)).toHaveLength(0);
  });

  it('enforces priority order: veteran/preview > hasJustUnlockedStarter > unequipped starting relic > standard readiness', () => {
    const unlockedStarterLastRun: BaseCampLastRunView = {
      outcome: 'defeat',
      floorReached: 2,
      maxFloor: 5,
      battlesWon: 6,
      relicsCollected: 2,
      newlyBoundBeasts: [{ speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth' }],
      codexBoundBefore: 5,
      codexBoundAfter: 6,
      codexTotal: CONTENT_PACK.species.length,
      bonusPctAfter: 0.7,
      bonusDeltaLabel: '+0.1%',
      unlockNotices: [
        {
          id: 'starter_seal_stele',
          kind: 'starter',
          title: '✦ 碑印兽',
          detail: '已解锁可编入阵容',
          speciesId: 'seal_stele',
        },
        {
          id: 'relic_start_night_lantern',
          kind: 'milestone',
          title: '✦ 夜巡竹灯',
          detail: '开局遗物已解锁',
        },
      ],
    };

    const relicOptions = [
      makeRelicOption({ id: 'relic_night_lantern', name: '夜巡竹灯', unlocked: true, selected: false }),
    ];

    // 1. Both newly unlocked unselected starter AND unlocked unequipped starting relic -> starter alert wins
    const bothUnlockedView = makeRelicView({
      runsAttempted: 1,
      boundSpeciesIds: ['seal_stele'],
      selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      startingRelicOptions: relicOptions,
      selectedStartingRelicId: null,
      lastRun: unlockedStarterLastRun,
    });
    expect(resolveBaseCampOnboardingGuide(bothUnlockedView)).toBe(
      '✦ 新首发已解锁：点击右侧带「✦ 新解锁」标记的夜兽即可换入左侧 [1][2][3] 出征阵容，点「设为主战」定为开场主战。',
    );

    // 2. Once newly unlocked starter is selected -> unequipped starting relic alert immediately surfaces
    const starterSelectedView = makeRelicView({
      runsAttempted: 1,
      boundSpeciesIds: ['seal_stele'],
      selectedStarterIds: ['seal_stele', 'corrode_moss', 'ember_candle'],
      startingRelicOptions: relicOptions,
      selectedStartingRelicId: null,
      lastRun: unlockedStarterLastRun,
    });
    const afterStarterCopy = resolveBaseCampOnboardingGuide(starterSelectedView)!;
    expect(afterStarterCopy).toContain('✦ 起始遗物已就绪');
    expect(afterStarterCopy).toContain('夜巡竹灯');
    assertCleanPlayerCopy(afterStarterCopy, 'after starter selected relic prompt');

    // 3. Even on Run 2 return with 0 newly bound beasts in lastRun, unequipped unlocked relic still surfaces
    const run2ZeroNewlyBoundWithRelic = makeRelicView({
      runsAttempted: 2,
      boundSpeciesIds: ['seal_stele'],
      selectedStarterIds: ['seal_stele', 'corrode_moss', 'ember_candle'],
      startingRelicOptions: relicOptions,
      selectedStartingRelicId: null,
      lastRun: {
        ...unlockedStarterLastRun,
        newlyBoundBeasts: [],
        unlockNotices: [],
      },
    });
    expect(resolveBaseCampOnboardingGuide(run2ZeroNewlyBoundWithRelic)).toContain('✦ 起始遗物已就绪');

    // 4. All starting relics locked -> falls through cleanly to standard readiness
    const allLockedRelicsView = makeRelicView({
      runsAttempted: 1,
      boundSpeciesIds: ['seal_stele'],
      selectedStarterIds: ['seal_stele', 'corrode_moss', 'ember_candle'],
      startingRelicOptions: [
        makeRelicOption({ id: 'relic_night_lantern', name: '夜巡竹灯', unlocked: false, selected: false }),
      ],
      selectedStartingRelicId: null,
    });
    expect(resolveBaseCampOnboardingGuide(allLockedRelicsView)).toBe(
      '兽谱共鸣已永久生效（下局全员受益）！右侧可查看新夜兽解锁进度或点击换阵，整备就绪后按 [Enter] 再潜第 1 层。',
    );

    // 5. Veterans (runsAttempted > 2) & preview mode always suppress the guide
    for (const vetRuns of [3, 4, 99]) {
      const vetView = makeRelicView({
        runsAttempted: vetRuns,
        startingRelicOptions: relicOptions,
        selectedStartingRelicId: null,
      });
      expect(resolveBaseCampOnboardingGuide(vetView)).toBeNull();
    }
    expect(resolveBaseCampOnboardingGuide(createPreviewBaseCampView())).toBeNull();

    activeEnv = installFakeDom();
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {});
    try {
      const guideEl = activeEnv.container.findByClass('nc-basecamp-first-guide')!;
      const dismissBtn = activeEnv.container.findByClass('nc-basecamp-first-guide-dismiss')!;
      ctrl.update(starterSelectedView, { isPreview: true, reducedMotion: true });
      expect(guideEl.hidden).toBe(true);
      expect(dismissBtn.disabled).toBe(true);
    } finally {
      ctrl.destroy();
    }
  });

  it('hardens against sparse arrays, blank/non-string/overlong/prototype names, inherited prototype fields, and malformed selectedStartingRelicId', () => {
    const baseRun1 = makeRelicView({
      runsAttempted: 1,
      boundSpeciesIds: ['seal_stele'],
      selectedStarterIds: ['seal_stele', 'corrode_moss', 'ember_candle'],
    });

    // 1. Non-array startingRelicOptions must not throw and falls back to standard guidance
    for (const badOptions of [null, undefined, 'invalid', 123, {}]) {
      const guide = resolveBaseCampOnboardingGuide({
        ...baseRun1,
        startingRelicOptions: badOptions as unknown as readonly BaseCampRelicOptionView[],
      });
      expect(guide).toContain('兽谱共鸣已永久生效');
    }

    // 2. Sparse [null, undefined, primitives, blank-id, proto-id] + valid unlocked relic
    const sparseWithValid = resolveBaseCampOnboardingGuide({
      ...baseRun1,
      selectedStartingRelicId: null,
      startingRelicOptions: [
        null as unknown as BaseCampRelicOptionView,
        undefined as unknown as BaseCampRelicOptionView,
        42 as unknown as BaseCampRelicOptionView,
        'bad' as unknown as BaseCampRelicOptionView,
        {} as unknown as BaseCampRelicOptionView,
        makeRelicOption({ id: '', name: '空标识遗物', unlocked: true, selected: false }),
        makeRelicOption({ id: '   ', name: '空白标识遗物', unlocked: true, selected: false }),
        makeRelicOption({ id: '__proto__', name: '原型键遗物', unlocked: true, selected: false }),
        makeRelicOption({ id: 'relic_night_lantern', name: '夜巡竹灯', unlocked: true, selected: false }),
      ],
    });
    expect(sparseWithValid).not.toBeNull();
    expect(sparseWithValid!).toContain('✦ 起始遗物已就绪');
    expect(sparseWithValid!).toContain('「夜巡竹灯」');
    expect(sparseWithValid!).not.toContain('空标识遗物');
    expect(sparseWithValid!).not.toContain('原型键遗物');
    assertCleanPlayerCopy(sparseWithValid!, 'sparse array with valid unlocked relic');

    // 3. Blank / control-only / non-string / prototype-token relic names fall back cleanly to generic copy
    const hostileNames: readonly unknown[] = [
      '',
      '   ',
      '\n\t\r',
      null,
      undefined,
      123,
      Number.NaN,
      {},
      ['夜巡竹灯'],
      '__proto__',
      'constructor',
      'prototype',
      'toString',
      'valueOf',
      'hasOwnProperty',
      'undefined',
      'NaN',
      'null',
      '__proto__ 遗物',
      '__proto__xxxxxxxxxxxx',
      'NaN 夜灯',
      'undefined 契印',
    ];
    for (const badName of hostileNames) {
      const guide = resolveBaseCampOnboardingGuide({
        ...baseRun1,
        selectedStartingRelicId: null,
        startingRelicOptions: [
          {
            ...makeRelicOption({ id: 'relic_custom', unlocked: true, selected: false }),
            name: badName as unknown as string,
          },
        ],
      });
      expect(guide, `badName=${String(badName)}`).toBe(
        '✦ 起始遗物已就绪：左侧整备栏可选携已解锁起始遗物开局（悬停查增益与代价，亦可轻装），定好按 [Enter] 出征。',
      );
      assertCleanPlayerCopy(guide!, `generic fallback for badName=${String(badName)}`);
    }

    // 4. Inherited prototype properties (name, unlocked, selected) must NOT pollute or spoof state
    const inheritedNameRelic = Object.create({ name: '原型污染遗物' }) as BaseCampRelicOptionView;
    Object.assign(inheritedNameRelic, {
      id: 'relic_inherited_name',
      upside: '增益',
      downside: '代价',
      unlocked: true,
      selected: false,
      conditionLabel: '条件',
      progressLabel: null,
    });
    const inheritedNameGuide = resolveBaseCampOnboardingGuide({
      ...baseRun1,
      selectedStartingRelicId: null,
      startingRelicOptions: [inheritedNameRelic],
    })!;
    expect(inheritedNameGuide).toContain('✦ 起始遗物已就绪');
    expect(inheritedNameGuide).not.toContain('原型污染遗物');
    assertCleanPlayerCopy(inheritedNameGuide, 'inherited prototype name rejected');

    const inheritedUnlockedRelic = Object.create({
      id: 'relic_inherited_unlocked',
      name: '伪造解锁遗物',
      unlocked: true,
      selected: false,
    }) as BaseCampRelicOptionView;
    const inheritedUnlockedGuide = resolveBaseCampOnboardingGuide({
      ...baseRun1,
      selectedStartingRelicId: null,
      startingRelicOptions: [inheritedUnlockedRelic],
    })!;
    expect(inheritedUnlockedGuide).not.toContain('起始遗物已就绪');
    expect(inheritedUnlockedGuide).toContain('兽谱共鸣已永久生效');

    const inheritedSelectedRelic = Object.create({ selected: true }) as BaseCampRelicOptionView;
    Object.assign(inheritedSelectedRelic, {
      id: 'relic_night_lantern',
      name: '夜巡竹灯',
      upside: '增益',
      downside: '代价',
      unlocked: true,
      conditionLabel: '条件',
      progressLabel: null,
    });
    const inheritedSelectedGuide = resolveBaseCampOnboardingGuide({
      ...baseRun1,
      selectedStartingRelicId: null,
      startingRelicOptions: [inheritedSelectedRelic],
    })!;
    expect(inheritedSelectedGuide).toContain('✦ 起始遗物已就绪');
    expect(inheritedSelectedGuide).toContain('「夜巡竹灯」');

    // 5. Overlong relic name (> 12 chars) is safely truncated to <= 12 chars inside 「...」
    const longNameGuide = resolveBaseCampOnboardingGuide({
      ...baseRun1,
      selectedStartingRelicId: null,
      startingRelicOptions: [
        makeRelicOption({
          id: 'relic_long',
          name: '一二三四五六七八九十十一十二十三',
          unlocked: true,
          selected: false,
        }),
      ],
    })!;
    const bracketMatch = /「([^」]+)」/.exec(longNameGuide);
    expect(bracketMatch).not.toBeNull();
    expect(bracketMatch![1]!.length).toBeLessThanOrEqual(12);
    assertCleanPlayerCopy(longNameGuide, 'overlong relic name bounded');

    // 6. Malformed selectedStartingRelicId pointing to a LOCKED relic (even if locked relic has selected: true),
    //    nonexistent ID, whitespace, prototype key, or non-string MUST still detect the unequipped unlocked relic!
    const lockedAndUnlockedOptions = [
      makeRelicOption({ id: 'relic_locked', name: '锁封铜镜', unlocked: false, selected: true }),
      makeRelicOption({ id: 'relic_night_lantern', name: '夜巡竹灯', unlocked: true, selected: false }),
    ];
    for (const badSelectedId of [
      'relic_locked',
      'relic_nonexistent',
      '',
      '   ',
      '__proto__',
      'constructor',
      123 as unknown as string,
      {} as unknown as string,
    ]) {
      const guide = resolveBaseCampOnboardingGuide({
        ...baseRun1,
        startingRelicOptions: lockedAndUnlockedOptions,
        selectedStartingRelicId: badSelectedId,
      });
      expect(guide, `selectedStartingRelicId=${String(badSelectedId)}`).not.toBeNull();
      expect(guide!, `selectedStartingRelicId=${String(badSelectedId)}`).toContain('✦ 起始遗物已就绪');
      expect(guide!, `selectedStartingRelicId=${String(badSelectedId)}`).toContain('「夜巡竹灯」');
      expect(guide!, `selectedStartingRelicId=${String(badSelectedId)}`).not.toContain('锁封铜镜');
      assertCleanPlayerCopy(guide!, `malformed selectedStartingRelicId=${String(badSelectedId)}`);
    }

    // 7. Duplicate entries for the same unlocked relic ID deduplicate to 1 (must NOT say 等已解锁遗物);
    //    blank first unlocked name falls forward to next unlocked relic's valid name
    const dupSingleRelicGuide = resolveBaseCampOnboardingGuide({
      ...baseRun1,
      selectedStartingRelicId: null,
      startingRelicOptions: [
        makeRelicOption({ id: 'relic_night_lantern', name: '夜巡竹灯', unlocked: true, selected: false }),
        makeRelicOption({ id: 'relic_night_lantern', name: '夜巡竹灯', unlocked: true, selected: false }),
      ],
    })!;
    expect(dupSingleRelicGuide).toContain('「夜巡竹灯」开局');
    expect(dupSingleRelicGuide).not.toContain('等开局');

    const fallbackToSecondNameGuide = resolveBaseCampOnboardingGuide({
      ...baseRun1,
      selectedStartingRelicId: null,
      startingRelicOptions: [
        makeRelicOption({ id: 'relic_blank', name: '   ', unlocked: true, selected: false }),
        makeRelicOption({ id: 'relic_vermilion_cord', name: '朱砂契绳', unlocked: true, selected: false }),
      ],
    })!;
    expect(fallbackToSecondNameGuide).toContain('「朱砂契绳」等开局');
    assertCleanPlayerCopy(fallbackToSecondNameGuide, 'fallback to second unlocked relic name');

    // 8. Data-driven audit: every starting_relic in SANCTUARY_UNLOCK_RULES & CONTENT_PACK has a real drawbackText
    //    (and projected downsideSummary), and banner copy truthfully communicates optional carry + tradeoffs (never 免费/无代价)
    const packRelicById = new Map(CONTENT_PACK.relics.map((r) => [r.id, r] as const));
    const sanctuaryRelicRules = SANCTUARY_UNLOCK_RULES.filter(
      (rule) => rule.reward.kind === 'starting_relic',
    );
    const packRelicRules = (CONTENT_PACK.unlockRules ?? []).filter(
      (rule) => rule.reward.kind === 'starting_relic',
    );
    expect(sanctuaryRelicRules.length).toBeGreaterThanOrEqual(9);
    expect(packRelicRules.length).toBeGreaterThanOrEqual(9);

    const auditedRelicIds = new Set<string>();
    for (const rule of [...sanctuaryRelicRules, ...packRelicRules]) {
      if (rule.reward.kind !== 'starting_relic') continue;
      auditedRelicIds.add(rule.reward.relicId);
      const rawRelic = RELICS_BY_ID.get(rule.reward.relicId)!;
      const packRelic = packRelicById.get(rule.reward.relicId)!;
      expect(rawRelic, `missing raw relic ${rule.reward.relicId}`).toBeDefined();
      expect(packRelic, `missing pack relic ${rule.reward.relicId}`).toBeDefined();
      expect(
        typeof rawRelic.drawbackText === 'string' && rawRelic.drawbackText.trim().length > 0,
        `starting relic ${rawRelic.id} must carry a non-empty drawbackText`,
      ).toBe(true);
      expect(
        typeof packRelic.downsideSummary === 'string' && packRelic.downsideSummary.trim().length > 0,
        `CONTENT_PACK starting relic ${packRelic.id} must carry a non-empty downsideSummary`,
      ).toBe(true);
      const guide = resolveBaseCampOnboardingGuide({
        ...baseRun1,
        selectedStartingRelicId: null,
        startingRelicOptions: [
          makeRelicOption({
            id: packRelic.id,
            name: packRelic.name,
            upside: rawRelic.benefitText,
            downside: rawRelic.drawbackText,
            unlocked: true,
            selected: false,
          }),
        ],
      })!;
      expect(guide).toContain(`「${packRelic.name}」开局`);
      expect(guide).toContain('悬停查增益与代价');
      expect(guide).toContain('亦可轻装');
      expect(guide).not.toMatch(/免费|无代价/);
      assertCleanPlayerCopy(guide, `CONTENT_PACK starting relic ${packRelic.id}`);
    }
    expect(auditedRelicIds.size).toBeGreaterThanOrEqual(9);

    // 9. Bounded scan guard (MAX_STARTING_RELIC_SCAN = 64): oversized sparse arrays never traverse past slot 64
    //    and never read inherited Array.prototype slots
    const oversizedBeyondBound: BaseCampRelicOptionView[] = new Array(100_000);
    oversizedBeyondBound[70] = makeRelicOption({
      id: 'relic_beyond_bound',
      name: '越界遗物',
      unlocked: true,
      selected: false,
    });
    const beyondBoundGuide = resolveBaseCampOnboardingGuide({
      ...baseRun1,
      selectedStartingRelicId: null,
      startingRelicOptions: oversizedBeyondBound,
    });
    expect(beyondBoundGuide).not.toContain('起始遗物已就绪');
    expect(beyondBoundGuide).not.toContain('越界遗物');
    expect(beyondBoundGuide).toContain('兽谱共鸣已永久生效');

    const oversizedWithinBound: BaseCampRelicOptionView[] = new Array(100_000);
    oversizedWithinBound[63] = makeRelicOption({
      id: 'relic_at_63',
      name: '边界竹灯',
      unlocked: true,
      selected: false,
    });
    Object.defineProperty(Array.prototype, 0, {
      value: makeRelicOption({ id: 'relic_proto_slot', name: '原型槽位', unlocked: true, selected: false }),
      configurable: true,
      writable: true,
    });
    try {
      const withinBoundGuide = resolveBaseCampOnboardingGuide({
        ...baseRun1,
        selectedStartingRelicId: null,
        startingRelicOptions: oversizedWithinBound,
      })!;
      expect(withinBoundGuide).toContain('「边界竹灯」开局');
      expect(withinBoundGuide).not.toContain('原型槽位');
      assertCleanPlayerCopy(withinBoundGuide, 'bounded scan slot 63');
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }
  });

  it('[H1 P2-2] bounds renderLoadout against 10_000_000 sparse startingRelicOptions + Array.prototype[0] + blank/proto ids, and suppresses starting-relic click guide when onSelectStartingRelic is undefined', () => {
    const baseRun1 = makeRelicView({
      runsAttempted: 1,
      boundSpeciesIds: ['seal_stele'],
      selectedStarterIds: ['seal_stele', 'corrode_moss', 'ember_candle'],
    });

    // 1. Mount without onSelectStartingRelic handler -> relic chips are disabled AND onboarding guide suppresses click-to-equip relic prompt
    const unequippedLiveView = buildLiveBaseCampView({
      content: CONTENT_PACK,
      meta: makeLiveMetaWithBoundCount(1, 6, null),
    });
    expect(resolveBaseCampOnboardingGuide(unequippedLiveView)).toContain('✦ 起始遗物已就绪');

    activeEnv = installFakeDom();
    const readOnlyCtrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });
    try {
      const guideEl = activeEnv.container.findByClass('nc-basecamp-first-guide')!;
      const guideTextEl = activeEnv.container.findByClass('nc-basecamp-first-guide-text')!;
      readOnlyCtrl.update(unequippedLiveView, { isPreview: false, reducedMotion: true });
      expect(guideEl.hidden).toBe(false);
      expect(guideTextEl.textContent).not.toContain('起始遗物已就绪');
      expect(guideTextEl.textContent).toContain('兽谱共鸣已永久生效');
      assertCleanPlayerCopy(guideTextEl.textContent, 'read-only basecamp without onSelectStartingRelic');
    } finally {
      readOnlyCtrl.destroy();
    }

    // 2. Mount with 10_000_000 sparse startingRelicOptions + Array.prototype[0] trap + blank/prototype IDs -> finishes fast without hanging or leaking prototype/invalid chips
    const hugeSparseRelics: BaseCampRelicOptionView[] = new Array(10_000_000);
    hugeSparseRelics[1] = makeRelicOption({ id: '   ', name: '空白遗物', unlocked: true, selected: false });
    hugeSparseRelics[2] = makeRelicOption({ id: '__proto__', name: '原型遗物', unlocked: true, selected: false });
    hugeSparseRelics[3] = makeRelicOption({ id: 'relic_night_lantern', name: '夜巡竹灯', unlocked: true, selected: false });
    hugeSparseRelics[80] = makeRelicOption({ id: 'relic_beyond_64', name: '越界遗物', unlocked: true, selected: false });

    const sparseCtrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onSelectStartingRelic: vi.fn(),
      onStartRun: vi.fn(),
    });
    Object.defineProperty(Array.prototype, 0, {
      value: makeRelicOption({ id: 'relic_proto_slot', name: '恶意原型槽', unlocked: true, selected: false }),
      configurable: true,
      writable: true,
    });
    try {
      const started = performance.now();
      expect(() =>
        sparseCtrl.update(
          {
            ...baseRun1,
            startingRelicOptions: hugeSparseRelics,
            selectedStartingRelicId: null,
          },
          { isPreview: false, reducedMotion: true },
        ),
      ).not.toThrow();
      expect(performance.now() - started).toBeLessThan(1000);

      const relicChips = activeEnv.container.findAll(
        (el) => el.classList.contains('nc-basecamp-loadout-chip') && el.dataset.relicId !== undefined,
      );
      const renderedIds = relicChips.map((el) => el.dataset.relicId);
      expect(renderedIds).toContain('');
      expect(renderedIds).toContain('relic_night_lantern');
      expect(renderedIds).not.toContain('relic_proto_slot');
      expect(renderedIds).not.toContain('__proto__');
      expect(renderedIds).not.toContain('   ');
      expect(renderedIds).not.toContain('relic_beyond_64');
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
      sparseCtrl.destroy();
    }
  });

  it('[82b90c4a P1-3] sanitizes startingRelicOptions and loadout IDs against Symbol fields, prototype-inherited unlocked/selected flags, and padded IDs in mountBaseCampOverlay().update()', () => {
    const baseRun1 = makeRelicView({
      runsAttempted: 1,
      boundSpeciesIds: ['seal_stele'],
      selectedStarterIds: ['seal_stele', 'corrode_moss', 'ember_candle'],
    });

    activeEnv = installFakeDom();
    const pickedRelicIds: Array<string | null> = [];
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onSelectStartingRelic: (id) => pickedRelicIds.push(id),
      onSelectDifficulty: vi.fn(),
      onStartRun: vi.fn(),
    });
    try {
      const symbolRelic = {
        id: 'relic_symbol_fields',
        name: Symbol('relic_name') as unknown as string,
        upside: Symbol('relic_upside') as unknown as string,
        downside: Symbol('relic_downside') as unknown as string,
        unlocked: true,
        selected: false,
        conditionLabel: Symbol('relic_cond') as unknown as string,
        progressLabel: Symbol('relic_prog') as unknown as string,
      } as BaseCampRelicOptionView;

      const protoOnlyRelic = Object.create({
        id: 'relic_proto_all',
        name: '全原型遗物',
        upside: '原型增益',
        downside: '原型代价',
        unlocked: true,
        selected: false,
        conditionLabel: '原型条件',
        progressLabel: null,
      }) as BaseCampRelicOptionView;

      const protoUnlockedRelic = Object.assign(
        Object.create({
          name: '伪解锁原型遗物',
          upside: '原型增益',
          downside: '原型代价',
          unlocked: true,
          selected: false,
          conditionLabel: '原型条件',
          progressLabel: '1/1',
        }),
        {
          id: 'relic_proto_unlocked',
        },
      ) as BaseCampRelicOptionView;

      const paddedIdRelic = makeRelicOption({
        id: '  relic_night_lantern  ',
        name: '夜巡竹灯',
        unlocked: true,
        selected: false,
      });

      expect(() =>
        ctrl.update(
          {
            ...baseRun1,
            selectedStartingRelicId: Symbol('sel_relic') as unknown as string,
            selectedDifficultyId: Symbol('sel_diff') as unknown as string,
            startingRelicOptions: [symbolRelic, protoOnlyRelic, protoUnlockedRelic, paddedIdRelic],
          },
          { isPreview: false, reducedMotion: true },
        ),
      ).not.toThrow();

      const relicChips = activeEnv.container.findAll(
        (el) => el.classList.contains('nc-basecamp-loadout-chip') && el.dataset.relicId !== undefined,
      );
      const renderedIds = relicChips.map((el) => el.dataset.relicId);
      expect(renderedIds).toContain('');
      expect(renderedIds).toContain('relic_symbol_fields');
      expect(renderedIds).toContain('relic_proto_unlocked');
      expect(renderedIds).toContain('relic_night_lantern');
      expect(renderedIds).not.toContain('relic_proto_all');
      expect(renderedIds).not.toContain('  relic_night_lantern  ');

      // Prototype-inherited unlocked:true must NOT render as an unlocked chip or fire onSelectStartingRelic
      const protoChip = relicChips.find((el) => el.dataset.relicId === 'relic_proto_unlocked')!;
      expect(protoChip.classList.contains('nc-basecamp-loadout-chip--locked')).toBe(true);
      expect(protoChip.getAttribute('aria-disabled')).toBe('true');
      expect(protoChip.textContent).not.toContain('伪解锁原型遗物');
      protoChip.click();
      expect(pickedRelicIds).toEqual([]);

      // Unlocked header counts only own-unlocked relics (2/3: symbolRelic + paddedIdRelic)
      const loadoutLabels = activeEnv.container.findAll((el) =>
        el.classList.contains('nc-basecamp-loadout-label'),
      );
      const relicHeader = loadoutLabels.find((el) => el.textContent.includes('开局遗物'))!;
      expect(relicHeader.textContent).toContain('已解锁 2/3');

      // Clicking the whitespace-padded relic chip emits canonical trimmed ID
      const paddedChip = relicChips.find((el) => el.dataset.relicId === 'relic_night_lantern')!;
      expect(paddedChip.classList.contains('nc-basecamp-loadout-chip--locked')).toBe(false);
      paddedChip.click();
      expect(pickedRelicIds).toEqual(['relic_night_lantern']);
    } finally {
      ctrl.destroy();
    }
  });

  it('[6c06064c P2-2] blocks prototype-inherited selectedStartingRelicId from flipping noneSelected, and sanitizes difficultyOptions against Symbol fields, prototype-inherited unlocked/selected, and huge sparse arrays', () => {
    const baseRun1 = makeRelicView({
      runsAttempted: 1,
      boundSpeciesIds: ['seal_stele'],
      selectedStarterIds: ['seal_stele', 'corrode_moss', 'ember_candle'],
    });
    type DiffOption = NonNullable<BaseCampView['difficultyOptions']>[number];

    activeEnv = installFakeDom();
    const pickedDifficultyIds: string[] = [];
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onSelectStartingRelic: vi.fn(),
      onSelectDifficulty: (id) => pickedDifficultyIds.push(id),
      onStartRun: vi.fn(),
    });
    try {
      // 1. Prototype-inherited selectedStartingRelicId & selectedDifficultyId must NOT flip noneSelected
      const protoSelectedView = Object.assign(
        Object.create({
          selectedStartingRelicId: 'relic_night_lantern',
          selectedDifficultyId: 'abyssal',
        }),
        baseRun1,
        {
          startingRelicOptions: [
            makeRelicOption({
              id: 'relic_night_lantern',
              name: '夜巡竹灯',
              unlocked: true,
              selected: false,
            }),
          ],
          difficultyOptions: [
            {
              id: 'standard',
              name: '标准夜行',
              description: '常规夜行难度',
              badgeLabel: '标准',
              unlocked: true,
              selected: true,
              conditionLabel: '默认解锁',
              progressLabel: null,
            },
          ],
        },
      ) as BaseCampView;
      delete (protoSelectedView as unknown as Record<string, unknown>).selectedStartingRelicId;
      delete (protoSelectedView as unknown as Record<string, unknown>).selectedDifficultyId;

      ctrl.update(protoSelectedView, { isPreview: false, reducedMotion: true });
      const noneChip = activeEnv.container.findAll(
        (el) => el.classList.contains('nc-basecamp-loadout-chip') && el.dataset.relicId === '',
      )[0]!;
      expect(noneChip).toBeDefined();
      expect(noneChip.classList.contains('nc-basecamp-loadout-chip--selected')).toBe(true);
      expect(noneChip.getAttribute('aria-pressed')).toBe('true');

      // Pure onboarding guide must also ignore prototype-inherited selectedStartingRelicId
      const protoGuide = resolveBaseCampOnboardingGuide(protoSelectedView);
      expect(protoGuide).toContain('✦ 起始遗物已就绪');
      expect(protoGuide).toContain('夜巡竹灯');

      // 2. difficultyOptions with Symbol progressLabel/name/badgeLabel/description/conditionLabel,
      //    prototype-only item, prototype-inherited unlocked:true/selected:true, and whitespace-padded id
      const symbolSelectedDiff = {
        id: 'diff_symbol_selected',
        name: Symbol('diff_name') as unknown as string,
        description: Symbol('diff_desc') as unknown as string,
        badgeLabel: Symbol('diff_badge') as unknown as string,
        unlocked: true,
        selected: true,
        conditionLabel: Symbol('diff_cond') as unknown as string,
        progressLabel: Symbol('diff_prog') as unknown as string,
      } as DiffOption;

      const symbolLockedDiff = {
        id: 'diff_symbol_locked',
        name: Symbol('locked_name') as unknown as string,
        description: Symbol('locked_desc') as unknown as string,
        badgeLabel: Symbol('locked_badge') as unknown as string,
        unlocked: false,
        selected: false,
        conditionLabel: Symbol('locked_cond') as unknown as string,
        progressLabel: Symbol('locked_prog') as unknown as string,
      } as DiffOption;

      const protoOnlyDiff = Object.create({
        id: 'diff_proto_only',
        name: '全原型难度',
        description: '原型说明',
        badgeLabel: '伪章',
        unlocked: true,
        selected: true,
        conditionLabel: '原型条件',
        progressLabel: '1/1',
      }) as DiffOption;

      const protoUnlockedDiff = Object.assign(
        Object.create({
          name: '伪解锁原型难度',
          description: '原型说明',
          badgeLabel: '伪章',
          unlocked: true,
          selected: true,
          conditionLabel: '原型条件',
          progressLabel: '1/1',
        }),
        {
          id: 'diff_proto_unlocked',
        },
      ) as DiffOption;

      const paddedIdDiff: DiffOption = {
        id: '  abyssal  ',
        name: '渊厄夜行',
        description: '敌兽攻势更烈',
        badgeLabel: '  渊厄  ',
        unlocked: true,
        selected: false,
        conditionLabel: '通关标准夜行 1 次',
        progressLabel: null,
      };

      expect(() =>
        ctrl.update(
          {
            ...baseRun1,
            selectedStartingRelicId: 'relic_night_lantern',
            startingRelicOptions: [
              makeRelicOption({
                id: 'relic_night_lantern',
                name: '夜巡竹灯',
                unlocked: true,
                selected: true,
              }),
            ],
            difficultyOptions: [
              symbolSelectedDiff,
              symbolLockedDiff,
              protoOnlyDiff,
              protoUnlockedDiff,
              paddedIdDiff,
            ],
          },
          { isPreview: false, reducedMotion: true },
        ),
      ).not.toThrow();

      const diffChips = activeEnv.container.findAll(
        (el) =>
          el.classList.contains('nc-basecamp-loadout-chip') &&
          el.dataset.difficultyId !== undefined,
      );
      const renderedDiffIds = diffChips.map((el) => el.dataset.difficultyId);
      expect(renderedDiffIds).toEqual([
        'diff_symbol_selected',
        'diff_symbol_locked',
        'diff_proto_unlocked',
        'abyssal',
      ]);
      expect(renderedDiffIds).not.toContain('diff_proto_only');
      expect(renderedDiffIds).not.toContain('  abyssal  ');

      // Prototype-inherited unlocked:true/selected:true must stay locked, not leak prototype name/progress, and never fire onSelectDifficulty
      const protoDiffChip = diffChips.find((el) => el.dataset.difficultyId === 'diff_proto_unlocked')!;
      expect(protoDiffChip.classList.contains('nc-basecamp-loadout-chip--locked')).toBe(true);
      expect(protoDiffChip.classList.contains('nc-basecamp-loadout-chip--selected')).toBe(false);
      expect(protoDiffChip.getAttribute('aria-disabled')).toBe('true');
      expect(protoDiffChip.getAttribute('aria-pressed')).toBe('false');
      expect(protoDiffChip.textContent).not.toContain('伪解锁原型难度');
      expect(protoDiffChip.textContent).not.toContain('1/1');
      protoDiffChip.click();
      expect(pickedDifficultyIds).toEqual([]);

      // Clicking canonical trimmed difficulty emits trimmed ID
      const abyssalChip = diffChips.find((el) => el.dataset.difficultyId === 'abyssal')!;
      expect(abyssalChip.classList.contains('nc-basecamp-loadout-chip--locked')).toBe(false);
      abyssalChip.click();
      expect(pickedDifficultyIds).toEqual(['abyssal']);

      // No Symbol(...) or prototype text leaks anywhere in rendered container
      expect(activeEnv.container.textContent).not.toContain('Symbol(');
      expect(activeEnv.container.textContent).not.toContain('全原型难度');
      expect(activeEnv.container.textContent).not.toContain('伪解锁原型难度');

      // 3. Bounded scan (MAX_DIFFICULTY_SCAN = 32) & Array.prototype[0] isolation on sparse 10_000_000 difficultyOptions
      const hugeSparseDiffs: DiffOption[] = new Array(10_000_000);
      hugeSparseDiffs[2] = {
        id: 'standard',
        name: '标准夜行',
        description: '常规夜行',
        badgeLabel: null,
        unlocked: true,
        selected: true,
        conditionLabel: '默认',
        progressLabel: null,
      };
      hugeSparseDiffs[40] = {
        id: 'diff_beyond_cap',
        name: '越界难度',
        description: '不应扫描',
        badgeLabel: null,
        unlocked: true,
        selected: false,
        conditionLabel: '默认',
        progressLabel: null,
      };
      Object.defineProperty(Array.prototype, 0, {
        value: {
          id: 'diff_proto_slot',
          name: '原型槽难度',
          description: '不应泄露',
          badgeLabel: null,
          unlocked: true,
          selected: false,
          conditionLabel: '默认',
          progressLabel: null,
        },
        configurable: true,
        writable: true,
      });
      try {
        const started = performance.now();
        expect(() =>
          ctrl.update(
            {
              ...baseRun1,
              difficultyOptions: hugeSparseDiffs,
            },
            { isPreview: false, reducedMotion: true },
          ),
        ).not.toThrow();
        expect(performance.now() - started).toBeLessThan(1000);

        const sparseDiffIds = activeEnv.container
          .findAll(
            (el) =>
              el.classList.contains('nc-basecamp-loadout-chip') &&
              el.dataset.difficultyId !== undefined,
          )
          .map((el) => el.dataset.difficultyId);
        expect(sparseDiffIds).toEqual(['standard']);
        expect(sparseDiffIds).not.toContain('diff_proto_slot');
        expect(sparseDiffIds).not.toContain('diff_beyond_cap');
      } finally {
        Reflect.deleteProperty(Array.prototype, 0);
      }
    } finally {
      ctrl.destroy();
    }
  });

  it('[64815cff P1-1] hardens view.chronicle.difficulties against Symbol values, 1e7 sparse DoS, Array.prototype[0] injection, prototype inheritance, and 1e25 bounds', () => {
    const baseRun1 = makeRelicView({
      runsAttempted: 1,
      boundSpeciesIds: ['seal_stele'],
      selectedStarterIds: ['seal_stele', 'corrode_moss', 'ember_candle'],
    });
    type DiffOption = NonNullable<BaseCampView['difficultyOptions']>[number];
    const standardDiff: DiffOption = {
      id: 'standard',
      name: '标准夜行',
      description: '常规夜行难度',
      badgeLabel: '标准',
      unlocked: true,
      selected: true,
      conditionLabel: '默认解锁',
      progressLabel: null,
    };

    activeEnv = installFakeDom();
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onSelectStartingRelic: vi.fn(),
      onSelectDifficulty: vi.fn(),
      onStartRun: vi.fn(),
    });
    try {
      const S = Symbol('poison_mastery');
      // 1. Symbol fields inside view.chronicle.difficulties must NEVER throw TypeError in masterySig or hint
      expect(() =>
        ctrl.update(
          {
            ...baseRun1,
            difficultyOptions: [standardDiff],
            chronicle: {
              totalRuns: 1,
              totalVictories: 1,
              winRateBp: 10000,
              bestFloor: 5,
              bestWinStreak: 1,
              currentBestStreak: 1,
              fastestVictoryTurns: 20,
              clearedDifficultyCount: 1,
              totalDifficultyCount: 1,
              recentRuns: [],
              difficulties: [
                {
                  difficulty: 'standard',
                  unlocked: true,
                  cleared: S,
                  runs: S,
                  victories: S,
                  winRateBp: S,
                  currentStreak: S,
                  bestStreak: S,
                  bestFloor: S,
                  fastestVictoryTurns: S,
                },
                {
                  difficulty: S,
                  unlocked: true,
                  cleared: true,
                  runs: 5,
                  victories: 5,
                },
              ],
            } as unknown as BaseCampView['chronicle'],
          },
          { isPreview: false, reducedMotion: true },
        ),
      ).not.toThrow();

      // 2. Sparse 1e7 chronicle.difficulties + Array.prototype[0] trap + index > 32 cap
      const hugeSparseMastery: unknown[] = new Array(10_000_000);
      hugeSparseMastery[40] = {
        difficulty: 'standard',
        unlocked: true,
        cleared: true,
        runs: 9,
        victories: 9,
        winRateBp: 10000,
        currentStreak: 9,
        bestStreak: 9,
        bestFloor: 5,
        fastestVictoryTurns: 15,
      };
      Object.defineProperty(Array.prototype, 0, {
        value: {
          difficulty: 'standard',
          unlocked: true,
          cleared: true,
          runs: 77,
          victories: 77,
          winRateBp: 10000,
          currentStreak: 77,
          bestStreak: 77,
          bestFloor: 5,
          fastestVictoryTurns: 11,
        },
        configurable: true,
        writable: true,
      });
      try {
        const started = performance.now();
        expect(() =>
          ctrl.update(
            {
              ...baseRun1,
              difficultyOptions: [standardDiff],
              chronicle: {
                totalRuns: 0,
                totalVictories: 0,
                winRateBp: 0,
                bestFloor: 0,
                bestWinStreak: 0,
                currentBestStreak: 0,
                fastestVictoryTurns: null,
                clearedDifficultyCount: 0,
                totalDifficultyCount: 1,
                recentRuns: [],
                difficulties: hugeSparseMastery,
              } as unknown as BaseCampView['chronicle'],
            },
            { isPreview: false, reducedMotion: true },
          ),
        ).not.toThrow();
        expect(performance.now() - started).toBeLessThan(1000);

        const stdChip = activeEnv.container.findAll(
          (el) => el.dataset.difficultyId === 'standard',
        )[0]!;
        expect(stdChip.title).not.toContain('77');
        expect(stdChip.title).not.toContain('最快 11 回合');
        expect(stdChip.title).not.toContain('最快 15 回合');
        expect(stdChip.title).not.toContain('已通关');
      } finally {
        Reflect.deleteProperty(Array.prototype, 0);
      }

      // 3. Prototype-inherited chronicle / difficulties / mastery fields must NOT leak
      const inheritedMasteryItem = Object.assign(
        Object.create({
          cleared: true,
          runs: 8,
          victories: 8,
          winRateBp: 10000,
          bestStreak: 8,
          bestFloor: 5,
          fastestVictoryTurns: 19,
        }),
        { difficulty: 'standard' },
      );
      ctrl.update(
        {
          ...baseRun1,
          difficultyOptions: [standardDiff],
          chronicle: {
            totalRuns: 0,
            totalVictories: 0,
            winRateBp: 0,
            bestFloor: 0,
            bestWinStreak: 0,
            currentBestStreak: 0,
            fastestVictoryTurns: null,
            clearedDifficultyCount: 0,
            totalDifficultyCount: 1,
            recentRuns: [],
            difficulties: [inheritedMasteryItem],
          } as unknown as BaseCampView['chronicle'],
        },
        { isPreview: false, reducedMotion: true },
      );
      const chipAfterProto = activeEnv.container.findAll(
        (el) => el.dataset.difficultyId === 'standard',
      )[0]!;
      expect(chipAfterProto.title).not.toContain('已通关');
      expect(chipAfterProto.title).not.toContain('最快 19 回合');

      // 4. Extreme 1e25 values clamp cleanly (zero scientific notation) and non-boolean cleared:'yes' does NOT mark 已通关
      ctrl.update(
        {
          ...baseRun1,
          difficultyOptions: [standardDiff],
          chronicle: {
            totalRuns: 1,
            totalVictories: 0,
            winRateBp: 0,
            bestFloor: 5,
            bestWinStreak: 0,
            currentBestStreak: 0,
            fastestVictoryTurns: null,
            clearedDifficultyCount: 0,
            totalDifficultyCount: 1,
            recentRuns: [],
            difficulties: [
              {
                difficulty: 'standard',
                unlocked: true,
                cleared: 'yes',
                runs: 1e25,
                victories: 0,
                winRateBp: 1e25,
                currentStreak: 0,
                bestStreak: 1e25,
                bestFloor: 1e25,
                fastestVictoryTurns: 1e25,
              },
            ],
          } as unknown as BaseCampView['chronicle'],
        },
        { isPreview: false, reducedMotion: true },
      );
      const chipAfterNonBoolCleared = activeEnv.container.findAll(
        (el) => el.dataset.difficultyId === 'standard',
      )[0]!;
      expect(chipAfterNonBoolCleared.title).not.toContain('已通关');
      expect(chipAfterNonBoolCleared.title).not.toContain('1e+25');
      expect(chipAfterNonBoolCleared.title).toContain('最高第 99 层');

      ctrl.update(
        {
          ...baseRun1,
          difficultyOptions: [standardDiff],
          chronicle: {
            totalRuns: 1,
            totalVictories: 1,
            winRateBp: 10000,
            bestFloor: 5,
            bestWinStreak: 1,
            currentBestStreak: 1,
            fastestVictoryTurns: 1e25,
            clearedDifficultyCount: 1,
            totalDifficultyCount: 1,
            recentRuns: [],
            difficulties: [
              {
                difficulty: 'standard',
                unlocked: true,
                cleared: true,
                runs: 1e25,
                victories: 1e25,
                winRateBp: 1e25,
                currentStreak: 1e25,
                bestStreak: 1e25,
                bestFloor: 1e25,
                fastestVictoryTurns: 1e25,
              },
            ],
          } as unknown as BaseCampView['chronicle'],
        },
        { isPreview: false, reducedMotion: true },
      );
      const chipAfterHugeCleared = activeEnv.container.findAll(
        (el) => el.dataset.difficultyId === 'standard',
      )[0]!;
      expect(chipAfterHugeCleared.title).toContain('已通关');
      expect(chipAfterHugeCleared.title).toContain('胜率 100%');
      expect(chipAfterHugeCleared.title).not.toContain('1e+25');
    } finally {
      ctrl.destroy();
    }
  });

  it('[64815cff P1-2] invalidates loadout signature on relic/difficulty text updates, strips control chars in own strings, and aligns noneSelected with resolveUnequippedStartingRelic', () => {
    const baseRun1 = makeRelicView({
      runsAttempted: 1,
      boundSpeciesIds: ['seal_stele'],
      selectedStarterIds: ['seal_stele', 'corrode_moss', 'ember_candle'],
    });
    type DiffOption = NonNullable<BaseCampView['difficultyOptions']>[number];

    activeEnv = installFakeDom();
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onSelectStartingRelic: vi.fn(),
      onSelectDifficulty: vi.fn(),
      onStartRun: vi.fn(),
    });
    try {
      const unlockedRelic = makeRelicOption({
        id: 'relic_night_lantern',
        name: '夜巡竹灯',
        upside: '增益甲',
        downside: '代价甲',
        unlocked: true,
        selected: true,
        conditionLabel: '条件甲',
      });
      const lockedRelic = makeRelicOption({
        id: 'relic_locked_lamp',
        name: '幽封灯盏',
        upside: '增益锁',
        downside: '代价锁',
        unlocked: false,
        selected: false,
        conditionLabel: '解锁条件初版',
      });
      const unlockedDiff: DiffOption = {
        id: 'standard',
        name: '标准夜行',
        description: '难度说明初版',
        badgeLabel: '标准',
        unlocked: true,
        selected: true,
        conditionLabel: '默认解锁',
        progressLabel: null,
      };
      const lockedDiff: DiffOption = {
        id: 'abyssal',
        name: '渊厄夜行',
        description: '高难说明',
        badgeLabel: '渊厄',
        unlocked: false,
        selected: false,
        conditionLabel: '难度条件初版',
        progressLabel: '0/1',
      };

      ctrl.update(
        {
          ...baseRun1,
          selectedStartingRelicId: 'relic_night_lantern',
          startingRelicOptions: [unlockedRelic, lockedRelic],
          difficultyOptions: [unlockedDiff, lockedDiff],
        },
        { isPreview: false, reducedMotion: true },
      );

      // 1. Mutating ONLY relic.name / upside / downside / conditionLabel or diff.description / conditionLabel must invalidate signature & re-render
      ctrl.update(
        {
          ...baseRun1,
          selectedStartingRelicId: 'relic_night_lantern',
          startingRelicOptions: [
            { ...unlockedRelic, name: '夜巡竹灯·改' },
            lockedRelic,
          ],
          difficultyOptions: [unlockedDiff, lockedDiff],
        },
        { isPreview: false, reducedMotion: true },
      );
      expect(
        activeEnv.container.findAll((el) => el.dataset.relicId === 'relic_night_lantern')[0]!.textContent,
      ).toBe('夜巡竹灯·改');

      ctrl.update(
        {
          ...baseRun1,
          selectedStartingRelicId: 'relic_night_lantern',
          startingRelicOptions: [
            { ...unlockedRelic, name: '夜巡竹灯·改', upside: '增益乙' },
            lockedRelic,
          ],
          difficultyOptions: [unlockedDiff, lockedDiff],
        },
        { isPreview: false, reducedMotion: true },
      );
      expect(
        activeEnv.container.findAll((el) => el.dataset.relicId === 'relic_night_lantern')[0]!.title,
      ).toContain('增益乙');

      ctrl.update(
        {
          ...baseRun1,
          selectedStartingRelicId: 'relic_night_lantern',
          startingRelicOptions: [
            { ...unlockedRelic, name: '夜巡竹灯·改', upside: '增益乙', downside: '代价乙' },
            lockedRelic,
          ],
          difficultyOptions: [unlockedDiff, lockedDiff],
        },
        { isPreview: false, reducedMotion: true },
      );
      expect(
        activeEnv.container.findAll((el) => el.dataset.relicId === 'relic_night_lantern')[0]!.title,
      ).toContain('代价乙');

      ctrl.update(
        {
          ...baseRun1,
          selectedStartingRelicId: 'relic_night_lantern',
          startingRelicOptions: [
            { ...unlockedRelic, name: '夜巡竹灯·改', upside: '增益乙', downside: '代价乙' },
            { ...lockedRelic, conditionLabel: '解锁条件改版' },
          ],
          difficultyOptions: [unlockedDiff, lockedDiff],
        },
        { isPreview: false, reducedMotion: true },
      );
      expect(
        activeEnv.container.findAll((el) => el.dataset.relicId === 'relic_locked_lamp')[0]!.title,
      ).toContain('解锁条件改版');

      ctrl.update(
        {
          ...baseRun1,
          selectedStartingRelicId: 'relic_night_lantern',
          startingRelicOptions: [
            { ...unlockedRelic, name: '夜巡竹灯·改', upside: '增益乙', downside: '代价乙' },
            { ...lockedRelic, conditionLabel: '解锁条件改版' },
          ],
          difficultyOptions: [
            { ...unlockedDiff, description: '难度说明改版' },
            { ...lockedDiff, conditionLabel: '难度条件改版' },
          ],
        },
        { isPreview: false, reducedMotion: true },
      );
      expect(
        activeEnv.container.findAll((el) => el.dataset.difficultyId === 'standard')[0]!.title,
      ).toContain('难度说明改版');
      expect(
        activeEnv.container.findAll((el) => el.dataset.difficultyId === 'abyssal')[0]!.title,
      ).toContain('难度条件改版');

      // 2. Control characters in own strings are sanitized to spaces (preventing \u001f collision & control-only fallback bypass)
      ctrl.update(
        {
          ...baseRun1,
          selectedStartingRelicId: null,
          startingRelicOptions: [
            makeRelicOption({
              id: 'relic_ctrl_only',
              name: '\u001f\u0007',
              upside: '甲\u001f乙',
              downside: '丙\u001e丁',
              unlocked: false,
              selected: false,
              conditionLabel: '戊\u001d己',
              progressLabel: '\u001f',
            }),
          ],
          difficultyOptions: [
            {
              ...unlockedDiff,
              id: 'diff_ctrl_only',
              name: '\u001f',
              description: '说\u001f明',
              badgeLabel: '\u001f',
            },
          ],
        },
        { isPreview: false, reducedMotion: true },
      );
      const ctrlRelicChip = activeEnv.container.findAll(
        (el) => el.dataset.relicId === 'relic_ctrl_only',
      )[0]!;
      expect(ctrlRelicChip.textContent).toBe('◇ 古遗物');
      expect(ctrlRelicChip.title).not.toMatch(/[\u0000-\u001f\u007f]/);
      const ctrlDiffChip = activeEnv.container.findAll(
        (el) => el.dataset.difficultyId === 'diff_ctrl_only',
      )[0]!;
      expect(ctrlDiffChip.textContent).toBe('夜行难度');
      expect(ctrlDiffChip.title).not.toMatch(/[\u0000-\u001f\u007f]/);

      // 3. noneSelected consistency across unsafe tokens, locked/missing IDs, and flag-only / id-only selection
      const mixedRelics = [
        makeRelicOption({ id: 'relic_locked', name: '锁封铜镜', unlocked: false, selected: true }),
        makeRelicOption({ id: 'relic_night_lantern', name: '夜巡竹灯', unlocked: true, selected: false }),
      ];
      for (const badId of ['__proto__', 'constructor', 'relic_locked', 'relic_missing']) {
        ctrl.update(
          {
            ...baseRun1,
            selectedStartingRelicId: badId,
            startingRelicOptions: mixedRelics,
          },
          { isPreview: false, reducedMotion: true },
        );
        const noneChip = activeEnv.container.findAll(
          (el) => el.classList.contains('nc-basecamp-loadout-chip') && el.dataset.relicId === '',
        )[0]!;
        expect(noneChip.classList.contains('nc-basecamp-loadout-chip--selected'), badId).toBe(true);
        expect(noneChip.getAttribute('aria-pressed'), badId).toBe('true');
      }

      // Flag-only selected unlocked relic with selectedStartingRelicId: null -> noneBtn NOT selected, relic chip IS selected
      ctrl.update(
        {
          ...baseRun1,
          selectedStartingRelicId: null,
          startingRelicOptions: [
            makeRelicOption({ id: 'relic_night_lantern', name: '夜巡竹灯', unlocked: true, selected: true }),
          ],
        },
        { isPreview: false, reducedMotion: true },
      );
      const noneChipFlagOnly = activeEnv.container.findAll(
        (el) => el.classList.contains('nc-basecamp-loadout-chip') && el.dataset.relicId === '',
      )[0]!;
      const relicChipFlagOnly = activeEnv.container.findAll(
        (el) => el.dataset.relicId === 'relic_night_lantern',
      )[0]!;
      expect(noneChipFlagOnly.classList.contains('nc-basecamp-loadout-chip--selected')).toBe(false);
      expect(noneChipFlagOnly.getAttribute('aria-pressed')).toBe('false');
      expect(relicChipFlagOnly.classList.contains('nc-basecamp-loadout-chip--selected')).toBe(true);
      expect(relicChipFlagOnly.getAttribute('aria-pressed')).toBe('true');

      // ID-only selected unlocked relic (r.selected: false) -> noneBtn NOT selected, matching unlocked relic chip IS selected
      ctrl.update(
        {
          ...baseRun1,
          selectedStartingRelicId: 'relic_night_lantern',
          startingRelicOptions: [
            makeRelicOption({ id: 'relic_night_lantern', name: '夜巡竹灯', unlocked: true, selected: false }),
          ],
        },
        { isPreview: false, reducedMotion: true },
      );
      const noneChipIdOnly = activeEnv.container.findAll(
        (el) => el.classList.contains('nc-basecamp-loadout-chip') && el.dataset.relicId === '',
      )[0]!;
      const relicChipIdOnly = activeEnv.container.findAll(
        (el) => el.dataset.relicId === 'relic_night_lantern',
      )[0]!;
      expect(noneChipIdOnly.classList.contains('nc-basecamp-loadout-chip--selected')).toBe(false);
      expect(noneChipIdOnly.getAttribute('aria-pressed')).toBe('false');
      expect(relicChipIdOnly.classList.contains('nc-basecamp-loadout-chip--selected')).toBe(true);
      expect(relicChipIdOnly.getAttribute('aria-pressed')).toBe('true');
    } finally {
      ctrl.destroy();
    }
  });

  it('[48d9069a P2-4] bounds sparse 1e7 arrays and blocks Array.prototype[0] & prototype inheritance across starters, selectedStarterIds, newlyBoundBeasts, and unlockNotices', () => {
    activeEnv = installFakeDom();
    const baseView = buildBaseCampView({
      content: CONTENT_PACK,
      meta: createDefaultMetaProgress(CONTENT_PACK),
    });
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });
    const arrayProto = Array.prototype as unknown as Record<number, unknown>;
    const origProto0 = Object.getOwnPropertyDescriptor(arrayProto, 0);
    try {
      // 1. Object-typed Array.prototype[0] pollution + sparse 1e7 arrays for starters, newlyBoundBeasts, unlockNotices
      const validStarter = baseView.starters[0]!;
      const sparseStarters = new Array(1e7);
      sparseStarters[1] = validStarter;
      // Inherited speciesId on prototype must be ignored
      sparseStarters[2] = Object.create({
        ...validStarter,
        speciesId: 'proto_inherited_starter',
        name: '原型偷渡兽',
        state: 'unlocked',
      });

      const sparseHarvestBeasts = new Array(1e7);
      sparseHarvestBeasts[1] = {
        speciesId: 'seal_stele',
        name: '碑印兽',
        clan: 'seal',
        element: 'earth',
      };
      sparseHarvestBeasts[2] = Object.create({
        speciesId: 'proto_harvest_beast',
        name: '原型收获兽',
        clan: 'echo',
        element: 'water',
      });

      const sparseUnlockNotices = new Array(1e7);
      sparseUnlockNotices[1] = {
        id: 'notice_real_1',
        kind: 'starting_relic',
        title: '真实解锁遗物',
        detail: '首夜达标',
      };
      sparseUnlockNotices[2] = Object.create({
        id: 'proto_notice',
        kind: 'starting_relic',
        title: '原型偷渡解锁',
        detail: '不应显示',
      });

      const sparseSelectedIds = new Array(1e7);
      sparseSelectedIds[1] = validStarter.speciesId;

      Object.defineProperty(arrayProto, 0, {
        value: {
          ...validStarter,
          speciesId: 'proto0_poison_beast',
          name: '槽零污染兽',
          id: 'proto0_poison_notice',
          title: '槽零污染解锁',
          detail: '污染',
          kind: 'starting_relic',
          state: 'unlocked',
        },
        configurable: true,
        writable: true,
        enumerable: false,
      });

      const lastRunWithSparse = {
        outcome: 'defeat' as const,
        floorReached: 2,
        maxFloor: 5,
        turns: 24,
        battlesWon: 3,
        relicsCollected: 1,
        pactsAttempted: 2,
        pactsSucceeded: 1,
        newlyBoundSpecies: ['碑印兽'],
        newlyBoundBeasts: sparseHarvestBeasts,
        unlockNotices: sparseUnlockNotices,
        codexBoundBefore: 3,
        codexBoundAfter: 4,
        codexTotalSpecies: baseView.codexTotalSpecies,
        bonusPctBefore: 0.4,
        bonusPctAfter: 0.5,
      };

      const t0 = performance.now();
      ctrl.update(
        {
          ...baseView,
          starters: sparseStarters as unknown as BaseCampView['starters'],
          selectedStarterIds: sparseSelectedIds as unknown as BaseCampView['selectedStarterIds'],
          lastRun: lastRunWithSparse as unknown as BaseCampView['lastRun'],
        },
        { isPreview: false, reducedMotion: true },
      );
      const elapsedObjMs = performance.now() - t0;
      expect(elapsedObjMs).toBeLessThan(200);

      const textObj = activeEnv.container.textContent;
      expect(textObj).toContain(validStarter.name);
      expect(textObj).toContain('碑印兽');
      expect(textObj).toContain('真实解锁遗物');
      expect(textObj).not.toContain('槽零污染兽');
      expect(textObj).not.toContain('槽零污染解锁');
      expect(textObj).not.toContain('原型偷渡兽');
      expect(textObj).not.toContain('原型收获兽');
      expect(textObj).not.toContain('原型偷渡解锁');

      // 2. String-typed Array.prototype[0] pollution on sparse 1e7 selectedStarterIds
      Object.defineProperty(arrayProto, 0, {
        value: baseView.starters[1]!.speciesId,
        configurable: true,
        writable: true,
        enumerable: false,
      });
      const sparseSelectedOnly1 = new Array(1e7);
      sparseSelectedOnly1[1] = validStarter.speciesId;
      const t1 = performance.now();
      ctrl.update(
        {
          ...baseView,
          selectedStarterIds: sparseSelectedOnly1 as unknown as BaseCampView['selectedStarterIds'],
          lastRun: null,
        },
        { isPreview: false, reducedMotion: true },
      );
      const elapsedStrMs = performance.now() - t1;
      expect(elapsedStrMs).toBeLessThan(200);

      // Only slot 1 (validStarter) should be selected; Array.prototype[0] starter must NOT be pulled into selected slots
      const filledSlots = activeEnv.container.findAll((el) =>
        el.classList.contains('nc-basecamp-slot--filled'),
      );
      expect(filledSlots.length).toBe(1);
      expect(filledSlots[0]!.textContent).toContain(validStarter.name);
      expect(filledSlots[0]!.textContent).not.toContain(baseView.starters[1]!.name);

      // 3. Prototype-inherited starters/selectedStarterIds/newlyBoundBeasts/unlockNotices on view/lastRun itself must be ignored
      const inheritedView = Object.create({
        starters: baseView.starters,
        selectedStarterIds: baseView.selectedStarterIds,
      }) as Record<string, unknown>;
      inheritedView.codexBoundCount = 0;
      inheritedView.codexTotalSpecies = baseView.codexTotalSpecies;
      inheritedView.globalBonusPct = 0;
      inheritedView.globalBonusSummary = baseView.globalBonusSummary;
      inheritedView.runsAttempted = 0;
      inheritedView.runsCompleted = 0;
      inheritedView.bestFloor = 0;
      inheritedView.maxPartySize = 3;
      inheritedView.defaultStarterIds = [];
      inheritedView.unlockedCount = 0;
      inheritedView.lockedCount = 0;
      inheritedView.lastRun = Object.create({
        newlyBoundBeasts: [{ speciesId: 'seal_stele', name: '继承收获兽', clan: 'seal', element: 'earth' }],
        unlockNotices: [{ id: 'inh_n', kind: 'starting_relic', title: '继承解锁', detail: '无' }],
      });
      ctrl.update(inheritedView as unknown as BaseCampView, { isPreview: false, reducedMotion: true });
      expect(
        activeEnv.container.findAll((el) => el.classList.contains('nc-basecamp-slot--filled')).length,
      ).toBe(0);
      expect(activeEnv.container.textContent).not.toContain('继承收获兽');
      expect(activeEnv.container.textContent).not.toContain('继承解锁');
    } finally {
      if (origProto0 === undefined) {
        delete arrayProto[0];
      } else {
        Object.defineProperty(arrayProto, 0, origProto0);
      }
      ctrl.destroy();
    }
  });

  it('[9f2edc4f P2-4 & P2-5] isolates prototype-inherited view.lastRun, aligns own starter.state across dedup & render, and bounds explicit starters arg in resolveVisibleSelectedStarterIds', () => {
    activeEnv = installFakeDom();
    const baseView = buildBaseCampView({
      content: CONTENT_PACK,
      meta: createDefaultMetaProgress(CONTENT_PACK),
    });
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });
    const arrayProto = Array.prototype as unknown as Record<number, unknown>;
    const origProto0 = Object.getOwnPropertyDescriptor(arrayProto, 0);
    try {
      // 1. [P2-4a] view inherits lastRun from prototype -> renderHarvest & onboarding guide MUST ignore it
      const protoLastRun = {
        outcome: 'defeat' as const,
        floorReached: 2,
        maxFloor: 5,
        turns: 20,
        battlesWon: 3,
        relicsCollected: 1,
        pactsAttempted: 2,
        pactsSucceeded: 1,
        newlyBoundSpecies: ['原型偷渡兽'],
        newlyBoundBeasts: [
          { speciesId: 'seal_stele', name: '原型偷渡兽', clan: 'seal', element: 'earth' },
        ],
        unlockNotices: [
          { id: 'proto_n1', kind: 'starting_relic', title: '原型偷渡解锁', detail: '不应出现' },
        ],
        codexBoundBefore: 3,
        codexBoundAfter: 4,
        codexTotalSpecies: baseView.codexTotalSpecies,
        bonusPctBefore: 0.4,
        bonusPctAfter: 0.5,
      };
      const viewWithInheritedLastRun = Object.assign(Object.create({ lastRun: protoLastRun }), {
        ...baseView,
      }) as Record<string, unknown>;
      delete viewWithInheritedLastRun.lastRun;
      ctrl.update(viewWithInheritedLastRun as unknown as BaseCampView, {
        isPreview: false,
        reducedMotion: true,
      });
      expect(activeEnv.container.textContent).not.toContain('原型偷渡兽');
      expect(activeEnv.container.textContent).not.toContain('原型偷渡解锁');

      // 2. [P2-4b] own lastRun with prototype-inherited newlyBoundBeasts must NOT trigger false hasZeroNewlyBound guide
      const ownLastRunInheritedBeasts = Object.assign(
        Object.create({
          newlyBoundBeasts: [
            { speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth' },
          ],
        }),
        { outcome: 'defeat', floorReached: 1, maxFloor: 5 },
      );
      const guideWithInheritedBeasts = resolveBaseCampOnboardingGuide({
        ...baseView,
        runsAttempted: 1,
        codexBoundCount: 0,
        lastRun: ownLastRunInheritedBeasts as unknown as BaseCampView['lastRun'],
      });
      expect(guideWithInheritedBeasts ?? '').not.toContain('本局尚未结契新夜兽');

      // 3. [P2-5a] Duplicate starter where first entry only inherits state='locked' on prototype and second is own unlocked -> MUST NOT be locked!
      const realStarter = baseView.starters[0]!;
      const protoLockedFirst = Object.assign(
        Object.create({ state: 'locked' }),
        {
          ...realStarter,
        },
      ) as Record<string, unknown>;
      delete protoLockedFirst.state;
      const ownUnlockedSecond = {
        ...realStarter,
        state: 'unlocked' as const,
      };
      ctrl.update(
        {
          ...baseView,
          starters: [
            protoLockedFirst as unknown as BaseCampStarterOptionView,
            ownUnlockedSecond,
          ],
          selectedStarterIds: [realStarter.speciesId],
          unlockedCount: 1,
          lockedCount: 0,
          lastRun: null,
        },
        { isPreview: false, reducedMotion: true },
      );
      const filledSlots = activeEnv.container.findAll((el) =>
        el.classList.contains('nc-basecamp-slot--filled'),
      );
      expect(filledSlots.length).toBe(1);
      expect(filledSlots[0]!.textContent).toContain(realStarter.name);

      // 3b. [9f2edc4f R2 P2-3] Swapping prototype-inherited vs own state='unlocked' across two starters keeps
      //     effective starterCounts identical ({ unlockedCount: 1, lockedCount: 1 }); computeRosterSignature MUST
      //     use readOwnStarterState(s) rather than safeString(s.state) so the roster re-renders instead of stalling!
      const secondStarter = baseView.starters[1]!;
      const makeProtoUnlocked = (s: BaseCampStarterOptionView): BaseCampStarterOptionView => {
        const obj = Object.assign(Object.create({ state: 'unlocked' }), { ...s }) as Record<
          string,
          unknown
        >;
        delete obj.state;
        return obj as unknown as BaseCampStarterOptionView;
      };
      ctrl.update(
        {
          ...baseView,
          starters: [
            makeProtoUnlocked(realStarter),
            { ...secondStarter, state: 'unlocked' },
          ],
          selectedStarterIds: [],
          unlockedCount: 1,
          lockedCount: 1,
          lastRun: null,
        },
        { isPreview: false, reducedMotion: true },
      );
      const cardsFrame1 = activeEnv.container.findAll((el) =>
        el.classList.contains('nc-starter-card'),
      );
      expect(cardsFrame1.length).toBe(2);
      const realCardFrame1 = cardsFrame1.find((el) => el.textContent.includes(realStarter.name))!;
      const secondCardFrame1 = cardsFrame1.find((el) => el.textContent.includes(secondStarter.name))!;
      expect(realCardFrame1.classList.contains('nc-starter-card--locked')).toBe(true);
      expect(secondCardFrame1.classList.contains('nc-starter-card--unlocked')).toBe(true);

      // Frame 2: swap own vs prototype state — counts stay 1 unlocked / 1 locked, safeString(s.state) stays 'unlocked' for both!
      ctrl.update(
        {
          ...baseView,
          starters: [
            { ...realStarter, state: 'unlocked' },
            makeProtoUnlocked(secondStarter),
          ],
          selectedStarterIds: [],
          unlockedCount: 1,
          lockedCount: 1,
          lastRun: null,
        },
        { isPreview: false, reducedMotion: true },
      );
      const cardsFrame2 = activeEnv.container.findAll((el) =>
        el.classList.contains('nc-starter-card'),
      );
      expect(cardsFrame2.length).toBe(2);
      const realCardFrame2 = cardsFrame2.find((el) => el.textContent.includes(realStarter.name))!;
      const secondCardFrame2 = cardsFrame2.find((el) => el.textContent.includes(secondStarter.name))!;
      expect(realCardFrame2.classList.contains('nc-starter-card--unlocked')).toBe(true);
      expect(secondCardFrame2.classList.contains('nc-starter-card--locked')).toBe(true);

      // 4. [P2-5b] Exported resolveVisibleSelectedStarterIds(view, explicitStarters) bounds 1e7 sparse array & blocks Array.prototype[0]
      Object.defineProperty(arrayProto, 0, {
        value: { ...realStarter, speciesId: 'proto0_starter', state: 'unlocked' },
        configurable: true,
        writable: true,
        enumerable: false,
      });
      const sparseExplicit = new Array<BaseCampStarterOptionView>(1e7);
      sparseExplicit[1] = ownUnlockedSecond;
      const t0 = performance.now();
      const visible = resolveVisibleSelectedStarterIds(
        {
          ...baseView,
          selectedStarterIds: ['proto0_starter', realStarter.speciesId],
        },
        sparseExplicit,
      );
      expect(performance.now() - t0).toBeLessThan(200);
      expect(visible).toEqual([realStarter.speciesId]);
    } finally {
      if (origProto0 === undefined) {
        delete arrayProto[0];
      } else {
        Object.defineProperty(arrayProto, 0, origProto0);
      }
      ctrl.destroy();
    }
  });

  it('[acf76e8f P0-1] survives Symbol fields on starters/harvest, clamps 1e25 stats & bonusPct, and isolates prototype-inherited view/starter fields', () => {
    activeEnv = installFakeDom();
    const baseView = buildBaseCampView({
      content: CONTENT_PACK,
      meta: createDefaultMetaProgress(CONTENT_PACK),
    });
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });
    try {
      const s0 = baseView.starters[0]!;
      const s1 = baseView.starters[1]!;
      const symUnlockedStarter = {
        ...s0,
        state: 'selected' as const,
        clan: Symbol('clan_u') as unknown as BaseCampStarterOptionView['clan'],
        element: Symbol('el_u') as unknown as BaseCampStarterOptionView['element'],
        rarity: Symbol('rar_u') as unknown as BaseCampStarterOptionView['rarity'],
        selectedSlotNumber: Symbol('slot_u') as unknown as BaseCampStarterOptionView['selectedSlotNumber'],
        habitatLabel: Symbol('hab_u') as unknown as string,
        name: Symbol('name_u') as unknown as string,
        roleLabel: Symbol('role_u') as unknown as string,
        maxHp: 1e25,
        atk: 1e25,
        def: 1e25,
        spd: 1e25,
      };
      const symLockedStarter = {
        ...s1,
        state: 'locked' as const,
        discovered: true,
        clan: Symbol('clan_l') as unknown as BaseCampStarterOptionView['clan'],
        element: Symbol('el_l') as unknown as BaseCampStarterOptionView['element'],
        rarity: Symbol('rar_l') as unknown as BaseCampStarterOptionView['rarity'],
        habitatLabel: Symbol('hab_l') as unknown as string,
        name: Symbol('name_l') as unknown as string,
        roleLabel: Symbol('role_l') as unknown as string,
        unlockConditionLabel: Symbol('cond_l') as unknown as string,
        unlockProgressLabel: Symbol('prog_l') as unknown as string,
      };
      const symLastRun = {
        outcome: 'defeat' as const,
        floorReached: 1e25,
        maxFloor: 1e25,
        turns: 1e25,
        battlesWon: 1e25,
        relicsCollected: 1e25,
        pactsAttempted: 1,
        pactsSucceeded: 1,
        newlyBoundSpecies: ['测试兽'],
        newlyBoundBeasts: [
          {
            speciesId: s0.speciesId,
            name: Symbol('beast_n') as unknown as string,
            clan: Symbol('beast_c') as unknown as BaseCampStarterOptionView['clan'],
            element: Symbol('beast_e') as unknown as BaseCampStarterOptionView['element'],
          },
        ],
        unlockNotices: [],
        codexBoundBefore: 1,
        codexBoundAfter: 2,
        codexTotal: 84,
        bonusPctBefore: 0.4,
        bonusPctAfter: 1e25,
        bonusDeltaLabel: '+0.1%',
      };

      expect(() =>
        ctrl.update(
          {
            ...baseView,
            runsAttempted: 1e25,
            runsCompleted: 1e25,
            bestFloor: 1e25,
            codexBoundCount: 1e25,
            codexTotalSpecies: 1e25,
            globalBonusPct: 1e25,
            starters: [symUnlockedStarter, symLockedStarter],
            selectedStarterIds: [s0.speciesId],
            unlockedCount: 1,
            lockedCount: 1,
            lastRun: symLastRun,
          },
          { isPreview: false, reducedMotion: true },
        ),
      ).not.toThrow();

      const renderedText = activeEnv.container.textContent;
      expect(renderedText).not.toMatch(/\d+e\+\d+/i);
      expect(renderedText).not.toContain('Symbol(');

      // Prototype-inherited header stats & starter strings must NOT leak through Object.create(proto)
      const protoStarter = Object.create({
        name: '原型偷渡兽名',
        habitatLabel: '原型栖息地',
        roleLabel: '原型定位',
        unlockConditionLabel: '原型解锁条件',
        clan: 'echo',
        element: 'water',
      }) as Record<string, unknown>;
      protoStarter.speciesId = s0.speciesId;
      protoStarter.state = 'unlocked';
      protoStarter.discovered = true;
      protoStarter.maxHp = 40;
      protoStarter.atk = 10;
      protoStarter.def = 8;
      protoStarter.spd = 9;

      const protoView = Object.create({
        runsAttempted: 88,
        runsCompleted: 77,
        bestFloor: 5,
        codexBoundCount: 66,
        globalBonusPct: 12.5,
      }) as Record<string, unknown>;
      protoView.codexTotalSpecies = 84;
      protoView.globalBonusSummary = '全队属性 +0%';
      protoView.maxPartySize = 3;
      protoView.defaultStarterIds = [];
      protoView.starters = [protoStarter];
      protoView.selectedStarterIds = [s0.speciesId];
      protoView.unlockedCount = 1;
      protoView.lockedCount = 0;
      protoView.lastRun = null;

      expect(() =>
        ctrl.update(protoView as unknown as BaseCampView, {
          isPreview: false,
          reducedMotion: true,
        }),
      ).not.toThrow();

      const protoText = activeEnv.container.textContent;
      expect(protoText).toContain('已潜 0 局 · 通关 0 局 · 最高第 0 层');
      expect(protoText).not.toContain('已潜 88 局');
      expect(protoText).not.toContain('原型偷渡兽名');
      expect(protoText).not.toContain('原型栖息地');
      expect(protoText).not.toContain('原型定位');

      // [74019aa4 P2-1 & acf76e8f P2-1] Prototype-inherited starter state='unlocked' with own unlockedJustNow=true
      // MUST NOT trigger false "✦ 新首发已解锁" onboarding guide, and prototype-inherited harvest/squad/roster fields
      // MUST NOT leak into DOM!
      const protoJustUnlocked = Object.assign(
        Object.create({ state: 'unlocked', clan: 'echo', element: 'water' }),
        {
          ...s0,
          unlockedJustNow: true,
        },
      ) as Record<string, unknown>;
      delete protoJustUnlocked.state;
      delete protoJustUnlocked.clan;
      delete protoJustUnlocked.element;

      const protoLastRun = Object.create({
        outcome: 'victory',
        floorReached: 5,
        maxFloor: 5,
        battlesWon: 9,
        relicsCollected: 4,
        bonusDeltaLabel: '+9.9%',
      }) as Record<string, unknown>;
      protoLastRun.newlyBoundBeasts = [
        Object.assign(
          Object.create({ name: '原型收获兽名', clan: 'echo', element: 'water' }),
          { speciesId: s0.speciesId },
        ),
      ];
      protoLastRun.unlockNotices = [
        Object.assign(
          Object.create({ kind: 'starter', detail: '原型详情泄漏' }),
          { id: 'own_n1', title: '自有标题' },
        ),
      ];

      ctrl.update(
        {
          ...baseView,
          runsAttempted: 1,
          starters: [
            protoJustUnlocked as unknown as BaseCampStarterOptionView,
            { ...s1, state: 'unlocked' },
          ],
          selectedStarterIds: [s1.speciesId],
          unlockedCount: 1,
          lockedCount: 1,
          lastRun: protoLastRun as unknown as BaseCampView['lastRun'],
        },
        { isPreview: false, reducedMotion: true },
      );

      const guideText = activeEnv.container.findByClass('nc-basecamp-first-guide-text')!.textContent;
      expect(guideText).not.toContain('新首发已解锁');
      const harvestText = activeEnv.container.findByClass('nc-basecamp-harvest')!.textContent;
      expect(harvestText).not.toContain('凯旋归夜');
      expect(harvestText).not.toContain('第 5/5 层');
      expect(harvestText).not.toContain('+9.9%');
      expect(harvestText).not.toContain('原型收获兽名');
      expect(harvestText).not.toContain('原型详情泄漏');

      // [a6527b8e B-P1-2] Prototype-inherited codexBoundCount on view MUST NOT leak into
      // resolveBaseCampOnboardingGuideWithData when runsAttempted === 1 (own) and codexBoundCount is missing!
      const protoBoundCountView = Object.create({
        codexBoundCount: 66,
      }) as Record<string, unknown>;
      protoBoundCountView.codexTotalSpecies = 84;
      protoBoundCountView.globalBonusPct = 0;
      protoBoundCountView.globalBonusSummary = '全队属性 +0%';
      protoBoundCountView.bestFloor = 1;
      protoBoundCountView.runsAttempted = 1;
      protoBoundCountView.runsCompleted = 0;
      protoBoundCountView.maxPartySize = 3;
      protoBoundCountView.defaultStarterIds = [s0.speciesId];
      protoBoundCountView.starters = [
        { ...s0, state: 'unlocked', unlockedJustNow: false },
        { ...s1, state: 'unlocked', unlockedJustNow: false },
      ];
      protoBoundCountView.selectedStarterIds = [s0.speciesId];
      protoBoundCountView.unlockedCount = 2;
      protoBoundCountView.lockedCount = 0;
      protoBoundCountView.lastRun = null;

      ctrl.update(protoBoundCountView as unknown as BaseCampView, {
        isPreview: false,
        reducedMotion: true,
      });
      const protoBoundGuide = activeEnv.container.findByClass('nc-basecamp-first-guide-text')!.textContent;
      expect(protoBoundGuide).not.toContain('兽谱共鸣已永久生效');
      expect(protoBoundGuide).toContain('当前兽谱尚未收录夜兽');
    } finally {
      ctrl.destroy();
    }
  });

  it('[d47222b2 P1-1, P1-2, P1-4] update(null) short-circuits with 0 DOM writes when closed, renderLoadout respects selectedDifficultyId & deduplicates options, and focus restore survives missing classList/shell.contains', () => {
    activeEnv = installFakeDom();
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onSelectDifficulty: vi.fn(),
      onSelectStartingRelic: vi.fn(),
      onStartRun: vi.fn(),
    });
    try {
      // 1. [P1-1] Initial closed state: update(null) MUST do strictly 0 DOM writes
      activeEnv.container.resetWritesRecursive();
      ctrl.update(null);
      expect(
        activeEnv.container.totalWritesRecursive(),
        'P1-1 initial closed update(null) writes',
      ).toBe(0);

      // 2. [P1-2] renderLoadout deduplicates duplicate relic/difficulty IDs AND obeys selectedDifficultyId over stale diff.selected flags
      const baseView = makeRelicView({ runsAttempted: 1 });
      const conflictingLoadoutView: BaseCampView = {
        ...baseView,
        selectedDifficultyId: 'ashen',
        difficultyOptions: [
          {
            id: 'standard',
            name: '常规夜行',
            description: '标准难度',
            badgeLabel: null,
            unlocked: true,
            selected: true,
            conditionLabel: '默认已解锁',
            progressLabel: null,
          },
          {
            id: 'standard',
            name: '重复常规夜行',
            description: '重复项',
            badgeLabel: null,
            unlocked: true,
            selected: true,
            conditionLabel: '默认已解锁',
            progressLabel: null,
          },
          {
            id: 'ashen',
            name: '余烬难行',
            description: '进阶难度',
            badgeLabel: '进阶',
            unlocked: true,
            selected: false,
            conditionLabel: '已解锁',
            progressLabel: null,
          },
        ],
        startingRelicOptions: [
          makeRelicOption({ id: 'relic_night_lantern', name: '夜巡竹灯', unlocked: true, selected: false }),
          makeRelicOption({ id: 'relic_night_lantern', name: '重复夜巡竹灯', unlocked: true, selected: true }),
        ],
        selectedStartingRelicId: null,
      };
      ctrl.update(conflictingLoadoutView, { isPreview: false, reducedMotion: true });

      const diffChips = activeEnv.container
        .findAll((el) => el.dataset.difficultyId !== undefined);
      expect(diffChips.map((el) => el.dataset.difficultyId)).toEqual(['standard', 'ashen']);
      const stdChip = diffChips.find((el) => el.dataset.difficultyId === 'standard')!;
      const ashenChip = diffChips.find((el) => el.dataset.difficultyId === 'ashen')!;
      expect(ashenChip.classList.contains('nc-basecamp-loadout-chip--selected')).toBe(true);
      expect(ashenChip.getAttribute('aria-pressed')).toBe('true');
      expect(stdChip.classList.contains('nc-basecamp-loadout-chip--selected')).toBe(false);
      expect(stdChip.getAttribute('aria-pressed')).toBe('false');
      const detailEl = activeEnv.container.findByClass('nc-basecamp-loadout-detail')!;
      expect(detailEl.textContent).toContain('余烬难行');

      const relicChips = activeEnv.container
        .findAll((el) => el.dataset.relicId !== undefined && el.dataset.relicId !== '');
      expect(relicChips.map((el) => el.dataset.relicId)).toEqual(['relic_night_lantern']);

      // 3. [P1-4] Focus restore survives minimal mock buttons lacking classList and shell lacking contains
      const shell = activeEnv.container.findByClass('nc-basecamp-shell')!;
      const origContains = (shell as unknown as { contains?: unknown }).contains;
      const origQueryAll = (shell as unknown as { querySelectorAll?: unknown }).querySelectorAll;
      try {
        const focusedCard = activeEnv.container.findAll(
          (el) => el.classList.contains('nc-starter-card') && Boolean(el.dataset.speciesId),
        )[0]!;
        (globalThis.document as unknown as { activeElement: unknown }).activeElement = focusedCard;
        const minimalBtn = {
          disabled: false,
          hidden: false,
          className: 'nc-starter-card',
          dataset: { speciesId: focusedCard.dataset.speciesId },
          focus: vi.fn(),
        };
        (shell as unknown as { querySelectorAll: unknown }).querySelectorAll = () => [minimalBtn];
        // Detach current activeElement so focusLost triggers minimalBtn lookup without classList
        Object.defineProperty(focusedCard, 'isConnected', { value: false, configurable: true });
        expect(() =>
          ctrl.update(conflictingLoadoutView, { isPreview: false, reducedMotion: true }),
        ).not.toThrow();
        expect(minimalBtn.focus).toHaveBeenCalledTimes(1);

        // Missing shell.contains must not throw either
        Object.defineProperty(shell, 'contains', { value: undefined, configurable: true });
        expect(() =>
          ctrl.update(conflictingLoadoutView, { isPreview: false, reducedMotion: true }),
        ).not.toThrow();
      } finally {
        Object.defineProperty(shell, 'contains', { value: origContains, configurable: true });
        (shell as unknown as { querySelectorAll: unknown }).querySelectorAll = origQueryAll;
      }

      // 4. [P1-1] Closing via update(null) cleans once; subsequent update(null) does strictly 0 DOM writes
      ctrl.update(null);
      expect(ctrl.isOpen()).toBe(false);
      activeEnv.container.resetWritesRecursive();
      ctrl.update(null);
      ctrl.update(null);
      expect(
        activeEnv.container.totalWritesRecursive(),
        'P1-1 repeated closed update(null) writes',
      ).toBe(0);
    } finally {
      ctrl.destroy();
    }
  });

  it('[0c3837ef P2-1] never treats a locked difficulty as active in default detail when all difficultyOptions are unlocked: false', () => {
    activeEnv = installFakeDom();
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onSelectDifficulty: vi.fn(),
      onSelectStartingRelic: vi.fn(),
      onStartRun: vi.fn(),
    });
    try {
      const baseView = makeRelicView({ runsAttempted: 1 });
      const lockedDiffOnly = [
        {
          id: 'ashen',
          name: '余烬难行',
          description: '敌兽攻防 +20%',
          badgeLabel: '进阶',
          unlocked: false,
          selected: false,
          conditionLabel: '需首通第 5 层',
          progressLabel: '0/1',
        },
      ] as const;

      // Case A: all difficulties locked, no starting relic selected
      ctrl.update(
        {
          ...baseView,
          selectedDifficultyId: 'ashen',
          difficultyOptions: [...lockedDiffOnly],
          startingRelicOptions: [],
          selectedStartingRelicId: null,
        },
        { isPreview: false, reducedMotion: true },
      );

      const chip = activeEnv.container.findAll((el) => el.dataset.difficultyId === 'ashen')[0]!;
      expect(chip.getAttribute('aria-pressed')).toBe('false');
      expect(chip.classList.contains('nc-basecamp-loadout-chip--selected')).toBe(false);
      expect(chip.classList.contains('nc-basecamp-loadout-chip--locked')).toBe(true);

      const detailEl = activeEnv.container.findByClass('nc-basecamp-loadout-detail')!;
      expect(detailEl.textContent).not.toContain('敌兽攻防 +20%');
      expect(detailEl.textContent).toContain('点击或聚焦难度与开局遗物');
      expect(detailEl.classList.contains('nc-basecamp-loadout-detail--locked')).toBe(false);

      // Hover locked chip shows locked hint, mouseleave restores clean guidance (not active locked diff)
      for (const entry of [...chip.listeners]) {
        if (entry.type === 'mouseenter') entry.listener({ target: chip });
      }
      expect(detailEl.textContent).toContain('未解锁');
      expect(detailEl.classList.contains('nc-basecamp-loadout-detail--locked')).toBe(true);
      for (const entry of [...chip.listeners]) {
        if (entry.type === 'mouseleave') entry.listener({ target: chip });
      }
      expect(detailEl.textContent).not.toContain('敌兽攻防 +20%');
      expect(detailEl.textContent).toContain('点击或聚焦难度与开局遗物');
      expect(detailEl.classList.contains('nc-basecamp-loadout-detail--locked')).toBe(false);

      // Case B: all difficulties locked, WITH an unlocked starting relic selected -> must show relic-only summary (no "余烬难行 · 遗物：...")
      ctrl.update(
        {
          ...baseView,
          selectedDifficultyId: 'ashen',
          difficultyOptions: [...lockedDiffOnly],
          startingRelicOptions: [
            makeRelicOption({ id: 'relic_night_lantern', name: '夜巡竹灯', unlocked: true, selected: true }),
          ],
          selectedStartingRelicId: 'relic_night_lantern',
        },
        { isPreview: false, reducedMotion: true },
      );
      const detailElWithRelic = activeEnv.container.findByClass('nc-basecamp-loadout-detail')!;
      expect(detailElWithRelic.textContent).toContain('开局遗物：夜巡竹灯');
      expect(detailElWithRelic.textContent).not.toContain('余烬难行');
    } finally {
      ctrl.destroy();
    }
  });

  it('[0c3837ef P1-2 / P2-2] survives full-tree minimal mock DOM (no classList/removeAttribute/replaceChildren/remove/style/contains/getContext & no global DOM constructors) across mount, update, close, and destroy', () => {
    const GLOBAL_KEYS = [
      'document',
      'window',
      'HTMLElement',
      'Element',
      'HTMLButtonElement',
      'Node',
      'HTMLCanvasElement',
    ] as const;
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const key of GLOBAL_KEYS) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    interface MinimalEl {
      readonly tagName: string;
      id: string;
      type: string;
      tabIndex: number;
      hidden: boolean;
      disabled: boolean;
      className: string;
      textContent: string;
      width: number;
      height: number;
      parentNode: MinimalEl | null;
      readonly dataset: Record<string, string | undefined>;
      readonly attributes: Map<string, string>;
      readonly children: MinimalEl[];
      appendChild(child: MinimalEl): MinimalEl;
      removeChild(child: MinimalEl): MinimalEl;
      setAttribute(name: string, val: string): void;
      getAttribute(name: string): string | null;
      addEventListener(): void;
      removeEventListener(): void;
      querySelectorAll(): MinimalEl[];
    }

    const createMinEl = (tag: string): MinimalEl => {
      const el: MinimalEl = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        tabIndex: -1,
        hidden: false,
        disabled: false,
        className: '',
        textContent: '',
        width: 0,
        height: 0,
        parentNode: null,
        dataset: {},
        attributes: new Map(),
        children: [],
        appendChild(child: MinimalEl): MinimalEl {
          if (child.parentNode && child.parentNode !== el) {
            child.parentNode.removeChild(child);
          }
          child.parentNode = el;
          el.children.push(child);
          return child;
        },
        removeChild(child: MinimalEl): MinimalEl {
          const idx = el.children.indexOf(child);
          if (idx >= 0) {
            el.children.splice(idx, 1);
            child.parentNode = null;
          }
          return child;
        },
        setAttribute(name: string, val: string): void {
          el.attributes.set(name, String(val));
        },
        getAttribute(name: string): string | null {
          return el.attributes.get(name) ?? null;
        },
        addEventListener() {},
        removeEventListener() {},
        querySelectorAll() {
          return [];
        },
      };
      return el;
    };

    try {
      const host = createMinEl('div');
      Object.defineProperty(globalThis, 'document', {
        value: {
          activeElement: null,
          createElement: (tag: string) => createMinEl(tag),
          addEventListener() {},
          removeEventListener() {},
        },
        configurable: true,
        writable: true,
      });
      for (const k of ['window', 'HTMLElement', 'Element', 'HTMLButtonElement', 'Node', 'HTMLCanvasElement'] as const) {
        Object.defineProperty(globalThis, k, { value: undefined, configurable: true, writable: true });
      }

      const ctrl = mountBaseCampOverlay(host as unknown as HTMLElement, {
        onSelectDifficulty: vi.fn(),
        onSelectStartingRelic: vi.fn(),
        onStartRun: vi.fn(),
      });
      const view = makeRelicView({
        runsAttempted: 1,
        lastRun: {
          outcome: 'defeat',
          floorReached: 2,
          maxFloor: 5,
          battlesWon: 3,
          relicsCollected: 2,
          newlyBoundBeasts: [
            { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' },
          ],
          codexBoundBefore: 0,
          codexBoundAfter: 1,
          codexTotal: CONTENT_PACK.species.length,
          bonusPctAfter: 0.3,
          bonusDeltaLabel: '+0.3%',
          unlockNotices: [
            { kind: 'milestone', id: 'relic_night_lantern', title: '✦ 夜巡竹灯', detail: '已解锁' },
          ],
        },
      });

      expect(() => ctrl.update(view, { isPreview: false, reducedMotion: true })).not.toThrow();
      expect(ctrl.isOpen()).toBe(true);
      expect(() => ctrl.update(null)).not.toThrow();
      expect(ctrl.isOpen()).toBe(false);
      expect(() => ctrl.destroy()).not.toThrow();
      expect(host.children.length).toBe(0);
    } finally {
      for (const [key, desc] of saved) {
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    }
  });

  it('enforces static source hygiene on src/ui/baseCampOverlay.ts (zero Math.random, .title.length, forbidden terms, or slang)', () => {
    const src = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/baseCampOverlay.ts'), 'utf8');
    expect(src).not.toContain('Math.random');
    expect(src).not.toContain('.title.length');
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toMatch(SLANG_RE);
    expect(src).not.toMatch(FALSE_OPTION_B_HP_RE);
    expect(src).not.toContain('三选一');
    expect(src).not.toContain('地牢');
  });
});

// =============================================================================
// [W20] BaseCamp Controls Clarity: Hover Tooltips, Accessible Labels, 0-Write & Minimal Mock DOM
// =============================================================================

describe('[W20] BaseCamp controls hover tooltips, accessible labels, 0-write memoization & minimal mock DOM', () => {
  function assertCleanControlCopy(text: string, label: string): void {
    expect(text.length, `${label} should be non-empty`).toBeGreaterThan(0);
    expect(findForbiddenTerm(text), `${label} contains forbidden term`).toBeNull();
    expect(text, `${label} contains 三选一`).not.toContain('三选一');
    expect(text, `${label} contains 地牢`).not.toContain('地牢');
    expect(text, `${label} contains modern slang`).not.toMatch(SLANG_RE);
    expect(text, `${label} contains false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
    expect(text, `${label} contains English stat abbrev`).not.toMatch(ENG_STAT_RE);
    expect(text, `${label} contains Western star ★`).not.toContain('★');
    expect(text, `${label} leaks runtime/prototype token`).not.toMatch(LEAK_TOKEN_RE);
  }

  it('equips mount-once Chinese tooltips & aria-labels on codexBtn, firstGuideDismissBtn, 3 availability chips & 5 clan chips while preserving locked labels', () => {
    activeEnv = installFakeDom();
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onOpenCodex: vi.fn(),
      onOpenChronicle: vi.fn(),
      onStartRun: vi.fn(),
      onResetDefaultSquad: vi.fn(),
    });
    try {
      const codexBtn = activeEnv.container.findByClass('nc-basecamp-codex-btn')!;
      const chronicleBtn = activeEnv.container.findByClass('nc-basecamp-chronicle-btn')!;
      const harvestSkipBtn = activeEnv.container.findByClass('nc-basecamp-harvest-skip')!;
      const dismissBtn = activeEnv.container.findByClass('nc-basecamp-first-guide-dismiss')!;

      // Locked labels remain untouched
      expect(chronicleBtn.title).toBe('查看近 10 局夜行志、各难度专精与跨设备备份码 [H]');
      expect(chronicleBtn.getAttribute('aria-label')).toBe(
        '夜行志：查看近 10 局夜行志、各难度专精与跨设备备份码 [H]',
      );
      expect(harvestSkipBtn.title).toBe('立即翻开剩余收获卡片并高亮解锁条目');
      expect(harvestSkipBtn.getAttribute('aria-label')).toBe(
        '跳过翻牌：立即翻开剩余收获卡片并高亮解锁条目',
      );
      expect(dismissBtn.getAttribute('aria-label')).toBe('知道了：收起初归灯台指引');

      // firstGuideDismissBtn static title
      expect(dismissBtn.title).toBe('收起本条初归灯台指引，不影响据点整备与出征');
      assertCleanControlCopy(dismissBtn.title, 'firstGuideDismissBtn.title');

      // codexBtn static title & aria-label (must explain [C], bound species, missing habitats/bond, +10% 生命/攻击/防御 NOT speed)
      expect(codexBtn.title).toContain('[C]');
      expect(codexBtn.title).toContain('入谱');
      expect(codexBtn.title).toContain('栖息');
      expect(codexBtn.title).toContain('结契');
      expect(codexBtn.title).toContain('生命/攻击/防御');
      expect(codexBtn.title).toContain('+10%');
      expect(codexBtn.title).not.toContain('速度');
      const codexAria = codexBtn.getAttribute('aria-label') ?? '';
      expect(codexAria).toContain('[C]');
      expect(codexAria).toContain('生命/攻击/防御');
      expect(codexAria).toContain('+10%');
      expect(codexAria).not.toContain('速度');
      assertCleanControlCopy(codexBtn.title, 'codexBtn.title');
      assertCleanControlCopy(codexAria, 'codexBtn.aria-label');

      // 3 availability filter chips
      const availChips = activeEnv.container.findAll(
        (el) => el.dataset.filterKind === 'availability',
      );
      expect(availChips.map((el) => el.dataset.filterValue)).toEqual(['all', 'unlocked', 'locked']);
      const availAll = availChips.find((el) => el.dataset.filterValue === 'all')!;
      const availUnlocked = availChips.find((el) => el.dataset.filterValue === 'unlocked')!;
      const availLocked = availChips.find((el) => el.dataset.filterValue === 'locked')!;

      expect(availAll.title).toContain('全部');
      expect(availAll.title).toContain('未解锁');
      expect(availUnlocked.title).toContain('已解锁');
      expect(availUnlocked.title).toContain('出征阵容');
      expect(availLocked.title).toContain('尚未解锁');
      expect(availLocked.title).toContain('进度');
      for (const chip of availChips) {
        assertCleanControlCopy(chip.title, `availabilityChip(${chip.dataset.filterValue}).title`);
      }

      // 5 clan filter chips aligned with sim & codexModal W18
      const clanChips = activeEnv.container.findAll((el) => el.dataset.filterKind === 'clan');
      expect(clanChips.map((el) => el.dataset.filterValue)).toEqual([
        'all',
        'corrode',
        'seal',
        'echo',
        'ember',
      ]);
      const clanMap = new Map(clanChips.map((el) => [el.dataset.filterValue!, el]));

      expect(clanMap.get('all')!.title).toContain('蚀渊');
      expect(clanMap.get('all')!.title).toContain('刻印');
      expect(clanMap.get('all')!.title).toContain('幽鸣');
      expect(clanMap.get('all')!.title).toContain('残薪');

      expect(clanMap.get('corrode')!.title).toContain('腐蚀');
      expect(clanMap.get('corrode')!.title).toContain('损血');
      expect(clanMap.get('corrode')!.title).toContain('引爆');
      expect(clanMap.get('corrode')!.title).toContain('虚弱');

      expect(clanMap.get('seal')!.title).toContain('印记');
      expect(clanMap.get('seal')!.title).toContain('3 层');
      expect(clanMap.get('seal')!.title).toContain('-4');
      expect(clanMap.get('seal')!.title).toContain('厚盾');
      expect(clanMap.get('seal')!.title).toContain('封能');

      expect(clanMap.get('echo')!.title).toContain('高机动');
      expect(clanMap.get('echo')!.title).toContain('回声');
      expect(clanMap.get('echo')!.title).toContain('余响');
      expect(clanMap.get('echo')!.title).toContain('越排');

      expect(clanMap.get('ember')!.title).toContain('已损气血');
      expect(clanMap.get('ember')!.title).toContain('薪火');
      expect(clanMap.get('ember')!.title).toContain('爆发');

      for (const chip of clanChips) {
        assertCleanControlCopy(chip.title, `clanChip(${chip.dataset.filterValue}).title`);
      }

      // Opening and repeated unchanged updates perform strictly 0 writes on all mount-once controls
      const view = makeRelicView({ runsAttempted: 1 });
      ctrl.update(view, { isPreview: false, reducedMotion: true });
      activeEnv.container.resetWritesRecursive();
      ctrl.update(view, { isPreview: false, reducedMotion: true });
      expect(codexBtn.writeCount).toBe(0);
      expect(dismissBtn.writeCount).toBe(0);
      for (const chip of [...availChips, ...clanChips]) {
        expect(chip.writeCount).toBe(0);
      }
      expect(activeEnv.container.totalWritesRecursive()).toBe(0);
    } finally {
      ctrl.destroy();
    }
  });

  it('memoizes dynamic tooltips & aria-labels on startBtn and resetBtn across live, squad-count, empty, preview, and missing-handler states with 0 steady-frame & closed writes', () => {
    activeEnv = installFakeDom();
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onStartRun: vi.fn(),
      onResetDefaultSquad: vi.fn(),
    });
    try {
      const startBtn = activeEnv.container.findByClass('nc-basecamp-start-btn')!;
      const resetBtn = activeEnv.container.findByClass('nc-basecamp-reset-btn')!;

      // 0. Closed initial update(null) -> strictly 0 DOM writes
      activeEnv.container.resetWritesRecursive();
      ctrl.update(null);
      expect(activeEnv.container.totalWritesRecursive()).toBe(0);

      // 1. Live active 3/3 squad
      const view3 = makeRelicView({
        runsAttempted: 1,
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      });
      ctrl.update(view3, { isPreview: false, reducedMotion: true });
      expect(startBtn.title).toContain('[Enter]');
      expect(startBtn.title).toContain('3/3');
      expect(startBtn.title).toContain('首发夜兽');
      expect(startBtn.title).toContain('难度');
      expect(startBtn.title).toContain('遗物');
      expect(startBtn.title).toContain('兽谱共鸣');
      expect(startBtn.title).toContain('第 1 层');
      expect(startBtn.getAttribute('aria-label')).toContain(startBtn.title);
      assertCleanControlCopy(startBtn.title, 'startBtn live 3/3 title');
      assertCleanControlCopy(startBtn.getAttribute('aria-label') ?? '', 'startBtn live 3/3 aria');

      expect(resetBtn.title).toBe('一键恢复默认首发阵容，不丢失已解锁夜兽与永久兽谱进度。');
      expect(resetBtn.getAttribute('aria-label')).toContain('恢复默认阵容');
      expect(resetBtn.getAttribute('aria-label')).toContain(resetBtn.title);
      assertCleanControlCopy(resetBtn.title, 'resetBtn live title');
      assertCleanControlCopy(resetBtn.getAttribute('aria-label') ?? '', 'resetBtn live aria');

      // 2. Unchanged update -> strictly 0 DOM writes on startBtn, resetBtn, and whole container
      activeEnv.container.resetWritesRecursive();
      ctrl.update(view3, { isPreview: false, reducedMotion: true });
      expect(startBtn.writeCount).toBe(0);
      expect(resetBtn.writeCount).toBe(0);
      expect(activeEnv.container.totalWritesRecursive()).toBe(0);

      // 3. Squad count 2/3 -> startBtn tooltip updates, resetBtn does 0 writes
      const view2 = makeRelicView({
        runsAttempted: 1,
        selectedStarterIds: ['echo_eave', 'corrode_moss'],
      });
      activeEnv.container.resetWritesRecursive();
      ctrl.update(view2, { isPreview: false, reducedMotion: true });
      expect(startBtn.title).toContain('2/3');
      expect(startBtn.getAttribute('aria-label')).toContain('2/3');
      expect(resetBtn.writeCount).toBe(0);

      // 4. Empty squad (0/3) -> disabled startBtn explains at least 1 starter beast required
      const view0: BaseCampView = {
        ...view3,
        selectedStarterIds: [],
      };
      ctrl.update(view0, { isPreview: false, reducedMotion: true });
      expect(startBtn.disabled).toBe(true);
      expect(startBtn.title).toContain('至少 1 只');
      expect(startBtn.getAttribute('aria-label')).toContain('至少 1 只');
      assertCleanControlCopy(startBtn.title, 'startBtn empty squad title');
      assertCleanControlCopy(startBtn.getAttribute('aria-label') ?? '', 'startBtn empty squad aria');

      // 5. Preview mode -> both startBtn and resetBtn explain preview limitation
      ctrl.update(view3, { isPreview: true, reducedMotion: true });
      expect(startBtn.disabled).toBe(true);
      expect(startBtn.title).toBe('预览模式仅供展示，切换正式存档后可按 [Enter] 提灯出征。');
      expect(startBtn.getAttribute('aria-label')).toContain(startBtn.title);
      expect(resetBtn.disabled).toBe(true);
      expect(resetBtn.title).toContain('预览模式');
      expect(resetBtn.title).toContain('恢复默认阵容');
      expect(resetBtn.getAttribute('aria-label')).toContain(resetBtn.title);
      assertCleanControlCopy(startBtn.title, 'startBtn preview title');
      assertCleanControlCopy(resetBtn.title, 'resetBtn preview title');

      // Unchanged preview update -> strictly 0 DOM writes
      activeEnv.container.resetWritesRecursive();
      ctrl.update(view3, { isPreview: true, reducedMotion: true });
      expect(startBtn.writeCount).toBe(0);
      expect(resetBtn.writeCount).toBe(0);
      expect(activeEnv.container.totalWritesRecursive()).toBe(0);

      // 6. Close & repeated closed update(null) -> strictly 0 DOM writes
      ctrl.update(null);
      activeEnv.container.resetWritesRecursive();
      ctrl.update(null);
      ctrl.update(null);
      expect(activeEnv.container.totalWritesRecursive()).toBe(0);
    } finally {
      ctrl.destroy();
    }

    // 7. Missing handlers (onStartRun & onResetDefaultSquad omitted)
    const noHandlerCtrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {});
    try {
      const startBtn = activeEnv.container.findByClass('nc-basecamp-start-btn')!;
      const resetBtn = activeEnv.container.findByClass('nc-basecamp-reset-btn')!;
      const view3 = makeRelicView({
        runsAttempted: 1,
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      });
      noHandlerCtrl.update(view3, { isPreview: false, reducedMotion: true });
      expect(startBtn.disabled).toBe(true);
      expect(startBtn.title).toContain('未接入');
      expect(startBtn.getAttribute('aria-label')).toContain(startBtn.title);
      expect(resetBtn.disabled).toBe(true);
      expect(resetBtn.title).toContain('未接入');
      expect(resetBtn.getAttribute('aria-label')).toContain(resetBtn.title);
      assertCleanControlCopy(startBtn.title, 'startBtn missing handler title');
      assertCleanControlCopy(resetBtn.title, 'resetBtn missing handler title');
    } finally {
      noHandlerCtrl.destroy();
    }
  });

  it('equips promoteBtn and removeBtn tooltips & aria-labels across live, sole-member, preview, missing-handler, and dirty-name states with 0 steady-frame writes', () => {
    activeEnv = installFakeDom();
    const ctrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {
      onPromoteLead: vi.fn(),
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });
    try {
      // 1. Live 3-member squad
      const view3 = makeRelicView({
        runsAttempted: 1,
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      });
      ctrl.update(view3, { isPreview: false, reducedMotion: true });
      const starterNames = new Map(view3.starters.map((s) => [s.speciesId, s.name]));
      const leadName = starterNames.get('echo_eave')!;
      const slot2Name = starterNames.get('corrode_moss')!;
      const slot3Name = starterNames.get('ember_candle')!;

      const promoteBtns = activeEnv.container.findAll((el) =>
        el.classList.contains('nc-basecamp-promote-btn'),
      );
      const removeBtns = activeEnv.container.findAll((el) =>
        el.classList.contains('nc-basecamp-remove-btn'),
      );
      expect(promoteBtns).toHaveLength(2);
      expect(removeBtns).toHaveLength(3);

      expect(promoteBtns[0]!.title).toBe(
        `将「${slot2Name}」设为 1 号主战领队，每场战斗开局率先出阵（战斗中可按 [1]/[2]/[3] 切换）`,
      );
      expect(promoteBtns[0]!.getAttribute('aria-label')).toContain(slot2Name);
      expect(promoteBtns[0]!.getAttribute('aria-label')).toContain('[1]/[2]/[3]');
      expect(promoteBtns[1]!.title).toBe(
        `将「${slot3Name}」设为 1 号主战领队，每场战斗开局率先出阵（战斗中可按 [1]/[2]/[3] 切换）`,
      );

      expect(removeBtns[0]!.title).toBe(
        `将「${leadName}」移出本次出征阵容（仍永久保留在右侧名录中，可随时重新点选入队）`,
      );
      expect(removeBtns[0]!.getAttribute('aria-label')).toContain(leadName);
      expect(removeBtns[1]!.title).toBe(
        `将「${slot2Name}」移出本次出征阵容（仍永久保留在右侧名录中，可随时重新点选入队）`,
      );
      for (const btn of [...promoteBtns, ...removeBtns]) {
        assertCleanControlCopy(btn.title, `live squad btn(${btn.dataset.action}).title`);
        assertCleanControlCopy(
          btn.getAttribute('aria-label') ?? '',
          `live squad btn(${btn.dataset.action}).aria`,
        );
      }

      // Unchanged update -> strictly 0 DOM writes
      activeEnv.container.resetWritesRecursive();
      ctrl.update(view3, { isPreview: false, reducedMotion: true });
      expect(activeEnv.container.totalWritesRecursive()).toBe(0);

      // 2. Sole member (both live and preview) -> exact locked title & aria-label
      const soleView = makeRelicView({
        runsAttempted: 1,
        selectedStarterIds: ['echo_eave'],
      });
      for (const isPreview of [false, true] as const) {
        ctrl.update(soleView, { isPreview, reducedMotion: true });
        const soleRemoveBtns = activeEnv.container.findAll((el) =>
          el.classList.contains('nc-basecamp-remove-btn'),
        );
        expect(soleRemoveBtns).toHaveLength(1);
        expect(soleRemoveBtns[0]!.disabled).toBe(true);
        expect(soleRemoveBtns[0]!.title).toBe('至少保留 1 只夜兽出征');
        expect(soleRemoveBtns[0]!.getAttribute('aria-label')).toBe('至少保留 1 只夜兽出征');
      }

      // 3. Preview mode with 3-member squad
      ctrl.update(view3, { isPreview: true, reducedMotion: true });
      const previewPromote = activeEnv.container.findAll((el) =>
        el.classList.contains('nc-basecamp-promote-btn'),
      );
      const previewRemove = activeEnv.container.findAll((el) =>
        el.classList.contains('nc-basecamp-remove-btn'),
      );
      expect(previewPromote[0]!.title).toBe('预览模式不可调整主战领队。');
      expect(previewPromote[0]!.getAttribute('aria-label')).toContain('预览模式不可调整主战领队');
      expect(previewRemove[0]!.title).toBe('预览模式不可调整出征阵容。');
      expect(previewRemove[0]!.getAttribute('aria-label')).toContain('预览模式不可调整出征阵容');

      // 4. Dirty / prototype-inherited / unsafe-token member names are cleaned cleanly
      const dirtyProtoStarter = Object.assign(Object.create({ name: '原型偷渡兽' }), {
        ...view3.starters.find((s) => s.speciesId === 'echo_eave')!,
      }) as Record<string, unknown>;
      delete dirtyProtoStarter.name;
      const dirtyControlStarter = {
        ...view3.starters.find((s) => s.speciesId === 'corrode_moss')!,
        name: '\n\t 苔蚀兽 \r',
      };
      const dirtyUnsafeStarter = {
        ...view3.starters.find((s) => s.speciesId === 'ember_candle')!,
        name: '__proto__',
      };
      ctrl.update(
        {
          ...view3,
          starters: [
            dirtyProtoStarter as unknown as BaseCampStarterOptionView,
            dirtyControlStarter,
            dirtyUnsafeStarter,
          ],
          selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        },
        { isPreview: false, reducedMotion: true },
      );
      const dirtyPromote = activeEnv.container.findAll((el) =>
        el.classList.contains('nc-basecamp-promote-btn'),
      );
      const dirtyRemove = activeEnv.container.findAll((el) =>
        el.classList.contains('nc-basecamp-remove-btn'),
      );
      expect(dirtyRemove[0]!.title).not.toContain('原型偷渡兽');
      expect(dirtyRemove[0]!.title).toContain('echo_eave');
      expect(dirtyPromote[0]!.title).toContain('将「苔蚀兽」设为 1 号主战领队');
      expect(dirtyPromote[0]!.title).not.toMatch(/[\r\n\t]/);
      expect(dirtyPromote[1]!.title).not.toContain('__proto__');
      expect(dirtyPromote[1]!.title).toContain('ember_candle');
    } finally {
      ctrl.destroy();
    }

    // 5. Missing handlers (onPromoteLead & onToggleStarter omitted)
    const noHandlerCtrl = mountBaseCampOverlay(activeEnv.container as unknown as HTMLElement, {});
    try {
      const view3 = makeRelicView({
        runsAttempted: 1,
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      });
      noHandlerCtrl.update(view3, { isPreview: false, reducedMotion: true });
      const promoteBtns = activeEnv.container.findAll((el) =>
        el.classList.contains('nc-basecamp-promote-btn'),
      );
      const removeBtns = activeEnv.container.findAll((el) =>
        el.classList.contains('nc-basecamp-remove-btn'),
      );
      expect(promoteBtns[0]!.disabled).toBe(true);
      expect(promoteBtns[0]!.title).toBe('当前未接入主战切换功能。');
      expect(promoteBtns[0]!.getAttribute('aria-label')).toContain('当前未接入主战切换功能');
      expect(removeBtns[0]!.disabled).toBe(true);
      expect(removeBtns[0]!.title).toBe('当前未接入阵容调整功能。');
      expect(removeBtns[0]!.getAttribute('aria-label')).toContain('当前未接入阵容调整功能');
    } finally {
      noHandlerCtrl.destroy();
    }
  });

  it('survives minimal mock DOM with undefined .title and missing setAttribute/getAttribute across mount, update, preview, close, and destroy', () => {
    const GLOBAL_KEYS = [
      'document',
      'window',
      'HTMLElement',
      'Element',
      'HTMLButtonElement',
      'Node',
      'HTMLCanvasElement',
    ] as const;
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const key of GLOBAL_KEYS) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    interface BareMockEl {
      readonly tagName: string;
      id: string;
      type: string;
      tabIndex: number;
      hidden: boolean;
      disabled: boolean;
      className: string;
      textContent: string;
      title?: string;
      width: number;
      height: number;
      parentNode: BareMockEl | null;
      readonly dataset: Record<string, string | undefined>;
      readonly children: BareMockEl[];
      appendChild(child: BareMockEl): BareMockEl;
      removeChild(child: BareMockEl): BareMockEl;
      addEventListener(): void;
      removeEventListener(): void;
      querySelectorAll(): BareMockEl[];
    }

    const createBareEl = (tag: string): BareMockEl => {
      const el: BareMockEl = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        tabIndex: -1,
        hidden: false,
        disabled: false,
        className: '',
        textContent: '',
        width: 0,
        height: 0,
        parentNode: null,
        dataset: {},
        children: [],
        appendChild(child: BareMockEl): BareMockEl {
          if (child.parentNode && child.parentNode !== el) {
            child.parentNode.removeChild(child);
          }
          child.parentNode = el;
          el.children.push(child);
          return child;
        },
        removeChild(child: BareMockEl): BareMockEl {
          const idx = el.children.indexOf(child);
          if (idx >= 0) {
            el.children.splice(idx, 1);
            child.parentNode = null;
          }
          return child;
        },
        addEventListener() {},
        removeEventListener() {},
        querySelectorAll() {
          return [];
        },
      };
      return el;
    };

    const findAllBare = (root: BareMockEl, pred: (n: BareMockEl) => boolean): BareMockEl[] => {
      const out: BareMockEl[] = [];
      const walk = (n: BareMockEl): void => {
        if (pred(n)) out.push(n);
        for (const c of n.children) walk(c);
      };
      walk(root);
      return out;
    };

    try {
      const host = createBareEl('div');
      Object.defineProperty(globalThis, 'document', {
        value: {
          activeElement: null,
          createElement: (tag: string) => createBareEl(tag),
          addEventListener() {},
          removeEventListener() {},
        },
        configurable: true,
        writable: true,
      });
      for (const k of ['window', 'HTMLElement', 'Element', 'HTMLButtonElement', 'Node', 'HTMLCanvasElement'] as const) {
        Object.defineProperty(globalThis, k, { value: undefined, configurable: true, writable: true });
      }

      const ctrl = mountBaseCampOverlay(host as unknown as HTMLElement, {
        onOpenCodex: vi.fn(),
        onPromoteLead: vi.fn(),
        onToggleStarter: vi.fn(),
        onResetDefaultSquad: vi.fn(),
        onStartRun: vi.fn(),
      });
      const view3 = makeRelicView({
        runsAttempted: 1,
        selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
      });
      const soleView = makeRelicView({
        runsAttempted: 1,
        selectedStarterIds: ['echo_eave'],
      });

      expect(() => ctrl.update(null)).not.toThrow();
      expect(() => ctrl.update(view3, { isPreview: false, reducedMotion: true })).not.toThrow();
      expect(() => ctrl.update(view3, { isPreview: false, reducedMotion: true })).not.toThrow();

      const codexBtn = findAllBare(host, (n) => n.className.includes('nc-basecamp-codex-btn'))[0]!;
      const startBtn = findAllBare(host, (n) => n.className.includes('nc-basecamp-start-btn'))[0]!;
      const resetBtn = findAllBare(host, (n) => n.className.includes('nc-basecamp-reset-btn'))[0]!;
      const promoteBtn = findAllBare(host, (n) =>
        n.className.includes('nc-basecamp-promote-btn'),
      )[0]!;
      const removeBtn = findAllBare(host, (n) => n.className.includes('nc-basecamp-remove-btn'))[0]!;
      expect(codexBtn.title).toContain('[C]');
      expect(startBtn.title).toContain('3/3');
      expect(resetBtn.title).toContain('恢复默认首发阵容');
      expect(promoteBtn.title).toContain('1 号主战领队');
      expect(removeBtn.title).toContain('移出本次出征阵容');

      expect(() => ctrl.update(soleView, { isPreview: false, reducedMotion: true })).not.toThrow();
      const soleRemoveBtn = findAllBare(host, (n) =>
        n.className.includes('nc-basecamp-remove-btn'),
      )[0]!;
      expect(soleRemoveBtn.title).toBe('至少保留 1 只夜兽出征');

      expect(() => ctrl.update(view3, { isPreview: true, reducedMotion: true })).not.toThrow();
      expect(() => ctrl.update(null)).not.toThrow();
      expect(() => ctrl.destroy()).not.toThrow();
      expect(host.children.length).toBe(0);
    } finally {
      for (const [key, desc] of saved) {
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    }
  });

  it('[e96b584e B-P2-1] survives dataset-less bare mock DOM across mount, harvest/loadout/squad/roster update, close, and destroy', () => {
    const GLOBAL_KEYS = [
      'document',
      'window',
      'HTMLElement',
      'Element',
      'HTMLButtonElement',
      'Node',
      'HTMLCanvasElement',
    ] as const;
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const key of GLOBAL_KEYS) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    interface DatasetLessEl {
      readonly tagName: string;
      id: string;
      type: string;
      tabIndex: number;
      hidden: boolean;
      disabled: boolean;
      className: string;
      textContent: string;
      title?: string;
      width: number;
      height: number;
      parentNode: DatasetLessEl | null;
      readonly children: DatasetLessEl[];
      appendChild(child: DatasetLessEl): DatasetLessEl;
      removeChild(child: DatasetLessEl): DatasetLessEl;
      addEventListener(): void;
      removeEventListener(): void;
      querySelectorAll(): DatasetLessEl[];
    }

    const createElNoDataset = (tag: string): DatasetLessEl => {
      const el: DatasetLessEl = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        tabIndex: -1,
        hidden: false,
        disabled: false,
        className: '',
        textContent: '',
        width: 0,
        height: 0,
        parentNode: null,
        children: [],
        appendChild(child: DatasetLessEl): DatasetLessEl {
          if (child.parentNode && child.parentNode !== el) {
            child.parentNode.removeChild(child);
          }
          child.parentNode = el;
          el.children.push(child);
          return child;
        },
        removeChild(child: DatasetLessEl): DatasetLessEl {
          const idx = el.children.indexOf(child);
          if (idx >= 0) {
            el.children.splice(idx, 1);
            child.parentNode = null;
          }
          return child;
        },
        addEventListener() {},
        removeEventListener() {},
        querySelectorAll() {
          return [];
        },
      };
      return el;
    };

    try {
      const host = createElNoDataset('div');
      Object.defineProperty(globalThis, 'document', {
        value: {
          activeElement: null,
          createElement: (tag: string) => createElNoDataset(tag),
          addEventListener() {},
          removeEventListener() {},
        },
        configurable: true,
        writable: true,
      });
      for (const k of ['window', 'HTMLElement', 'Element', 'HTMLButtonElement', 'Node', 'HTMLCanvasElement'] as const) {
        Object.defineProperty(globalThis, k, { value: undefined, configurable: true, writable: true });
      }

      const ctrl = mountBaseCampOverlay(host as unknown as HTMLElement, {
        onOpenCodex: vi.fn(),
        onPromoteLead: vi.fn(),
        onToggleStarter: vi.fn(),
        onSelectDifficulty: vi.fn(),
        onSelectStartingRelic: vi.fn(),
        onResetDefaultSquad: vi.fn(),
        onStartRun: vi.fn(),
      });
      const view = makeRelicView({
        runsAttempted: 1,
        selectedStarterIds: ['echo_eave', 'corrode_moss'],
        lastRun: {
          outcome: 'defeat',
          floorReached: 2,
          maxFloor: 5,
          battlesWon: 2,
          relicsCollected: 1,
          newlyBoundBeasts: [
            { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' },
          ],
          codexBoundBefore: 0,
          codexBoundAfter: 1,
          codexTotal: CONTENT_PACK.species.length,
          bonusPctAfter: 0.3,
          bonusDeltaLabel: '+0.3%',
          unlockNotices: [
            { kind: 'starter', id: 'corrode_moss', title: '✦ 苔蚀兽', detail: '已解锁' },
          ],
        },
      });
      expect(() => ctrl.update(view, { isPreview: false, reducedMotion: true })).not.toThrow();
      expect(() => ctrl.update(null)).not.toThrow();
      expect(() => ctrl.destroy()).not.toThrow();
      expect(host.children.length).toBe(0);
    } finally {
      for (const [key, desc] of saved) {
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    }
  });

  it('[492b68d7 B-P2-2] clearElementChildren in src/ui/baseCampOverlay.ts enforces prevLen termination guard against stubborn no-op removeChild', () => {
    const src = fs.readFileSync(
      path.resolve(import.meta.dirname, '..', 'src/ui/baseCampOverlay.ts'),
      'utf8',
    );
    expect(src).toMatch(/function\s+clearElementChildren\b[\s\S]{0,450}if\s*\(\s*el\.children\.length\s*>=\s*prevLen\s*\)\s*break\s*;/);
  });
});
