/**
 * Push #43 (`R69-B8W`) — 1F Courtyard Hearths 3-State Minimap Markers,
 * 09-boss-battle@1080p Charge-Strip Target Pill Contrast, and 02-base-camp 1px Glyph Clip Cleanup.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { drawBossHudBar, type BossStageHudView } from '../src/render/bossStage';
import { PALETTE } from '../src/render/palette';
import { mountHud, hashMinimapCells } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  CourtyardHearthView,
  DungeonView,
  MinimapCellView,
  UiViewModel,
} from '../src/ui/viewModel';

const REPO_ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

// =============================================================================
// True 13-Model Vision & WCAG 2.1 Contrast Math (Normal + Vienot/Machado/Brettel x3 + Grayscale)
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

function blendOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  const a = Math.max(0, Math.min(1, alpha));
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
  ];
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
// Lightweight Fake DOM + Canvas 2D Call Recorder
// =============================================================================
interface CanvasDrawOp {
  readonly kind: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly lineWidth: number;
}

class FakeCanvasContext {
  fillStyle = '#000000';
  strokeStyle = '#000000';
  lineWidth = 1;
  globalAlpha = 1;
  font = '12px sans-serif';
  textAlign = 'left';
  textBaseline = 'middle';
  lineCap = 'butt';
  lineJoin = 'miter';
  readonly ops: CanvasDrawOp[] = [];
  clearOps(): void {
    this.ops.length = 0;
  }
  save(): void {}
  restore(): void {}
  scale(): void {}
  setTransform(): void {}
  translate(): void {}
  rotate(): void {}
  setLineDash(): void {}
  beginPath(): void {}
  closePath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  arc(): void {}
  rect(): void {}
  clip(): void {}
  fill(): void {
    this.ops.push({ kind: 'fill', style: String(this.fillStyle), lineWidth: this.lineWidth });
  }
  stroke(): void {
    this.ops.push({ kind: 'stroke', style: String(this.strokeStyle), lineWidth: this.lineWidth });
  }
  fillRect(): void {
    this.ops.push({ kind: 'fillRect', style: String(this.fillStyle), lineWidth: this.lineWidth });
  }
  strokeRect(): void {
    this.ops.push({ kind: 'strokeRect', style: String(this.strokeStyle), lineWidth: this.lineWidth });
  }
  clearRect(): void {}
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
    return { left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight, width: this.clientWidth, height: this.clientHeight };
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
      void cb;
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

function make1FDungeon(
  cells: readonly MinimapCellView[],
  courtyardHearths?: readonly CourtyardHearthView[],
): DungeonView {
  return {
    floor: 1,
    maxFloor: 5,
    floorTitle: '残灯古庭',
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
    courtyardHearths,
  };
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

let activeDom: FakeDomEnv | null = null;
afterEach(() => {
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// 1. 1F Courtyard Hearths (`DungeonView.courtyardHearths`) 3-State Minimap + FoW + TOCTOU
// =============================================================================
describe('[R69-B8W #1] 1F Courtyard Hearths 3-state minimap markers, strict FoW, single-read TOCTOU, <=64 cap & conditional legend', () => {
  it('renders distinct dim/kindled/embers markers ONLY on non-hidden tiles, degrades non-positive kindled to embers, and toggles conditional 残炉 legend', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm: UiViewModel = createPreviewViewModelSource('dungeon').getSnapshot();

    try {
      const cells: MinimapCellView[] = [
        { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 3, y: 3, walkable: true, fog: 'explored', marker: 'none', hasLantern: false },
        { x: 5, y: 5, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 7, y: 7, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 8, y: 8, walkable: true, fog: 'hidden', marker: 'none', hasLantern: false },
      ];
      const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
      const mmCtx = minimapCanvas.getContext('2d')!;
      const legendEl = activeDom.host.findByClass('nc-minimap-legend')!;
      const hearthLegend = legendEl.findAll((el) => el.dataset.legendMarker === 'hearth')[0];
      expect(hearthLegend, 'Missing conditional hearth legend item').toBeDefined();

      // A. Only a HIDDEN hearth -> zero hearth strokes, hearth legend hidden, zero FoW leak
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make1FDungeon(cells, [
            { id: 'h-hidden', x: 8, y: 8, state: 'kindled', turnsRemaining: 8, kindledRadius: 5, emberRadius: 3 },
          ]),
        },
        { isPreview: false },
      );
      expect(hearthLegend!.hidden, 'hidden hearth must NOT reveal 残炉 legend').toBe(true);
      expect(
        mmCtx.ops.some((op) => op.style.toUpperCase() === '#C4D0E8'),
        'hidden hearth must NOT draw dim stone ring',
      ).toBe(false);

      // Flipping hidden hearth state must NOT invalidate minimap cache or trigger redraw
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make1FDungeon(cells, [
            { id: 'h-hidden', x: 8, y: 8, state: 'embers', turnsRemaining: 0, kindledRadius: 5, emberRadius: 3 },
          ]),
        },
        { isPreview: false },
      );
      expect(mmCtx.ops.length, 'hidden hearth state change must NOT redraw minimap').toBe(0);

      // B. Revealed dim hearth on explored tile (3,3) -> draws #C4D0E8 hollow stone rim & reveals 残炉 legend
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make1FDungeon(cells, [
            { id: 'h-dim', x: 3, y: 3, state: 'dim', turnsRemaining: 0, kindledRadius: 5, emberRadius: 3 },
          ]),
        },
        { isPreview: false },
      );
      expect(hearthLegend!.hidden, 'revealed dim hearth must show 残炉 legend').toBe(false);
      expect(
        mmCtx.ops.some((op) => op.kind === 'stroke' && op.style.toUpperCase() === '#C4D0E8'),
        'dim hearth must stroke #C4D0E8 hollow stone rim',
      ).toBe(true);

      // C. Transition same hearth (3,3) dim -> kindled (unchanged cells!) invalidates minimap cache & draws radiant amber flame + #EDE6D6 hot core
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make1FDungeon(cells, [
            { id: 'h-dim', x: 3, y: 3, state: 'kindled', turnsRemaining: 8, kindledRadius: 5, emberRadius: 3 },
          ]),
        },
        { isPreview: false },
      );
      expect(mmCtx.ops.length, 'revealed hearth dim->kindled transition must redraw minimap').toBeGreaterThan(0);
      expect(
        mmCtx.ops.some((op) => op.kind === 'fill' && op.style.toUpperCase() === PALETTE.textPrimary.toUpperCase()),
        'kindled hearth must draw bright #EDE6D6 hot flame core',
      ).toBe(true);

      // D. kindled with turnsRemaining: 0 degrades to embers (#E2A44F ring, no #EDE6D6 hot core) matching tiles.ts
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make1FDungeon(cells, [
            { id: 'h-dim', x: 3, y: 3, state: 'kindled', turnsRemaining: 0, kindledRadius: 5, emberRadius: 3 },
          ]),
        },
        { isPreview: false },
      );
      expect(
        mmCtx.ops.some((op) => op.kind === 'stroke' && op.style.toUpperCase() === PALETTE.amberPrimary.toUpperCase()),
        'degraded kindled(turnsRemaining=0) hearth must render embers #E2A44F ring',
      ).toBe(true);
      expect(
        mmCtx.ops.some((op) => op.kind === 'fill' && op.style.toUpperCase() === PALETTE.textPrimary.toUpperCase()),
        'degraded embers hearth must NOT draw kindled hot white core',
      ).toBe(false);

      // E. Descending to floor without hearths hides 残炉 legend again
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make1FDungeon(cells, undefined),
        },
        { isPreview: false },
      );
      expect(hearthLegend!.hidden, 'hearth legend must hide when no revealed hearths exist').toBe(true);

      // F. [R148-P2-1] Unsafe large finite turnsRemaining (1e20) degrades kindled -> embers matching tiles.ts:14166
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make1FDungeon(cells, [
            { id: 'h-unsafe-int', x: 3, y: 3, state: 'kindled', turnsRemaining: 1e20, kindledRadius: 5, emberRadius: 3 },
          ]),
        },
        { isPreview: false },
      );
      expect(
        mmCtx.ops.some((op) => op.kind === 'stroke' && op.style.toUpperCase() === PALETTE.amberPrimary.toUpperCase()),
        'unsafe finite turnsRemaining (1e20) must degrade kindled -> embers',
      ).toBe(true);
      expect(
        mmCtx.ops.some((op) => op.kind === 'fill' && op.style.toUpperCase() === PALETTE.textPrimary.toUpperCase()),
        'unsafe finite turnsRemaining (1e20) must NOT draw kindled hot core',
      ).toBe(false);

      // G. [R148-P2-2] Non-walkable wall cell must NOT reveal/draw hearth or trigger 残炉 legend matching tiles.ts:14308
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
          dungeon: make1FDungeon(wallCells, [
            { id: 'h-wall', x: 3, y: 3, state: 'dim', turnsRemaining: 0, kindledRadius: 5, emberRadius: 3 },
          ]),
        },
        { isPreview: false },
      );
      expect(hearthLegend!.hidden, 'hearth on non-walkable wall must NOT show 残炉 legend').toBe(true);
      expect(
        mmCtx.ops.some((op) => op.kind === 'stroke' && op.style.toUpperCase() === '#C4D0E8'),
        'hearth on non-walkable wall must NOT draw dim hearth rim',
      ).toBe(false);

      // H. [R148-P1-2] Non-1F floors (2F..5F) must NEVER read dungeon.courtyardHearths or draw hearths / show 残炉 legend
      let f2HearthReads = 0;
      const f2Dungeon: DungeonView = {
        ...make1FDungeon(cells),
        floor: 2,
        floorTitle: '残碑回廊',
      };
      Object.defineProperty(f2Dungeon, 'courtyardHearths', {
        enumerable: true,
        get() {
          f2HearthReads += 1;
          return [{ id: 'h-f2', x: 3, y: 3, state: 'kindled', turnsRemaining: 8, kindledRadius: 5, emberRadius: 3 }];
        },
      });
      mmCtx.clearOps();
      expect(() => hud.update({ ...baseVm, phase: 'explore', battle: null, dungeon: f2Dungeon }, { isPreview: false })).not.toThrow();
      expect(f2HearthReads, '2F must incur 0 reads of dungeon.courtyardHearths').toBe(0);
      expect(hearthLegend!.hidden, '2F must NOT show 残炉 legend').toBe(true);

      // I. [R148-P1-2] Throwing dungeon.courtyardHearths getter on 1F must fail closed without throwing
      const throwingDungeon: DungeonView = make1FDungeon(cells);
      Object.defineProperty(throwingDungeon, 'courtyardHearths', {
        enumerable: true,
        get() {
          throw new Error('hostile courtyardHearths getter');
        },
      });
      expect(() =>
        hud.update({ ...baseVm, phase: 'explore', battle: null, dungeon: throwingDungeon }, { isPreview: false }),
      ).not.toThrow();
      expect(hearthLegend!.hidden, 'throwing courtyardHearths getter must fail closed with legend hidden').toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('single-reads courtyardHearths & item getters (<=1), enforces <=64 sparse-array cap, supports last-wins tombstone dedup, and keeps dungeon.cells <= 2 passes', () => {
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

      const hCounts = { arr: 0, x: 0, y: 0, state: 0, turnsRemaining: 0 };
      const guardedHearth = { id: 'h-guarded', kindledRadius: 5, emberRadius: 3 } as CourtyardHearthView;
      Object.defineProperty(guardedHearth, 'x', {
        enumerable: true,
        get() {
          hCounts.x += 1;
          return hCounts.x === 1 ? 4 : -99;
        },
      });
      Object.defineProperty(guardedHearth, 'y', {
        enumerable: true,
        get() {
          hCounts.y += 1;
          return hCounts.y === 1 ? 4 : -99;
        },
      });
      Object.defineProperty(guardedHearth, 'state', {
        enumerable: true,
        get() {
          hCounts.state += 1;
          return hCounts.state === 1 ? 'kindled' : 'dim';
        },
      });
      Object.defineProperty(guardedHearth, 'turnsRemaining', {
        enumerable: true,
        get() {
          hCounts.turnsRemaining += 1;
          return hCounts.turnsRemaining === 1 ? 6 : 0;
        },
      });

      const dungeon = make1FDungeon(trackedCells);
      Object.defineProperty(dungeon, 'courtyardHearths', {
        enumerable: true,
        get() {
          hCounts.arr += 1;
          return hCounts.arr === 1 ? [guardedHearth] : [];
        },
      });

      expect(() => hud.update({ ...baseVm, phase: 'explore', battle: null, dungeon }, { isPreview: false })).not.toThrow();
      expect(hCounts.arr, 'dungeon.courtyardHearths read <= 1').toBeLessThanOrEqual(1);
      expect(hCounts.x, 'hearth.x read <= 1').toBeLessThanOrEqual(1);
      expect(hCounts.y, 'hearth.y read <= 1').toBeLessThanOrEqual(1);
      expect(hCounts.state, 'hearth.state read <= 1').toBeLessThanOrEqual(1);
      expect(hCounts.turnsRemaining, 'hearth.turnsRemaining read <= 1').toBeLessThanOrEqual(1);
      expect(cellReads, 'dungeon.cells scanned <= 2 passes total').toBeLessThanOrEqual(cells.length * 2);

      // Sparse 1e7 array cap: <= 64 index reads, < 20ms, zero throw
      const sparseHearths = new Array<CourtyardHearthView>(10_000_000);
      sparseHearths[0] = { id: 'h0', x: 4, y: 4, state: 'dim', turnsRemaining: 0, kindledRadius: 5, emberRadius: 3 };
      let sparseReads = 0;
      const proxiedSparse = new Proxy(sparseHearths, {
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
            dungeon: make1FDungeon(cells, proxiedSparse),
          },
          { isPreview: false },
        ),
      ).not.toThrow();
      expect(sparseReads, 'sparse courtyardHearths index reads must be capped <= 64').toBeLessThanOrEqual(64);
      expect(performance.now() - t0).toBeLessThan(20);

      // Last-wins tombstone: invalid duplicate at same (4,4) clears earlier valid hearth so 残炉 legend hides
      const legendEl = activeDom.host.findByClass('nc-minimap-legend')!;
      const hearthLegend = legendEl.findAll((el) => el.dataset.legendMarker === 'hearth')[0]!;
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make1FDungeon(cells, [
            { id: 'h-ok', x: 4, y: 4, state: 'kindled', turnsRemaining: 5, kindledRadius: 5, emberRadius: 3 },
            { id: 'h-bad', x: 4, y: 4, state: 'invalid_state' as CourtyardHearthView['state'], turnsRemaining: 0, kindledRadius: 5, emberRadius: 3 },
          ]),
        },
        { isPreview: false },
      );
      expect(hearthLegend.hidden, 'invalid last-wins duplicate at (4,4) must tombstone earlier hearth').toBe(true);

      // Pure hashMinimapCells standalone contract unchanged
      expect(hashMinimapCells(cells, 10, 10)).toBeTypeOf('number');
    } finally {
      hud.destroy();
    }
  });

  it('clears >= 4.5:1 vs #0B0F1A backing disc and >= 3.5:1 vs 1F visible floor (#1F2940) across all 13 vision models for all 3 hearth states', () => {
    const backing = parseHexRgb(PALETTE.inkDeep);
    const floor1F = parseHexRgb(PALETTE.bgElevated);
    const dimStone = parseHexRgb('#C4D0E8');
    const kindledAmber = parseHexRgb(PALETTE.amberBright);
    const embersOchre = parseHexRgb(PALETTE.amberPrimary);

    for (const [label, col] of [
      ['dim (#C4D0E8)', dimStone],
      ['kindled (#F2C57C)', kindledAmber],
      ['embers (#E2A44F)', embersOchre],
    ] as const) {
      expect(minContrastAll13Models(col, backing), `${label} vs inkDeep`).toBeGreaterThanOrEqual(4.5);
      expect(minContrastAll13Models(col, floor1F), `${label} vs 1F floor`).toBeGreaterThanOrEqual(3.5);
    }
  });
});

// =============================================================================
// 2. 09-boss-battle@1080p Charge-Strip `[全阵]` Target Pill Contrast
// =============================================================================
describe('[R69-B8W #2] Boss charge-strip target pill ([全阵]) border contrast at 1080p bilinear scale', () => {
  it('strokes the charge-strip target pill with #BACFF2 at >= 2.0px (>= 4.5:1 across all 13 vision models even under 1.5x bilinear dilution)', () => {
    const ctx = new FakeCanvasContext();
    const bossView: BossStageHudView = {
      archetypeId: 'f3_abyss',
      bossName: '渊蚀兽',
      bossTitle: '渊蚀守坛',
      clan: 'corrode',
      element: 'water',
      hp: 80,
      maxHp: 100,
      shield: 30,
      phase: 1,
      maxPhases: 2,
      phaseTitle: '渊潮凝盾',
      phaseThresholdsBp: [5000],
      weakness: 1,
      enrageStacks: 0,
      effectiveHostility: 15,
      statuses: [],
      isSelectedTarget: true,
      hasLivingAdds: false,
      charge: {
        ultimateId: 'abyss_deluge',
        ultimateName: '渊潮覆坛',
        element: 'water',
        remainingTurns: 1,
        interruptLabel: '打断：击破护盾',
        targetSummary: '全阵',
        targetRow: 'all',
        pierceShield: false,
      },
      intentSummary: null,
    };

    drawBossHudBar(ctx as unknown as CanvasRenderingContext2D, bossView, 0.5, false, 1280);
    const targetPillStroke = ctx.ops.find(
      (op) => op.kind === 'stroke' && op.style.toUpperCase() === '#BACFF2' && op.lineWidth >= 2.0,
    );
    expect(
      targetPillStroke,
      'Charge-strip target pill ([全阵]) must stroke #BACFF2 at lineWidth >= 2.0',
    ).toBeDefined();

    // Verify 13-model contrast over crimson-tinted charge strip (#26273B) both direct & 0.67 bilinear coverage
    const chargeStripBg = blendOver(parseHexRgb(PALETTE.dangerCoral), 0.1, parseHexRgb(PALETTE.bgPanel));
    const pillBorder = parseHexRgb('#BACFF2');
    const pillBorderBilinear = blendOver(pillBorder, 0.67, chargeStripBg);
    expect(minContrastAll13Models(pillBorder, chargeStripBg), 'direct 13-model').toBeGreaterThanOrEqual(7.5);
    expect(
      minContrastAll13Models(pillBorderBilinear, chargeStripBg),
      '1.5x bilinear 13-model',
    ).toBeGreaterThanOrEqual(4.5);
  });
});

// =============================================================================
// 3. 02-base-camp 1px Vertical CJK Glyph Clip Cleanup & Global Hard Redlines
// =============================================================================
describe('[R69-B8W #3 & #4] BaseCamp 1px vertical glyph clip cleanup & hard redlines', () => {
  it('lifts .nc-basecamp-slot-name and .nc-basecamp-unlock-detail line-height to >= 1.35 to eliminate 1px CJK glyph clipping', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const slotNameMatch = /\.nc-basecamp-slot-name\s*\{([^}]*)\}/.exec(css);
    expect(slotNameMatch, 'Missing .nc-basecamp-slot-name rule').not.toBeNull();
    const slotLhMatch = /line-height:\s*([0-9.]+)/.exec(slotNameMatch![1]!);
    expect(slotLhMatch, 'Missing line-height on .nc-basecamp-slot-name').not.toBeNull();
    expect(Number(slotLhMatch![1])).toBeGreaterThanOrEqual(1.35);

    const detailMatch = /\.nc-basecamp-unlock-detail\s*\{([^}]*)\}/.exec(css);
    expect(detailMatch, 'Missing .nc-basecamp-unlock-detail rule').not.toBeNull();
    const detailLhMatch = /line-height:\s*([0-9.]+)/.exec(detailMatch![1]!);
    expect(detailLhMatch, 'Missing line-height on .nc-basecamp-unlock-detail').not.toBeNull();
    expect(Number(detailLhMatch![1])).toBeGreaterThanOrEqual(1.35);
  });

  it('enforces all hard source & CSS redlines across Push #43 touched files', () => {
    const css = readRepoFile('src/ui/styles.css');
    const cleanCss = stripCssComments(css);
    const openBraces = (cleanCss.match(/\{/g) ?? []).length;
    const closeBraces = (cleanCss.match(/\}/g) ?? []).length;
    expect(openBraces).toBe(closeBraces);
    expect(cleanCss.indexOf('@media (max-height: 780px)')).toBeGreaterThan(-1);
    expect(cleanCss.indexOf('@media (max-height: 660px)')).toBeGreaterThan(
      cleanCss.indexOf('@media (max-height: 780px)'),
    );
    expect(cleanCss).not.toMatch(/100vh|backdrop-filter\s*:(?!\s*none\b)|blur\(/i);

    for (const rel of ['src/ui/hud.ts', 'src/render/bossStage.ts']) {
      const src = readRepoFile(rel);
      expect(src, `${rel} forbidden directive`).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
      expect(src, `${rel} forbidden innerHTML/Math.random`).not.toMatch(/\.innerHTML\b|Math\.random\s*\(/);
      expect(src, `${rel} forbidden star`).not.toContain('★');
    }
  });
});
