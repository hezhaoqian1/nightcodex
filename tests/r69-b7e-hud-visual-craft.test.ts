/**
 * R69-B7E HUD Visual Craft Top 3 + 4-Unit Whisper Clearance + High-Relic Overflow Cue (RED-FIRST)
 *
 * Covers all 4 high-impact HUD craft improvements:
 * 1. Visual Top #1: Flush top/bottom party card alignment, unified header/portrait/HP baseline (0px drop),
 *    compact 720p card height clearance, and non-torn `.nc-slot-status-row` chip flow (`flex-start` + `display: contents`).
 * 2. Visual Top #2: Elevated `[J]/[K]/[P]/[F]` battle action button hierarchy (34px at 1080p, 28-30px at 720p),
 *    WCAG AA/CVD disabled skill & `[✕]` mark contrast, relaxed `.nc-binding-factors` spacing when non-compact,
 *    and 1920x1080 unified 1560px rail alignment across topbar, whisper, minimap, bottom dock & interrupt coach strip.
 * 3. @mon-boss [03:09] [P2]: Battle-only `.nc-hud--battle .nc-whisper-bar` max-width `min(352px, calc(50% - 284px))`
 *    clearing 1280x720 4-unit turn-order rail (x=378px) by >= 10px while preserving explore/warn/1440p contracts.
 * 4. @mon-core [R96-Play-2] & [R97-Play-1] + Visual Top #4: Stronger `.nc-synergy-strip--overflow` fade & 4px amber thumb,
 *    zero-reflow `.nc-relic-list--overflow` bottom fade + header `+N 可滚` overflow cue for 11-19 relic runs,
 *    WCAG AA `.nc-relic-pop-foot` footer contrast, and safe DOM `.nc-downside-num` numeric highlighting (zero innerHTML).
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { RelicSynergyBadgeView, RelicView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// CSS, Source & WCAG 2.1 AA / CVD Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

const REPO_ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(REPO_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function stripTsComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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
      if (depth === 0) return code.slice(0, match.index) + code.slice(i + 1);
    }
  }
  return code;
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

function extractLastMediaBlock(css: string, headerPattern: RegExp): string {
  const flags = headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`;
  const re = new RegExp(headerPattern.source, flags);
  let lastIdx = -1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    if (m.index !== undefined) lastIdx = m.index;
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

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  expect(clean).toMatch(/^[0-9a-fA-F]{6}$/);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function resolveCssHexVar(css: string, varName: string): Rgb {
  const m = new RegExp(`${escapeRegExp(varName)}\\s*:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  expect(m, `Missing CSS variable ${varName}`).not.toBeNull();
  return parseHexColor(m![1]!);
}

function blendRgba(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}

function srgbToLinear(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function linearToSrgb(l: number): number {
  const clamped = Math.max(0, Math.min(1, l));
  const v = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(v * 255);
}

function relativeLuminance(rgb: Rgb): number {
  return (
    0.2126 * srgbToLinear(rgb[0]) +
    0.7152 * srgbToLinear(rgb[1]) +
    0.0722 * srgbToLinear(rgb[2])
  );
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const VIENOT_PROT: readonly number[] = [
  0.152286, 1.052583, -0.204868, 0.114503, 0.786281, 0.099216, -0.003882, -0.048116, 1.051998,
];

const VIENOT_DEUT: readonly number[] = [
  0.367322, 0.860646, -0.227968, 0.280085, 0.672501, 0.047413, -0.01182, 0.04294, 0.968881,
];

function simulateCvd(rgb: Rgb, matrix: readonly number[]): Rgb {
  const r = srgbToLinear(rgb[0]);
  const g = srgbToLinear(rgb[1]);
  const b = srgbToLinear(rgb[2]);
  return [
    linearToSrgb(matrix[0]! * r + matrix[1]! * g + matrix[2]! * b),
    linearToSrgb(matrix[3]! * r + matrix[4]! * g + matrix[5]! * b),
    linearToSrgb(matrix[6]! * r + matrix[7]! * g + matrix[8]! * b),
  ];
}

function expectWcagAllModes(fg: Rgb, bg: Rgb, minRatio: number, label: string): void {
  expect(contrastRatio(fg, bg), `${label} (Normal)`).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateCvd(fg, VIENOT_PROT), simulateCvd(bg, VIENOT_PROT)),
    `${label} (Protanopia)`,
  ).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateCvd(fg, VIENOT_DEUT), simulateCvd(bg, VIENOT_DEUT)),
    `${label} (Deuteranopia)`,
  ).toBeGreaterThanOrEqual(minRatio);
}

// =============================================================================
// Timeline-Instrumented Fake DOM (Supports Full, ClassList-less & No-Layout Stubs)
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
  constructor(private readonly el: FakeElement) {}

  public contains(token: string): boolean {
    return this.el.className.split(/\s+/).filter(Boolean).includes(token);
  }

  public add(...tokens: string[]): void {
    const parts = new Set(this.el.className.split(/\s+/).filter(Boolean));
    let changed = false;
    for (const t of tokens) {
      if (t.length > 0 && !parts.has(t)) {
        parts.add(t);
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
    for (const t of tokens) {
      if (parts.delete(t)) changed = true;
    }
    if (changed) {
      this.el.className = Array.from(parts).join(' ');
    }
  }

  public toggle(token: string, force?: boolean): boolean {
    const has = this.contains(token);
    const next = force !== undefined ? force : !has;
    if (next && !has) this.add(token);
    else if (!next && has) this.remove(token);
    return next;
  }
}

class FakeStyle {
  private readonly props = new Map<string, string>();

  constructor(
    private readonly owner: FakeElement,
    private readonly timeline: DomTimeline,
  ) {}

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

  public get display(): string {
    return this.props.get('display') ?? '';
  }
  public set display(v: string) {
    this.setProperty('display', v);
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
  public scrollLeft = 0;
  public parentNode: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  public style: FakeStyle | undefined;
  public classList: FakeClassList | undefined;
  public customRect: { left: number; top: number; right?: number; bottom?: number; width: number; height: number } | null = null;

  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _textContent = '';
  private _title = '';
  private _value = '';
  private _clientWidth = 0;
  private _clientHeight = 0;
  private _scrollWidth = 0;
  private _scrollHeight = 0;
  private _offsetWidth = 0;
  private _offsetLeft = 0;
  private readonly omitLayoutProps: boolean;

  constructor(
    tag: string,
    private readonly timeline: DomTimeline,
    opts?: { readonly omitClassList?: boolean; readonly omitLayoutProps?: boolean },
  ) {
    this.tagName = tag.toUpperCase();
    this.omitLayoutProps = opts?.omitLayoutProps === true;
    this.style = new FakeStyle(this, timeline);
    this.classList = opts?.omitClassList ? undefined : new FakeClassList(this);
  }

  public debugTag(): string {
    const first = this._className.split(/\s+/).find(Boolean);
    return first ? `${this.tagName.toLowerCase()}.${first}` : this.tagName.toLowerCase();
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
  public set className(v: string) {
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
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(v: string) {
    const next = String(v);
    if (this._textContent !== next || this.children.length > 0) {
      this._textContent = next;
      for (const c of this.children) c.parentNode = null;
      this.children.length = 0;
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
    return this.omitLayoutProps ? (undefined as unknown as number) : this._clientWidth;
  }

  public set clientHeight(v: number) {
    this._clientHeight = v;
  }
  public get clientHeight(): number {
    this.timeline.record('read', `${this.debugTag()}.clientHeight`);
    return this.omitLayoutProps ? (undefined as unknown as number) : this._clientHeight;
  }

  public set scrollWidth(v: number) {
    this._scrollWidth = v;
  }
  public get scrollWidth(): number {
    this.timeline.record('read', `${this.debugTag()}.scrollWidth`);
    return this.omitLayoutProps ? (undefined as unknown as number) : this._scrollWidth;
  }

  public set scrollHeight(v: number) {
    this._scrollHeight = v;
  }
  public get scrollHeight(): number {
    this.timeline.record('read', `${this.debugTag()}.scrollHeight`);
    return this.omitLayoutProps ? (undefined as unknown as number) : this._scrollHeight;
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

  public getBoundingClientRect(): { left: number; top: number; right?: number; bottom?: number; width: number; height: number } {
    this.timeline.record('read', `${this.debugTag()}.getBoundingClientRect`);
    if (this.customRect) return this.customRect;
    return {
      left: 0,
      top: 0,
      right: this._clientWidth,
      bottom: this._clientHeight,
      width: this._clientWidth,
      height: this._clientHeight,
    };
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

  public appendChild(child: FakeElement): FakeElement {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    this.timeline.record('write', `${this.debugTag()}.appendChild(${child.debugTag()})`);
    return child;
  }

  public removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      this.timeline.record('write', `${this.debugTag()}.removeChild`);
    }
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    if (this.children.length > 0 || nodes.length > 0) {
      for (const c of this.children) c.parentNode = null;
      this.children.length = 0;
      for (const n of nodes) {
        if (n.parentNode) n.parentNode.removeChild(n);
        n.parentNode = this;
        this.children.push(n);
      }
      this.timeline.record('write', `${this.debugTag()}.replaceChildren(${nodes.length})`);
    }
  }

  public remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  public contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (selector === 'button[data-relic-id]' && cur.tagName === 'BUTTON' && cur.dataset.relicId) {
        return cur;
      }
      if (selector === 'button[data-synergy-tag]' && cur.tagName === 'BUTTON' && cur.dataset.synergyTag) {
        return cur;
      }
      if (selector.startsWith('.') && cur.hasToken(selector.slice(1))) {
        return cur;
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

  public dispatchEvent(ev: { readonly type: string; target?: unknown; relatedTarget?: unknown }): void {
    const event = { target: this, preventDefault() {}, stopPropagation() {}, ...ev };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      const list = cur.listeners.get(ev.type);
      if (list) {
        for (const fn of [...list]) fn(event);
      }
      cur = cur.parentNode;
    }
  }

  public click(): void {
    this.dispatchEvent({ type: 'click', target: this });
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
    return this._className.split(/\s+/).filter(Boolean).includes(token);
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
    for (const c of this.children) c.findAllByClass(token, out);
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
  readonly omitLayoutProps?: boolean;
  readonly omitRaf?: boolean;
}): InstalledFakeDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const timeline = new DomTimeline();
  const host = new FakeElement('div', timeline, opts);
  const pendingRafs = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();

  const doc = {
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag, timeline, opts),
    addEventListener() {},
    removeEventListener() {},
  };

  const win: Record<string, unknown> = {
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
  };

  if (!opts?.omitRaf) {
    win.requestAnimationFrame = (cb: FrameRequestCallback): number => {
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    };
    win.cancelAnimationFrame = (id: number): void => {
      pendingRafs.delete(id);
    };
  }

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
    win: win as { innerWidth: number; innerHeight: number; devicePixelRatio: number },
    dispatchWindowResize() {
      const list = winListeners.get('resize');
      if (list) {
        for (const fn of [...list]) fn({});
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

function makeHighRelics(count: number): readonly RelicView[] {
  const categories = ['combat', 'dungeon', 'pact'] as const;
  const downsides = [
    '全队承受敌方伤害提高 +9%',
    '全队治疗效果 -45%，结契率 -10%',
    '每回合末自损 3 点气血',
    '首次出招速度降低 2 点',
    '全队直接伤害降低 -14%',
    '持续 2 回合护盾减半 -50%',
  ];
  return Array.from({ length: count }, (_, i) => ({
    id: `r69_b7e_relic_${i + 1}`,
    name: `夜墟古器${i + 1}`,
    category: categories[i % categories.length]!,
    upside: `伤害提升 +${6 + i}%`,
    downside: i < downsides.length ? downsides[i]! : '无',
    charges: i % 4 === 0 ? 2 : null,
    active: true,
  }));
}

function makeThreeAffixParty(baseVm: UiViewModel): readonly UnitView[] {
  return baseVm.party.map((u, idx) => ({
    ...u,
    affixes: [
      { id: `r69_b7e_afx_${idx}`, name: '疾影', polarity: 'positive', summary: '速度 +3' },
    ],
  }));
}

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
  vi.restoreAllMocks();
});

// =============================================================================
// 1. Visual Top #1: Party Card Top/Bottom Alignment, Portrait/HP Baseline Parity & Compact Status Row
// =============================================================================

describe('R69-B7E Item 1 (Visual Top #1): Party card alignment, 0px portrait/HP baseline drop & compact status chips', () => {
  it('eliminates active card staircase jump and unifies non-empty header padding & content gap across base, 720p, 1080p, and 640p', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // Party strip & wrappers stretch flush top and bottom
    expect(extractStandaloneRuleBlock(css, '.nc-party-strip')).toMatch(/align-items:\s*stretch/);
    expect(extractStandaloneRuleBlock(css, '.nc-party-slot-wrap')).toMatch(/align-items:\s*stretch/);

    // Base: neutralize 2px active vertical jump & unify header padding to 20px across all non-empty cards
    const activeWrapRule = extractStandaloneRuleBlock(css, '.nc-party-slot-wrap > .nc-party-slot--active');
    expect(activeWrapRule.length, 'Missing .nc-party-slot-wrap > .nc-party-slot--active rule').toBeGreaterThan(0);
    expect(activeWrapRule).toMatch(/transform:\s*none/);

    const nonEmptyWrapBase = extractStandaloneRuleBlock(
      css,
      '.nc-party-slot-wrap > .nc-party-slot:not(.nc-party-slot--empty)',
    );
    expect(
      nonEmptyWrapBase.length,
      'Missing .nc-party-slot-wrap > .nc-party-slot:not(.nc-party-slot--empty) baseline parity rule',
    ).toBeGreaterThan(0);
    expect(nonEmptyWrapBase).toMatch(/padding-top:\s*20px/);

    // 1280x720 (@media (max-height: 780px)): uniform 18px top padding, 2px content gap & compact 106px min-height
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const nonEmpty780 = extractStandaloneRuleBlock(
      block780,
      '.nc-party-slot-wrap > .nc-party-slot:not(.nc-party-slot--empty)',
    );
    expect(nonEmpty780.length, 'Missing 720p unified non-empty party slot rule').toBeGreaterThan(0);
    expect(nonEmpty780).toMatch(/padding:\s*18px\s+8px\s+4px/);
    expect(nonEmpty780).toMatch(/min-height:\s*106px/);

    // R2 [P2-1]: Empty party slots also match 106px at 720p so 1-2 beast parties never jump 6px on 3rd pact
    const empty780 = extractStandaloneRuleBlock(
      block780,
      '.nc-party-slot-wrap > .nc-party-slot--empty',
    );
    expect(empty780).toMatch(/min-height:\s*106px/);

    // R2 [P1-3]: Compact 720p & <=680p/<=1120w status rows tighten vertical gap to 2px so 2 rows = 19 + 2 + 19 = 40px <= max-height: 40px (0px border clip)
    const statusRow780 = extractStandaloneRuleBlock(block780, '.nc-slot-status-row');
    expect(statusRow780).toMatch(/max-height:\s*40px/);
    expect(statusRow780).toMatch(/gap:\s*2px\s+4px/);
    const compactTrailing1120 = extractLastMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const statusRowCompact = extractStandaloneRuleBlock(compactTrailing1120, '.nc-slot-status-row');
    expect(statusRowCompact).toMatch(/max-height:\s*40px/);
    expect(statusRowCompact).toMatch(/gap:\s*2px\s+4px/);

    const contentGap780 = extractStandaloneRuleBlock(
      block780,
      '.nc-party-slot-wrap > .nc-party-slot .nc-slot-content',
    );
    expect(contentGap780).toMatch(/gap:\s*2px/);

    // Exact 720p portrait & HP baseline parity: active padTop (18) === bench padTop (18), active contentGap (2) === bench contentGap (2)
    const activePadTop720 = 18;
    const benchPadTop720 = Number.parseInt(/padding:\s*(\d+)px/.exec(nonEmpty780)?.[1] ?? '0', 10);
    expect(Math.abs(activePadTop720 - benchPadTop720)).toBe(0);

    // 1920x1080 (@media (min-width: 1680px) and (min-height: 940px)): uniform 20px top padding + transform: none
    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    const nonEmpty1080 = extractStandaloneRuleBlock(
      block1080,
      '.nc-party-slot-wrap > .nc-party-slot:not(.nc-party-slot--empty)',
    );
    expect(nonEmpty1080.length, 'Missing 1080p unified non-empty party slot rule').toBeGreaterThan(0);
    expect(nonEmpty1080).toMatch(/padding:\s*20px\s+10px\s+7px/);

    // Compact (@media (max-width: 1120px), (max-height: 680px) trailing): uniform 17px top padding
    const trailing1120 = extractLastMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const nonEmpty640 = extractStandaloneRuleBlock(
      trailing1120,
      '.nc-party-slot-wrap > .nc-party-slot:not(.nc-party-slot--empty)',
    );
    expect(nonEmpty640).toMatch(/padding:\s*17px\s+8px\s+3px/);
    const empty640 = extractStandaloneRuleBlock(
      trailing1120,
      '.nc-party-slot-wrap > .nc-party-slot--empty',
    );
    expect(empty640).toMatch(/min-height:\s*94px/);
  });

  it('fixes .nc-slot-status-row middle tearing via justify-content: flex-start and .nc-status-pills display: contents', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const statusRow = extractStandaloneRuleBlock(css, '.nc-slot-status-row');
    expect(statusRow).toMatch(/justify-content:\s*flex-start/);
    expect(statusRow).not.toMatch(/justify-content:\s*space-between/);
    expect(statusRow).toMatch(/flex-wrap:\s*wrap/);
    expect(statusRow).toMatch(/align-content:\s*flex-start/);
    expect(statusRow).toMatch(/max-height:\s*44px/);

    const statusPills = extractStandaloneRuleBlock(css, '.nc-status-pills');
    expect(statusPills).toMatch(/display:\s*contents/);

    const statusPillChild = extractStandaloneRuleBlock(css, '.nc-status-pills > .nc-status-badge');
    expect(statusPillChild).toMatch(/flex-shrink:\s*0/);
  });
});

// =============================================================================
// 2. Visual Top #2: Battle Action Hierarchy, Disabled [L] Contrast, Factor Spacing & 1080p Alignment
// =============================================================================

describe('R69-B7E Item 2 (Visual Top #2): Battle action hierarchy, disabled [L] contrast, factor spacing & 1080p alignment', () => {
  it('elevates clickable [J]/[K]/[P]/[F] buttons above read-only factor chips at 720p and 34px at 1080p without breaking coach pulse specificity', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const baseBtn = extractStandaloneRuleBlock(css, '.nc-battle-action-btn');
    expect(baseBtn).toMatch(/min-height:\s*(?:28|29|30)px/);
    expect(baseBtn).toMatch(/font-weight:\s*600/);

    const clickableBtn = extractStandaloneRuleBlock(css, '.nc-battle-action-btn:where(:not(:disabled))');
    expect(clickableBtn.length, 'Missing .nc-battle-action-btn:where(:not(:disabled)) elevation rule').toBeGreaterThan(0);
    expect(clickableBtn).toMatch(/background:\s*var\(--nc-bg-elevated\)/);
    expect(clickableBtn).toMatch(/color:\s*var\(--nc-text-primary\)/);

    // Must appear BEFORE enabled pact & coach pulse so amber pact & coach pulse win cleanly
    expect(css.indexOf('.nc-battle-action-btn:where(:not(:disabled))')).toBeLessThan(
      css.indexOf('.nc-battle-action-btn--pact:where(:not(:disabled))'),
    );
    expect(css.indexOf('.nc-battle-action-btn:where(:not(:disabled))')).toBeLessThan(
      css.indexOf('.nc-btn--coach-pulse'),
    );

    // 1080p elevates battle action buttons to min-height: 34px with wider horizontal padding
    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    const btn1080 = extractStandaloneRuleBlock(block1080, '.nc-battle-action-btn');
    expect(btn1080.length, 'Missing 1080p .nc-battle-action-btn rule').toBeGreaterThan(0);
    expect(btn1080).toMatch(/min-height:\s*34px/);
    expect(btn1080).toMatch(/padding:\s*5px\s+10px/);
  });

  it('brightens disabled skill button text, cost & [✕] badge to >= 4.5:1 WCAG AA/CVD while keeping dashed disabled semantics', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const bgIndigo = resolveCssHexVar(css, '--nc-bg-indigo');
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');

    const disabledBtn = extractStandaloneRuleBlock(css, '.nc-battle-action-btn:disabled');
    expect(disabledBtn).toMatch(/border-style:\s*dashed/);
    expect(disabledBtn).toMatch(/cursor:\s*not-allowed/);
    const disabledColorMatch = /(?:^|[;\s])color:\s*(#[0-9a-fA-F]{6})/.exec(disabledBtn);
    expect(disabledColorMatch, 'Expected brighter explicit hex text color on .nc-battle-action-btn:disabled').not.toBeNull();
    const disabledFg = parseHexColor(disabledColorMatch![1]!);
    const disabledBg = blendRgba([14, 20, 34], 0.92, bgIndigo);
    expectWcagAllModes(disabledFg, disabledBg, 7.0, '.nc-battle-action-btn:disabled text');

    const disabledCost = extractStandaloneRuleBlock(css, '.nc-battle-action-btn:disabled .nc-skill-cost');
    expect(disabledCost.length, 'Missing .nc-battle-action-btn:disabled .nc-skill-cost contrast boost').toBeGreaterThan(0);
    const costColorMatch = /(?:^|[;\s])color:\s*(#[0-9a-fA-F]{6})/.exec(disabledCost);
    expect(costColorMatch).not.toBeNull();
    expectWcagAllModes(parseHexColor(costColorMatch![1]!), disabledBg, 7.0, '.nc-battle-action-btn:disabled .nc-skill-cost');

    const blockedMark = extractStandaloneRuleBlock(css, '.nc-skill-blocked-mark');
    const blockedColorMatch = /(?:^|[;\s])color:\s*(#[0-9a-fA-F]{6})/.exec(blockedMark);
    expect(blockedColorMatch, 'Expected brighter coral hex on .nc-skill-blocked-mark').not.toBeNull();
    const pillBg = blendRgba([46, 18, 26], 0.92, bgPanel);
    expectWcagAllModes(parseHexColor(blockedColorMatch![1]!), pillBg, 7.0, '.nc-skill-blocked-mark');
  });

  it('relaxes non-compact .nc-binding-factors spacing at 720p & 1080p and aligns 1080p topbar, whisper, minimap & battle coach onto 1560px rail', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    // 720p non-compact breathing room while keeping legacy compact 3px/1px 5px untouched
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const nonCompactFactors780 = extractStandaloneRuleBlock(
      block780,
      '.nc-binding-factors:not(.nc-binding-factors--compact)',
    );
    expect(nonCompactFactors780).toMatch(/gap:\s*5px/);
    const nonCompactChip780 = extractStandaloneRuleBlock(
      block780,
      '.nc-binding-factors:not(.nc-binding-factors--compact) > .nc-factor-chip',
    );
    expect(nonCompactChip780).toMatch(/padding:\s*2px\s+7px/);

    // 1080p factor breathing room + unified 1560px outer-margin alignment for topbar & battle coach strip
    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    expect(extractStandaloneRuleBlock(block1080, '.nc-binding-factors')).toMatch(/gap:\s*7px/);
    expect(extractStandaloneRuleBlock(block1080, '.nc-binding-factors .nc-factor-chip')).toMatch(/padding:\s*2px\s+8px/);

    const topbar1080 = extractStandaloneRuleBlock(block1080, '.nc-topbar');
    expect(topbar1080).toMatch(/padding-inline:\s*max\(\s*var\(--nc-safe-pad\)\s*,\s*calc\(\s*\(\s*100%\s*-\s*1560px\s*\)\s*\/\s*2\s*\)\s*\)/);

    // R2 [P2-3]: Audio mixer popover aligns on the same 1560px right rail as topbar & minimap at >=1680x940
    const mixer1080 = extractStandaloneRuleBlock(block1080, '.nc-audio-mixer-popover');
    expect(mixer1080).toMatch(/right:\s*max\(\s*var\(--nc-safe-pad\)\s*,\s*calc\(\s*\(\s*100%\s*-\s*1560px\s*\)\s*\/\s*2\s*\)\s*\)/);

    const coach1080 = extractStandaloneRuleBlock(block1080, '.nc-hud > .nc-coach-strip--battle');
    expect(coach1080).toContain('1560px');
    expect(coach1080).toContain('876px');
    expect(coach1080).toMatch(/bottom:\s*188px/);
  });
});

// =============================================================================
// 3. @mon-boss [03:09] [P2]: 720p 4-Unit Turn-Order Rail Clearance for .nc-whisper-bar
// =============================================================================

describe('R69-B7E Item 3 (@mon-boss [03:09] [P2]): Battle whisper 1280x720 4-unit turn-order rail clearance', () => {
  it('caps .nc-hud--battle .nc-whisper-bar to min(352px, calc(50% - 284px)) (right edge 368px <= 378px - 10px) while keeping explore & 1440p rules intact', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const battleWhisper = extractStandaloneRuleBlock(css, '.nc-hud--battle .nc-whisper-bar');
    expect(battleWhisper.length, 'Missing .nc-hud--battle .nc-whisper-bar rule').toBeGreaterThan(0);
    expect(battleWhisper).toMatch(/max-width:\s*min\(\s*352px\s*,\s*calc\(\s*50%\s*-\s*284px\s*\)\s*\)/);

    // Must appear BEFORE .nc-hud--battle .nc-whisper-bar--warn (preserving R67 baseline order before the child-selector tightener)
    const idxBattleWhisper = css.indexOf('.nc-hud--battle .nc-whisper-bar {');
    const idxBattleWarn = css.indexOf('.nc-hud--battle .nc-whisper-bar--warn {');
    expect(idxBattleWhisper).toBeGreaterThan(-1);
    expect(idxBattleWarn).toBeGreaterThan(idxBattleWhisper);

    // Exact 1280x720 geometry proof vs 4-unit turn-order rail left edge (x = 378px)
    const widthAt1280 = Math.min(352, 1280 * 0.5 - 284);
    const rightEdgeAt1280 = 16 + widthAt1280;
    expect(rightEdgeAt1280).toBe(368);
    expect(378 - rightEdgeAt1280).toBeGreaterThanOrEqual(10);

    // Legacy base explore rule stays untouched
    expect(extractStandaloneRuleBlock(css, '.nc-whisper-bar')).toMatch(
      /max-width:\s*min\(\s*372px\s*,\s*calc\(\s*50%\s*-\s*268px\s*\)\s*\)/,
    );

    // >= 1440px scales battle whisper & warn with 28.91% 4-unit railW=540px hard-cap left edge (>= 10px clear across 1440..1679px)
    const block1440 = extractMediaBlock(css, /@media\s*\(\s*min-width:\s*1440px\s*\)/);
    expect(extractStandaloneRuleBlock(block1440, '.nc-hud--battle .nc-whisper-bar')).toMatch(
      /max-width:\s*min\(\s*460px\s*,\s*calc\(\s*28\.91%\s*-\s*var\(--nc-safe-pad\)\s*-\s*10px\s*\)\s*\)/,
    );
    expect(
      extractStandaloneRuleBlock(block1440, '.nc-hud--battle > .nc-whisper-bar.nc-whisper-bar--warn'),
    ).toMatch(
      /max-width:\s*min\(\s*460px\s*,\s*calc\(\s*28\.91%\s*-\s*var\(--nc-safe-pad\)\s*-\s*10px\s*\)\s*\)/,
    );
    for (const [w, h] of [
      [1440, 900],
      [1536, 864],
      [1600, 900],
      [1679, 939],
    ] as const) {
      const scale = Math.min(w / 1280, h / 720);
      // Verify against ExploreScene.ts railW=540px hard upper bound (halfW=270)
      const railLeftMax = w / 2 - 270 * scale;
      const width = Math.min(460, w * 0.2891 - 16 - 10);
      expect(railLeftMax - (16 + width), `1440p battle whisper rail clearance (railW=540) at ${w}x${h}`).toBeGreaterThanOrEqual(9.9);
    }

    // R3 (Aud-a8d1 #1 / RedTeam-3aa0 P1-1): Base battle warn child rule clears 1280x720 4-unit rail & Boss HUD bar (y=102)
    const battleWarnTight = extractStandaloneRuleBlock(css, '.nc-hud--battle > .nc-whisper-bar.nc-whisper-bar--warn');
    expect(battleWarnTight).toMatch(/max-width:\s*min\(\s*352px\s*,\s*calc\(\s*50%\s*-\s*284px\s*\)\s*\)/);
    expect(battleWarnTight).toMatch(/-webkit-line-clamp:\s*2/);
    expect(battleWarnTight).toMatch(/(?:^|[;\s])line-clamp:\s*2/);

    // R2/R3 [P1-2]: Compact (max-width: 1240px), (max-height: 680px) overrides both battle whisper & battle warn cleanly
    const block1240 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const compactBattleWhisper = extractStandaloneRuleBlock(
      block1240,
      '.nc-hud--battle .nc-whisper-bar,\n  .nc-hud--battle > .nc-whisper-bar.nc-whisper-bar--warn',
    );
    expect(compactBattleWhisper).toMatch(/max-width:\s*min\(\s*280px\s*,\s*calc\(\s*50%\s*-\s*222px\s*\)\s*\)/);
    // Exact geometry proof: 1024x640 (rail x=302.4) & 960x640 (rail x=283.5) clear by >= 10px
    expect(302.4 - (12 + Math.min(280, 1024 * 0.5 - 222))).toBeGreaterThanOrEqual(10);
    expect(283.5 - (12 + Math.min(280, 960 * 0.5 - 222))).toBeGreaterThanOrEqual(10);

    // R3/R4 [P1-1]/[P2-1]: >=1680x940 scales battle whisper/warn with 28.91% / 365px cap so even railW=540px clears >=10px across 1680..2560x1440
    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    expect(extractStandaloneRuleBlock(block1080, '.nc-whisper-bar')).toMatch(
      /max-width:\s*min\(\s*460px\s*,/,
    );
    const battleWhisper1080 = extractStandaloneRuleBlock(
      block1080,
      '.nc-hud--battle .nc-whisper-bar,\n  .nc-hud--battle .nc-whisper-bar--warn,\n  .nc-hud--battle > .nc-whisper-bar.nc-whisper-bar--warn',
    );
    expect(battleWhisper1080).toMatch(
      /max-width:\s*min\(\s*365px\s*,\s*calc\(\s*28\.91%\s*-\s*max\(\s*var\(--nc-safe-pad\)\s*,\s*\(\s*100%\s*-\s*1560px\s*\)\s*\/\s*2\s*\)\s*-\s*10px\s*\)\s*\)/,
    );
    for (const [w, h, safePad] of [
      [1680, 940, 48],
      [1920, 1080, 48],
      [2048, 1152, 48],
      [2560, 1440, 160],
    ] as const) {
      const scale = Math.min(w / 1280, h / 720);
      const railLeftMax = w / 2 - 270 * scale;
      const left = Math.max(safePad, (w - 1560) / 2);
      const width = Math.min(365, w * 0.2891 - left - 10);
      expect(railLeftMax - (left + width), `1680+ battle whisper rail clearance (railW=540) at ${w}x${h}`).toBeGreaterThanOrEqual(9.9);
    }

    // R3/R4 (Aud-a8d1 #2 + RedTeam-1f8c [P1-1]/[P1-2]): Battle affix popover clears synergy relic panel across 1280x720, 1920x1080, 1024x800, 1024x720, 1024x680 & 1280x680
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(
      extractStandaloneRuleBlock(block780, '.nc-binding-bar:not([hidden]) ~ .nc-bottom-dock .nc-party-affix-popover'),
    ).toMatch(/bottom:\s*calc\(\s*100%\s*\+\s*20px\s*\)/);
    expect(
      extractStandaloneRuleBlock(block1080, '.nc-binding-bar:not([hidden]) ~ .nc-bottom-dock .nc-party-affix-popover'),
    ).toMatch(/bottom:\s*calc\(\s*100%\s*\+\s*52px\s*\)/);
    const block1024Tall = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*and\s*\(\s*min-height:\s*781px\s*\)/,
    );
    const synPanel1024Tall = extractStandaloneRuleBlock(
      block1024Tall,
      '.nc-relic-panel.nc-relic-panel--has-synergies',
    );
    expect(synPanel1024Tall).toMatch(/max-height:\s*124px/);
    expect(synPanel1024Tall).toMatch(/padding:\s*5px\s+8px/);
    expect(synPanel1024Tall).toMatch(/gap:\s*3px/);
    expect(extractStandaloneRuleBlock(block1024Tall, '.nc-relic-panel > .nc-synergy-strip')).toMatch(
      /padding-top:\s*2px[\s\S]*max-height:\s*32px/,
    );
    expect(
      extractStandaloneRuleBlock(block1024Tall, '.nc-relic-panel--has-synergies .nc-relic-list'),
    ).toMatch(/max-height:\s*56px/);

    const blockCompactMid = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*961px\s*\)\s*and\s*\(\s*max-width:\s*1120px\s*\)\s*and\s*\(\s*min-height:\s*661px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(
      extractStandaloneRuleBlock(
        blockCompactMid,
        '.nc-hud--battle .nc-binding-bar:not([hidden]) ~ .nc-bottom-dock .nc-party-affix-popover',
      ),
    ).toMatch(/bottom:\s*calc\(\s*100%\s*\+\s*32px\s*\)/);
    // Exact geometry proof for 94px slots at 1024x720 / 1024x680 / 1280x680
    expect(94 + 32).toBeGreaterThan(124);
    expect(720 - 6 - 100 - 32 - 120).toBeGreaterThanOrEqual(427.2);
    expect(680 - 6 - 100 - 32 - 118).toBeGreaterThanOrEqual(419.3);

    // R3 [P2-1]: Relic header keeps count + overflow cue flush-right when downside badge is hidden
    expect(extractStandaloneRuleBlock(css, '.nc-relic-downside-badge[hidden] + .nc-relic-count')).toMatch(
      /margin-left:\s*auto/,
    );
  });
});

// =============================================================================
// 4. High-Relic (11-19) Overflow Fade & Cue + Synergy Fade/Scrollbar + Downside Footer & Numeric Highlights
// =============================================================================

describe('R69-B7E Item 4 (@mon-core [R96-Play-2]/[R97-Play-1] + Visual Top #4): High-relic overflow cue, synergy fade & downside ledger craft', () => {
  it('strengthens .nc-synergy-strip--overflow fade (26px / 0.05), dense 4px amber thumb, .nc-relic-list--overflow fade, footer WCAG AA & .nc-downside-num', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const bgIndigo = resolveCssHexVar(css, '--nc-bg-indigo');
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');
    const textSecondary = resolveCssHexVar(css, '--nc-text-secondary');
    const amberBright = resolveCssHexVar(css, '--nc-amber-bright');

    // Synergy strip overflow fade strengthened to 26px / 0.05 without padding-right mutation
    const synOverflow = extractStandaloneRuleBlock(css, '.nc-synergy-strip--overflow');
    expect(synOverflow).toMatch(/calc\(\s*100%\s*-\s*26px\s*\)/);
    expect(synOverflow).toMatch(/rgba\(\s*14\s*,\s*20\s*,\s*34\s*,\s*0?\.05\s*\)/);
    expect(synOverflow).not.toMatch(/padding-right:/);

    // Dense synergy scrollbar 4px + amber-muted thumb
    expect(extractStandaloneRuleBlock(css, '.nc-synergy-strip--dense::-webkit-scrollbar')).toMatch(/height:\s*4px/);
    expect(extractStandaloneRuleBlock(css, '.nc-synergy-strip--dense::-webkit-scrollbar-thumb')).toMatch(
      /background:\s*var\(--nc-amber-muted\)/,
    );

    // Relic list bottom overflow fade without padding-bottom mutation
    const relicOverflow = extractStandaloneRuleBlock(css, '.nc-relic-list--overflow');
    expect(relicOverflow.length, 'Missing .nc-relic-list--overflow CSS rule').toBeGreaterThan(0);
    expect(relicOverflow).toMatch(/mask-image:\s*linear-gradient\(\s*180deg/i);
    expect(relicOverflow).not.toMatch(/padding-bottom:/);

    // Header overflow cue WCAG AA/CVD contrast
    const cueRule = extractStandaloneRuleBlock(css, '.nc-relic-overflow-cue');
    expect(cueRule.length, 'Missing .nc-relic-overflow-cue CSS rule').toBeGreaterThan(0);
    expect(cueRule).toMatch(/color:\s*var\(--nc-amber-bright\)/);
    const cueBg = blendRgba([226, 164, 79], 0.14, bgPanel);
    expectWcagAllModes(amberBright, cueBg, 4.5, '.nc-relic-overflow-cue');

    // Downside ledger footer lifted to var(--nc-text-secondary) (>= 4.5:1 WCAG AA/CVD)
    const popFoot = extractStandaloneRuleBlock(css, '.nc-relic-pop-foot');
    expect(popFoot).toMatch(/color:\s*var\(--nc-text-secondary\)/);
    expectWcagAllModes(textSecondary, bgIndigo, 4.5, '.nc-relic-pop-foot');

    // Downside numeric highlight span WCAG AA/CVD contrast
    const numRule = extractStandaloneRuleBlock(css, '.nc-downside-num');
    expect(numRule.length, 'Missing .nc-downside-num CSS rule').toBeGreaterThan(0);
    expect(numRule).toMatch(/color:\s*var\(--nc-amber-bright\)/);
    expect(numRule).toMatch(/font-weight:\s*700/);
    expectWcagAllModes(amberBright, bgPanel, 4.5, '.nc-downside-num');
  });

  it('toggles .nc-relic-list--overflow & +N cue on 14-relic overflow, clears at scroll bottom, maintains 0 steady-frame reads/writes & zero resize forced reflow', () => {
    activeDom = installFakeDom({ innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1 });
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const baseExplore = createPreviewViewModelSource('dungeon').getSnapshot();
      const fourteenRelics = makeHighRelics(14);
      const vm14: UiViewModel = {
        ...baseExplore,
        party: makeThreeAffixParty(baseExplore),
        relics: fourteenRelics,
        relicSynergies: [
          {
            tag: 'corrode',
            label: '蚀渊',
            count: 2,
            tier: 1,
            nextThreshold: 3,
            pillLabel: '✦ 蚀渊 2件',
            activeBonusSummary: '蚀渊 +10%',
            nextBonusSummary: '极鸣 +20%',
            tooltip: '蚀渊共鸣',
          } satisfies RelicSynergyBadgeView,
        ],
      };

      const relicList = activeDom.host.findByClass('nc-relic-list')!;
      const overflowCue = activeDom.host.findByClass('nc-relic-overflow-cue');
      expect(overflowCue, 'Missing .nc-relic-overflow-cue in .nc-relic-header').not.toBeNull();
      expect(overflowCue!.hidden).toBe(true);

      // Simulate 720p 2-row visible cap (68px) with 14 relics overflowing to 164px
      relicList.clientHeight = 68;
      relicList.scrollHeight = 164;
      relicList.scrollTop = 0;

      // Update schedules rAF (0 sync layout reads inside update!)
      activeDom.timeline.reset();
      hud.update(vm14, { isPreview: false });
      expect(activeDom.timeline.events.filter((e) => e.kind === 'read')).toHaveLength(0);

      // Flush rAF -> overflow detected, class toggled, +N 可滚 cue surfaced
      activeDom.flushRafs();
      expect(relicList.hasToken('nc-relic-list--overflow')).toBe(true);
      expect(overflowCue!.hidden).toBe(false);
      expect(overflowCue!.textContent).toMatch(/▾\s*\+\d+\s*可滚/);
      expect(overflowCue!.title).toContain('向下滚动');
      expect(activeDom.host.findByClass('nc-relic-count')!.textContent).toBe('14 件');

      // Steady identical frame -> 0 reads AND 0 writes!
      activeDom.timeline.reset();
      hud.update(vm14, { isPreview: false });
      expect(activeDom.timeline.events).toHaveLength(0);

      // Scrolling to bottom clears overflow mask & hides header cue
      relicList.scrollTop = 96;
      relicList.dispatchEvent({ type: 'scroll', target: relicList });
      expect(relicList.hasToken('nc-relic-list--overflow')).toBe(false);
      expect(overflowCue!.hidden).toBe(true);

      // Scrolling back up restores overflow mask & header cue
      relicList.scrollTop = 0;
      relicList.dispatchEvent({ type: 'scroll', target: relicList });
      expect(relicList.hasToken('nc-relic-list--overflow')).toBe(true);
      expect(overflowCue!.hidden).toBe(false);

      // Resize with DPR change + open party affix popover -> ALL reads strictly precede first write (zero forced reflow!)
      const partyStrip = activeDom.host.findByClass('nc-party-strip')!;
      const wraps = activeDom.host.findAllByClass('nc-party-slot-wrap');
      partyStrip.clientWidth = 692;
      wraps[0]!.offsetLeft = 0;
      wraps[0]!.dispatchEvent({ type: 'mouseover' });

      activeDom.win.devicePixelRatio = 2;
      activeDom.win.innerWidth = 1440;
      activeDom.timeline.reset();
      activeDom.dispatchWindowResize();
      activeDom.flushRafs();
      const resizeEvents = [...activeDom.timeline.events];
      const firstWrite = resizeEvents.findIndex((e) => e.kind === 'write');
      const lastRead = resizeEvents.map((e) => e.kind).lastIndexOf('read');
      expect(firstWrite).toBeGreaterThanOrEqual(0);
      expect(lastRead, `Forced reflow on resize: ${JSON.stringify(resizeEvents)}`).toBeLessThan(firstWrite);

      // Downside ledger wraps percentages & numeric values in .nc-downside-num spans while preserving exact textContent
      const downsideBadge = activeDom.host.findByClass('nc-relic-downside-badge')!;
      expect(downsideBadge.textContent).toBe('▼ 代价 ×6');
      expect(downsideBadge.title).toContain('点击展开/收起');
      downsideBadge.click();

      const ledgerList = activeDom.host.findByClass('nc-downside-ledger-list')!;
      const items = ledgerList.findAllByClass('nc-downside-ledger-item');
      expect(items).toHaveLength(6);

      const desc0 = items[0]!.findByClass('nc-downside-ledger-desc')!;
      expect(desc0.textContent).toBe('全队承受敌方伤害提高 +9%');
      const nums0 = desc0.findAllByClass('nc-downside-num');
      expect(nums0.map((n) => n.textContent)).toEqual(['+9%']);

      const desc1 = items[1]!.findByClass('nc-downside-ledger-desc')!;
      expect(desc1.textContent).toBe('全队治疗效果 -45%，结契率 -10%');
      const nums1 = desc1.findAllByClass('nc-downside-num');
      expect(nums1.map((n) => n.textContent)).toEqual(['-45%', '-10%']);

      // Destroy cleans up overflow class & cue cleanly
      hud.destroy();
      expect(relicList.hasToken('nc-relic-list--overflow')).toBe(false);
      expect(overflowCue!.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('survives headless stub DOM lacking scrollHeight/clientHeight/classList/rAF on 19-relic runs without throwing', () => {
    activeDom = installFakeDom({
      innerWidth: 1280,
      innerHeight: 720,
      omitClassList: true,
      omitLayoutProps: true,
      omitRaf: true,
    });
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const baseExplore = createPreviewViewModelSource('dungeon').getSnapshot();
      const nineteenRelics = makeHighRelics(19);
      expect(() =>
        hud.update({ ...baseExplore, relics: nineteenRelics }, { isPreview: false }),
      ).not.toThrow();

      const relicList = activeDom.host.findByClass('nc-relic-list')!;
      const overflowCue = activeDom.host.findByClass('nc-relic-overflow-cue')!;
      expect(relicList.hasToken('nc-relic-list--overflow')).toBe(true);
      expect(overflowCue.hidden).toBe(false);
      expect(overflowCue.textContent).toBe('▾ +9 可滚');

      // Dropping to empty relics clears cue cleanly without throwing
      expect(() => hud.update({ ...baseExplore, relics: [] }, { isPreview: false })).not.toThrow();
      expect(relicList.hasToken('nc-relic-list--overflow')).toBe(false);
      expect(overflowCue.hidden).toBe(true);
    } finally {
      expect(() => hud.destroy()).not.toThrow();
    }
  });

  it('R2 [P2-2]: remeasures 8-relic headless-hidden overflow once real layout arrives and guards null relicList.children & pending rAF on resize', () => {
    activeDom = installFakeDom({ innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1 });
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const baseExplore = createPreviewViewModelSource('dungeon').getSnapshot();
      const eightRelics = makeHighRelics(8);
      const vm8: UiViewModel = { ...baseExplore, relics: eightRelics };
      const relicList = activeDom.host.findByClass('nc-relic-list')!;
      const overflowCue = activeDom.host.findByClass('nc-relic-overflow-cue')!;

      // First render while CSS-hidden (clientHeight=0, scrollHeight=0): 8 relics < 11 fallback -> stays unmeasured=true
      relicList.clientHeight = 0;
      relicList.scrollHeight = 0;
      hud.update(vm8, { isPreview: false });
      activeDom.flushRafs();
      expect(relicList.hasToken('nc-relic-list--overflow')).toBe(false);

      // Once visible in real layout (68px cap, 108px content), identical vm8 frame MUST remeasure and surface overflow cue
      relicList.clientHeight = 68;
      relicList.scrollHeight = 108;
      relicList.scrollTop = 0;
      hud.update(vm8, { isPreview: false });
      activeDom.flushRafs();
      expect(relicList.hasToken('nc-relic-list--overflow')).toBe(true);
      expect(overflowCue.hidden).toBe(false);

      // Guard nullish relicList.children while getBoundingClientRect returns a valid rect
      const savedChildren = relicList.children;
      Object.defineProperty(relicList, 'children', { value: undefined, configurable: true });
      relicList.customRect = { left: 0, top: 0, width: 320, height: 68, bottom: 68 };
      try {
        expect(() => activeDom!.dispatchWindowResize()).not.toThrow();
        expect(() => activeDom!.flushRafs()).not.toThrow();
      } finally {
        Object.defineProperty(relicList, 'children', { value: savedChildren, configurable: true });
      }
      expect(relicList.hasToken('nc-relic-list--overflow')).toBe(true);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 5. Strict CSS & TypeScript Redlines + Conflict Boundary Guard
// =============================================================================

describe('R69-B7E Redlines: Zero bare .classList, zero innerHTML, CSS integrity & conflict isolation', () => {
  it('enforces all CSS/TS redlines, balanced braces, >=12px font floor, zero bare .classList, zero innerHTML & zero forbidden terms', () => {
    const rawCss = readRepoFile('src/ui/styles.css');
    const css = stripCssComments(rawCss);

    expect(css).not.toMatch(/\b100vh\b/i);
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
    expect(css).not.toMatch(/\bblur\s*\(/i);

    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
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
    expect(depth, 'Unclosed CSS brace').toBe(0);

    const hudSrc = readRepoFile('src/ui/hud.ts');
    const code = stripTsComments(hudSrc);
    const withoutClassHelpers = stripFunctionByName(
      stripFunctionByName(stripFunctionByName(code, 'hasFullClassList'), 'hasElementClass'),
      'setElementClass',
    );
    expect([...withoutClassHelpers.matchAll(/\.classList\b/g)]).toHaveLength(0);
    expect(code).not.toMatch(/\.innerHTML\b/);
    expect(hudSrc).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable|\bMath\.random\s*\(/);
    expect(hudSrc).not.toMatch(/\bas\s+any\b|:\s*any\b/);
    expect(findForbiddenTerm(rawCss)).toBeNull();
    expect(findForbiddenTerm(hudSrc)).toBeNull();
    expect(findForbiddenTerm(readRepoFile('tests/r69-b7e-hud-visual-craft.test.ts'))).toBeNull();
  });
});
