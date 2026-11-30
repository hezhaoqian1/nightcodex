import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { ELEMENT_LABELS, PALETTE } from '../src/render/palette';
import { createRun } from '../src/sim/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { RelicView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Helpers
// =============================================================================

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
}

function extractMediaBlock(css: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(css);
  if (!match || match.index === undefined) return '';
  const openBrace = css.indexOf('{', match.index);
  if (openBrace < 0) return '';
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return '';
}

function extractLastMediaBlock(css: string, headerPattern: RegExp): string {
  const flags = headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`;
  const re = new RegExp(headerPattern.source, flags);
  let lastIdx = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    lastIdx = m.index;
  }
  if (lastIdx < 0) return '';
  const openBrace = css.indexOf('{', lastIdx);
  if (openBrace < 0) return '';
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return '';
}

function extractRuleBlock(css: string, selectorPattern: RegExp): string {
  return selectorPattern.exec(css)?.[1] ?? '';
}

function extractKeyframesBlock(css: string, name: string): string {
  const headerRe = new RegExp(`@keyframes\\s+${name}\\s*\\{`);
  const match = headerRe.exec(css);
  if (!match || match.index === undefined) return '';
  const openBrace = css.indexOf('{', match.index);
  if (openBrace < 0) return '';
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return '';
}

// =============================================================================
// Minimal Headless DOM & Canvas Spy Harness
// =============================================================================

interface CanvasSpy {
  readonly fillStyles: string[];
  readonly strokeStyles: string[];
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public readonly _children: FakeElement[] = [];
  public onChildrenRead?: () => void;

  public get children(): FakeElement[] {
    this.onChildrenRead?.();
    return this._children;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this._children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this._children.indexOf(child);
    if (idx >= 0) {
      this._children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this._children) {
      child.parentNode = null;
    }
    this._children.length = 0;
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this._children.some((c) => c.contains(target));
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public value = '';
  public placeholder = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public isContentEditable = false;
  public isConnected = true;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly listeners: Array<{ type: string; fn: (ev: unknown) => void }> = [];
  public readonly canvasSpy: CanvasSpy = { fillStyles: [], strokeStyles: [] };
  private _className = '';
  private _textContent = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const next = force ?? !has;
      if (next && !has) list.push(token);
      if (!next && has) list.splice(list.indexOf(token), 1);
      this._className = list.join(' ');
      return next;
    },
    contains: (token: string): boolean => this._className.split(/\s+/).includes(token),
  };

  public constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  public get className(): string {
    return this._className;
  }

  public set className(value: string) {
    this._className = value;
  }

  public get textContent(): string {
    if (this._children.length === 0) return this._textContent;
    return this._textContent + this._children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._textContent = value;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.push({ type, fn });
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((l) => l.type === type && l.fn === fn);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatch(type: string, event: Record<string, unknown> = {}): void {
    for (const l of [...this.listeners]) {
      if (l.type === type) {
        l.fn({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, ...event });
      }
    }
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeNode | null = this;
    while (cur instanceof FakeElement) {
      if (selector === 'button[data-relic-id]') {
        if (cur.tagName === 'BUTTON' && cur.dataset.relicId !== undefined) return cur;
      } else if (selector.startsWith('.')) {
        if (cur.classList.contains(selector.slice(1))) return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public focus(): void {
    (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement = this;
  }

  public blur(): void {}
  public select(): void {}
  public scrollIntoView(): void {}

  public getClientRects(): unknown[] {
    return this.hidden ? [] : [{ width: 40, height: 24 }];
  }

  public getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number } {
    return { left: 0, top: 0, right: 120, bottom: 80, width: 120, height: 80 };
  }

  public findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this._children) {
      const found = c.findByClass(cls);
      if (found) return found;
    }
    return null;
  }

  public findAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    if (pred(this)) out.push(this);
    for (const c of this._children) {
      c.findAll(pred, out);
    }
    return out;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      return this.findAll((el) => el.classList.contains(cls));
    }
    if (selector === 'button[data-relic-id]') {
      return this.findAll((el) => el.tagName === 'BUTTON' && el.dataset.relicId !== undefined);
    }
    return [];
  }

  public getContext(_type: string): Record<string, unknown> {
    const spy = this.canvasSpy;
    let currentFill = '';
    let currentStroke = '';
    const ctx: Record<string, unknown> = {
      globalAlpha: 1,
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      get fillStyle(): string {
        return currentFill;
      },
      set fillStyle(val: string) {
        currentFill = String(val);
      },
      get strokeStyle(): string {
        return currentStroke;
      },
      set strokeStyle(val: string) {
        currentStroke = String(val);
      },
      save() {},
      restore() {},
      setTransform() {},
      clearRect() {},
      fillRect() {
        spy.fillStyles.push(currentFill);
      },
      strokeRect() {
        spy.strokeStyles.push(currentStroke);
      },
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      fill() {
        spy.fillStyles.push(currentFill);
      },
      stroke() {
        spy.strokeStyles.push(currentStroke);
      },
      clip() {},
      translate() {},
      rotate() {},
      scale() {},
      setLineDash() {},
      fillText() {},
      strokeText() {},
      measureText(t: string) {
        return { width: t.length * 7 };
      },
      createLinearGradient() {
        return { addColorStop() {} };
      },
      createRadialGradient() {
        return { addColorStop() {} };
      },
    };
    return ctx;
  }
}

class FakeButtonElement extends FakeElement {
  public constructor() {
    super('button');
  }
}

class FakeCanvasElement extends FakeElement {
  public constructor() {
    super('canvas');
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly flushRaf: () => void;
  readonly dispatchWindowKeyDown: (
    key: string,
    extra?: Record<string, unknown>,
  ) => { prevented: boolean };
  readonly dispatchDocument: (type: string, ev?: Record<string, unknown>) => void;
  readonly restore: () => void;
}

let activeDom: InstalledDom | null = null;

function installFakeDom(): InstalledDom {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevEl = (globalThis as Record<string, unknown>).Element;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;
  const prevBtnEl = (globalThis as Record<string, unknown>).HTMLButtonElement;
  const prevCanvasEl = (globalThis as Record<string, unknown>).HTMLCanvasElement;

  const docListeners: Array<{ type: string; fn: (ev: unknown) => void }> = [];
  const winListeners: Array<{ type: string; fn: (ev: unknown) => void }> = [];
  const rafQueue: Array<() => void> = [];
  let nextRafId = 1;
  const rafMap = new Map<number, () => void>();

  const host = new FakeElement('div');
  const fakeDoc = {
    activeElement: null as unknown,
    createElement: (tag: string): FakeElement => {
      const lower = tag.toLowerCase();
      if (lower === 'button') return new FakeButtonElement();
      if (lower === 'canvas') return new FakeCanvasElement();
      return new FakeElement(lower);
    },
    addEventListener: (type: string, fn: (ev: unknown) => void): void => {
      docListeners.push({ type, fn });
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void): void => {
      const idx = docListeners.findIndex((l) => l.type === type && l.fn === fn);
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };

  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: (type: string, fn: (ev: unknown) => void): void => {
      winListeners.push({ type, fn });
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void): void => {
      const idx = winListeners.findIndex((l) => l.type === type && l.fn === fn);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    requestAnimationFrame: (cb: () => void): number => {
      const id = nextRafId++;
      rafMap.set(id, cb);
      rafQueue.push(() => {
        if (rafMap.delete(id)) cb();
      });
      return id;
    },
    cancelAnimationFrame: (id: number): void => {
      rafMap.delete(id);
    },
    matchMedia: () => ({ matches: false }),
  };

  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).Node = FakeNode;
  (globalThis as Record<string, unknown>).Element = FakeElement;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).HTMLButtonElement = FakeButtonElement;
  (globalThis as Record<string, unknown>).HTMLCanvasElement = FakeCanvasElement;

  const flushRaf = (): void => {
    while (rafQueue.length > 0) {
      rafQueue.shift()!();
    }
  };

  const dispatchWindowKeyDown = (
    key: string,
    extra: Record<string, unknown> = {},
  ): { prevented: boolean } => {
    let prevented = false;
    const ev = {
      key,
      repeat: false,
      isComposing: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      defaultPrevented: false,
      target: fakeDoc.activeElement ?? host,
      preventDefault() {
        prevented = true;
        ev.defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {},
      ...extra,
    };
    for (const l of [...winListeners]) {
      if (l.type === 'keydown') l.fn(ev);
    }
    return { prevented };
  };

  const dispatchDocument = (type: string, ev: Record<string, unknown> = {}): void => {
    for (const l of [...docListeners]) {
      if (l.type === type) l.fn(ev);
    }
  };

  const restore = (): void => {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
    (globalThis as Record<string, unknown>).Node = prevNode;
    (globalThis as Record<string, unknown>).Element = prevEl;
    (globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl;
    (globalThis as Record<string, unknown>).HTMLButtonElement = prevBtnEl;
    (globalThis as Record<string, unknown>).HTMLCanvasElement = prevCanvasEl;
  };

  return { host, flushRaf, dispatchWindowKeyDown, dispatchDocument, restore };
}

afterEach(() => {
  if (activeDom) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// R44-C Test Suite — 9 Audit Defect Fixes
// =============================================================================

describe('R44-C: 720p/1080p Layout, Overlap, Compositor Animations, Codex Scroll Cue & HUD Clarity', () => {
  it('Item 1 (P1): anchors .nc-active-seal flush inside .nc-party-slot--active (top: 0, zero protrusion, >= 12px clearance at 720p/1080p, unbisected :focus-visible)', () => {
    const css = readWorkspaceFile('src/ui/styles.css');

    // Zero negative top protrusion on .nc-active-seal anywhere in the stylesheet
    const allSealRules = Array.from(css.matchAll(/\.nc-active-seal\s*\{([^}]*)\}/g), (m) => m[1] ?? '');
    expect(allSealRules.length).toBeGreaterThanOrEqual(3);
    for (const rule of allSealRules) {
      expect(rule, '.nc-active-seal must never protrude above card top border').not.toMatch(/top:\s*-\d+px/);
    }

    // Base (1920x1080): flush inside top-left with crisp inner radius & top padding so portrait/name never overlap
    const baseSeal = extractRuleBlock(css, /\.nc-active-seal\s*\{([^}]*)\}/);
    expect(baseSeal).toMatch(/top:\s*0(?:px)?;/);
    expect(baseSeal).toMatch(/left:\s*0(?:px)?;/);
    expect(baseSeal).toMatch(/border-radius:\s*2px\s+0\s+3px\s+0/);

    const baseActiveSlot = extractRuleBlock(css, /\.nc-party-slot--active\s*\{([^}]*)\}/);
    const baseLift = Math.abs(
      Number.parseInt(/translateY\(\s*(-?\d+)px\s*\)/.exec(baseActiveSlot)?.[1] ?? '0', 10),
    );
    const basePadTop = Number.parseInt(/padding-top:\s*(\d+)px/.exec(baseActiveSlot)?.[1] ?? '0', 10);
    expect(basePadTop).toBeGreaterThanOrEqual(19);
    expect(16 - baseLift, '1080p breathing room below .nc-binding-bar must be >= 12px').toBeGreaterThanOrEqual(12);

    // 1280x720 (@media (max-height: 780px)): 0px lift + top: 0 -> full 12px breathing room below .nc-binding-bar
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const activeSlot780 = extractRuleBlock(block780, /\.nc-party-slot--active\s*\{([^}]*)\}/);
    const activeSeal780 = extractRuleBlock(block780, /\.nc-active-seal\s*\{([^}]*)\}/);
    expect(activeSlot780).toMatch(/transform:\s*none/);
    expect(Number.parseInt(/padding-top:\s*(\d+)px/.exec(activeSlot780)?.[1] ?? '0', 10)).toBeGreaterThanOrEqual(18);
    expect(activeSeal780).toMatch(/top:\s*0(?:px)?;/);

    // 1024x640 trailing compact: top: 0 + transform: none -> zero protrusion
    const trailing1120 = extractLastMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const activeSeal640 = extractRuleBlock(trailing1120, /\.nc-active-seal\s*\{([^}]*)\}/);
    expect(activeSeal640).toMatch(/top:\s*0(?:px)?;/);
    const activeSlot640 = extractRuleBlock(trailing1120, /\.nc-party-slot--active\s*\{([^}]*)\}/);
    expect(activeSlot640).toMatch(/transform:\s*none/);
    expect(Number.parseInt(/padding-top:\s*(\d+)px/.exec(activeSlot640)?.[1] ?? '0', 10)).toBeGreaterThanOrEqual(17);
  });

  it('Item 2 (P1): prevents .nc-whisper-bar save-resume & warn truncation via >=1440px generous max-width and 2-line wrap on --saved/--warn', () => {
    const css = readWorkspaceFile('src/ui/styles.css');

    // Saved & warn whisper banners wrap cleanly up to 2 lines (never single-line mid-word clip at 720p/1080p)
    expect(css).toMatch(
      /\.nc-whisper-bar--saved\s*,\s*\.nc-whisper-bar--warn\s*\{[^}]*white-space:\s*normal[^}]*display:\s*-webkit-box[^}]*-webkit-box-orient:\s*vertical[^}]*-webkit-line-clamp:\s*2[^}]*line-height:\s*1\.35/s,
    );

    // >= 1440px media query grants generous max-width even when explore coach is open
    const block1440 = extractMediaBlock(css, /@media\s*\(\s*min-width:\s*1440px\s*\)/);
    expect(block1440.length).toBeGreaterThan(0);
    expect(block1440).toMatch(/\.nc-whisper-bar[\s\S]*?max-width:\s*min\(\s*540px\s*,\s*calc\(\s*50%\s*-\s*290px\s*\)\s*\)/);
    expect(block1440).toMatch(/\.nc-hud--explore-coach-open\s+\.nc-whisper-bar\s*\{[^}]*max-width:\s*min\(\s*540px\s*,\s*calc\(\s*50%\s*-\s*(?:290|340)px\s*\)\s*\)/);
  });

  it('Item 3 (P1): fixes Base Camp 720p left-column overflow (376px squad col, 32px portraits, 2-line loadout-detail, <=390px unlock pills)', () => {
    const css = readWorkspaceFile('src/ui/styles.css');
    const baseCamp720 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(baseCamp720.length).toBeGreaterThan(0);

    // Loadout detail preserves 2 full readable lines at 720p (never clamped to 1!)
    const detail720 = extractRuleBlock(baseCamp720, /\.nc-basecamp-loadout-detail\s*\{([^}]*)\}/);
    expect(detail720).not.toMatch(/line-clamp:\s*1\b/);
    expect(detail720).toMatch(/-webkit-line-clamp:\s*2/);
    expect(detail720).toMatch(/white-space:\s*normal/);

    // Squad column widened to 376px & filled slots + portraits compacted
    const squadCol720 = extractRuleBlock(baseCamp720, /\.nc-basecamp-squad-col\s*\{([^}]*)\}/);
    expect(squadCol720).toMatch(/flex:\s*0\s+0\s+376px/);
    expect(squadCol720).toMatch(/width:\s*376px/);

    const slot720 = extractRuleBlock(baseCamp720, /\.nc-basecamp-slot\s*\{([^}]*)\}/);
    expect(slot720).toMatch(/padding:\s*3px\s+8px/);
    expect(slot720).toMatch(/gap:\s*3px/);

    const portrait720 = extractRuleBlock(baseCamp720, /\.nc-basecamp-slot-portrait\s*\{([^}]*)\}/);
    expect(portrait720).toMatch(/width:\s*32px\s*!important/);
    expect(portrait720).toMatch(/height:\s*32px\s*!important/);

    // Unlock pill max-width capped at 390px with ellipsis so 3 pills fit across 1280px
    const unlockPill720 = extractRuleBlock(baseCamp720, /\.nc-basecamp-unlock-pill\s*\{([^}]*)\}/);
    expect(unlockPill720).toMatch(/max-width:\s*390px/);
    expect(unlockPill720).toMatch(/overflow:\s*hidden/);
    expect(unlockPill720).toMatch(/text-overflow:\s*ellipsis/);
  });

  it('Item 4 (P1): caps 720p .nc-skill-popover--has-impact at 122px without dead overflow-y: auto, clears back-row mini-plate (444px) even on 2-row active slots, and allows 3-line compact-impact / 2-line wrapped descriptions', () => {
    const css = readWorkspaceFile('src/ui/styles.css');
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);

    const impactPop780 = extractRuleBlock(
      block780,
      /\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{([^}]*)\}/,
    );
    expect(impactPop780).toMatch(/max-height:\s*122px/);
    expect(impactPop780).not.toMatch(/overflow-y:\s*auto/);

    // 720p active party slot internal compaction keeps bindingBarBottomY low enough to clear back-row enemy mini-plate (y = 444px)
    const active780 = extractRuleBlock(block780, /\.nc-party-slot--active\s*\{([^}]*)\}/);
    expect(active780).toMatch(/padding-top:\s*18px/);
    expect(active780).toMatch(/padding-bottom:\s*4px/);
    const activeContent780 = extractRuleBlock(
      block780,
      /\.nc-party-slot--active\s+\.nc-slot-content\s*\{([^}]*)\}/,
    );
    expect(activeContent780).toMatch(/gap:\s*2px/);
    const portrait780 = extractRuleBlock(block780, /\.nc-slot-portrait\s*\{([^}]*)\}/);
    expect(portrait780).toMatch(/height:\s*32px/);
    const slotName780 = extractRuleBlock(block780, /\.nc-slot-name\s*\{([^}]*)\}/);
    expect(slotName780).toMatch(/line-height:\s*1\.15/);
    const rowChip780 = extractRuleBlock(block780, /\.nc-row-chip\s*\{([^}]*)\}/);
    expect(rowChip780).toMatch(/line-height:\s*1\.15/);
    const emblemTag780 = extractRuleBlock(
      block780,
      /\.nc-slot-emblems\s+\.nc-emblem-tag\s*\{([^}]*)\}/,
    );
    expect(emblemTag780).toMatch(/line-height:\s*1\.15/);
    const emblemCanvas780 = extractRuleBlock(
      block780,
      /\.nc-slot-emblems\s+canvas\s*\{([^}]*)\}/,
    );
    expect(emblemCanvas780).toMatch(/width:\s*14px\s*!important/);
    expect(emblemCanvas780).toMatch(/height:\s*14px\s*!important/);
    const affixChip780 = extractRuleBlock(block780, /\.nc-affix-chip\s*\{([^}]*)\}/);
    expect(affixChip780).toMatch(/line-height:\s*1\.15/);
    const vitalReadout780 = extractRuleBlock(block780, /\.nc-vital-readout\s*\{([^}]*)\}/);
    expect(vitalReadout780).toMatch(/line-height:\s*1\.15/);
    const barTrack780 = extractRuleBlock(block780, /\.nc-bar-track\s*\{([^}]*)\}/);
    expect(barTrack780).toMatch(/height:\s*6px/);
    const statusRow780 = extractRuleBlock(block780, /\.nc-slot-status-row\s*\{([^}]*)\}/);
    expect(statusRow780).toMatch(/max-height:\s*40px/);

    // Exact 1280x720 CSS box-model vertical clearance math vs back-row enemy mini-plate bottom (334 + 42 + 8 + 60 = 444px):
    // .nc-slot-header = max(32, 14*1.15 [16.1] + 1 [gap] + (12*1.15 + 2 border) [15.8]) = 32.9px
    // .nc-vital-block = 12*1.15 [13.8] + 2 [gap] + 6 [bar-track] = 21.8px
    // 2-row active slot height = 2 (border) + 18 + 4 (pad) + 32.9 (header) + 2 (gap) + 21.8 (vital) + 2 (gap) + 40 (2 status rows) = 122.7px
    const headerH = Math.max(32, 14 * 1.15 + 1 + (12 * 1.15 + 2)); // 32.9px
    const vitalH = 12 * 1.15 + 2 + 6; // 21.8px
    const slot2RowH = 2 + 18 + 4 + headerH + 2 + vitalH + 2 + 40; // 122.7px
    // Include .nc-binding-bar 1px bottom border because .nc-skill-popover has position: absolute; bottom: 0 inside padding-box
    const popoverBottomY2Row = 720 - 12 - slot2RowH - 12 - 1; // 572.3px
    const popoverTopY2Row = popoverBottomY2Row - 122; // 450.3px >= 444px (+6.3px real clearance!)
    expect(popoverTopY2Row).toBeGreaterThanOrEqual(450);
    expect(popoverTopY2Row - 444).toBeGreaterThanOrEqual(6);

    // Default / wrapped impact uses 2-line desc (108.72px <= 110px inner), compact 1-line impact uses 3-line desc (108.08px <= 110px inner)
    const baseDesc780 = extractRuleBlock(
      block780,
      /\.nc-skill-popover--has-impact\s+\.nc-skill-pop-desc\s*\{([^}]*)\}/,
    );
    expect(baseDesc780).toMatch(/-webkit-line-clamp:\s*2/);
    expect(baseDesc780).toMatch(/line-clamp:\s*2/);

    const blockedDesc780 = extractRuleBlock(
      block780,
      /\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s+\.nc-skill-pop-desc\s*\{([^}]*)\}/,
    );
    expect(blockedDesc780).toMatch(/-webkit-line-clamp:\s*2/);
    expect(blockedDesc780).toMatch(/line-clamp:\s*2/);

    const compactCastable780 = extractRuleBlock(
      block780,
      /\.nc-skill-popover--has-impact\.nc-skill-popover--impact-compact\s+\.nc-skill-pop-desc\s*\{([^}]*)\}/,
    );
    expect(compactCastable780).toMatch(/-webkit-line-clamp:\s*3/);
    expect(compactCastable780).toMatch(/line-clamp:\s*3/);

    const compactBlocked780 = extractRuleBlock(
      block780,
      /\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\.nc-skill-popover--impact-compact\s+\.nc-skill-pop-desc\s*\{([^}]*)\}/,
    );
    expect(compactBlocked780).toMatch(/-webkit-line-clamp:\s*3/);
    expect(compactBlocked780).toMatch(/line-clamp:\s*3/);

    // Dead .nc-starter-card--squad-full rules removed cleanly from styles.css
    expect(css).not.toMatch(/\.nc-starter-card--squad-full\b/);
  });

  it('Item 5 (P1): replaces overlapping Codex ::after scroll overlay with non-overlapping .nc-codex-scroll-cue sibling footer and guards Escape close against event.repeat', () => {
    const css = readWorkspaceFile('src/ui/styles.css');

    // Overlapping ::after cue completely eliminated
    expect(css).not.toMatch(/\.nc-codex-detail-pane::after\b/);
    expect(css).not.toMatch(/\.nc-codex-detail-pane--has-more-below::after\b/);

    // Flex-column right wrapper + dedicated 24px sibling footer cue
    const wrapRule = extractRuleBlock(css, /\.nc-codex-detail-wrap\s*\{([^}]*)\}/);
    expect(wrapRule).toMatch(/display:\s*flex/);
    expect(wrapRule).toMatch(/flex-direction:\s*column/);

    const cueRule = extractRuleBlock(css, /\.nc-codex-scroll-cue\s*\{([^}]*)\}/);
    expect(cueRule).toMatch(/height:\s*24px/);
    expect(cueRule).toMatch(/flex-shrink:\s*0/);
    expect(cueRule).toMatch(/background:\s*var\(--nc-bg-panel\)/);
    expect(cueRule).toMatch(/border-top:\s*1px\s+solid\s+var\(--nc-border-subtle\)/);

    // Runtime DOM: detailWrap contains sibling detailPane + detailScrollCue; toggles cleanly; Escape repeat never closes modal
    activeDom = installFakeDom();
    const codexSnap = createPreviewViewModelSource('dungeon').getSnapshot().codex;
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    modal.open(codexSnap);

    const detailWrap = activeDom.host.findByClass('nc-codex-detail-wrap');
    const detailPane = activeDom.host.findByClass('nc-codex-detail-pane');
    const scrollCue = activeDom.host.findByClass('nc-codex-scroll-cue');
    expect(detailWrap).not.toBeNull();
    expect(detailPane).not.toBeNull();
    expect(scrollCue).not.toBeNull();
    expect(detailWrap!._children.includes(detailPane!)).toBe(true);
    expect(detailWrap!._children.includes(scrollCue!)).toBe(true);
    expect(detailPane!.parentNode).toBe(detailWrap);
    expect(scrollCue!.parentNode).toBe(detailWrap);
    expect(scrollCue!.textContent).toContain('↓ 下滑查看更多技能');

    // Overflowing detail pane -> cue visible & class synced
    detailPane!.clientHeight = 420;
    detailPane!.scrollHeight = 820;
    detailPane!.scrollTop = 0;
    detailPane!.dispatch('scroll');
    activeDom.flushRaf();
    expect(detailPane!.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(true);
    expect(scrollCue!.hidden).toBe(false);

    // Scrolled to bottom -> cue hidden
    detailPane!.scrollTop = 400;
    detailPane!.dispatch('scroll');
    activeDom.flushRaf();
    expect(detailPane!.classList.contains('nc-codex-detail-pane--has-more-below')).toBe(false);
    expect(scrollCue!.hidden).toBe(true);

    // Escape repeat after clearing search must NOT close modal; fresh Escape DOES close modal
    const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
    searchInput.value = '苔';
    searchInput.dispatch('input');
    activeDom.dispatchWindowKeyDown('Escape', { repeat: false });
    expect(modal.isOpen()).toBe(true);
    expect(searchInput.value).toBe('');

    // Held Escape (repeat: true) stays open!
    const repeatRes = activeDom.dispatchWindowKeyDown('Escape', { repeat: true });
    expect(repeatRes.prevented).toBe(true);
    expect(modal.isOpen()).toBe(true);

    // Fresh Escape (repeat: false) closes cleanly!
    activeDom.dispatchWindowKeyDown('Escape', { repeat: false });
    expect(modal.isOpen()).toBe(false);

    modal.destroy();
  });

  it('Item 6 (P1): enforces strictly compositor-only keyframes (zero rotateY/perspective/box-shadow/border-color), preserves sealed WCAG opacity: 1, and removes backdrop-filter from settlement/basecamp', () => {
    const css = readWorkspaceFile('src/ui/styles.css');

    for (const kfName of ['nc-settlement-card-flip', 'nc-unlock-ding', 'nc-coach-amber-pulse']) {
      const kfBody = extractKeyframesBlock(css, kfName);
      expect(kfBody.length, `@keyframes ${kfName} must exist`).toBeGreaterThan(0);
      expect(kfBody, `@keyframes ${kfName} must not animate box-shadow`).not.toMatch(/box-shadow/i);
      expect(kfBody, `@keyframes ${kfName} must not animate border-color`).not.toMatch(/border-color/i);
      expect(kfBody, `@keyframes ${kfName} must not use 3D rotateY`).not.toMatch(/rotateY/i);
      expect(kfBody, `@keyframes ${kfName} must not use 3D perspective`).not.toMatch(/perspective/i);
      expect(kfBody, `@keyframes ${kfName} must animate transform/opacity`).toMatch(/transform|opacity/);
    }

    // Sealed cards use flat woodblock ink-seal transform (no rotateY / perspective) while preserving opacity: 1
    const sealedSettlement = extractRuleBlock(
      css,
      /\.nc-settlement-beast-chip--sealed\s*,\s*\.nc-settlement-beast-pill--sealed\s*\{([^}]*)\}/,
    );
    expect(sealedSettlement).not.toMatch(/rotateY|perspective/i);
    expect(sealedSettlement).toMatch(/translateY\(\s*4px\s*\)\s+scale\(\s*0\.96\s*\)/);
    expect(sealedSettlement).toMatch(/opacity:\s*1/);

    const sealedHarvest = extractRuleBlock(css, /\.nc-basecamp-harvest-card--sealed\s*\{([^}]*)\}/);
    expect(sealedHarvest).not.toMatch(/rotateY|perspective/i);
    expect(sealedHarvest).toMatch(/translateY\(\s*4px\s*\)\s+scale\(\s*0\.96\s*\)/);
    expect(sealedHarvest).toMatch(/opacity:\s*1/);

    // Remove expensive full-viewport backdrop-filter blur from settlement & basecamp backdrops
    const settlementBackdrop = extractRuleBlock(css, /\.nc-settlement-backdrop\s*\{([^}]*)\}/);
    expect(settlementBackdrop).not.toMatch(/backdrop-filter/i);
    expect(css).toMatch(
      /\.nc-settlement-backdrop:not\(\[hidden\]\)\s*\{[^}]*background:\s*rgba\(\s*8\s*,\s*12\s*,\s*22\s*,\s*0\.92\s*\)/,
    );

    const baseCampBackdrop = extractRuleBlock(css, /\.nc-basecamp-backdrop\s*\{([^}]*)\}/);
    expect(baseCampBackdrop).not.toMatch(/backdrop-filter/i);
    expect(baseCampBackdrop).toMatch(/background:\s*rgba\(\s*8\s*,\s*12\s*,\s*22\s*,\s*0\.92\s*\)/);
  });

  it('Item 7 (P1/P2): fits dense 6-button .nc-battle-actions cleanly inside 720p binding bar and makes .nc-settlement-actions sticky with tighter 720p beast chips', () => {
    const css = readWorkspaceFile('src/ui/styles.css');

    const denseBlock = extractRuleBlock(css, /\.nc-battle-actions--dense\s*\{([^}]*)\}/);
    expect(denseBlock).toMatch(/gap:\s*2px/);

    const denseBtnBlock = extractRuleBlock(
      css,
      /\.nc-battle-actions--dense\s+\.nc-battle-action-btn\s*\{([^}]*)\}/,
    );
    expect(denseBtnBlock).toMatch(/padding:\s*3px\s+3px/);
    expect(denseBtnBlock).toMatch(/letter-spacing:\s*-0\.015em/);
    expect(denseBtnBlock).toMatch(/font-family:\s*var\(--nc-font-sans\)/);
    expect(denseBtnBlock).toMatch(/font-variant-numeric:\s*tabular-nums/);

    // Settlement actions sticky bottom with opaque panel background
    const settleActions = extractRuleBlock(css, /\.nc-settlement-actions\s*\{([^}]*)\}/);
    expect(settleActions).toMatch(/position:\s*sticky/);
    expect(settleActions).toMatch(/bottom:\s*0/);
    expect(settleActions).toMatch(/background:\s*var\(--nc-bg-panel\)/);
    expect(settleActions).toMatch(/padding-top:\s*8px/);

    // 720p settlement beast chips tightened
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const chip780 = extractRuleBlock(block780, /\.nc-settlement-beast-chip\s*\{([^}]*)\}/);
    expect(chip780).toMatch(/padding:\s*2px\s+8px\s+2px\s+5px/);
    expect(block780).toMatch(/\.nc-settlement-beast-name\s*,\s*\.nc-settlement-beast-meta\s*\{[^}]*line-height:\s*1\.2/);
  });

  it('Item 8 (P1/P2): renders truthful back-row target meta & tooltip, lifts minimap explored/visible contrast, and caches relic buttons via Map (zero Array.from / children sweeps)', () => {
    const hudSrc = readWorkspaceFile('src/ui/hud.ts');

    // 8B static contrast token checks
    expect(hudSrc).toContain('withAlpha(PALETTE.amberPrimary, 0.62)');
    expect(hudSrc).toContain('withAlpha(PALETTE.amberBright, 0.50)');

    // 8C static perf check: no Array.from(relicList.children) in syncRelicPopover
    expect(hudSrc).not.toContain('Array.from(relicList.children)');
    expect(hudSrc).toContain('relicButtonById');

    // Runtime checks
    activeDom = installFakeDom();
    const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });

    const targetMeta = activeDom.host.findByClass('nc-binding-target-meta')!;

    // 8A-1: Front foe alive + [J] does NOT target back -> shows '后60%' and full 3-part tooltip
    const vmBackGuarded: UiViewModel = {
      ...baseBattleVm,
      battle: {
        ...baseBattleVm.battle!,
        foes: [
          { ...baseBattleVm.battle!.foes[0]!, row: 'front', hp: 80, maxHp: 100 },
          { ...(baseBattleVm.battle!.foes[1] ?? baseBattleVm.battle!.foes[0]!), row: 'back', hp: 70, maxHp: 90, element: 'wood', shield: 10 },
        ],
        binding: {
          ...baseBattleVm.battle!.binding!,
          targetName: '简印兽',
          targetElement: 'wood',
          targetRow: 'back',
          targetShield: 10,
          targetHp: 70,
          targetMaxHp: 90,
        },
        activeSkills: [
          {
            id: 'corrode_spore',
            skillIndex: 0,
            keyHint: 'J',
            name: '蚀孢针',
            castable: true,
            description: '单体木行攻击。',
          },
        ],
      },
    };
    hud.update(vmBackGuarded, { isPreview: false });
    expect(targetMeta.textContent).toBe(`${ELEMENT_LABELS.wood}行 · 后60% · 盾10`);
    expect(targetMeta.title).toContain('后排（单攻60% / 群攻85% / 越排100%）');

    // 8A-2: Front foe alive + [J] targets back (rowTarget === 'back') -> shows '后60%·越排满'
    const vmBackSnipe: UiViewModel = {
      ...vmBackGuarded,
      battle: {
        ...vmBackGuarded.battle!,
        activeSkills: [
          {
            id: 'echo_bell',
            skillIndex: 0,
            keyHint: 'J',
            name: '檐鸣钟',
            rowTarget: 'back',
            castable: true,
            description: '越排打击后排。',
          },
        ],
      },
    };
    hud.update(vmBackSnipe, { isPreview: false });
    expect(targetMeta.textContent).toBe(`${ELEMENT_LABELS.wood}行 · 后60%·越排满 · 盾10`);
    expect(targetMeta.title).toContain('后排（单攻60% / 群攻85% / 越排100%）');

    // 8A-3: All front foes defeated -> shows '后100%'
    const vmFrontCleared: UiViewModel = {
      ...vmBackGuarded,
      battle: {
        ...vmBackGuarded.battle!,
        foes: [
          { ...vmBackGuarded.battle!.foes[0]!, row: 'front', hp: 0, maxHp: 100 },
          { ...(vmBackGuarded.battle!.foes[1] ?? vmBackGuarded.battle!.foes[0]!), row: 'back', hp: 70, maxHp: 90, element: 'wood', shield: 10 },
        ],
      },
    };
    hud.update(vmFrontCleared, { isPreview: false });
    expect(targetMeta.textContent).toBe(`${ELEMENT_LABELS.wood}行 · 后100% · 盾10`);
    expect(targetMeta.title).toContain('后排（单攻60% / 群攻85% / 越排100%');

    // 8B runtime minimap fill contrast check: explored walkable = bgPanel, visible walkable = bgElevated
    const run = createRun(20261130, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const exploreVm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const walkableIndices = exploreVm.dungeon.cells
      .map((c, idx) => (c.walkable ? idx : -1))
      .filter((idx) => idx >= 0);
    expect(walkableIndices.length).toBeGreaterThanOrEqual(2);
    const minimapVm: UiViewModel = {
      ...exploreVm,
      dungeon: {
        ...exploreVm.dungeon,
        cells: exploreVm.dungeon.cells.map((c, idx) => {
          if (idx === walkableIndices[0]) return { ...c, fog: 'explored' as const, hasLantern: false };
          if (idx === walkableIndices[1]) return { ...c, fog: 'visible' as const, hasLantern: false };
          return c;
        }),
      },
    };
    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
    minimapCanvas.canvasSpy.fillStyles.length = 0;
    hud.update(minimapVm, { isPreview: false });
    expect(minimapCanvas.canvasSpy.fillStyles).toContain(PALETTE.bgPanel);
    expect(minimapCanvas.canvasSpy.fillStyles).toContain(PALETTE.bgElevated);

    // 8C runtime perf check: opening/switching/closing relic popover performs ZERO relicList.children reads!
    const sampleRelics: readonly RelicView[] = [
      { id: 'r_one', name: '古铜勺', category: 'combat', upside: '血耗 -20%', downside: '防 -1', charges: null, active: true },
      { id: 'r_two', name: '墨玉珌', category: 'pact', upside: '虚弱 +1', downside: '气血 -5%', charges: 2, active: true },
    ];
    hud.update({ ...exploreVm, relics: sampleRelics }, { isPreview: false });
    const relicList = activeDom.host.findByClass('nc-relic-list')!;
    const relicBtns = relicList.querySelectorAll('button[data-relic-id]');
    expect(relicBtns).toHaveLength(2);

    let childrenReads = 0;
    relicList.onChildrenRead = () => {
      childrenReads += 1;
    };
    relicList.dispatch('click', { target: relicBtns[0] });
    expect(relicBtns[0]!.classList.contains('nc-relic-slot--selected')).toBe(true);
    expect(relicBtns[0]!.getAttribute('aria-expanded')).toBe('true');

    relicList.dispatch('click', { target: relicBtns[1] });
    expect(relicBtns[0]!.classList.contains('nc-relic-slot--selected')).toBe(false);
    expect(relicBtns[0]!.getAttribute('aria-expanded')).toBe('false');
    expect(relicBtns[1]!.classList.contains('nc-relic-slot--selected')).toBe(true);
    expect(relicBtns[1]!.getAttribute('aria-expanded')).toBe('true');

    activeDom.dispatchDocument('mousedown', { target: activeDom.host });
    expect(relicBtns[1]!.classList.contains('nc-relic-slot--selected')).toBe(false);
    expect(childrenReads).toBe(0);

    hud.destroy();
  });

  it('Item 9 (P2) & Guardrails: enforces palette token hygiene in styles.css/index.html, >=12px fonts, media-query order, zero forbidden terms & zero pure #FFF/#000', () => {
    const css = readWorkspaceFile('src/ui/styles.css');
    const html = readWorkspaceFile('index.html');
    const hudSrc = readWorkspaceFile('src/ui/hud.ts');
    const codexSrc = readWorkspaceFile('src/ui/codexModal.ts');

    // Palette token hygiene
    expect(css).not.toContain('#0D1321');
    const weaknessRule = extractRuleBlock(css, /\.nc-codex-weakness-note\s*\{([^}]*)\}/);
    expect(weaknessRule).toContain('var(--nc-amber-muted)');
    expect(weaknessRule).not.toContain('rgba(226, 164, 79, 0.34)');

    const block1080 = extractMediaBlock(css, /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/);
    const floorTel1080 = extractRuleBlock(block1080, /\.nc-floor-telemetry\s*\{([^}]*)\}/);
    expect(floorTel1080).toContain('var(--nc-border-subtle)');
    expect(floorTel1080).not.toContain('rgba(90, 108, 140, 0.38)');

    expect(html).toContain('#0B0F1A');
    expect(html).toContain('#EDE6D6');
    expect(html).not.toMatch(/#0b0e14|#e6e2d8/i);

    // Media-query order invariant (explore-floor-telemetry.test.ts:1053)
    const strippedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const h780Idx = strippedCss.lastIndexOf('@media (max-height: 780px)');
    const h660Idx = strippedCss.indexOf('@media (max-height: 660px)');
    expect(h780Idx).toBeGreaterThan(-1);
    expect(h660Idx).toBeGreaterThan(h780Idx);

    // Font floor >= 12px and all var(--nc-*) defined
    for (const m of strippedCss.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }
    const definedVars = new Set(Array.from(strippedCss.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const m of strippedCss.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(m[1]!), `Undefined CSS variable ${m[1]}`).toBe(true);
    }

    // Zero pure #FFF/#000, zero Math.random(), zero shadowBlur, zero forbidden terms
    for (const [name, src] of [
      ['styles.css', css],
      ['index.html', html],
      ['hud.ts', hudSrc],
      ['codexModal.ts', codexSrc],
    ] as const) {
      expect(src, `${name} must not contain pure #FFF/#000`).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
      expect(src, `${name} must not call Math.random()`).not.toContain('Math.random(');
      expect(src, `${name} must not use shadowBlur`).not.toContain('shadowBlur');
      expect(findForbiddenTerm(src), `${name} must not contain forbidden terms`).toBeNull();
    }
  });
});
