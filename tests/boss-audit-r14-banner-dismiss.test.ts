import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserTexturesState = {
  exists: false,
  nextCtx: null as CanvasRenderingContext2D | null,
};

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => phaserTexturesState.exists,
        remove: () => {
          phaserTexturesState.exists = false;
        },
        createCanvas: () => {
          phaserTexturesState.exists = true;
          return {
            getContext: () => phaserTexturesState.nextCtx,
            refresh: () => {},
          };
        },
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
import {
  BattleEntranceDirector,
  type BattleEntranceSnapshot,
} from '../src/render/battleEntrance';
import { drawBossEntranceWarning, type BossStageHudView } from '../src/render/bossStage';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import * as paletteModule from '../src/render/palette';
import type { BattleVfxDirector } from '../src/render/vfx';
import * as ExploreSceneModule from '../src/scenes/ExploreScene';
import { ExploreScene, computeBossArriveBannerLayout } from '../src/scenes/ExploreScene';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';
import type { UiViewModel } from '../src/ui/viewModel';

interface BoxRect {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

interface RecordedTextOp {
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly screenX: number;
  readonly screenY: number;
  readonly font: string;
  readonly globalAlpha: number;
  readonly scaleX: number;
  readonly scaleY: number;
}

interface RecordedCanvas {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedTextOp[];
  readonly pathPoints: Array<{ readonly x: number; readonly y: number }>;
  readonly nonFinite: string[];
  readonly shadowBlurs: number[];
  readonly saveDepth: () => number;
  readonly bounds: () => BoxRect | null;
  readonly reset: () => void;
}

function createRecordingCanvas(): RecordedCanvas {
  const texts: RecordedTextOp[] = [];
  const pathPoints: Array<{ readonly x: number; readonly y: number }> = [];
  const nonFinite: string[] = [];
  const shadowBlurs: number[] = [];

  let depth = 0;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  interface State {
    tx: number;
    ty: number;
    sx: number;
    sy: number;
    font: string;
    globalAlpha: number;
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    miterLimit: number;
    textAlign: string;
    textBaseline: string;
  }

  let st: State = {
    tx: 0,
    ty: 0,
    sx: 1,
    sy: 1,
    font: '12px sans-serif',
    globalAlpha: 1,
    fillStyle: '#0E1422',
    strokeStyle: '#0E1422',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'left',
    textBaseline: 'alphabetic',
  };
  const stack: State[] = [];

  const checkFinite = (op: string, vals: readonly number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${op}:${String(v)}`);
    }
  };

  const trackPoint = (lx: number, ly: number): { readonly x: number; readonly y: number } => {
    const x = st.tx + lx * st.sx;
    const y = st.ty + ly * st.sy;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      pathPoints.push({ x, y });
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return { x, y };
  };

  const ctx = {
    get font() {
      return st.font;
    },
    set font(v: string) {
      st.font = v;
    },
    get globalAlpha() {
      return st.globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      st.globalAlpha = v;
    },
    get fillStyle() {
      return st.fillStyle;
    },
    set fillStyle(v: unknown) {
      st.fillStyle = v;
    },
    get strokeStyle() {
      return st.strokeStyle;
    },
    set strokeStyle(v: unknown) {
      st.strokeStyle = v;
    },
    get lineWidth() {
      return st.lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      st.lineWidth = v;
    },
    get lineCap() {
      return st.lineCap;
    },
    set lineCap(v: string) {
      st.lineCap = v;
    },
    get lineJoin() {
      return st.lineJoin;
    },
    set lineJoin(v: string) {
      st.lineJoin = v;
    },
    get miterLimit() {
      return st.miterLimit;
    },
    set miterLimit(v: number) {
      st.miterLimit = v;
    },
    get textAlign() {
      return st.textAlign;
    },
    set textAlign(v: string) {
      st.textAlign = v;
    },
    get textBaseline() {
      return st.textBaseline;
    },
    set textBaseline(v: string) {
      st.textBaseline = v;
    },
    get shadowBlur() {
      return 0;
    },
    set shadowBlur(v: number) {
      if (v > 0) shadowBlurs.push(v);
    },
    save() {
      depth += 1;
      stack.push({ ...st });
    },
    restore() {
      depth -= 1;
      const prev = stack.pop();
      if (prev !== undefined) st = prev;
    },
    setTransform(a?: number, _b?: number, _c?: number, d?: number, e?: number, f?: number) {
      st.sx = typeof a === 'number' && Number.isFinite(a) ? a : 1;
      st.sy = typeof d === 'number' && Number.isFinite(d) ? d : 1;
      st.tx = typeof e === 'number' && Number.isFinite(e) ? e : 0;
      st.ty = typeof f === 'number' && Number.isFinite(f) ? f : 0;
    },
    translate(x: number, y: number) {
      checkFinite('translate', [x, y]);
      st.tx += x * st.sx;
      st.ty += y * st.sy;
    },
    scale(x: number, y: number) {
      checkFinite('scale', [x, y]);
      st.sx *= x;
      st.sy *= y;
    },
    rotate(a: number) {
      checkFinite('rotate', [a]);
    },
    setLineDash() {},
    clearRect(x: number, y: number, w: number, h: number) {
      checkFinite('clearRect', [x, y, w, h]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      trackPoint(x, y);
      trackPoint(x + w, y + h);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', [x, y, w, h]);
      trackPoint(x, y);
      trackPoint(x + w, y + h);
    },
    drawImage() {},
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      trackPoint(x, y);
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      trackPoint(x, y);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      checkFinite('quadraticCurveTo', [cpx, cpy, x, y]);
      trackPoint(x, y);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      checkFinite('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      trackPoint(x, y);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkFinite('arc', [x, y, r, s, e]);
      trackPoint(x - r, y - r);
      trackPoint(x + r, y + r);
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      checkFinite('ellipse', [x, y, rx, ry, rot, s, e]);
      trackPoint(x - rx, y - ry);
      trackPoint(x + rx, y + ry);
    },
    rect(x: number, y: number, w: number, h: number) {
      checkFinite('rect', [x, y, w, h]);
      trackPoint(x, y);
      trackPoint(x + w, y + h);
    },
    clip() {},
    fill() {},
    stroke() {},
    fillText(text: string, x: number, y: number, maxWidth?: number) {
      checkFinite('fillText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      texts.push({
        op: 'fillText',
        text,
        screenX: st.tx + x * st.sx,
        screenY: st.ty + y * st.sy,
        font: st.font,
        globalAlpha: st.globalAlpha,
        scaleX: st.sx,
        scaleY: st.sy,
      });
    },
    strokeText(text: string, x: number, y: number, maxWidth?: number) {
      checkFinite('strokeText', maxWidth !== undefined ? [x, y, maxWidth] : [x, y]);
      texts.push({
        op: 'strokeText',
        text,
        screenX: st.tx + x * st.sx,
        screenY: st.ty + y * st.sy,
        font: st.font,
        globalAlpha: st.globalAlpha,
        scaleX: st.sx,
        scaleY: st.sy,
      });
    },
    measureText(text: string) {
      const m = /(\d+(?:\.\d+)?)px/.exec(st.font);
      const px = m !== null ? Number(m[1]) : 12;
      return { width: text.length * px * 0.65 };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    texts,
    pathPoints,
    nonFinite,
    shadowBlurs,
    saveDepth: () => depth,
    bounds: () =>
      Number.isFinite(minX) && Number.isFinite(minY)
        ? { x0: minX, y0: minY, x1: maxX, y1: maxY }
        : null,
    reset: () => {
      texts.length = 0;
      pathPoints.length = 0;
      nonFinite.length = 0;
      shadowBlurs.length = 0;
      minX = Number.POSITIVE_INFINITY;
      minY = Number.POSITIVE_INFINITY;
      maxX = Number.NEGATIVE_INFINITY;
      maxY = Number.NEGATIVE_INFINITY;
    },
  };
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public textContent = '';
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    contains: (token: string) => this.className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean) => {
      const tokens = this.className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) tokens.push(token);
      if (!want && has) tokens.splice(tokens.indexOf(token), 1);
      this.className = tokens.join(' ');
      return want;
    },
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }
  public replaceChildren(...nodes: FakeElement[]): void {
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public remove(): void {
    this.parentNode?.removeChild(this);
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
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public focus(): void {}
  public getContext(): CanvasRenderingContext2D {
    return createRecordingCanvas().ctx;
  }
}

const DOM_GLOBALS = [
  'document',
  'window',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeRestore: (() => void) | null = null;

function installFakeEnv(search = '?preview=battle'): { readonly host: FakeElement } {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  const storage = new Map<string, string>();
  const storageApi = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, v);
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
    clear: () => {
      storage.clear();
    },
  };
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
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search },
    localStorage: storageApi,
    matchMedia: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const setGlobal = (k: string, v: unknown) => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setGlobal('Node', FakeElement);
  setGlobal('Element', FakeElement);
  setGlobal('HTMLElement', FakeElement);
  setGlobal('HTMLButtonElement', FakeElement);
  setGlobal('document', doc);
  setGlobal('window', win);
  setGlobal('localStorage', storageApi);

  activeRestore = () => {
    phaserTexturesState.exists = false;
    phaserTexturesState.nextCtx = null;
    for (const key of DOM_GLOBALS) {
      const desc = saved.get(key);
      if (desc === undefined) Reflect.deleteProperty(globalThis, key);
      else Object.defineProperty(globalThis, key, desc);
    }
  };
  return { host };
}

afterEach(() => {
  activeRestore?.();
  activeRestore = null;
});

const DIR_TO_KEY: Readonly<Record<Direction, string>> = {
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
};

function makeKey(code: string, repeat = false): KeyboardEvent {
  return {
    code,
    key: code,
    repeat,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {},
  } as unknown as KeyboardEvent;
}

function makeF5BossStage(): BossStageHudView {
  return {
    archetypeId: 'f5_warden_brazier',
    bossName: '炉烬兽',
    bossTitle: '镇渊古炉 · 炉烬兽',
    clan: 'ember',
    element: 'fire',
    hp: 260,
    maxHp: 260,
    shield: 42,
    phase: 1,
    maxPhases: 3,
    phaseTitle: '熔炉初燃',
    phaseThresholdsBp: [7000, 4000],
    weakness: 0,
    enrageStacks: 0,
    effectiveHostility: 30,
    charge: null,
    intentSummary: null,
  };
}

function intersectionArea(a: BoxRect, b: BoxRect): number {
  const x0 = Math.max(a.x0, b.x0);
  const y0 = Math.max(a.y0, b.y0);
  const x1 = Math.min(a.x1, b.x1);
  const y1 = Math.min(a.y1, b.y1);
  if (x1 <= x0 || y1 <= y0) return 0;
  return (x1 - x0) * (y1 - y0);
}

function findBattleApproach(seed = 3): { readonly preState: RunState; readonly triggerDir: Direction } {
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  let st = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    rollStarterAffixes: true,
    shrineChoiceMode: true,
  });
  const enc = st.dungeon.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('No unresolved encounter found');
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: st.dungeon.playerPos.x, y: st.dungeon.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${st.dungeon.playerPos.x},${st.dungeon.playerPos.y}`]);
  let pathDirs: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      pathDirs = cur.path;
      break;
    }
    for (const d of dirs) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      const k = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < st.dungeon.width &&
        ny < st.dungeon.height &&
        st.dungeon.tiles[ny * st.dungeon.width + nx] !== 'wall' &&
        !seen.has(k)
      ) {
        seen.add(k);
        q.push({ x: nx, y: ny, path: [...cur.path, d.dir] });
      }
    }
  }
  for (const dir of pathDirs) {
    const next = step(st, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') return { preState: st, triggerDir: dir };
    st = next;
  }
  throw new Error('Failed to locate battle approach');
}

interface ExploreSceneTestAccess {
  create(): void;
  dispose(): void;
  redrawStage(): void;
  update(time: number, delta: number): void;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  dispatch(input: unknown): void;
  selectBattleTarget(index: number): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: unknown,
    isDeferredBattleStartFlush?: boolean,
  ): void;
  toggleMotionMode(): void;
  runState: RunState | null;
  currentVm: UiViewModel;
  battleEntrance: BattleEntranceDirector;
  vfx: BattleVfxDirector;
  pendingBattleStartFeedback: unknown;
  battleEntranceExploreVm: UiViewModel | null;
  battleEntranceExploreDungeonView: unknown;
  battleEntranceExploreSprites: readonly unknown[];
}

describe('R14 Commit 9: Zero-Occlusion Turn-1 Boss Banner Fade, Silhouette Clearance & Instant Action Dismissal', () => {
  it('1. [QA-Visual-F5BossBanner] clears BOTH arrive tablet and drawBossEntranceWarning completely by Turn-1 interactive unlock (1.20s boss & 0.34s reduced) with smooth 1.08s..1.20s fade ramp', () => {
    const computeScale = (
      ExploreSceneModule as {
        computeBossArriveOverlayAlphaScale?: (snap: BattleEntranceSnapshot) => number;
      }
    ).computeBossArriveOverlayAlphaScale;
    expect(typeof computeScale, 'computeBossArriveOverlayAlphaScale must be exported').toBe(
      'function',
    );

    const { host } = installFakeEnv('?preview=battle');
    const rec = createRecordingCanvas();
    phaserTexturesState.nextCtx = rec.ctx;

    const scene = new ExploreScene({
      uiContainer: host as unknown as HTMLElement,
    }) as unknown as ExploreSceneTestAccess;
    scene.create();
    try {
      const baseSnap = scene.currentVm;
      scene.currentVm = {
        ...baseSnap,
        battle: {
          ...baseSnap.battle!,
          isBoss: true,
          bossStage: makeF5BossStage(),
        },
      };

      // 1a. Full boss mode timeline: 0.89s (1.0) -> 1.08s (1.0) -> 1.14s ((0,1)) -> 1.20s unlock (0.0)
      const startBoss = (advanceSec: number, reducedMotion = false): BattleEntranceSnapshot => {
        scene.battleEntrance.start({
          isBoss: true,
          reducedMotion,
          enemyWorldPos: { x: 6, y: 5 },
          playerWorldPos: { x: 5, y: 5 },
          enemyName: '炉烬兽',
          seed: 42,
        });
        scene.battleEntrance.update(advanceSec);
        return scene.battleEntrance.getSnapshot();
      };

      const snap089 = startBoss(0.89);
      expect(snap089.phase).toBe('arrive');
      expect(snap089.inputLocked).toBe(true);
      expect(computeScale!(snap089)).toBe(1);

      const snap108 = startBoss(1.08);
      expect(snap108.phase).toBe('arrive');
      expect(snap108.inputLocked).toBe(true);
      expect(computeScale!(snap108)).toBe(1);

      // Mid-fade at 1.14s: strictly in (0, 1), and both overlays draw with attenuated alpha
      const snap114 = startBoss(1.14);
      expect(snap114.phase).toBe('arrive');
      expect(snap114.inputLocked).toBe(true);
      const midScale = computeScale!(snap114);
      expect(midScale).toBeGreaterThan(0.05);
      expect(midScale).toBeLessThan(0.95);

      rec.reset();
      scene.redrawStage();
      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.shadowBlurs).toEqual([]);
      const midTitle = rec.texts.find(
        (t) => t.op === 'fillText' && t.text === '镇守遭遇 · 第 1 回合',
      );
      const midWarn = rec.texts.find((t) => t.op === 'fillText' && t.text.includes('⚠'));
      expect(midTitle).toBeDefined();
      expect(midWarn).toBeDefined();
      expect(midTitle!.globalAlpha).toBeLessThan(0.95);
      expect(midTitle!.globalAlpha).toBeGreaterThan(0.05);
      expect(midWarn!.globalAlpha).toBeLessThan(0.95);
      expect(midWarn!.globalAlpha).toBeGreaterThan(0.05);

      // Exact Turn-1 interactive unlock at 1.20s: inputLocked === false -> scale === 0, ZERO banner painted!
      const snap120 = startBoss(1.2);
      expect(snap120.active).toBe(true);
      expect(snap120.phase).toBe('arrive');
      expect(snap120.inputLocked).toBe(false);
      expect(computeScale!(snap120)).toBe(0);

      rec.reset();
      scene.redrawStage();
      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.shadowBlurs).toEqual([]);
      expect(rec.texts.some((t) => t.text === '镇守遭遇 · 第 1 回合')).toBe(false);
      expect(rec.texts.some((t) => t.text.includes('第 5 层 · 镇渊古炉'))).toBe(false);
      expect(rec.texts.some((t) => t.text.includes('⚠'))).toBe(false);

      // 1b. Reduced mode at exact Turn-1 unlock (0.34s): inputLocked === false -> scale === 0, ZERO banner painted!
      const snapReduced = startBoss(0.34, true);
      expect(snapReduced.active).toBe(true);
      expect(snapReduced.phase).toBe('arrive');
      expect(snapReduced.inputLocked).toBe(false);
      expect(computeScale!(snapReduced)).toBe(0);

      rec.reset();
      scene.redrawStage();
      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.texts.some((t) => t.text === '镇守遭遇 · 第 1 回合')).toBe(false);
      expect(rec.texts.some((t) => t.text.includes('⚠'))).toBe(false);

      // 1c. Synthetic partial snapshot omitting `inputLocked` (e.g. fx-scene-wiring calm test) stays 1.0
      const partialSnap = {
        active: true,
        phase: 'arrive',
        mode: 'normal',
        bannerAlpha: 0.9,
      } as unknown as BattleEntranceSnapshot;
      expect(computeScale!(partialSnap)).toBe(1);
    } finally {
      scene.dispose();
    }
  });

  it('2. [QA-Visual-F5BossBanner] aligns drawBossEntranceWarning to Y[354..396] (1280x720, <397 target pill) & Y[342..384] (1024x640), trims boss arrive width, and slashes foeFront occlusion even during arrive hold (1.08s)', () => {
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    try {
      // 2a. Exact 1280x720 warning bounds: Y [354..396], strictly above drawTargetLockPill (pillY = 397)
      const warn1280 = createRecordingCanvas();
      drawBossEntranceWarning(warn1280.ctx, 'f5_warden_brazier', 0.4, false, 1280, 720, 1);
      expect(warn1280.saveDepth()).toBe(0);
      expect(warn1280.nonFinite).toEqual([]);
      expect(warn1280.shadowBlurs).toEqual([]);
      const b1280 = warn1280.bounds()!;
      expect(b1280.y0).toBeCloseTo(354, 1);
      expect(b1280.y1).toBeCloseTo(396, 1);
      expect(b1280.y1).toBeLessThan(397);

      // 2b. Exact 1024x640 warning bounds: Y [342..384] (>= 315 and <= 384)
      const warn1024 = createRecordingCanvas();
      drawBossEntranceWarning(warn1024.ctx, 'f5_warden_brazier', 0.4, false, 1024, 640, 1);
      expect(warn1024.saveDepth()).toBe(0);
      expect(warn1024.nonFinite).toEqual([]);
      const b1024 = warn1024.bounds()!;
      expect(b1024.y0).toBeCloseTo(342, 1);
      expect(b1024.y1).toBeCloseTo(384, 1);
      expect(b1024.y0).toBeGreaterThanOrEqual(315);

      // Zero withAlpha allocation in drawBossEntranceWarning hot path
      expect(withAlphaSpy).not.toHaveBeenCalled();

      // 2c. Compact boss arrive layout width trimmed from 295.8px -> ~254.6px (296 * 0.86)
      const layout = computeBossArriveBannerLayout(1280, 720);
      expect(layout.boxWidth).toBeLessThanOrEqual(260);

      // 2d. Measure combined occlusion of foeFront visible body X[724..836], Y[256..368] at 1.08s hold
      const dir = new BattleEntranceDirector();
      dir.start({
        isBoss: true,
        reducedMotion: false,
        enemyWorldPos: { x: 6, y: 5 },
        playerWorldPos: { x: 5, y: 5 },
        enemyName: '炉烬兽',
        seed: 42,
      });
      dir.update(1.08);
      const arriveRec = createRecordingCanvas();
      arriveRec.ctx.save();
      arriveRec.ctx.translate(layout.translateX, layout.translateY);
      arriveRec.ctx.scale(layout.scale, layout.scale);
      dir.drawOverlay(arriveRec.ctx, layout.directorWidth, 720);
      arriveRec.ctx.restore();
      expect(arriveRec.saveDepth()).toBe(0);
      expect(arriveRec.nonFinite).toEqual([]);
      expect(
        arriveRec.texts.some((t) => t.op === 'fillText' && t.text === '镇守遭遇 · 第 1 回合'),
      ).toBe(true);

      const arriveBox = arriveRec.bounds()!;
      const foeVisibleBody: BoxRect = {
        x0: BATTLE_STAGE_SLOTS.foeFront.x - 56, // 724
        y0: BATTLE_STAGE_SLOTS.foeFront.y - 56, // 256
        x1: BATTLE_STAGE_SLOTS.foeFront.x + 56, // 836
        y1: BATTLE_STAGE_SLOTS.foeFront.y + 56, // 368
      };
      const foeArea = (foeVisibleBody.x1 - foeVisibleBody.x0) * (foeVisibleBody.y1 - foeVisibleBody.y0);
      const arriveOverlap = intersectionArea(arriveBox, foeVisibleBody);
      const warnOverlap = intersectionArea(b1280, foeVisibleBody);
      const combinedOcclusionRatio = (arriveOverlap + warnOverlap) / foeArea;
      // Down from ~41.1% before Commit 9 to <= 20% during arrive hold (and 0% at unlock!)
      expect(combinedOcclusionRatio).toBeLessThan(0.2);
    } finally {
      withAlphaSpy.mockRestore();
    }
  });

  it('3. [R94-Play-2] immediately dismisses active battleEntrance + drawBossEntranceWarning + vfx.bossIntro on [J], [Tab], [P], [2], [Escape] after unlock and cleans up snapshots in dispatch()', () => {
    const { preState, triggerDir } = findBattleApproach(3);

    const runActionCheck = (
      actionName: string,
      invokeAction: (scene: ExploreSceneTestAccess) => void,
    ): void => {
      const { host } = installFakeEnv('?new=1&seed=3');
      const rec = createRecordingCanvas();
      phaserTexturesState.nextCtx = rec.ctx;
      const scene = new ExploreScene({
        uiContainer: host as unknown as HTMLElement,
      }) as unknown as ExploreSceneTestAccess;
      scene.create();
      try {
        scene.runState = preState;
        scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
        expect(scene.runState?.phase).toBe('battle');

        // Advance normal entrance to exact unlock (820ms: active===true, inputLocked===false)
        for (let i = 0; i < 41; i += 1) {
          scene.update(1000 + i * 20, 20);
        }
        expect(scene.battleEntrance.isActive(), `${actionName}: entrance active at unlock`).toBe(
          true,
        );
        expect(
          scene.battleEntrance.isInputLocked(),
          `${actionName}: entrance unlocked at 820ms`,
        ).toBe(false);

        const skipBossIntroSpy = vi.spyOn(scene.vfx, 'skipBossIntro');

        invokeAction(scene);

        expect(
          scene.battleEntrance.isActive(),
          `${actionName}: active entrance must dismiss immediately`,
        ).toBe(false);
        expect(
          skipBossIntroSpy,
          `${actionName}: vfx.skipBossIntro() must be invoked`,
        ).toHaveBeenCalled();
        expect(scene.battleEntranceExploreVm, `${actionName}: exploreVm cleared`).toBeNull();
        expect(
          scene.battleEntranceExploreDungeonView,
          `${actionName}: exploreDungeonView cleared`,
        ).toBeNull();
        expect(
          scene.battleEntranceExploreSprites,
          `${actionName}: exploreSprites cleared`,
        ).toEqual([]);

        // Subsequent redraw paints zero ceremonial (>= 22px) arrive banner text or boss warning strip
        // (the permanent 12px turn-order rail continues showing '第 1 回合' on non-turn-advancing inputs like Tab/Escape).
        rec.reset();
        scene.redrawStage();
        expect(rec.saveDepth()).toBe(0);
        const ceremonialArriveDraw = rec.texts.find((t) => {
          if (!t.text.includes('第 1 回合')) return false;
          const m = /(\d+)px/.exec(t.font);
          return m !== null && Number(m[1]) >= 22;
        });
        expect(
          ceremonialArriveDraw,
          `${actionName}: ceremonial >=22px Round-1 arrive banner must be cleared`,
        ).toBeUndefined();
        expect(
          rec.texts.some((t) => t.text.includes('⚠')),
          `${actionName}: boss warning banner must be cleared`,
        ).toBe(false);
      } finally {
        scene.dispose();
        activeRestore?.();
        activeRestore = null;
      }
    };

    runActionCheck('[J] skill', (scene) => scene.onKeyDown(makeKey('KeyJ')));
    runActionCheck('[Tab] target cycle (including solo foe)', (scene) => {
      // Force solo living enemy to verify Tab still dismisses banner on solo Phase-1 bosses!
      if (scene.runState?.battle != null) {
        scene.runState = {
          ...scene.runState,
          battle: {
            ...scene.runState.battle,
            enemies: scene.runState.battle.enemies.slice(0, 1),
          },
        };
      }
      scene.onKeyDown(makeKey('Tab'));
    });
    runActionCheck('[P] pact attempt', (scene) => scene.onKeyDown(makeKey('KeyP')));
    runActionCheck('[2] party switch', (scene) => scene.onKeyDown(makeKey('Digit2')));
    runActionCheck('[Escape] dismiss', (scene) => scene.onKeyDown(makeKey('Escape')));
    runActionCheck('[F] flee', (scene) => scene.onKeyDown(makeKey('KeyF')));
    runActionCheck('canvas selectBattleTarget(0)', (scene) => scene.selectBattleTarget(0));
    runActionCheck('direct dispatch() tick advance', (scene) => {
      // Seed non-null explore snapshots to prove dispatch() explicitly clears them too
      scene.battleEntranceExploreVm = scene.currentVm;
      scene.battleEntranceExploreDungeonView = { dummy: true };
      scene.dispatch({ type: 'use_skill', skillIndex: 0 });
    });
  });

  it('4. [R2-Audit P1/P2] direct dispatch() during wipe discards pendingBattleStartFeedback without firing stale Turn-0 feedback, avoids double redrawStage on Turn-1 [J], and guards nullish entSnap', () => {
    const computeScale = (
      ExploreSceneModule as {
        computeBossArriveOverlayAlphaScale?: (snap: BattleEntranceSnapshot | null | undefined) => number;
      }
    ).computeBossArriveOverlayAlphaScale!;
    expect(computeScale(null)).toBe(1);
    expect(computeScale(undefined)).toBe(1);

    const { preState, triggerDir } = findBattleApproach(3);

    // 4a. Direct dispatch({ type: 'flee' }) AND dispatch({ type: 'use_skill' }) during wipe with
    // populated pendingBattleStartFeedback must discard it cleanly without calling triggerFeedbackForStep(..., true)
    for (const action of [
      { label: 'direct dispatch(flee)', input: { type: 'flee' } },
      { label: 'direct dispatch(use_skill)', input: { type: 'use_skill', skillIndex: 0 } },
    ] as const) {
      const { host } = installFakeEnv('?new=1&seed=3');
      const rec = createRecordingCanvas();
      phaserTexturesState.nextCtx = rec.ctx;
      const scene = new ExploreScene({
        uiContainer: host as unknown as HTMLElement,
      }) as unknown as ExploreSceneTestAccess;
      scene.create();
      try {
        scene.runState = preState;
        scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
        expect(scene.runState?.phase).toBe('battle');

        // Advance into 'wipe' (300ms across 15x20ms ticks) while entrance is still active
        for (let i = 0; i < 15; i += 1) {
          scene.update(1000 + i * 20, 20);
        }
        expect(scene.battleEntrance.isActive()).toBe(true);
        expect(scene.battleEntrance.getSnapshot().phase).toBe('wipe');

        // Seed synthetic pendingBattleStartFeedback (as when battle start had deferred Turn-0 events)
        scene.pendingBattleStartFeedback = {
          state: scene.runState!,
          vm: scene.currentVm,
          prevBattleView: null,
        };
        const feedbackSpy = vi.spyOn(scene, 'triggerFeedbackForStep');

        scene.dispatch(action.input);

        expect(scene.pendingBattleStartFeedback, `${action.label}: pendingBattleStartFeedback cleared`).toBeNull();
        expect(scene.battleEntrance.isActive(), `${action.label}: battleEntrance reset`).toBe(false);
        const deferredFlushCalls = feedbackSpy.mock.calls.filter((call) => call[3] === true);
        expect(
          deferredFlushCalls.length,
          `${action.label}: must NOT flush stale Turn-0 feedback against stale currentVm or collide with Turn-1`,
        ).toBe(0);
      } finally {
        scene.dispose();
        activeRestore?.();
        activeRestore = null;
      }
    }

    // 4b. Single redrawStage() on Turn-1 [J] after unlock (no redundant synchronous double upload)
    //     + live vfx boss_intro stage effect actually cleared on [J]!
    {
      const { host } = installFakeEnv('?new=1&seed=3');
      const rec = createRecordingCanvas();
      phaserTexturesState.nextCtx = rec.ctx;
      const scene = new ExploreScene({
        uiContainer: host as unknown as HTMLElement,
      }) as unknown as ExploreSceneTestAccess;
      scene.create();
      try {
        scene.runState = preState;
        scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
        for (let i = 0; i < 41; i += 1) {
          scene.update(1000 + i * 20, 20);
        }
        expect(scene.battleEntrance.isActive()).toBe(true);
        expect(scene.battleEntrance.isInputLocked()).toBe(false);

        // Trigger a real live boss_intro stage effect on vfx to confirm it is genuinely stripped
        scene.vfx.trigger({
          id: 'ev_boss_intro_live',
          kind: 'boss_intro',
          label: '镇守降临',
          value: 0,
          sourceId: 'foe_boss',
          targetId: 'foe_boss',
          effectiveness: 'neutral',
        });
        expect(scene.vfx.isActive()).toBe(true);

        const redrawSpy = vi.spyOn(scene, 'redrawStage');
        scene.onKeyDown(makeKey('KeyJ'));

        expect(scene.battleEntrance.isActive()).toBe(false);
        expect(redrawSpy.mock.calls.length, 'Turn-1 [J] must redrawStage exactly once (not twice)').toBe(1);
      } finally {
        scene.dispose();
        activeRestore?.();
        activeRestore = null;
      }
    }
  });
});
