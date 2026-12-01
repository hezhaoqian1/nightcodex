import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
  SANCTUARY_UNLOCK_RULES,
  findForbiddenTerm,
} from '../src/data/index';
import {
  isValidDifficultyRecords,
  isValidRunChronicle,
  summarizeMetaChronicle,
  type MetaChronicleSummary,
  type MetaProgress,
} from '../src/save/storage';
import type { ContentPack, UnlockRuleDef } from '../src/sim/index';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import {
  buildBaseCampView,
  buildLiveBaseCampView,
  createPreviewBaseCampView,
  type BaseCampView,
} from '../src/ui/baseCampView';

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
  readonly tagName: string;
  id = '';
  type = '';
  title = '';
  hidden = false;
  disabled = false;
  tabIndex = 0;
  width = 0;
  height = 0;
  isContentEditable = false;
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  parentNode: FakeElement | null = null;
  readonly children: FakeElement[] = [];
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly listeners: ListenerEntry[] = [];
  private _className = '';
  private _textContent = '';
  private readonly ownerDoc: FakeDocument;

  constructor(tagName: string, ownerDoc: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc;
  }

  get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === this.ownerDoc.root) {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  get className(): string {
    return this._className;
  }

  set className(val: string) {
    this._className = val;
  }

  get classList() {
    const getTokens = () => this._className.split(/\s+/).filter(Boolean);
    return {
      add: (...tokens: string[]) => {
        const set = new Set(getTokens());
        for (const t of tokens) {
          if (t) set.add(t);
        }
        this._className = Array.from(set).join(' ');
      },
      remove: (...tokens: string[]) => {
        const drop = new Set(tokens);
        this._className = getTokens()
          .filter((t) => !drop.has(t))
          .join(' ');
      },
      contains: (token: string) => getTokens().includes(token),
    };
  }

  get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this._textContent = val;
    if (this.children.length > 0) {
      for (const child of this.children) {
        child.parentNode = null;
      }
      this.children.length = 0;
    }
  }

  appendChild(child: FakeElement): FakeElement {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  remove(): void {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'hidden') {
      this.hidden = true;
    }
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
    if (name === 'hidden') {
      this.hidden = false;
    }
  }

  contains(target: FakeElement | null): boolean {
    let cur = target;
    while (cur !== null) {
      if (cur === this) {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[hidden]' && cur.hidden) {
        return cur;
      }
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
    this.listeners.push({
      type,
      listener,
      capture: typeof capture === 'boolean' ? capture : false,
    });
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((l) => l.type === type && l.listener === listener);
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  dispatch(type: string, eventObj?: Record<string, unknown>): void {
    const payload = { target: this, ...(eventObj ?? {}) };
    for (const entry of [...this.listeners]) {
      if (entry.type === type) {
        entry.listener(payload);
      }
    }
  }

  click(): void {
    if (this.disabled) {
      return;
    }
    this.dispatch('click');
  }

  focus(): void {
    this.ownerDoc.activeElement = this;
    this.dispatch('focus');
  }

  blur(): void {
    if (this.ownerDoc.activeElement === this) {
      this.ownerDoc.activeElement = null;
    }
    this.dispatch('blur');
  }

  getContext(type: string): CanvasRenderingContext2D | null {
    if (type !== '2d') {
      return null;
    }
    return createNoopCanvasCtx();
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        let matched = false;
        if (selector === '[role="dialog"]') {
          matched = child.getAttribute('role') === 'dialog';
        } else if (selector === 'button') {
          matched = child.tagName === 'BUTTON';
        } else if (selector.includes('button:not([disabled])')) {
          matched =
            (child.tagName === 'BUTTON' && !child.disabled) ||
            (child.attributes.has('tabindex') && child.getAttribute('tabindex') !== '-1');
        } else if (selector.startsWith('.')) {
          matched = child.classList.contains(selector.slice(1));
        }
        if (matched) {
          out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (predicate(child)) {
          out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  findByClass(cls: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(cls))[0] ?? null;
  }

  findAllByClass(cls: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(cls));
  }
}

class FakeDocument {
  activeElement: FakeElement | null = null;
  readonly root: FakeElement;

  constructor() {
    this.root = new FakeElement('div', this);
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
}

interface FakeDomEnv {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly windowListeners: ListenerEntry[];
  dispatchWindowKeyDown(init: {
    readonly key?: string;
    readonly code?: string;
    readonly repeat?: boolean;
    readonly shiftKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly metaKey?: boolean;
    readonly altKey?: boolean;
    readonly isComposing?: boolean;
    readonly defaultPrevented?: boolean;
    readonly target?: unknown;
  }): {
    readonly defaultPrevented: boolean;
    readonly stopped: boolean;
    readonly stoppedImmediate: boolean;
  };
  restore(): void;
}

function installFakeDom(): FakeDomEnv {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;

  const doc = new FakeDocument();
  const host = doc.root;
  const windowListeners: ListenerEntry[] = [];

  const fakeWin = {
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      windowListeners.push({
        type,
        listener,
        capture: typeof capture === 'boolean' ? capture : false,
      });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      const cap = typeof capture === 'boolean' ? capture : false;
      const idx = windowListeners.findIndex(
        (l) => l.type === type && l.listener === listener && l.capture === cap,
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  (globalThis as { window?: unknown }).window = fakeWin;
  (globalThis as { document?: unknown }).document = doc;

  return {
    doc,
    host,
    windowListeners,
    dispatchWindowKeyDown(init) {
      let defaultPrevented = Boolean(init.defaultPrevented);
      let stopped = false;
      let stoppedImmediate = false;
      const event = {
        key: init.key ?? '',
        code: init.code ?? '',
        repeat: Boolean(init.repeat),
        shiftKey: Boolean(init.shiftKey),
        ctrlKey: Boolean(init.ctrlKey),
        metaKey: Boolean(init.metaKey),
        altKey: Boolean(init.altKey),
        isComposing: Boolean(init.isComposing),
        target: init.target ?? null,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        stopImmediatePropagation() {
          stopped = true;
          stoppedImmediate = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(event);
          if (stoppedImmediate) {
            break;
          }
        }
      }
      return { defaultPrevented, stopped, stoppedImmediate };
    },
    restore() {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
      if (prevDocument === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevDocument;
      }
    },
  };
}

function makeMetaWithChronicle(overrides?: Partial<MetaProgress>): MetaProgress {
  const boundIds = CONTENT_PACK.species.slice(0, 12).map((s) => s.id);
  const entries: Record<
    string,
    {
      readonly speciesId: string;
      readonly seenCount: number;
      readonly pactedCount: number;
      readonly discoveredAffixes: readonly string[];
    }
  > = {};
  for (const id of boundIds) {
    entries[id] = {
      speciesId: id,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  const totalSpecies = CONTENT_PACK.species.length;
  return {
    codex: {
      entries,
      pactedSpeciesCount: boundIds.length,
      totalSpeciesCount: totalSpecies,
      globalBonusBp: Math.min(1000, Math.floor((boundIds.length * 1000) / totalSpecies)),
    },
    unlockedRelicIds: ['relic_night_lantern', 'relic_vermilion_cord'],
    bestFloor: 5,
    runsCompleted: 2,
    runsAttempted: 5,
    selectedStarterIds: [...SANCTUARY_DEFAULT_STARTER_SPECIES_IDS],
    selectedStartingRelicId: null,
    selectedDifficultyId: 'standard',
    chronicle: [
      {
        runNumber: 5,
        seed: 55005,
        difficulty: 'ashen',
        outcome: 'defeat',
        maxFloor: 4,
        turns: 33,
        defeatedCount: 9,
        bondedCount: 1,
        partySpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        relicIds: ['relic_night_lantern'],
        finalFoeSpeciesId: 'corrode_abyss',
        recordedOrder: 5,
      },
      {
        runNumber: 4,
        seed: 55004,
        difficulty: 'standard',
        outcome: 'victory',
        maxFloor: 5,
        turns: 41,
        defeatedCount: 14,
        bondedCount: 2,
        partySpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle'],
        relicIds: ['relic_night_lantern', 'relic_vermilion_cord'],
        recordedOrder: 4,
      },
    ],
    difficultyRecords: {
      standard: {
        runs: 3,
        victories: 2,
        currentStreak: 2,
        bestStreak: 2,
        bestFloor: 5,
        fastestVictoryTurns: 36,
      },
      ashen: {
        runs: 2,
        victories: 0,
        currentStreak: 0,
        bestStreak: 0,
        bestFloor: 4,
      },
    },
    ...overrides,
  };
}

function collectAllStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) {
      collectAllStrings(item, out);
    }
  } else if (value !== null && typeof value === 'object') {
    for (const val of Object.values(value)) {
      collectAllStrings(val, out);
    }
  }
  return out;
}

let activeEnv: FakeDomEnv | null = null;

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// 1. BaseCampView.chronicle Projection & Preview Showcase
// =============================================================================

describe('R53-B Item 1: BaseCampView.chronicle projection and createPreviewBaseCampView()', () => {
  it('projects summarizeMetaChronicle(meta, content) onto BaseCampView.chronicle in buildLiveBaseCampView', () => {
    const meta = makeMetaWithChronicle();
    const expectedChronicle = summarizeMetaChronicle(meta, CONTENT_PACK);
    const view = buildLiveBaseCampView({ content: CONTENT_PACK, meta });

    expect(view.chronicle).toEqual(expectedChronicle);
    expect(view.chronicle?.totalRuns).toBe(5);
    expect(view.chronicle?.totalVictories).toBe(2);
    expect(view.chronicle?.recentRuns).toHaveLength(2);
    expect(view.chronicle?.difficulties.find((d) => d.difficulty === 'standard')?.cleared).toBe(true);
    expect(view.chronicle?.difficulties.find((d) => d.difficulty === 'ashen')?.runs).toBe(2);
  });

  it('passes explicit chronicle (or null) cleanly through buildBaseCampView without breaking omission', () => {
    const meta = makeMetaWithChronicle();
    const summary = summarizeMetaChronicle(meta, CONTENT_PACK);

    const withChronicle = buildBaseCampView({ content: CONTENT_PACK, meta, chronicle: summary });
    expect(withChronicle.chronicle).toEqual(summary);

    const withNull = buildBaseCampView({ content: CONTENT_PACK, meta, chronicle: null });
    expect(withNull.chronicle).toBeNull();

    const omitted = buildBaseCampView({ content: CONTENT_PACK, meta });
    expect(omitted.chronicle).toBeUndefined();
  });

  it('populates a frozen, schema-valid preview chronicle and dynamic starter pool in createPreviewBaseCampView()', () => {
    const preview = createPreviewBaseCampView();
    expect(Object.isFrozen(preview)).toBe(true);

    // Dynamic starter pool matches SANCTUARY_UNLOCK_RULES + SANCTUARY_DEFAULT_STARTER_SPECIES_IDS
    const expectedStarterPoolIds = new Set<string>([
      ...SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
      ...SANCTUARY_UNLOCK_RULES.flatMap((r) =>
        r.reward.kind === 'starter_species' ? [r.reward.speciesId] : [],
      ),
    ]);
    expect(preview.starters.length).toBe(expectedStarterPoolIds.size);

    // Realistic preview chronicle consistent with runsAttempted=4, runsCompleted=1, bestFloor=3
    expect(preview.chronicle).toBeDefined();
    expect(preview.chronicle).not.toBeNull();
    expect(Object.isFrozen(preview.chronicle)).toBe(true);
    expect(preview.chronicle!.totalRuns).toBe(4);
    expect(preview.chronicle!.totalVictories).toBe(1);
    expect(preview.chronicle!.bestFloor).toBe(3);
    expect(preview.chronicle!.recentRuns.length).toBe(2);
    expect(isValidRunChronicle(preview.chronicle!.recentRuns)).toBe(true);

    const stdDiff = preview.chronicle!.difficulties.find((d) => d.difficulty === 'standard');
    expect(stdDiff).toBeDefined();
    expect(stdDiff!.cleared).toBe(true);
    expect(stdDiff!.runs).toBe(4);
    expect(stdDiff!.victories).toBe(1);
    expect(stdDiff!.winRateBp).toBe(2500);
    expect(stdDiff!.bestStreak).toBe(1);
    expect(stdDiff!.fastestVictoryTurns).toBeGreaterThan(0);

    // Validate record invariants directly
    expect(
      isValidDifficultyRecords({
        standard: {
          runs: stdDiff!.runs,
          victories: stdDiff!.victories,
          currentStreak: stdDiff!.currentStreak,
          bestStreak: stdDiff!.bestStreak,
          bestFloor: stdDiff!.bestFloor,
          ...(stdDiff!.fastestVictoryTurns !== null
            ? { fastestVictoryTurns: stdDiff!.fastestVictoryTurns }
            : {}),
        },
      }),
    ).toBe(true);

    for (const str of collectAllStrings(preview)) {
      expect(findForbiddenTerm(str), `Forbidden term in preview string "${str}"`).toBeNull();
    }
  });
});

// =============================================================================
// 2. [H] 夜行志 Header Entry & KeyH Shortcut Guards
// =============================================================================

describe('R53-B Item 2: Base Camp [H] 夜行志 header entry & KeyH shortcut', () => {
  it('renders [H] 夜行志 button right beside [C] 翻阅兽谱 when onOpenChronicle is supplied, and hides it cleanly when omitted', () => {
    activeEnv = installFakeDom();
    const preview = createPreviewBaseCampView();
    const onOpenChronicle = vi.fn();
    const onOpenCodex = vi.fn();

    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onOpenCodex,
      onOpenChronicle,
      onStartRun: vi.fn(),
    });
    ctrl.update(preview, { isPreview: false, reducedMotion: true });

    const headerRight = activeEnv.host.findByClass('nc-basecamp-header-right')!;
    const chronicleBtn = activeEnv.host.findByClass('nc-basecamp-chronicle-btn')!;
    const codexBtn = activeEnv.host.findByClass('nc-basecamp-codex-btn')!;

    expect(chronicleBtn).not.toBeNull();
    expect(chronicleBtn.parentNode).toBe(headerRight);
    expect(codexBtn.parentNode).toBe(headerRight);
    expect(Math.abs(headerRight.children.indexOf(chronicleBtn) - headerRight.children.indexOf(codexBtn))).toBe(1);
    expect(chronicleBtn.classList.contains('nc-btn')).toBe(true);
    expect(chronicleBtn.textContent).toBe('[H] 夜行志');
    expect(chronicleBtn.title).toBe('查看近 10 局夜行志、各难度专精与跨设备备份码 [H]');
    expect(chronicleBtn.getAttribute('aria-label')).toContain('夜行志');
    expect(chronicleBtn.hidden).toBe(false);
    expect(chronicleBtn.disabled).toBe(false);
    expect(findForbiddenTerm(chronicleBtn.textContent)).toBeNull();
    expect(findForbiddenTerm(chronicleBtn.title)).toBeNull();
    expect(findForbiddenTerm(chronicleBtn.getAttribute('aria-label') ?? '')).toBeNull();

    // Clicking button triggers onOpenChronicle
    chronicleBtn.click();
    expect(onOpenChronicle).toHaveBeenCalledTimes(1);

    // Remains visible and clickable (and responds to KeyH) in preview mode (?preview=base_camp)
    ctrl.update(preview, { isPreview: true, reducedMotion: true });
    expect(chronicleBtn.hidden).toBe(false);
    expect(chronicleBtn.disabled).toBe(false);
    chronicleBtn.click();
    expect(onOpenChronicle).toHaveBeenCalledTimes(2);
    const previewKeyRes = activeEnv.dispatchWindowKeyDown({ code: 'KeyH', key: 'h' });
    expect(previewKeyRes.defaultPrevented).toBe(true);
    expect(onOpenChronicle).toHaveBeenCalledTimes(3);

    ctrl.destroy();

    // When onOpenChronicle is omitted: button is hidden & disabled, excluded from focusables, and KeyH is NOT swallowed
    const ctrlNoChronicle = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onOpenCodex,
      onStartRun: vi.fn(),
    });
    ctrlNoChronicle.update(preview, { isPreview: false, reducedMotion: true });
    const hiddenBtn = activeEnv.host.findByClass('nc-basecamp-chronicle-btn')!;
    expect(hiddenBtn.hidden).toBe(true);
    expect(hiddenBtn.disabled).toBe(true);
    const shell = activeEnv.host.findByClass('nc-basecamp-shell')!;
    const focusables = shell.querySelectorAll('button:not([disabled])');
    expect(focusables).not.toContain(hiddenBtn);
    const keyRes = activeEnv.dispatchWindowKeyDown({ code: 'KeyH', key: 'h' });
    expect(keyRes.defaultPrevented).toBe(false);
    ctrlNoChronicle.destroy();
  });

  it('wires KeyH / h / H shortcut with strict guards for defaultPrevented, repeat, modifiers, IME, editable targets, higher dialogs, and cleanup', () => {
    activeEnv = installFakeDom();
    const preview = createPreviewBaseCampView();
    const onOpenChronicle = vi.fn();

    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onOpenChronicle,
      onStartRun: vi.fn(),
    });
    ctrl.update(preview, { isPreview: false, reducedMotion: true });

    // KeyH / 'h' / 'H' fires callback and consumes event completely
    const r1 = activeEnv.dispatchWindowKeyDown({ code: 'KeyH', key: 'h' });
    expect(r1.defaultPrevented).toBe(true);
    expect(r1.stopped).toBe(true);
    expect(r1.stoppedImmediate).toBe(true);
    expect(onOpenChronicle).toHaveBeenCalledTimes(1);

    const r2 = activeEnv.dispatchWindowKeyDown({ key: 'H' });
    expect(r2.defaultPrevented).toBe(true);
    expect(onOpenChronicle).toHaveBeenCalledTimes(2);

    // repeat: consumes keydown without re-firing callback
    onOpenChronicle.mockClear();
    const rRepeat = activeEnv.dispatchWindowKeyDown({ code: 'KeyH', key: 'h', repeat: true });
    expect(rRepeat.defaultPrevented).toBe(true);
    expect(onOpenChronicle).not.toHaveBeenCalled();

    // defaultPrevented: ignored
    const rPrev = activeEnv.dispatchWindowKeyDown({
      code: 'KeyH',
      key: 'h',
      defaultPrevented: true,
    });
    expect(rPrev.stopped).toBe(false);
    expect(onOpenChronicle).not.toHaveBeenCalled();

    // Modifiers (ctrl / meta / alt): ignored without consuming
    for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }] as const) {
      const rMod = activeEnv.dispatchWindowKeyDown({ code: 'KeyH', key: 'h', ...mod });
      expect(rMod.defaultPrevented).toBe(false);
      expect(onOpenChronicle).not.toHaveBeenCalled();
    }

    // IME composing & Process key: ignored
    expect(
      activeEnv.dispatchWindowKeyDown({ code: 'KeyH', key: 'h', isComposing: true })
        .defaultPrevented,
    ).toBe(false);
    expect(
      activeEnv.dispatchWindowKeyDown({ code: 'KeyH', key: 'Process' }).defaultPrevented,
    ).toBe(false);
    expect(onOpenChronicle).not.toHaveBeenCalled();

    // Editable targets (INPUT, TEXTAREA, SELECT, contentEditable): ignored
    for (const tag of ['input', 'textarea', 'select'] as const) {
      const field = activeEnv.doc.createElement(tag);
      activeEnv.doc.activeElement = field;
      const res = activeEnv.dispatchWindowKeyDown({ code: 'KeyH', key: 'h', target: field });
      expect(res.defaultPrevented).toBe(false);
      expect(onOpenChronicle).not.toHaveBeenCalled();
    }
    const editableDiv = activeEnv.doc.createElement('div');
    editableDiv.isContentEditable = true;
    activeEnv.doc.activeElement = editableDiv;
    expect(
      activeEnv.dispatchWindowKeyDown({ code: 'KeyH', key: 'h', target: editableDiv })
        .defaultPrevented,
    ).toBe(false);
    expect(onOpenChronicle).not.toHaveBeenCalled();
    activeEnv.doc.activeElement = null;

    // Higher visible [role="dialog"] (e.g. Chronicle or Codex modal): Base Camp MUST NOT intercept KeyH
    const higherModal = activeEnv.doc.createElement('div');
    higherModal.setAttribute('role', 'dialog');
    higherModal.hidden = false;
    activeEnv.host.appendChild(higherModal);
    const rHigher = activeEnv.dispatchWindowKeyDown({ code: 'KeyH', key: 'h' });
    expect(rHigher.defaultPrevented).toBe(false);
    expect(onOpenChronicle).not.toHaveBeenCalled();
    higherModal.remove();

    // Closed overlay (update(null)): ignored
    ctrl.update(null);
    expect(activeEnv.dispatchWindowKeyDown({ code: 'KeyH', key: 'h' }).defaultPrevented).toBe(
      false,
    );
    expect(onOpenChronicle).not.toHaveBeenCalled();

    // Destroy cleans up click and window listeners
    ctrl.update(preview, { isPreview: false, reducedMotion: true });
    const chronicleBtn = activeEnv.host.findByClass('nc-basecamp-chronicle-btn')!;
    ctrl.destroy();
    expect(chronicleBtn.listeners).toHaveLength(0);
    expect(activeEnv.windowListeners).toHaveLength(0);
  });
});

// =============================================================================
// 3. Difficulty Mastery Tooltips & Loadout Signature Invalidation
// =============================================================================

describe('R53-B Item 3: Difficulty mastery tooltips without chip width bloat', () => {
  it('enriches difficulty chip tooltips with cleared and attempted mastery stats while preserving exact chip labels', () => {
    activeEnv = installFakeDom();
    const meta = makeMetaWithChronicle();
    const view = buildLiveBaseCampView({ content: CONTENT_PACK, meta });

    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onSelectDifficulty: vi.fn(),
      onOpenChronicle: vi.fn(),
      onStartRun: vi.fn(),
    });
    ctrl.update(view, { isPreview: false, reducedMotion: true });

    const chips = activeEnv.host.findAllByClass('nc-basecamp-loadout-chip');
    const stdBtn = chips.find((c) => c.dataset.difficultyId === 'standard')!;
    const ashenBtn = chips.find((c) => c.dataset.difficultyId === 'ashen')!;
    const abyssalBtn = chips.find((c) => c.dataset.difficultyId === 'abyssal')!;

    // Chip visible labels stay concise (zero width bloat at 1280x720)
    expect(stdBtn.textContent).toBe('常规夜行');
    expect(ashenBtn.textContent).toBe('灰烬深夜');
    expect(abyssalBtn.textContent).toBe('渊夜试炼');

    // Cleared difficulty tooltip: 已通关 · 胜率 66% · 最佳连胜 2 · 最快 36 回合 (consistent Math.floor truncation with Chronicle Modal)
    expect(stdBtn.title).toContain('常规夜行');
    expect(stdBtn.title).toContain('已通关 · 胜率 66% · 最佳连胜 2 · 最快 36 回合');
    expect(findForbiddenTerm(stdBtn.title)).toBeNull();

    // Attempted but not cleared tooltip: 已尝试 2 局 · 最高第 4 层
    expect(ashenBtn.title).toContain('灰烬深夜');
    expect(ashenBtn.title).toContain('已尝试 2 局 · 最高第 4 层');
    expect(ashenBtn.title).not.toContain('已通关');
    expect(findForbiddenTerm(ashenBtn.title)).toBeNull();

    // Untouched unlocked difficulty: no bogus mastery stats
    expect(abyssalBtn.title).toContain('渊夜试炼');
    expect(abyssalBtn.title).not.toContain('已通关');
    expect(abyssalBtn.title).not.toContain('已尝试');

    // Hovering cleared / attempted difficulty chip surfaces mastery stats in inline detail strip too
    const detailEl = activeEnv.host.findByClass('nc-basecamp-loadout-detail')!;
    stdBtn.dispatch('mouseenter');
    expect(detailEl.textContent).toContain('已通关 · 胜率 66% · 最佳连胜 2 · 最快 36 回合');
    ashenBtn.dispatch('mouseenter');
    expect(detailEl.textContent).toContain('已尝试 2 局 · 最高第 4 层');

    // Identical update preserves loadout chip DOM node identity (signature hit)
    ctrl.update(view, { isPreview: false, reducedMotion: true });
    const stdBtnAfterSame = activeEnv.host
      .findAllByClass('nc-basecamp-loadout-chip')
      .find((c) => c.dataset.difficultyId === 'standard')!;
    expect(stdBtnAfterSame).toBe(stdBtn);

    // Updating ONLY view.chronicle invalidates loadout signature and refreshes tooltip immediately
    const updatedChronicle: MetaChronicleSummary = {
      ...view.chronicle!,
      difficulties: view.chronicle!.difficulties.map((d) =>
        d.difficulty === 'standard'
          ? { ...d, runs: 4, victories: 3, winRateBp: 7500, bestStreak: 3, fastestVictoryTurns: 28 }
          : d.difficulty === 'abyssal'
            ? { ...d, cleared: true, runs: 1, victories: 1, winRateBp: 10000, bestStreak: 1, bestFloor: 5, fastestVictoryTurns: null }
            : d,
      ),
    };
    const nextView: BaseCampView = { ...view, chronicle: updatedChronicle };
    ctrl.update(nextView, { isPreview: false, reducedMotion: true });

    const stdBtnUpdated = activeEnv.host
      .findAllByClass('nc-basecamp-loadout-chip')
      .find((c) => c.dataset.difficultyId === 'standard')!;
    const abyssalBtnUpdated = activeEnv.host
      .findAllByClass('nc-basecamp-loadout-chip')
      .find((c) => c.dataset.difficultyId === 'abyssal')!;

    expect(stdBtnUpdated.title).toContain('已通关 · 胜率 75% · 最佳连胜 3 · 最快 28 回合');
    // Cleared without fastestVictoryTurns omits "最快" cleanly without printing null
    expect(abyssalBtnUpdated.title).toContain('已通关 · 胜率 100% · 最佳连胜 1');
    expect(abyssalBtnUpdated.title).not.toContain('最快');
    expect(abyssalBtnUpdated.title).not.toContain('null');

    ctrl.destroy();
  });
});

// =============================================================================
// 4. Dynamic 36-Unlock Rule Expansion Resilience (mon-content Unblocker)
// =============================================================================

describe('R53-B Item 4: Dynamic SANCTUARY_UNLOCK_RULES expansion (20 -> 36 rules) resilience', () => {
  it('derives Base Camp starter roster counts and filter tabs dynamically when ContentPack.unlockRules expands to 36 rules', () => {
    activeEnv = installFakeDom();

    // Synthesize a 36-rule expansion pack by appending 16 extra rules (8 extra starters + 8 extra relics)
    const existingStarterIds = new Set<string>([
      ...SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
      ...SANCTUARY_UNLOCK_RULES.flatMap((r) =>
        r.reward.kind === 'starter_species' ? [r.reward.speciesId] : [],
      ),
    ]);
    const existingRelicIds = new Set<string>(
      SANCTUARY_UNLOCK_RULES.flatMap((r) =>
        r.reward.kind === 'starting_relic' ? [r.reward.relicId] : [],
      ),
    );
    const extraStarters = CONTENT_PACK.species
      .filter((s) => !existingStarterIds.has(s.id) && s.rarity !== 'boss')
      .slice(0, 8);
    const extraRelics = CONTENT_PACK.relics.filter((r) => !existingRelicIds.has(r.id)).slice(0, 8);

    const syntheticRules: UnlockRuleDef[] = [
      ...SANCTUARY_UNLOCK_RULES,
      ...extraStarters.map((sp, idx): UnlockRuleDef => ({
        id: `synthetic_starter_${sp.id}`,
        order: 100 + idx,
        reward: { kind: 'starter_species', speciesId: sp.id },
        condition: { kind: 'codex_bound_count', count: 14 + idx * 2 },
        title: sp.name,
        conditionLabel: `兽谱累计入谱 ${14 + idx * 2} 种夜兽`,
        detail: `扩展规则测试首发夜兽「${sp.name}」。`,
      })),
      ...extraRelics.map((rel, idx): UnlockRuleDef => ({
        id: `synthetic_relic_${rel.id}`,
        order: 200 + idx,
        reward: { kind: 'starting_relic', relicId: rel.id },
        condition: { kind: 'codex_bound_count', count: 26 + idx * 2 },
        title: rel.name,
        conditionLabel: `兽谱累计入谱 ${26 + idx * 2} 种夜兽`,
        detail: `扩展规则测试起始遗物「${rel.name}」。`,
      })),
    ];
    expect(syntheticRules).toHaveLength(
      SANCTUARY_UNLOCK_RULES.length + extraStarters.length + extraRelics.length,
    );

    const expandedPack: ContentPack = {
      ...CONTENT_PACK,
      unlockRules: syntheticRules,
    };
    const expectedExpandedStarterPool = new Set<string>([
      ...SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
      ...syntheticRules.flatMap((r) =>
        r.reward.kind === 'starter_species' ? [r.reward.speciesId] : [],
      ),
    ]);
    expect(expectedExpandedStarterPool.size).toBe(existingStarterIds.size + extraStarters.length);

    const meta = makeMetaWithChronicle();
    const view = buildLiveBaseCampView({ content: expandedPack, meta });
    expect(view.starters).toHaveLength(expectedExpandedStarterPool.size);
    expect(view.unlockedCount + view.lockedCount).toBe(expectedExpandedStarterPool.size);

    const ctrl = mountBaseCampOverlay(activeEnv.host as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onOpenChronicle: vi.fn(),
      onStartRun: vi.fn(),
    });
    ctrl.update(view, { isPreview: false, reducedMotion: true });

    expect(activeEnv.host.findAllByClass('nc-starter-card')).toHaveLength(
      expectedExpandedStarterPool.size,
    );
    const allTab = activeEnv.host.findAll(
      (el) => el.dataset.filterKind === 'availability' && el.dataset.filterValue === 'all',
    )[0]!;
    const unlockedTab = activeEnv.host.findAll(
      (el) => el.dataset.filterKind === 'availability' && el.dataset.filterValue === 'unlocked',
    )[0]!;
    const lockedTab = activeEnv.host.findAll(
      (el) => el.dataset.filterKind === 'availability' && el.dataset.filterValue === 'locked',
    )[0]!;
    expect(allTab.textContent).toBe(`全部 (${expectedExpandedStarterPool.size})`);
    expect(unlockedTab.textContent).toBe(`可选 (${view.unlockedCount})`);
    expect(lockedTab.textContent).toBe(`未解锁 (${view.lockedCount})`);

    ctrl.destroy();
  });
});
