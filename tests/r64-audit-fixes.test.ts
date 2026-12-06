import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => ({
          getContext: () => null,
          refresh: () => {},
        }),
      };
      public readonly add = {
        image: () => ({ destroy: () => {} }),
      };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        once: () => {},
        off: () => {},
      };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { PALETTE, withAlpha } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step } from '../src/sim/index';
import type { RunState } from '../src/sim/types';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type { RelicSynergyBadgeView, RelicView, ShrineOfferView, UiViewModel, UnitView } from '../src/ui/viewModel';

function readWorkspaceFile(relPath: string): string {
  return readFileSync(resolve(process.cwd(), relPath), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlock(css: string, headerPattern: RegExp): string {
  const m = headerPattern.exec(css);
  if (!m || m.index === undefined) return '';
  const openIdx = css.indexOf('{', m.index);
  if (openIdx < 0) return '';
  let depth = 0;
  for (let i = openIdx; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openIdx + 1, i);
    }
  }
  return '';
}

function extractBaseCssOutsideMedia(css: string): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const atMedia = css.indexOf('@media', i);
    if (atMedia < 0) {
      out += css.slice(i);
      break;
    }
    out += css.slice(i, atMedia);
    const openIdx = css.indexOf('{', atMedia);
    if (openIdx < 0) break;
    let depth = 0;
    let j = openIdx;
    for (; j < css.length; j += 1) {
      if (css[j] === '{') depth += 1;
      else if (css[j] === '}') {
        depth -= 1;
        if (depth === 0) {
          j += 1;
          break;
        }
      }
    }
    i = j;
  }
  return out;
}

function extractAllStandaloneRuleBlocks(css: string, selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const re = new RegExp(`(?:^|[};])\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(css)) !== null) {
    out.push(m[1] ?? '');
  }
  return out;
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function blendRgbaOverHex(
  fg: [number, number, number],
  alpha: number,
  bgHex: string,
): [number, number, number] {
  const [br, bg, bb] = parseHexRgb(bgHex);
  return [
    fg[0] * alpha + br * (1 - alpha),
    fg[1] * alpha + bg * (1 - alpha),
    fg[2] * alpha + bb * (1 - alpha),
  ];
}

function srgbToLinear(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb: [number, number, number]): number {
  return (
    0.2126 * srgbToLinear(rgb[0]) +
    0.7152 * srgbToLinear(rgb[1]) +
    0.0722 * srgbToLinear(rgb[2])
  );
}

function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function applyMachadoCvd(
  rgb: [number, number, number],
  mode: 'normal' | 'protanopia' | 'deuteranopia',
): [number, number, number] {
  if (mode === 'normal') return rgb;
  const m =
    mode === 'protanopia'
      ? [
          [0.152286, 1.052583, -0.204868],
          [0.114503, 0.786281, 0.099216],
          [-0.003882, -0.048116, 1.051998],
        ]
      : [
          [0.367322, 0.860646, -0.227968],
          [0.280085, 0.672501, 0.047413],
          [-0.01182, 0.04294, 0.968881],
        ];
  const lin = rgb.map(srgbToLinear) as [number, number, number];
  const out = m.map((row) => {
    const v = Math.max(0, Math.min(1, row[0]! * lin[0] + row[1]! * lin[1] + row[2]! * lin[2]));
    const s = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.round(Math.max(0, Math.min(255, s * 255)));
  });
  return [out[0]!, out[1]!, out[2]!];
}

// ---------------------------------------------------------------------------
// Minimal Fake DOM (with textContent mutation tracking)
// ---------------------------------------------------------------------------

class FakeClassList {
  private readonly set = new Set<string>();
  writeCount = 0;
  add(...tokens: string[]): void {
    this.writeCount += 1;
    for (const t of tokens) if (t) this.set.add(t);
  }
  remove(...tokens: string[]): void {
    this.writeCount += 1;
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    this.writeCount += 1;
    if (force === undefined) {
      if (this.set.has(token)) {
        this.set.delete(token);
        return false;
      }
      this.set.add(token);
      return true;
    }
    if (force) {
      this.set.add(token);
      return true;
    }
    this.set.delete(token);
    return false;
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
  toString(): string {
    return Array.from(this.set).join(' ');
  }
  setFromString(val: string): void {
    this.set.clear();
    for (const part of val.trim().split(/\s+/)) {
      if (part) this.set.add(part);
    }
  }
}

class FakeElement {
  readonly tagName: string;
  readonly classList = new FakeClassList();
  readonly children: FakeElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  parentNode: FakeElement | null = null;
  hidden = false;
  disabled = false;
  type = '';
  tabIndex = 0;
  title = '';
  width = 0;
  height = 0;
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  textContentWriteCount = 0;
  attributeWriteCount = 0;
  private _textContent = '';

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get className(): string {
    return this.classList.toString();
  }
  set className(val: string) {
    this.classList.setFromString(val);
  }

  get textContent(): string {
    if (this.children.length > 0 && this._textContent === '') {
      return this.children.map((c) => c.textContent).join('');
    }
    return this._textContent;
  }
  set textContent(val: string | null) {
    this.textContentWriteCount += 1;
    this._textContent = val ?? '';
  }

  appendChild(child: FakeElement): FakeElement {
    if (child.parentNode) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  setAttribute(name: string, value: string): void {
    this.attributeWriteCount += 1;
    this.attributes.set(name, value);
    if (name === 'title') this.title = value;
  }
  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }

  dispatchEvent(ev: { type: string; target?: unknown; relatedTarget?: unknown; deltaY?: number; bubbles?: boolean }): void {
    let cur: FakeElement | null = this;
    const eventObj = {
      ...ev,
      target: ev.target ?? this,
      relatedTarget: ev.relatedTarget ?? null,
      preventDefault() {},
      stopPropagation() {},
    };
    while (cur) {
      const arr = cur.listeners.get(ev.type);
      if (arr) {
        for (const fn of [...arr]) fn(eventObj);
      }
      if (ev.bubbles === false) break;
      cur = cur.parentNode;
    }
  }

  closest(selector: string): FakeElement | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : '';
    const dataAttrMatch = /\[data-([a-z-]+)\]/.exec(selector);
    const dataKey = dataAttrMatch
      ? dataAttrMatch[1]!.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
      : '';
    let cur: FakeElement | null = this;
    while (cur) {
      if (cls && cur.classList.contains(cls)) return cur;
      if (dataKey && cur.dataset[dataKey] !== undefined) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  contains(other: unknown): boolean {
    let cur = other as FakeElement | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  focus(): void {}
  blur(): void {}

  getContext(): Record<string, unknown> {
    return new Proxy(
      {
        canvas: this,
        measureText: (txt: string) => ({ width: txt.length * 8 }),
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
      },
      {
        get(target, prop) {
          if (prop in target) return (target as Record<string | symbol, unknown>)[prop];
          return () => {};
        },
        set() {
          return true;
        },
      },
    );
  }

  findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      if (pred(node)) out.push(node);
      for (const c of node.children) walk(c);
    };
    walk(this);
    return out;
  }

  findByClass(cls: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(cls))[0] ?? null;
  }
}

interface FakeDomEnv {
  readonly host: FakeElement;
  restore(): void;
}

const DOM_KEYS = [
  'document',
  'window',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

let activeDom: FakeDomEnv | null = null;

function installFakeDom(): FakeDomEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  body.appendChild(host);
  const windowListeners = new Map<string, Array<(ev: unknown) => void>>();

  const fakeDoc = {
    head,
    body,
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWindow = {
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    location: { search: '' },
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = windowListeners.get(type) ?? [];
      arr.push(fn);
      windowListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = windowListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', { value: fakeWindow.requestAnimationFrame, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', { value: fakeWindow.cancelAnimationFrame, configurable: true, writable: true });

  return {
    host,
    restore() {
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

interface RecordedTextDraw {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly maxWidth?: number;
}

function createRecordingCanvasCtx(): {
  ctx: CanvasRenderingContext2D;
  fillTexts: RecordedTextDraw[];
  strokeStyles: string[];
} {
  const fillTexts: RecordedTextDraw[] = [];
  const strokeStyles: string[] = [];
  let currentStrokeStyle = '';

  const target: Record<string, unknown> = {
    font: '12px monospace',
    textAlign: 'left',
    textBaseline: 'middle',
    fillStyle: '#FFFFFF',
    lineWidth: 1,
    globalAlpha: 1,
    get strokeStyle() {
      return currentStrokeStyle;
    },
    set strokeStyle(v: string) {
      currentStrokeStyle = String(v);
    },
    measureText(text: string) {
      let w = 0;
      for (const ch of text) {
        w += ch.charCodeAt(0) > 0x7f ? 12 : 7.2;
      }
      return { width: w };
    },
    fillText(text: string, x: number, y: number, maxWidth?: number) {
      fillTexts.push({ text: String(text), x, y, ...(maxWidth !== undefined ? { maxWidth } : {}) });
    },
    strokeText() {},
    stroke() {
      strokeStyles.push(currentStrokeStyle);
    },
    strokeRect() {
      strokeStyles.push(currentStrokeStyle);
    },
    fillRect() {},
    clearRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    ellipse() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    roundRect() {},
    rect() {},
    fill() {},
    clip() {},
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
    setTransform() {},
    setLineDash() {},
    drawImage() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };

  return {
    ctx: target as unknown as CanvasRenderingContext2D,
    fillTexts,
    strokeStyles,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

describe('[R64-AUD-1][P0] .nc-relic-toast-layer scoped border-box, sans typography, and base victory wrapping', () => {
  it('includes .nc-relic-toast-layer in scoped box-sizing: border-box and base sans typography rules', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const borderBoxMatch = /([^{}]*\.nc-hud\s*,[^{}]*)\{\s*box-sizing:\s*border-box;\s*\}/.exec(css);
    expect(borderBoxMatch, 'Expected shared box-sizing: border-box selector block').not.toBeNull();
    expect(borderBoxMatch![1]).toMatch(/\.nc-relic-toast-layer\b/);
    expect(borderBoxMatch![1]).toMatch(/\.nc-relic-toast-layer\s+\*/);

    const baseFontMatch = /([^{}]*\.nc-hud\s*,[^{}]*)\{[^}]*font-family:\s*var\(--nc-font-sans\)/s.exec(css);
    expect(baseFontMatch, 'Expected shared base typography selector block').not.toBeNull();
    expect(baseFontMatch![1]).toMatch(/\.nc-relic-toast-layer\b/);
  });

  it('hoists .nc-relic-toast-layer--victory header/tag/name wrapping into base CSS for 1280x720 244px victory toast', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const baseCss = extractBaseCssOutsideMedia(css);

    expect(baseCss).toMatch(/\.nc-relic-toast-layer--victory\s+\.nc-relic-toast-head\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(baseCss).toMatch(/\.nc-relic-toast-layer--victory\s+\.nc-relic-toast-tag\s*\{[^}]*white-space:\s*normal/);
    expect(baseCss).toMatch(/\.nc-relic-toast-layer--victory\s+\.nc-relic-toast-name\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });
});

describe('[R64-AUD-2][P1] Battle .nc-party-affix-popover hides coach strip, clears synergy relic panel, and caps height below back-foe mini-plate', () => {
  it('hides .nc-coach-strip--battle when .nc-hud--party-affix-open is active', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    expect(css).toMatch(/\.nc-hud--party-affix-open\s+\.nc-coach-strip--battle[^{]*\{[^}]*opacity:\s*0[^}]*visibility:\s*hidden/s);
  });

  it('clears .nc-relic-panel--has-synergies and caps popover height with overflow-y: auto across 1080p, 720p, and 640p', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const baseCss = extractBaseCssOutsideMedia(css);

    // Base popover enforces overflow-y: auto, bounded max-height, and pointer-events: auto so scrollbar is interactive ([R64-REAUD-1])
    const basePopRules = extractAllStandaloneRuleBlocks(baseCss, '.nc-party-affix-popover');
    expect(basePopRules.length).toBeGreaterThanOrEqual(1);
    expect(basePopRules[0]!).toMatch(/overflow-y:\s*auto/);
    expect(basePopRules[0]!).toMatch(/max-height:\s*(\d+)px/);
    expect(basePopRules[0]!).toMatch(/pointer-events:\s*auto/);
    expect(basePopRules[0]!).not.toMatch(/pointer-events:\s*none/);

    // [R64-REAUD-4] Explore hover bridge scoped strictly to .nc-binding-bar[hidden] so battle bar never overlaps
    expect(baseCss).toMatch(
      /\.nc-hud--party-affix-open\s+\.nc-binding-bar\[hidden\]\s*~\s*\.nc-bottom-dock\s+\.nc-party-strip::before\s*\{[^}]*height:\s*10px/,
    );
    expect(baseCss).not.toMatch(/\.nc-hud--party-affix-open\s+\.nc-party-strip::before\s*\{/);

    // 1920x1080 (>=1680x940): clears 170px .nc-relic-panel--has-synergies above 138px .nc-party-strip (138 + >=38 >= 176 > 170)
    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    const pop1080Match =
      /\.nc-binding-bar:not\(\[hidden\]\)\s*~\s*\.nc-bottom-dock\s+\.nc-party-affix-popover\s*\{([^}]*)\}/.exec(
        block1080,
      );
    expect(pop1080Match, 'Expected 1080p battle .nc-party-affix-popover rule').not.toBeNull();
    const bottom1080 = Number(/bottom:\s*calc\(\s*100%\s*\+\s*(\d+)px\s*\)/.exec(pop1080Match![1]!)?.[1] ?? '0');
    expect(bottom1080, '1080p battle affix popover bottom offset must clear 170px synergy relic panel (138 + offset > 170)').toBeGreaterThanOrEqual(38);

    // 1280x720 (<=780px): clears 124px .nc-relic-panel--has-synergies (112 + offset > 124) AND clears 3-row (pillH=60) FOE_BACK_SLOTS[0] mini-plate y=444 even on 124px tall active slot ([R64-REAUD-2])
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const pop780Match =
      /\.nc-binding-bar:not\(\[hidden\]\)\s*~\s*\.nc-bottom-dock\s+\.nc-party-affix-popover\s*\{([^}]*)\}/.exec(
        block780,
      );
    expect(pop780Match, 'Expected <=780px battle .nc-party-affix-popover vertical clearance & height cap').not.toBeNull();
    const bottom780 = Number(/bottom:\s*calc\(\s*100%\s*\+\s*(\d+)px\s*\)/.exec(pop780Match![1]!)?.[1] ?? '0');
    const maxH780 = Number(/max-height:\s*(\d+)px/.exec(pop780Match![1]!)?.[1] ?? '999');
    expect(112 + bottom780, '720p battle affix popover must clear 124px synergy relic panel').toBeGreaterThan(124);
    expect(720 - 12 - 124 - bottom780 - maxH780, '720p battle affix popover top must clear 3-row FOE_BACK_SLOTS[0] mini-plate y=444').toBeGreaterThanOrEqual(444);

    // 1024x640 (961-1120px + <=680px): clears 98px synergy relic panel & matches (0,4,0) specificity in <=680px to beat <=780px battle rule ([R64-REAUD-2])
    const block1024 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*961px\s*\)\s*and\s*\(\s*max-width:\s*1120px\s*\)/,
    );
    const pop1024Match =
      /\.nc-binding-bar:not\(\[hidden\]\)\s*~\s*\.nc-bottom-dock\s+\.nc-party-affix-popover\s*\{([^}]*)\}/.exec(
        block1024,
      );
    expect(pop1024Match).not.toBeNull();
    const bottom1024 = Number(/bottom:\s*calc\(\s*100%\s*\+\s*(\d+)px\s*\)/.exec(pop1024Match![1]!)?.[1] ?? '0');
    expect(bottom1024, '1024x640 battle affix popover bottom offset must clear 98px synergy relic panel').toBeGreaterThanOrEqual(12);

    const block680 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*680px\s*\)/);
    const maxH680BattleMatch =
      /\.nc-binding-bar:not\(\[hidden\]\)\s*~\s*\.nc-bottom-dock\s+\.nc-party-affix-popover\s*\{[^}]*max-height:\s*(\d+)px/.exec(
        block680,
      );
    expect(
      maxH680BattleMatch,
      '<=680px must match (0,4,0) battle selector specificity so it overrides <=780px battle max-height',
    ).not.toBeNull();
    const maxH680Battle = Number(maxH680BattleMatch![1]!);
    expect(640 - 6 - 110 - bottom1024 - maxH680Battle, '1024x640 battle affix popover must clear scaled 3-row FOE_BACK_SLOTS[0] y=387.2').toBeGreaterThanOrEqual(387.2);
  });

  it('[R64-REAUD-1] keeps .nc-party-affix-popover open & keyboard/wheel-scrollable when moving pointer into popover and closes on leaving outside', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const vm = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(vm, { isPreview: false });

      const slotEl = activeDom.host.findAll((el) => el.dataset.slotIndex === '0')[0]!;
      const popoverEl = activeDom.host.findByClass('nc-party-affix-popover')!;
      expect(popoverEl.tabIndex).toBe(0);

      // Hover slot 0 -> opens popover
      const partyStripEl = activeDom.host.findByClass('nc-party-strip')!;
      slotEl.dispatchEvent({ type: 'mouseover', target: slotEl });
      expect(popoverEl.hidden).toBe(false);

      // [R64-REAUD-4] Crossing onto explore ::before hover bridge reports relatedTarget=partyStrip -> MUST stay open
      slotEl.dispatchEvent({ type: 'mouseout', target: slotEl, relatedTarget: partyStripEl });
      expect(popoverEl.hidden).toBe(false);

      // Moving pointer from partyStrip/slot 0 into popover MUST keep popover open for scrolling
      slotEl.dispatchEvent({ type: 'mouseout', target: slotEl, relatedTarget: popoverEl });
      expect(popoverEl.hidden).toBe(false);

      // Mouse wheel on party strip forwards scroll when popover overflows
      popoverEl.scrollHeight = 220;
      popoverEl.clientHeight = 120;
      popoverEl.scrollTop = 0;
      slotEl.dispatchEvent({ type: 'wheel', target: slotEl, deltaY: 40 });
      expect(popoverEl.scrollTop).toBe(40);

      // Moving pointer from partyStrip/popover to outside HUD closes it
      const outsideEl = new FakeElement('div');
      partyStripEl.dispatchEvent({ type: 'mouseout', target: partyStripEl, relatedTarget: outsideEl });
      expect(popoverEl.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });
});

describe('[R64-AUD-3][P1] Elite reward skips frozen battle outro & pact outro suppresses turn-order rail and back-ally swap badges', () => {
  it('keeps battleOutroView null when elite victory synchronously opens pendingBattleReward shrineOfferModal', () => {
    activeDom = installFakeDom();
    let eliteRun: RunState | null = null;
    for (let seed = 1000; seed < 1400; seed += 1) {
      const candidate = createRun(seed, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: 5,
        content: CONTENT_PACK,
        shrineChoiceMode: true,
        sanctuaryMode: true,
        battleRewardMode: true,
      });
      const elite = candidate.dungeon.encounters.find((e) => !e.resolved && e.tier === 'elite');
      if (!elite) continue;
      // Place player adjacent to elite on a walkable tile and step into it cleanly
      const dirs: Array<{ dx: number; dy: number; dir: 'up' | 'down' | 'left' | 'right' }> = [
        { dx: -1, dy: 0, dir: 'right' },
        { dx: 1, dy: 0, dir: 'left' },
        { dx: 0, dy: -1, dir: 'down' },
        { dx: 0, dy: 1, dir: 'up' },
      ];
      for (const { dx, dy, dir } of dirs) {
        const px = elite.pos.x + dx;
        const py = elite.pos.y + dy;
        if (px < 0 || py < 0 || px >= candidate.dungeon.width || py >= candidate.dungeon.height) {
          continue;
        }
        const tile = candidate.dungeon.tiles[py * candidate.dungeon.width + px];
        if (tile === undefined || tile === 'wall') continue;
        const placed: RunState = {
          ...candidate,
          dungeon: { ...candidate.dungeon, playerPos: { x: px, y: py } },
        };
        const entered = step(placed, { type: 'move', dir }, CONTENT_PACK);
        if (entered.phase === 'battle' && entered.battle !== null) {
          eliteRun = {
            ...entered,
            party: {
              ...entered.party,
              members: entered.party.members.map((m, idx) =>
                idx === entered.party.activeIndex
                  ? { ...m, hp: m.maxHp, atk: 500, spd: 999, charge: m.maxCharge }
                  : m,
              ),
            },
            battle: {
              ...entered.battle,
              enemies: [
                {
                  ...entered.battle.enemies[0]!,
                  hp: 1,
                  shield: 0,
                  row: 'front',
                },
              ],
            },
          };
          break;
        }
      }
      if (eliteRun !== null) break;
    }
    expect(eliteRun, 'Expected a real floor-1 elite encounter seed').not.toBeNull();

    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      shrineOfferModal: { isOpen(): boolean } | null;
      battleOutroView: unknown;
      battleOutroRemainingSec: number;
      refreshViewModel(): void;
      dispatch(input: unknown): void;
    };
    scene.create();
    try {
      scene.runState = eliteRun!;
      scene.refreshViewModel();
      scene.dispatch({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });

      expect(scene.runState?.phase).toBe('explore');
      expect(scene.runState?.pendingBattleReward).toBeDefined();
      expect(scene.shrineOfferModal?.isOpen()).toBe(true);
      expect(
        scene.battleOutroView,
        'Winning an elite battle with synchronous pendingBattleReward must NOT leave a frozen combat outro behind the reward modal',
      ).toBeNull();
      expect(scene.battleOutroRemainingSec).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('suppresses back-ally swap badges and Turn-Order Rail during post-pact battle outro (hidePrimaryFoePlate=true)', () => {
    activeDom = installFakeDom();
    const vm = createPreviewViewModelSource('battle').getSnapshot();
    const battle = vm.battle!;
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      currentVm: UiViewModel;
      battleOutroView: UiViewModel['battle'];
      battleOutroRemainingSec: number;
      battleOutroHideFoePlate: boolean;
      renderBattleStage(
        ctx: CanvasRenderingContext2D,
        b: NonNullable<UiViewModel['battle']>,
        w: number,
        h: number,
        hidePrimaryFoePlate: boolean,
      ): void;
    };
    scene.create();
    try {
      const rec = createRecordingCanvasCtx();
      scene.currentVm = { ...vm, phase: 'explore', battle: null };
      scene.battleOutroView = battle;
      scene.battleOutroRemainingSec = 0.6;
      scene.battleOutroHideFoePlate = true;

      scene.renderBattleStage(rec.ctx, battle, 1280, 720, true);
      const texts = rec.fillTexts.map((t) => t.text);
      expect(
        texts.some((t) => t === '[2]' || t === '[3]' || t.includes('换上')),
        `Post-pact outro must not draw unclickable back-ally swap badges, got: ${texts.join(', ')}`,
      ).toBe(false);
      expect(
        texts.some((t) => t.includes('回合') || t.includes('先手') || t.includes('镇守压境')),
        `Post-pact outro (hidePrimaryFoePlate=true) must suppress Turn-Order Rail so bound foe does not linger alive, got: ${texts.join(', ')}`,
      ).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

describe('[R64-AUD-4][P1] Enemy primary status plate preserves 敌意 N contract while revealing (层X+兽Y) split', () => {
  it('renders both exact 敌意 22 and adjacent (层20+兽2) breakdown inside plate bounds when floorHostility > 0', () => {
    activeDom = installFakeDom();
    const vm = createPreviewViewModelSource('battle').getSnapshot();
    const foe: UnitView = {
      ...vm.battle!.foes[0]!,
      weakness: 5,
      hostility: 2,
    };
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      drawEnemyStatusPlate(
        ctx: CanvasRenderingContext2D,
        f: UnitView,
        intent: null,
        enrageStacks: number,
        effectiveHostility: number,
        isSelectedTarget: boolean,
        baseFloorHostility?: number,
      ): void;
    };
    scene.create();
    try {
      const recWithFloor = createRecordingCanvasCtx();
      scene.drawEnemyStatusPlate(recWithFloor.ctx, foe, null, 0, 22, true, 20);
      const textsWithFloor = recWithFloor.fillTexts.map((t) => t.text);
      expect(textsWithFloor).toContain('敌意 22');
      const splitDraw = recWithFloor.fillTexts.find((t) => t.text === '(层20+兽2)');
      expect(splitDraw, `Expected adjacent (层20+兽2) split on primary status plate, got: ${textsWithFloor.join(', ')}`).toBeDefined();
      const weakDraw = recWithFloor.fillTexts.find((t) => t.text === '虚弱 5/5');
      const hostDraw = recWithFloor.fillTexts.find((t) => t.text === '敌意 22');
      expect(weakDraw).toBeDefined();
      expect(hostDraw).toBeDefined();
      // Non-overlapping horizontal order: 虚弱 5/5 < 敌意 22 < (层20+兽2) inside 260px plate (cx=784 -> x=654..914)
      expect(hostDraw!.x).toBeGreaterThan(weakDraw!.x + 60);
      expect(splitDraw!.x).toBeGreaterThan(hostDraw!.x + 42);
      expect(splitDraw!.x + (splitDraw!.maxWidth ?? 70)).toBeLessThanOrEqual(914 - 6);

      // When floorHostility === 0, do not add redundant (层0+...) breakdown
      const recZeroFloor = createRecordingCanvasCtx();
      scene.drawEnemyStatusPlate(recZeroFloor.ctx, foe, null, 0, 5, false, 0);
      const textsZero = recZeroFloor.fillTexts.map((t) => t.text);
      expect(textsZero).toContain('敌意 5');
      expect(textsZero.some((t) => t.includes('(层'))).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

describe('[R64-AUD-5][P1] Shrine 0->1 synergy teaser renders visible 2件： bonus and card aria-label 共鸣预告', () => {
  it('shows visible 2件： teaser text and card aria-label 共鸣预告 on first-shrine 0->1 cards', () => {
    activeDom = installFakeDom();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick() {},
      onSkip() {},
    });
    try {
      const offer: ShrineOfferView = {
        shrineId: 'shrine_r64_teaser',
        options: [
          {
            id: 'iron_guard_bell',
            name: '镇坛铁铃',
            category: 'combat',
            charges: null,
            active: true,
            upside: '每战开场获得 8 点护盾',
            downside: '逃跑额外 +4 层敌意',
            synergyPreviews: [
              {
                tag: 'sustain',
                tagLabel: '护持',
                currentCount: 0,
                nextCount: 1,
                currentTier: 0,
                nextTier: 0,
                threshold: 2,
                willActivateTier: null,
                chipLabel: '护持 0→1（差1共鸣）',
                bonusSummary: '',
                teaserBonusSummary: '开场全队 +10 护盾',
              },
            ],
          },
        ],
      };
      modal.update(offer);
      const card = activeDom.host.findByClass('nc-shrine-card');
      expect(card).not.toBeNull();
      const teaserEl = activeDom.host.findByClass('nc-shrine-synergy-bonus--teaser');
      expect(teaserEl).not.toBeNull();
      expect(teaserEl!.textContent).toContain('2件：开场全队 +10 护盾');
      expect(card!.getAttribute('aria-label') ?? '').toContain('共鸣预告：');
      expect(card!.getAttribute('aria-label') ?? '').toContain('2件：开场全队 +10 护盾');
    } finally {
      modal.destroy();
    }
  });
});

describe('[R64-AUD-6][P1] Modal CTA border-top & back-foe mini-plate dividers meet WCAG 2.1 AA >= 3.0:1 across Normal/Prot/Deut', () => {
  it('upgrades all four modal CTA border-top rules to var(--nc-border-strong)', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    for (const selector of [
      '.nc-shrine-card-cta',
      '.nc-sanctuary-card-cta',
      '.nc-vault-cta',
      '.nc-elite-trial-cta',
    ]) {
      const blocks = extractAllStandaloneRuleBlocks(css, selector);
      expect(blocks.length, `Expected rule block for ${selector}`).toBeGreaterThanOrEqual(1);
      expect(
        blocks[0]!,
        `${selector} border-top must use var(--nc-border-strong) for >=3.0:1 WCAG AA contrast`,
      ).toMatch(/border-top:\s*1px\s+solid\s+var\(--nc-border-strong\)/);
      expect(blocks[0]!).not.toMatch(/border-top:\s*1px\s+solid\s+var\(--nc-border-subtle\)/);
    }

    // Verify mathematical WCAG 2.1 AA contrast of --nc-border-strong (#6E82AA) over card resting (#12192B) & hover (#222E4A) across Normal/Prot/Deut
    const borderRgb = parseHexRgb(PALETTE.borderStrong);
    for (const bgHex of ['#12192B', '#222E4A']) {
      const bgRgb = parseHexRgb(bgHex);
      for (const mode of ['normal', 'protanopia', 'deuteranopia'] as const) {
        const cr = contrastRatio(applyMachadoCvd(borderRgb, mode), applyMachadoCvd(bgRgb, mode));
        expect(cr, `borderStrong on ${bgHex} under ${mode} must be >= 3.0:1`).toBeGreaterThanOrEqual(3.0);
      }
    }
  });

  it('draws back-foe mini-plate row dividers with PALETTE.borderStrong at >= 0.90 alpha (>= 3.0:1 Normal/Prot/Deut on #0E1422)', () => {
    const src = readWorkspaceFile('src/scenes/ExploreScene.ts');
    const miniStart = src.indexOf('private drawBackFoeMiniPlate(');
    expect(miniStart).toBeGreaterThan(-1);
    const miniEnd = src.indexOf('private drawEnemyStatusPlate(', miniStart);
    const miniBody = src.slice(miniStart, miniEnd);

    expect(miniBody).not.toContain('withAlpha(PALETTE.borderSubtle, 0.65)');
    expect(miniBody).not.toContain('withAlpha(PALETTE.borderSubtle, 0.45)');
    const dividerMatches = miniBody.match(/ctx\.strokeStyle\s*=\s*withAlpha\(PALETTE\.borderStrong,\s*0\.9\d?\)/g) ?? [];
    expect(dividerMatches.length, 'Expected both intent and status row dividers to use borderStrong >= 0.90').toBeGreaterThanOrEqual(2);

    const blended = blendRgbaOverHex(parseHexRgb(PALETTE.borderStrong), 0.9, '#0E1422');
    const bgRgb = parseHexRgb('#0E1422');
    for (const mode of ['normal', 'protanopia', 'deuteranopia'] as const) {
      const cr = contrastRatio(applyMachadoCvd(blended, mode), applyMachadoCvd(bgRgb, mode));
      expect(cr, `Back-foe divider (${withAlpha(PALETTE.borderStrong, 0.9)}) on #0E1422 under ${mode}`).toBeGreaterThanOrEqual(3.0);
    }
  });
});

describe('[R64-AUD-7][P2] Zero steady-frame DOM churn in syncRelicPopover & zero per-frame allocs in battle entrance explore zoom', () => {
  it('performs 0 DOM textContent mutations when a pinned downside/relic/synergy popover stays unchanged across hud.update() frames', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {});
    try {
      const relicA: RelicView = {
        id: 'ember_tongs',
        name: '焦铁火钳',
        category: 'combat',
        charges: null,
        active: true,
        upside: '燃血伤害 +18%',
        downside: '全队最大气血 -10%',
        synergyTags: [{ tag: 'ember', label: '残薪' }],
      };
      const relicB: RelicView = {
        id: 'ash_bell',
        name: '灰烬铜铃',
        category: 'combat',
        charges: 2,
        active: true,
        upside: '每战首次施法 +1 烬',
        downside: '逃跑额外 +6 层敌意',
        synergyTags: [{ tag: 'ember', label: '残薪' }],
      };
      const synergy: RelicSynergyBadgeView = {
        tag: 'ember',
        label: '残薪',
        count: 2,
        tier: 1,
        nextThreshold: 3,
        pillLabel: '✦ 残薪 2件',
        activeBonusSummary: '燃血增伤 +12%',
        nextBonusSummary: '燃血增伤 +24%',
        tooltip: '残薪 2件：燃血增伤 +12%',
      };
      const baseVm: UiViewModel = {
        ...createPreviewViewModelSource('dungeon').getSnapshot(),
        relics: [relicA, relicB],
        relicSynergies: [synergy],
      };

      hud.update(baseVm, { isPreview: false });

      // 1) Pin downside ledger popover
      const downsideBtn = activeDom.host.findByClass('nc-relic-downside-badge')!;
      downsideBtn.dispatchEvent({ type: 'click' });
      const popName = activeDom.host.findByClass('nc-relic-pop-name')!;
      const popDescs = activeDom.host.findAll((el) => el.classList.contains('nc-relic-pop-desc'));
      const downsideDesc = popDescs[1]!;
      expect(downsideDesc.textContent).toContain('焦铁火钳');

      const nameWritesBefore = popName.textContentWriteCount;
      const descWritesBefore = downsideDesc.textContentWriteCount;
      for (let i = 0; i < 8; i += 1) {
        hud.update(baseVm, { isPreview: false });
      }
      expect(popName.textContentWriteCount, 'Steady identical frames must not rewrite popName').toBe(nameWritesBefore);
      expect(downsideDesc.textContentWriteCount, 'Steady identical frames must not rewrite downsideDesc').toBe(descWritesBefore);

      // 2) Pin synergy pill popover before updating away from 2 relics (0 text + 0 aria/class writes on trigger button [R64-REAUD-3])
      const synPill = activeDom.host.findByClass('nc-synergy-pill')!;
      synPill.dispatchEvent({ type: 'click' });
      expect(popName.textContent).toContain('残薪共鸣');
      const synNameWrites = popName.textContentWriteCount;
      const synAttrWrites = synPill.attributeWriteCount;
      const synClassWrites = synPill.classList.writeCount;
      for (let i = 0; i < 6; i += 1) {
        hud.update(baseVm, { isPreview: false });
      }
      expect(popName.textContentWriteCount, 'Steady identical frames must not rewrite pinned synergy popover').toBe(synNameWrites);
      expect(synPill.attributeWriteCount, '[R64-REAUD-3] Steady identical frames must not rewrite synergy pill aria-expanded').toBe(synAttrWrites);
      expect(synPill.classList.writeCount, '[R64-REAUD-3] Steady identical frames must not rewrite synergy pill classList').toBe(synClassWrites);

      // Re-pin downside ledger, then change relic downsides -> MUST update popover content
      downsideBtn.dispatchEvent({ type: 'click' });
      const downsideWritesBeforeChange = downsideDesc.textContentWriteCount;
      const updatedVm: UiViewModel = {
        ...baseVm,
        relics: [relicA],
        relicSynergies: [],
      };
      hud.update(updatedVm, { isPreview: false });
      expect(downsideDesc.textContentWriteCount).toBeGreaterThan(downsideWritesBeforeChange);
      expect(downsideDesc.textContent).not.toContain('灰烬铜铃');

      // 3) Pin individual relic popover (0 text + 0 aria/class writes on trigger button [R64-REAUD-3])
      const relicSlotBtn = activeDom.host.findByClass('nc-relic-slot')!;
      relicSlotBtn.dispatchEvent({ type: 'click' });
      expect(popName.textContent).toBe('焦铁火钳');
      const relicNameWrites = popName.textContentWriteCount;
      const relicAttrWrites = relicSlotBtn.attributeWriteCount;
      const relicClassWrites = relicSlotBtn.classList.writeCount;
      for (let i = 0; i < 6; i += 1) {
        hud.update(updatedVm, { isPreview: false });
      }
      expect(popName.textContentWriteCount, 'Steady identical frames must not rewrite pinned relic popover').toBe(relicNameWrites);
      expect(relicSlotBtn.attributeWriteCount, '[R64-REAUD-3] Steady identical frames must not rewrite relic button aria-expanded').toBe(relicAttrWrites);
      expect(relicSlotBtn.classList.writeCount, '[R64-REAUD-3] Steady identical frames must not rewrite relic button classList').toBe(relicClassWrites);
    } finally {
      hud.destroy();
    }
  });

  it('reuses scratchEntranceFocusPos and scratchEntranceExploreOpts in ExploreScene redrawStage explore zoom branch', () => {
    const src = readWorkspaceFile('src/scenes/ExploreScene.ts');
    const redrawStart = src.indexOf('private redrawStage(');
    expect(redrawStart).toBeGreaterThan(-1);
    const branchStart = src.indexOf("entSnap.renderScene === 'explore'", redrawStart);
    expect(branchStart).toBeGreaterThan(-1);
    const branchSlice = src.slice(branchStart, branchStart + 1400);

    expect(branchSlice).toContain('this.scratchEntranceFocusPos');
    expect(branchSlice).toContain('this.scratchEntranceExploreOpts');
    expect(branchSlice).not.toMatch(/const\s+focusPos\s*:\s*Point2D\s*=\s*\{/);
    expect(branchSlice).not.toMatch(/this\.renderExploreStage\([^)]*\{\s*dungeonView/);
    expect(branchSlice).toMatch(/finally\s*\{/);
  });
});
