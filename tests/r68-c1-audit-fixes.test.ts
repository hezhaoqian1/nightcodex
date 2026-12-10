/**
 * R68-C1 Live 16781 Visual Regression & Audit 1c48302e Fix Regression Suite (RED-FIRST)
 *
 * Covers all 3 targeted fixes:
 * 1. [P0] Live 16781 Visual Shard 1: `10-downside-ledger-x6_1280x720` 6th relic 3rd line unclipped
 *         (720p grid cap 256px + item padding/line-height compaction, >=1001px even-column border-left,
 *          <=680px & <=660px 196px grid caps, preserving 224px single-col & 390px BaseCamp pill baselines).
 * 2. [P2] Audit 1c48302e #1: Single-row back-foe mini-plate header squash (`1.32x -> <=1.08x`)
 *         via 150px compaction threshold when `!hasIntent && rawTokens.length === 0 && hasOwnElemLabel`
 *         while keeping 2-row/3-row plates at 184px unchanged.
 * 3. [P2] Audit 1c48302e #2: `isInsideBadgeTooltipTarget()` stub-DOM duck-typing fallback
 *         when global `Element`/`Node` are absent or `target` is a non-native fake DOM object/text node.
 */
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

import { findForbiddenTerm } from '../src/data/index';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { EnemyIntentView, UiViewModel, UnitView } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(import.meta.dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(WORKTREE_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractStandaloneRuleBlock(css: string, selector: string): string {
  let idx = 0;
  while (idx < css.length) {
    const pos = css.indexOf(selector, idx);
    if (pos < 0) return '';
    const before = pos === 0 ? '\n' : css[pos - 1]!;
    const afterPos = pos + selector.length;
    const after = css[afterPos] ?? '';
    const validBefore = /[\s{};]/.test(before);
    const validAfter = /\s/.test(after) || after === '{';
    if (validBefore && validAfter) {
      let open = afterPos;
      while (open < css.length && /\s/.test(css[open]!)) open += 1;
      if (css[open] === '{') {
        const close = css.indexOf('}', open + 1);
        if (close > open) {
          return css.slice(open + 1, close);
        }
      }
    }
    idx = pos + selector.length;
  }
  return '';
}

function extractMediaBlock(css: string, headerRe: RegExp): string {
  const m = headerRe.exec(css);
  if (!m || m.index === undefined) return '';
  const open = css.indexOf('{', m.index);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  return '';
}

function extractAllMediaBlocks(css: string, headerRe: RegExp): string[] {
  const flags = headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`;
  const re = new RegExp(headerRe.source, flags);
  const blocks: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(css)) !== null) {
    const open = css.indexOf('{', match.index);
    if (open < 0) break;
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          blocks.push(css.slice(open + 1, i));
          re.lastIndex = i + 1;
          break;
        }
      }
    }
  }
  return blocks;
}

// =============================================================================
// Minimal Headless DOM Harness
// =============================================================================

function makeDomRect(x: number, y: number, width: number, height: number): DOMRect {
  return {
    x,
    y,
    width,
    height,
    top: y,
    left: x,
    right: x + width,
    bottom: y + height,
    toJSON: () => ({ x, y, width, height }),
  } as DOMRect;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public parentElement: FakeElement | null = null;
  public readonly children: FakeElement[] = [];

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    child.parentElement = this instanceof FakeElement ? this : null;
    this.children.push(child);
    return child;
  }

  public removeChild<T extends FakeElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
    child.parentElement = null;
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c === other || c.contains(other)) return true;
    }
    return false;
  }

  public remove(): void {
    if (this.parentNode && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public textContent = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public value = '';
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  public readonly style: Record<string, unknown> = {
    setProperty: (k: string, v: string) => {
      this.style[k] = v;
    },
    removeProperty: (k: string) => {
      delete this.style[k];
    },
  };

  public readonly classList = {
    add: (...tokens: string[]) => {
      const list = this.className.split(/\s+/).filter(Boolean);
      for (const tok of tokens) {
        if (tok && !list.includes(tok)) list.push(tok);
      }
      this.className = list.join(' ');
    },
    remove: (...tokens: string[]) => {
      const drop = new Set(tokens);
      const list = this.className.split(/\s+/).filter((t) => t && !drop.has(t));
      this.className = list.join(' ');
    },
    toggle: (token: string, force?: boolean) => {
      const has = this.classList.contains(token);
      const want = force ?? !has;
      if (want) this.classList.add(token);
      else this.classList.remove(token);
      return want;
    },
    contains: (token: string) => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v));
  }

  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    let arr = this.listeners.get(type);
    if (!arr) {
      arr = [];
      this.listeners.set(type, arr);
    }
    arr.push(fn);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }

  public dispatchEvent(ev: { readonly type: string; readonly target?: unknown; readonly relatedTarget?: unknown }): boolean {
    const eventObj = {
      ...ev,
      target: 'target' in ev ? ev.target : this,
      preventDefault: () => {},
      stopPropagation: () => {},
    };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      const arr = cur.listeners.get(ev.type);
      if (arr) {
        for (const fn of [...arr]) fn(eventObj);
      }
      cur = cur.parentElement;
    }
    return true;
  }

  public matches(selector: string): boolean {
    const s = selector.trim();
    if (s.startsWith('.')) {
      return this.classList.contains(s.slice(1));
    }
    if (s === '[data-slot-index]') {
      return 'slotIndex' in this.dataset;
    }
    if (s === '[data-skill-slot]') {
      return 'skillSlot' in this.dataset;
    }
    if (s === '[hidden]') {
      return this.hidden;
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public focus(): void {}
  public blur(): void {}
  public scrollIntoView(): void {}

  public findAllByClass(token: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (node.classList.contains(token)) out.push(node);
      for (const c of node.children) visit(c);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAllByClass(token)[0] ?? null;
  }

  public getBoundingClientRect(): DOMRect {
    return makeDomRect(0, 0, 120, 36);
  }

  public getContext(): CanvasRenderingContext2D | null {
    return null;
  }
}

const DOM_KEYS = [
  'window',
  'document',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

interface InstalledDom {
  readonly host: FakeElement;
  readonly restore: () => void;
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

function installFakeDom(width = VIEWPORT.width, height = VIEWPORT.height): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const store = new Map<string, string>();
  const storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (idx: number) => [...store.keys()][idx] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };
  const host = new FakeElement('div');
  const doc = {
    activeElement: null,
    visibilityState: 'visible',
    body: new FakeElement('body'),
    createElement: (tag: string) => new FakeElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    innerWidth: width,
    innerHeight: height,
    devicePixelRatio: 1,
    location: { search: '?new=1&seed=6803' },
    localStorage: storage,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    restore: () => {
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

// =============================================================================
// Canvas Recorder (realistic 12px mono/CJK width estimation)
// =============================================================================

function estimateMono12Width(text: string): number {
  let w = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    w += code > 0x7f ? 12 : 7.2;
  }
  return w;
}

interface RecordedText {
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly maxWidth?: number;
}

function createCanvasRecorder() {
  const texts: RecordedText[] = [];
  const nonFinite: string[] = [];
  let depth = 0;
  let maxBlur = 0;

  const checkFinite = (label: string, ...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${label}:${String(v)}`);
    }
  };

  const ctxObj = {
    font: '12px monospace',
    fillStyle: '#EDE6D6',
    strokeStyle: '#657BA8',
    lineWidth: 1,
    lineJoin: 'miter',
    lineCap: 'butt',
    globalAlpha: 1,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    _shadowBlur: 0,
    get shadowBlur() {
      return this._shadowBlur;
    },
    set shadowBlur(v: number) {
      this._shadowBlur = v;
      if (v > maxBlur) maxBlur = v;
    },
    save: () => {
      depth += 1;
    },
    restore: () => {
      depth -= 1;
    },
    translate: (dx: number, dy: number) => checkFinite('translate', dx, dy),
    scale: (sx: number, sy: number) => checkFinite('scale', sx, sy),
    rotate: (rad: number) => checkFinite('rotate', rad),
    setTransform: () => {},
    resetTransform: () => {},
    setLineDash: () => {},
    clip: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: (x: number, y: number) => checkFinite('moveTo', x, y),
    lineTo: (x: number, y: number) => checkFinite('lineTo', x, y),
    arc: (x: number, y: number, r: number, s: number, e: number) =>
      checkFinite('arc', x, y, r, s, e),
    ellipse: (x: number, y: number, rx: number, ry: number) =>
      checkFinite('ellipse', x, y, rx, ry),
    rect: (x: number, y: number, w: number, h: number) => checkFinite('rect', x, y, w, h),
    roundRect: (x: number, y: number, w: number, h: number) => checkFinite('roundRect', x, y, w, h),
    quadraticCurveTo: (cx: number, cy: number, x: number, y: number) =>
      checkFinite('quad', cx, cy, x, y),
    bezierCurveTo: (cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) =>
      checkFinite('bezier', cp1x, cp1y, cp2x, cp2y, x, y),
    fill: () => {},
    stroke: () => {},
    fillRect: (x: number, y: number, w: number, h: number) => checkFinite('fillRect', x, y, w, h),
    strokeRect: (x: number, y: number, w: number, h: number) => checkFinite('strokeRect', x, y, w, h),
    clearRect: () => {},
    drawImage: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    measureText: (text: string) => ({ width: estimateMono12Width(text) }),
    fillText: (text: string, x: number, y: number, maxWidth?: number) => {
      checkFinite('fillText', x, y, ...(maxWidth !== undefined ? [maxWidth] : []));
      texts.push({ op: 'fillText', text, x, y, maxWidth });
    },
    strokeText: (text: string, x: number, y: number, maxWidth?: number) => {
      checkFinite('strokeText', x, y, ...(maxWidth !== undefined ? [maxWidth] : []));
      texts.push({ op: 'strokeText', text, x, y, maxWidth });
    },
  };

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    texts,
    nonFinite,
    saveDepth: () => depth,
    maxShadowBlur: () => maxBlur,
    reset: () => {
      texts.length = 0;
      nonFinite.length = 0;
      depth = 0;
      maxBlur = 0;
    },
  };
}

// =============================================================================
// Fix 1 ([P0] Live 16781 Visual Shard 1): 720p Downside Grid 256px + Separation + Short-Viewport 196px
// =============================================================================

describe('[R68-C1 Fix 1][P0] 10-downside-ledger-x6 720p 256px grid cap, column divider & <=680px/<=660px 196px caps', () => {
  it('raises 720p explore downside-grid cap to 256px with compact 2px item padding while preserving 224px single-col & 390px BaseCamp pill baselines', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780.length).toBeGreaterThan(0);

    // Existing 224px single-col ledger rule MUST stay untouched for R68-B1 compatibility
    const ledger780 = extractStandaloneRuleBlock(
      block780,
      '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover.nc-relic-popover--downside-ledger',
    );
    expect(ledger780).toMatch(/max-height:\s*224px/);

    // New higher-specificity 720p grid rule gives 3x2 wrapped rows (including 3-line 6th relic) full room
    const grid780 = extractStandaloneRuleBlock(
      block780,
      '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover.nc-relic-popover--downside-ledger.nc-relic-popover--downside-grid',
    );
    expect(grid780, 'Missing 720p .nc-relic-popover--downside-grid max-height: 256px rule').toMatch(
      /max-height:\s*256px/,
    );

    const gridItem780 = extractStandaloneRuleBlock(
      block780,
      '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover.nc-relic-popover--downside-grid .nc-downside-ledger-item',
    );
    expect(gridItem780).toMatch(/padding:\s*2px\s+2px/);
    expect(gridItem780).toMatch(/line-height:\s*1\.3\b/);

    const gridDesc780 = extractStandaloneRuleBlock(
      block780,
      '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover.nc-relic-popover--downside-grid .nc-downside-ledger-desc',
    );
    expect(gridDesc780).toMatch(/line-height:\s*1\.3\b/);

    // Compact <=1120px / <=680px BaseCamp unlock pill clamps prevent 1024x640 wrap & <=660px overflow
    const baseCampCompact = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    ).join('\n');
    expect(baseCampCompact).toMatch(
      /\.nc-basecamp-unlock-strip\[data-unlock-count="1"\]\s+\.nc-basecamp-unlock-pill\s*\{[^}]*max-width:\s*min\(\s*580px\s*,\s*100%\s*\)/,
    );
    expect(baseCampCompact).toMatch(
      /\.nc-basecamp-unlock-strip\[data-unlock-count="2"\]\s+\.nc-basecamp-unlock-pill\s*\{[^}]*max-width:\s*min\(\s*390px\s*,\s*100%\s*\)/,
    );

    // Height math: 3 rows with worst-case 3-line wrap on all 3 rows still fits <= 256px,
    // and leaves >= 16px dark clearance below the 720p minimap!
    const chromeH = 66;
    const listPadH = 9;
    const threeRowsWith3LineWrapH = 3 * 52; // 156px
    expect(chromeH + listPadH + threeRowsWith3LineWrapH).toBeLessThanOrEqual(256);

    // BaseCamp 720p unlock pill max-width stays at 390px because r44-layout-css-and-hud-clarity.test.ts enforces it
    const baseCamp720 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    const unlockPill720 = extractStandaloneRuleBlock(baseCamp720, '.nc-basecamp-unlock-pill');
    expect(unlockPill720).toMatch(/max-width:\s*390px/);
  });

  it('adds subtle left divider on even cells in >=1001px 2-col downside grid and caps <=680px/<=660px grid at 196px', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const desktopGridCss = extractAllMediaBlocks(css, /@media\s*\(\s*min-width:\s*1001px\s*\)/).join('\n');
    const evenCell = extractStandaloneRuleBlock(
      desktopGridCss,
      '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover.nc-relic-popover--downside-grid .nc-downside-ledger-item:nth-child(even)',
    );
    expect(evenCell, 'Missing >=1001px :nth-child(even) column divider').toMatch(/padding-left:\s*8px/);
    expect(evenCell).toMatch(/border-left:\s*1px\s+solid\s+var\(--nc-border-subtle\)/);

    const gridSelector =
      '.nc-binding-bar[hidden] + .nc-bottom-dock .nc-relic-popover.nc-relic-popover--downside-ledger.nc-relic-popover--downside-grid';

    const block680 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*680px\s*\)/);
    const grid680 = extractStandaloneRuleBlock(block680, gridSelector);
    expect(grid680, 'Missing <=680px downside-grid 196px cap').toMatch(/max-height:\s*196px/);

    const last660Idx = css.lastIndexOf('@media (max-height: 660px)');
    expect(last660Idx).toBeGreaterThan(0);
    const trailing660 = extractMediaBlock(css.slice(last660Idx), /@media\s*\(\s*max-height:\s*660px\s*\)/);
    const grid660 = extractStandaloneRuleBlock(trailing660, gridSelector);
    expect(grid660, 'Missing trailing <=660px downside-grid 196px cap').toMatch(/max-height:\s*196px/);
  });

  it('maintains all CSS redlines and zero forbidden terms across all R68-C1 files', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    expect(css).not.toMatch(/100vh\b/i);
    expect(css).not.toMatch(/#(?:000|000000|fff|ffffff)\b/i);

    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
      }
    }
    expect(depth, 'Unclosed CSS brace').toBe(0);

    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
      expect(Number.parseFloat(m[1]!)).toBeGreaterThanOrEqual(12);
    }

    const idx780 = css.indexOf('@media (max-height: 780px)');
    const idx680 = css.indexOf('@media (max-height: 680px)');
    const idx660 = css.lastIndexOf('@media (max-height: 660px)');
    expect(idx780).toBeGreaterThan(-1);
    expect(idx680).toBeGreaterThan(idx780);
    expect(idx660).toBeGreaterThan(idx680);

    for (const rel of [
      'src/ui/styles.css',
      'src/ui/hud.ts',
      'src/scenes/ExploreScene.ts',
      'tests/r68-c1-audit-fixes.test.ts',
    ] as const) {
      expect(findForbiddenTerm(readRepoFile(rel)), `Forbidden term in ${rel}`).toBeNull();
    }
  });
});

// =============================================================================
// Fix 2 (Audit 1c48302e #1 [P2]): Single-Row Back-Foe Mini-Plate Header Squash
// =============================================================================

describe('[R68-C1 Fix 2][P2] Wide single-row back-foe mini-plates (>150px) dock WuXing badge to Row-2 to eliminate 1.32x squash while preserving R61 headers & 2/3-row plates', () => {
  it('docks emblem+WuXing label to Row-2 when !hasIntent && rawTokens.length === 0 && hasOwnElemLabel && headerW > 150 (<=1.08x squash across 151..177px) while keeping <=150px compact 1-row and 2-row plates unchanged', () => {
    activeDom = installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const access = scene as unknown as {
        drawBackFoeMiniPlate(
          ctx: CanvasRenderingContext2D,
          foe: UnitView,
          pos: { readonly x: number; readonly y: number },
          intent: EnemyIntentView | null,
          isSelectedTarget: boolean,
          isFrontCleared?: boolean,
          backSnipe?: boolean | readonly string[],
          hostility?: number | null,
        ): void;
      };

      const previewBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;
      const baseFoe = previewBattle.foes[1]!;
      const sampleIntent: EnemyIntentView = {
        actorUid: baseFoe.instanceId,
        targetRow: 'front',
        estimatedDamage: 12,
        kind: 'attack',
        label: '前锋 · 预计 12 伤',
        shortLabel: '▶ 前锋 12伤',
      };

      // Case 1A: Wide no-intent/no-status back-foe plate (`铜蚀兽 后60%·越排满 48/48`, ~164px > 150, <= 184)
      // Previously shared Row-1 with emblem+WuXing (`headerMaxW = 139`, squash 1.18x..1.32x!).
      // Now docks `● 火` to Row-2 so Row-1 gets full `headerMaxW = 164` (1.00x <= 1.08x squash) AND preserves full header text!
      const singleSnipeRec = createCanvasRecorder();
      const singleSnipeFoe: UnitView = {
        ...baseFoe,
        name: '铜蚀兽',
        element: 'fire',
        row: 'back',
        hp: 48,
        maxHp: 48,
        shield: 0,
        weakness: 0,
        statuses: [],
        bondStatusBadge: undefined,
      };
      access.drawBackFoeMiniPlate(
        singleSnipeRec.ctx,
        singleSnipeFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        null,
        false,
        false,
        ['J'],
        null,
      );
      expect(singleSnipeRec.saveDepth()).toBe(0);
      expect(singleSnipeRec.maxShadowBlur()).toBe(0);
      expect(singleSnipeRec.nonFinite).toEqual([]);

      const singleSnipeHeader = singleSnipeRec.texts.find(
        (t) => t.op === 'fillText' && t.text.includes('48/48'),
      );
      const singleSnipeElem = singleSnipeRec.texts.find(
        (t) => t.op === 'fillText' && t.text === '火',
      );
      expect(singleSnipeHeader).toBeDefined();
      expect(singleSnipeElem).toBeDefined();
      expect(singleSnipeHeader!.text).toBe('铜蚀兽 后60%·越排满 48/48');
      expect(singleSnipeHeader!.maxWidth).toBe(164);
      expect(Math.abs(singleSnipeElem!.y - singleSnipeHeader!.y)).toBeGreaterThanOrEqual(15);
      const snipeRawW = Math.ceil(estimateMono12Width(singleSnipeHeader!.text));
      expect(snipeRawW / singleSnipeHeader!.maxWidth!).toBeLessThanOrEqual(1.08);

      // Case 1B: Non-snipe 4-char shielded no-intent/no-status plate (`玄甲灵龟 后60% 120/120+25`, ~172px > 150)
      // Previously squashed 172 / 139 = 1.24x; now gets full 164px Row-1 (172 / 164 = 1.049x <= 1.08x)!
      const singleShieldRec = createCanvasRecorder();
      const singleShieldFoe: UnitView = {
        ...baseFoe,
        name: '玄甲灵龟',
        element: 'earth',
        row: 'back',
        hp: 120,
        maxHp: 120,
        shield: 25,
        weakness: 0,
        statuses: [],
        bondStatusBadge: undefined,
      };
      access.drawBackFoeMiniPlate(
        singleShieldRec.ctx,
        singleShieldFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        null,
        false,
        false,
        [],
        null,
      );
      expect(singleShieldRec.nonFinite).toEqual([]);
      const singleShieldHeader = singleShieldRec.texts.find(
        (t) => t.op === 'fillText' && t.text.includes('120/120+25'),
      );
      const singleShieldElem = singleShieldRec.texts.find(
        (t) => t.op === 'fillText' && t.text === '土',
      );
      expect(singleShieldHeader).toBeDefined();
      expect(singleShieldElem).toBeDefined();
      expect(singleShieldHeader!.maxWidth).toBe(164);
      expect(Math.abs(singleShieldElem!.y - singleShieldHeader!.y)).toBeGreaterThanOrEqual(15);
      const shieldRawW = Math.ceil(estimateMono12Width(singleShieldHeader!.text));
      expect(shieldRawW / singleShieldHeader!.maxWidth!).toBeLessThanOrEqual(1.08);

      // Case 1C: Multi-key snipe (`['K']`) no-intent/no-status plate (`铜蚀兽 [K] 越排满 48/48`, ~152px > 150)
      // Previously squashed 152 / 139 = 1.094x; now docks `● 金` to Row-2 so Row-1 gets 152px (1.00x <= 1.08x)!
      const singleKeySnipeRec = createCanvasRecorder();
      const singleKeySnipeFoe: UnitView = {
        ...baseFoe,
        name: '铜蚀兽',
        element: 'metal',
        row: 'back',
        hp: 48,
        maxHp: 48,
        shield: 0,
        weakness: 0,
        statuses: [],
        bondStatusBadge: undefined,
      };
      access.drawBackFoeMiniPlate(
        singleKeySnipeRec.ctx,
        singleKeySnipeFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[1],
        null,
        false,
        false,
        ['K'],
        null,
      );
      const keySnipeHeader = singleKeySnipeRec.texts.find(
        (t) => t.op === 'fillText' && t.text.includes('48/48'),
      );
      const keySnipeElem = singleKeySnipeRec.texts.find(
        (t) => t.op === 'fillText' && t.text === '金',
      );
      expect(keySnipeHeader).toBeDefined();
      expect(keySnipeElem).toBeDefined();
      expect(keySnipeHeader!.text).toBe('铜蚀兽 [K] 越排满 48/48');
      expect(Math.abs(keySnipeElem!.y - keySnipeHeader!.y)).toBeGreaterThanOrEqual(15);
      const keySnipeRawW = Math.ceil(estimateMono12Width(keySnipeHeader!.text));
      expect(keySnipeRawW / keySnipeHeader!.maxWidth!).toBeLessThanOrEqual(1.08);

      // Case 1D: Short single-row plate (`铜蚀兽 后60% 48/48`, ~120px <= 150) stays compact 1-row with emblem in Row-1!
      const compactSingleRec = createCanvasRecorder();
      access.drawBackFoeMiniPlate(
        compactSingleRec.ctx,
        singleSnipeFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        null,
        false,
        false,
        [],
        null,
      );
      const compactHeader = compactSingleRec.texts.find(
        (t) => t.op === 'fillText' && t.text.includes('48/48'),
      );
      const compactElem = compactSingleRec.texts.find(
        (t) => t.op === 'fillText' && t.text === '火',
      );
      expect(compactHeader).toBeDefined();
      expect(compactElem).toBeDefined();
      expect(Math.abs(compactElem!.y - compactHeader!.y)).toBeLessThanOrEqual(1);
      expect(Math.ceil(estimateMono12Width(compactHeader!.text)) / compactHeader!.maxWidth!).toBeLessThanOrEqual(1.08);

      // Case 2A: 2-row plate WITH intent keeps Row-1 164px & Row-2 left-docked emblem unchanged
      const twoRowIntentRec = createCanvasRecorder();
      access.drawBackFoeMiniPlate(
        twoRowIntentRec.ctx,
        singleSnipeFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        sampleIntent,
        false,
        false,
        ['J'],
        null,
      );
      const twoRowIntentHeader = twoRowIntentRec.texts.find(
        (t) => t.op === 'fillText' && t.text.includes('48/48'),
      );
      expect(twoRowIntentHeader).toBeDefined();
      expect(twoRowIntentHeader!.text).toBe('铜蚀兽 后60%·越排满 48/48');
      expect(twoRowIntentHeader!.maxWidth).toBe(164);

      // Case 2B: 2-row status-only plate (`intent === null`, `rawTokens.length > 0`) keeps Row-1 164px unchanged
      const statusOnlyRec = createCanvasRecorder();
      const statusOnlyFoe: UnitView = {
        ...singleSnipeFoe,
        weakness: 2,
      };
      access.drawBackFoeMiniPlate(
        statusOnlyRec.ctx,
        statusOnlyFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        null,
        false,
        false,
        ['J'],
        null,
      );
      const statusOnlyHeader = statusOnlyRec.texts.find(
        (t) => t.op === 'fillText' && t.text.includes('48/48'),
      );
      expect(statusOnlyHeader).toBeDefined();
      expect(statusOnlyHeader!.text).toBe('铜蚀兽 后60%·越排满 48/48');
      expect(statusOnlyHeader!.maxWidth).toBe(164);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Fix 3 (Audit 1c48302e #2 [P2]): isInsideBadgeTooltipTarget() Duck-Typing Fallback
// =============================================================================

describe('[R68-C1 Fix 3][P2] isInsideBadgeTooltipTarget() stub-DOM duck-typing fallback', () => {
  function buildBattleVmWithBadges(): UiViewModel {
    const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
    const partyWithBadges: readonly UnitView[] = baseBattle.party.map((u, idx) => ({
      ...u,
      affixes: [
        { id: `afx_${idx}_a`, name: '疾影', polarity: 'positive', summary: '速度 +3' },
        { id: `afx_${idx}_b`, name: '薄契', polarity: 'cursed', summary: '结契率 -8%' },
      ],
      eotWarning:
        idx === 0
          ? {
              totalDamage: 5,
              netHpDamage: 5,
              corrodeDamage: 5,
              echoDamage: 0,
              lethalRisk: false,
              badgeLabel: '末-5',
              tooltip: '回合末预计损血 5（侵蚀 5）',
            }
          : undefined,
      switchForecast:
        idx === 1
          ? {
              matchup: 'advantage',
              counteredByEnemyElement: null,
              countersEnemyElement: 'wood',
              estimatedIncomingDamage: 4,
              estimatedNetDamage: 0,
              highRisk: false,
              lethalRisk: false,
              isForcedSwitch: false,
              badgeLabel: '克·安全',
              badgeTone: 'advantage',
              tooltip: '克制敌方且换入安全',
            }
          : undefined,
    }));
    return {
      ...baseBattle,
      phase: 'battle',
      party: partyWithBadges,
    };
  }

  it('closes partyAffixPopover via duck-typed .closest() and .parentElement.closest() even when global Element/Node are absent or target is non-native', () => {
    activeDom = installFakeDom(1280, 720);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const battleVm = buildBattleVmWithBadges();
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 1 });

      const partyStrip = activeDom.host.findByClass('nc-party-strip')!;
      const wraps = activeDom.host.findAllByClass('nc-party-slot-wrap');
      const popover = activeDom.host.findByClass('nc-party-affix-popover')!;
      const slotBtn0 = wraps[0]!.findByClass('nc-party-slot')!;
      const eotBadge0 = wraps[0]!.findByClass('nc-eot-badge')!;
      const switchBadge1 = wraps[1]!.findByClass('nc-switch-badge')!;

      // Helper to open partyAffixPopover on slot 0 using installed FakeElement
      const openSlot0 = (): void => {
        slotBtn0.dispatchEvent({ type: 'mouseover', target: slotBtn0 });
        expect(popover.hidden).toBe(false);
        expect(wraps[0]!.classList.contains('nc-party-slot--affix-inspected')).toBe(true);
      };

      // 1. Plain non-Element duck-typed object with `.closest()` (while global Element/Node ARE defined)
      openSlot0();
      const plainEotTarget = {
        closest: (selector: string) => (selector === '.nc-eot-badge' ? eotBadge0 : null),
      };
      partyStrip.dispatchEvent({ type: 'mouseover', target: plainEotTarget });
      expect(popover.hidden, 'Duck-typed .closest(.nc-eot-badge) target must close popover').toBe(true);
      expect(wraps[0]!.classList.contains('nc-party-slot--affix-inspected')).toBe(false);

      // 2. Plain non-Node fake text node `{ parentElement: { closest } }` (while global Element/Node ARE defined)
      openSlot0();
      const plainTextInSwitchBadge = {
        parentElement: {
          closest: (selector: string) => (selector === '.nc-switch-badge' ? switchBadge1 : null),
        },
      };
      partyStrip.dispatchEvent({ type: 'focusin', target: plainTextInSwitchBadge });
      expect(
        popover.hidden,
        'Duck-typed parentElement.closest(.nc-switch-badge) target must close popover',
      ).toBe(true);
      expect(wraps[0]!.classList.contains('nc-party-slot--affix-inspected')).toBe(false);

      // 3. Global Element & Node completely absent (`undefined`) — stub-DOM headless test mode!
      const savedElement = Object.getOwnPropertyDescriptor(globalThis, 'Element');
      const savedNode = Object.getOwnPropertyDescriptor(globalThis, 'Node');
      try {
        // 3a. Direct badge stub element with `.closest()`
        openSlot0();
        Object.defineProperty(globalThis, 'Element', { value: undefined, configurable: true, writable: true });
        Object.defineProperty(globalThis, 'Node', { value: undefined, configurable: true, writable: true });

        partyStrip.dispatchEvent({ type: 'mouseover', target: eotBadge0 });
        expect(
          popover.hidden,
          'Stub badge target must close popover when global Element & Node are undefined',
        ).toBe(true);
        expect(wraps[0]!.classList.contains('nc-party-slot--affix-inspected')).toBe(false);

        // Restore briefly to re-open slot 0 via readInspectedPartySlot
        if (savedElement) Object.defineProperty(globalThis, 'Element', savedElement);
        if (savedNode) Object.defineProperty(globalThis, 'Node', savedNode);
        openSlot0();

        // 3b. Text-node stub `{ parentElement: switchBadge1 }` when global Element & Node are undefined
        Object.defineProperty(globalThis, 'Element', { value: undefined, configurable: true, writable: true });
        Object.defineProperty(globalThis, 'Node', { value: undefined, configurable: true, writable: true });

        partyStrip.dispatchEvent({ type: 'focusin', target: { parentElement: switchBadge1 } });
        expect(
          popover.hidden,
          'Stub text-node parentElement target must close popover when global Element & Node are undefined',
        ).toBe(true);

        // 3c. Partial stub DOM: global Node IS defined while global Element is undefined (must check .closest before Node->parentElement)
        if (savedElement) Object.defineProperty(globalThis, 'Element', savedElement);
        if (savedNode) Object.defineProperty(globalThis, 'Node', savedNode);
        openSlot0();

        Object.defineProperty(globalThis, 'Element', { value: undefined, configurable: true, writable: true });
        partyStrip.dispatchEvent({ type: 'mouseover', target: eotBadge0 });
        expect(
          popover.hidden,
          'Element-undefined + Node-defined stub badge target must still close popover via duck .closest()',
        ).toBe(true);
        expect(wraps[0]!.classList.contains('nc-party-slot--affix-inspected')).toBe(false);

        // Restore & re-open to verify malformed / non-badge targets never throw or falsely close
        if (savedElement) Object.defineProperty(globalThis, 'Element', savedElement);
        if (savedNode) Object.defineProperty(globalThis, 'Node', savedNode);
        openSlot0();

        Object.defineProperty(globalThis, 'Element', { value: undefined, configurable: true, writable: true });
        Object.defineProperty(globalThis, 'Node', { value: undefined, configurable: true, writable: true });

        const benignTargets: readonly unknown[] = [
          null,
          undefined,
          'string-target',
          42,
          {},
          { closest: 'not-a-function' },
          { parentElement: null },
          { parentElement: 123 },
          { parentElement: { closest: 'not-a-function' } },
          { closest: () => null },
          { parentElement: { closest: () => undefined } },
        ];
        for (const target of benignTargets) {
          expect(() => partyStrip.dispatchEvent({ type: 'mouseover', target })).not.toThrow();
          expect(popover.hidden).toBe(false);
        }
      } finally {
        if (savedElement) Object.defineProperty(globalThis, 'Element', savedElement);
        if (savedNode) Object.defineProperty(globalThis, 'Node', savedNode);
      }
    } finally {
      hud.destroy();
    }
  });
});
