import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { createRun } from '../src/sim/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { CodexEntryView, CodexView, SettlementView } from '../src/ui/viewModel';

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public readonly children: FakeElement[] = [];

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

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
  }
}

class FakeClassList {
  private readonly el: FakeElement;

  constructor(el: FakeElement) {
    this.el = el;
  }

  public add(token: string): void {
    this.toggle(token, true);
  }

  public remove(token: string): void {
    this.toggle(token, false);
  }

  public contains(token: string): boolean {
    return this.el.className.split(/\s+/).filter(Boolean).includes(token);
  }

  public toggle(token: string, force?: boolean): boolean {
    const tokens = new Set(this.el.className.split(/\s+/).filter(Boolean));
    const has = tokens.has(token);
    const shouldHave = force !== undefined ? force : !has;
    if (shouldHave) {
      tokens.add(token);
    } else {
      tokens.delete(token);
    }
    this.el.className = Array.from(tokens).join(' ');
    return shouldHave;
  }
}

let activeFakeDoc: FakeDocument | null = null;

function matchesSimpleSelector(el: FakeElement, selector: string): boolean {
  const s = selector.trim();
  if (s === '[role="dialog"]') {
    return el.getAttribute('role') === 'dialog';
  }
  const attrMatch = /^([a-z]+)?\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(s);
  if (attrMatch) {
    const tag = attrMatch[1];
    const attr = attrMatch[2]!;
    const expected = attrMatch[3];
    if (tag && el.tagName !== tag.toUpperCase()) {
      return false;
    }
    if (attr.startsWith('data-')) {
      const camel = attr
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      const val = el.dataset[camel];
      if (val === undefined) return false;
      return expected === undefined ? true : val === expected;
    }
    const attrVal = el.getAttribute(attr);
    if (attrVal === null) return false;
    return expected === undefined ? true : attrVal === expected;
  }
  if (s.startsWith('.')) {
    return el.classList.contains(s.slice(1));
  }
  return el.tagName === s.toUpperCase();
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public isConnected = true;
  public width = 0;
  public height = 0;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly classList: FakeClassList;
  public readonly listeners: ListenerEntry[] = [];
  private _textContent = '';

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(this);
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    this.children.length = 0;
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

  public getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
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
      (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public dispatch(type: string, event: Record<string, unknown>): void {
    for (const entry of [...this.listeners]) {
      if (entry.type === type) {
        entry.listener(event);
      }
    }
  }

  public focus(): void {
    if (activeFakeDoc) {
      activeFakeDoc.activeElement = this;
    }
  }

  public blur(): void {
    if (activeFakeDoc && activeFakeDoc.activeElement === this) {
      activeFakeDoc.activeElement = null;
    }
  }

  public getClientRects(): readonly { readonly width: number }[] {
    return this.hidden ? [] : [{ width: 100 }];
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeNode | null = this;
    while (cur instanceof FakeElement) {
      if (matchesSimpleSelector(cur, selector)) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const parts = selector
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return this.findAll((el) => parts.some((p) => matchesSimpleSelector(el, p)));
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
    for (const child of this.children) {
      visit(child);
    }
    return out;
  }

  public findByClass(cls: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(cls))[0] ?? null;
  }

  public getContext(): CanvasRenderingContext2D {
    const noop = () => {};
    return {
      save: noop,
      restore: noop,
      translate: noop,
      rotate: noop,
      scale: noop,
      setTransform: noop,
      clearRect: noop,
      fillRect: noop,
      strokeRect: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      fill: noop,
      stroke: noop,
      clip: noop,
      rect: noop,
      roundRect: noop,
      fillText: noop,
      strokeText: noop,
      measureText: () => ({ width: 0 }),
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      setLineDash: noop,
    } as unknown as CanvasRenderingContext2D;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
  }
}

class FakeDocument {
  public activeElement: FakeElement | null = null;
  public createElement(tag: string): FakeElement {
    return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
  }
}

interface FakeDomHarness {
  readonly host: FakeElement;
  readonly doc: FakeDocument;
  readonly windowListeners: ListenerEntry[];
  dispatchWindowKeyDown(key: string, shiftKey?: boolean): { readonly defaultPrevented: boolean };
  teardown(): void;
}

function installFakeDom(): FakeDomHarness {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevElement = (globalThis as Record<string, unknown>).Element;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevHTMLButtonElement = (globalThis as Record<string, unknown>).HTMLButtonElement;

  const doc = new FakeDocument();
  activeFakeDoc = doc;
  const host = new FakeElement('div');
  const windowListeners: ListenerEntry[] = [];

  const fakeWin = {
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    matchMedia: () => ({ matches: false }),
    addEventListener: (type: string, listener: (event: unknown) => void, capture = false) => {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener: (type: string, listener: (event: unknown) => void, capture = false) => {
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).Node = FakeNode;
  (globalThis as Record<string, unknown>).Element = FakeElement;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).HTMLButtonElement = FakeButtonElement;

  return {
    host,
    doc,
    windowListeners,
    dispatchWindowKeyDown(key: string, shiftKey = false) {
      let defaultPrevented = false;
      const ev = {
        key,
        code: key === 'Tab' ? 'Tab' : key,
        shiftKey,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        preventDefault: () => {
          defaultPrevented = true;
        },
        stopPropagation: () => {},
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(ev);
        }
      }
      return { defaultPrevented };
    },
    teardown() {
      activeFakeDoc = null;
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).Node = prevNode;
      (globalThis as Record<string, unknown>).Element = prevElement;
      (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
      (globalThis as Record<string, unknown>).HTMLButtonElement = prevHTMLButtonElement;
    },
  };
}

function readStylesCss(): string {
  return fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
}

function extractMediaBlock(css: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(css);
  if (!match || match.index === undefined) {
    return '';
  }
  const openIdx = css.indexOf('{', match.index);
  if (openIdx < 0) {
    return '';
  }
  let depth = 0;
  for (let i = openIdx; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return css.slice(openIdx + 1, i);
      }
    }
  }
  return '';
}

function buildLiveCodex48(): CodexView {
  const run = createRun(20261129, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
  });
  return projectRunStateToViewModel(run, { content: CONTENT_PACK }).codex;
}

describe('R15 Read-Only Audit Fixes (P1-1, P1-2, P1-3, P2-2, P2-6, P2-7)', () => {
  let activeDom: FakeDomHarness | null = null;

  afterEach(() => {
    if (activeDom) {
      activeDom.teardown();
      activeDom = null;
    }
  });

  it('P1-1: projects exact sorted floors & contiguous-run habitatLabels in liveAdapter & previewAdapter and excludes non-encounter gap floors in CodexModal floor filter', () => {
    const liveCodex = buildLiveCodex48();
    const previewCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;

    expect(liveCodex.entries.length).toBe(CONTENT_PACK.species.length);
    expect(previewCodex.entries.length).toBe(CONTENT_PACK.species.length);

    const expectedHabitats: Readonly<
      Record<string, { readonly floors: readonly number[]; readonly label: string }>
    > = {
      corrode_abyss: { floors: [3, 5], label: '第 3、5 层·镇守' },
      echo_chime: { floors: [3, 5], label: '第 3、5 层' },
      ember_kiln: { floors: [3, 5], label: '第 3、5 层·镇守' },
      echo_torch: { floors: [3, 5], label: '第 3、5 层' },
      echo_string: { floors: [2, 4], label: '第 2、4 层' },
      ember_phosphor: { floors: [2, 4], label: '第 2、4 层' },
      echo_knell: { floors: [1, 2, 4], label: '第 1–2、4 层' },
      seal_inscribe: { floors: [1, 2, 4], label: '第 1–2、4 层' },
      echo_sheng: { floors: [2, 3, 5], label: '第 2–3、5 层' },
      seal_rime: { floors: [2, 3, 5], label: '第 2–3、5 层' },
      corrode_fume: { floors: [3, 4, 5], label: '第 3–5 层·镇守' },
    };

    for (const [speciesId, expected] of Object.entries(expectedHabitats)) {
      const liveEntry = liveCodex.entries.find((e) => e.speciesId === speciesId);
      expect(liveEntry, `live entry ${speciesId}`).toBeDefined();
      expect(liveEntry?.floors).toEqual(expected.floors);
      expect(liveEntry?.habitatLabel).toBe(expected.label);

      const previewEntry = previewCodex.entries.find((e) => e.speciesId === speciesId);
      expect(previewEntry, `preview entry ${speciesId}`).toBeDefined();
      expect(previewEntry?.floors).toEqual(expected.floors);
      expect(previewEntry?.habitatLabel).toBe(expected.label);
    }

    // All 48 species keep `habitatLabel` starting with '第 ' and non-empty sorted `floors`
    for (const entry of [...liveCodex.entries, ...previewCodex.entries]) {
      expect(entry.habitatLabel).toMatch(/^第 \d/);
      expect(entry.floors && entry.floors.length > 0).toBe(true);
      expect(entry.floors?.[0]).toBe(entry.minFloor);
    }

    // CodexModal floor filter checks exact floors on real 48-species CONTENT_PACK
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    modal.open(liveCodex);

    const filterBar = activeDom.host.findByClass('nc-codex-filters')!;
    const selectFloor = (floor: string): string[] => {
      const chip = filterBar.findAll(
        (el) => el.dataset.filterKind === 'floor' && el.dataset.filterValue === floor,
      )[0]!;
      filterBar.dispatch('click', { target: chip });
      return activeDom!.host
        .findAll((el) => el.classList.contains('nc-codex-card'))
        .map((c) => c.dataset.speciesId ?? '');
    };

    const floor4Ids = selectFloor('4');
    expect(floor4Ids).not.toContain('corrode_abyss');
    expect(floor4Ids).not.toContain('echo_chime');
    expect(floor4Ids).not.toContain('ember_kiln');
    expect(floor4Ids).not.toContain('echo_torch');
    expect(floor4Ids).toContain('echo_knell');
    expect(floor4Ids).toContain('seal_inscribe');
    expect(floor4Ids).toContain('corrode_fume');

    const floor3Ids = selectFloor('3');
    expect(floor3Ids).not.toContain('echo_knell');
    expect(floor3Ids).not.toContain('seal_inscribe');
    expect(floor3Ids).not.toContain('echo_string');
    expect(floor3Ids).not.toContain('ember_phosphor');
    expect(floor3Ids).toContain('corrode_abyss');
    expect(floor3Ids).toContain('echo_chime');
    expect(floor3Ids).toContain('ember_kiln');
    expect(floor3Ids).toContain('echo_torch');
    expect(floor3Ids).toContain('echo_sheng');
    expect(floor3Ids).toContain('seal_rime');

    // Fallback parsing when `floors` array is omitted (only `habitatLabel` provided)
    const fallbackEntries: CodexEntryView[] = [
      {
        ...liveCodex.entries.find((e) => e.speciesId === 'corrode_abyss')!,
        floors: undefined,
        habitatLabel: '第 3、5 层·镇守',
      },
      {
        ...liveCodex.entries.find((e) => e.speciesId === 'echo_knell')!,
        floors: undefined,
        habitatLabel: '第 1–2、4 层',
      },
    ];
    modal.update({
      ...liveCodex,
      totalSpecies: fallbackEntries.length,
      entries: fallbackEntries,
    });

    const fallbackFloor4 = selectFloor('4');
    expect(fallbackFloor4).toEqual(['echo_knell']);

    const fallbackFloor3 = selectFloor('3');
    expect(fallbackFloor3).toEqual(['corrode_abyss']);

    modal.destroy();
  });

  it('P1-2: adds unclipped hover bridge across the 5px relic popover gap, raises 720p battle cap to 144px, and unclips explore-mode relic popover', () => {
    const css = readStylesCss();
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);

    // 720p cap raised from 122px to 144px while preserving overflow-y: auto
    expect(block780).toMatch(/\.nc-relic-popover\s*\{[^}]*max-height:\s*144px/);
    expect(block780).toMatch(/\.nc-relic-popover\s*\{[^}]*overflow-y:\s*auto/);
    expect(block780).not.toMatch(/\.nc-relic-popover\s*\{[^}]*max-height:\s*122px/);

    // Base cap remains 145px (preserving tests/ui-quality-audit.test.ts:1995 `14[0-8]px`)
    expect(css).toMatch(/\.nc-relic-popover\s*\{[^}]*max-height:\s*14[0-8]px/);

    // Explore-mode (when .nc-binding-bar is hidden) allows unclipped tall relic popover
    expect(css).toMatch(
      /\.nc-binding-bar\[hidden\]\s*\+\s*\.nc-bottom-dock\s+\.nc-relic-popover\s*\{[^}]*max-height:\s*(?:2\d\d|none)/,
    );

    // Unclipped transparent hover bridge on open .nc-relic-panel::before spanning the 5px gap
    // (NOT clipped by .nc-relic-popover's overflow-y: auto and adding zero phantom scroll overflow)
    expect(css).toMatch(
      /\.nc-hud--relic-open\s+\.nc-relic-panel::before\s*\{[^}]*content:\s*['"]['"][^}]*position:\s*absolute[^}]*bottom:\s*100%[^}]*height:\s*[6-9]px[^}]*pointer-events:\s*auto/s,
    );
  });

  it('P1-3: renders compact card-only floor chips on .nc-codex-card-floor while preserving full habitatLabel in card aria-label and detail inspector', () => {
    const liveCodex = buildLiveCodex48();
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    modal.open(liveCodex);

    const cards = activeDom.host.findAll((el) => el.classList.contains('nc-codex-card'));
    expect(cards.length).toBe(CONTENT_PACK.species.length);

    const byId = new Map(cards.map((c) => [c.dataset.speciesId ?? '', c]));

    const expectedCompact: Readonly<Record<string, { readonly chip: string; readonly full: string }>> = {
      corrode_fume: { chip: '3–5层', full: '第 3–5 层·镇守' },
      corrode_abyss: { chip: '3、5层', full: '第 3、5 层·镇守' },
      echo_knell: { chip: '1–2、4层', full: '第 1–2、4 层' },
      corrode_moss: { chip: '1层', full: '第 1 层' },
    };

    for (const [id, exp] of Object.entries(expectedCompact)) {
      const card = byId.get(id);
      expect(card, `card ${id}`).toBeDefined();
      const floorEl = card!.findByClass('nc-codex-card-floor');
      expect(floorEl?.textContent).toBe(exp.chip);
      expect(card!.getAttribute('aria-label')).toContain(exp.full);
    }

    // Verify a single-floor species renders compact e.g. '1层' or '5层' and zero card chips contain '第 ' or '镇守'
    const allFloorChips = cards.map((c) => c.findByClass('nc-codex-card-floor')?.textContent ?? '');
    expect(allFloorChips.some((txt) => /^\d+层$/.test(txt))).toBe(true);
    for (const txt of allFloorChips) {
      expect(txt).not.toContain('第 ');
      expect(txt).not.toContain('镇守');
      expect(txt).toMatch(/层$/);
    }

    // Clicking corrode_abyss card shows FULL habitatLabel in the right-hand detail inspector
    const grid =
      activeDom.host.findByClass('nc-codex-sections') ??
      activeDom.host.findByClass('nc-codex-grid')!;
    grid.dispatch('click', { target: byId.get('corrode_abyss') });
    const detailFloorPill = activeDom.host.findByClass('nc-detail-pill--floor');
    expect(detailFloorPill?.textContent).toBe('出没 · 第 3、5 层·镇守');

    modal.destroy();
  });

  it('P2-2: SettlementOverlay focuses first actionable control on open, traps Tab/Shift+Tab, defers to stacked dialogs, tears down listeners, and tolerates minimal headless stubs', () => {
    activeDom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const settlement: SettlementView = {
      outcome: 'defeat',
      floorReached: 2,
      maxFloor: 5,
      turnsElapsed: 44,
      newlyBoundSpecies: [],
      relicsCollected: 1,
    };

    const onRestartRun = vi.fn();
    const onOpenCodex = vi.fn();
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onRestartRun,
      onOpenCodex,
    });

    const card = activeDom.host.findByClass('nc-settlement-card')!;
    const restartBtn = activeDom.host.findByClass('nc-settlement-cta')!;
    const codexBtn = activeDom.host.findAll(
      (el) => el.tagName === 'BUTTON' && el !== restartBtn,
    )[0]!;

    expect(card.tabIndex).toBe(-1);

    // Closed -> open focuses restartBtn
    overlay.update(settlement, codex, false);
    expect(activeDom.doc.activeElement).toBe(restartBtn);

    // Moving focus to codexBtn and calling update() again while open must NOT steal focus back
    codexBtn.focus();
    overlay.update({ ...settlement, turnsElapsed: 45 }, codex, false);
    expect(activeDom.doc.activeElement).toBe(codexBtn);

    // Tab at last focusable (codexBtn) wraps to restartBtn
    const wrapForward = activeDom.dispatchWindowKeyDown('Tab', false);
    expect(wrapForward.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).toBe(restartBtn);

    // Shift+Tab at first focusable (restartBtn) wraps to codexBtn
    const wrapBackward = activeDom.dispatchWindowKeyDown('Tab', true);
    expect(wrapBackward.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).toBe(codexBtn);

    // Focus outside settlement dialog is pulled back in on Tab
    const outsideBtn = activeDom.doc.createElement('button');
    outsideBtn.focus();
    const pullIn = activeDom.dispatchWindowKeyDown('Tab', false);
    expect(pullIn.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).toBe(restartBtn);

    // If another dialog (e.g. Codex modal opened via [C]) holds focus, settlement yields cleanly
    const stackedDialog = activeDom.doc.createElement('div');
    stackedDialog.setAttribute('role', 'dialog');
    const stackedBtn = activeDom.doc.createElement('button');
    stackedDialog.appendChild(stackedBtn);
    stackedBtn.focus();
    const deferred = activeDom.dispatchWindowKeyDown('Tab', false);
    expect(deferred.defaultPrevented).toBe(false);
    expect(activeDom.doc.activeElement).toBe(stackedBtn);

    // Close -> reopen in preview mode (restartBtn disabled) focuses codexBtn
    overlay.update(null, codex, false);
    overlay.update(settlement, codex, true);
    expect(restartBtn.disabled).toBe(true);
    expect(activeDom.doc.activeElement).toBe(codexBtn);

    // Destroy removes window keydown listener cleanly
    const listenersBeforeDestroy = activeDom.windowListeners.length;
    expect(listenersBeforeDestroy).toBeGreaterThan(0);
    overlay.destroy();
    expect(activeDom.windowListeners.length).toBe(listenersBeforeDestroy - 1);

    // When both restartBtn is disabled AND codexBtn is hidden, opening focuses card (tabIndex = -1)
    const bareOverlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement);
    const bareCard = activeDom.host.findByClass('nc-settlement-card')!;
    bareOverlay.update(settlement, codex, false);
    expect(activeDom.doc.activeElement).toBe(bareCard);
    const bareTab = activeDom.dispatchWindowKeyDown('Tab', false);
    expect(bareTab.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).toBe(bareCard);
    bareOverlay.destroy();

    // Minimal headless DOM stub without focus() or document.activeElement must never throw
    const prevDoc = (globalThis as Record<string, unknown>).document;
    const minimalEl = (tag: string): Record<string, unknown> => {
      const node: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        hidden: false,
        disabled: false,
        type: '',
        tabIndex: -1,
        children: [] as unknown[],
        style: {},
        setAttribute: () => {},
        appendChild: (c: unknown) => {
          (node.children as unknown[]).push(c);
          return c;
        },
        replaceChildren: () => {
          (node.children as unknown[]).length = 0;
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        remove: () => {},
        getContext: () => null,
      };
      return node;
    };
    (globalThis as Record<string, unknown>).document = {
      createElement: minimalEl,
    };
    const stubHost = minimalEl('div');
    const stubOverlay = mountSettlementOverlay(stubHost as unknown as HTMLElement, {
      onRestartRun,
    });
    expect(() => stubOverlay.update(settlement, codex, false)).not.toThrow();
    expect(() => activeDom!.dispatchWindowKeyDown('Tab', false)).not.toThrow();
    expect(() => stubOverlay.destroy()).not.toThrow();
    (globalThis as Record<string, unknown>).document = prevDoc;
  });

  it('P2-6 & P2-7: tightens .nc-bottom-region gap to 12px at <=780px height and normalizes previewAdapter relic copy to 最大气血', () => {
    const css = readStylesCss();
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780).toMatch(/\.nc-bottom-region\s*\{[^}]*gap:\s*12px/);

    const previewSnap = createPreviewViewModelSource('dungeon').getSnapshot();
    const ashCenser = previewSnap.relics.find((r) => r.id === 'rel_ash_censer');
    expect(ashCenser).toBeDefined();
    expect(ashCenser?.upside).toContain('最大气血');
    expect(ashCenser?.upside).not.toContain('最大生命');
  });
});
