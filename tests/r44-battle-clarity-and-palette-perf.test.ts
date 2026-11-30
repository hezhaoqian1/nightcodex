import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Mock Phaser with spyable CanvasTexture & game.canvas
// =============================================================================

const phaserMockState: {
  nextCanvasRect: DOMRect | null;
  canvasRectCalls: number;
} = {
  nextCanvasRect: null,
  canvasRectCalls: 0,
};

vi.mock('phaser', () => ({
  default: {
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
      public readonly game = {
        get canvas() {
          if (phaserMockState.nextCanvasRect === null) {
            return null;
          }
          return {
            getBoundingClientRect: () => {
              phaserMockState.canvasRectCalls += 1;
              return phaserMockState.nextCanvasRect!;
            },
          };
        },
      };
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
import { VIEWPORT } from '../src/render/coords';
import { PALETTE, hexToRgb, withAlpha } from '../src/render/palette';
import { saveMetaProgress, saveRunState, type MetaProgress } from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type DungeonFloor, type EnemyIntent, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleEventView, BattleView, EnemyIntentView, SaveNoticeView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM + Canvas2D Recorder Harness
// =============================================================================

interface RecordedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly fillStyle: string;
}

interface RecordedStroke {
  readonly strokeStyle: string;
  readonly op: 'stroke' | 'strokeRect';
}

interface StageRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedText[];
  readonly strokes: RecordedStroke[];
  readonly saveDepth: () => number;
}

function createStageRecorder(): StageRecorder {
  const texts: RecordedText[] = [];
  const strokes: RecordedStroke[] = [];
  let depth = 0;
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let currentFont = '600 12px monospace';
  const fontStack: string[] = [];

  const noop = (): void => {};

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string | CanvasGradient | CanvasPattern) {
      fillStyle = typeof v === 'string' ? v : '<grad>';
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string | CanvasGradient | CanvasPattern) {
      strokeStyle = typeof v === 'string' ? v : '<grad>';
    },
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      depth += 1;
      fontStack.push(currentFont);
    },
    restore() {
      depth -= 1;
      const prev = fontStack.pop();
      if (prev !== undefined) currentFont = prev;
    },
    setTransform: noop,
    resetTransform: noop,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    translate: noop,
    scale: noop,
    rotate: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect() {
      strokes.push({ strokeStyle, op: 'strokeRect' });
    },
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    roundRect: noop,
    clip: noop,
    fill: noop,
    stroke() {
      strokes.push({ strokeStyle, op: 'stroke' });
    },
    fillText(text: string, x: number, y: number) {
      texts.push({ text, x, y, fillStyle });
    },
    strokeText: noop,
    drawImage: noop,
    setLineDash: noop,
    measureText: (text: string) => ({ width: text.length * 7.4 }) as TextMetrics,
    createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    texts,
    strokes,
    saveDepth: () => depth,
  };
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

interface FakeDomCounters {
  codexBtnRectCalls: number;
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public textContent = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public value = '';
  public placeholder = '';
  public title = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  private readonly classes = new Set<string>();
  private readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  public customRect: DOMRect | null = null;
  public readonly counters: FakeDomCounters;

  public constructor(tag: string, counters: FakeDomCounters) {
    super();
    this.tagName = tag.toUpperCase();
    this.counters = counters;
  }

  public get className(): string {
    return [...this.classes].join(' ');
  }

  public set className(v: string) {
    this.classes.clear();
    for (const tok of v.split(/\s+/)) {
      if (tok) this.classes.add(tok);
    }
  }

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classes.add(t);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classes.delete(t);
    },
    toggle: (token: string, force?: boolean) => {
      if (force === true) {
        this.classes.add(token);
        return true;
      }
      if (force === false) {
        this.classes.delete(token);
        return false;
      }
      if (this.classes.has(token)) {
        this.classes.delete(token);
        return false;
      }
      this.classes.add(token);
      return true;
    },
    contains: (token: string) => this.classes.has(token),
  };

  public setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  public addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  public removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  public focus(): void {}
  public blur(): void {}
  public scrollIntoView(): void {}
  public closest(): FakeElement | null {
    return null;
  }

  public querySelector(selector: string): FakeElement | null {
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      if (this.classes.has(cls)) {
        return this;
      }
      for (const child of this.children) {
        const hit = child.querySelector(selector);
        if (hit !== null) return hit;
      }
    }
    return null;
  }

  public querySelectorAll(): FakeElement[] {
    return [];
  }

  public getBoundingClientRect(): DOMRect {
    if (this.classes.has('nc-codex-btn')) {
      this.counters.codexBtnRectCalls += 1;
    }
    if (this.customRect !== null) {
      return this.customRect;
    }
    return makeDomRect(1020, 8, 152, 32);
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== '2d') return null;
    return createStageRecorder().ctx;
  }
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
  };
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

const GLOBAL_KEYS = [
  'document',
  'window',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
] as const;

interface InstalledDom {
  readonly host: FakeElement;
  readonly counters: FakeDomCounters;
  readonly windowListeners: Map<string, Set<(...args: unknown[]) => void>>;
  readonly dispatchWindow: (event: string) => void;
  readonly restore: () => void;
}

function installFakeDom(search = '?seed=4401', storage?: Storage): InstalledDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const counters: FakeDomCounters = { codexBtnRectCalls: 0 };
  const host = new FakeElement('div', counters);
  const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const memStorage = storage ?? createMemoryStorage();

  const fakeDocument = {
    body: host,
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag, counters),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search },
    localStorage: memStorage,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLInputElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: memStorage, configurable: true, writable: true });

  return {
    host,
    counters,
    windowListeners,
    dispatchWindow: (event: string) => {
      const set = windowListeners.get(event);
      if (!set) return;
      for (const fn of [...set]) {
        fn({});
      }
    },
    restore: () => {
      for (const key of GLOBAL_KEYS) {
        const desc = prev.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

function enterFirstBattle(
  seed = 20261128,
  starterParty: readonly { readonly speciesId: string }[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK });
  const dirDeltas: ReadonlyArray<readonly ['up' | 'right' | 'down' | 'left', number, number]> = [
    ['up', 0, -1],
    ['right', 1, 0],
    ['down', 0, 1],
    ['left', -1, 0],
  ];
  for (let steps = 0; steps < 200 && state.phase !== 'battle'; steps += 1) {
    const floor = state.dungeon;
    const target = floor.encounters.find((e) => !e.resolved);
    if (!target) break;
    // BFS one step from playerPos toward target.pos
    const startKey = `${floor.playerPos.x},${floor.playerPos.y}`;
    const goalKey = `${target.pos.x},${target.pos.y}`;
    const queue: Array<{ readonly x: number; readonly y: number; readonly firstDir: 'up' | 'right' | 'down' | 'left' | null }> = [
      { x: floor.playerPos.x, y: floor.playerPos.y, firstDir: null },
    ];
    const visited = new Set<string>([startKey]);
    let chosenDir: 'up' | 'right' | 'down' | 'left' = 'right';
    while (queue.length > 0) {
      const cur = queue.shift()!;
      const curKey = `${cur.x},${cur.y}`;
      if (curKey === goalKey && cur.firstDir !== null) {
        chosenDir = cur.firstDir;
        break;
      }
      for (const [d, dx, dy] of dirDeltas) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        if (nx < 0 || ny < 0 || nx >= floor.width || ny >= floor.height) continue;
        const nKey = `${nx},${ny}`;
        if (visited.has(nKey)) continue;
        if (floor.tiles[ny * floor.width + nx] === 'wall') continue;
        visited.add(nKey);
        queue.push({ x: nx, y: ny, firstDir: cur.firstDir ?? d });
      }
    }
    state = step(state, { type: 'move', dir: chosenDir }, CONTENT_PACK);
  }
  expect(state.phase).toBe('battle');
  return state;
}

function blendRgbaOverHex(
  fgHex: string,
  alpha: number,
  bgHex: string,
): { readonly r: number; readonly g: number; readonly b: number } {
  const fg = hexToRgb(fgHex);
  const bg = hexToRgb(bgHex);
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

function rgbLuminance(rgb: { readonly r: number; readonly g: number; readonly b: number }): number {
  const toLinear = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

function compositeContrast(fgHex: string, alpha: number, bgHex: string): number {
  const blended = blendRgbaOverHex(fgHex, alpha, bgHex);
  const l1 = rgbLuminance(blended);
  const l2 = rgbLuminance(hexToRgb(bgHex));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  phaserMockState.nextCanvasRect = null;
  phaserMockState.canvasRectCalls = 0;
  vi.restoreAllMocks();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// R44-A #1 [P1]: palette.ts withAlpha() zero-churn quantized lookup for PALETTE
// =============================================================================

describe('R44-A #1 [P1]: palette.ts withAlpha() zero-churn quantized cache', () => {
  it('serves animated PALETTE token alpha loops with zero Map.delete, zero Map.set, and zero toFixed() churn after warm-up', () => {
    const paletteTokens = Object.values(PALETTE);
    const sampleAlphas = [0, 0.12, 0.25, 0.375, 0.5, 0.62, 0.72, 0.86, 1];

    // Warm all sample slots for all locked PALETTE tokens
    for (const hex of paletteTokens) {
      const { r, g, b } = hexToRgb(hex);
      for (const a of sampleAlphas) {
        expect(withAlpha(hex, a)).toBe(`rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`);
      }
    }

    // Flood Tier-2 with 1,500 non-PALETTE transient hexes — locked PALETTE tables must never evict!
    for (let i = 0; i < 1500; i += 1) {
      const transientHex = `#${(0x550000 + (i % 5)).toString(16).toUpperCase().padStart(6, '0')}`;
      withAlpha(transientHex, ((i % 300) + 1) / 301);
    }

    // Now spy on Map mutations and Number.prototype.toFixed during 3,000 hot PALETTE VFX hits
    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');

    for (let iter = 0; iter < 10; iter += 1) {
      for (const hex of paletteTokens) {
        for (const a of sampleAlphas) {
          const out = withAlpha(hex, a);
          expect(out.startsWith('rgba(')).toBe(true);
        }
      }
    }

    expect(mapDeleteSpy).not.toHaveBeenCalled();
    expect(mapSetSpy).not.toHaveBeenCalled();
    expect(toFixedSpy).not.toHaveBeenCalled();
  });

  it('keeps PALETTE_ALPHA_TABLES zero-churn fast path in src/render/palette.ts alongside bounded WITH_ALPHA_CACHE', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/render/palette.ts'), 'utf8');
    expect(src).toContain('PALETTE_ALPHA_TABLES');
    expect(src).toContain('WITH_ALPHA_CACHE');
  });
});

// =============================================================================
// R44-A #2 [P1]: Battle back-row `后60%` vs `[J] 越排满伤` clarity
// =============================================================================

describe('R44-A #2 [P1]: Back-row snipe pill `[J] 越排满伤` and context-accurate back-foe mini-plate row tags', () => {
  it('renders `[J] 越排满伤` pill and non-contradictory back-row mini-plate tags across active snipe, cleared front, and front-row lead', () => {
    activeDom = installFakeDom();
    const uiContainer = new FakeElement('div', activeDom.counters);
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const battleRun = enterFirstBattle(20261128, [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
      ]);
      const templateEnemy = battleRun.battle!.enemies[0]!;
      const duoRun: RunState = {
        ...battleRun,
        battle: {
          ...battleRun.battle!,
          enemies: [
            { ...templateEnemy, uid: 'foe_front', speciesId: 'seal_stele', row: 'front', hp: 72, maxHp: 72, shield: 0 },
            { ...templateEnemy, uid: 'foe_back', speciesId: 'echo_knell', row: 'back', hp: 58, maxHp: 58, shield: 0 },
          ],
        },
      };
      const echoVm = projectRunStateToViewModel(duoRun, { content: CONTENT_PACK });

      const access = scene as unknown as {
        currentVm: UiViewModel;
        selectedTargetIndex: number;
        hasManualTargetSelection: boolean;
        renderBattleStage: (
          ctx: CanvasRenderingContext2D,
          battle: BattleView,
          width: number,
          height: number,
          hidePrimaryFoePlate?: boolean,
        ) => void;
      };

      // Case 1: Active ally is echo_eave (`[J]` rowTarget === 'back'), front foe alive -> `[J] 越排满伤` + `后60%·越排满` or `越排满伤` on back mini-plate
      access.currentVm = echoVm;
      access.selectedTargetIndex = 0;
      access.hasManualTargetSelection = false;
      const snipeRec = createStageRecorder();
      access.renderBattleStage(snipeRec.ctx, echoVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      expect(snipeRec.saveDepth()).toBe(0);
      expect(snipeRec.texts.some((t) => t.text === '[J] 越排满伤')).toBe(true);
      expect(snipeRec.texts.some((t) => t.text === '[J] 越排目标')).toBe(false);
      const backHeaderSnipe = snipeRec.texts.find((t) => t.text.includes('58/58'))?.text ?? '';
      expect(backHeaderSnipe).toMatch(/后60%·越排满|越排满伤/);

      // Case 2: Front foe defeated (`hp === 0`, isFrontCleared === true) while remaining back foes have `row: 'back'` -> `后100%` (never false `后60%`)
      const frontClearedVm: UiViewModel = {
        ...echoVm,
        battle: {
          ...echoVm.battle!,
          foes: [
            { ...echoVm.battle!.foes[0]!, row: 'front', hp: 0 },
            { ...echoVm.battle!.foes[1]!, instanceId: 'foe_back_1', row: 'back', hp: 58, maxHp: 58 },
            { ...echoVm.battle!.foes[1]!, instanceId: 'foe_back_2', name: '鸣钟灵', row: 'back', hp: 44, maxHp: 44 },
          ],
        },
      };
      access.currentVm = frontClearedVm;
      const clearedRec = createStageRecorder();
      access.renderBattleStage(clearedRec.ctx, frontClearedVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      expect(clearedRec.saveDepth()).toBe(0);
      const backHeaderCleared = clearedRec.texts.find((t) => t.text.includes('44/44'))?.text ?? '';
      expect(backHeaderCleared).toContain('后100%');
      expect(backHeaderCleared).not.toContain('后60%');

      // Case 3: Front foe alive & active ally is corrode_moss (`[J]` rowTarget !== 'back') -> accurate `后60%` (no snipe claim)
      const mossRun = enterFirstBattle(20261128, [{ speciesId: 'corrode_moss' }]);
      const mossDuo: RunState = {
        ...mossRun,
        battle: {
          ...mossRun.battle!,
          enemies: [
            { ...templateEnemy, uid: 'foe_front', speciesId: 'seal_stele', row: 'front', hp: 72, maxHp: 72, shield: 0 },
            { ...templateEnemy, uid: 'foe_back', speciesId: 'echo_knell', row: 'back', hp: 58, maxHp: 58, shield: 0 },
          ],
        },
      };
      const mossVm = projectRunStateToViewModel(mossDuo, { content: CONTENT_PACK });
      access.currentVm = mossVm;
      access.selectedTargetIndex = 0;
      access.hasManualTargetSelection = false;
      const mossRec = createStageRecorder();
      access.renderBattleStage(mossRec.ctx, mossVm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      expect(mossRec.saveDepth()).toBe(0);
      const backHeaderMoss = mossRec.texts.find((t) => t.text.includes('58/58'))?.text ?? '';
      expect(backHeaderMoss).toContain('后60%');
      expect(backHeaderMoss).not.toContain('越排');
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// R44-A #3 [P1]: Enemy back-row snipe intent (`snipe` kind + `袭后排` + distinct warning styling)
// =============================================================================

describe('R44-A #3 [P1]: Enemy back-row snipe intent disambiguation (`袭后排` / `▲ 袭后` / `snipe` kind)', () => {
  it('projects targetRow=back intents with kind=snipe, bench slot [2]/[3] or front fallback, and zero ambiguous 切后 copy', () => {
    const battleRun = enterFirstBattle(20261128, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);
    const snipeIntent: EnemyIntent = {
      actorUid: battleRun.battle!.enemies[0]!.uid,
      skillId: 'echo_bell',
      targetSide: 'player',
      targetRow: 'back',
      estimatedDamage: 14,
    };

    // Case A: Slot [2] (index 1) is the first living bench ally -> `袭后排[2]` / `▲ 袭后[2] 14伤`
    const runSlot2: RunState = {
      ...battleRun,
      battle: { ...battleRun.battle!, enemyIntents: [snipeIntent] },
    };
    const vm2 = projectRunStateToViewModel(runSlot2, { content: CONTENT_PACK });
    const intent2 = vm2.battle?.enemyIntents?.[0];
    expect(intent2?.kind).toBe('snipe');
    expect(intent2?.label).toContain('袭后排[2]');
    expect(intent2?.label).not.toContain('切后');
    expect(intent2?.shortLabel).toContain('▲ 袭后[2]');
    expect(intent2?.shortLabel).not.toContain('切后');

    // Case B: Slot [2] fainted -> targets living slot [3] (index 2) -> `袭后排[3]` / `▲ 袭后[3] 14伤`
    const runSlot3: RunState = {
      ...runSlot2,
      party: {
        ...runSlot2.party,
        members: runSlot2.party.members.map((m, idx) => (idx === 1 ? { ...m, hp: 0 } : m)),
      },
    };
    const vm3 = projectRunStateToViewModel(runSlot3, { content: CONTENT_PACK });
    const intent3 = vm3.battle?.enemyIntents?.[0];
    expect(intent3?.kind).toBe('snipe');
    expect(intent3?.label).toContain('袭后排[3]');
    expect(intent3?.shortLabel).toContain('▲ 袭后[3]');

    // Case C: Bench empty (solo living front ally) -> falls back to front -> mentions `袭后排` and `前锋`
    const runSolo: RunState = {
      ...runSlot2,
      party: {
        ...runSlot2.party,
        members: [runSlot2.party.members[0]!],
      },
    };
    const vmSolo = projectRunStateToViewModel(runSolo, { content: CONTENT_PACK });
    const intentSolo = vmSolo.battle?.enemyIntents?.[0];
    expect(intentSolo?.kind).toBe('snipe');
    expect(intentSolo?.label).toContain('袭后排');
    expect(intentSolo?.label).toContain('前锋');
    expect(intentSolo?.shortLabel).toContain('▲ 袭后→前锋');
  });

  it('renders `snipe` intents in ExploreScene with distinct PALETTE.foeOchre border, PALETTE.amberBright text, and ▲ glyph', () => {
    activeDom = installFakeDom();
    const uiContainer = new FakeElement('div', activeDom.counters);
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const access = scene as unknown as {
        resolveIntentVisual: (
          intent: EnemyIntentView,
          isEnraged: boolean,
        ) => {
          readonly fill: string;
          readonly border: string;
          readonly textColor: string;
          readonly plateText: string;
          readonly miniText: string;
        };
      };

      const snipeVis = access.resolveIntentVisual(
        {
          actorUid: 'foe_0',
          targetRow: 'back',
          estimatedDamage: 14,
          kind: 'snipe',
          label: '袭后排[2] · 预计 14 伤',
          shortLabel: '▲ 袭后[2] 14伤',
        },
        false,
      );
      expect(snipeVis.border).toBe(PALETTE.foeOchre);
      expect(snipeVis.textColor).toBe(PALETTE.amberBright);
      expect(snipeVis.plateText).toContain('▲');
      expect(snipeVis.plateText).toContain('袭后排[2]');
      expect(snipeVis.miniText).toContain('▲ 袭后[2]');

      // Also falls back to snipe styling when `kind` is omitted on a legacy `targetRow: 'back'` intent
      const inferredSnipeVis = access.resolveIntentVisual(
        {
          actorUid: 'foe_0',
          targetRow: 'back',
          estimatedDamage: 11,
          label: '',
        },
        false,
      );
      expect(inferredSnipeVis.border).toBe(PALETTE.foeOchre);
      expect(inferredSnipeVis.textColor).toBe(PALETTE.amberBright);
      expect(inferredSnipeVis.plateText).toContain('▲');
      expect(inferredSnipeVis.plateText).toContain('袭后排');
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// R44-A #4 [P1]: Tightened boot/save recovery notices (zero raw ⚠ U+26A0)
// =============================================================================

describe('R44-A #4 [P1]: Concise boot/save recovery notices without raw ⚠ glyph', () => {
  it('emits tightened, non-emoji save notices across resumed, meta_loaded, and degraded save boot paths', () => {
    // 1. Resumed local run save
    const storageResume = createMemoryStorage();
    const run = createRun(20261128, { starterParty: [{ speciesId: 'echo_eave' }], content: CONTENT_PACK });
    expect(saveRunState(run, storageResume).ok).toBe(true);
    activeDom = installFakeDom('', storageResume);
    const resumeScene = new ExploreScene() as unknown as { saveNotice: SaveNoticeView | null; dispose: () => void };
    try {
      const text = resumeScene.saveNotice?.text ?? '';
      expect(text.length).toBeGreaterThan(0);
      expect(text.length).toBeLessThanOrEqual(40);
      expect(text).not.toContain('⚠');
      expect(text).toContain(`${run.codex.pactedSpeciesCount}/${run.codex.totalSpeciesCount}`);
    } finally {
      resumeScene.dispose();
      activeDom.restore();
      activeDom = null;
    }

    // 2. Corrupted run save + valid meta save -> run_degraded warning notice
    const storageRunBad = createMemoryStorage();
    const meta: MetaProgress = {
      codex: run.codex,
      unlockedRelicIds: [],
      bestFloor: 2,
      runsCompleted: 0,
      runsAttempted: 1,
    };
    expect(saveMetaProgress(meta, storageRunBad).ok).toBe(true);
    storageRunBad.setItem('nightcodex.run.v1', '{corrupt-json');
    activeDom = installFakeDom('', storageRunBad);
    const runBadScene = new ExploreScene() as unknown as { saveNotice: SaveNoticeView | null; dispose: () => void };
    try {
      const text = runBadScene.saveNotice?.text ?? '';
      expect(runBadScene.saveNotice?.tone).toBe('warn');
      expect(text.length).toBeGreaterThan(0);
      expect(text.length).toBeLessThanOrEqual(40);
      expect(text).not.toContain('⚠');
      expect(text).toContain(`/${CONTENT_PACK.species.length}`);
      expect(text).toContain('保留兽谱');
    } finally {
      runBadScene.dispose();
      activeDom.restore();
      activeDom = null;
    }

    // 3. Corrupted meta save -> metaDegraded warning notice
    const storageMetaBad = createMemoryStorage();
    storageMetaBad.setItem('nightcodex.meta.v1', '{corrupt-meta');
    activeDom = installFakeDom('', storageMetaBad);
    const metaBadScene = new ExploreScene() as unknown as { saveNotice: SaveNoticeView | null; dispose: () => void };
    try {
      const text = metaBadScene.saveNotice?.text ?? '';
      expect(metaBadScene.saveNotice?.tone).toBe('warn');
      expect(text.length).toBeGreaterThan(0);
      expect(text.length).toBeLessThanOrEqual(40);
      expect(text).not.toContain('⚠');
      expect(text).toContain('原槽已保护');
    } finally {
      metaBadScene.dispose();
    }
  });
});

// =============================================================================
// R44-A #5 [P1/P2]: Explored Sanctuary Hearth & Defeated Primary Enemy Contrast
// =============================================================================

describe('R44-A #5 [P1/P2]: Contrast fixes for explored sanctuary hearths and defeated primary enemy plate', () => {
  it('raises explored sanctuary unused teal stroke to 0.58 (>=3.5:1) and spent ash stroke to 0.62 (>=3.2:1)', () => {
    activeDom = installFakeDom();
    const uiContainer = new FakeElement('div', activeDom.counters);
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const access = scene as unknown as {
        drawSanctuaryHearths: (
          ctx: CanvasRenderingContext2D,
          dungeon: DungeonFloor,
          metrics: { readonly tileSize: number; readonly originX: number; readonly originY: number },
          animTime: number,
        ) => void;
      };

      const baseRun = createRun(20261128, { starterParty: [{ speciesId: 'echo_eave' }], content: CONTENT_PACK });
      const w = baseRun.dungeon.width;
      const h = baseRun.dungeon.height;
      const visible = new Array<boolean>(w * h).fill(false);
      const explored = new Array<boolean>(w * h).fill(true);
      const mockDungeon: DungeonFloor = {
        ...baseRun.dungeon,
        visible,
        explored,
        sanctuaries: [
          { id: 'sanc_unused', pos: { x: 2, y: 2 }, used: false },
          { id: 'sanc_spent', pos: { x: 4, y: 2 }, used: true },
        ],
      };

      const rec = createStageRecorder();
      access.drawSanctuaryHearths(rec.ctx, mockDungeon, { tileSize: 48, originX: 40, originY: 40 }, 0.5);
      expect(rec.saveDepth()).toBe(0);

      const expectedUnusedStroke = withAlpha(PALETTE.allyTeal, 0.58);
      const expectedSpentStroke = withAlpha(PALETTE.textMuted, 0.62);
      expect(rec.strokes.some((s) => s.strokeStyle === expectedUnusedStroke)).toBe(true);
      expect(rec.strokes.some((s) => s.strokeStyle === expectedSpentStroke)).toBe(true);
      expect(rec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.allyTeal, 0.45))).toBe(false);
      expect(rec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.textMuted, 0.42))).toBe(false);

      // Verify contrast ratios against explored dark grounds
      expect(compositeContrast(PALETTE.allyTeal, 0.58, PALETTE.bgIndigo)).toBeGreaterThanOrEqual(3.5);
      expect(compositeContrast(PALETTE.textMuted, 0.62, PALETTE.bgAbyss)).toBeGreaterThanOrEqual(3.2);
    } finally {
      scene.dispose();
    }
  });

  it('raises defeated primary enemy intent border to withAlpha(PALETTE.borderStrong, 0.86) (>=3.5:1)', () => {
    activeDom = installFakeDom();
    const uiContainer = new FakeElement('div', activeDom.counters);
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const battleRun = enterFirstBattle(20261128, [{ speciesId: 'echo_eave' }]);
      const vm = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });
      const deadFoe = { ...vm.battle!.foes[0]!, hp: 0 };

      const access = scene as unknown as {
        drawEnemyStatusPlate: (
          ctx: CanvasRenderingContext2D,
          foe: BattleView['foes'][number],
          intent: EnemyIntentView | null,
          enrageStacks: number,
          effectiveHostility: number,
          isSelectedTarget: boolean,
        ) => void;
      };

      const rec = createStageRecorder();
      access.drawEnemyStatusPlate(rec.ctx, deadFoe, null, 0, deadFoe.hostility, false);
      expect(rec.saveDepth()).toBe(0);

      expect(rec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.borderStrong, 0.86))).toBe(true);
      expect(rec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.borderStrong, 0.72))).toBe(false);
      expect(compositeContrast(PALETTE.borderStrong, 0.86, PALETTE.inkDeep)).toBeGreaterThanOrEqual(3.5);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// R44-A #6 [P2]: Cached Codex Button Anchor (Zero Reflow on bind_success + Resize Invalidation)
// =============================================================================

describe('R44-A #6 [P2]: ExploreScene caches Codex button anchor across bind_success and invalidates on resize', () => {
  it('invokes 0 getBoundingClientRect() calls during bind_success after mount, invalidates on resize, and cleans up listener on dispose', () => {
    activeDom = installFakeDom();
    phaserMockState.nextCanvasRect = makeDomRect(0, 0, 1280, 720);
    const uiContainer = new FakeElement('div', activeDom.counters);
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const battleRun = enterFirstBattle(20261128, [{ speciesId: 'echo_eave' }]);
      const vm = projectRunStateToViewModel(battleRun, { content: CONTENT_PACK });

      const codexBtn = uiContainer.querySelector('.nc-codex-btn');
      expect(codexBtn).not.toBeNull();
      // Mount should have registered a resize listener
      expect((activeDom.windowListeners.get('resize')?.size ?? 0)).toBeGreaterThanOrEqual(1);

      const capturedVfxPos: Array<{ readonly x: number; readonly y: number } | undefined> = [];
      const access = scene as unknown as {
        vfx: { trigger: (ev: BattleEventView, opts?: { codexButtonPos?: { x: number; y: number } }) => void };
        triggerBattleEventFeedback: (
          ev: BattleEventView,
          battle: BattleView,
          posById: ReadonlyMap<string, { x: number; y: number }>,
          fallbackPosById: ReadonlyMap<string, { x: number; y: number }>,
          prevPosById: ReadonlyMap<string, { x: number; y: number }>,
          elemById: ReadonlyMap<string, 'metal' | 'wood' | 'water' | 'fire' | 'earth'>,
          skipAudio?: boolean,
        ) => void;
      };
      vi.spyOn(access.vfx, 'trigger').mockImplementation((_ev, opts) => {
        capturedVfxPos.push(opts?.codexButtonPos);
      });

      // Reset rect counters after mount: subsequent bind_success events MUST NOT trigger synchronous reflow!
      activeDom.counters.codexBtnRectCalls = 0;
      phaserMockState.canvasRectCalls = 0;

      const bindEv: BattleEventView = {
        id: 'bind-1',
        kind: 'bind_success',
        sourceId: vm.battle!.allies[0]!.instanceId,
        targetId: vm.battle!.foes[0]!.instanceId,
        value: 1,
        effectiveness: null,
        label: '结契成功',
      };
      const emptyPos = new Map<string, { x: number; y: number }>();
      const emptyElem = new Map<string, 'metal' | 'wood' | 'water' | 'fire' | 'earth'>();

      access.triggerBattleEventFeedback(bindEv, vm.battle!, emptyPos, emptyPos, emptyPos, emptyElem, true);
      access.triggerBattleEventFeedback(bindEv, vm.battle!, emptyPos, emptyPos, emptyPos, emptyElem, true);
      access.triggerBattleEventFeedback(bindEv, vm.battle!, emptyPos, emptyPos, emptyPos, emptyElem, true);

      expect(activeDom.counters.codexBtnRectCalls).toBe(0);
      expect(phaserMockState.canvasRectCalls).toBe(0);
      expect(capturedVfxPos).toHaveLength(3);
      expect(capturedVfxPos[0]).toEqual({ x: 1096, y: 24 });

      // Resize invalidates cache -> next bind_success re-measures ONCE, and following bind_success adds 0!
      codexBtn!.customRect = makeDomRect(800, 12, 160, 32);
      activeDom.dispatchWindow('resize');

      access.triggerBattleEventFeedback(bindEv, vm.battle!, emptyPos, emptyPos, emptyPos, emptyElem, true);
      expect(activeDom.counters.codexBtnRectCalls).toBe(1);
      expect(phaserMockState.canvasRectCalls).toBe(1);
      expect(capturedVfxPos[3]).toEqual({ x: 880, y: 28 });

      access.triggerBattleEventFeedback(bindEv, vm.battle!, emptyPos, emptyPos, emptyPos, emptyElem, true);
      expect(activeDom.counters.codexBtnRectCalls).toBe(1);
      expect(phaserMockState.canvasRectCalls).toBe(1);
    } finally {
      scene.dispose();
    }

    // Resize listener must be cleaned up on dispose
    expect(activeDom.windowListeners.get('resize')?.size ?? 0).toBe(0);
  });
});
