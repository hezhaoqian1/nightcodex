import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
  SANCTUARY_UNLOCK_RULES,
  findForbiddenTerm,
} from '../src/data/index';
import type { MetaProgress } from '../src/save/storage';
import {
  DEFAULT_BASE_CAMP_STARTERS,
  buildBaseCampView,
  createPreviewBaseCampView,
  type BaseCampLastRunView,
  type BaseCampUnlockRuleDef,
  type BaseCampView,
} from '../src/ui/baseCampView';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';

// =============================================================================
// Minimal Headless DOM & Canvas2D Harness
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

function createNoopCanvasCtx(): CanvasRenderingContext2D {
  const ctx = {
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
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
    setTransform() {},
    setLineDash() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    drawImage() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    ellipse() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {},
    fillText() {},
    strokeText() {},
    measureText(text: string) {
      return { width: text.length * 7 };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

class FakeElement {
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
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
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
    contains: (token: string): boolean => {
      return this.className.split(/\s+/).filter(Boolean).includes(token);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this.className.split(/\s+/).filter(Boolean);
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
    if (this.tagName === 'CANVAS') {
      this.width = 300;
      this.height = 150;
    }
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._textContent = value;
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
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
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public remove(): void {
    if (this.parentNode !== null) {
      this.parentNode.removeChild(this);
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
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
    capture?: boolean,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture?: boolean,
  ): void {
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public click(): void {
    const event = {
      type: 'click',
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') {
        entry.listener(event);
      }
    }
  }

  public focus(): void {
    if (typeof document !== 'undefined') {
      (document as unknown as { activeElement: FakeElement | null }).activeElement = this;
    }
  }

  public blur(): void {
    if (
      typeof document !== 'undefined' &&
      (document as unknown as { activeElement: FakeElement | null }).activeElement === this
    ) {
      (document as unknown as { activeElement: FakeElement | null }).activeElement = null;
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel === '[role="dialog"]') {
      return this.getAttribute('role') === 'dialog';
    }
    if (sel === '[hidden]') {
      return this.hidden === true;
    }
    if (sel === 'button:not([disabled])') {
      return this.tagName === 'BUTTON' && !this.disabled;
    }
    if (sel === '[tabindex]:not([tabindex="-1"])') {
      return this.tabIndex >= 0;
    }
    if (sel.startsWith('.')) {
      return this.classList.contains(sel.slice(1));
    }
    return this.tagName === sel.toUpperCase();
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const found: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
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

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && kind === '2d') {
      return createNoopCanvasCtx();
    }
    return null;
  }
}

function walkElements(root: FakeElement, predicate: (el: FakeElement) => boolean): FakeElement[] {
  const out: FakeElement[] = [];
  const visit = (node: FakeElement): void => {
    if (predicate(node)) {
      out.push(node);
    }
    for (const child of node.children) {
      visit(child);
    }
  };
  visit(root);
  return out;
}

function collectAllStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectAllStrings(item, out);
    }
    return out;
  }
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) {
      collectAllStrings(child, out);
    }
  }
  return out;
}

function makeFreshMeta(overrides?: Partial<MetaProgress>): MetaProgress {
  return {
    codex: {
      entries: {},
      pactedSpeciesCount: 0,
      totalSpeciesCount: CONTENT_PACK.species.length,
      globalBonusBp: 0,
    },
    unlockedRelicIds: [],
    bestFloor: 0,
    runsCompleted: 0,
    runsAttempted: 0,
    ...overrides,
  };
}

interface InstalledEnv {
  readonly container: FakeElement;
  readonly createdCanvases: FakeElement[];
  readonly windowListeners: ListenerEntry[];
  readonly dispatchWindowKeyDown: (event: Partial<KeyboardEvent>) => {
    readonly defaultPrevented: boolean;
  };
  readonly setActiveElement: (el: FakeElement | null) => void;
  readonly teardown: () => void;
}

function installFakeDom(options?: { readonly omitClassList?: boolean }): InstalledEnv {
  const createdCanvases: FakeElement[] = [];
  const windowListeners: ListenerEntry[] = [];
  const container = new FakeElement('div');

  const prevDocument = globalThis.document;
  const prevWindow = globalThis.window;

  const fakeDoc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      const el = new FakeElement(tag);
      if (options?.omitClassList) {
        (el as unknown as { classList: unknown }).classList = undefined;
      }
      if (el.tagName === 'CANVAS') {
        createdCanvases.push(el);
      }
      return el;
    },
  };

  const fakeWin = {
    devicePixelRatio: 2,
    addEventListener(type: string, listener: (event: unknown) => void, capture?: boolean) {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture?: boolean) {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  Object.defineProperty(globalThis, 'document', {
    value: fakeDoc,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: fakeWin,
    configurable: true,
    writable: true,
  });

  return {
    container,
    createdCanvases,
    windowListeners,
    dispatchWindowKeyDown(partial: Partial<KeyboardEvent>) {
      let prevented = Boolean(partial.defaultPrevented);
      const ev = {
        key: partial.key ?? '',
        code: partial.code ?? '',
        shiftKey: Boolean(partial.shiftKey),
        ctrlKey: Boolean(partial.ctrlKey),
        metaKey: Boolean(partial.metaKey),
        altKey: Boolean(partial.altKey),
        target: partial.target ?? null,
        get defaultPrevented() {
          return prevented;
        },
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {},
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(ev);
        }
      }
      return { defaultPrevented: prevented };
    },
    setActiveElement(el: FakeElement | null) {
      fakeDoc.activeElement = el;
    },
    teardown() {
      Object.defineProperty(globalThis, 'document', {
        value: prevDocument,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'window', {
        value: prevWindow,
        configurable: true,
        writable: true,
      });
    },
  };
}

let activeEnv: InstalledEnv | null = null;

afterEach(() => {
  vi.useRealTimers();
  if (activeEnv !== null) {
    activeEnv.teardown();
    activeEnv = null;
  }
});

// =============================================================================
// 1. buildBaseCampView Tests
// =============================================================================

describe('buildBaseCampView', () => {
  it('unlocks the 3 default starters on fresh meta and derives concrete missing conditions for all locked species', () => {
    const view = buildBaseCampView({
      content: CONTENT_PACK,
      meta: makeFreshMeta(),
    });

    expect(view.defaultStarterIds).toEqual(['echo_eave', 'corrode_moss', 'ember_candle']);
    expect(view.selectedStarterIds).toEqual(['echo_eave', 'corrode_moss', 'ember_candle']);
    expect(view.maxPartySize).toBe(3);
    expect(view.unlockedCount).toBe(3);
    expect(view.lockedCount).toBe(CONTENT_PACK.species.length - 3);
    expect(view.starters.length).toBe(CONTENT_PACK.species.length);
    expect(view.lastRun).toBeNull();

    // First 3 entries are selected in exact slot order [1], [2], [3]
    expect(view.starters[0]?.speciesId).toBe('echo_eave');
    expect(view.starters[0]?.state).toBe('selected');
    expect(view.starters[0]?.selectedSlotNumber).toBe(1);
    expect(view.starters[1]?.speciesId).toBe('corrode_moss');
    expect(view.starters[1]?.selectedSlotNumber).toBe(2);
    expect(view.starters[2]?.speciesId).toBe('ember_candle');
    expect(view.starters[2]?.selectedSlotNumber).toBe(3);

    // Every locked species has a non-empty missing condition & progress hint
    const locked = view.starters.filter((s) => s.state === 'locked');
    expect(locked.length).toBe(CONTENT_PACK.species.length - 3);
    for (const s of locked) {
      expect(s.selectedSlotNumber).toBeNull();
      expect(s.unlockConditionLabel.startsWith('差：')).toBe(true);
      expect(s.unlockProgressLabel).not.toBeNull();
    }

    // Zero forbidden terms anywhere in fresh projection
    for (const text of collectAllStrings(view)) {
      expect(findForbiddenTerm(text), `Forbidden term in "${text}"`).toBeNull();
    }
  });

  it('unlocks bound species from MetaProgress.codex and supports custom starterUnlockRules overrides', () => {
    const meta = makeFreshMeta({
      bestFloor: 2,
      runsAttempted: 3,
      runsCompleted: 1,
      codex: {
        entries: {
          seal_stele: {
            speciesId: 'seal_stele',
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: [],
          },
          corrode_rust: {
            speciesId: 'corrode_rust',
            seenCount: 1,
            pactedCount: 0,
            discoveredAffixes: [],
          },
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 20,
      },
    });

    const rules: readonly BaseCampUnlockRuleDef[] = [
      {
        speciesId: 'seal_vermilion',
        conditionLabel: '差：累计击破 3 次护盾以解锁朱印兽',
        progressCurrent: 2,
        progressTarget: 3,
        order: 1,
      },
      {
        speciesId: 'corrode_abyss',
        defaultUnlocked: true,
        conditionLabel: '活动赠礼 · 默认解锁',
      },
    ];

    const view = buildBaseCampView({
      content: CONTENT_PACK,
      meta,
      starterUnlockRules: rules,
    });

    const stele = view.starters.find((s) => s.speciesId === 'seal_stele');
    expect(stele?.state).toBe('unlocked');
    expect(stele?.discovered).toBe(true);

    // defaultUnlocked rule unlocks corrode_abyss even though not bound
    const abyss = view.starters.find((s) => s.speciesId === 'corrode_abyss');
    expect(abyss?.state).toBe('unlocked');
    expect(abyss?.unlockConditionLabel).toBe('活动赠礼 · 默认解锁');

    // Custom locked rule overrides condition & progress
    const vermilion = view.starters.find((s) => s.speciesId === 'seal_vermilion');
    expect(vermilion?.state).toBe('locked');
    expect(vermilion?.unlockConditionLabel).toBe('差：累计击破 3 次护盾以解锁朱印兽');
    expect(vermilion?.unlockProgressLabel).toBe('2/3');

    // Seen-but-not-bound species without custom rule shows discovered condition
    const rust = view.starters.find((s) => s.speciesId === 'corrode_rust');
    expect(rust?.state).toBe('locked');
    expect(rust?.discovered).toBe(true);
    expect(rust?.unlockConditionLabel).toContain('锈蚀兽');
    expect(rust?.unlockProgressLabel).toBe('已遭遇 · 待结契');

    // Explicit unlockedStarterIds (future mon-core save) overrides codex-bound fallback + includes defaults
    const explicitView = buildBaseCampView({
      content: CONTENT_PACK,
      meta,
      unlockedStarterIds: ['echo_knell'],
    });
    expect(explicitView.starters.find((s) => s.speciesId === 'echo_knell')?.state).toBe('unlocked');
    expect(explicitView.starters.find((s) => s.speciesId === 'seal_stele')?.state).toBe('locked');
    expect(explicitView.unlockedCount).toBe(4);
  });

  it('sanitizes invalid, locked, duplicate, and overflow selectedStarterIds cleanly', () => {
    const meta = makeFreshMeta({
      codex: {
        entries: {
          seal_stele: { speciesId: 'seal_stele', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 20,
      },
    });

    // Mix of locked, unknown, duplicate, and valid unlocked IDs (>3 total)
    const sanitized = buildBaseCampView({
      content: CONTENT_PACK,
      meta,
      selectedStarterIds: [
        'locked_nonexistent',
        'echo_knell', // locked!
        'seal_stele',
        'seal_stele', // duplicate!
        'corrode_moss',
        'ember_candle',
        'echo_eave', // 4th valid -> capped to 3!
      ],
    });
    expect(sanitized.selectedStarterIds).toEqual(['seal_stele', 'corrode_moss', 'ember_candle']);

    // All-invalid or empty falls back to DEFAULT_BASE_CAMP_STARTERS
    const fallback = buildBaseCampView({
      content: CONTENT_PACK,
      meta,
      selectedStarterIds: ['echo_knell', 'unknown_id'],
    });
    expect(fallback.selectedStarterIds).toEqual([...DEFAULT_BASE_CAMP_STARTERS]);

    // Explicit partial squad of 2 valid unlocked stays 2 (not padded)
    const partial = buildBaseCampView({
      content: CONTENT_PACK,
      meta,
      selectedStarterIds: ['seal_stele', 'echo_eave'],
    });
    expect(partial.selectedStarterIds).toEqual(['seal_stele', 'echo_eave']);
  });

  it('orders starters deterministically: selected -> unlockedJustNow -> other unlocked -> locked (minFloor asc, clan)', () => {
    const meta = makeFreshMeta({
      bestFloor: 3,
      codex: {
        entries: {
          seal_stele: { speciesId: 'seal_stele', seenCount: 2, pactedCount: 1, discoveredAffixes: [] },
          corrode_rust: { speciesId: 'corrode_rust', seenCount: 2, pactedCount: 1, discoveredAffixes: [] },
          echo_knell: { speciesId: 'echo_knell', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
        },
        pactedSpeciesCount: 3,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 62,
      },
    });

    const lastRun: BaseCampLastRunView = {
      outcome: 'defeat',
      floorReached: 3,
      maxFloor: 5,
      battlesWon: 6,
      relicsCollected: 2,
      newlyBoundBeasts: [
        { speciesId: 'echo_knell', name: '钟鸣兽', clan: 'echo', element: 'metal' },
      ],
      codexBoundBefore: 2,
      codexBoundAfter: 3,
      codexTotal: CONTENT_PACK.species.length,
      bonusPctAfter: 0.6,
      bonusDeltaLabel: '+0.2%',
      unlockNotices: [
        {
          id: 'notice_knell',
          kind: 'starter',
          title: '✦ 解锁可出战夜兽「钟鸣兽」',
          detail: '已可编入阵容',
          speciesId: 'echo_knell',
        },
      ],
    };

    const view = buildBaseCampView({
      content: CONTENT_PACK,
      meta,
      selectedStarterIds: ['ember_candle', 'corrode_moss'],
      lastRun,
    });

    // Bucket 0: selected [1], [2]
    expect(view.starters[0]?.speciesId).toBe('ember_candle');
    expect(view.starters[0]?.selectedSlotNumber).toBe(1);
    expect(view.starters[1]?.speciesId).toBe('corrode_moss');
    expect(view.starters[1]?.selectedSlotNumber).toBe(2);

    // Bucket 1: newly unlocked (`echo_knell`) comes immediately after selected
    expect(view.starters[2]?.speciesId).toBe('echo_knell');
    expect(view.starters[2]?.unlockedJustNow).toBe(true);
    expect(view.starters[2]?.state).toBe('unlocked');

    // Bucket 2: other unlocked (`echo_eave`, `corrode_rust`, `seal_stele`) before any locked
    const firstLockedIdx = view.starters.findIndex((s) => s.state === 'locked');
    expect(firstLockedIdx).toBe(6);

    // Bucket 3: locked ordered by minFloor ascending
    const locked = view.starters.slice(firstLockedIdx);
    for (let i = 1; i < locked.length; i += 1) {
      expect(locked[i]!.minFloor).toBeGreaterThanOrEqual(locked[i - 1]!.minFloor);
    }
  });
});

// =============================================================================
// 2. createPreviewBaseCampView Tests
// =============================================================================

const EXPECTED_SANCTUARY_STARTER_POOL_IDS = new Set<string>([
  ...SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
  ...SANCTUARY_UNLOCK_RULES.flatMap((rule) =>
    rule.reward.kind === 'starter_species' ? [rule.reward.speciesId] : [],
  ),
]);

describe('createPreviewBaseCampView', () => {
  it('returns a frozen realistic M3 dynamic starter-pool showcase snapshot with harvest, unlock notices, unlocked/locked split, and zero forbidden terms', () => {
    const preview = createPreviewBaseCampView();
    expect(Object.isFrozen(preview)).toBe(true);
    expect(createPreviewBaseCampView()).toBe(preview);

    const expectedPreviewBp = Math.floor((6 * 1000) / Math.max(1, CONTENT_PACK.species.length));
    const expectedPreviewPct = Math.round(Math.min(1000, expectedPreviewBp) / 10) / 10;
    const expectedUnlockedCount = preview.starters.filter((s) => s.state !== 'locked').length;
    expect(preview.selectedStarterIds).toEqual(['echo_eave', 'corrode_moss', 'ember_candle']);
    expect(preview.starters.length).toBe(EXPECTED_SANCTUARY_STARTER_POOL_IDS.size);
    expect(preview.unlockedCount).toBe(expectedUnlockedCount);
    expect(preview.unlockedCount).toBeGreaterThanOrEqual(5);
    expect(preview.lockedCount).toBe(
      EXPECTED_SANCTUARY_STARTER_POOL_IDS.size - preview.unlockedCount,
    );
    expect(preview.lockedCount).toBeGreaterThan(0);
    expect(preview.globalBonusPct).toBe(expectedPreviewPct);

    expect(preview.lastRun).not.toBeNull();
    expect(preview.lastRun?.floorReached).toBe(3);
    expect(preview.lastRun?.maxFloor).toBe(5);
    expect(preview.lastRun?.battlesWon).toBe(7);
    expect(preview.lastRun?.relicsCollected).toBe(3);
    expect(preview.lastRun?.newlyBoundBeasts.map((b) => b.speciesId)).toEqual([
      'corrode_rust',
      'seal_stele',
    ]);
    expect(preview.lastRun?.unlockNotices.length).toBe(2);
    expect(preview.lastRun?.unlockNotices[0]?.title).toContain('碑印兽');
    expect(preview.lastRun?.unlockNotices[1]?.title).toContain('夜巡竹灯');

    // Every single string in preview passes originality/forbidden-term check
    for (const text of collectAllStrings(preview)) {
      expect(findForbiddenTerm(text), `Forbidden term in preview string "${text}"`).toBeNull();
    }
  });
});

// =============================================================================
// 3. mountBaseCampOverlay Tests
// =============================================================================

describe('mountBaseCampOverlay', () => {
  it('renders 3-slot squad tray, unlocked cards, and locked cards with visible missing conditions on card face', () => {
    const env = installFakeDom();
    activeEnv = env;

    const view = createPreviewBaseCampView();
    const controller = mountBaseCampOverlay(env.container as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onPromoteLead: vi.fn(),
      onResetDefaultSquad: vi.fn(),
      onStartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    controller.update(view, { reducedMotion: true });
    expect(controller.isOpen()).toBe(true);

    // Header title & resonance meter
    const title = walkElements(env.container, (el) => el.classList.contains('nc-basecamp-title'))[0];
    expect(title?.textContent).toBe('夜谱 · 归灯据点');
    const resonance = walkElements(env.container, (el) =>
      el.classList.contains('nc-basecamp-resonance-text'),
    )[0];
    const expectedPreviewBp = Math.floor((6 * 1000) / Math.max(1, CONTENT_PACK.species.length));
    const expectedPreviewTenths = Math.round(Math.min(1000, expectedPreviewBp) / 10);
    const expectedPreviewPctText =
      expectedPreviewTenths % 10 === 0
        ? `+${expectedPreviewTenths / 10}%`
        : `+${(expectedPreviewTenths / 10).toFixed(1)}%`;
    expect(resonance?.textContent).toContain(`兽谱 6/${CONTENT_PACK.species.length}`);
    expect(resonance?.textContent).toContain(expectedPreviewPctText);

    // 3 squad slots with [1] 主战领队 + [2]/[3] 后排替补
    const slots = walkElements(env.container, (el) => el.classList.contains('nc-basecamp-slot'));
    expect(slots.length).toBe(3);
    expect(slots[0]?.textContent).toContain('[1] 主战领队');
    expect(slots[0]?.textContent).toContain('檐鸣兽');
    expect(slots[1]?.textContent).toContain('[2] 后排替补');
    expect(slots[1]?.textContent).toContain('设为主战');
    expect(slots[2]?.textContent).toContain('[3] 后排替补');
    expect(slots[2]?.textContent).toContain('设为主战');

    // Synergy summary lists covered WuXing & clans
    const synergy = walkElements(env.container, (el) =>
      el.classList.contains('nc-basecamp-synergy'),
    )[0];
    expect(synergy?.textContent).toContain('金 / 木 / 火');

    // Roster cards match dynamic Sanctuary starter pool split
    const selectedCards = walkElements(env.container, (el) =>
      el.classList.contains('nc-starter-card--selected'),
    );
    const unlockedCards = walkElements(env.container, (el) =>
      el.classList.contains('nc-starter-card--unlocked'),
    );
    const lockedCards = walkElements(env.container, (el) =>
      el.classList.contains('nc-starter-card--locked'),
    );
    expect(selectedCards.length).toBe(view.selectedStarterIds.length);
    expect(unlockedCards.length).toBe(view.unlockedCount - view.selectedStarterIds.length);
    expect(lockedCards.length).toBe(view.lockedCount);
    expect(selectedCards.length + unlockedCards.length + lockedCards.length).toBe(
      EXPECTED_SANCTUARY_STARTER_POOL_IDS.size,
    );

    // Every locked card displays ◇ 未解锁 (monochrome Eastern ink-seal) and explicit .nc-starter-lock-reason on card face
    for (const card of lockedCards) {
      expect(card.getAttribute('aria-disabled')).toBe('true');
      expect(card.textContent).toContain('◇ 未解锁');
      const reason = walkElements(card, (el) => el.classList.contains('nc-starter-lock-reason'))[0];
      expect(reason).toBeDefined();
      expect(reason!.textContent.length).toBeGreaterThan(4);
    }

    // Discovered locked beast (`seal_vermilion`) reveals its name; undiscovered locked hides behind `未知之兽`
    const vermilionCard = lockedCards.find((c) => c.dataset.speciesId === 'seal_vermilion');
    expect(vermilionCard?.textContent).toContain('朱印兽');
    const unseenLocked = lockedCards.find(
      (c) => c.dataset.speciesId !== 'seal_vermilion' && c.dataset.speciesId !== 'corrode_abyss',
    );
    expect(unseenLocked?.textContent).toContain('未知之兽');

    // Zero forbidden terms in entire rendered DOM
    const allDomText = env.container.textContent;
    expect(findForbiddenTerm(allDomText)).toBeNull();

    controller.destroy();
  });

  it('filters visible roster cards accurately across availability tabs and clan pills', () => {
    const env = installFakeDom();
    activeEnv = env;

    const view = createPreviewBaseCampView();
    const controller = mountBaseCampOverlay(env.container as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
    });
    controller.update(view, { reducedMotion: true });

    const getRosterCards = () =>
      walkElements(env.container, (el) => el.classList.contains('nc-starter-card'));
    const findFilterBtn = (kind: string, value: string) =>
      walkElements(
        env.container,
        (el) => el.dataset.filterKind === kind && el.dataset.filterValue === value,
      )[0]!;

    // Initially all Sanctuary starter-pool entries
    const expectedTotal = EXPECTED_SANCTUARY_STARTER_POOL_IDS.size;
    const expectedUnlocked = view.unlockedCount;
    const expectedLocked = view.lockedCount;
    expect(getRosterCards().length).toBe(expectedTotal);

    // Switch to 可选 (unlockedCount)
    const unlockedTab = findFilterBtn('availability', 'unlocked');
    expect(unlockedTab.textContent).toBe(`可选 (${expectedUnlocked})`);
    unlockedTab.click();
    expect(getRosterCards().length).toBe(expectedUnlocked);
    expect(unlockedTab.getAttribute('aria-pressed')).toBe('true');

    // Combine with clan filter 蚀渊
    const corrodeBtn = findFilterBtn('clan', 'corrode');
    corrodeBtn.click();
    const corrodeUnlocked = getRosterCards();
    const expectedCorrodeUnlockedIds = view.starters
      .filter((s) => s.clan === 'corrode' && s.state !== 'locked')
      .map((s) => s.speciesId)
      .sort();
    expect(corrodeUnlocked.length).toBe(expectedCorrodeUnlockedIds.length);
    expect(corrodeUnlocked.map((c) => c.dataset.speciesId).sort()).toEqual(
      expectedCorrodeUnlockedIds,
    );
    expect(expectedCorrodeUnlockedIds).toContain('corrode_moss');
    expect(expectedCorrodeUnlockedIds).toContain('corrode_rust');

    // Switch availability to 未解锁 while keeping 蚀渊
    const lockedTab = findFilterBtn('availability', 'locked');
    expect(lockedTab.textContent).toBe(`未解锁 (${expectedLocked})`);
    lockedTab.click();
    const corrodeLocked = getRosterCards();
    const expectedCorrodeLocked = view.starters.filter(
      (s) => s.clan === 'corrode' && s.state === 'locked',
    ).length;
    expect(corrodeLocked.length).toBe(expectedCorrodeLocked);
    expect(corrodeLocked.every((c) => c.dataset.starterState === 'locked')).toBe(true);

    // Reset clan to 全部族系 -> all locked
    findFilterBtn('clan', 'all').click();
    expect(getRosterCards().length).toBe(expectedLocked);

    controller.destroy();
  });

  it('wires starter toggle, squad-full guard, promote lead, start run, reset, codex, keyboard shortcuts, and blocks locked cards', () => {
    const env = installFakeDom();
    activeEnv = env;

    const onToggleStarter = vi.fn();
    const onPromoteLead = vi.fn();
    const onResetDefaultSquad = vi.fn();
    const onStartRun = vi.fn();
    const onOpenCodex = vi.fn();

    const controller = mountBaseCampOverlay(env.container as unknown as HTMLElement, {
      onToggleStarter,
      onPromoteLead,
      onResetDefaultSquad,
      onStartRun,
      onOpenCodex,
    });

    // 1. Start with a 2/3 squad so unlocked cards are enabled for joining
    const meta = makeFreshMeta({
      bestFloor: 3,
      codex: {
        entries: {
          echo_knell: { speciesId: 'echo_knell', seenCount: 2, pactedCount: 1, discoveredAffixes: [] },
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 20,
      },
    });
    const twoMemberView = buildBaseCampView({
      content: CONTENT_PACK,
      meta,
      selectedStarterIds: ['echo_eave', 'corrode_moss'],
    });
    controller.update(twoMemberView, { reducedMotion: true });

    // Empty 3rd slot displays dashed guide
    const emptySlots = walkElements(env.container, (el) =>
      el.classList.contains('nc-basecamp-slot--empty'),
    );
    expect(emptySlots.length).toBe(1);
    expect(emptySlots[0]?.textContent).toContain('空位 · 从右侧可选夜兽点选入队');

    // Click unlocked card (`echo_knell`) -> fires onToggleStarter('echo_knell')
    const knellCard = walkElements(
      env.container,
      (el) => el.classList.contains('nc-starter-card') && el.dataset.speciesId === 'echo_knell',
    )[0]!;
    expect(knellCard.disabled).toBe(false);
    expect(knellCard.textContent).toContain('点击入队');
    knellCard.click();
    expect(onToggleStarter).toHaveBeenCalledWith('echo_knell');

    // Click 设为主战 on slot 2 (`corrode_moss`) -> fires onPromoteLead('corrode_moss')
    const promoteBtn = walkElements(
      env.container,
      (el) => el.dataset.action === 'promote' && el.dataset.speciesId === 'corrode_moss',
    )[0]!;
    promoteBtn.click();
    expect(onPromoteLead).toHaveBeenCalledWith('corrode_moss');

    // Click locked card (`seal_stele`) -> NEVER fires onToggleStarter
    onToggleStarter.mockClear();
    const lockedCard = walkElements(
      env.container,
      (el) =>
        el.classList.contains('nc-starter-card--locked') && el.dataset.speciesId === 'seal_stele',
    )[0]!;
    lockedCard.click();
    expect(onToggleStarter).not.toHaveBeenCalled();

    // Click [Enter] 提灯出征 -> fires onStartRun(['echo_eave', 'corrode_moss'])
    const startBtn = walkElements(env.container, (el) =>
      el.classList.contains('nc-basecamp-start-btn'),
    )[0]!;
    startBtn.click();
    expect(onStartRun).toHaveBeenCalledWith(['echo_eave', 'corrode_moss']);

    // Click 恢复默认阵容
    const resetBtn = walkElements(env.container, (el) =>
      el.classList.contains('nc-basecamp-reset-btn'),
    )[0]!;
    resetBtn.click();
    expect(onResetDefaultSquad).toHaveBeenCalledTimes(1);

    // Keyboard [KeyC] opens Codex; [Enter] when focus is not on a button starts run
    env.setActiveElement(null);
    env.dispatchWindowKeyDown({ code: 'KeyC', key: 'c' });
    expect(onOpenCodex).toHaveBeenCalledTimes(1);

    onStartRun.mockClear();
    env.dispatchWindowKeyDown({ key: 'Enter' });
    expect(onStartRun).toHaveBeenCalledWith(['echo_eave', 'corrode_moss']);

    // When a higher dialog (e.g. Codex modal) is visible in container, Base Camp does NOT intercept keys
    const higherDialog = new FakeElement('div');
    higherDialog.setAttribute('role', 'dialog');
    higherDialog.hidden = false;
    env.container.appendChild(higherDialog);
    onOpenCodex.mockClear();
    onStartRun.mockClear();
    env.dispatchWindowKeyDown({ code: 'KeyC', key: 'c' });
    env.dispatchWindowKeyDown({ key: 'Enter' });
    expect(onOpenCodex).not.toHaveBeenCalled();
    expect(onStartRun).not.toHaveBeenCalled();
    higherDialog.remove();

    // 2. Full 3/3 squad keeps unselected unlocked cards enabled for 1-click quick-swap of slot 3
    const fullView = buildBaseCampView({
      content: CONTENT_PACK,
      meta,
      selectedStarterIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
    });
    controller.update(fullView, { reducedMotion: true });
    const knellFullCard = walkElements(
      env.container,
      (el) => el.classList.contains('nc-starter-card') && el.dataset.speciesId === 'echo_knell',
    )[0]!;
    expect(knellFullCard.disabled).toBe(false);
    expect(knellFullCard.textContent).toContain('点击替换 [3] 烛烬兽');
    onToggleStarter.mockClear();
    knellFullCard.click();
    expect(onToggleStarter).toHaveBeenNthCalledWith(1, 'ember_candle');
    expect(onToggleStarter).toHaveBeenNthCalledWith(2, 'echo_knell');

    // 3. Empty squad disables [Enter] 提灯出征
    const emptySquadView: BaseCampView = {
      ...fullView,
      selectedStarterIds: [],
    };
    controller.update(emptySquadView, { reducedMotion: true });
    expect(startBtn.disabled).toBe(true);
    onStartRun.mockClear();
    startBtn.click();
    expect(onStartRun).not.toHaveBeenCalled();

    // 4. Tab focus trap cycles inside dialog cleanly & preview mode disables mutating actions
    controller.update(fullView, { isPreview: false, reducedMotion: true });
    env.setActiveElement(null);
    const tabRes = env.dispatchWindowKeyDown({ key: 'Tab' });
    expect(tabRes.defaultPrevented).toBe(true);
    const shiftTabRes = env.dispatchWindowKeyDown({ key: 'Tab', shiftKey: true });
    expect(shiftTabRes.defaultPrevented).toBe(true);

    controller.update(createPreviewBaseCampView(), { isPreview: true, reducedMotion: false });
    expect(startBtn.disabled).toBe(true);
    expect(resetBtn.disabled).toBe(true);

    controller.destroy();
  });

  it('runs staggered harvest card flip and "叮" unlock highlight in full motion, instant in reducedMotion, and cleans up timers & canvases on destroy', () => {
    vi.useFakeTimers();
    const env = installFakeDom();
    activeEnv = env;

    const onCardReveal = vi.fn();
    const onUnlockHighlight = vi.fn();

    const controller = mountBaseCampOverlay(env.container as unknown as HTMLElement, {
      onCardReveal,
      onUnlockHighlight,
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });

    const preview = createPreviewBaseCampView();

    // Live full-motion mode (not preview, not reducedMotion)
    controller.update(preview, { isPreview: false, reducedMotion: false });

    const harvestCards = walkElements(env.container, (el) =>
      el.classList.contains('nc-basecamp-harvest-card'),
    );
    const unlockPills = walkElements(env.container, (el) =>
      el.classList.contains('nc-basecamp-unlock-pill'),
    );
    expect(harvestCards.length).toBe(2);
    expect(unlockPills.length).toBe(2);

    // At t = 0: both cards sealed, no ding yet
    expect(harvestCards[0]!.classList.contains('nc-basecamp-harvest-card--sealed')).toBe(true);
    expect(harvestCards[1]!.classList.contains('nc-basecamp-harvest-card--sealed')).toBe(true);
    expect(unlockPills[0]!.classList.contains('nc-basecamp-unlock-pill--ding')).toBe(false);
    expect(onCardReveal).not.toHaveBeenCalled();
    expect(onUnlockHighlight).not.toHaveBeenCalled();

    // At t = 260ms: first card reveals (`echo_knell`)
    vi.advanceTimersByTime(260);
    expect(harvestCards[0]!.classList.contains('nc-basecamp-harvest-card--revealed')).toBe(true);
    expect(harvestCards[0]!.classList.contains('nc-basecamp-harvest-card--sealed')).toBe(false);
    expect(harvestCards[1]!.classList.contains('nc-basecamp-harvest-card--sealed')).toBe(true);
    expect(onCardReveal).toHaveBeenCalledTimes(1);
    expect(onCardReveal).toHaveBeenLastCalledWith(0, 'corrode_rust');

    // Re-updating with same lastRun (e.g. squad change) must NOT restart harvest reveal!
    controller.update({ ...preview, selectedStarterIds: ['echo_eave', 'corrode_moss'] }, {
      isPreview: false,
      reducedMotion: false,
    });
    expect(harvestCards[0]!.classList.contains('nc-basecamp-harvest-card--revealed')).toBe(true);

    // At t = 520ms: second card reveals (`seal_stele`)
    vi.advanceTimersByTime(260);
    expect(harvestCards[1]!.classList.contains('nc-basecamp-harvest-card--revealed')).toBe(true);
    expect(onCardReveal).toHaveBeenCalledTimes(2);
    expect(onCardReveal).toHaveBeenLastCalledWith(1, 'seal_stele');
    expect(onUnlockHighlight).not.toHaveBeenCalled();

    // At t = 740ms (+220ms after last flip): "叮" golden lacquer highlight triggers
    vi.advanceTimersByTime(220);
    expect(unlockPills[0]!.classList.contains('nc-basecamp-unlock-pill--ding')).toBe(true);
    expect(unlockPills[1]!.classList.contains('nc-basecamp-unlock-pill--ding')).toBe(true);
    expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
    expect(onUnlockHighlight).toHaveBeenCalledWith(2);

    // Hide & re-open under reducedMotion -> reveals everything immediately with zero delay
    controller.update(null);
    onCardReveal.mockClear();
    onUnlockHighlight.mockClear();

    controller.update(preview, { reducedMotion: true });
    const instantCards = walkElements(env.container, (el) =>
      el.classList.contains('nc-basecamp-harvest-card'),
    );
    const instantPills = walkElements(env.container, (el) =>
      el.classList.contains('nc-basecamp-unlock-pill'),
    );
    expect(instantCards.every((c) => c.classList.contains('nc-basecamp-harvest-card--revealed'))).toBe(true);
    expect(instantPills.every((p) => p.classList.contains('nc-basecamp-unlock-pill--ding'))).toBe(true);
    expect(onCardReveal).toHaveBeenCalledTimes(2);
    expect(onUnlockHighlight).toHaveBeenCalledTimes(1);

    // Hide, reopen in full motion, and destroy mid-flight -> cancels pending timers & zeroes every canvas!
    controller.update(null);
    onCardReveal.mockClear();
    onUnlockHighlight.mockClear();
    controller.update(preview, { isPreview: false, reducedMotion: false });
    expect(env.createdCanvases.length).toBeGreaterThan(0);

    vi.advanceTimersByTime(100);
    controller.destroy();
    expect(controller.isOpen()).toBe(false);
    expect(env.windowListeners.length).toBe(0);

    // Advancing timers after destroy must fire ZERO callbacks
    vi.advanceTimersByTime(5000);
    expect(onCardReveal).not.toHaveBeenCalled();
    expect(onUnlockHighlight).not.toHaveBeenCalled();

    // Every created canvas backing store is explicitly zeroed
    for (const canvas of env.createdCanvases) {
      expect(canvas.width).toBe(0);
      expect(canvas.height).toBe(0);
    }
  });

  it('handles minimal DOM stubs without classList safely and passes source hygiene checks', () => {
    const env = installFakeDom({ omitClassList: true });
    activeEnv = env;

    const controller = mountBaseCampOverlay(env.container as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onStartRun: vi.fn(),
    });
    expect(() => controller.update(createPreviewBaseCampView(), { reducedMotion: true })).not.toThrow();
    expect(controller.isOpen()).toBe(true);
    expect(() => controller.destroy()).not.toThrow();

    // Static source hygiene check on both new files: zero #FFFFFF, zero Math.random, zero forbidden terms
    const rootDir = path.resolve(process.cwd());
    for (const rel of ['src/ui/baseCampView.ts', 'src/ui/baseCampOverlay.ts']) {
      const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
      expect(src).not.toMatch(/#(?:fff|ffffff)\b/i);
      expect(src).not.toContain('Math.random');
      expect(findForbiddenTerm(src), `Forbidden term found in ${rel}`).toBeNull();
    }
  });
});
