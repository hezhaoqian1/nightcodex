/**
 * Push #45 (`R69-B8Y`) — 2F「碑坛古炉」(`DungeonView.steleBraziers`)
 * 3-State Minimap Markers (`unlit` / `lit` / `spent`), Strict FoW + Walkable Gate,
 * Single-Read TOCTOU, <=64 Sparse-Array Cap, Last-Wins Tombstone Dedup,
 * Conditional `古炉` Legend, True 13-Model CVD Contrast, and Hard Redlines.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { getFloorMinimapPalette } from '../src/render/floorThemes';
import { PALETTE, withAlpha } from '../src/render/palette';
import { hashMinimapCells, mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  DungeonView,
  MinimapCellView,
  SteleBrazierView,
  UiViewModel,
} from '../src/ui/viewModel';

const REPO_ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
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
  getBoundingClientRect(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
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
  findAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.findAll(pred, out);
    return out;
  }
}

interface FakeDomEnv {
  readonly host: FakeElement;
  setViewport(w: number, h: number, dpr?: number): void;
  dispatchResize(): void;
  restore(): void;
}

function installFakeDom(): FakeDomEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const body = new FakeElement('body');
  const host = new FakeElement('div');
  body.appendChild(host);
  const windowListeners = new Map<string, Set<(ev: unknown) => void>>();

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
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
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
    setViewport(w: number, h: number, dpr?: number) {
      fakeWin.innerWidth = w;
      fakeWin.innerHeight = h;
      if (dpr !== undefined) fakeWin.devicePixelRatio = dpr;
    },
    dispatchResize() {
      const set = windowListeners.get('resize');
      if (set) {
        for (const fn of [...set]) fn({});
      }
    },
    restore() {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

function make2FDungeon(
  cells: readonly MinimapCellView[],
  steleBraziers?: readonly SteleBrazierView[],
  floor = 2,
): DungeonView {
  return {
    floor,
    maxFloor: 5,
    floorTitle: floor === 2 ? '残碑回廊' : '镇碑古庭',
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
// 1. 2F Stele Braziers 3-State Rendering, Strict FoW & Walkable Gate, Degradation & Legend
// =============================================================================
describe('[R69-B8Y #1] 2F Stele Braziers 3-state minimap markers, strict FoW/walkable gate, turnsRemaining degradation & conditional 古炉 legend', () => {
  it('renders distinct unlit/lit/spent silhouettes ONLY on walkable non-hidden 2F tiles, degrades invalid lit turnsRemaining to spent, and toggles conditional 古炉 legend', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm: UiViewModel = createPreviewViewModelSource('dungeon').getSnapshot();

    try {
      const cells: MinimapCellView[] = [
        { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 3, y: 3, walkable: true, fog: 'explored', marker: 'none', hasLantern: false },
        { x: 5, y: 5, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 8, y: 8, walkable: true, fog: 'hidden', marker: 'none', hasLantern: false },
      ];
      const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
      const mmCtx = minimapCanvas.getContext('2d')!;
      const legendEl = activeDom.host.findByClass('nc-minimap-legend')!;
      const brazierLegend = legendEl.findAll((el) => el.dataset.legendMarker === 'brazier')[0];
      expect(brazierLegend, 'Missing conditional brazier legend item [data-legend-marker="brazier"]').toBeDefined();
      expect(brazierLegend!.children.map((c) => c.textContent).join('')).toContain('古炉');
      expect(brazierLegend!.hidden, 'brazier legend must start hidden').toBe(true);

      // Legend icon itself should be drawn in bright lit brazier style
      const legendCanvas = brazierLegend!.children.find((c) => c.tagName === 'CANVAS');
      expect(legendCanvas, '古炉 legend item must include an icon canvas').toBeDefined();
      const legendCtx = legendCanvas!.getContext('2d')!;
      expect(
        legendCtx.ops.some((op) => op.kind === 'fill' && op.style.toUpperCase() === PALETTE.amberBright.toUpperCase()),
        '古炉 legend icon must draw lit amber diamond',
      ).toBe(true);

      // A. Only a HIDDEN brazier -> zero brazier draws, 古炉 legend stays hidden, dense OFF
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make2FDungeon(cells, [
            { x: 8, y: 8, state: 'lit', turnsRemaining: 8, lightRadius: 6 },
          ]),
        },
        { isPreview: false },
      );
      expect(brazierLegend!.hidden, 'hidden brazier must NOT reveal 古炉 legend').toBe(true);
      expect(legendEl.classList.contains('nc-minimap-legend--dense')).toBe(false);
      expect(
        mmCtx.ops.some(
          (op) =>
            op.style.toUpperCase() === '#C4D0E8' ||
            op.style.toUpperCase() === '#A8B8D4' ||
            op.style.toUpperCase() === PALETTE.allyTeal.toUpperCase(),
        ),
        'hidden brazier must NOT draw unlit or spent strokes',
      ).toBe(false);

      // Flipping hidden brazier state must NOT invalidate minimap cache or trigger redraw
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make2FDungeon(cells, [
            { x: 8, y: 8, state: 'spent', turnsRemaining: 0, lightRadius: 6 },
          ]),
        },
        { isPreview: false },
      );
      expect(mmCtx.ops.length, 'hidden brazier state change must NOT redraw minimap').toBe(0);

      // B. Revealed UNLIT brazier on explored tile (3,3) -> #0B0F1A backing + hollow #C4D0E8 square frame (1.5px, empty center), reveals 古炉 legend & --dense
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make2FDungeon(cells, [{ x: 3, y: 3, state: 'unlit' }]),
        },
        { isPreview: false },
      );
      expect(brazierLegend!.hidden, 'revealed unlit brazier must show 古炉 legend').toBe(false);
      expect(legendEl.classList.contains('nc-minimap-legend--dense'), '7 visible legend entries must enable --dense').toBe(true);
      expect(
        mmCtx.ops.some((op) => op.kind === 'fill' && op.shape === 'arc' && op.style.toUpperCase() === PALETTE.bgAbyss.toUpperCase()),
        'unlit brazier must draw #0B0F1A backing disc',
      ).toBe(true);
      expect(
        mmCtx.ops.some(
          (op) =>
            (op.kind === 'stroke' || op.kind === 'strokeRect') &&
            op.style.toUpperCase() === '#C4D0E8' &&
            op.lineWidth === 1.5,
        ),
        'unlit brazier must stroke hollow #C4D0E8 cool stone square frame at 1.5px',
      ).toBe(true);
      expect(
        mmCtx.ops.some((op) => op.kind === 'fill' && op.style.toUpperCase() === '#C4D0E8'),
        'unlit brazier must keep center hollow (no #C4D0E8 fill)',
      ).toBe(false);
      expect(
        mmCtx.ops.some(
          (op) =>
            op.style.toUpperCase() === '#A8B8D4' ||
            op.style.toUpperCase() === PALETTE.allyTeal.toUpperCase(),
        ),
        'unlit brazier must NOT draw spent #A8B8D4 stone square or Sanctuary allyTeal ring',
      ).toBe(false);

      // C. Transition same brazier (3,3) unlit -> lit (unchanged cells!) invalidates minimap cache & draws radiant halo + #0B0F1A backing + #F2C57C flame + bright core
      const litHaloStyle = withAlpha(PALETTE.amberBright, 0.36).toUpperCase();
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make2FDungeon(cells, [
            { x: 3, y: 3, state: 'lit', turnsRemaining: 8, lightRadius: 6 },
          ]),
        },
        { isPreview: false },
      );
      expect(mmCtx.ops.length, 'revealed brazier unlit->lit transition must redraw minimap').toBeGreaterThan(0);
      expect(
        mmCtx.ops.some((op) => op.kind === 'fill' && op.style.toUpperCase() === litHaloStyle),
        'lit brazier must draw warm-amber radiant halo',
      ).toBe(true);
      expect(
        mmCtx.ops.some((op) => op.kind === 'fill' && op.style.toUpperCase() === PALETTE.bgAbyss.toUpperCase()),
        'lit brazier must draw #0B0F1A backing disc',
      ).toBe(true);
      expect(
        mmCtx.ops.some((op) => op.kind === 'fill' && op.style.toUpperCase() === PALETTE.amberBright.toUpperCase()),
        'lit brazier must fill bright #F2C57C diamond/flame',
      ).toBe(true);
      expect(
        mmCtx.ops.some(
          (op) =>
            op.kind === 'fill' &&
            (op.style.toUpperCase() === PALETTE.textPrimary.toUpperCase() ||
              op.style.toUpperCase() === PALETTE.allyTeal.toUpperCase()),
        ),
        'lit brazier must fill bright spire core (#EDE6D6 or #68C3B7)',
      ).toBe(true);

      // Lit brazier with turnsRemaining omitted (undefined) stays lit
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make2FDungeon(cells, [{ x: 5, y: 5, state: 'lit' }]),
        },
        { isPreview: false },
      );
      expect(
        mmCtx.ops.some((op) => op.kind === 'fill' && op.style.toUpperCase() === litHaloStyle),
        'lit brazier with omitted turnsRemaining must remain lit',
      ).toBe(true);

      // D. Explicit SPENT brazier draws #0B0F1A backing + hollow #A8B8D4 muted-slate stone square frame (1.5px) + #E2A44F warm ash-ember square pip (no radiant halo, no Sanctuary #68C3B7 teal ring)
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
      expect(
        mmCtx.ops.some(
          (op) =>
            op.kind === 'stroke' &&
            op.shape === 'poly' &&
            op.style.toUpperCase() === '#A8B8D4' &&
            op.lineWidth === 1.5,
        ),
        'spent brazier must stroke hollow #A8B8D4 stone square frame at 1.5px',
      ).toBe(true);
      expect(
        mmCtx.ops.some(
          (op) =>
            op.kind === 'fillRect' &&
            op.shape === 'rect' &&
            op.style.toUpperCase() === PALETTE.amberPrimary.toUpperCase(),
        ),
        'spent brazier must fill #E2A44F warm ash-ember center square pip',
      ).toBe(true);
      expect(
        mmCtx.ops.some((op) => op.style.toUpperCase() === PALETTE.allyTeal.toUpperCase()),
        'spent brazier must NOT draw Sanctuary #68C3B7 allyTeal',
      ).toBe(false);
      expect(
        mmCtx.ops.some((op) => op.kind === 'fill' && op.style.toUpperCase() === litHaloStyle),
        'spent brazier must NOT draw lit radiant halo',
      ).toBe(false);

      // E. lit with turnsRemaining <= 0, fractional <1, NaN, Infinity, or unsafe integer 1e20 degrades to SPENT
      for (const badTurns of [0, -2, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 1e20]) {
        // Flip first to unlit so cache always invalidates into each test case
        hud.update(
          {
            ...baseVm,
            phase: 'explore',
            battle: null,
            dungeon: make2FDungeon(cells, [{ x: 3, y: 3, state: 'unlit' }]),
          },
          { isPreview: false },
        );
        mmCtx.clearOps();
        hud.update(
          {
            ...baseVm,
            phase: 'explore',
            battle: null,
            dungeon: make2FDungeon(cells, [
              { x: 3, y: 3, state: 'lit', turnsRemaining: badTurns },
            ]),
          },
          { isPreview: false },
        );
        expect(
          mmCtx.ops.some(
            (op) =>
              op.kind === 'stroke' &&
              op.shape === 'poly' &&
              op.style.toUpperCase() === '#A8B8D4',
          ),
          `lit(turnsRemaining=${String(badTurns)}) must degrade to spent #A8B8D4 square stone frame`,
        ).toBe(true);
        expect(
          mmCtx.ops.some(
            (op) =>
              op.kind === 'fillRect' &&
              op.style.toUpperCase() === PALETTE.amberPrimary.toUpperCase(),
          ),
          `lit(turnsRemaining=${String(badTurns)}) must degrade to spent #E2A44F ash-ember square pip`,
        ).toBe(true);
        expect(
          mmCtx.ops.some((op) => op.kind === 'fill' && op.style.toUpperCase() === litHaloStyle),
          `lit(turnsRemaining=${String(badTurns)}) must NOT draw lit radiant halo`,
        ).toBe(false);
      }

      // F. Non-walkable wall cell must NOT reveal/draw brazier, alter cache, or trigger 古炉 legend
      const wallCells: MinimapCellView[] = [
        { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 3, y: 3, walkable: false, fog: 'visible', marker: 'none', hasLantern: false },
      ];
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make2FDungeon(wallCells, [{ x: 3, y: 3, state: 'unlit' }]),
        },
        { isPreview: false },
      );
      expect(brazierLegend!.hidden, 'brazier on non-walkable wall must NOT show 古炉 legend').toBe(true);
      expect(
        mmCtx.ops.some((op) => op.style.toUpperCase() === '#C4D0E8'),
        'brazier on non-walkable wall must NOT draw unlit brazier frame',
      ).toBe(false);

      // Mutating wall brazier state must NOT redraw minimap
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make2FDungeon(wallCells, [{ x: 3, y: 3, state: 'lit', turnsRemaining: 6 }]),
        },
        { isPreview: false },
      );
      expect(mmCtx.ops.length, 'wall brazier state change must NOT invalidate minimap cache').toBe(0);

      // G. Last-wins duplicate cell overwrite (visible floor overwritten by hidden cell) hides brazier & legend
      const overwrittenCells: MinimapCellView[] = [
        { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 3, y: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 3, y: 3, walkable: true, fog: 'hidden', marker: 'none', hasLantern: false },
      ];
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make2FDungeon(overwrittenCells, [{ x: 3, y: 3, state: 'spent' }]),
        },
        { isPreview: false },
      );
      expect(brazierLegend!.hidden, 'last-wins hidden cell overwrite must keep 古炉 legend hidden').toBe(true);
      expect(
        mmCtx.ops.some(
          (op) =>
            op.style.toUpperCase() === '#A8B8D4' ||
            op.style.toUpperCase() === PALETTE.allyTeal.toUpperCase(),
        ),
        'last-wins hidden cell overwrite must NOT draw spent brazier',
      ).toBe(false);

      // H. Pass 2b draws braziers BEFORE Pass 3 Player Diamond (player standing on brazier stays on top)
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: {
            ...make2FDungeon(cells, [{ x: 3, y: 3, state: 'spent' }]),
            playerX: 3,
            playerY: 3,
          },
        },
        { isPreview: false },
      );
      const spentFrameIdx = mmCtx.ops.findIndex(
        (op) => op.kind === 'stroke' && op.shape === 'poly' && op.style.toUpperCase() === '#A8B8D4',
      );
      let lastPlayerHaloIdx = -1;
      const playerHaloStyle = withAlpha(PALETTE.amberPrimary, 0.28).toUpperCase();
      for (let idx = 0; idx < mmCtx.ops.length; idx += 1) {
        if (mmCtx.ops[idx]!.style.toUpperCase() === playerHaloStyle) {
          lastPlayerHaloIdx = idx;
        }
      }
      expect(spentFrameIdx, 'spent brazier square frame must be drawn in Pass 2b').toBeGreaterThan(-1);
      expect(
        lastPlayerHaloIdx,
        'Pass 3 Player Diamond must be drawn AFTER Pass 2b stele brazier marker',
      ).toBeGreaterThan(spentFrameIdx);

      // I. Clearing braziers hides 古炉 legend & disables --dense; resize on 2F repaints cleanly
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make2FDungeon(cells, [{ x: 3, y: 3, state: 'spent' }]),
        },
        { isPreview: false },
      );
      expect(brazierLegend!.hidden).toBe(false);
      mmCtx.clearOps();
      activeDom.setViewport(1920, 1080, 2);
      activeDom.dispatchResize();
      expect(
        mmCtx.ops.some(
          (op) => op.kind === 'stroke' && op.shape === 'poly' && op.style.toUpperCase() === '#A8B8D4',
        ),
        'viewport resize on 2F must repaint revealed brazier marker',
      ).toBe(true);

      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make2FDungeon(cells, undefined),
        },
        { isPreview: false },
      );
      expect(brazierLegend!.hidden, '古炉 legend must hide when no revealed braziers exist').toBe(true);
      expect(legendEl.classList.contains('nc-minimap-legend--dense')).toBe(false);
      expect(mmCtx.getSaveDepth()).toBe(0);
      expect(mmCtx.getNonFiniteHits()).toBe(0);
    } finally {
      hud.destroy();
    }
  });

  it('enforces strict 2F-only 0-read gate on 1F/3F..5F and fails closed on throwing dungeon.steleBraziers & item getters', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm: UiViewModel = createPreviewViewModelSource('dungeon').getSnapshot();

    try {
      const cells: MinimapCellView[] = [
        { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 3, y: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      ];
      const legendEl = activeDom.host.findByClass('nc-minimap-legend')!;
      const brazierLegend = legendEl.findAll((el) => el.dataset.legendMarker === 'brazier')[0]!;

      // Non-2F floors (1F, 3F, 4F, 5F) must incur 0 reads of dungeon.steleBraziers
      for (const nonF2Floor of [1, 3, 4, 5] as const) {
        let brazierReads = 0;
        const d: DungeonView = make2FDungeon(cells, undefined, nonF2Floor);
        Object.defineProperty(d, 'steleBraziers', {
          enumerable: true,
          get() {
            brazierReads += 1;
            return [{ x: 3, y: 3, state: 'lit', turnsRemaining: 8 }];
          },
        });
        expect(() =>
          hud.update({ ...baseVm, phase: 'explore', battle: null, dungeon: d }, { isPreview: false }),
        ).not.toThrow();
        expect(brazierReads, `${nonF2Floor}F must incur 0 reads of dungeon.steleBraziers`).toBe(0);
        expect(brazierLegend.hidden, `${nonF2Floor}F must NOT show 古炉 legend`).toBe(true);
      }

      // Throwing dungeon.steleBraziers getter on 2F fails closed without throwing
      const throwingDungeon = make2FDungeon(cells, undefined, 2);
      Object.defineProperty(throwingDungeon, 'steleBraziers', {
        enumerable: true,
        get() {
          throw new Error('hostile steleBraziers getter');
        },
      });
      expect(() =>
        hud.update({ ...baseVm, phase: 'explore', battle: null, dungeon: throwingDungeon }, { isPreview: false }),
      ).not.toThrow();
      expect(brazierLegend.hidden, 'throwing steleBraziers getter must fail closed with legend hidden').toBe(true);

      // R150-P2-1: Throwing turnsRemaining getter on lit brazier must fail closed as a last-wins tombstone (1:1 parity with tiles.ts:13079-13098)
      const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
      const mmCtx = minimapCanvas.getContext('2d')!;
      const hostileTurnsItem = { x: 3, y: 3, state: 'lit' } as SteleBrazierView;
      Object.defineProperty(hostileTurnsItem, 'turnsRemaining', {
        enumerable: true,
        get() {
          throw new Error('hostile turnsRemaining');
        },
      });
      mmCtx.clearOps();
      expect(() =>
        hud.update(
          {
            ...baseVm,
            phase: 'explore',
            battle: null,
            dungeon: make2FDungeon(cells, [hostileTurnsItem], 2),
          },
          { isPreview: false },
        ),
      ).not.toThrow();
      expect(
        brazierLegend.hidden,
        'standalone throwing turnsRemaining getter must fail closed with 古炉 legend hidden',
      ).toBe(true);
      expect(
        mmCtx.ops.some(
          (op) =>
            op.kind === 'stroke' &&
            (op.style.toUpperCase() === '#A8B8D4' ||
              op.style.toUpperCase() === PALETTE.allyTeal.toUpperCase() ||
              op.style.toUpperCase() === '#C4D0E8'),
        ),
        'standalone throwing turnsRemaining getter must not draw spent or unlit brazier strokes',
      ).toBe(false);

      // Duplicate at same coord: earlier valid unlit entry is tombstoned by later throwing turnsRemaining lit entry
      mmCtx.clearOps();
      expect(() =>
        hud.update(
          {
            ...baseVm,
            phase: 'explore',
            battle: null,
            dungeon: make2FDungeon(
              cells,
              [{ x: 3, y: 3, state: 'unlit' }, hostileTurnsItem],
              2,
            ),
          },
          { isPreview: false },
        ),
      ).not.toThrow();
      expect(
        brazierLegend.hidden,
        'duplicate coord with throwing turnsRemaining getter must tombstone earlier entry and hide 古炉 legend',
      ).toBe(true);
      expect(
        mmCtx.ops.some(
          (op) =>
            op.kind === 'stroke' &&
            (op.style.toUpperCase() === '#A8B8D4' ||
              op.style.toUpperCase() === PALETTE.allyTeal.toUpperCase() ||
              op.style.toUpperCase() === '#C4D0E8'),
        ),
        'duplicate coord tombstoned by throwing turnsRemaining must draw 0 brazier strokes',
      ).toBe(false);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 2. Single-Read TOCTOU (<=1), <=64 Sparse Cap, Last-Wins Tombstone & <=2 Cell Passes
// =============================================================================
describe('[R69-B8Y #2] Single-read TOCTOU (<=1), <=64 sparse-array cap, last-wins tombstone dedup & <=2 dungeon.cells passes', () => {
  it('reads steleBraziers & item getters <= 1 time per hud.update(), caps sparse arrays <= 64, supports last-wins tombstone dedup, and keeps dungeon.cells <= 2 passes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm: UiViewModel = createPreviewViewModelSource('dungeon').getSnapshot();

    try {
      const cells: MinimapCellView[] = [
        { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 4, y: 4, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      ];
      let cellReads = 0;
      const trackedCells = new Proxy(cells, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) cellReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });

      const bCounts = { arr: 0, x: 0, y: 0, state: 0, turnsRemaining: 0 };
      const guardedBrazier = { lightRadius: 6 } as SteleBrazierView;
      Object.defineProperty(guardedBrazier, 'x', {
        enumerable: true,
        get() {
          bCounts.x += 1;
          return bCounts.x === 1 ? 4 : -99;
        },
      });
      Object.defineProperty(guardedBrazier, 'y', {
        enumerable: true,
        get() {
          bCounts.y += 1;
          return bCounts.y === 1 ? 4 : -99;
        },
      });
      Object.defineProperty(guardedBrazier, 'state', {
        enumerable: true,
        get() {
          bCounts.state += 1;
          return bCounts.state === 1 ? 'lit' : 'unlit';
        },
      });
      Object.defineProperty(guardedBrazier, 'turnsRemaining', {
        enumerable: true,
        get() {
          bCounts.turnsRemaining += 1;
          return bCounts.turnsRemaining === 1 ? 6 : 0;
        },
      });

      const dungeon = make2FDungeon(trackedCells, undefined, 2);
      Object.defineProperty(dungeon, 'steleBraziers', {
        enumerable: true,
        get() {
          bCounts.arr += 1;
          return bCounts.arr === 1 ? [guardedBrazier] : [];
        },
      });

      const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
      const mmCtx = minimapCanvas.getContext('2d')!;
      mmCtx.clearOps();
      expect(() =>
        hud.update({ ...baseVm, phase: 'explore', battle: null, dungeon }, { isPreview: false }),
      ).not.toThrow();
      expect(bCounts.arr, 'dungeon.steleBraziers read <= 1').toBeLessThanOrEqual(1);
      expect(bCounts.x, 'brazier.x read <= 1').toBeLessThanOrEqual(1);
      expect(bCounts.y, 'brazier.y read <= 1').toBeLessThanOrEqual(1);
      expect(bCounts.state, 'brazier.state read <= 1').toBeLessThanOrEqual(1);
      expect(bCounts.turnsRemaining, 'brazier.turnsRemaining read <= 1').toBeLessThanOrEqual(1);
      expect(
        mmCtx.ops.some(
          (op) => op.kind === 'fill' && op.style.toUpperCase() === withAlpha(PALETTE.amberBright, 0.36).toUpperCase(),
        ),
        'renderMinimap must reuse single-read preCollectedBraziers snapshot and draw lit halo',
      ).toBe(true);
      expect(cellReads, 'dungeon.cells scanned <= 2 passes total on first render').toBeLessThanOrEqual(
        cells.length * 2,
      );

      // Cache hit with new dungeon shell & identical cells/braziers scans <= 1 pass of dungeon.cells
      cellReads = 0;
      const steadyDungeon = make2FDungeon(trackedCells, [{ x: 4, y: 4, state: 'lit', turnsRemaining: 6 }], 2);
      hud.update({ ...baseVm, phase: 'explore', battle: null, dungeon: steadyDungeon }, { isPreview: false });
      expect(cellReads, 'cache-hit dungeon.cells scanned <= 1 pass').toBeLessThanOrEqual(cells.length);

      // Sparse 1e7 array cap: <= 64 index reads, < 20ms, zero throw
      const sparseBraziers = new Array<SteleBrazierView>(10_000_000);
      sparseBraziers[0] = { x: 4, y: 4, state: 'unlit' };
      let sparseReads = 0;
      const proxiedSparse = new Proxy(sparseBraziers, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) sparseReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
      const t0 = performance.now();
      expect(() =>
        hud.update(
          {
            ...baseVm,
            phase: 'explore',
            battle: null,
            dungeon: make2FDungeon(cells, proxiedSparse, 2),
          },
          { isPreview: false },
        ),
      ).not.toThrow();
      expect(sparseReads, 'sparse steleBraziers index reads must be capped <= 64').toBeLessThanOrEqual(64);
      expect(performance.now() - t0).toBeLessThan(50);

      // Valid last-wins duplicate at (4,4): unlit followed by lit must draw lit (not unlit #C4D0E8 stroke)
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make2FDungeon(
            cells,
            [
              { x: 4, y: 4, state: 'unlit' },
              { x: 4, y: 4, state: 'lit', turnsRemaining: 5 },
            ],
            2,
          ),
        },
        { isPreview: false },
      );
      expect(
        mmCtx.ops.some(
          (op) => op.kind === 'fill' && op.style.toUpperCase() === withAlpha(PALETTE.amberBright, 0.36).toUpperCase(),
        ),
        'valid last-wins duplicate at (4,4) must render final lit state',
      ).toBe(true);
      expect(
        mmCtx.ops.some((op) => op.kind === 'stroke' && op.style.toUpperCase() === '#C4D0E8'),
        'valid last-wins duplicate at (4,4) must NOT draw superseded unlit stroke',
      ).toBe(false);

      // Last-wins tombstone: invalid duplicate at same (4,4) clears earlier valid brazier so 古炉 legend hides
      const legendEl = activeDom.host.findByClass('nc-minimap-legend')!;
      const brazierLegend = legendEl.findAll((el) => el.dataset.legendMarker === 'brazier')[0]!;
      expect(brazierLegend.hidden).toBe(false);

      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make2FDungeon(
            cells,
            [
              { x: 4, y: 4, state: 'lit', turnsRemaining: 5 },
              { x: 4, y: 4, state: 'invalid_state' as SteleBrazierView['state'] },
            ],
            2,
          ),
        },
        { isPreview: false },
      );
      expect(brazierLegend.hidden, 'invalid last-wins duplicate at (4,4) must tombstone earlier brazier').toBe(true);

      // Hostile throwing state getter at same (4,4) also tombstones earlier valid brazier
      const throwingDup = { x: 4, y: 4 } as SteleBrazierView;
      Object.defineProperty(throwingDup, 'state', {
        enumerable: true,
        get() {
          throw new Error('hostile state getter');
        },
      });
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make2FDungeon(cells, [{ x: 4, y: 4, state: 'unlit' }, throwingDup], 2),
        },
        { isPreview: false },
      );
      expect(brazierLegend.hidden, 'throwing duplicate state getter at (4,4) must tombstone earlier brazier').toBe(true);

      // Pure hashMinimapCells standalone contract unchanged
      expect(hashMinimapCells(cells, 10, 10)).toBeTypeOf('number');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 3. True 13-Model Vision & WCAG 2.1 Contrast + Global Hard Redlines
// =============================================================================
describe('[R69-B8Y #3] True 13-model WCAG contrast & global hard redlines', () => {
  it('clears >= 4.5:1 vs #0B0F1A backing disc and >= 3.5:1 vs 2F floors (#232B1D, #192014 & live floorThemes 2F palette) across all 13 vision models', () => {
    const backing = parseHexRgb(PALETTE.bgAbyss);
    const f2SpecVisible = parseHexRgb('#232B1D');
    const f2SpecExplored = parseHexRgb('#192014');
    const f2Live = getFloorMinimapPalette(2);
    const f2LiveVisible = parseHexRgb(f2Live.floorVisible);
    const f2LiveExplored = parseHexRgb(f2Live.floorExplored);

    const pigments: ReadonlyArray<readonly [string, Rgb]> = [
      ['unlit stone (#C4D0E8)', parseHexRgb('#C4D0E8')],
      ['lit flame (#F2C57C)', parseHexRgb(PALETTE.amberBright)],
      ['lit spire core (#EDE6D6)', parseHexRgb(PALETTE.textPrimary)],
      ['spent stone square (#A8B8D4)', parseHexRgb('#A8B8D4')],
      ['spent ash-ember pip (#E2A44F)', parseHexRgb(PALETTE.amberPrimary)],
    ];

    for (const [label, col] of pigments) {
      expect(minContrastAll13Models(col, backing), `${label} vs #0B0F1A`).toBeGreaterThanOrEqual(4.5);
      expect(minContrastAll13Models(col, f2SpecVisible), `${label} vs 2F #232B1D`).toBeGreaterThanOrEqual(3.5);
      expect(minContrastAll13Models(col, f2SpecExplored), `${label} vs 2F #192014`).toBeGreaterThanOrEqual(3.5);
      expect(minContrastAll13Models(col, f2LiveVisible), `${label} vs live 2F floorVisible`).toBeGreaterThanOrEqual(3.5);
      expect(minContrastAll13Models(col, f2LiveExplored), `${label} vs live 2F floorExplored`).toBeGreaterThanOrEqual(3.5);
    }
  });

  it('enforces all global hard redlines across src/ui/hud.ts and tests/r69-b8y-2f-brazier-minimap.test.ts', () => {
    const files = ['src/ui/hud.ts', 'tests/r69-b8y-2f-brazier-minimap.test.ts'] as const;
    const anyWord = ['a', 'ny'].join('');
    const anyTypePattern = new RegExp(`:\\s*${anyWord}\\b|\\bas\\s+${anyWord}\\b|<${anyWord}>`);
    const pureWhitePattern = new RegExp(`['"]#${'f'.repeat(3)}(?:${'f'.repeat(3)})?['"]`, 'i');
    const pureBlackPattern = new RegExp(`['"]#${'0'.repeat(3)}(?:${'0'.repeat(3)})?['"]`, 'i');
    const tsIgnoreToken = ['@ts', 'ignore'].join('-');
    const tsExpectToken = ['@ts', 'expect-error'].join('-');
    const eslintDisableToken = ['eslint', 'disable'].join('-');
    const mathRandomToken = ['Math', 'random'].join('.');

    for (const relPath of files) {
      const src = readRepoFile(relPath);
      expect(anyTypePattern.test(src), `${relPath} must not contain banned type escape`).toBe(false);
      expect(src.includes(tsIgnoreToken), `${relPath} must not contain ${tsIgnoreToken}`).toBe(false);
      expect(src.includes(tsExpectToken), `${relPath} must not contain ${tsExpectToken}`).toBe(false);
      expect(src.includes(eslintDisableToken), `${relPath} must not contain ${eslintDisableToken}`).toBe(false);
      expect(pureWhitePattern.test(src), `${relPath} must not contain pure white hex`).toBe(false);
      expect(pureBlackPattern.test(src), `${relPath} must not contain pure black hex`).toBe(false);
      expect(src.includes(mathRandomToken), `${relPath} must not contain ${mathRandomToken}`).toBe(false);
      expect(findForbiddenTerm(src), `${relPath} must not contain forbidden terms`).toBeNull();
    }

    const hudSrc = readRepoFile('src/ui/hud.ts');
    expect(hudSrc.includes('shadowBlur'), 'src/ui/hud.ts must not use shadowBlur').toBe(false);
    expect(hudSrc.includes('JSON.stringify'), 'src/ui/hud.ts must not use JSON.stringify').toBe(false);
    for (const m of hudSrc.matchAll(/(?:from\s+|import\s*\(?)\s*['"]([^'"]+)['"]/g)) {
      const spec = m[1] ?? '';
      const deepSim = /(?:^|\/)sim\/(.+)$/.exec(spec);
      if (deepSim !== null) {
        expect(deepSim[1], `src/ui/hud.ts has forbidden deep sim import "${spec}"`).toBe('index');
      }
    }
  });
});
