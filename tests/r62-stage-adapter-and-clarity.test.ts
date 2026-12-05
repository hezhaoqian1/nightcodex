import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game: { canvas: { getBoundingClientRect: () => DOMRect } | null } = {
        canvas: null,
      };
      public readonly scale = { on: () => {}, off: () => {} };
      public readonly time = { addEvent: () => ({ remove: () => {} }) };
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
import { findForbiddenTerm } from '../src/data/index';
import { BATTLE_FIXED_ANCHORS, BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { ELEMENT_COLORS, PALETTE, hexToRgb } from '../src/render/palette';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  resolveBossBattleTacticalHint,
  resolveRecommendedPactReplaceSlot,
  type PactReplaceSlotCandidate,
} from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type CreatureInstance,
  type Direction,
  type Rarity,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  BattleView,
  EnemyIntentView,
  RelicToastView,
  TurnOrderSlotView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// Shared Contrast, DOM & Canvas2D Recording Helpers
// =============================================================================

const WORKTREE_ROOT = path.resolve(__dirname, '..');

function readWorktreeFile(relPath: string): string {
  return fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
}

type Rgb = readonly [number, number, number];

function parseHexRgb(hex: string): Rgb {
  const { r, g, b } = hexToRgb(hex);
  return [r, g, b];
}

function linearizeChannel(c: number): number {
  const s = Math.max(0, Math.min(255, c)) / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(rgb: Rgb): number {
  return (
    0.2126 * linearizeChannel(rgb[0]) +
    0.7152 * linearizeChannel(rgb[1]) +
    0.0722 * linearizeChannel(rgb[2])
  );
}

function contrastRatio(fg: Rgb, bg: Rgb): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function simulateMachado(rgb: Rgb, mode: 'protanopia' | 'deuteranopia'): Rgb {
  const [r, g, b] = rgb;
  if (mode === 'protanopia') {
    return [
      Math.max(0, Math.min(255, 0.152286 * r + 1.052583 * g - 0.204868 * b)),
      Math.max(0, Math.min(255, 0.114503 * r + 0.786281 * g + 0.099216 * b)),
      Math.max(0, Math.min(255, -0.003882 * r - 0.048116 * g + 1.051998 * b)),
    ];
  }
  return [
    Math.max(0, Math.min(255, 0.367322 * r + 0.860646 * g - 0.227968 * b)),
    Math.max(0, Math.min(255, 0.280085 * r + 0.672501 * g + 0.047413 * b)),
    Math.max(0, Math.min(255, -0.01182 * r + 0.04294 * g + 0.968881 * b)),
  ];
}

function expectWcagAllModes(fgHex: string, bgHex: string, minRatio: number, label: string): void {
  const fg = parseHexRgb(fgHex);
  const bg = parseHexRgb(bgHex);
  expect(contrastRatio(fg, bg), `${label} normal`).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateMachado(fg, 'protanopia'), simulateMachado(bg, 'protanopia')),
    `${label} protanopia`,
  ).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateMachado(fg, 'deuteranopia'), simulateMachado(bg, 'deuteranopia')),
    `${label} deuteranopia`,
  ).toBeGreaterThanOrEqual(minRatio);
}

function makeDomRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

class FakeNode {
  public readonly children: FakeElement[] = [];
  public parentNode: FakeNode | null = null;
  public isConnected = true;

  public contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.isConnected = false;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
    this.isConnected = false;
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean) => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string) => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }
  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public focus(): void {}
  public blur(): void {}
  public querySelector(sel: string): FakeElement | null {
    const className = sel.startsWith('.') ? sel.slice(1) : '';
    for (const child of this.children) {
      if (className && child.classList.contains(className)) {
        return child;
      }
      const nested = child.querySelector(sel);
      if (nested !== null) {
        return nested;
      }
    }
    return null;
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
  readonly dispatchWindowResize: () => void;
  readonly restore: () => void;
}

let activeDom: InstalledDom | null = null;

function installFakeDom(search = '?new=1&seed=62001'): InstalledDom {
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
  const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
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
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    devicePixelRatio: 1,
    location: { search },
    localStorage: storage,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let bucket = winListeners.get(type);
      if (bucket === undefined) {
        bucket = new Set();
        winListeners.set(type, bucket);
      }
      bucket.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      winListeners.get(type)?.delete(fn);
    },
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
    dispatchWindowResize() {
      for (const fn of winListeners.get('resize') ?? []) {
        fn({});
      }
    },
    restore() {
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

function estimateMono12Width(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    width += text.charCodeAt(i) > 0x7f ? 12 : 7.2;
  }
  return width;
}

interface RecordedTextOp {
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly font: string;
  readonly fillStyle: string;
  readonly textAlign: string;
  readonly maxWidth?: number;
}

interface RecordedStrokeFillOp {
  readonly op: 'stroke' | 'fill' | 'fillRect' | 'arc';
  readonly style: string;
  readonly tx: number;
  readonly ty: number;
  readonly x?: number;
  readonly y?: number;
  readonly r?: number;
}

function createCanvasRecorder(widthEstimator: (text: string) => number = estimateMono12Width) {
  const texts: RecordedTextOp[] = [];
  const paintOps: RecordedStrokeFillOp[] = [];
  const pathPoints: Array<{ readonly x: number; readonly y: number }> = [];
  const nonFinite: string[] = [];
  let depth = 0;
  let shadowBlur = 0;
  let maxShadow = 0;
  let measureCalls = 0;
  let tx = 0;
  let ty = 0;
  const stack: Array<{ readonly tx: number; readonly ty: number }> = [];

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
      stack.push({ tx, ty });
    },
    restore() {
      depth -= 1;
      const prev = stack.pop();
      if (prev) {
        tx = prev.tx;
        ty = prev.ty;
      }
    },
    setTransform() {},
    translate(x: number, y: number) {
      check('translate', x, y);
      tx += x;
      ty += y;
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
      pathPoints.push({ x: x + tx, y: y + ty });
    },
    lineTo(x: number, y: number) {
      check('lineTo', x, y);
      pathPoints.push({ x: x + tx, y: y + ty });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      check('quadraticCurveTo', cpx, cpy, x, y);
      pathPoints.push({ x: x + tx, y: y + ty });
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      check('bezierCurveTo', cp1x, cp1y, cp2x, cp2y, x, y);
      pathPoints.push({ x: x + tx, y: y + ty });
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      check('arc', x, y, r, s, e);
      paintOps.push({ op: 'arc', style: String(this.fillStyle), tx, ty, x: x + tx, y: y + ty, r });
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      check('ellipse', x, y, rx, ry, rot, s, e);
    },
    rect(x: number, y: number, w: number, h: number) {
      check('rect', x, y, w, h);
      pathPoints.push({ x: x + tx, y: y + ty }, { x: x + w + tx, y: y + h + ty });
    },
    clip() {},
    clearRect(x: number, y: number, w: number, h: number) {
      check('clearRect', x, y, w, h);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      check('fillRect', x, y, w, h);
      paintOps.push({ op: 'fillRect', style: String(this.fillStyle), tx, ty, x: x + tx, y: y + ty });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      check('strokeRect', x, y, w, h);
    },
    fill() {
      paintOps.push({ op: 'fill', style: String(this.fillStyle), tx, ty });
    },
    stroke() {
      paintOps.push({ op: 'stroke', style: String(this.strokeStyle), tx, ty });
    },
    setLineDash() {},
    drawImage() {},
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    measureText(text: string) {
      measureCalls += 1;
      return { width: widthEstimator(text) };
    },
    fillText(text: string, x: number, y: number, maxWidth?: number) {
      check('fillText', x, y);
      texts.push({
        op: 'fillText',
        text,
        x: x + tx,
        y: y + ty,
        font: this.font,
        fillStyle: String(this.fillStyle),
        textAlign: this.textAlign,
        ...(maxWidth !== undefined ? { maxWidth } : {}),
      });
    },
    strokeText(text: string, x: number, y: number, maxWidth?: number) {
      check('strokeText', x, y);
      texts.push({
        op: 'strokeText',
        text,
        x: x + tx,
        y: y + ty,
        font: this.font,
        fillStyle: String(this.strokeStyle),
        textAlign: this.textAlign,
        ...(maxWidth !== undefined ? { maxWidth } : {}),
      });
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    texts,
    paintOps,
    pathPoints,
    nonFinite,
    saveDepth: () => depth,
    maxShadowBlur: () => maxShadow,
    measureCalls: () => measureCalls,
    resetMeasureCalls: () => {
      measureCalls = 0;
    },
    reset() {
      texts.length = 0;
      paintOps.length = 0;
      pathPoints.length = 0;
      nonFinite.length = 0;
      measureCalls = 0;
      tx = 0;
      ty = 0;
      stack.length = 0;
    },
  };
}

function enterFirstBattle(
  seed: number,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
  ],
  extraOptions?: Partial<Parameters<typeof createRun>[1]>,
): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK, ...extraOptions });
  const targetEnc = state.dungeon.encounters.find((e) => !e.resolved);
  if (!targetEnc) {
    throw new Error(`No encounter found on seed ${seed}`);
  }
  const { width, height, tiles, playerPos } = state.dungeon;
  const startKey = playerPos.y * width + playerPos.x;
  const goalKey = targetEnc.pos.y * width + targetEnc.pos.x;
  const queue: number[] = [startKey];
  const prev = new Map<number, { readonly from: number; readonly dir: Direction }>();
  prev.set(startKey, { from: -1, dir: 'right' });
  const dirs: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
    { dir: 'up', dx: 0, dy: -1 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'right', dx: 1, dy: 0 },
  ];
  while (queue.length > 0 && !prev.has(goalKey)) {
    const cur = queue.shift()!;
    const cx = cur % width;
    const cy = Math.floor(cur / width);
    for (const d of dirs) {
      const nx = cx + d.dx;
      const ny = cy + d.dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      const nKey = ny * width + nx;
      if (prev.has(nKey)) continue;
      if (tiles[nKey] === 'wall') continue;
      prev.set(nKey, { from: cur, dir: d.dir });
      queue.push(nKey);
    }
  }
  const pathDirs: Direction[] = [];
  let cursor = goalKey;
  while (cursor !== startKey) {
    const edge = prev.get(cursor);
    if (!edge) break;
    pathDirs.push(edge.dir);
    cursor = edge.from;
  }
  pathDirs.reverse();
  for (const dir of pathDirs) {
    if (state.phase === 'battle') break;
    state = step(state, { type: 'move', dir }, CONTENT_PACK);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error(`Failed to enter battle on seed ${seed}`);
  }
  return state;
}

// =============================================================================
// 1. [R62-AUD-1][P1] Back-Row Enemy Mini-Plate WuXing Element Emblem
// =============================================================================

describe('[R62-AUD-1][P1] ExploreScene.drawBackFoeMiniPlate WuXing element emblem & cache invalidation', () => {
  it('draws a 12px element emblem tinted with ELEMENT_COLORS[foe.element] beside header text inside pillW <= 178 and invalidates fast+layout cache on element change', () => {
    activeDom = installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const access = scene as unknown as {
        backFoeMiniLayoutCache: Map<string, unknown>;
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
      const backFoeWater: UnitView = {
        ...previewBattle.foes[1]!,
        name: '锈蚀兽',
        element: 'water',
        hp: 88,
        maxHp: 88,
        shield: 12,
      };
      const intent: EnemyIntentView = {
        actorUid: backFoeWater.instanceId,
        targetRow: 'front',
        estimatedDamage: 14,
        kind: 'attack',
        label: '前锋 · 预计 14 伤',
        shortLabel: '▶ 前锋 14伤',
      };

      const rec = createCanvasRecorder();
      const snipeKeys = ['J'] as const;
      access.drawBackFoeMiniPlate(
        rec.ctx,
        backFoeWater,
        BATTLE_STAGE_SLOTS.foeBackSlots[1],
        intent,
        true,
        false,
        snipeKeys,
        20,
      );

      expect(rec.saveDepth()).toBe(0);
      expect(rec.maxShadowBlur()).toBe(0);
      expect(rec.nonFinite).toEqual([]);

      // Must draw water element emblem using ELEMENT_COLORS.water
      const waterPaints = rec.paintOps.filter(
        (p) => p.style.toUpperCase() === ELEMENT_COLORS.water.toUpperCase(),
      );
      expect(
        waterPaints.length,
        'Expected 12px water WuXing element emblem painted with ELEMENT_COLORS.water',
      ).toBeGreaterThan(0);

      // Plate width stays <= 178px; Row-1 keeps full R61 header (<=1.08x) and Row-2 docks 12px WuXing emblem cleanly clear of stripe & intent
      const xs = rec.pathPoints.map((p) => p.x);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const plateW = maxX - minX;
      expect(plateW).toBeLessThanOrEqual(178);
      const headerOp = rec.texts.find((t) => t.op === 'fillText' && t.text.includes('88/88+12'));
      expect(headerOp).toBeDefined();
      const headerMaxW = headerOp!.maxWidth ?? 164;
      const headerLeft = headerOp!.x - headerMaxW * 0.5;
      const headerRight = headerOp!.x + headerMaxW * 0.5;
      expect(headerLeft).toBeGreaterThanOrEqual(minX + 4);
      expect(headerRight).toBeLessThanOrEqual(maxX - 5);
      const measuredW = Math.ceil(estimateMono12Width(headerOp!.text));
      expect(measuredW / headerMaxW).toBeLessThanOrEqual(1.08);
      const intentOp = rec.texts.find((t) => t.op === 'fillText' && t.text.includes('前锋'));
      expect(intentOp).toBeDefined();
      const intentMaxW = intentOp!.maxWidth ?? 153;
      const intentLeft = intentOp!.x - intentMaxW * 0.5;
      const intentRight = intentOp!.x + intentMaxW * 0.5;
      const backingArc = rec.paintOps.find((p) => p.op === 'arc' && p.r === 5);
      expect(backingArc, 'Expected 5px backing arc behind 12px WuXing emblem').toBeDefined();
      expect(
        backingArc!.x! - 5.5,
        '[R62-REAUD-1] 12px emblem must clear left accent stripe [pillX+1..pillX+4]',
      ).toBeGreaterThanOrEqual(minX + 4);
      expect(
        intentLeft,
        '[R62-REAUD-1] Row-2 intent text left edge must clear 12px emblem right edge',
      ).toBeGreaterThanOrEqual(backingArc!.x! + 6.5);
      expect(
        intentRight,
        '[R62-REAUD-1] Row-2 intent text right edge must keep >= 5px inset from plate border',
      ).toBeLessThanOrEqual(maxX - 5);

      // Frame 2 with identical unit hits fast cache (0 layout cache lookups)
      const layoutGetSpy = vi.spyOn(access.backFoeMiniLayoutCache, 'get');
      access.drawBackFoeMiniPlate(
        rec.ctx,
        backFoeWater,
        BATTLE_STAGE_SLOTS.foeBackSlots[1],
        intent,
        true,
        false,
        snipeKeys,
        20,
      );
      expect(layoutGetSpy).not.toHaveBeenCalled();

      // Mutate element in place (boss/foe element shift water -> fire): MUST invalidate fast cache AND layoutKey!
      rec.reset();
      layoutGetSpy.mockClear();
      const mutatedRef = backFoeWater as { element: UnitView['element'] };
      mutatedRef.element = 'fire';
      access.drawBackFoeMiniPlate(
        rec.ctx,
        backFoeWater,
        BATTLE_STAGE_SLOTS.foeBackSlots[1],
        intent,
        true,
        false,
        snipeKeys,
        20,
      );
      expect(layoutGetSpy).toHaveBeenCalledTimes(1);
      const firePaints = rec.paintOps.filter(
        (p) => p.style.toUpperCase() === ELEMENT_COLORS.fire.toUpperCase(),
      );
      expect(firePaints.length, 'Expected updated fire WuXing element emblem').toBeGreaterThan(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. [R62-CORE-2][P1] Turn-Order Rail Unmistakable 我 / 敌 Side Distinction
// =============================================================================

describe('[R62-CORE-2][P1] ExploreScene.drawFixedTurnOrderRail renders unmistakable 我 / 敌 side badges on every node', () => {
  it('draws >=12px high-contrast 我 (ally) and 敌 (foe) badges for same-clan actors within rail bounds with zero Frame-2 measureText calls', () => {
    activeDom = installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const access = scene as unknown as {
        drawFixedTurnOrderRail(
          ctx: CanvasRenderingContext2D,
          battle: BattleView,
          primaryFoe: UnitView | null,
        ): void;
      };

      const previewBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;
      // Mirror match: same species/clan (`corrode_moss`) on BOTH ally and foe sides!
      const mirrorTurnOrder: readonly TurnOrderSlotView[] = [
        {
          instanceId: 'ally_1',
          speciesId: 'corrode_moss',
          name: '苔蚀兽',
          side: 'ally',
          clan: 'corrode',
          element: 'wood',
          isCurrent: true,
          spd: 15,
        },
        {
          instanceId: 'foe_1',
          speciesId: 'corrode_moss',
          name: '苔蚀兽',
          side: 'foe',
          clan: 'corrode',
          element: 'wood',
          isCurrent: false,
          spd: 14,
        },
        {
          instanceId: 'foe_2',
          speciesId: 'corrode_rust',
          name: '锈蚀兽',
          side: 'foe',
          clan: 'corrode',
          element: 'metal',
          isCurrent: false,
          spd: 11,
        },
      ];
      const mirrorBattle: BattleView = {
        ...previewBattle,
        turnOrder: mirrorTurnOrder,
      };

      const rec = createCanvasRecorder();
      access.drawFixedTurnOrderRail(rec.ctx, mirrorBattle, mirrorBattle.foes[0] ?? null);

      expect(rec.saveDepth()).toBe(0);
      expect(rec.maxShadowBlur()).toBe(0);
      expect(rec.nonFinite).toEqual([]);

      const allyTags = rec.texts.filter((t) => t.op === 'fillText' && t.text === '我');
      const foeTags = rec.texts.filter((t) => t.op === 'fillText' && t.text === '敌');
      expect(allyTags).toHaveLength(1);
      expect(foeTags).toHaveLength(2);

      // Font floor >= 12px on EVERY text call inside turn order rail
      for (const t of rec.texts) {
        const pxMatch = /(\d+(?:\.\d+)?)px/.exec(t.font);
        expect(pxMatch, `Missing px in font: ${t.font}`).not.toBeNull();
        expect(Number(pxMatch![1])).toBeGreaterThanOrEqual(12);
      }

      // Rail geometry stays within BATTLE_FIXED_ANCHORS.turnOrderRail vertical bounds (y = 49..87) & width <= 540
      const anchor = BATTLE_FIXED_ANCHORS.turnOrderRail;
      const ys = rec.pathPoints.map((p) => p.y);
      const xs = rec.pathPoints.map((p) => p.x);
      expect(Math.min(...ys)).toBeGreaterThanOrEqual(anchor.y - 20);
      expect(Math.max(...ys)).toBeLessThanOrEqual(anchor.y + 20);
      expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(540);

      // WCAG AA & CVD contrast of ally/foe side badges
      expectWcagAllModes(PALETTE.textOnAmber, PALETTE.allyTeal, 4.5, 'turn rail 我 text on allyTeal');
      expectWcagAllModes(PALETTE.textOnAmber, PALETTE.dangerCoral, 4.5, 'turn rail 敌 text on dangerCoral');
      expectWcagAllModes(PALETTE.jadeBright, PALETTE.bgAbyss, 3.0, 'turn rail ally badge border');
      expectWcagAllModes(PALETTE.dangerCoral, PALETTE.bgAbyss, 3.0, 'turn rail foe badge border');

      // Also works when showSpd is false (no spd values)
      const noSpdBattle: BattleView = {
        ...previewBattle,
        turnOrder: mirrorTurnOrder.map(({ spd: _unused, ...rest }) => rest),
      };
      rec.reset();
      access.drawFixedTurnOrderRail(rec.ctx, noSpdBattle, noSpdBattle.foes[0] ?? null);
      expect(rec.texts.filter((t) => t.op === 'fillText' && t.text === '我')).toHaveLength(1);
      expect(rec.texts.filter((t) => t.op === 'fillText' && t.text === '敌')).toHaveLength(2);

      // Steady-state Frame 2 performs 0 ctx.measureText calls
      rec.resetMeasureCalls();
      access.drawFixedTurnOrderRail(rec.ctx, noSpdBattle, noSpdBattle.foes[0] ?? null);
      expect(rec.measureCalls()).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. [R62-AUD-2 (Data)][P1] Itemized relicAffixBonusDetails
// =============================================================================

describe('[R62-AUD-2 (Data)][P1] BindingFactorBreakdown.relicAffixBonusDetails itemizes every signed bond modifier', () => {
  it('collects non-zero relic, synergy, active affix, and high_bond_sigil sources and omits field when empty', () => {
    const baseBattle = enterFirstBattle(
      62003,
      [{ speciesId: 'corrode_moss' }, { speciesId: 'echo_eave' }],
      { relicSynergyMode: true },
    );

    // 1. Clean baseline with no bond relics, no bond affixes, no elite trial sigil -> omitted
    const cleanRun: RunState = {
      ...baseBattle,
      relics: [],
      party: {
        ...baseBattle.party,
        members: baseBattle.party.members.map((m) => ({ ...m, affixes: [] })),
      },
    };
    const cleanVm = projectRunStateToViewModel(cleanRun, { content: CONTENT_PACK });
    expect(cleanVm.battle?.binding?.breakdown.relicAffixBonusDetails).toBeUndefined();

    // 2. Stack negative pact relic (`relic_ember_wick` -24%), positive pact relics with `bond` synergy
    // (`relic_vermilion_cord` +18% & `relic_cinnabar_casket` +21% -> 2-piece 灵契共鸣),
    // active ally `affix_gentle_aura` (+5%), AND elite trial `high_bond_sigil` (+15%)
    const emberWick = CONTENT_PACK.relics.find((r) => r.id === 'relic_ember_wick')!;
    const vermilionCord = CONTENT_PACK.relics.find((r) => r.id === 'relic_vermilion_cord')!;
    const cinnabarCasket = CONTENT_PACK.relics.find((r) => r.id === 'relic_cinnabar_casket')!;
    const gentleAura = CONTENT_PACK.affixes.find((a) => a.id === 'affix_gentle_aura')!;

    const stackedRun: RunState = {
      ...cleanRun,
      relicSynergyMode: true,
      relics: [
        { id: emberWick.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: vermilionCord.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: cinnabarCasket.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      party: {
        ...cleanRun.party,
        members: cleanRun.party.members.map((m, idx) =>
          idx === cleanRun.party.activeIndex ? { ...m, affixes: [gentleAura.id] } : m,
        ),
      },
      battle: {
        ...cleanRun.battle!,
        eliteTrialId: 'trial_bond_1',
        eliteTrialRewardKind: 'high_bond_sigil',
      },
    };

    const stackedVm = projectRunStateToViewModel(stackedRun, { content: CONTENT_PACK });
    const details = stackedVm.battle?.binding?.breakdown.relicAffixBonusDetails;
    expect(details).toBeDefined();
    expect(details!.some((line) => line.includes(`遗物「${emberWick.name}」`) && line.includes('-24%'))).toBe(true);
    expect(details!.some((line) => line.includes(`遗物「${vermilionCord.name}」`) && line.includes('+18%'))).toBe(true);
    expect(details!.some((line) => line.includes(`遗物「${cinnabarCasket.name}」`) && line.includes('+21%'))).toBe(true);
    expect(details!.some((line) => line.includes('共鸣「') && line.includes('+'))).toBe(true);
    expect(details!.some((line) => line.includes(`词条「`) && line.includes(gentleAura.name) && line.includes('+5%'))).toBe(true);
    expect(details!.some((line) => line.includes('高契符印') && line.includes('+15%'))).toBe(true);
    for (const line of details!) {
      expect(findForbiddenTerm(line)).toBeNull();
    }
  });
});

// =============================================================================
// 4. [R62-AUD-4][P1] Blind-Box Relic Upside/Downside Whispers & relicToast Persistence
// =============================================================================

describe('[R62-AUD-4][P1] Blind-box relic whispers include upside/downside cues and relicToast persists across vault ambush & boss victory', () => {
  it('appends concise upside (▲) and downside (▼) cues on blind-box relic whispers while keeping 获「name」/获赠「name」 intact', () => {
    const base = createRun(62004, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      secretRoomMode: true,
      altarMode: true,
      eliteTrialMode: true,
      vaultMode: true,
    });
    const sampleRelic = CONTENT_PACK.relics[0]!; // 蚀铜残炉
    const withRelic: RunState = {
      ...base,
      relics: [{ id: sampleRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
    };

    const cases: ReadonlyArray<{ readonly label: string; readonly ev: SimEvent; readonly nameToken: string }> = [
      {
        label: 'secret_room_claimed',
        ev: {
          type: 'secret_room_claimed',
          secretRoomId: 'sr_1',
          kind: 'relic_cache',
          pos: { x: 4, y: 4 },
          relicId: sampleRelic.id,
        },
        nameToken: `获「${sampleRelic.name}」`,
      },
      {
        label: 'boss_defeated',
        ev: {
          type: 'boss_defeated',
          bossUid: 'foe_boss',
          archetypeId: 'f3_abyss',
          floor: 3,
          finalPhase: 2,
          outcome: 'slain',
          partyHealAmount: 20,
          relicRewardGranted: true,
          relicId: sampleRelic.id,
        },
        nameToken: `获赠「${sampleRelic.name}」`,
      },
      {
        label: 'shrine_claimed',
        ev: { type: 'shrine_claimed', shrineId: 'shrine_1', pos: { x: 2, y: 2 } },
        nameToken: `获「${sampleRelic.name}」`,
      },
      {
        label: 'altar_resolved',
        ev: {
          type: 'altar_resolved',
          altarId: 'altar_1',
          kind: 'charge_pact',
          choice: 'offer',
          hpSacrificed: 14,
          effect: 'charge_and_relic',
          relicId: sampleRelic.id,
        },
        nameToken: `获「${sampleRelic.name}」`,
      },
      {
        label: 'elite_trial_resolved',
        ev: {
          type: 'elite_trial_resolved',
          eliteTrialId: 'trial_1',
          kind: 'iron_gauntlet',
          choice: 'accept',
          rewardKind: 'rare_relic',
          relicId: sampleRelic.id,
        },
        nameToken: `获稀珍遗物「${sampleRelic.name}」`,
      },
    ];

    for (const c of cases) {
      const vm = projectRunStateToViewModel(
        { ...withRelic, lastEvents: [c.ev] },
        { content: CONTENT_PACK },
      );
      const line = vm.latestEventLine ?? '';
      expect(line, `${c.label} keeps name token`).toContain(c.nameToken);
      expect(line, `${c.label} shows upside ▲ cue`).toContain('▲');
      expect(line, `${c.label} shows downside ▼ cue`).toContain('▼');
      expect(findForbiddenTerm(line), `${c.label} zero forbidden terms`).toBeNull();
    }
  });

  it('explicitly extracts ev.relicId on vault_resolved and keeps relicToast alive when vault_resolved enters battle or boss_defeated enters victory', () => {
    activeDom = installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const access = scene as unknown as {
        relicToast: RelicToastView | null;
        relicToastRemainingSec: number;
        updatePresentationState(
          input: unknown,
          prev: RunState,
          next: RunState,
          prevBattle: BattleView | null,
        ): void;
      };

      const relicA = CONTENT_PACK.relics[0]!;
      const relicB = CONTENT_PACK.relics[1]!;
      const prevExplore = createRun(62005, {
        starterParty: [{ speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
        vaultMode: true,
      });
      const battled = enterFirstBattle(62005, [{ speciesId: 'corrode_moss' }], { vaultMode: true });

      // Case 1: vault_resolved grants relicA (even when relicB is last in array) AND transitions explore -> battle (ambush!)
      const vaultAmbushState: RunState = {
        ...battled,
        phase: 'battle',
        vaultMode: true,
        relics: [
          { id: relicA.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: relicB.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
        lastEvents: [
          {
            type: 'vault_resolved',
            vaultId: 'vault_1',
            choice: 'plunder',
            relicId: relicA.id,
            hostilityDelta: 6,
            alertedEncounterIds: ['enc_1'],
          },
        ],
      };
      access.updatePresentationState(
        { type: 'choose_vault_option', choice: 'plunder' },
        prevExplore,
        vaultAmbushState,
        null,
      );
      expect(access.relicToast?.id).toBe(relicA.id);
      expect(access.relicToastRemainingSec).toBeGreaterThan(0);

      // Case 2: boss_defeated grants relicB AND transitions battle -> victory -> toast persists for normal timer
      const prevBossBattle = { ...vaultAmbushState, relics: [vaultAmbushState.relics[0]!] };
      const victoryState: RunState = {
        ...vaultAmbushState,
        phase: 'victory',
        battle: null,
        lastEvents: [
          {
            type: 'boss_defeated',
            bossUid: 'foe_boss',
            archetypeId: 'f5_warden_brazier',
            floor: 5,
            finalPhase: 3,
            outcome: 'slain',
            partyHealAmount: 25,
            relicRewardGranted: true,
            relicId: relicB.id,
          },
        ],
      };
      access.updatePresentationState(
        { type: 'use_skill', skillIndex: 0 },
        prevBossBattle,
        victoryState,
        null,
      );
      expect(access.relicToast?.id).toBe(relicB.id);
      expect(access.relicToastRemainingSec).toBeGreaterThan(0);

      // Case 3: entering an unrelated battle without a relic grant still clears a stale explore toast
      access.updatePresentationState(
        { type: 'move', dir: 'right' },
        prevExplore,
        { ...battled, lastEvents: [] },
        null,
      );
      expect(access.relicToast).toBeNull();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 5. [R62-AUD-8][P2] Boss Phase-Transition fallbackAllShield Parity
// =============================================================================

describe('[R62-AUD-8][P2] liveAdapter boss phase-transition fallbackAllShield matches sim caps (16 enemies / 16 summons / valid summonSpeciesId)', () => {
  function buildPhaseTransitionSwitchFixture(opts: {
    readonly totalEnemiesCount: number;
    readonly summonCount: number;
  }): RunState {
    const base = enterFirstBattle(62008, [
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);
    const tmplEnemy = base.battle!.enemies[0]!;
    const tmplAlly = base.party.members[0]!;

    // Boss (f3_abyss P1->P2: threshold 50%, shieldGain 88, fallbackAllShield 10, summon corrode_silt).
    // Bench ally switches in with:
    //   1) `echo_rustle` (`on_enter`, `enemy_front`): hits ONLY boss (51 -> <=50), triggering P1->P2!
    //      - If NO fallbackAllShield (normal: 2 enemies, summonCount=0): boss summons add; `livingAdd` keeps shield=0!
    //      - If fallbackAllShield fires (enemies.length=16 OR summonCount=16): `livingAdd` gets +10 shield!
    //   2) `corrode_seep` (`on_turn_end`, `enemy_all`, power 4): runs in EOT BEFORE enemy pending_echo:
    //      - If `livingAdd.shield === 0`: 4 dmg KILLS `livingAdd` (hp 2 -> 0) -> its pending_echo (35) NEVER discharges!
    //      - If `livingAdd.shield === 10`: shield absorbs damage -> `livingAdd` SURVIVES and discharges pending_echo (35)!
    const boss: CreatureInstance = {
      ...tmplEnemy,
      uid: 'foe_boss',
      speciesId: 'corrode_abyss',
      clan: 'corrode',
      element: 'water',
      row: 'front',
      hp: 51,
      maxHp: 100,
      atk: 10,
      def: 10,
      spd: 5,
      shield: 0,
      weakness: 0,
      charge: 0,
      maxCharge: 4,
      statuses: [],
      skillIds: ['corrode_spore'],
    };
    const livingAdd: CreatureInstance = {
      ...tmplEnemy,
      uid: 'foe_add_live',
      speciesId: 'corrode_silt',
      clan: 'corrode',
      element: 'water',
      row: 'back',
      hp: 2,
      maxHp: 40,
      atk: 6,
      def: 10,
      spd: 4,
      shield: 0,
      weakness: 0,
      charge: 0,
      maxCharge: 4,
      statuses: [{ id: 'pending_echo', stacks: 35, duration: 1 }],
      skillIds: ['corrode_spore'],
    };
    const enemies: CreatureInstance[] = [boss, livingAdd];
    for (let i = 2; i < opts.totalEnemiesCount; i += 1) {
      enemies.push({
        ...livingAdd,
        uid: `foe_dead_${i}`,
        hp: 0,
        statuses: [],
      });
    }

    const activeAlly: CreatureInstance = {
      ...tmplAlly,
      uid: 'ally_0',
      speciesId: 'corrode_moss',
      clan: 'corrode',
      element: 'wood',
      row: 'front',
      hp: 80,
      maxHp: 80,
      atk: 14,
      def: 10,
      spd: 14,
      shield: 0,
      statuses: [],
    };
    const benchAlly: CreatureInstance = {
      ...tmplAlly,
      uid: 'ally_1',
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'wood',
      row: 'back',
      hp: 500,
      maxHp: 500,
      atk: 18,
      def: 10,
      spd: 14,
      shield: 0,
      statuses: [],
      skillIds: ['echo_rustle', 'corrode_seep', 'ember_spark'],
    };

    return {
      ...base,
      floor: 3,
      party: {
        ...base.party,
        activeIndex: 0,
        members: [activeAlly, benchAlly],
      },
      battle: {
        ...base.battle!,
        isBoss: true,
        enemies,
        enemyIntents: [
          {
            actorUid: 'foe_boss',
            skillId: 'abyss_deluge',
            targetSide: 'player',
            targetRow: 'all',
            estimatedDamage: 0,
          },
          {
            actorUid: 'foe_add_live',
            skillId: 'corrode_spore',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 7,
          },
        ],
        bossState: {
          bossUid: 'foe_boss',
          archetypeId: 'f3_abyss',
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 2,
          summonCount: opts.summonCount,
          charge: {
            ultimateId: 'abyss_deluge',
            element: 'water',
            targetRow: 'all',
            basePower: 210,
            pierceShield: false,
            remainingTurns: 2,
            totalTurns: 2,
            interruptKinds: ['shield_break'],
            backlashDamageBp: 1400,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };
  }

  it('triggers fallbackAllShield parity when simEnemies.length >= 16 or bossState.summonCount >= 16 even with only 2 living enemies', () => {
    // 1. Baseline (<16 enemies, summonCount=0, 2 living): boss summons instead of fallbackAllShield -> switch Forecast matches sim
    const normalState = buildPhaseTransitionSwitchFixture({ totalEnemiesCount: 2, summonCount: 0 });
    const normalVm = projectRunStateToViewModel(normalState, { content: CONTENT_PACK });
    const normalAfter = step(normalState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const normalActualDmg =
      normalState.party.members[1]!.hp - (normalAfter.party.members[1]?.hp ?? 0);
    expect(normalVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(normalActualDmg);

    // 2. Capped by MAX_BATTLE_ENEMIES (16 total enemies: 2 living + 14 dead) -> triggers fallbackAllShield (+10)
    const capEnemiesState = buildPhaseTransitionSwitchFixture({ totalEnemiesCount: 16, summonCount: 0 });
    const capEnemiesVm = projectRunStateToViewModel(capEnemiesState, { content: CONTENT_PACK });
    const capEnemiesAfter = step(capEnemiesState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const capEnemiesActualDmg =
      capEnemiesState.party.members[1]!.hp - (capEnemiesAfter.party.members[1]?.hp ?? 0);
    expect(capEnemiesActualDmg).toBeGreaterThan(normalActualDmg);
    expect(capEnemiesVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(capEnemiesActualDmg);

    // 3. Capped by MAX_VALID_SUMMON_COUNT (summonCount=16, only 2 enemies total) -> triggers fallbackAllShield (+10)
    const capSummonState = buildPhaseTransitionSwitchFixture({ totalEnemiesCount: 2, summonCount: 16 });
    const capSummonVm = projectRunStateToViewModel(capSummonState, { content: CONTENT_PACK });
    const capSummonAfter = step(capSummonState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const capSummonActualDmg =
      capSummonState.party.members[1]!.hp - (capSummonAfter.party.members[1]?.hp ?? 0);
    expect(capSummonActualDmg).toBeGreaterThan(normalActualDmg);
    expect(capSummonVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(capSummonActualDmg);
  });
});

// =============================================================================
// 6. [R62-AUD-9][P2] Preview Battle Rich Telemetry
// =============================================================================

describe('[R62-AUD-9][P2] previewAdapter populates floorHostility and rich battle telemetry for ?preview=battle', () => {
  it('exposes floorHostility, activeSkills, enemyIntents, turnOrder, target metadata, and full binding stats in frozen preview snapshots', () => {
    const dungeonSnap = createPreviewViewModelSource('dungeon').getSnapshot();
    const battleSnap = createPreviewViewModelSource('battle').getSnapshot();
    const settlementSnap = createPreviewViewModelSource('settlement').getSnapshot();

    expect(dungeonSnap.dungeon.floorHostility).toBeGreaterThan(0);
    expect(battleSnap.dungeon.floorHostility).toBeGreaterThan(0);
    expect(settlementSnap.dungeon.floorHostility).toBeGreaterThan(0);

    const battle = battleSnap.battle!;
    expect(battle.activeSkills?.length).toBe(3);
    expect(battle.enemyIntents?.length).toBe(2);
    expect(battle.turnOrder?.length).toBe(3);
    expect(battle.turnOrder?.every((slot) => typeof slot.spd === 'number' && slot.spd > 0)).toBe(true);
    expect(battle.livingFoeCount).toBe(2);
    expect(battle.selectedTargetName).toBe('檐鸣兽');
    expect(battle.selectedTargetRow).toBe('front');

    const binding = battle.binding!;
    expect(binding.chancePct).toBe(62);
    expect(binding.conditionMet).toBe(true);
    expect(binding.targetElement).toBe('metal');
    expect(binding.targetRow).toBe('front');
    expect(binding.targetHp).toBe(46);
    expect(binding.targetMaxHp).toBe(78);
    expect(binding.targetShield).toBe(0);
    expect(binding.attemptsRemaining).toBe(2);
    expect(binding.maxAttempts).toBe(3);

    expect(Object.isFrozen(battle.activeSkills)).toBe(true);
    expect(Object.isFrozen(battle.enemyIntents)).toBe(true);
    expect(Object.isFrozen(battle.turnOrder)).toBe(true);
  });
});

// =============================================================================
// 7. [R62-AUD-11 (Part A)][P2] Zero-Alloc projectDungeon & Cached Synergy-HUD Refs
// =============================================================================

describe('[R62-AUD-11 (Part A)][P2] Zero-alloc projectDungeon scratch grids & cached synergy-HUD DOM refs', () => {
  it('reuses module-level scratch grids inside projectDungeon with zero Map<string/Set<string/coord keys and zero cross-call bleed', () => {
    const adapterSrc = readWorktreeFile('src/ui/liveAdapter.ts');
    const fnStart = adapterSrc.indexOf('function projectDungeon(');
    const fnEnd = adapterSrc.indexOf('function projectRelics(', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const slice = adapterSrc.slice(fnStart, fnEnd);

    expect(slice).not.toContain('new Map<string');
    expect(slice).not.toContain('new Set<string');
    expect(slice).not.toMatch(/`\$\{[^}]+\},\$\{[^}]+\}`/);
    expect(slice).not.toContain('const markerGrid: (RoomMarker | undefined)[] = new Array(totalCells)');
    expect(slice).not.toContain('const chasingGrid = new Uint8Array(totalCells)');
    expect(slice).not.toContain('const lanternGrid = new Uint8Array(totalCells)');
    expect(slice).toContain('.fill(');

    // Behavioral check: projecting two distinct seeds back-to-back leaves zero stale markers/chasing flags
    const runA = createRun(62011, { starterParty: [{ speciesId: 'corrode_moss' }], content: CONTENT_PACK });
    const runB = createRun(62012, { starterParty: [{ speciesId: 'echo_eave' }], content: CONTENT_PACK });
    const vmA1 = projectRunStateToViewModel(runA, { content: CONTENT_PACK });
    const vmB = projectRunStateToViewModel(runB, { content: CONTENT_PACK });
    const vmA2 = projectRunStateToViewModel(runA, { content: CONTENT_PACK });
    expect(vmA2.dungeon.cells).toEqual(vmA1.dungeon.cells);
    expect(vmB.dungeon.cells).not.toEqual(vmA1.dungeon.cells);
  });

  it('caches connected .nc-relic-synergy-hud and .nc-relic-panel DOM refs across invalidations and clears on disconnect/destroy', () => {
    activeDom = installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const access = scene as unknown as {
        uiContainer: FakeElement | null;
        game: { canvas: { getBoundingClientRect: () => DOMRect } | null };
        syncEliteTrialOverlay(): void;
        renderBattleStage(
          ctx: CanvasRenderingContext2D,
          battle: BattleView,
          width: number,
          height: number,
          hidePrimaryFoePlate?: boolean,
        ): void;
      };

      const container = new FakeElement('div');
      const hudEl = new FakeElement('div');
      hudEl.className = 'nc-relic-synergy-hud';
      hudEl.setAttribute('data-relic-synergy-hud', 'active');
      let hudRect = makeDomRect(920, 64, 320, 140);
      hudEl.getBoundingClientRect = () => hudRect;
      container.appendChild(hudEl);

      const panelEl = new FakeElement('section');
      panelEl.className = 'nc-relic-panel';
      panelEl.hidden = true;
      container.appendChild(panelEl);

      let queryCount = 0;
      const origQuery = container.querySelector.bind(container);
      container.querySelector = (sel: string) => {
        queryCount += 1;
        return origQuery(sel);
      };

      access.uiContainer = container;
      access.game.canvas = {
        getBoundingClientRect: () => makeDomRect(0, 0, 1280, 720),
      };

      const battle = createPreviewViewModelSource('battle').getSnapshot().battle!;
      const rec = createCanvasRecorder();

      // Frame 1: queries once to populate cached DOM ref
      access.syncEliteTrialOverlay();
      queryCount = 0;
      access.renderBattleStage(rec.ctx, battle, VIEWPORT.width, VIEWPORT.height, false);
      expect(queryCount).toBe(1);

      // Resize + repeated dirtying with connected element: MUST reuse cached ref (0 extra querySelector calls!)
      hudRect = makeDomRect(900, 70, 340, 150);
      activeDom.dispatchWindowResize();
      access.renderBattleStage(rec.ctx, battle, VIEWPORT.width, VIEWPORT.height, false);
      access.syncEliteTrialOverlay();
      access.renderBattleStage(rec.ctx, battle, VIEWPORT.width, VIEWPORT.height, false);
      expect(queryCount, 'Connected synergy HUD ref must be reused with 0 repeated querySelector calls').toBe(1);

      // Disconnect old node & mount fresh node -> invalidates cache and re-queries cleanly once
      hudEl.remove();
      const freshHudEl = new FakeElement('div');
      freshHudEl.className = 'nc-relic-synergy-hud';
      freshHudEl.setAttribute('data-relic-synergy-hud', 'active');
      freshHudEl.getBoundingClientRect = () => makeDomRect(910, 68, 330, 144);
      container.appendChild(freshHudEl);
      access.syncEliteTrialOverlay();
      access.renderBattleStage(rec.ctx, battle, VIEWPORT.width, VIEWPORT.height, false);
      expect(queryCount).toBe(2);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 8. [R62-AUD-12 (Part A)][P2] Residual Modern Slang Cleanup in Owned Files
// =============================================================================

describe('[R62-AUD-12 (Part A)][P2] Eliminates residual modern slang across previewAdapter, liveAdapter, and sceneHelpers', () => {
  it('replaces 普攻->基础击, 掉血->损血, 遗物池已满->秘藏已齐, and non-pinned 集火->先行击破/集中攻破', () => {
    const previewSrc = readWorktreeFile('src/ui/previewAdapter.ts');
    const adapterSrc = readWorktreeFile('src/ui/liveAdapter.ts');
    const helpersSrc = readWorktreeFile('src/scenes/sceneHelpers.ts');

    expect(previewSrc).not.toContain('普攻');
    expect(previewSrc).toContain('基础击');

    expect(adapterSrc).not.toContain('掉血');
    expect(adapterSrc).toContain('损血');
    expect(adapterSrc).not.toContain('遗物池已满');
    expect(adapterSrc).toContain('秘藏已满');

    // Verify ALL 4 集火 stragglers in sceneHelpers are eliminated
    expect(helpersSrc).not.toContain('集火');
    expect(helpersSrc).toContain('先行击破护卫');
    expect(helpersSrc).toContain('集中攻破');

    // Runtime check on corrode status_damage whisper
    const base = createRun(62012, { starterParty: [{ speciesId: 'corrode_moss' }], content: CONTENT_PACK });
    const corrodeVm = projectRunStateToViewModel(
      {
        ...base,
        lastEvents: [
          {
            type: 'status_damage',
            targetUid: 'foe_1',
            statusId: 'corrode',
            stacks: 3,
            damage: 12,
            blockedByShield: 4,
            remainingHp: 28,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(corrodeVm.latestEventLine).toContain('损血 12');
    expect(corrodeVm.latestEventLine).not.toContain('掉血');
    expect(findForbiddenTerm(corrodeVm.latestEventLine ?? '')).toBeNull();

    // Runtime check on boss tactical hint (non-pinned branch) has no forbidden terms
    const battle = enterFirstBattle(62012, [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }]);
    const vm = projectRunStateToViewModel(battle, { content: CONTENT_PACK });
    const hint = resolveBossBattleTacticalHint(battle, vm, CONTENT_PACK);
    if (hint !== null) {
      expect(findForbiddenTerm(hint.text)).toBeNull();
    }
  });
});

// =============================================================================
// 9. [R53-1][P1] resolveRecommendedPactReplaceSlot BigInt & Non-Finite Guards
// =============================================================================

describe('[R53-1][P1] resolveRecommendedPactReplaceSlot guards null/non-finite HP/maxHp and uses exact BigInt cross-product', () => {
  const rarityMap = new Map<string, Rarity>([
    ['common_a', 'common'],
    ['common_b', 'common'],
    ['common_c', 'common'],
  ]);

  it('treats hp: NaN / -Infinity as fainted, prevents maxHp: NaN from beating 10/100, and compares huge/high-precision ratios via exact BigInt', () => {
    // 1. hp: NaN is treated as fainted (`!(member.hp > 0)`), beating living slots
    const withNanHp: readonly PactReplaceSlotCandidate[] = [
      { speciesId: 'common_a', hp: 80, maxHp: 100 },
      { speciesId: 'common_b', hp: Number.NaN, maxHp: 100 },
      { speciesId: 'common_c', hp: 10, maxHp: 100 },
    ];
    expect(resolveRecommendedPactReplaceSlot(withNanHp, 0, rarityMap)).toBe(1);

    // 2. maxHp: NaN MUST NOT beat 10/100 (in either slot order!)
    const nanMaxFirst: readonly PactReplaceSlotCandidate[] = [
      { speciesId: 'common_a', hp: 100, maxHp: 100 },
      { speciesId: 'common_b', hp: 50, maxHp: Number.NaN },
      { speciesId: 'common_c', hp: 10, maxHp: 100 },
    ];
    expect(resolveRecommendedPactReplaceSlot(nanMaxFirst, 0, rarityMap)).toBe(2);

    const nanMaxSecond: readonly PactReplaceSlotCandidate[] = [
      { speciesId: 'common_a', hp: 100, maxHp: 100 },
      { speciesId: 'common_c', hp: 10, maxHp: 100 },
      { speciesId: 'common_b', hp: 50, maxHp: Number.NaN },
    ];
    expect(resolveRecommendedPactReplaceSlot(nanMaxSecond, 0, rarityMap)).toBe(1);

    // 3. Exact BigInt cross-product distinguishes huge / ultra-close ratios without 10000-bp truncation or float64 overflow!
    // Slot 1: 100_000 / 100_001 (strictly lower ratio than Slot 2: 100_001 / 100_002!)
    // Under old `Math.floor((hp * 10000) / maxHp)`: BOTH truncated to 9999 -> wrongly tie-broke to higher index 2!
    const closeRatios: readonly PactReplaceSlotCandidate[] = [
      { speciesId: 'common_a', hp: 100, maxHp: 100 },
      { speciesId: 'common_b', hp: 100_000, maxHp: 100_001 },
      { speciesId: 'common_c', hp: 100_001, maxHp: 100_002 },
    ];
    expect(resolveRecommendedPactReplaceSlot(closeRatios, 0, rarityMap)).toBe(1);

    // Huge safe integers where `safeHp * 10000` overflows float64 (`1e15 * 1e4 = 1e19 > MAX_SAFE_INTEGER`):
    const hugeRatios: readonly PactReplaceSlotCandidate[] = [
      { speciesId: 'common_a', hp: 100, maxHp: 100 },
      { speciesId: 'common_b', hp: 1_000_000_000_000_000, maxHp: 1_000_000_000_000_002 },
      { speciesId: 'common_c', hp: 1_000_000_000_000_000, maxHp: 1_000_000_000_000_001 },
    ];
    expect(resolveRecommendedPactReplaceSlot(hugeRatios, 0, rarityMap)).toBe(1);
  });
});
