/**
 * Push #48 (`R69-B9B`) — Close 16781 Visual QA Inspector R140 Top-4 Visual Polish Items:
 *  1. [R140 Top #1][P1] (`@mon-qa [QA-Vis-WhisperLineClampSliver]`): Clip `.nc-hud > .nc-whisper-bar`
 *     via `overflow: clip; overflow-clip-margin: content-box;` so clamped 3rd/4th-line ascenders
 *     never bleed into the 2px bottom padding above the bottom border.
 *  2. [R140 Top #2][P1]: Snap 720p `.nc-binding-bar > .nc-target-popover` `max-height` to `122px`
 *     inter-section gutter (0px Row-4 sliced glyphs at `scrollTop=0`) while preserving `<=132px`
 *     base rule, Push #44 unmasked 3px dashed amber border, and `<=680px` `118px` specificity guard.
 *  3. [R140 Top #3][P1]: Move 2F `spent` Stele Brazier minimap marker from `#68C3B7` circular ring
 *     (collided with `憩息` Sanctuary) to the square stone brazier family (`#A8B8D4` hollow stone
 *     square frame at 1.5px + `#E2A44F` warm ash-ember center square pip), verified across all 13
 *     vision models (Normal + Vienot/Machado/Brettel x3 + Grayscale).
 *  4. [R140 Top #4][P2]: Lift 720p compact blocked `.nc-skill-pop-desc` `line-height` from `1.32`
 *     (`15.84px * 3 = 47.52px` -> `47/48` subpixel drift) to exact integer `16px` (`3 * 16 = 48px`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { getFloorMinimapPalette } from '../src/render/floorThemes';
import { PALETTE, withAlpha } from '../src/render/palette';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { DungeonView, MinimapCellView, SteleBrazierView, UiViewModel } from '../src/ui/viewModel';

const REPO_ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractAllMediaBodies(css: string, headerPattern: RegExp): string[] {
  const bodies: string[] = [];
  let idx = 0;
  while (idx < css.length) {
    const at = css.indexOf('@media', idx);
    if (at < 0) break;
    const open = css.indexOf('{', at);
    if (open < 0) break;
    const header = css.slice(at, open).trim();
    let depth = 1;
    let pos = open + 1;
    while (pos < css.length && depth > 0) {
      if (css[pos] === '{') depth += 1;
      else if (css[pos] === '}') depth -= 1;
      pos += 1;
    }
    if (headerPattern.test(header)) {
      bodies.push(css.slice(open + 1, pos - 1));
    }
    idx = pos;
  }
  return bodies;
}

function extractExactRuleBodies(css: string, selector: string): string[] {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const re = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g');
  const out: string[] = [];
  for (const m of css.matchAll(re)) {
    if (m[1] !== undefined) out.push(m[1]);
  }
  return out;
}

// =============================================================================
// True 13-Model Vision & WCAG 2.1 Contrast Math
// (Normal + Vienot/Machado/Brettel x3 + Grayscale)
// =============================================================================
type Rgb = readonly [number, number, number];
type Mat3 = readonly [
  readonly [number, number, number],
  readonly [number, number, number],
  readonly [number, number, number],
];

const CVD_MATRICES: Readonly<Record<string, Mat3>> = {
  normal: [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ],
  vienotProtan: [
    [0.11238, 0.88762, 0.0],
    [0.11238, 0.88762, 0.0],
    [0.00401, -0.00401, 1.0],
  ],
  vienotDeutan: [
    [0.29275, 0.70725, 0.0],
    [0.29275, 0.70725, 0.0],
    [-0.02234, 0.02234, 1.0],
  ],
  vienotTritan: [
    [1.0, 0.14461, -0.14461],
    [0.0, 0.85924, 0.14076],
    [0.0, 0.85924, 0.14076],
  ],
  machadoProtan: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  machadoDeutan: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  machadoTritan: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
  brettelProtanA: [
    [0.1498, 1.19548, -0.34528],
    [0.10764, 0.84864, 0.04372],
    [0.00384, -0.0054, 1.00156],
  ],
  brettelProtanB: [
    [0.1457, 1.16172, -0.30742],
    [0.10816, 0.85291, 0.03892],
    [0.00386, -0.00524, 1.00139],
  ],
  brettelDeutanA: [
    [0.36477, 0.86381, -0.22858],
    [0.26294, 0.64245, 0.09462],
    [-0.02006, 0.02728, 0.99278],
  ],
  brettelDeutanB: [
    [0.37298, 0.88166, -0.25464],
    [0.25954, 0.63506, 0.1054],
    [-0.0198, 0.02784, 0.99196],
  ],
  brettelTritanA: [
    [1.01277, 0.13548, -0.14826],
    [-0.01243, 0.86812, 0.14431],
    [0.07589, 0.805, 0.11911],
  ],
  brettelTritanB: [
    [0.93678, 0.18979, -0.12657],
    [0.06154, 0.81526, 0.1232],
    [-0.37562, 1.12767, 0.24796],
  ],
  grayscale: [
    [0.2126, 0.7152, 0.0722],
    [0.2126, 0.7152, 0.0722],
    [0.2126, 0.7152, 0.0722],
  ],
};

function parseHexRgb(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function srgbToLinear(c255: number): number {
  const c = Math.max(0, Math.min(1, c255 / 255));
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  return (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055) * 255;
}

function simulateMat3(rgb: Rgb, m: Mat3): Rgb {
  const lr = srgbToLinear(rgb[0]);
  const lg = srgbToLinear(rgb[1]);
  const lb = srgbToLinear(rgb[2]);
  return [
    linearToSrgb(m[0][0] * lr + m[0][1] * lg + m[0][2] * lb),
    linearToSrgb(m[1][0] * lr + m[1][1] * lg + m[1][2] * lb),
    linearToSrgb(m[2][0] * lr + m[2][1] * lg + m[2][2] * lb),
  ];
}

function relativeLuminance(rgb: Rgb): number {
  return (
    0.2126 * srgbToLinear(rgb[0]) +
    0.7152 * srgbToLinear(rgb[1]) +
    0.0722 * srgbToLinear(rgb[2])
  );
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function minContrastAll13Models(fg: Rgb, bg: Rgb): number {
  let minCr = Number.POSITIVE_INFINITY;
  for (const m of Object.values(CVD_MATRICES)) {
    const cr = contrastRatio(simulateMat3(fg, m), simulateMat3(bg, m));
    if (cr < minCr) minCr = cr;
  }
  return minCr;
}

// =============================================================================
// Lightweight Fake DOM + Canvas 2D Recorder
// =============================================================================
interface CanvasDrawOp {
  readonly kind: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly lineWidth: number;
  readonly shape: 'arc' | 'poly' | 'rect';
}

class FakeCanvasContext {
  fillStyle: string = PALETTE.inkDeep;
  strokeStyle: string = PALETTE.inkDeep;
  lineWidth = 1;
  globalAlpha = 1;
  font = '12px sans-serif';
  textAlign = 'left';
  textBaseline = 'middle';
  lineCap = 'butt';
  lineJoin = 'miter';
  readonly ops: CanvasDrawOp[] = [];
  private pathShape: 'arc' | 'poly' | 'rect' = 'poly';
  private saveDepth = 0;
  private nonFiniteHits = 0;

  clearOps(): void {
    this.ops.length = 0;
  }
  getSaveDepth(): number {
    return this.saveDepth;
  }
  getNonFiniteHits(): number {
    return this.nonFiniteHits;
  }
  private checkFinite(...vals: number[]): void {
    for (const v of vals) {
      if (!Number.isFinite(v)) this.nonFiniteHits += 1;
    }
  }
  save(): void {
    this.saveDepth += 1;
  }
  restore(): void {
    this.saveDepth -= 1;
  }
  scale(x: number, y: number): void {
    this.checkFinite(x, y);
  }
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.checkFinite(a, b, c, d, e, f);
  }
  translate(x: number, y: number): void {
    this.checkFinite(x, y);
  }
  rotate(a: number): void {
    this.checkFinite(a);
  }
  setLineDash(): void {}
  beginPath(): void {
    this.pathShape = 'poly';
  }
  closePath(): void {}
  moveTo(x: number, y: number): void {
    this.checkFinite(x, y);
  }
  lineTo(x: number, y: number): void {
    this.checkFinite(x, y);
  }
  arc(x: number, y: number, r: number, s: number, e: number): void {
    this.checkFinite(x, y, r, s, e);
    this.pathShape = 'arc';
  }
  rect(x: number, y: number, w: number, h: number): void {
    this.checkFinite(x, y, w, h);
    this.pathShape = 'rect';
  }
  clip(): void {}
  fill(): void {
    this.ops.push({
      kind: 'fill',
      style: String(this.fillStyle),
      lineWidth: this.lineWidth,
      shape: this.pathShape,
    });
  }
  stroke(): void {
    this.ops.push({
      kind: 'stroke',
      style: String(this.strokeStyle),
      lineWidth: this.lineWidth,
      shape: this.pathShape,
    });
  }
  fillRect(x: number, y: number, w: number, h: number): void {
    this.checkFinite(x, y, w, h);
    this.ops.push({
      kind: 'fillRect',
      style: String(this.fillStyle),
      lineWidth: this.lineWidth,
      shape: 'rect',
    });
  }
  strokeRect(x: number, y: number, w: number, h: number): void {
    this.checkFinite(x, y, w, h);
    this.ops.push({
      kind: 'strokeRect',
      style: String(this.strokeStyle),
      lineWidth: this.lineWidth,
      shape: 'rect',
    });
  }
  clearRect(x: number, y: number, w: number, h: number): void {
    this.checkFinite(x, y, w, h);
  }
  measureText(text: string): { width: number } {
    return { width: text.length * 7 };
  }
  fillText(): void {}
  strokeText(): void {}
}

class FakeClassList {
  private readonly tokens = new Set<string>();
  constructor(private readonly owner: FakeElement) {}
  syncFrom(className: string): void {
    this.tokens.clear();
    for (const tok of className.split(/\s+/)) {
      if (tok) this.tokens.add(tok);
    }
  }
  add(...names: string[]): void {
    for (const n of names) {
      if (n) this.tokens.add(n);
    }
    this.owner._className = [...this.tokens].join(' ');
  }
  remove(...names: string[]): void {
    for (const n of names) {
      this.tokens.delete(n);
    }
    this.owner._className = [...this.tokens].join(' ');
  }
  contains(name: string): boolean {
    return this.tokens.has(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force !== undefined ? force : !this.tokens.has(name);
    if (next) this.tokens.add(name);
    else this.tokens.delete(name);
    this.owner._className = [...this.tokens].join(' ');
    return next;
  }
}

class FakeElement {
  readonly tagName: string;
  _className = '';
  readonly classList: FakeClassList;
  readonly style: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  hidden = false;
  disabled = false;
  tabIndex = -1;
  title = '';
  type = '';
  textContent = '';
  width = 0;
  height = 0;
  clientWidth = 220;
  clientHeight = 160;
  scrollWidth = 220;
  scrollHeight = 160;
  scrollTop = 0;
  scrollLeft = 0;
  private ctx2d: FakeCanvasContext | null = null;
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(this);
  }
  get className(): string {
    return this._className;
  }
  set className(val: string) {
    this._className = String(val);
    this.classList.syncFrom(this._className);
  }
  getContext(kind: string): FakeCanvasContext | null {
    if (kind !== '2d') return null;
    if (this.ctx2d === null) this.ctx2d = new FakeCanvasContext();
    return this.ctx2d;
  }
  appendChild(child: FakeElement): FakeElement {
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child);
      if (idx >= 0) child.parentElement.children.splice(idx, 1);
    }
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    if (this.parentElement) {
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
  }
  setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v));
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }
  getBoundingClientRect() {
    return {
      left: 0,
      top: 0,
      right: this.clientWidth,
      bottom: this.clientHeight,
      width: this.clientWidth,
      height: this.clientHeight,
    };
  }
  findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const found = c.findByClass(cls);
      if (found) return found;
    }
    return null;
  }
}

interface FakeDomEnv {
  readonly host: FakeElement;
  restore(): void;
}

function installFakeDom(): FakeDomEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const body = new FakeElement('body');
  const host = new FakeElement('div');
  body.appendChild(host);

  const fakeDoc = {
    body,
    activeElement: null,
    createElement: (tag: string) => new FakeElement(tag),
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: (cb: (t: number) => void) => {
      cb(16);
      return 1;
    },
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  };
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  return {
    host,
    restore() {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

function make2FDungeon(
  cells: readonly MinimapCellView[],
  steleBraziers?: readonly SteleBrazierView[],
): DungeonView {
  return {
    floor: 2,
    maxFloor: 5,
    floorTitle: '残碑回廊',
    width: 10,
    height: 10,
    playerX: 1,
    playerY: 1,
    turn: 1,
    exploredPct: 30,
    floorHostility: 0,
    chasingCount: 0,
    stairsUnlocked: true,
    cells,
    steleBraziers,
  };
}

let activeDom: FakeDomEnv | null = null;
afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// 1. R140 Top #1 [P1] (@mon-qa [QA-Vis-WhisperLineClampSliver]):
//    Content-box overflow clipping eliminates 3rd-line ascender sliver on .nc-whisper-bar
// =============================================================================
describe('[R69-B9B #1] R140 Top #1: .nc-hud > .nc-whisper-bar content-box clip eliminates 1px 3rd-line ascender sliver', () => {
  it('declares overflow: clip and overflow-clip-margin: content-box on .nc-hud > .nc-whisper-bar while keeping base & [hidden] contracts intact', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const clipBlocks = extractExactRuleBodies(css, '.nc-hud > .nc-whisper-bar');
    expect(clipBlocks.length, 'Missing .nc-hud > .nc-whisper-bar content-box clip rule').toBeGreaterThan(0);
    const clipBody = clipBlocks.join('\n');
    expect(clipBody).toMatch(/overflow:\s*clip\b/);
    expect(clipBody).toMatch(/overflow-clip-margin:\s*content-box\b/);

    // Base .nc-whisper-bar rule preserved verbatim for legacy CSS contract suites
    const baseBlocks = extractExactRuleBodies(css, '.nc-whisper-bar');
    expect(baseBlocks.length).toBeGreaterThan(0);
    expect(baseBlocks[0]!).toMatch(/padding:\s*2px\s+9px/);
    expect(baseBlocks[0]!).toMatch(/overflow:\s*hidden/);
    expect(baseBlocks[0]!).toMatch(/-webkit-line-clamp:\s*2/);
    expect(css).toMatch(/\.nc-whisper-bar\[hidden\]\s*\{[^}]*display:\s*none/);
  });
});

// =============================================================================
// 2. R140 Top #2 [P1]: 720p [T] Target Popover snaps cleanly to 122px inter-section gutter
// =============================================================================
describe('[R69-B9B #2] R140 Top #2: 720p .nc-binding-bar > .nc-target-popover snaps to 122px gutter with <=680px 118px guard', () => {
  it('snaps <=780px .nc-binding-bar > .nc-target-popover to max-height: 122px, preserves base 132px & unmasked 3px border, and restores 118px at <=680px', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const bodies780 = extractAllMediaBodies(css, /^@media\s*\(\s*max-height:\s*780px\s*\)$/);
    expect(bodies780.length).toBeGreaterThan(0);
    const block780 = bodies780.join('\n');

    // Legacy base rule preserved
    const base780 = extractExactRuleBodies(block780, '.nc-target-popover');
    expect(base780.length).toBeGreaterThan(0);
    expect(base780[0]!).toMatch(/max-height:\s*132px/);

    // Higher-specificity (0,2,0) 720p inter-section gutter snap to 122px (0px Row-4 glyph slice)
    const child780 = extractExactRuleBodies(block780, '.nc-binding-bar > .nc-target-popover');
    expect(child780.length, 'Missing <=780px .nc-binding-bar > .nc-target-popover gutter snap').toBeGreaterThan(0);
    const mh780Child = /max-height:\s*(\d+)px/.exec(child780[child780.length - 1]!);
    expect(mh780Child).not.toBeNull();
    expect(Number(mh780Child![1])).toBe(122);

    // <=680px must match (0,2,0) specificity so 1024x640 / 1280x680 strictly enforces 118px (never regresses to 122px)
    const bodies680 = extractAllMediaBodies(css, /^@media\s*\(\s*max-height:\s*680px\s*\)$/);
    expect(bodies680.length).toBeGreaterThan(0);
    const block680 = bodies680.join('\n');
    const child680 = extractExactRuleBodies(block680, '.nc-binding-bar > .nc-target-popover');
    expect(child680.length, 'Missing <=680px (0,2,0) .nc-binding-bar > .nc-target-popover 118px guard').toBeGreaterThan(0);
    const mh680Child = /max-height:\s*(\d+)px/.exec(child680[child680.length - 1]!);
    expect(mh680Child).not.toBeNull();
    expect(Number(mh680Child![1])).toBe(118);

    // Push #44 unmasked 3px dashed amber border + scroll-padding-bottom >= 10px intact
    const overflowRule = extractExactRuleBodies(css, '.nc-target-popover--overflow').join('\n');
    expect(overflowRule).toMatch(/border-bottom-style:\s*dashed/);
    expect(overflowRule).toMatch(/scroll-padding-bottom:\s*1[2-9]px/);
    expect(overflowRule).toMatch(/rgba\(14,\s*20,\s*34,\s*1\)\s*calc\(100%\s*-\s*3px\)/);
  });
});

// =============================================================================
// 3. R140 Top #3 [P1]: 2F `spent` Stele Brazier square-stone + #E2A44F ash-ember pip silhouette
// =============================================================================
describe('[R69-B9B #3] R140 Top #3: 2F spent Stele Brazier uses hollow #A8B8D4 square + #E2A44F ash-ember square pip (zero Sanctuary teal collision)', () => {
  it('draws square #A8B8D4 stone frame (1.5px) + #E2A44F square ash pip with zero #68C3B7 teal or circular ring ops, distinct from unlit/lit/Sanctuary', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm: UiViewModel = createPreviewViewModelSource('dungeon').getSnapshot();

    try {
      const cells: MinimapCellView[] = [
        { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 3, y: 3, walkable: true, fog: 'explored', marker: 'none', hasLantern: false },
      ];
      const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
      const mmCtx = minimapCanvas.getContext('2d')!;

      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make2FDungeon(cells, [{ x: 3, y: 3, state: 'spent', turnsRemaining: 0 }]),
        },
        { isPreview: false },
      );

      // Backing disc (#0B0F1A)
      expect(
        mmCtx.ops.some(
          (op) => op.kind === 'fill' && op.shape === 'arc' && op.style.toUpperCase() === PALETTE.bgAbyss.toUpperCase(),
        ),
        'spent brazier must draw #0B0F1A backing disc',
      ).toBe(true);

      // Hollow #A8B8D4 muted-slate stone square frame (polygon stroke, NOT circular arc, NOT allyTeal #68C3B7)
      expect(
        mmCtx.ops.some(
          (op) =>
            op.kind === 'stroke' &&
            op.shape === 'poly' &&
            op.style.toUpperCase() === '#A8B8D4' &&
            op.lineWidth === 1.5,
        ),
        'spent brazier must stroke hollow #A8B8D4 square stone frame at 1.5px',
      ).toBe(true);

      // Warm #E2A44F ash-ember center square pip (fillRect)
      expect(
        mmCtx.ops.some(
          (op) =>
            op.kind === 'fillRect' &&
            op.shape === 'rect' &&
            op.style.toUpperCase() === PALETTE.amberPrimary.toUpperCase(),
        ),
        'spent brazier must draw #E2A44F warm ash-ember center square pip via fillRect',
      ).toBe(true);

      // ZERO #68C3B7 Sanctuary allyTeal collision, ZERO circular ring strokes, ZERO lit radiant halo
      expect(
        mmCtx.ops.some((op) => op.style.toUpperCase() === PALETTE.allyTeal.toUpperCase()),
        'spent brazier must NEVER use #68C3B7 allyTeal (reserved for Sanctuary 憩息)',
      ).toBe(false);
      expect(
        mmCtx.ops.some((op) => op.kind === 'stroke' && op.shape === 'arc' && op.lineWidth === 1.5),
        'spent brazier must NOT stroke a 1.5px circular ring',
      ).toBe(false);
      expect(
        mmCtx.ops.some(
          (op) => op.kind === 'fill' && op.style.toUpperCase() === withAlpha(PALETTE.amberBright, 0.36).toUpperCase(),
        ),
        'spent brazier must NOT draw lit radiant halo',
      ).toBe(false);
      expect(mmCtx.getSaveDepth()).toBe(0);
      expect(mmCtx.getNonFiniteHits()).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('passes true 13-model WCAG 2.1 contrast (>=4.5:1 vs #0B0F1A, >=3.5:1 vs 2F visible/explored floors) for #A8B8D4 stone frame and #E2A44F ash-ember pip', () => {
    const backing = parseHexRgb(PALETTE.bgAbyss);
    const f2Live = getFloorMinimapPalette(2);
    const surfaces: ReadonlyArray<readonly [string, Rgb, number]> = [
      ['#0B0F1A backing', backing, 4.5],
      ['2F live visible (#222D1D)', parseHexRgb(f2Live.floorVisible), 3.5],
      ['2F spec visible (#232B1D)', parseHexRgb('#232B1D'), 3.5],
      ['2F live explored (#182115)', parseHexRgb(f2Live.floorExplored), 3.5],
      ['2F spec explored (#192014)', parseHexRgb('#192014'), 3.5],
    ];
    const spentPigments: ReadonlyArray<readonly [string, Rgb]> = [
      ['spent stone square (#A8B8D4)', parseHexRgb('#A8B8D4')],
      ['spent ash-ember pip (#E2A44F)', parseHexRgb(PALETTE.amberPrimary)],
    ];

    for (const [fgLabel, fgRgb] of spentPigments) {
      for (const [bgLabel, bgRgb, minThreshold] of surfaces) {
        const minCr = minContrastAll13Models(fgRgb, bgRgb);
        expect(
          minCr,
          `${fgLabel} vs ${bgLabel} 13-model min contrast (${minCr.toFixed(2)}:1) must be >= ${minThreshold}:1`,
        ).toBeGreaterThanOrEqual(minThreshold);
      }
    }
  });
});

// =============================================================================
// 4. R140 Top #4 [P2]: 720p compact blocked .nc-skill-pop-desc exact integer 16px line-height
// =============================================================================
describe('[R69-B9B #4] R140 Top #4: 720p compact blocked .nc-skill-pop-desc uses exact integer 16px line-height (0px 47/48 drift)', () => {
  it('sets line-height: 16px (3 * 16 = 48px integer) on 720p compact blocked .nc-skill-pop-desc while preserving base 1.18 r33/r46 rule', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const bodies780 = extractAllMediaBodies(css, /^@media\s*\(\s*max-height:\s*780px\s*\)$/);
    expect(bodies780.length).toBeGreaterThan(0);
    const block780 = bodies780.join('\n');

    // Legacy base rule preserved untouched
    expect(block780).toMatch(
      /\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s+\.nc-skill-pop-desc\s*\{[^}]*line-height:\s*1\.18/,
    );

    // Exact integer 16px line-height (3 * 16 = 48px exact, 16 / 12 = 1.333 >= 1.30)
    const compactBlockedDesc = extractExactRuleBodies(
      block780,
      '.nc-binding-bar > .nc-skill-popover--has-impact.nc-skill-popover--blocked.nc-skill-popover--impact-compact .nc-skill-pop-desc',
    );
    expect(compactBlockedDesc.length).toBeGreaterThan(0);
    const lhPx = /line-height:\s*(\d+)px\b/.exec(compactBlockedDesc[compactBlockedDesc.length - 1]!);
    expect(lhPx, 'Compact blocked 720p .nc-skill-pop-desc must declare exact integer px line-height').not.toBeNull();
    const px = Number(lhPx![1]);
    expect(px).toBe(16);
    expect(px * 3).toBe(48);
    expect(px / 12).toBeGreaterThanOrEqual(1.3);
  });
});

// =============================================================================
// 5. Global Hard Redlines across Push #48 touched files
// =============================================================================
describe('[R69-B9B #5] Global hard redlines across Push #48 touched files', () => {
  it('enforces balanced CSS braces, 780px < 660px cascade, and zero forbidden patterns', () => {
    const cleanCss = stripCssComments(readRepoFile('src/ui/styles.css'));
    expect((cleanCss.match(/\{/g) ?? []).length).toBe((cleanCss.match(/\}/g) ?? []).length);
    const idx780 = cleanCss.indexOf('@media (max-height: 780px)');
    const idx660 = cleanCss.indexOf('@media (max-height: 660px)');
    expect(idx780).toBeGreaterThan(-1);
    expect(idx660).toBeGreaterThan(idx780);
    expect(cleanCss).not.toMatch(/100vh|backdrop-filter\s*:(?!\s*none\b)|blur\(/i);

    const anyWord = ['a', 'ny'].join('');
    const anyTypePattern = new RegExp(`:\\s*${anyWord}\\b|\\bas\\s+${anyWord}\\b|<${anyWord}>`);
    const pureWhitePattern = new RegExp(`['"]#${'f'.repeat(3)}(?:${'f'.repeat(3)})?['"]`, 'i');
    const pureBlackPattern = new RegExp(`['"]#${'0'.repeat(3)}(?:${'0'.repeat(3)})?['"]`, 'i');
    const tsIgnoreToken = ['@ts', 'ignore'].join('-');
    const tsExpectToken = ['@ts', 'expect-error'].join('-');
    const eslintDisableToken = ['eslint', 'disable'].join('-');
    const mathRandomToken = ['Math', 'random'].join('.');
    const forbiddenStar = String.fromCharCode(0x2605);

    for (const rel of [
      'src/ui/hud.ts',
      'tests/r69-b9b-r140-top4-visual-polish.test.ts',
    ]) {
      const src = readRepoFile(rel);
      expect(anyTypePattern.test(src), `${rel} must not contain banned type escape`).toBe(false);
      expect(src.includes(tsIgnoreToken), `${rel} must not contain ${tsIgnoreToken}`).toBe(false);
      expect(src.includes(tsExpectToken), `${rel} must not contain ${tsExpectToken}`).toBe(false);
      expect(src.includes(eslintDisableToken), `${rel} must not contain ${eslintDisableToken}`).toBe(false);
      expect(pureWhitePattern.test(src), `${rel} must not contain pure white hex`).toBe(false);
      expect(pureBlackPattern.test(src), `${rel} must not contain pure black hex`).toBe(false);
      expect(src.includes(mathRandomToken), `${rel} must not contain ${mathRandomToken}`).toBe(false);
      expect(src.includes(forbiddenStar), `${rel} must not contain forbidden star`).toBe(false);
      expect(findForbiddenTerm(src), `${rel} must not contain forbidden terms`).toBeNull();
    }
  });
});
