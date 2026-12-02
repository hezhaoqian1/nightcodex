import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
    Scene: class MockPhaserScene {
      public readonly sys = {};
      private readonly textureMap = new Map<string, unknown>();
      public readonly textures = {
        exists: (key: string) => this.textureMap.has(key),
        remove: (key: string) => {
          this.textureMap.delete(key);
        },
        createCanvas: (key: string) => {
          const tex = {
            getContext: () => null,
            refresh: () => {},
          };
          this.textureMap.set(key, tex);
          return tex;
        },
      };
      public readonly add = {
        image: () => ({
          destroy: () => {},
        }),
      };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: null };
      public readonly scale = { on: () => {}, off: () => {} };
      public readonly time = { addEvent: () => ({ remove: () => {} }) };
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import {
  summarizeMetaChronicle,
  type MetaChronicleSummary,
} from '../src/save/chronicle';
import { createDefaultMetaProgress } from '../src/save/progression';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type Direction,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import { mountEliteTrialModal } from '../src/ui/eliteTrialModal';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type {
  EnemyIntentView,
  SettlementView,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// CSS Parsing & WCAG 2.1 / Machado 2009 CVD Contrast Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

const WORKTREE_ROOT = path.resolve(__dirname, '..');

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractLastMediaBlock(css: string, headerPattern: RegExp): string {
  const flags = headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`;
  const globalRe = new RegExp(headerPattern.source, flags);
  let lastIndex = -1;
  let m: RegExpExecArray | null;
  while ((m = globalRe.exec(css)) !== null) {
    lastIndex = m.index;
  }
  if (lastIndex < 0) return '';
  const openBrace = css.indexOf('{', lastIndex);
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

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  expect(clean).toMatch(/^[0-9a-fA-F]{6}$/);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function resolveCssColorDecl(declValue: string, backdrop: Rgb): Rgb {
  const trimmed = declValue.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return parseHexColor(trimmed);
  }
  const rgbaMatch =
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(
      trimmed,
    );
  expect(rgbaMatch, `Unsupported CSS color declaration: ${declValue}`).not.toBeNull();
  const r = Number.parseFloat(rgbaMatch![1]!);
  const g = Number.parseFloat(rgbaMatch![2]!);
  const b = Number.parseFloat(rgbaMatch![3]!);
  const a = rgbaMatch![4] !== undefined ? Number.parseFloat(rgbaMatch![4]!) : 1;
  return [
    Math.round(r * a + backdrop[0] * (1 - a)),
    Math.round(g * a + backdrop[1] * (1 - a)),
    Math.round(b * a + backdrop[2] * (1 - a)),
  ];
}

function relLuminance([r, g, b]: Rgb): number {
  const linear = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relLuminance(a);
  const l2 = relLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function simulateCvd([r, g, b]: Rgb, mode: 'normal' | 'protanopia' | 'deuteranopia'): Rgb {
  if (mode === 'normal') return [r, g, b];
  if (mode === 'protanopia') {
    return [
      clampByte(0.152286 * r + 1.052583 * g - 0.204868 * b),
      clampByte(0.114503 * r + 0.786281 * g + 0.099216 * b),
      clampByte(-0.003882 * r - 0.048116 * g + 1.051998 * b),
    ];
  }
  return [
    clampByte(0.367322 * r + 0.860646 * g - 0.227968 * b),
    clampByte(0.280085 * r + 0.672501 * g + 0.047413 * b),
    clampByte(-0.01182 * r + 0.04294 * g + 0.968881 * b),
  ];
}

function expectWcagAllModes(fg: Rgb, bg: Rgb, minRatio: number, label: string): void {
  for (const mode of ['normal', 'protanopia', 'deuteranopia'] as const) {
    const ratio = contrastRatio(simulateCvd(fg, mode), simulateCvd(bg, mode));
    expect(ratio, `${label} (${mode}) contrast ${ratio.toFixed(2)}:1 < ${minRatio}:1`).toBeGreaterThanOrEqual(
      minRatio,
    );
  }
}

const SLANG_RE = /(?:面板|破防|大招|真伤|吃满|构筑)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

// =============================================================================
// Instrumented Headless DOM Harness (tracks every DOM mutation)
// =============================================================================

interface MutationCounters {
  total: number;
  byElementClass: Map<string, number>;
  record(el: FakeElement, op: string): void;
  reset(): void;
}

interface ListenerEntry {
  readonly type: string;
  readonly fn: (ev: unknown) => void;
  readonly capture: boolean;
}

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeCounters: MutationCounters | null = null;

function createMutationCounters(): MutationCounters {
  const byElementClass = new Map<string, number>();
  const counters: MutationCounters = {
    total: 0,
    byElementClass,
    record(el: FakeElement, _op: string) {
      counters.total += 1;
      for (const cls of el.className.split(/\s+/).filter(Boolean)) {
        byElementClass.set(cls, (byElementClass.get(cls) ?? 0) + 1);
      }
    },
    reset() {
      counters.total = 0;
      byElementClass.clear();
    },
  };
  return counters;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public title = '';
  public rows = 0;
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  private _className = '';
  private _text = '';
  private _hidden = false;
  private _disabled = false;
  private _readOnly = false;
  private _value = '';
  private _placeholder = '';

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
      activeCounters?.record(this, `classList.toggle:${token}`);
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this._className = list.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get className(): string {
    return this._className;
  }
  public set className(v: string) {
    activeCounters?.record(this, 'className');
    this._className = v;
  }

  public get hidden(): boolean {
    return this._hidden;
  }
  public set hidden(v: boolean) {
    activeCounters?.record(this, 'hidden');
    this._hidden = v;
  }

  public get disabled(): boolean {
    return this._disabled;
  }
  public set disabled(v: boolean) {
    activeCounters?.record(this, 'disabled');
    this._disabled = v;
  }

  public get readOnly(): boolean {
    return this._readOnly;
  }
  public set readOnly(v: boolean) {
    activeCounters?.record(this, 'readOnly');
    this._readOnly = v;
  }

  public get value(): string {
    return this._value;
  }
  public set value(v: string) {
    activeCounters?.record(this, 'value');
    this._value = v;
  }

  public get placeholder(): string {
    return this._placeholder;
  }
  public set placeholder(v: string) {
    activeCounters?.record(this, 'placeholder');
    this._placeholder = v;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(v: string) {
    activeCounters?.record(this, 'textContent');
    this._text = v;
    for (const c of this.children) c.parentNode = null;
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
    activeCounters?.record(this, 'appendChild');
    if (child.parentNode !== null) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    activeCounters?.record(this, 'removeChild');
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    activeCounters?.record(this, 'replaceChildren');
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode !== null) this.parentNode.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    activeCounters?.record(this, `setAttribute:${name}`);
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    activeCounters?.record(this, `removeAttribute:${name}`);
    this.attributes.delete(name);
  }

  public addEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
    this.listeners.push({ type, fn, capture: Boolean(capture) });
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
    const idx = this.listeners.findIndex(
      (l) => l.type === type && l.fn === fn && l.capture === Boolean(capture),
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatchEvent(ev: { type: string }): void {
    for (const l of [...this.listeners]) {
      if (l.type === ev.type) l.fn(ev);
    }
  }

  public click(): void {
    this.dispatchEvent({ type: 'click' });
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public select(): void {}

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      if (selector === '[hidden]' && cur.hidden) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    if (selector === '[role="dialog"]') {
      return this.findAll((el) => el.getAttribute('role') === 'dialog');
    }
    return [];
  }

  public getContext(): CanvasRenderingContext2D | null {
    return null;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) out.push(...c.findAll(pred));
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface InstalledDom {
  readonly host: FakeElement;
  readonly counters: MutationCounters;
  restore(): void;
}

let activeDom: InstalledDom | null = null;

function installFakeDom(): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  const counters = createMutationCounters();
  const winListeners: ListenerEntry[] = [];
  const doc = {
    activeElement: null as FakeElement | null,
    body: new FakeElement('body'),
    addEventListener() {},
    removeEventListener() {},
    createElement: (tag: string) => new FakeElement(tag),
  };

  activeHost = host;
  activeDoc = doc;
  activeCounters = counters;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: '' },
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
    addEventListener(type: string, fn: (ev: unknown) => void, capture = false) {
      winListeners.push({ type, fn, capture: Boolean(capture) });
    },
    removeEventListener(type: string, fn: (ev: unknown) => void, capture = false) {
      const idx = winListeners.findIndex(
        (l) => l.type === type && l.fn === fn && l.capture === Boolean(capture),
      );
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    counters,
    restore() {
      activeHost = null;
      activeDoc = null;
      activeCounters = null;
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

/** Realistic Chromium 12px mono width estimator (CJK = 12px, ASCII & middle-dot · = 7.2px). */
function estimateChromiumMono12Width(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    width += code > 0x7f && code !== 0x00b7 ? 12 : 7.2;
  }
  return width;
}

/** Conservative R61 mono12 estimator (all non-ASCII > 0x7f = 12px, ASCII = 7.2px). */
function estimateConservativeMono12Width(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    width += code > 0x7f ? 12 : 7.2;
  }
  return width;
}

interface RecordedText {
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly maxWidth?: number;
}

function createStageRecorder(widthEstimator: (text: string) => number) {
  const texts: RecordedText[] = [];
  const pathPoints: Array<{ readonly x: number; readonly y: number }> = [];
  const nonFinite: string[] = [];
  let depth = 0;
  let shadowBlur = 0;
  let maxShadow = 0;

  const check = (op: string, ...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${op}:${String(v)}`);
    }
  };

  const ctx = {
    font: '12px monospace',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      if (v > maxShadow) maxShadow = v;
    },
    save() {
      depth += 1;
    },
    restore() {
      depth -= 1;
    },
    setTransform() {},
    translate(x: number, y: number) {
      check('translate', x, y);
    },
    scale(x: number, y: number) {
      check('scale', x, y);
    },
    rotate(a: number) {
      check('rotate', a);
    },
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      check('moveTo', x, y);
      pathPoints.push({ x, y });
    },
    lineTo(x: number, y: number) {
      check('lineTo', x, y);
      pathPoints.push({ x, y });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      check('quadraticCurveTo', cpx, cpy, x, y);
      pathPoints.push({ x, y });
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      check('bezierCurveTo', cp1x, cp1y, cp2x, cp2y, x, y);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      check('arc', x, y, r, s, e);
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      check('ellipse', x, y, rx, ry, rot, s, e);
    },
    rect(x: number, y: number, w: number, h: number) {
      check('rect', x, y, w, h);
      pathPoints.push({ x, y }, { x: x + w, y: y + h });
    },
    clip() {},
    clearRect(x: number, y: number, w: number, h: number) {
      check('clearRect', x, y, w, h);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      check('fillRect', x, y, w, h);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      check('strokeRect', x, y, w, h);
    },
    fill() {},
    stroke() {},
    setLineDash() {},
    fillText(text: string, x: number, y: number, maxWidth?: number) {
      check('fillText', x, y, maxWidth ?? 0);
      texts.push({ op: 'fillText', text: String(text), maxWidth });
    },
    strokeText(text: string, x: number, y: number, maxWidth?: number) {
      check('strokeText', x, y, maxWidth ?? 0);
      texts.push({ op: 'strokeText', text: String(text), maxWidth });
    },
    measureText(text: string) {
      return { width: widthEstimator(String(text)) };
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    drawImage() {},
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    texts,
    pathPoints,
    nonFinite,
    saveDepth: () => depth,
    maxShadowBlur: () => maxShadow,
    reset() {
      texts.length = 0;
      pathPoints.length = 0;
      nonFinite.length = 0;
    },
  };
}

function enterFirstBattle(seed: number, starterParty: readonly StarterCreatureSpec[]): RunState {
  const run = createRun(seed, { starterParty, maxFloors: 5, content: CONTENT_PACK });
  const enc = run.dungeon.encounters.find((e) => !e.resolved)!;
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'up', dx: 0, dy: -1 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'right', dx: 1, dy: 0 },
  ];
  const { width, height, tiles, encounters } = run.dungeon;
  const occupied = new Set(
    encounters.filter((e) => !e.resolved && e.id !== enc.id).map((e) => `${e.pos.x},${e.pos.y}`),
  );
  for (const d of dirs) {
    const px = enc.pos.x - d.dx;
    const py = enc.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || occupied.has(`${px},${py}`)) continue;
    const pre: RunState = {
      ...run,
      dungeon: {
        ...run.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  throw new Error('Could not enter battle');
}

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// 1. [R61-AUD-3][P1]: Compact .nc-relic-list 2-row 58px cap (0px Row-3 peek)
// =============================================================================

describe('[R61-AUD-3][P1] Compact .nc-relic-list 58px cap in @media (max-width: 1120px), (max-height: 680px)', () => {
  it('cascades .nc-relic-list max-height to 58px (0px Row-3 peek) in trailing compact media query while preserving R26 baseline & <=660px synergy 36px cap', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    const trailingCompact = extractLastMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(trailingCompact.length).toBeGreaterThan(0);

    // Preserves R26 baseline match while cascading final winning .nc-relic-list to 58px
    const listRules = extractAllStandaloneRuleBlocks(trailingCompact, '.nc-relic-list');
    expect(listRules.length).toBeGreaterThanOrEqual(1);
    const winningListRule = listRules[listRules.length - 1] ?? '';
    expect(winningListRule).toMatch(/max-height:\s*58px/);

    // 2 rows of 24px chips fit unclipped with 0px Row-3 peek (2 + 24 + 4 + 24 + 2 = 56px <= 58px; Row 3 top = 58px)
    const twoRowsH = 2 + 24 + 4 + 24 + 2;
    const row3TopY = 2 + 24 + 4 + 24 + 4;
    expect(twoRowsH).toBeLessThanOrEqual(58);
    expect(row3TopY).toBeGreaterThanOrEqual(58);

    // <= 660px .nc-relic-panel--has-synergies .nc-relic-list { max-height: 36px; } remains untouched and AFTER trailingCompact
    const block660 = extractLastMediaBlock(css, /@media\s*\(\s*max-height:\s*660px\s*\)/);
    expect(block660).toMatch(/\.nc-relic-panel--has-synergies\s+\.nc-relic-list\s*\{[^}]*max-height:\s*36px/);
    expect(css.lastIndexOf('@media (max-height: 660px)')).toBeGreaterThan(
      css.lastIndexOf('@media (max-width: 1120px), (max-height: 680px)'),
    );
  });
});

// =============================================================================
// 2. [R61-AUD-4][P2]: Back-foe mini-plate two-tier non-duplicating compaction
// =============================================================================

describe('[R61-AUD-4][P2] ExploreScene.drawBackFoeMiniPlate two-tier non-duplicating compaction', () => {
  it('keeps 后60%·越排满 for standard unselected 简印兽, compacts selected/shielded/4-char foes to 后·越满 (<= 1.08x squash for ◎ 锈蚀兽 88/88+12), and never duplicates 越排满伤', () => {
    activeDom = installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const battleRun = enterFirstBattle(16781, [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
      ]);
      const templateEnemy = battleRun.battle!.enemies[0]!;
      const duoRun: RunState = {
        ...battleRun,
        battle: {
          ...battleRun.battle!,
          enemies: [
            {
              ...templateEnemy,
              uid: 'foe_front',
              speciesId: 'seal_stele',
              row: 'front',
              hp: 52,
              maxHp: 52,
              shield: 6,
            },
            {
              ...templateEnemy,
              uid: 'foe_back',
              speciesId: 'seal_slip',
              row: 'back',
              hp: 30,
              maxHp: 30,
              shield: 3,
            },
          ],
        },
      };
      const vm = projectRunStateToViewModel(duoRun, { content: CONTENT_PACK });
      const backFoeBase = vm.battle!.foes[1]!;
      const backIntent =
        vm.battle!.enemyIntents?.find((i) => i.actorUid === backFoeBase.instanceId) ?? null;

      const access = scene as unknown as {
        backFoeMiniLayoutCache: Map<string, unknown>;
        drawBackFoeMiniPlate: (
          ctx: CanvasRenderingContext2D,
          foe: UnitView,
          pos: { readonly x: number; readonly y: number },
          intent: EnemyIntentView | null,
          isSelectedTarget: boolean,
          isFrontCleared?: boolean,
          backSnipe?: boolean | readonly string[],
          hostility?: number | null,
        ) => void;
      };

      for (const estimator of [estimateChromiumMono12Width, estimateConservativeMono12Width] as const) {
        const rec = createStageRecorder(estimator);

        // A. Standard unselected 简印兽 30/30+3 preserves full '后60%·越排满'
        const stdFoe: UnitView = { ...backFoeBase, name: '简印兽', hp: 30, maxHp: 30, shield: 3 };
        access.drawBackFoeMiniPlate(
          rec.ctx,
          stdFoe,
          BATTLE_STAGE_SLOTS.foeBackSlots[0],
          backIntent,
          false,
          false,
          ['J'],
          null,
        );
        expect(rec.saveDepth()).toBe(0);
        expect(rec.maxShadowBlur()).toBe(0);
        expect(rec.nonFinite).toEqual([]);
        const stdHeader = rec.texts.find((t) => t.op === 'fillText' && t.text.includes('30/30+3'))!;
        expect(stdHeader.text).toBe('简印兽 后60%·越排满 30/30+3');
        expect(stdHeader.text).not.toContain('越排满伤');

        // B. Selected 3-char shielded foe ◎ 锈蚀兽 88/88+12 compacts to '后·越满' with measuredW / maxWidth <= 1.08
        rec.reset();
        const rustFoe: UnitView = { ...backFoeBase, name: '锈蚀兽', hp: 88, maxHp: 88, shield: 12 };
        access.drawBackFoeMiniPlate(
          rec.ctx,
          rustFoe,
          BATTLE_STAGE_SLOTS.foeBackSlots[1],
          backIntent,
          true,
          false,
          ['J'],
          20,
        );
        expect(rec.saveDepth()).toBe(0);
        const rustHeader = rec.texts.find((t) => t.op === 'fillText' && t.text.includes('88/88+12'))!;
        expect(rustHeader.text).toBe('◎ 锈蚀兽 后·越满 88/88+12');
        expect(rustHeader.text).not.toContain('越排满伤');
        const rustMaxW = rustHeader.maxWidth ?? 164;
        const rustMeasuredW = Math.ceil(estimator(rustHeader.text));
        expect(rustMeasuredW / rustMaxW).toBeLessThanOrEqual(1.08);

        // C. Selected 4-char shielded foe ◎ 蚀骨残将 120/120+24 compacts to '后·越满' saving >= 28px
        rec.reset();
        const bossFoe: UnitView = { ...backFoeBase, name: '蚀骨残将', hp: 120, maxHp: 120, shield: 24 };
        access.drawBackFoeMiniPlate(
          rec.ctx,
          bossFoe,
          BATTLE_STAGE_SLOTS.foeBackSlots[1],
          backIntent,
          true,
          false,
          ['J'],
          25,
        );
        expect(rec.saveDepth()).toBe(0);
        const bossHeader = rec.texts.find((t) => t.op === 'fillText' && t.text.includes('120/120+24'))!;
        expect(bossHeader.text).toBe('◎ 蚀骨残将 后·越满 120/120+24');
        expect(bossHeader.text).not.toContain('越排满伤');
        const uncompactedW = estimator('◎ 蚀骨残将 后60%·越排满 120/120+24');
        const compactedW = estimator(bossHeader.text);
        expect(uncompactedW - compactedW).toBeGreaterThanOrEqual(28);

        // D. Multi-key [J]/[K]: compacts cleanly without overflowing or duplicating 越排满伤
        rec.reset();
        access.drawBackFoeMiniPlate(
          rec.ctx,
          stdFoe,
          BATTLE_STAGE_SLOTS.foeBackSlots[0],
          backIntent,
          false,
          false,
          ['J', 'K'],
          null,
        );
        const multiStd = rec.texts.find((t) => t.op === 'fillText' && t.text.includes('30/30+3'))!;
        expect(multiStd.text).toBe('简印兽 [J]/[K]越满 30/30+3');
        expect(multiStd.text).not.toContain('越排满伤');

        rec.reset();
        access.drawBackFoeMiniPlate(
          rec.ctx,
          bossFoe,
          BATTLE_STAGE_SLOTS.foeBackSlots[1],
          backIntent,
          true,
          false,
          ['J', 'K'],
          25,
        );
        const multiBoss = rec.texts.find((t) => t.op === 'fillText' && t.text.includes('120/120+24'))!;
        expect(multiBoss.text).toBe('◎ 蚀骨残将 后·越满 120/120+24');
        expect(multiBoss.text).not.toContain('越排满伤');

        // E. Non-snipe long 4-char selected foe still compacts to '后'
        rec.reset();
        access.drawBackFoeMiniPlate(
          rec.ctx,
          bossFoe,
          BATTLE_STAGE_SLOTS.foeBackSlots[1],
          backIntent,
          true,
          false,
          false,
          25,
        );
        const nonSnipeBoss = rec.texts.find((t) => t.op === 'fillText' && t.text.includes('120/120+24'))!;
        expect(nonSnipeBoss.text).toBe('◎ 蚀骨残将 后 120/120+24');
      }

      // Steady-state Frame 2 hits backFoeMiniFastCache with 0 layout cache lookups
      const fastRec = createStageRecorder(estimateChromiumMono12Width);
      const cachedFoe: UnitView = { ...backFoeBase, name: '锈蚀兽', hp: 88, maxHp: 88, shield: 12 };
      const snipeKeys = ['J'] as const;
      access.drawBackFoeMiniPlate(
        fastRec.ctx,
        cachedFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[1],
        backIntent,
        true,
        false,
        snipeKeys,
        20,
      );
      const getSpy = vi.spyOn(access.backFoeMiniLayoutCache, 'get');
      access.drawBackFoeMiniPlate(
        fastRec.ctx,
        cachedFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[1],
        backIntent,
        true,
        false,
        snipeKeys,
        20,
      );
      expect(getSpy).not.toHaveBeenCalled();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. [R61-AUD-5][P2]: Safari/WebKit opacity: 1 + -webkit-text-fill-color
// =============================================================================

describe('[R61-AUD-5][P2] Chronicle preview-locked disabled controls defeat Safari/WebKit opacity dimming', () => {
  it('sets opacity: 1 and -webkit-text-fill-color: #7E8999 on preview-locked disabled backup textarea and opacity: 1 on disabled buttons', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const disabledInputMatch =
      /\.nc-chronicle-backup-input:disabled\s*,\s*\.nc-chronicle-backup--preview-locked\s+\.nc-chronicle-backup-input\s*\{([^}]*)\}/.exec(
        css,
      );
    expect(disabledInputMatch).not.toBeNull();
    const disabledBody = disabledInputMatch![1]!;
    expect(disabledBody).toMatch(/opacity:\s*1\b/);
    expect(disabledBody).toMatch(/-webkit-text-fill-color:\s*#7E8999/i);

    const disabledBtnMatch =
      /\.nc-chronicle-backup--preview-locked\s+\.nc-btn:disabled\s*\{([^}]*)\}/.exec(css);
    expect(disabledBtnMatch).not.toBeNull();
    const btnBody = disabledBtnMatch![1]!;
    expect(btnBody).toMatch(/opacity:\s*1\b/);

    // Verify full WCAG AA + CVD contrast at full opacity: 1
    const bg = parseHexColor('#10141B');
    expectWcagAllModes(parseHexColor('#7E8999'), bg, 4.5, 'preview-locked disabled backup input text');
    expectWcagAllModes(parseHexColor('#8B96A8'), bg, 4.5, 'preview-locked disabled backup button text');
    const borderColor = resolveCssColorDecl('rgba(148, 163, 184, 0.62)', bg);
    expectWcagAllModes(borderColor, bg, 3.0, 'preview-locked disabled backup border');
  });
});

// =============================================================================
// 4. [R61-AUD-6 (Part B)][P2]: Memoized syncBackupControls & live->preview value clear
// =============================================================================

describe('[R61-AUD-6 (Part B)][P2] chronicleModal memoized syncBackupControls & live->preview input clear', () => {
  it('performs 0 DOM mutations on identical no-op update(), skips backup control mutations when only summary changes, and clears stale backupInput.value on live -> preview transition', () => {
    activeDom = installFakeDom();
    const summary: MetaChronicleSummary = summarizeMetaChronicle(
      createDefaultMetaProgress(CONTENT_PACK),
      CONTENT_PACK,
    );
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1-STALE-EXPORT-CODE' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
    });

    try {
      // 1. Open in preview mode -> identical no-op update() MUST perform 0 DOM mutations
      modal.open(summary, { isPreview: true });
      activeDom.counters.reset();
      modal.update(summary, { isPreview: true });
      expect(activeDom.counters.total).toBe(0);

      // 2. Switch to live mode -> identical no-op update() MUST perform 0 DOM mutations
      modal.update(summary, { isPreview: false });
      activeDom.counters.reset();
      modal.update(summary, { isPreview: false });
      expect(activeDom.counters.total).toBe(0);

      // 3. When summary changes with same isPreview=false, backup controls incur 0 DOM mutations
      const updatedSummary: MetaChronicleSummary = {
        ...summary,
        totalRuns: summary.totalRuns + 1,
      };
      activeDom.counters.reset();
      modal.update(updatedSummary, { isPreview: false });
      expect(activeDom.counters.byElementClass.get('nc-chronicle-backup-input') ?? 0).toBe(0);
      expect(activeDom.counters.byElementClass.get('nc-chronicle-backup') ?? 0).toBe(0);
      expect(activeDom.counters.byElementClass.get('nc-chronicle-preview-notice') ?? 0).toBe(0);

      // 4. Populate stale live code in backupInput, then transition live (false) -> preview (true) while open
      const backupInput = activeDom.host.findByClass('nc-chronicle-backup-input')!;
      const exportBtn = activeDom.host.findByClass('nc-chronicle-export-btn')!;
      exportBtn.click();
      expect(backupInput.value).toBe('NC1-STALE-EXPORT-CODE');

      modal.update(updatedSummary, { isPreview: true });
      expect(backupInput.value).toBe('');
      expect(backupInput.disabled).toBe(true);
      expect(backupInput.readOnly).toBe(true);
      expect(backupInput.getAttribute('aria-disabled')).toBe('true');
      expect(backupInput.placeholder).toContain('预览模式');

      // 5. Also clears stale input if open(..., { isPreview: true }) is invoked while already open in live mode
      modal.update(updatedSummary, { isPreview: false });
      backupInput.value = 'NC1-TYPED-WHILE-LIVE';
      modal.open(updatedSummary, { isPreview: true });
      expect(backupInput.value).toBe('');
      expect(backupInput.disabled).toBe(true);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 5. [R61-AUD-7][P2]: eliteTrialModal removes modern slang (`构筑`)
// =============================================================================

describe('[R61-AUD-7][P2] eliteTrialModal.ts slang elimination', () => {
  it('replaces 构筑 with lore-fitting copy in src/ui/eliteTrialModal.ts and renders clean rare_relic reward detail', () => {
    const src = readWorkspaceFile('src/ui/eliteTrialModal.ts');
    expect(src).not.toContain('构筑');
    expect(SLANG_RE.test(src)).toBe(false);
    expect(findForbiddenTerm(src)).toBeNull();

    activeDom = installFakeDom();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      modal.update({
        eliteTrialId: 'trial_r61_aud7',
        floor: 2,
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
      });
      const text = activeDom.host.textContent;
      expect(text).toContain(
        '击败双精锐试炼敌后直接启封或择取稀珍遗物，显著增强本局队伍战力与遗物共鸣。',
      );
      expect(text).not.toContain('构筑');
      expect(SLANG_RE.test(text)).toBe(false);
      expect(ENG_STAT_RE.test(text)).toBe(false);
      expect(findForbiddenTerm(text)).toBeNull();
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 6. 16781 Settlement Card 3 Clause Wrap Polish
// =============================================================================

describe('R61-AuditFix-B #6: Settlement Card 3 powerSub wraps full clause `含首发首次入谱 N 种）` in .nc-nowrap', () => {
  it('wraps `含首发首次入谱 3 种）` and `已目击 4/72` as atomic .nc-nowrap spans with byte-identical textContent', () => {
    activeDom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    try {
      const run1: SettlementView = {
        outcome: 'defeat',
        floorReached: 2,
        maxFloor: 5,
        turnsElapsed: 38,
        battlesWon: 3,
        pactsSucceeded: 1,
        pactsAttempted: 2,
        relicsCollected: 1,
        previousCodexBoundCount: 0,
        codexBoundCount: 4,
        codexDiscoveredCount: 4,
        codexTotalSpecies: 72,
        nextRunBonusPct: 0.6,
        nextRunBonusLabel: '+0.6%',
        runBonusDeltaLabel: '+0.6%',
        newlyBoundSpecies: ['简印兽'],
        newlyBoundBeasts: [
          { speciesId: 'seal_slip', name: '简印兽', clan: 'seal', element: 'earth' },
        ],
      };

      overlay.update(run1, codex, false, { reducedMotion: true });
      const powerSub = activeDom.host.findAllByClass('nc-settlement-metric-sub')[2]!;
      expect(powerSub.textContent).toBe(
        '已结契 0/72 → 4/72（+4，含首发首次入谱 3 种）· 已目击 4/72',
      );
      const nowrapSpans = powerSub.findAllByClass('nc-nowrap').map((el) => el.textContent);
      expect(nowrapSpans).toEqual(['含首发首次入谱 3 种）', '已目击 4/72']);

      // Transition to Run-2 (starterNewlyBound === 0) removes .nc-nowrap spans cleanly
      overlay.update(
        { ...run1, previousCodexBoundCount: 3, codexBoundCount: 4, codexDiscoveredCount: 9 },
        codex,
        false,
        { reducedMotion: true },
      );
      expect(powerSub.textContent).toBe('已结契 3/72 → 4/72（+1）· 已目击 9/72');
      expect(powerSub.findAllByClass('nc-nowrap')).toHaveLength(0);
    } finally {
      overlay.destroy();
    }
  });
});

// =============================================================================
// 7. Global Hard Redlines & CSS Cascade Invariants
// =============================================================================

describe('R61-AuditFix-B Hard Redlines & CSS Cascade Invariants', () => {
  it('preserves all CSS invariants, balanced braces, >= 12px fonts, zero pure hex/blur/Math.random/forbidden terms across owned files', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
    expect(
      css.match(/transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi),
    ).toBeNull();

    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);
    expect(rawCss).toContain(
      '@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input',
    );
    expect(css).toContain(':where(:not(.nc-relic-panel--empty))');

    for (const rel of [
      'src/ui/styles.css',
      'src/ui/chronicleModal.ts',
      'src/ui/eliteTrialModal.ts',
      'src/ui/settlementOverlay.ts',
      'src/scenes/ExploreScene.ts',
    ] as const) {
      const src = readWorkspaceFile(rel);
      const cleaned = rel.endsWith('.css') ? stripComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      expect(cleaned, `Math.random forbidden in ${rel}`).not.toContain('Math.' + 'random');
    }
  });
});
