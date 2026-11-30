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
import { BATTLE_FIXED_ANCHORS, BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { computeBackFoeMiniPlateRect } from '../src/scenes/sceneHelpers';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleEventKind, BattleEventView, BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Recording Canvas2D & Minimal Headless DOM Harness
// =============================================================================

interface RecordedPillDraw {
  readonly opIndex: number;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly font: string;
  readonly fontSize: number;
  readonly rect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } | null;
}

interface StageRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  readonly texts: RecordedPillDraw[];
  readonly saveDepth: () => number;
  readonly mark: (tag: string) => number;
}

function parseFontPx(font: string): number {
  const m = /(\d+(?:\.\d+)?)px/i.exec(font);
  return m?.[1] ? Number(m[1]) : 0;
}

function createStageRecorder(): StageRecorder {
  const ops: string[] = [];
  const texts: RecordedPillDraw[] = [];
  let depth = 0;
  let currentFont = '700 12px monospace';
  let currentFill = '#000000';
  let currentStroke = '#000000';
  let currentAlpha = 1;
  let tx = 0;
  let ty = 0;
  const stack: Array<{ font: string; fill: string; stroke: string; alpha: number; tx: number; ty: number }> = [];

  // Track bounding box of the most recently closed/filled path (captures traceRoundedRect pill bounds)
  let pathMinX = Number.POSITIVE_INFINITY;
  let pathMaxX = Number.NEGATIVE_INFINITY;
  let pathMinY = Number.POSITIVE_INFINITY;
  let pathMaxY = Number.NEGATIVE_INFINITY;
  let lastFilledRect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } | null = null;

  const trackPoint = (px: number, py: number): void => {
    const gx = tx + px;
    const gy = ty + py;
    if (gx < pathMinX) pathMinX = gx;
    if (gx > pathMaxX) pathMaxX = gx;
    if (gy < pathMinY) pathMinY = gy;
    if (gy > pathMaxY) pathMaxY = gy;
  };

  const ctx = {
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    get fillStyle() {
      return currentFill;
    },
    set fillStyle(v: string) {
      currentFill = String(v);
    },
    get strokeStyle() {
      return currentStroke;
    },
    set strokeStyle(v: string) {
      currentStroke = String(v);
    },
    get globalAlpha() {
      return currentAlpha;
    },
    set globalAlpha(v: number) {
      currentAlpha = v;
    },
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {
      depth += 1;
      stack.push({ font: currentFont, fill: currentFill, stroke: currentStroke, alpha: currentAlpha, tx, ty });
    },
    restore() {
      depth -= 1;
      const prev = stack.pop();
      if (prev) {
        currentFont = prev.font;
        currentFill = prev.fill;
        currentStroke = prev.stroke;
        currentAlpha = prev.alpha;
        tx = prev.tx;
        ty = prev.ty;
      }
    },
    setTransform() {
      tx = 0;
      ty = 0;
    },
    translate(dx: number, dy: number) {
      tx += dx;
      ty += dy;
    },
    scale() {},
    rotate() {},
    setLineDash(seg: readonly number[]) {
      ops.push(`setLineDash(${seg.join(',')})`);
    },
    clearRect() {},
    fillRect(x: number, y: number, w: number, h: number) {
      ops.push(`fillRect(${tx + x},${ty + y},${w},${h})`);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      ops.push(`strokeRect(${tx + x},${ty + y},${w},${h})`);
    },
    drawImage() {
      ops.push('drawImage');
    },
    beginPath() {
      pathMinX = Number.POSITIVE_INFINITY;
      pathMaxX = Number.NEGATIVE_INFINITY;
      pathMinY = Number.POSITIVE_INFINITY;
      pathMaxY = Number.NEGATIVE_INFINITY;
    },
    closePath() {},
    moveTo(x: number, y: number) {
      trackPoint(x, y);
    },
    lineTo(x: number, y: number) {
      trackPoint(x, y);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      trackPoint(cpx, cpy);
      trackPoint(x, y);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      trackPoint(cp1x, cp1y);
      trackPoint(cp2x, cp2y);
      trackPoint(x, y);
    },
    arc(x: number, y: number, r: number) {
      trackPoint(x - r, y - r);
      trackPoint(x + r, y + r);
      ops.push(`arc(${tx + x},${ty + y},${r})`);
    },
    ellipse(x: number, y: number, rx: number, ry: number) {
      trackPoint(x - rx, y - ry);
      trackPoint(x + rx, y + ry);
      ops.push(`ellipse(${tx + x},${ty + y},${rx},${ry})`);
    },
    rect(x: number, y: number, w: number, h: number) {
      trackPoint(x, y);
      trackPoint(x + w, y + h);
    },
    clip() {},
    fill() {
      if (
        Number.isFinite(pathMinX) &&
        Number.isFinite(pathMaxX) &&
        Number.isFinite(pathMinY) &&
        Number.isFinite(pathMaxY)
      ) {
        lastFilledRect = {
          x: pathMinX,
          y: pathMinY,
          w: pathMaxX - pathMinX,
          h: pathMaxY - pathMinY,
        };
      }
      ops.push('fill');
    },
    stroke() {
      ops.push(`stroke(${currentStroke})`);
    },
    strokeText() {},
    fillText(text: string, x: number, y: number) {
      const opIndex = ops.length;
      ops.push(`fillText(${text})`);
      texts.push({
        opIndex,
        text,
        x: tx + x,
        y: ty + y,
        font: currentFont,
        fontSize: parseFontPx(currentFont),
        rect: lastFilledRect,
      });
    },
    measureText(text: string) {
      const px = parseFontPx(currentFont) || 12;
      let units = 0;
      for (let i = 0; i < text.length; i += 1) {
        units += text.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
      }
      return { width: units * px };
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
    ops,
    texts,
    saveDepth: () => depth,
    mark: (tag: string) => {
      const idx = ops.length;
      ops.push(tag);
      return idx;
    },
  };
}

class FakeEl {
  public readonly tagName: string;
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public parentElement: FakeEl | null = null;
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public className = '';
  public textContent = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  private readonly attrs = new Map<string, string>();
  private readonly classes = new Set<string>();
  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classes.add(t);
      this.className = [...this.classes].join(' ');
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classes.delete(t);
      this.className = [...this.classes].join(' ');
    },
    toggle: (token: string, force?: boolean) => {
      const next = force !== undefined ? force : !this.classes.has(token);
      if (next) this.classes.add(token);
      else this.classes.delete(token);
      this.className = [...this.classes].join(' ');
      return next;
    },
    contains: (token: string) => this.classes.has(token),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  appendChild(child: FakeEl): FakeEl {
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
      this.parentElement = null;
    }
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  querySelector(): null {
    return null;
  }
  focus(): void {}
  blur(): void {}
  addEventListener(): void {}
  removeEventListener(): void {}
  getContext(): CanvasRenderingContext2D {
    return createStageRecorder().ctx;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 };
  }
}

function enterFirstBattle(seed = 20261128): RunState {
  let state = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    content: CONTENT_PACK,
  });
  const enc = state.dungeon.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('Expected at least one unresolved encounter');
  const { width, height, tiles } = state.dungeon;
  const dirs: readonly [Direction, number, number][] = [
    ['up', 0, -1],
    ['right', 1, 0],
    ['down', 0, 1],
    ['left', -1, 0],
  ];
  for (let guard = 0; guard < 120 && state.phase === 'explore'; guard += 1) {
    const start = state.dungeon.playerPos;
    const goal = enc.pos;
    const q: Array<{ x: number; y: number; firstDir: Direction | null }> = [
      { x: start.x, y: start.y, firstDir: null },
    ];
    const seen = new Set<string>([`${start.x},${start.y}`]);
    let moveDir: Direction = 'right';
    while (q.length > 0) {
      const cur = q.shift()!;
      if (cur.x === goal.x && cur.y === goal.y && cur.firstDir !== null) {
        moveDir = cur.firstDir;
        break;
      }
      for (const [dir, dx, dy] of dirs) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const key = `${nx},${ny}`;
        if (seen.has(key) || tiles[ny * width + nx] === 'wall') continue;
        seen.add(key);
        q.push({ x: nx, y: ny, firstDir: cur.firstDir ?? dir });
      }
    }
    state = step(state, { type: 'move', dir: moveDir }, CONTENT_PACK);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle');
  }
  return state;
}

function makeVfxEvent(
  overrides: Partial<BattleEventView> & { readonly id: string; readonly kind: BattleEventKind },
): BattleEventView {
  return {
    id: overrides.id,
    kind: overrides.kind,
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : null,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : null,
    label: overrides.label !== undefined ? overrides.label : '',
  };
}

function rectsOverlap(
  a: { readonly x: number; readonly y: number; readonly w: number; readonly h: number },
  b: { readonly x: number; readonly y: number; readonly w: number; readonly h: number },
): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

// =============================================================================
// Issue #1: Battle Stage Badge Layering & Back-Row Snipe Pill Clearance
// =============================================================================

describe('R12 Issue #1 — Battle stage target & snipe pill layering + halo clearance', () => {
  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
  const globalKeys = [
    'window',
    'document',
    'localStorage',
    'HTMLElement',
    'HTMLButtonElement',
    'HTMLCanvasElement',
    'Element',
    'Node',
  ] as const;

  function installFakeEnv(): void {
    for (const key of globalKeys) {
      if (!savedGlobals.has(key)) {
        savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      }
    }
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    };
    const body = new FakeEl('body');
    const fakeDocument = {
      activeElement: null,
      visibilityState: 'visible',
      body,
      createElement: (tag: string) => new FakeEl(tag),
      getElementById: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const fakeWindow = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      location: { search: '?seed=11' },
      matchMedia: () => ({
        matches: false,
        media: '',
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      localStorage: storage,
      addEventListener: () => {},
      removeEventListener: () => {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
    };
    const setGlobal = (k: string, v: unknown) => {
      Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
    };
    setGlobal('HTMLElement', FakeEl);
    setGlobal('HTMLButtonElement', FakeEl);
    setGlobal('HTMLCanvasElement', FakeEl);
    setGlobal('Element', FakeEl);
    setGlobal('Node', FakeEl);
    setGlobal('document', fakeDocument);
    setGlobal('window', fakeWindow);
    setGlobal('localStorage', storage);
  }

  afterEach(() => {
    for (const [key, desc] of savedGlobals.entries()) {
      if (desc === undefined) {
        Reflect.deleteProperty(globalThis, key);
      } else {
        Object.defineProperty(globalThis, key, desc);
      }
    }
    savedGlobals.clear();
  });

  it('draws `[J] 越排目标` and `◎ 攻击目标` pills strictly AFTER world VFX and BEFORE overlay VFX, with ground reticles underneath world VFX', () => {
    installFakeEnv();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const battleRun = enterFirstBattle();
      const templateEnemy = battleRun.battle!.enemies[0]!;
      const duoRun: RunState = {
        ...battleRun,
        battle: {
          ...battleRun.battle!,
          enemies: [
            { ...templateEnemy, uid: 'foe_front', speciesId: 'seal_stele', row: 'front', hp: 72, maxHp: 72 },
            { ...templateEnemy, uid: 'foe_back', speciesId: 'echo_eave', row: 'back', hp: 58, maxHp: 58 },
          ],
        },
      };
      const vm = projectRunStateToViewModel(duoRun, { content: CONTENT_PACK });
      expect(vm.battle?.activeSkills?.[0]?.rowTarget).toBe('back');

      const access = scene as unknown as {
        currentVm: UiViewModel;
        selectedTargetIndex: number;
        hasManualTargetSelection: boolean;
        vfx: BattleVfxDirector;
        renderBattleStage: (
          ctx: CanvasRenderingContext2D,
          battle: BattleView,
          width: number,
          height: number,
          hidePrimaryFoePlate?: boolean,
        ) => void;
      };
      access.currentVm = vm;
      access.selectedTargetIndex = 0;
      access.hasManualTargetSelection = false;

      // Trigger active world VFX bursts on BOTH front & back foes (echo_discharge + strike_arc + shard bursts)
      access.vfx.trigger(
        makeVfxEvent({
          id: 'r12_echo_back',
          kind: 'echo_discharge',
          sourceId: vm.battle!.allies[0]!.instanceId,
          targetId: 'foe_back',
          value: 18,
          label: '回声 18',
        }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack },
      );
      access.vfx.trigger(
        makeVfxEvent({
          id: 'r12_hit_front',
          kind: 'crit',
          sourceId: vm.battle!.allies[0]!.instanceId,
          targetId: 'foe_front',
          value: 34,
          effectiveness: 'advantage',
        }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, element: 'water' },
      );
      access.vfx.update(0.05);

      const rec = createStageRecorder();
      let worldVfxStart = -1;
      let worldVfxEnd = -1;
      let overlayVfxStart = -1;
      const origDraw = access.vfx.draw.bind(access.vfx);
      access.vfx.draw = (ctx, w, h, layer = 'all') => {
        if (layer === 'world') {
          worldVfxStart = rec.mark('__WORLD_VFX_START__');
          origDraw(ctx, w, h, layer);
          worldVfxEnd = rec.mark('__WORLD_VFX_END__');
          return;
        }
        if (layer === 'overlay') {
          overlayVfxStart = rec.mark('__OVERLAY_VFX_START__');
          origDraw(ctx, w, h, layer);
          return;
        }
        origDraw(ctx, w, h, layer);
      };

      access.renderBattleStage(rec.ctx, vm.battle!, VIEWPORT.width, VIEWPORT.height, false);

      expect(rec.saveDepth()).toBe(0);
      expect(worldVfxStart).toBeGreaterThan(0);
      expect(worldVfxEnd).toBeGreaterThan(worldVfxStart + 1); // world VFX actually emitted draw ops
      expect(overlayVfxStart).toBeGreaterThan(worldVfxEnd);

      const frontTargetPill = rec.texts.find((t) => t.text === '◎ 结契 / 主选');
      const backSnipePill = rec.texts.find((t) => t.text === '[J] 越排满伤');

      expect(frontTargetPill, 'Expected front target pill `◎ 结契 / 主选` to render during auto-snipe').toBeDefined();
      expect(backSnipePill, 'Expected back snipe pill `[J] 越排满伤` to render').toBeDefined();

      // Both pills MUST render >= 12px font size
      expect(frontTargetPill!.fontSize).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
      expect(backSnipePill!.fontSize).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);

      // Core layering invariant: BOTH badge pills paint AFTER world VFX (never occluded by rings/shards)
      // and BEFORE overlay VFX (callouts & boss banners still read cleanly on top)
      expect(
        frontTargetPill!.opIndex,
        '`◎ 结契 / 主选` pill must draw AFTER world VFX finishes',
      ).toBeGreaterThan(worldVfxEnd);
      expect(
        frontTargetPill!.opIndex,
        '`◎ 结契 / 主选` pill must draw BEFORE overlay VFX starts',
      ).toBeLessThan(overlayVfxStart);

      expect(
        backSnipePill!.opIndex,
        '`[J] 越排满伤` pill must draw AFTER world VFX finishes',
      ).toBeGreaterThan(worldVfxEnd);
      expect(
        backSnipePill!.opIndex,
        '`[J] 越排满伤` pill must draw BEFORE overlay VFX starts',
      ).toBeLessThan(overlayVfxStart);

      // Ground plinth dashed diamonds (setLineDash([6,4]) / setLineDash([4,4])) stay BEFORE world VFX
      const dashedReticleBeforeVfx = rec.ops
        .slice(0, worldVfxStart)
        .some((op) => op === 'setLineDash(6,4)' || op === 'setLineDash(4,4)');
      expect(dashedReticleBeforeVfx).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('positions `[J] 越排目标` pill cleanly above foeBack crown/halo with 8-12px+ clearance and zero overlap with turnOrderRail, foePrimaryPlate, or back-row mini-plate', () => {
    installFakeEnv();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const battleRun = enterFirstBattle();
      const templateEnemy = battleRun.battle!.enemies[0]!;
      const duoRun: RunState = {
        ...battleRun,
        battle: {
          ...battleRun.battle!,
          enemies: [
            { ...templateEnemy, uid: 'foe_front', speciesId: 'seal_stele', row: 'front', hp: 72, maxHp: 72 },
            { ...templateEnemy, uid: 'foe_back', speciesId: 'echo_eave', row: 'back', hp: 58, maxHp: 58 },
          ],
        },
      };
      const vm = projectRunStateToViewModel(duoRun, { content: CONTENT_PACK });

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
      access.currentVm = vm;
      access.selectedTargetIndex = 0;
      access.hasManualTargetSelection = false;

      const rec = createStageRecorder();
      access.renderBattleStage(rec.ctx, vm.battle!, VIEWPORT.width, VIEWPORT.height, false);

      const backSnipePill = rec.texts.find((t) => t.text === '[J] 越排满伤');
      expect(backSnipePill).toBeDefined();
      expect(backSnipePill!.rect).not.toBeNull();

      const pill = backSnipePill!.rect!;
      const backPos = BATTLE_STAGE_SLOTS.foeBackSlots[0];
      const backSpriteSize = 84;
      const backSpriteTop = backPos.y - backSpriteSize * 0.5; // 292
      const pillBottom = pill.y + pill.h;

      // Clean upward clearance (>= 8px) above sprite bounding box & floating aura top (was overlapping at pillBottom=294!)
      expect(pillBottom).toBeLessThanOrEqual(backSpriteTop - 8);
      // Raised clearly above the old overlapping pillY=274
      expect(pill.y).toBeLessThanOrEqual(266);

      // Clamped safely inside viewport safe padding & cleanly below turnOrderRail (y=68, h=38 -> bottom=87)
      const railBottom = BATTLE_FIXED_ANCHORS.turnOrderRail.y + 19;
      expect(pill.y).toBeGreaterThanOrEqual(railBottom + 4);
      expect(pill.x).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
      expect(pill.x + pill.w).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
      expect(pillBottom).toBeLessThanOrEqual(VIEWPORT.height - VIEWPORT.safePadding);

      // Zero overlap with primary foe status plate (including below-plate clan telemetry sub-ribbon y=199..219)
      const primaryPlate = BATTLE_FIXED_ANCHORS.foePrimaryPlate;
      const primaryRect = {
        x: primaryPlate.cx - primaryPlate.width * 0.5,
        y: primaryPlate.y,
        w: primaryPlate.width,
        h: primaryPlate.height + 26,
      };
      expect(rectsOverlap(pill, primaryRect)).toBe(false);

      // Zero overlap with back-row mini-plate below foeBack
      const miniPlateRaw = computeBackFoeMiniPlateRect(backPos, 178, 60, backSpriteSize);
      const miniPlateRect = {
        x: miniPlateRaw.x,
        y: miniPlateRaw.y,
        w: miniPlateRaw.width,
        h: miniPlateRaw.height,
      };
      expect(rectsOverlap(pill, miniPlateRect)).toBe(false);

      // Right-flank back slot (`foeBackSlots[1]` at x=1156) & synthetic high-Y clamp below turnOrderRail
      const pillAccess = scene as unknown as {
        drawBackSnipePill: (
          ctx: CanvasRenderingContext2D,
          entry: {
            readonly unit: BattleView['foes'][number];
            readonly slotIndex: number;
            readonly pos: { readonly x: number; readonly y: number };
            readonly size: number;
            readonly isFront: boolean;
          },
        ) => void;
      };
      const slot1Rec = createStageRecorder();
      pillAccess.drawBackSnipePill(slot1Rec.ctx, {
        unit: vm.battle!.foes[1]!,
        slotIndex: 2,
        pos: BATTLE_STAGE_SLOTS.foeBackSlots[1],
        size: backSpriteSize,
        isFront: false,
      });
      const slot1Pill = slot1Rec.texts.find((t) => t.text === '[J] 越排满伤')?.rect;
      expect(slot1Pill).toBeDefined();
      expect(slot1Pill!.x + slot1Pill!.w).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
      expect(slot1Pill!.y + slot1Pill!.h).toBeLessThanOrEqual(
        BATTLE_STAGE_SLOTS.foeBackSlots[1].y - backSpriteSize * 0.5 - 8,
      );

      const highYRec = createStageRecorder();
      pillAccess.drawBackSnipePill(highYRec.ctx, {
        unit: vm.battle!.foes[1]!,
        slotIndex: 1,
        pos: { x: 966, y: 100 },
        size: backSpriteSize,
        isFront: false,
      });
      const highYPill = highYRec.texts.find((t) => t.text === '[J] 越排满伤')?.rect;
      expect(highYPill).toBeDefined();
      expect(highYPill!.y).toBeGreaterThanOrEqual(railBottom + 4);
      expect(highYPill!.y).toBeGreaterThanOrEqual(VIEWPORT.safePadding);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Issue #5: Duplicate `破盾` & Non-Numeric Status Callout Coalescing
// =============================================================================

describe('R12 Issue #5 — Duplicate `破盾` and non-numeric status callout coalescing', () => {
  function drawOverlayFillTexts(dir: BattleVfxDirector): string[] {
    const rec = createStageRecorder();
    dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(rec.saveDepth()).toBe(0);
    return rec.texts.map((t) => t.text);
  }

  it('coalesces duplicate `破盾` callouts on the same targetId within the same beat (0ms) and within the 120ms active window into a single clean `破盾`', () => {
    for (const reducedMotion of [false, true]) {
      // Case A: Same tick / same beat (delayMs = 0 + delayMs = 0)
      const sameBeat = new BattleVfxDirector({ reducedMotion });
      sameBeat.trigger(
        makeVfxEvent({ id: 'r12_brk_same_1', kind: 'shield_break', targetId: 'foe_1', label: '破盾' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
      );
      sameBeat.trigger(
        makeVfxEvent({ id: 'r12_brk_same_2', kind: 'shield_break', targetId: 'foe_1', label: '破盾' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
      );
      sameBeat.update(0.03);
      const sameBeatTexts = drawOverlayFillTexts(sameBeat);
      expect(
        sameBeatTexts,
        `reducedMotion=${reducedMotion}: same-beat duplicate shield_break must coalesce to a single '破盾' (no duplicate, no '×2')`,
      ).toEqual(['破盾']);

      // Case B: Active window within <= 120ms (first at t=0, second after 80ms; and third at +40ms -> 120ms total)
      const activeWin = new BattleVfxDirector({ reducedMotion });
      activeWin.trigger(
        makeVfxEvent({ id: 'r12_brk_win_1', kind: 'shield_break', targetId: 'foe_1', label: '破盾' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
      );
      activeWin.update(0.08); // existing.ageMs = 80ms (<= 120ms)
      activeWin.trigger(
        makeVfxEvent({ id: 'r12_brk_win_2', kind: 'shield_break', targetId: 'foe_1', label: '破盾' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
      );
      activeWin.update(0.02);
      const winTexts = drawOverlayFillTexts(activeWin);
      expect(
        winTexts,
        `reducedMotion=${reducedMotion}: shield_break within 120ms active window must coalesce to a single '破盾'`,
      ).toEqual(['破盾']);

      // Case C: Delayed beat same-beat duplicate (delayMs = 200 + delayMs = 200)
      const delayedDup = new BattleVfxDirector({ reducedMotion });
      delayedDup.trigger(
        makeVfxEvent({ id: 'r12_brk_del_1', kind: 'shield_break', targetId: 'foe_2', label: '破盾' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeBack, delayMs: 200 },
      );
      delayedDup.trigger(
        makeVfxEvent({ id: 'r12_brk_del_2', kind: 'shield_break', targetId: 'foe_2', label: '破盾' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeBack, delayMs: 200 },
      );
      delayedDup.update(0.05);
      expect(drawOverlayFillTexts(delayedDup)).toEqual([]); // still silent before 200ms
      delayedDup.update(0.16); // t = 210ms
      expect(drawOverlayFillTexts(delayedDup)).toEqual(['破盾']);

      // Case D: Delayed within 120ms (delayMs = 0 + delayMs = 100 on same targetId)
      const nearDelay = new BattleVfxDirector({ reducedMotion });
      nearDelay.trigger(
        makeVfxEvent({ id: 'r12_brk_near_1', kind: 'shield_break', targetId: 'foe_1', label: '破盾' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
      );
      nearDelay.trigger(
        makeVfxEvent({ id: 'r12_brk_near_2', kind: 'shield_break', targetId: 'foe_1', label: '破盾' }),
        { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 100 },
      );
      nearDelay.update(0.11);
      expect(drawOverlayFillTexts(nearDelay)).toEqual(['破盾']);
    }
  });

  it('coalesces duplicate non-numeric status callouts (`闪避`) on the same target while preserving multi-target `破盾`, separate beats (>120ms), and numeric `×N` bursts', () => {
    // 1. Duplicate `闪避` within 120ms on same target -> single `闪避`
    const missDir = new BattleVfxDirector();
    missDir.trigger(
      makeVfxEvent({ id: 'r12_miss_1', kind: 'miss', targetId: 'foe_1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    missDir.update(0.06);
    missDir.trigger(
      makeVfxEvent({ id: 'r12_miss_2', kind: 'miss', targetId: 'foe_1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    missDir.update(0.02);
    expect(drawOverlayFillTexts(missDir)).toEqual(['闪避']);

    // 2. Different targets (`foe_1` vs `foe_2`) breaking shield in the same beat -> BOTH render `破盾`
    const multiTargetDir = new BattleVfxDirector();
    multiTargetDir.trigger(
      makeVfxEvent({ id: 'r12_mt_1', kind: 'shield_break', targetId: 'foe_1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    multiTargetDir.trigger(
      makeVfxEvent({ id: 'r12_mt_2', kind: 'shield_break', targetId: 'foe_2' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeBack, delayMs: 0 },
    );
    multiTargetDir.update(0.03);
    expect(drawOverlayFillTexts(multiTargetDir)).toEqual(['破盾', '破盾']);

    // 3. Separate beats on the same target (delayMs = 0 vs delayMs = 200 -> 200ms > 120ms) stay distinct
    const crossBeatDir = new BattleVfxDirector();
    crossBeatDir.trigger(
      makeVfxEvent({ id: 'r12_cb_1', kind: 'shield_break', targetId: 'foe_1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    crossBeatDir.trigger(
      makeVfxEvent({ id: 'r12_cb_2', kind: 'shield_break', targetId: 'foe_1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 200 },
    );
    crossBeatDir.update(0.05);
    expect(drawOverlayFillTexts(crossBeatDir)).toEqual(['破盾']); // only Beat 0 visible at 50ms
    crossBeatDir.update(0.16);
    expect(drawOverlayFillTexts(crossBeatDir)).toEqual(['破盾', '破盾']); // Beat 1 fires at 200ms

    // 4. Echo + duplicate shield_break on same target in same beat -> echo callout + single `破盾`
    const echoBreakDir = new BattleVfxDirector();
    echoBreakDir.trigger(
      makeVfxEvent({
        id: 'r12_eb_echo',
        kind: 'echo_discharge',
        sourceId: 'ally_1',
        targetId: 'foe_1',
        value: 14,
        label: '回声 14',
      }),
      { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    echoBreakDir.trigger(
      makeVfxEvent({ id: 'r12_eb_brk1', kind: 'shield_break', targetId: 'foe_1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );
    echoBreakDir.trigger(
      makeVfxEvent({ id: 'r12_eb_brk2', kind: 'shield_break', targetId: 'foe_1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 40 },
    );
    echoBreakDir.update(0.05);
    expect(drawOverlayFillTexts(echoBreakDir).sort()).toEqual(['回声 14', '破盾']);

    // 5. Numeric multi-hit burst still coalesces with `×N` (untouched by non-numeric status rule)
    const numericDir = new BattleVfxDirector();
    for (let i = 0; i < 3; i += 1) {
      numericDir.trigger(
        makeVfxEvent({
          id: `r12_num_${i}`,
          kind: 'hit',
          sourceId: 'ally_1',
          targetId: 'foe_2',
          value: 9,
          effectiveness: 'disadvantage',
        }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeBack, delayMs: 0 },
      );
    }
    numericDir.update(0.03);
    expect(drawOverlayFillTexts(numericDir)).toEqual(['9 阻▼ ×3']);

    // 6. Exact 120ms coalescing boundary: <= 120ms coalesces; 130ms (> 120ms) stays distinct; beginTurnStep() never falsely merges
    const boundaryIn = new BattleVfxDirector();
    boundaryIn.trigger(
      makeVfxEvent({ id: 'r12_b_in_1', kind: 'shield_break', targetId: 'foe_1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    boundaryIn.update(0.12); // ageMs = 120ms
    boundaryIn.trigger(
      makeVfxEvent({ id: 'r12_b_in_2', kind: 'shield_break', targetId: 'foe_1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    expect(drawOverlayFillTexts(boundaryIn)).toEqual(['破盾']);

    const boundaryOut = new BattleVfxDirector();
    boundaryOut.trigger(
      makeVfxEvent({ id: 'r12_b_out_1', kind: 'shield_break', targetId: 'foe_1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    boundaryOut.update(0.13); // ageMs = 130ms (> 120ms)
    boundaryOut.trigger(
      makeVfxEvent({ id: 'r12_b_out_2', kind: 'shield_break', targetId: 'foe_1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    expect(drawOverlayFillTexts(boundaryOut)).toEqual(['破盾', '破盾']);

    const turnStepDir = new BattleVfxDirector();
    turnStepDir.trigger(
      makeVfxEvent({ id: 'r12_ts_1', kind: 'shield_break', targetId: 'foe_1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    turnStepDir.update(0.04);
    turnStepDir.beginTurnStep(); // fast-fades prior turn to ageMs >= 520ms
    turnStepDir.trigger(
      makeVfxEvent({ id: 'r12_ts_2', kind: 'shield_break', targetId: 'foe_1' }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront },
    );
    turnStepDir.update(0.24); // prior turn expired, new turn remains cleanly visible
    expect(drawOverlayFillTexts(turnStepDir)).toEqual(['破盾']);
    turnStepDir.update(0.6); // full clean expiry
    expect(turnStepDir.getActiveEffectCount()).toBe(0);
  });
});
