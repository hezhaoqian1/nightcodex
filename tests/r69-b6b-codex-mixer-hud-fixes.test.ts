import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { RelicSynergyBadgeView, RelicView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// CSS & Source Parsing Helpers
// =============================================================================

const REPO_ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(REPO_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractStandaloneRuleBlock(css: string, selector: string): string {
  const escaped = escapeRegExp(selector);
  const re = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`);
  return re.exec(css)?.[1] ?? '';
}

function extractAllStandaloneRuleBlocks(css: string, selector: string): string[] {
  const escaped = escapeRegExp(selector);
  const re = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    out.push(m[1] ?? '');
  }
  return out;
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

function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function stripFunctionByName(code: string, fnName: string): string {
  const re = new RegExp(`function\\s+${escapeRegExp(fnName)}\\s*\\(`);
  const match = re.exec(code);
  if (!match || match.index === undefined) return code;
  const openBrace = code.indexOf('{', match.index);
  if (openBrace < 0) return code;
  let depth = 0;
  for (let i = openBrace; i < code.length; i += 1) {
    if (code[i] === '{') depth += 1;
    else if (code[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return code.slice(0, match.index) + code.slice(i + 1);
      }
    }
  }
  return code;
}

// =============================================================================
// Timeline-Instrumented Fake DOM (Supports Both Full & Stub-No-ClassList Modes)
// =============================================================================

interface TimelineEvent {
  readonly kind: 'read' | 'write';
  readonly op: string;
}

class DomTimeline {
  public readonly events: TimelineEvent[] = [];

  public record(kind: 'read' | 'write', op: string): void {
    this.events.push({ kind, op });
  }

  public reset(): void {
    this.events.length = 0;
  }
}

class FakeClassList {
  private readonly el: FakeElement;

  constructor(el: FakeElement) {
    this.el = el;
  }

  public contains(token: string): boolean {
    return this.el.className.split(/\s+/).filter(Boolean).includes(token);
  }

  public add(...tokens: string[]): void {
    const parts = new Set(this.el.className.split(/\s+/).filter(Boolean));
    let changed = false;
    for (const token of tokens) {
      if (token.length > 0 && !parts.has(token)) {
        parts.add(token);
        changed = true;
      }
    }
    if (changed) {
      this.el.className = Array.from(parts).join(' ');
    }
  }

  public remove(...tokens: string[]): void {
    const parts = new Set(this.el.className.split(/\s+/).filter(Boolean));
    let changed = false;
    for (const token of tokens) {
      if (parts.delete(token)) {
        changed = true;
      }
    }
    if (changed) {
      this.el.className = Array.from(parts).join(' ');
    }
  }

  public toggle(token: string, force?: boolean): boolean {
    const has = this.contains(token);
    const next = force !== undefined ? force : !has;
    if (next && !has) {
      this.add(token);
    } else if (!next && has) {
      this.remove(token);
    }
    return next;
  }
}

class FakeStyle {
  private readonly props = new Map<string, string>();
  private readonly timeline: DomTimeline;
  private readonly owner: FakeElement;

  constructor(owner: FakeElement, timeline: DomTimeline) {
    this.owner = owner;
    this.timeline = timeline;
  }

  public setProperty(name: string, value: string): void {
    const prev = this.props.get(name) ?? '';
    const next = String(value);
    if (prev !== next) {
      this.props.set(name, next);
      this.timeline.record('write', `${this.owner.debugTag()}.style.setProperty(${name})`);
    }
  }

  public removeProperty(name: string): string {
    const prev = this.props.get(name) ?? '';
    if (this.props.delete(name)) {
      this.timeline.record('write', `${this.owner.debugTag()}.style.removeProperty(${name})`);
    }
    return prev;
  }

  public getPropertyValue(name: string): string {
    return this.props.get(name) ?? '';
  }

  public get opacity(): string {
    return this.props.get('opacity') ?? '';
  }

  public set opacity(v: string) {
    this.setProperty('opacity', v);
  }

  public get pointerEvents(): string {
    return this.props.get('pointerEvents') ?? '';
  }

  public set pointerEvents(v: string) {
    this.setProperty('pointerEvents', v);
  }

  public get transform(): string {
    return this.props.get('transform') ?? '';
  }

  public set transform(v: string) {
    this.setProperty('transform', v);
  }

  public get width(): string {
    return this.props.get('width') ?? '';
  }

  public set width(v: string) {
    this.setProperty('width', v);
  }

  public get height(): string {
    return this.props.get('height') ?? '';
  }

  public set height(v: string) {
    this.setProperty('height', v);
  }
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public min = '';
  public max = '';
  public step = '';
  public htmlFor = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public scrollLeft = 0;
  public parentNode: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  public style: FakeStyle | undefined;
  public classList: FakeClassList | undefined;

  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _textContent = '';
  private _title = '';
  private _value = '';
  private _clientWidth = 0;
  private _clientHeight = 0;
  private _offsetWidth = 0;
  private _offsetLeft = 0;
  private _scrollWidth = 0;
  private readonly timeline: DomTimeline;

  constructor(tag: string, timeline: DomTimeline, omitClassList = false) {
    this.tagName = tag.toUpperCase();
    this.timeline = timeline;
    this.style = new FakeStyle(this, timeline);
    this.classList = omitClassList ? undefined : new FakeClassList(this);
  }

  public debugTag(): string {
    const firstCls = this._className.split(/\s+/).find(Boolean);
    return firstCls ? `${this.tagName.toLowerCase()}.${firstCls}` : this.tagName.toLowerCase();
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode;
  }

  public get lastElementChild(): FakeElement | null {
    return this.children.length > 0 ? this.children[this.children.length - 1]! : null;
  }

  public get className(): string {
    return this._className;
  }

  public classNameAssignCount = 0;

  public set className(v: string) {
    this.classNameAssignCount += 1;
    const next = String(v);
    if (this._className !== next) {
      this._className = next;
      this.timeline.record('write', `${this.debugTag()}.className`);
    }
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(v: boolean) {
    const next = Boolean(v);
    if (this._hidden !== next) {
      this._hidden = next;
      this.timeline.record('write', `${this.debugTag()}.hidden=${next}`);
    }
  }

  public get disabled(): boolean {
    return this._disabled;
  }

  public set disabled(v: boolean) {
    const next = Boolean(v);
    if (this._disabled !== next) {
      this._disabled = next;
      this.timeline.record('write', `${this.debugTag()}.disabled=${next}`);
    }
  }

  public get textContent(): string {
    return this._textContent;
  }

  public set textContent(v: string) {
    const next = String(v);
    if (this._textContent !== next) {
      this._textContent = next;
      this.timeline.record('write', `${this.debugTag()}.textContent`);
    }
  }

  public get title(): string {
    return this._title;
  }

  public set title(v: string) {
    const next = String(v);
    if (this._title !== next) {
      this._title = next;
      this.timeline.record('write', `${this.debugTag()}.title`);
    }
  }

  public get value(): string {
    return this._value;
  }

  public set value(v: string) {
    const next = String(v);
    if (this._value !== next) {
      this._value = next;
      this.timeline.record('write', `${this.debugTag()}.value`);
    }
  }

  public set clientWidth(v: number) {
    this._clientWidth = v;
  }

  public get clientWidth(): number {
    this.timeline.record('read', `${this.debugTag()}.clientWidth`);
    return this._clientWidth;
  }

  public set clientHeight(v: number) {
    this._clientHeight = v;
  }

  public get clientHeight(): number {
    this.timeline.record('read', `${this.debugTag()}.clientHeight`);
    return this._clientHeight;
  }

  public set offsetWidth(v: number) {
    this._offsetWidth = v;
  }

  public get offsetWidth(): number {
    this.timeline.record('read', `${this.debugTag()}.offsetWidth`);
    return this._offsetWidth;
  }

  public set offsetLeft(v: number) {
    this._offsetLeft = v;
  }

  public get offsetLeft(): number {
    this.timeline.record('read', `${this.debugTag()}.offsetLeft`);
    return this._offsetLeft;
  }

  public set scrollWidth(v: number) {
    this._scrollWidth = v;
  }

  public get scrollWidth(): number {
    this.timeline.record('read', `${this.debugTag()}.scrollWidth`);
    return this._scrollWidth;
  }

  public getBoundingClientRect(): { left: number; top: number; right: number; width: number; height: number } {
    this.timeline.record('read', `${this.debugTag()}.getBoundingClientRect`);
    return { left: 0, top: 0, right: this._clientWidth, width: this._clientWidth, height: 24 };
  }

  public setAttribute(name: string, value: string): void {
    const prev = this.attributes.get(name);
    const next = String(value);
    if (prev !== next) {
      this.attributes.set(name, next);
      this.timeline.record('write', `${this.debugTag()}.setAttribute(${name})`);
    }
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    if (this.attributes.delete(name)) {
      this.timeline.record('write', `${this.debugTag()}.removeAttribute(${name})`);
    }
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    this.timeline.record('write', `${this.debugTag()}.appendChild`);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) {
      n.parentNode = this;
      this.children.push(n);
    }
    this.timeline.record('write', `${this.debugTag()}.replaceChildren`);
  }

  public remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  public contains(node: unknown): boolean {
    if (node === this) return true;
    for (const c of this.children) {
      if (c.contains(node)) return true;
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[data-slot-index]' && cur.dataset.slotIndex !== undefined) return cur;
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) return cur;
      if (
        (selector === '[data-relic-id]' || selector === 'button[data-relic-id]') &&
        cur.dataset.relicId !== undefined
      ) {
        return cur;
      }
      if (
        (selector === '[data-synergy-tag]' || selector === 'button[data-synergy-tag]') &&
        cur.dataset.synergyTag !== undefined
      ) {
        return cur;
      }
      if (selector === '[hidden]' && cur._hidden) return cur;
      if (selector.startsWith('.')) {
        const cls = selector.slice(1);
        if (cur._className.split(/\s+/).includes(cls)) return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    let list = this.listeners.get(type);
    if (!list) {
      list = [];
      this.listeners.set(type, list);
    }
    list.push(fn);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  public dispatchEvent(ev: { readonly type: string; target?: unknown; relatedTarget?: unknown; detail?: number }): void {
    const event = { target: this, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, ...ev };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      const list = cur.listeners.get(ev.type);
      if (list) {
        for (const fn of [...list]) {
          fn(event);
        }
      }
      cur = cur.parentNode;
    }
  }

  public focus(): void {}
  public blur(): void {}

  public getContext(): Record<string, unknown> {
    return {
      save() {},
      restore() {},
      scale() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      fill() {},
      stroke() {},
      clip() {},
      translate() {},
      rotate() {},
      setTransform() {},
      setLineDash() {},
      drawImage() {},
      fillText() {},
      strokeText() {},
      measureText: () => ({ width: 8 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    };
  }

  public hasToken(token: string): boolean {
    return this._className.split(/\s+/).includes(token);
  }

  public findByClass(token: string): FakeElement | null {
    if (this.hasToken(token)) return this;
    for (const c of this.children) {
      const found = c.findByClass(token);
      if (found) return found;
    }
    return null;
  }

  public findAllByClass(token: string, out: FakeElement[] = []): FakeElement[] {
    if (this.hasToken(token)) out.push(this);
    for (const c of this.children) {
      c.findAllByClass(token, out);
    }
    return out;
  }
}

interface InstalledFakeDom {
  readonly host: FakeElement;
  readonly timeline: DomTimeline;
  readonly win: { innerWidth: number; innerHeight: number; devicePixelRatio: number };
  dispatchWindowResize(): void;
  flushRafs(): number;
  restore(): void;
}

const DOM_GLOBALS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

let activeDom: InstalledFakeDom | null = null;

function installFakeDom(opts?: {
  readonly innerWidth?: number;
  readonly innerHeight?: number;
  readonly devicePixelRatio?: number;
  readonly omitClassList?: boolean;
}): InstalledFakeDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const timeline = new DomTimeline();
  const omitClassList = opts?.omitClassList === true;
  const host = new FakeElement('div', timeline, omitClassList);
  const pendingRafs = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();

  const doc = {
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag, timeline, omitClassList),
    addEventListener() {},
    removeEventListener() {},
  };

  const win = {
    innerWidth: opts?.innerWidth ?? 1280,
    innerHeight: opts?.innerHeight ?? 720,
    devicePixelRatio: opts?.devicePixelRatio ?? 1,
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let list = winListeners.get(type);
      if (!list) {
        list = [];
        winListeners.set(type, list);
      }
      list.push(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame(cb: FrameRequestCallback): number {
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      pendingRafs.delete(id);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    timeline,
    win,
    dispatchWindowResize() {
      const list = winListeners.get('resize');
      if (list) {
        for (const fn of [...list]) {
          fn({});
        }
      }
    },
    flushRafs() {
      let ran = 0;
      while (pendingRafs.size > 0 && ran < 20) {
        const entries = [...pendingRafs.entries()];
        pendingRafs.clear();
        for (const [, cb] of entries) {
          cb(16.7 * (ran + 1));
          ran += 1;
        }
      }
      return ran;
    },
    restore() {
      for (const key of DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
}

function readCssVar(el: FakeElement, name: string): string {
  return el.style?.getPropertyValue(name) ?? '';
}

function makeThreeAffixParty(base: UiViewModel): readonly UnitView[] {
  const sampleUnit = base.party[0]!;
  const sampleAffix = sampleUnit.affixes[0]!;
  return Array.from({ length: 3 }, (_, idx) => {
    const src = base.party[idx] ?? {
      ...sampleUnit,
      instanceId: `${sampleUnit.instanceId}_clone_${idx}`,
      name: `${sampleUnit.name}${idx + 1}`,
    };
    return {
      ...src,
      affixes: src.affixes.length > 0 ? src.affixes : [{ ...sampleAffix, id: `r69_b6b_afx_${idx}` }],
    };
  });
}

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// Fix 1 [Top Visual #2][P1]: Codex detail scroll cue feathered veil & 44px clearance
// =============================================================================

describe('R69-B6B Fix 1 [Top Visual #2][P1]: Codex detail scroll cue feathered gradient veil & 44px bottom clearance', () => {
  it('replaces hard border-top/box-shadow cut on .nc-codex-detail-wrap > .nc-codex-scroll-cue with a 34px soft feathered gradient and increases detail-pane padding-bottom to 44px', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const cueBlocks = extractAllStandaloneRuleBlocks(css, '.nc-codex-detail-wrap > .nc-codex-scroll-cue');
    expect(cueBlocks.length, 'Expected .nc-codex-detail-wrap > .nc-codex-scroll-cue rule').toBeGreaterThan(0);
    const effectiveCueRule = cueBlocks[cueBlocks.length - 1]!;

    expect(effectiveCueRule).toMatch(/height:\s*34px/);
    expect(effectiveCueRule).toMatch(/padding-top:\s*10px/);
    expect(effectiveCueRule).toMatch(/border-top:\s*none/);
    expect(effectiveCueRule).toMatch(/box-shadow:\s*none/);
    expect(effectiveCueRule).toMatch(
      /background:\s*linear-gradient\(\s*to\s+bottom\s*,\s*rgba\(\s*14\s*,\s*20\s*,\s*34\s*,\s*0\s*\)\s*0%\s*,\s*rgba\(\s*19\s*,\s*27\s*,\s*46\s*,\s*0?\.92\s*\)\s*34%\s*,\s*var\(--nc-bg-panel\)\s*62%\s*\)/,
    );

    const paneBlocks = extractAllStandaloneRuleBlocks(css, '.nc-codex-detail-wrap > .nc-codex-detail-pane');
    expect(paneBlocks.length, 'Expected .nc-codex-detail-wrap > .nc-codex-detail-pane rule').toBeGreaterThan(0);
    const effectivePaneRule = paneBlocks[paneBlocks.length - 1]!;
    const padMatch = /padding-bottom:\s*(\d+)px/.exec(effectivePaneRule);
    expect(padMatch, 'Expected effective padding-bottom >= 44px on .nc-codex-detail-wrap > .nc-codex-detail-pane').not.toBeNull();
    expect(Number(padMatch![1])).toBeGreaterThanOrEqual(44);
  });
});

// =============================================================================
// Fix 2 [Top Visual #3][P1]: Chromium audio mixer slider progress fill & --nc-slider-pct sync
// =============================================================================

describe('R69-B6B Fix 2 [Top Visual #3][P1]: Chromium WebKit audio mixer slider track progress fill & --nc-slider-pct DOM sync', () => {
  it('renders amber progress fill on ::-webkit-slider-runnable-track and dimmed fill when muted (keeping WebKit/Moz vendor rules strictly separate)', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const webkitTrackRule = extractStandaloneRuleBlock(
      css,
      '.nc-audio-mixer-slider::-webkit-slider-runnable-track',
    );
    expect(webkitTrackRule.length).toBeGreaterThan(0);
    expect(webkitTrackRule).toMatch(
      /background:\s*linear-gradient\(\s*to\s+right\s*,\s*var\(--nc-amber-primary\)\s*0%\s*,\s*var\(--nc-amber-primary\)\s*var\(--nc-slider-pct,\s*0%\)\s*,\s*var\(--nc-bg-elevated\)\s*var\(--nc-slider-pct,\s*0%\)\s*,\s*var\(--nc-bg-elevated\)\s*100%\s*\)/,
    );

    const mutedWebkitTrackRule = extractStandaloneRuleBlock(
      css,
      '.nc-audio-mixer-popover--muted .nc-audio-mixer-slider::-webkit-slider-runnable-track',
    );
    expect(mutedWebkitTrackRule.length).toBeGreaterThan(0);
    expect(mutedWebkitTrackRule).toMatch(
      /background:\s*linear-gradient\(\s*to\s+right\s*,\s*var\(--nc-border-strong\)\s*0%\s*,\s*var\(--nc-border-strong\)\s*var\(--nc-slider-pct,\s*0%\)\s*,\s*var\(--nc-bg-elevated\)\s*var\(--nc-slider-pct,\s*0%\)\s*,\s*var\(--nc-bg-elevated\)\s*100%\s*\)/,
    );

    const mutedMozProgressRule = extractStandaloneRuleBlock(
      css,
      '.nc-audio-mixer-popover--muted .nc-audio-mixer-slider::-moz-range-progress',
    );
    expect(mutedMozProgressRule).toMatch(/background:\s*var\(--nc-border-strong\)/);

    // Vendor pseudos remain strictly separated
    expect(css).not.toMatch(/::-webkit-slider-runnable-track\s*,[^{]*::-moz-range-/);
    expect(css).not.toMatch(/::-moz-range-[^{]*,[^{]*::-webkit-slider-runnable-track/);
  });

  it('initializes and updates --nc-slider-pct on all 3 mixer sliders with 0 layout reads, 0 steady-frame writes, and safe guard when input.style is absent', () => {
    activeDom = installFakeDom();
    const onSetMasterVolume = vi.fn();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onSetMasterVolume,
      onSetSfxVolume: vi.fn(),
      onSetAmbienceVolume: vi.fn(),
    });
    try {
      const sliders = activeDom.host.findAllByClass('nc-audio-mixer-slider');
      expect(sliders).toHaveLength(3);
      const [masterSlider, sfxSlider, ambienceSlider] = sliders as [FakeElement, FakeElement, FakeElement];

      // 1. Initial mount sets --nc-slider-pct on all 3 sliders to match their initial values
      expect(readCssVar(masterSlider, '--nc-slider-pct')).toBe(`${masterSlider.value}%`);
      expect(readCssVar(sfxSlider, '--nc-slider-pct')).toBe(`${sfxSlider.value}%`);
      expect(readCssVar(ambienceSlider, '--nc-slider-pct')).toBe(`${ambienceSlider.value}%`);

      // 2. hud.update() syncs --nc-slider-pct to VM volumes with 0 layout reads
      const baseVm = createPreviewViewModelSource('battle').getSnapshot();
      const vm75: UiViewModel = {
        ...baseVm,
        audioMuted: false,
        audioMixer: { masterVolume: 0.75, sfxVolume: 0.6, ambienceVolume: 0.35 },
      };
      activeDom.timeline.reset();
      hud.update(vm75, { isPreview: false, battleHudAlpha: 1 });
      expect(readCssVar(masterSlider, '--nc-slider-pct')).toBe('75%');
      expect(readCssVar(sfxSlider, '--nc-slider-pct')).toBe('60%');
      expect(readCssVar(ambienceSlider, '--nc-slider-pct')).toBe('35%');
      expect(activeDom.timeline.events.filter((e) => e.kind === 'read')).toHaveLength(0);

      // 3. Steady-frame update -> 0 DOM/style mutations & 0 layout reads
      activeDom.timeline.reset();
      hud.update(vm75, { isPreview: false, battleHudAlpha: 1 });
      expect(activeDom.timeline.events).toHaveLength(0);

      // 4. Live drag ('input' event) updates --nc-slider-pct with 0 layout reads
      activeDom.timeline.reset();
      masterSlider.value = '42';
      masterSlider.dispatchEvent({ type: 'input' });
      expect(readCssVar(masterSlider, '--nc-slider-pct')).toBe('42%');
      expect(onSetMasterVolume).toHaveBeenLastCalledWith(0.42);
      expect(activeDom.timeline.events.filter((e) => e.kind === 'read')).toHaveLength(0);

      // 5. Missing .style on stub DOM slider MUST NOT throw during update or input drag
      sfxSlider.style = undefined;
      expect(() => {
        sfxSlider.value = '88';
        sfxSlider.dispatchEvent({ type: 'input' });
      }).not.toThrow();
      expect(() =>
        hud.update(
          {
            ...vm75,
            audioMuted: true,
            audioMixer: { masterVolume: 0.42, sfxVolume: 0.25, ambienceVolume: 0.9 },
          },
          { isPreview: false, battleHudAlpha: 1 },
        ),
      ).not.toThrow();
      expect(readCssVar(ambienceSlider, '--nc-slider-pct')).toBe('90%');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// Fix 3 [Audit 553d59b0 #4][P1]: 961-1439px x >=781px battle HUD vertical clearance
// =============================================================================

describe('R69-B6B Fix 3 [Audit 553d59b0 #4][P1]: 961-1439px x >=781px battle coach strip & party affix popover vertical clearance', () => {
  it('adds @media (min-width: 961px) and (max-width: 1439px) and (min-height: 781px) right above >=1440x781 lifting coach strip to 188px and battle affix popover to calc(100% + 40px)', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const reMid = /@media\s*\(\s*min-width:\s*961px\s*\)\s*and\s*\(\s*max-width:\s*1439px\s*\)\s*and\s*\(\s*min-height:\s*781px\s*\)/;
    const re1440 = /@media\s*\(\s*min-width:\s*1440px\s*\)\s*and\s*\(\s*min-height:\s*781px\s*\)/;
    const re780 = /@media\s*\(\s*max-height:\s*780px\s*\)/;

    const idxMid = css.search(reMid);
    const idx1440 = css.search(re1440);
    const idx780 = css.search(re780);

    expect(idxMid, 'Missing @media (min-width: 961px) and (max-width: 1439px) and (min-height: 781px)').toBeGreaterThan(-1);
    expect(idx1440, 'Missing original @media (min-width: 1440px) and (min-height: 781px)').toBeGreaterThan(-1);
    expect(idxMid).toBeLessThan(idx1440);
    expect(idx1440).toBeLessThan(idx780);

    const blockMid = extractMediaBlock(css, reMid);
    expect(
      extractStandaloneRuleBlock(
        blockMid,
        '.nc-hud .nc-binding-bar:not([hidden]) ~ .nc-bottom-dock .nc-party-affix-popover',
      ),
    ).toMatch(/bottom:\s*calc\(\s*100%\s*\+\s*40px\s*\)/);
    expect(extractStandaloneRuleBlock(blockMid, '.nc-hud > .nc-coach-strip--battle')).toMatch(
      /bottom:\s*188px/,
    );

    // Specificity (0,5,0) beats the later @media (min-width: 961px) and (max-width: 1120px) (0,4,0) bottom: calc(100% + 14px) rule
    const midOpen = css.indexOf('{', idxMid);
    const afterMid = css.slice(midOpen + 1 + blockMid.length + 1);
    const laterSameSpecPopoverBottom = afterMid.match(
      /\.nc-hud\s+\.nc-binding-bar:not\(\[hidden\]\)\s*~\s*\.nc-bottom-dock\s+\.nc-party-affix-popover\s*\{[^}]*bottom:/,
    );
    expect(
      laterSameSpecPopoverBottom,
      'No later unguarded (0,5,0) rule may override the 961-1439px x >=781px battle affix popover lift',
    ).toBeNull();

    // Original >=1440x781 block remains untouched
    const block1440 = extractMediaBlock(css, re1440);
    expect(
      extractStandaloneRuleBlock(
        block1440,
        '.nc-binding-bar:not([hidden]) ~ .nc-bottom-dock .nc-party-affix-popover',
      ),
    ).toMatch(/bottom:\s*calc\(\s*100%\s*\+\s*40px\s*\)/);
    expect(extractStandaloneRuleBlock(block1440, '.nc-hud > .nc-coach-strip--battle')).toMatch(
      /bottom:\s*188px/,
    );
  });
});

// =============================================================================
// Fix 4 [Audit 553d59b0 #3][P1]: Zero bare .classList calls in src/ui/hud.ts
// =============================================================================

describe('R69-B6B Fix 4 [Audit 553d59b0 #3][P1]: Zero bare .classList calls in src/ui/hud.ts & full classList-less stub DOM resilience', () => {
  it('routes every class toggle in src/ui/hud.ts through setElementClass/hasElementClass/hasFullClassList (zero bare .classList calls)', () => {
    const rawHud = readRepoFile('src/ui/hud.ts');
    const code = stripTsComments(rawHud);

    // Strip the 3 helper definitions themselves (balanced brace), then verify ZERO .classList. references remain
    const withoutHelpers = stripFunctionByName(
      stripFunctionByName(stripFunctionByName(code, 'hasFullClassList'), 'hasElementClass'),
      'setElementClass',
    );

    const remaining = [...withoutHelpers.matchAll(/\.classList\b/g)];
    expect(
      remaining.length,
      `Found ${remaining.length} bare .classList reference(s) outside classList helpers in src/ui/hud.ts`,
    ).toBe(0);
  });

  it('runs complete explore -> mixer -> battle -> skill/relic/synergy/downside/party popovers -> destroy lifecycle without throwing when EVERY element lacks classList', () => {
    activeDom = installFakeDom({ innerWidth: 1280, innerHeight: 720, omitClassList: true });
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onAttemptPact: vi.fn(),
      onCycleTarget: vi.fn(),
      onToggleMute: vi.fn(),
      onUiSound: vi.fn(),
    });
    try {
      const baseExplore = createPreviewViewModelSource('dungeon').getSnapshot();
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();

      const fourDownsideRelics: RelicView[] = Array.from({ length: 4 }, (_, i) => ({
        ...(baseBattle.relics[0]!),
        id: `r69_b6b_relic_${i}`,
        name: `双刃器${i + 1}`,
        upside: `攻击 +${i + 2}`,
        downside: `每回合自损 ${i + 1} 点`,
        active: true,
        charges: null,
      }));
      const fourSynergies: RelicSynergyBadgeView[] = (['corrode', 'seal', 'echo', 'ember'] as const).map(
        (tag, i) => ({
          tag,
          label: `鸣${i + 1}`,
          count: 2,
          tier: 1 as const,
          nextThreshold: 3 as const,
          pillLabel: `✦ 鸣${i + 1} 2件`,
          activeBonusSummary: '增益 +5%',
          nextBonusSummary: '极鸣 +10%',
          tooltip: '共鸣提示',
        }),
      );

      // 1. Explore update with relic toast, explore coach, reduced motion, synergies, downsides
      const exploreVm: UiViewModel = {
        ...baseExplore,
        party: makeThreeAffixParty(baseExplore),
        relics: fourDownsideRelics,
        relicSynergies: fourSynergies,
        relicToast: {
          id: 'r69_b6b_toast',
          name: '测试遗物',
          category: 'combat',
          upside: '伤害 +10%',
          downside: '受击 +5%',
          totalRelics: 4,
        },
        onboarding: {
          mode: 'explore',
          stepTag: '指引',
          text: '探索测试',
          highlightAction: null,
        },
      };
      expect(() => hud.update(exploreVm, { isPreview: false, reducedStimulus: true })).not.toThrow();

      const hudRoot = activeDom.host.findByClass('nc-hud')!;
      expect(hudRoot.hasToken('nc-hud--reduced-motion')).toBe(true);
      expect(hudRoot.hasToken('nc-hud--relic-toast-open')).toBe(true);
      expect(hudRoot.hasToken('nc-hud--explore-coach-open')).toBe(true);

      // 2. Audio mixer toggle + mute without classList
      const mixerToggle = activeDom.host.findByClass('nc-audio-mixer-toggle')!;
      const mixerPopover = activeDom.host.findByClass('nc-audio-mixer-popover')!;
      expect(() => mixerToggle.dispatchEvent({ type: 'click' })).not.toThrow();
      expect(hudRoot.hasToken('nc-hud--mixer-open')).toBe(true);
      expect(() =>
        hud.update({ ...exploreVm, audioMuted: true }, { isPreview: false, reducedStimulus: true }),
      ).not.toThrow();
      expect(mixerPopover.hasToken('nc-audio-mixer-popover--muted')).toBe(true);
      expect(() => mixerToggle.dispatchEvent({ type: 'click' })).not.toThrow();
      expect(hudRoot.hasToken('nc-hud--mixer-open')).toBe(false);

      // 3. Battle update with compact factors, dense actions, disabled skill, coach pulse, relic/synergy/downside popovers, skill inspect & party affix popover
      const battleVm: UiViewModel = {
        ...baseBattle,
        phase: 'battle',
        party: makeThreeAffixParty(baseBattle),
        relics: fourDownsideRelics,
        relicSynergies: fourSynergies,
        onboarding: {
          mode: 'battle_attack',
          stepTag: '战斗',
          text: '施放招式',
          highlightAction: 'skill0',
        },
      };
      expect(() => hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 })).not.toThrow();
      expect(hudRoot.hasToken('nc-hud--battle')).toBe(true);

      // Skill inspect popover
      expect(() => hud.cycleSkillInspect?.()).not.toThrow();
      expect(hudRoot.hasToken('nc-hud--skill-open')).toBe(true);
      expect(() => hud.clearSkillInspect?.()).not.toThrow();
      expect(hudRoot.hasToken('nc-hud--skill-open')).toBe(false);

      // Relic, synergy & downside ledger popovers
      const relicBtn = activeDom.host.findByClass('nc-relic-slot')!;
      const synergyBtn = activeDom.host.findByClass('nc-synergy-pill')!;
      const downsideBadge = activeDom.host.findByClass('nc-relic-downside-badge')!;
      const relicPopover = activeDom.host.findByClass('nc-relic-popover')!;
      expect(() => relicBtn.dispatchEvent({ type: 'click' })).not.toThrow();
      expect(hudRoot.hasToken('nc-hud--relic-open')).toBe(true);
      expect(() => synergyBtn.dispatchEvent({ type: 'click' })).not.toThrow();
      expect(synergyBtn.hasToken('nc-synergy-pill--selected')).toBe(true);
      expect(() => downsideBadge.dispatchEvent({ type: 'click' })).not.toThrow();
      expect(relicPopover.hasToken('nc-relic-popover--downside-ledger')).toBe(true);
      expect(relicPopover.hasToken('nc-relic-popover--downside-grid')).toBe(true);

      // Party affix popover
      const wraps = activeDom.host.findAllByClass('nc-party-slot-wrap');
      expect(() => wraps[0]!.dispatchEvent({ type: 'mouseover' })).not.toThrow();
      expect(hudRoot.hasToken('nc-hud--party-affix-open')).toBe(true);
      expect(wraps[0]!.hasToken('nc-party-slot--affix-inspected')).toBe(true);

      // Empty relics & battle -> explore transition
      expect(() =>
        hud.update(
          { ...exploreVm, relics: [], relicSynergies: [], relicToast: null, onboarding: null },
          { isPreview: false },
        ),
      ).not.toThrow();

      // Verify idempotent non-trailing class token toggling on classList-less stub DOM (0 redundant className writes, token order preserved)
      mixerToggle.dispatchEvent({ type: 'click' });
      const rootEl = activeDom.host.findByClass('nc-hud')!;
      rootEl.className = `${rootEl.className} nc-hud--extra`;
      expect(rootEl.className).toContain('nc-hud--mixer-open nc-hud--extra');
      const orderBefore = rootEl.className;
      const assignBefore = rootEl.classNameAssignCount;
      activeDom.timeline.reset();
      hud.update(
        {
          ...exploreVm,
          audioMuted: true,
          audioMixer: { masterVolume: 0.4, sfxVolume: 0.5, ambienceVolume: 0.6 },
          relics: [],
          relicSynergies: [],
          relicToast: null,
          onboarding: null,
        },
        { isPreview: false },
      );
      expect(rootEl.className).toBe(orderBefore);
      expect(rootEl.classNameAssignCount).toBe(assignBefore);
      const redundantRootWrites = activeDom.timeline.events.filter(
        (e) => e.kind === 'write' && e.op === 'div.nc-hud.className',
      );
      expect(redundantRootWrites).toHaveLength(0);

      // Also verify !enabled for an absent token with extra spaces performs 0 className assignments
      mixerToggle.dispatchEvent({ type: 'click' });
      rootEl.className = `  ${rootEl.className}  `;
      const spacedBefore = rootEl.className;
      const assignBeforeAbsent = rootEl.classNameAssignCount;
      activeDom.timeline.reset();
      hud.update(
        {
          ...exploreVm,
          audioMuted: false,
          audioMixer: { masterVolume: 0.4, sfxVolume: 0.5, ambienceVolume: 0.6 },
          relics: [],
          relicSynergies: [],
          relicToast: null,
          onboarding: null,
        },
        { isPreview: false },
      );
      expect(rootEl.className).toBe(spacedBefore);
      expect(rootEl.classNameAssignCount).toBe(assignBeforeAbsent);

      // Victory phase
      expect(() =>
        hud.update({ ...exploreVm, phase: 'victory' }, { isPreview: false }),
      ).not.toThrow();
    } finally {
      expect(() => hud.destroy()).not.toThrow();
    }
  });
});

// =============================================================================
// Fix 5 [Audit 553d59b0 #6][P2]: Zero Write -> Sync-Read forced layout in syncPartyAffixPopover
// =============================================================================

describe('R69-B6B Fix 5 [Audit 553d59b0 #6][P2]: Zero Write -> Sync-Read forced layout in update(), applyBattleHudAlpha(), and applyMinimapResize()', () => {
  it('measures party affix anchor BEFORE any DOM writes during battle->explore update(), setBattleHudAlpha(0), and DPR+resize applyMinimapResize()', () => {
    activeDom = installFakeDom({ innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1 });
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const baseExplore = createPreviewViewModelSource('dungeon').getSnapshot();
      const sharedParty = makeThreeAffixParty(baseBattle);
      const battleVm: UiViewModel = { ...baseBattle, phase: 'battle', party: sharedParty };
      const exploreVm: UiViewModel = { ...baseExplore, phase: 'explore', battle: null, party: sharedParty };

      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });

      const partyStrip = activeDom.host.findByClass('nc-party-strip')!;
      const popover = activeDom.host.findByClass('nc-party-affix-popover')!;
      const wraps = activeDom.host.findAllByClass('nc-party-slot-wrap');
      expect(wraps).toHaveLength(3);

      partyStrip.clientWidth = 692;
      wraps[0]!.offsetLeft = 0;
      wraps[1]!.offsetLeft = 234;
      wraps[2]!.offsetLeft = 468;

      // Open party affix popover on slot 2 during battle (docked -> anchorKey = 'docked')
      wraps[2]!.dispatchEvent({ type: 'mouseover' });
      expect(popover.hidden).toBe(false);
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('');

      // Path A: setBattleHudAlpha(0) hides bindingBar (docked -> anchored) -> ALL reads MUST precede first write!
      activeDom.timeline.reset();
      hud.setBattleHudAlpha?.(0);
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('324px');
      const alphaEvents = [...activeDom.timeline.events];
      const alphaFirstWrite = alphaEvents.findIndex((e) => e.kind === 'write');
      const alphaLastRead = alphaEvents.map((e) => e.kind).lastIndexOf('read');
      expect(alphaFirstWrite, 'Expected DOM writes in setBattleHudAlpha(0)').toBeGreaterThanOrEqual(0);
      expect(
        alphaLastRead,
        `Write -> Sync-Read forced reflow in setBattleHudAlpha(0): ${JSON.stringify(alphaEvents)}`,
      ).toBeLessThan(alphaFirstWrite);

      // Restore battle HUD alpha to 1 (re-docks popover with 0 reads)
      hud.setBattleHudAlpha?.(1);
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('');

      // Path B: update() transitions battle -> explore (many DOM writes + anchor docked -> '2@1280')
      //         ALL layout reads MUST strictly precede the first DOM write!
      activeDom.timeline.reset();
      hud.update(exploreVm, { isPreview: false });
      expect(popover.hidden).toBe(false);
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('324px');
      const updateEvents = [...activeDom.timeline.events];
      const updateFirstWrite = updateEvents.findIndex((e) => e.kind === 'write');
      const updateLastRead = updateEvents.map((e) => e.kind).lastIndexOf('read');
      expect(updateFirstWrite, 'Expected DOM writes during battle->explore update()').toBeGreaterThanOrEqual(0);
      expect(
        updateLastRead,
        `Write -> Sync-Read forced reflow in update(): ${JSON.stringify(updateEvents)}`,
      ).toBeLessThan(updateFirstWrite);

      // Steady-frame update while popover stays open -> 0 reads & 0 writes
      activeDom.timeline.reset();
      hud.update(exploreVm, { isPreview: false });
      expect(activeDom.timeline.events).toHaveLength(0);

      // Reverse transition: explore -> battle re-docks popover cleanly with 0 layout reads
      activeDom.timeline.reset();
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('');
      const toBattleReads = activeDom.timeline.events.filter((e) => e.kind === 'read');
      expect(toBattleReads).toHaveLength(0);

      // Return to explore with active synergies so applyMinimapResize exercises BOTH party anchor & synergyStrip overflow
      const synergyExploreVm: UiViewModel = {
        ...exploreVm,
        relicSynergies: [
          {
            tag: 'corrode',
            label: '蚀渊',
            count: 2,
            tier: 1,
            nextThreshold: 3,
            pillLabel: '✦ 蚀渊 2件',
            activeBonusSummary: '破盾增伤 +15%',
            nextBonusSummary: '极鸣 +25%',
            tooltip: '共鸣提示',
          },
        ],
      };
      hud.update(synergyExploreVm, { isPreview: false });
      activeDom.flushRafs();

      // Path C: applyMinimapResize() with DPR change + active synergies -> ALL layout reads MUST strictly precede the first DOM write!
      activeDom.win.devicePixelRatio = 2;
      activeDom.win.innerWidth = 1440;
      partyStrip.clientWidth = 788;
      wraps[2]!.offsetLeft = 532;

      activeDom.timeline.reset();
      activeDom.dispatchWindowResize();
      activeDom.flushRafs();
      // clamp(532, 0, 788 - 368 = 420) = 420px
      expect(readCssVar(partyStrip, '--nc-party-pop-left')).toBe('420px');
      const resizeEvents = [...activeDom.timeline.events];
      const resizeFirstWrite = resizeEvents.findIndex((e) => e.kind === 'write');
      const resizeLastRead = resizeEvents.map((e) => e.kind).lastIndexOf('read');
      expect(resizeFirstWrite, 'Expected DOM writes during DPR resize').toBeGreaterThanOrEqual(0);
      expect(
        resizeLastRead,
        `Write -> Sync-Read forced reflow in applyMinimapResize(): ${JSON.stringify(resizeEvents)}`,
      ).toBeLessThan(resizeFirstWrite);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// Strict CSS & TypeScript Redlines
// =============================================================================

describe('R69-B6B Redlines: CSS & TS invariants across modified files', () => {
  it('enforces zero 100vh, zero pure hex, zero blur/backdrop-filter, >= 12px font floor, balanced braces, max-height cascade order, and zero TS redlines', () => {
    const rawCss = readRepoFile('src/ui/styles.css');
    const css = stripCssComments(rawCss);

    expect(css).not.toMatch(/\b100vh\b/i);
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
    for (const m of css.matchAll(/backdrop-filter\s*:\s*([^;]+)/gi)) {
      expect((m[1] ?? '').trim().toLowerCase()).toBe('none');
    }
    expect(css).not.toMatch(/\bblur\s*\(/i);

    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]!));
    for (const m of css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(m[1]!), `Undefined CSS variable ${m[1]}`).toBe(true);
    }

    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const lastH660 = css.lastIndexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(lastH660).toBeGreaterThan(lastH780);

    const hudSrc = readRepoFile('src/ui/hud.ts');
    expect(hudSrc).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable|\bMath\.random\s*\(/);
    expect(hudSrc).not.toMatch(/\bas\s+any\b|:\s*any\b/);
    expect(findForbiddenTerm(rawCss)).toBeNull();
    expect(findForbiddenTerm(hudSrc)).toBeNull();
  });
});
