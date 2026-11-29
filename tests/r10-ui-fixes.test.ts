import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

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

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly classList: FakeClassList;
  public readonly listeners: ListenerEntry[] = [];
  public readonly scrollIntoViewCalls: Array<ScrollIntoViewOptions | boolean | undefined> = [];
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

  public scrollIntoView(arg?: ScrollIntoViewOptions | boolean): void {
    this.scrollIntoViewCalls.push(arg);
  }

  public getClientRects(): readonly { readonly width: number }[] {
    return this.hidden ? [] : [{ width: 100 }];
  }

  public getBoundingClientRect(): { left: number; top: number; width: number; height: number } {
    return { left: 0, top: 0, width: 0, height: 0 };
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
    const parts = selector.split(',').map((s) => s.trim()).filter(Boolean);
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
    return this.findAll((el) => el.className.split(/\s+/).includes(cls))[0] ?? null;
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
      setLineDash: noop,
      fillText: noop,
      strokeText: noop,
      measureText: () => ({ width: 24 }),
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    } as unknown as CanvasRenderingContext2D;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
    this.tabIndex = 0;
  }
}

function matchesSimpleSelector(el: FakeElement, sel: string): boolean {
  if (sel.includes('data-skip-species-id')) {
    return el.tagName === 'BUTTON' && el.dataset.skipSpeciesId !== undefined;
  }
  if (sel.includes('data-toggle-undiscovered')) {
    return el.tagName === 'BUTTON' && el.dataset.toggleUndiscovered !== undefined;
  }
  if (sel.includes('data-species-id')) {
    return el.tagName === 'BUTTON' && el.dataset.speciesId !== undefined;
  }
  if (sel.includes('data-filter-kind')) {
    return el.tagName === 'BUTTON' && el.dataset.filterKind !== undefined;
  }
  if (sel.includes('data-skill-slot')) {
    return el.dataset.skillSlot !== undefined;
  }
  if (sel.includes('button:not([disabled])')) {
    return el.tagName === 'BUTTON' && !el.disabled;
  }
  if (sel.includes('[tabindex]:not([tabindex="-1"])')) {
    return el.tabIndex >= 0;
  }
  if (sel.startsWith('.')) {
    return el.classList.contains(sel.slice(1));
  }
  return false;
}

interface FakeDocumentState {
  activeElement: FakeElement | null;
}

let activeFakeDoc: FakeDocumentState | null = null;

interface InstalledDom {
  readonly host: FakeElement;
  readonly windowListeners: ListenerEntry[];
  readonly docState: FakeDocumentState;
  setOsReducedMotion(reduced: boolean): void;
  dispatchWindowKeyDown(key: string, mods?: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }): {
    prevented: boolean;
    stopped: boolean;
  };
  restore(): void;
}

function installFakeDom(osReduced = false): InstalledDom {
  const prev = {
    Node: (globalThis as Record<string, unknown>).Node,
    Element: (globalThis as Record<string, unknown>).Element,
    HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
    HTMLButtonElement: (globalThis as Record<string, unknown>).HTMLButtonElement,
    document: (globalThis as Record<string, unknown>).document,
    window: (globalThis as Record<string, unknown>).window,
  };

  let osReducedFlag = osReduced;
  const host = new FakeElement('div');
  host.className = 'nc-stage-shell';
  const windowListeners: ListenerEntry[] = [];
  const docListeners: ListenerEntry[] = [];
  const docState: FakeDocumentState = { activeElement: null };
  activeFakeDoc = docState;

  const fakeDocument = {
    get activeElement(): FakeElement | null {
      return docState.activeElement;
    },
    set activeElement(v: FakeElement | null) {
      docState.activeElement = v;
    },
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener(type: string, listener: (e: unknown) => void, capture = false): void {
      docListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (e: unknown) => void, capture = false): void {
      const idx = docListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) {
        docListeners.splice(idx, 1);
      }
    },
  };

  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia(query: string) {
      return {
        matches: query.includes('prefers-reduced-motion: reduce') ? osReducedFlag : false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      };
    },
    addEventListener(type: string, listener: (e: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (e: unknown) => void, capture = false): void {
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeButtonElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  return {
    host,
    windowListeners,
    docState,
    setOsReducedMotion(reduced: boolean): void {
      osReducedFlag = reduced;
    },
    dispatchWindowKeyDown(key, mods = {}) {
      let prevented = false;
      let stopped = false;
      const ev = {
        key,
        altKey: mods.altKey === true,
        ctrlKey: mods.ctrlKey === true,
        metaKey: mods.metaKey === true,
        shiftKey: mods.shiftKey === true,
        defaultPrevented: false,
        repeat: false,
        target: docState.activeElement,
        preventDefault() {
          prevented = true;
          this.defaultPrevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(ev);
        }
      }
      return { prevented, stopped };
    },
    restore(): void {
      activeFakeDoc = null;
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) {
          delete (globalThis as Record<string, unknown>)[k];
        } else {
          Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
        }
      }
    },
  };
}

function readStylesCss(): string {
  return fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
}

function readHudSource(): string {
  return fs.readFileSync(path.resolve(__dirname, '../src/ui/hud.ts'), 'utf8');
}

function extractMediaBlock(css: string, mediaHeaderRegex: RegExp): string {
  const match = mediaHeaderRegex.exec(css);
  if (!match || match.index === undefined) {
    return '';
  }
  const openBraceIdx = css.indexOf('{', match.index);
  if (openBraceIdx < 0) {
    return '';
  }
  let depth = 0;
  for (let i = openBraceIdx; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return css.slice(openBraceIdx + 1, i);
      }
    }
  }
  return '';
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

describe('R10 UI Fixes — Motion Contract, Copy Hygiene, 720p Layout, Affix A11y & Codex Focus', () => {
  it('R10 #3: syncs data-nc-motion="reduced" | "full" on mounted container, scopes prefers-reduced-motion to :not([data-nc-motion="full"]), and honors host motion in Codex locate scrollIntoView', () => {
    activeDom = installFakeDom(true);
    const snap = createPreviewViewModelSource('battle').getSnapshot();

    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const hudRoot = activeDom.host.findByClass('nc-hud')!;

    // Reduced mode sets both container.dataset.ncMotion="reduced" and legacy .nc-hud--reduced-motion
    hud.update(snap, { motionMode: 'reduced', osReducedMotion: true });
    expect(activeDom.host.dataset.ncMotion).toBe('reduced');
    expect(hudRoot.classList.contains('nc-hud--reduced-motion')).toBe(true);

    // Switching to full mode flips container.dataset.ncMotion="full" and clears .nc-hud--reduced-motion
    hud.update(snap, { motionMode: 'full', osReducedMotion: true });
    expect(activeDom.host.dataset.ncMotion).toBe('full');
    expect(hudRoot.classList.contains('nc-hud--reduced-motion')).toBe(false);

    // Legacy reducedStimulus boolean still maps to data-nc-motion="reduced"
    hud.update(snap, { reducedStimulus: true });
    expect(activeDom.host.dataset.ncMotion).toBe('reduced');

    // Codex locate scrollIntoView respects container.dataset.ncMotion over OS matchMedia
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    codex.open(snap.codex);

    const triggerLocateAndReadBehavior = (): ScrollBehavior | undefined => {
      const locateBtn = activeDom!.host.findByClass('nc-codex-guide-btn')!;
      for (const l of locateBtn.listeners) {
        if (l.type === 'click') l.listener({});
      }
      const targetId = snap.codex.nextTarget?.speciesId;
      const targetCard = activeDom!.host
        .findAll((el) => el.dataset.speciesId === targetId)
        .find((el) => el.scrollIntoViewCalls.length > 0);
      const lastCall = targetCard?.scrollIntoViewCalls[targetCard.scrollIntoViewCalls.length - 1];
      return typeof lastCall === 'object' && lastCall !== null ? lastCall.behavior : undefined;
    };

    // Case 1: OS prefers-reduced-motion=true, user chose full -> smooth!
    activeDom.setOsReducedMotion(true);
    hud.update(snap, { motionMode: 'full', osReducedMotion: true });
    expect(triggerLocateAndReadBehavior()).toBe('smooth');

    // Case 2: OS prefers-reduced-motion=false, user chose reduced -> auto!
    activeDom.setOsReducedMotion(false);
    hud.update(snap, { motionMode: 'reduced', osReducedMotion: false });
    expect(triggerLocateAndReadBehavior()).toBe('auto');

    // Case 3: host data-nc-motion unset -> default stays 'full' (smooth) even under OS reduce
    delete activeDom.host.dataset.ncMotion;
    activeDom.setOsReducedMotion(true);
    expect(triggerLocateAndReadBehavior()).toBe('smooth');
    activeDom.setOsReducedMotion(false);
    expect(triggerLocateAndReadBehavior()).toBe('smooth');

    codex.destroy();
    hud.destroy();
    expect(activeDom.host.dataset.ncMotion).toBeUndefined();

    // CSS contract: [data-nc-motion="reduced"] suppresses HUD, Codex, Settlement & bars,
    // and @media (prefers-reduced-motion: reduce) scopes rules via :not([data-nc-motion="full"])
    const css = readStylesCss();
    for (const sel of [
      '.nc-btn--coach-pulse',
      '.nc-codex-modal',
      '.nc-settlement-card',
      '.nc-btn',
      '.nc-filter-chip',
      '.nc-codex-card',
      '.nc-party-slot',
      '.nc-relic-slot',
      '.nc-codex-progress-fill',
      '.nc-binding-meter-fill',
      '.nc-bar-hp',
      '.nc-bar-shield',
    ]) {
      expect(css, `[data-nc-motion="reduced"] must cover ${sel}`).toContain(
        `[data-nc-motion="reduced"] ${sel}`,
      );
    }

    const rmBlock = extractMediaBlock(css, /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/);
    expect(rmBlock.length).toBeGreaterThan(0);
    // Every selector inside @media (prefers-reduced-motion: reduce) must be guarded by :not([data-nc-motion="full"])
    const selectorLines = rmBlock
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('.') || line.startsWith(':not('));
    expect(selectorLines.length).toBeGreaterThan(0);
    for (const line of selectorLines) {
      expect(line, `unscoped selector in prefers-reduced-motion block: ${line}`).toContain(
        ':not([data-nc-motion="full"])',
      );
    }
  });

  it('R10 #4: replaces garbled copy "灰者滑移" with "游荡异兽滑移" and forbidden "闪白" with "受击暖闪" in hud.ts', () => {
    const hudSrc = readHudSource();
    expect(hudSrc).not.toContain('灰者滑移');
    expect(hudSrc).not.toContain('闪白');

    activeDom = installFakeDom(false);
    const snap = createPreviewViewModelSource().getSnapshot();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const motionBtn = activeDom.host.findByClass('nc-motion-btn')!;

    hud.update(snap, { motionMode: 'reduced', osReducedMotion: true });
    expect(motionBtn.title).toContain('游荡异兽滑移');
    expect(motionBtn.title).toContain('受击暖闪');
    expect(motionBtn.title).not.toContain('灰者滑移');
    expect(motionBtn.title).not.toContain('闪白');

    hud.update(snap, { motionMode: 'reduced', osReducedMotion: false });
    expect(motionBtn.title).toContain('游荡异兽滑移');
    expect(motionBtn.title).toContain('受击暖闪');
    expect(motionBtn.title).not.toContain('灰者滑移');
    expect(motionBtn.title).not.toContain('闪白');

    hud.update(snap, { motionMode: 'full', osReducedMotion: false });
    expect(motionBtn.title).toContain('受击暖闪');
    expect(motionBtn.title).not.toContain('闪白');

    hud.destroy();
  });

  it('R10 #5 + Screenshot Fixes: enforces 720p popover clearance, single-row battle actions & binding bottom, 4-char affix chip width, Codex 720p density & deepened settlement scrim', () => {
    const css = readStylesCss();

    // 1. 720p popover clearance inside @media (max-height: 780px)
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780).toMatch(/\.nc-skill-popover\s*\{[^}]*max-height:\s*106px/);
    expect(block780).toMatch(/\.nc-skill-popover\s*\{[^}]*padding:\s*6px\s+10px/);
    expect(block780).toMatch(/\.nc-skill-popover\s*\{[^}]*overflow:\s*hidden/);
    expect(block780).toMatch(/\.nc-relic-popover\s*\{[^}]*max-height:\s*144px/);
    expect(block780).toMatch(/\.nc-relic-popover\s*\{[^}]*overflow-y:\s*auto/);

    // 2. Single-row .nc-battle-actions and .nc-binding-bottom + ellipsis on .nc-condition-pill
    expect(css).toMatch(/\.nc-battle-actions\s*\{[^}]*flex-wrap:\s*nowrap/);
    expect(css).toMatch(/\.nc-battle-actions\s*\{[^}]*gap:\s*4px/);
    expect(css).toMatch(/\.nc-battle-action-btn\s*\{[^}]*padding:\s*3px\s+6px/);
    expect(css).toMatch(/\.nc-battle-action-btn\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.nc-binding-bottom\s*\{[^}]*flex-wrap:\s*nowrap/);
    expect(css).toMatch(/\.nc-binding-bottom\s*\{[^}]*overflow:\s*hidden/);
    expect(css).toMatch(/\.nc-condition-pill\s*\{[^}]*overflow:\s*hidden/);
    expect(css).toMatch(/\.nc-condition-pill\s*\{[^}]*text-overflow:\s*ellipsis/);
    expect(css).toMatch(/\.nc-condition-pill\s*\{[^}]*white-space:\s*nowrap/);

    // 3. 4-char affix chips not truncated at 1280x720
    expect(css).toMatch(/\.nc-affix-chip\s*\{[^}]*max-width:\s*96px/);
    expect(css).toMatch(/\.nc-affix-chip\s*\{[^}]*padding:\s*0\s+4px/);
    expect(css).toMatch(/\.nc-affix-chip\s*\{[^}]*font-size:\s*var\(--nc-fs-xs\)/);
    expect(css).toMatch(/\.nc-slot-affixes\s*\{[^}]*gap:\s*2px/);
    expect(css).toMatch(/\.nc-slot-emblems\s*\{[^}]*gap:\s*2px/);

    // 4. Codex 720p inspector density under @media (max-height: 780px)
    expect(block780).toMatch(/\.nc-codex-detail-pane\s*\{[^}]*gap:\s*[56]px/);
    expect(block780).toMatch(/\.nc-codex-detail-pane\s*\{[^}]*padding:\s*10px\s+12px/);
    expect(block780).toMatch(/\.nc-detail-hero\s*\{[^}]*padding-bottom:\s*[46]px/);
    expect(block780).toMatch(/\.nc-codex-stats-grid\s*\{[^}]*gap:\s*4px/);
    expect(block780).toMatch(/\.nc-codex-stat-cell\s*\{[^}]*padding:\s*3px\s+5px/);
    expect(block780).toMatch(/\.nc-codex-playstyle-card\s*\{[^}]*padding:/);
    expect(block780).toMatch(/\.nc-codex-skill-card\s*\{[^}]*padding:/);

    // 5. Deepened settlement backdrop scrim
    expect(css).toMatch(/\.nc-settlement-backdrop\s*\{[^}]*background:\s*rgba\(\s*8\s*,\s*12\s*,\s*22\s*,\s*0\.86\s*\)/);

    // Runtime check: conditionPill carries full title attribute in case of ellipsis truncation
    activeDom = installFakeDom(false);
    const battleSnap = createPreviewViewModelSource('battle').getSnapshot();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    hud.update(battleSnap);
    const condPill = activeDom.host.findByClass('nc-condition-pill')!;
    expect(condPill.hidden).toBe(false);
    expect(condPill.title).toBe(condPill.textContent);
    hud.destroy();
  });

  it('R10 #9: renders non-color polarity glyphs & border styles on party-slot affix chips and exposes affix summaries on slot button aria-label & title', () => {
    activeDom = installFakeDom(false);
    const base = createPreviewViewModelSource('battle').getSnapshot();
    const vm: UiViewModel = {
      ...base,
      party: [
        {
          ...base.party[0]!,
          affixes: [
            { id: 'afx_seal_guard', name: '磐印镇守', summary: '开场护盾 +14', polarity: 'positive' },
            { id: 'afx_extra', name: '余薪续燃', summary: '火攻 +10%', polarity: 'positive' },
          ],
        },
        {
          ...base.party[1]!,
          affixes: [{ id: 'afx_iron', name: '沉铁', summary: '防+2 速-5', polarity: 'tradeoff' }],
        },
        {
          ...base.party[2]!,
          affixes: [{ id: 'afx_curse', name: '裂锋', summary: '受击伤害 +12%', polarity: 'cursed' }],
        },
      ],
    };

    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    hud.update(vm);

    const slots = activeDom.host.findAll((el) => el.classList.contains('nc-party-slot'));
    expect(slots.length).toBe(3);

    const chip0 = slots[0]!.findByClass('nc-affix-chip--positive')!;
    const chip1 = slots[1]!.findByClass('nc-affix-chip--tradeoff')!;
    const chip2 = slots[2]!.findByClass('nc-affix-chip--cursed')!;

    expect(chip0.textContent).toBe('▲磐印镇守');
    expect(chip1.textContent).toBe('◆沉铁');
    expect(chip2.textContent).toBe('▼裂锋');

    // Keyboard accessibility: parent slot button aria-label & title include rolled affix summaries
    expect(slots[0]!.getAttribute('aria-label')).toContain('磐印镇守');
    expect(slots[0]!.getAttribute('aria-label')).toContain('开场护盾 +14');
    expect(slots[0]!.getAttribute('aria-label')).toContain('余薪续燃');
    expect(slots[0]!.title).toContain('开场护盾 +14');

    expect(slots[1]!.getAttribute('aria-label')).toContain('沉铁');
    expect(slots[1]!.getAttribute('aria-label')).toContain('防+2 速-5');
    expect(slots[1]!.title).toContain('防+2 速-5');

    // Non-color border differentiation on tradeoff vs positive/cursed
    const css = readStylesCss();
    expect(css).toMatch(/\.nc-affix-chip--tradeoff\s*\{[^}]*border-style:\s*(dotted|double)/);
    expect(css).toMatch(/\.nc-affix-chip--cursed\s*\{[^}]*border-style:\s*dashed/);

    // Empty slot clears stale button title
    hud.update({ ...vm, party: [vm.party[0]!] });
    expect(slots[1]!.title).toBe('');

    hud.destroy();
  });

  it('R10 #7: Codex capture-phase Arrow/Home/End does not hijack detailPane scrolling or filterBar Home/End while preserving grid navigation', () => {
    activeDom = installFakeDom(false);
    const snap = createPreviewViewModelSource('battle').getSnapshot();
    const codex = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    codex.open(snap.codex);

    const detailPane = activeDom.host.findByClass('nc-codex-detail-pane')!;
    const filterBar = activeDom.host.findByClass('nc-codex-filters')!;
    const getSelectedName = () => activeDom!.host.findByClass('nc-detail-name')?.textContent ?? '';

    // Scrollable detailPane is keyboard focusable (tabIndex === 0)
    expect(detailPane.tabIndex).toBe(0);

    // Move to an unbound entry that has a skip button inside detailPane
    const locateBtn = activeDom.host.findByClass('nc-codex-guide-btn')!;
    for (const l of locateBtn.listeners) {
      if (l.type === 'click') l.listener({});
    }
    const unboundName = getSelectedName();
    expect(unboundName.length).toBeGreaterThan(0);

    // 1. Focus directly on detailPane: ArrowUp/ArrowDown/ArrowLeft/ArrowRight/Home/End must NOT be hijacked
    detailPane.focus();
    for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End']) {
      const res = activeDom.dispatchWindowKeyDown(key);
      expect(res.prevented, `${key} on detailPane must not be prevented`).toBe(false);
      expect(getSelectedName()).toBe(unboundName);
    }

    // 2. Focus on child button inside detailPane (skip button): Arrow/Home/End must NOT be hijacked
    const skipBtn = detailPane.findByClass('nc-codex-skip-btn');
    expect(skipBtn).not.toBeNull();
    skipBtn!.focus();
    for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) {
      const res = activeDom.dispatchWindowKeyDown(key);
      expect(res.prevented, `${key} on skipBtn inside detailPane must not be prevented`).toBe(false);
      expect(getSelectedName()).toBe(unboundName);
    }

    // 3. Focus on filter chip inside filterBar: Home/End must NOT be hijacked
    const filterChip = filterBar.findByClass('nc-filter-chip')!;
    filterChip.focus();
    for (const key of ['Home', 'End']) {
      const res = activeDom.dispatchWindowKeyDown(key);
      expect(res.prevented, `${key} inside filterBar must not be prevented`).toBe(false);
      expect(getSelectedName()).toBe(unboundName);
    }

    // 4. Focus on a species card in grid: ArrowRight & Home STILL navigate cards normally
    const selectedCard = activeDom.host.findByClass('nc-codex-card--selected')!;
    selectedCard.focus();
    const homeRes = activeDom.dispatchWindowKeyDown('Home');
    expect(homeRes.prevented).toBe(true);
    const firstName = getSelectedName();
    const rightRes = activeDom.dispatchWindowKeyDown('ArrowRight');
    expect(rightRes.prevented).toBe(true);
    expect(getSelectedName()).not.toBe(firstName);

    codex.destroy();
  });

  it('R10 #10: enforces 1024x640 compact topbar no-wrap & aligns compact .nc-status-badge padding while preserving base --nc-border-strong', () => {
    const css = readStylesCss();

    // Base .nc-topbar .nc-btn no-wrap & flex-shrink: 0
    expect(css).toMatch(/\.nc-topbar\s+\.nc-btn\s*\{[^}]*white-space:\s*nowrap/);
    expect(css).toMatch(/\.nc-topbar\s+\.nc-btn\s*\{[^}]*flex-shrink:\s*0/);

    // Compact @media (max-width: 1120px), (max-height: 680px)
    const compactBlock = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(compactBlock.length).toBeGreaterThan(0);
    expect(compactBlock).toMatch(/\.nc-topbar-left\s*,\s*\.nc-topbar-right\s*\{[^}]*gap:\s*4px/);
    expect(compactBlock).toMatch(/\.nc-topbar\s+\.nc-btn\s*\{[^}]*padding:\s*2px\s+6px/);
    expect(compactBlock).toMatch(/\.nc-status-badge\s*\{[^}]*padding:\s*1px\s+4px/);
    expect(compactBlock).not.toMatch(/\.nc-status-badge\s*\{[^}]*padding:\s*1px\s+5px/);

    // Preserve critical base invariants: .nc-status-badge first rule contains --nc-border-strong,
    // and .nc-slot-status-row preserves flex-wrap: wrap + max-height: 44px
    const firstStatusBadge = /\.nc-status-badge\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(firstStatusBadge).toContain('--nc-border-strong');
    expect(css).toMatch(/\.nc-slot-status-row\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.nc-slot-status-row\s*\{[^}]*max-height:\s*44px/);
  });
});

describe('R11 UI Fixes — Skill Popover Priority, Battle Action Ellipsis & 640p Fit, Motion Preservation & 720p Affix Polish', () => {
  it('R11 P1-3: renders .nc-skill-pop-status above .nc-skill-pop-desc in .nc-skill-popover and clamps 720p description inside max-height: 106px', () => {
    activeDom = installFakeDom(false);
    const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
    const longDesc =
      '引爆目标身上全部「蚀」层，每层造成额外真实伤害并削减敌方护盾与防御；若击破护盾则使目标陷入虚弱状态并返还 1 点充能，供我方后排夜兽衔接收割。';
    const vm: UiViewModel = {
      ...baseBattle,
      battle: {
        ...baseBattle.battle!,
        activeSkills: [
          {
            id: 'corrode_burst',
            name: '腐渊溃爆',
            keyHint: 'K',
            skillIndex: 1,
            costTag: '蚀×2',
            castable: false,
            blockedReason: '需目标「蚀」×2',
            description: longDesc,
          },
        ],
      },
    };

    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });
    hud.update(vm, { isPreview: false });

    const actionsEl = activeDom.host.findByClass('nc-battle-actions')!;
    const slotWrap0 = activeDom.host.findAll((el) => el.classList.contains('nc-skill-slot'))[0]!;
    for (const entry of actionsEl.listeners) {
      if (entry.type === 'mouseover') {
        entry.listener({ target: slotWrap0 });
      }
    }

    const popover = activeDom.host.findByClass('nc-skill-popover')!;
    expect(popover.hidden).toBe(false);

    // Critical uncastable status line MUST sit immediately after .nc-skill-pop-head and ABOVE .nc-skill-pop-desc
    const childClasses = popover.children.map((c) => c.className);
    const headIdx = childClasses.findIndex((c) => c.includes('nc-skill-pop-head'));
    const statusIdx = childClasses.findIndex((c) => c.includes('nc-skill-pop-status'));
    const descIdx = childClasses.findIndex((c) => c.includes('nc-skill-pop-desc'));
    expect(headIdx).toBe(0);
    expect(statusIdx).toBe(1);
    expect(descIdx).toBe(2);

    const statusEl = popover.findByClass('nc-skill-pop-status')!;
    expect(statusEl.hidden).toBe(false);
    expect(statusEl.textContent).toBe('✕ 当前不可施放：需目标「蚀」×2');

    hud.destroy();

    // CSS contract: base max-height stays 126px, 720p media bumps to 106px + clamps desc to 3 lines cleanly
    const css = readStylesCss();
    expect(css).toMatch(/\.nc-skill-popover\s*\{[^}]*max-height:\s*126px/);
    expect(css).toMatch(/\.nc-skill-pop-head\s*\{[^}]*flex-shrink:\s*0/);
    expect(css).toMatch(/\.nc-skill-pop-status\s*\{[^}]*flex-shrink:\s*0/);

    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780).toMatch(/\.nc-skill-popover\s*\{[^}]*max-height:\s*106px/);
    expect(block780).toMatch(/\.nc-skill-popover\s*\{[^}]*overflow:\s*hidden/);
    expect(block780).toMatch(/\.nc-skill-pop-desc\s*\{[^}]*display:\s*-webkit-box/);
    expect(block780).toMatch(/\.nc-skill-pop-desc\s*\{[^}]*-webkit-box-orient:\s*vertical/);
    expect(block780).toMatch(/\.nc-skill-pop-desc\s*\{[^}]*-webkit-line-clamp:\s*3/);
    expect(block780).toMatch(/\.nc-skill-pop-desc\s*\{[^}]*overflow:\s*hidden/);
  });

  it('R11 P1-4: enables real text-overflow ellipsis on .nc-battle-action-btn, locks [P]/[F] with flex-shrink: 0, and tightens 1024x640 binding chips', () => {
    activeDom = installFakeDom(false);
    const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
    const vm: UiViewModel = {
      ...baseBattle,
      battle: {
        ...baseBattle.battle!,
        binding: {
          ...baseBattle.battle!.binding!,
          bondConditionLabel: '需以克制属性命中 2 次',
          bondConditionProgress: '1/2',
          conditionMet: false,
        },
      },
    };
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onCycleTarget: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
    });
    hud.update(vm, { isPreview: false });

    const pactBtn = activeDom.host.findByClass('nc-battle-action-btn--pact');
    const fleeBtn = activeDom.host.findByClass('nc-battle-action-btn--flee');
    expect(pactBtn).not.toBeNull();
    expect(fleeBtn).not.toBeNull();
    expect(pactBtn!.textContent).toContain('[P]');
    expect(fleeBtn!.textContent).toContain('[F]');

    const condPill = activeDom.host.findByClass('nc-condition-pill')!;
    expect(condPill.textContent).toContain('（1/2）');

    hud.destroy();

    const css = readStylesCss();
    const actionBtnBlock = /\.nc-battle-action-btn\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(actionBtnBlock).toMatch(/display:\s*block/);
    expect(actionBtnBlock).toMatch(/text-align:\s*center/);
    expect(actionBtnBlock).toMatch(/min-width:\s*0/);
    expect(actionBtnBlock).toMatch(/white-space:\s*nowrap/);
    expect(actionBtnBlock).toMatch(/overflow:\s*hidden/);
    expect(actionBtnBlock).toMatch(/text-overflow:\s*ellipsis/);

    expect(css).toMatch(
      /\.nc-battle-action-btn--pact\s*,\s*\.nc-battle-action-btn--flee\s*\{[^}]*flex-shrink:\s*0/,
    );

    const compactBlock = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(compactBlock).toMatch(/\.nc-binding-factors\s*\{[^}]*gap:\s*4px/);
    expect(compactBlock).toMatch(/\.nc-factor-chip\s*\{[^}]*padding:\s*2px\s+5px/);
  });

  it('R11 P2-5: standalone hud.update(vm) without motion options preserves container data-nc-motion and falls back to OS prefers-reduced-motion safely', () => {
    activeDom = installFakeDom(false);
    const snap = createPreviewViewModelSource('battle').getSnapshot();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const hudRoot = activeDom.host.findByClass('nc-hud')!;
    const motionBtn = activeDom.host.findByClass('nc-motion-btn')!;

    // 1. Pre-existing data-nc-motion="reduced" must NOT be clobbered by standalone hud.update(snap)
    activeDom.host.dataset.ncMotion = 'reduced';
    hud.update(snap);
    expect(activeDom.host.dataset.ncMotion).toBe('reduced');
    expect(hudRoot.classList.contains('nc-hud--reduced-motion')).toBe(true);
    expect(motionBtn.textContent).toBe('动画：精简');
    expect(motionBtn.getAttribute('aria-pressed')).toBe('true');

    // Also preserved when non-motion options are passed
    hud.update(snap, { isPreview: false });
    expect(activeDom.host.dataset.ncMotion).toBe('reduced');
    expect(hudRoot.classList.contains('nc-hud--reduced-motion')).toBe(true);

    // 2. Pre-existing data-nc-motion="full" stays 'full' even when OS prefers reduced motion
    activeDom.setOsReducedMotion(true);
    activeDom.host.dataset.ncMotion = 'full';
    hud.update(snap);
    expect(activeDom.host.dataset.ncMotion).toBe('full');
    expect(hudRoot.classList.contains('nc-hud--reduced-motion')).toBe(false);
    expect(motionBtn.textContent).toBe('动画：完整');

    // 3. Unset data-nc-motion + OS prefers-reduced-motion=true -> defaults to 'full' (`动画：完整`) with OS comfort tooltip
    delete activeDom.host.dataset.ncMotion;
    activeDom.setOsReducedMotion(true);
    hud.update(snap);
    expect(activeDom.host.dataset.ncMotion).toBeUndefined();
    expect(hudRoot.classList.contains('nc-hud--reduced-motion')).toBe(false);
    expect(motionBtn.textContent).toBe('动画：完整');
    expect(motionBtn.title).toContain('降低震屏');

    // 4. Unset data-nc-motion + OS prefers-reduced-motion=false -> keeps dataset unset so CSS @media fallback works
    delete activeDom.host.dataset.ncMotion;
    activeDom.setOsReducedMotion(false);
    hud.update(snap);
    expect(activeDom.host.dataset.ncMotion).toBeUndefined();
    expect(hudRoot.classList.contains('nc-hud--reduced-motion')).toBe(false);
    expect(motionBtn.textContent).toBe('动画：完整');

    // 5. Throwing window.matchMedia is safely caught without crashing
    const winRef = (globalThis as unknown as { window: { matchMedia: (q: string) => unknown } }).window;
    const origMatchMedia = winRef.matchMedia;
    winRef.matchMedia = () => {
      throw new Error('matchMedia unavailable');
    };
    try {
      delete activeDom.host.dataset.ncMotion;
      expect(() => hud.update(snap)).not.toThrow();
      expect(hudRoot.classList.contains('nc-hud--reduced-motion')).toBe(false);
    } finally {
      winRef.matchMedia = origMatchMedia;
    }

    // 6. Host-owned data-nc-motion is preserved on destroy() when HUD never received explicit motion options
    activeDom.host.dataset.ncMotion = 'reduced';
    hud.update(snap);
    hud.destroy();
    expect(activeDom.host.dataset.ncMotion).toBe('reduced');

    // 7. Explicit options write container.dataset.ncMotion deterministically and clean up on destroy()
    const hud2 = mountHud(activeDom.host as unknown as HTMLElement);
    hud2.update(snap, { motionMode: 'reduced' });
    expect(activeDom.host.dataset.ncMotion).toBe('reduced');
    hud2.update(snap, { motionMode: 'full' });
    expect(activeDom.host.dataset.ncMotion).toBe('full');
    hud2.update(snap, { reducedStimulus: true });
    expect(activeDom.host.dataset.ncMotion).toBe('reduced');
    hud2.update(snap, { reducedStimulus: false });
    expect(activeDom.host.dataset.ncMotion).toBe('full');
    hud2.destroy();
    expect(activeDom.host.dataset.ncMotion).toBeUndefined();
  });

  it('R11 Bonus 720p Polish: widens .nc-party-slot to 224px (preserving 186px compact), .nc-affix-chip max-width to 96px, and .nc-slot-emblems gap to 2px', () => {
    const css = readStylesCss();
    const basePartySlot = /\.nc-party-slot\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(basePartySlot).toMatch(/width:\s*224px/);
    expect(css).toMatch(/\.nc-affix-chip\s*\{[^}]*max-width:\s*96px/);
    expect(css).toMatch(/\.nc-slot-emblems\s*\{[^}]*gap:\s*2px/);

    const compactBlock = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(compactBlock).toMatch(/\.nc-party-slot\s*\{[^}]*width:\s*186px/);
  });
});
