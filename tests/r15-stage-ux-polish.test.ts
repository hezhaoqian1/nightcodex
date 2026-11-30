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
import { drawCreature } from '../src/render/creatures';
import { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleEventKind, BattleEventView, BattleView, UiViewModel } from '../src/ui/viewModel';

interface RecordedText {
  readonly opIndex: number;
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly originX: number;
  readonly originY: number;
  readonly localX: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly alpha: number;
  readonly fontSize: number;
  readonly rect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } | null;
}

interface RecordedRadialGradient {
  readonly stops: Array<{ readonly offset: number; readonly color: string }>;
}

function parseFontPx(font: string): number {
  const m = /(\d+(?:\.\d+)?)px/i.exec(font);
  return m?.[1] ? Number(m[1]) : 12;
}

function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    units += text.charCodeAt(i) > 0x2e7f ? 1.0 : 0.62;
  }
  return units * fontSize;
}

function createStageRecorder() {
  const ops: string[] = [];
  const texts: RecordedText[] = [];
  const radialGradients: RecordedRadialGradient[] = [];
  let depth = 0;
  let currentFont = '700 12px monospace';
  let currentFill = '#000000';
  let currentStroke = '#000000';
  let currentAlpha = 1;
  let tx = 0;
  let ty = 0;
  let curSx = 1;
  let curSy = 1;
  let nanDetected = false;
  const stack: Array<{
    font: string;
    fill: string;
    stroke: string;
    alpha: number;
    tx: number;
    ty: number;
    sx: number;
    sy: number;
  }> = [];

  let pathMinX = Number.POSITIVE_INFINITY;
  let pathMaxX = Number.NEGATIVE_INFINITY;
  let pathMinY = Number.POSITIVE_INFINITY;
  let pathMaxY = Number.NEGATIVE_INFINITY;
  let lastFilledRect: { readonly x: number; readonly y: number; readonly w: number; readonly h: number } | null = null;

  const checkNum = (...nums: number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) nanDetected = true;
    }
  };

  const trackPoint = (px: number, py: number): void => {
    checkNum(px, py);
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
      checkNum(v);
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
      stack.push({
        font: currentFont,
        fill: currentFill,
        stroke: currentStroke,
        alpha: currentAlpha,
        tx,
        ty,
        sx: curSx,
        sy: curSy,
      });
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
        curSx = prev.sx;
        curSy = prev.sy;
      }
    },
    setTransform() {
      tx = 0;
      ty = 0;
      curSx = 1;
      curSy = 1;
    },
    translate(dx: number, dy: number) {
      checkNum(dx, dy);
      tx += dx * curSx;
      ty += dy * curSy;
    },
    scale(sx: number, sy: number) {
      checkNum(sx, sy);
      curSx *= sx;
      curSy *= sy;
    },
    rotate(a: number) {
      checkNum(a);
    },
    setLineDash() {},
    clearRect() {},
    fillRect(x: number, y: number, w: number, h: number) {
      checkNum(x, y, w, h);
      ops.push('fillRect');
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkNum(x, y, w, h);
      ops.push('strokeRect');
    },
    drawImage() {},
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
      checkNum(x, y, r);
      trackPoint(x - r, y - r);
      trackPoint(x + r, y + r);
    },
    ellipse(x: number, y: number, rx: number, ry: number) {
      checkNum(x, y, rx, ry);
      trackPoint(x - rx, y - ry);
      trackPoint(x + rx, y + ry);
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
      ops.push('stroke');
    },
    strokeText() {},
    fillText(text: string, x: number, y: number) {
      checkNum(x, y);
      const opIndex = ops.length;
      ops.push(`fillText(${text})`);
      texts.push({
        opIndex,
        text,
        x: tx + x * curSx,
        y: ty + y * curSy,
        originX: tx,
        originY: ty,
        localX: x,
        scaleX: Math.abs(curSx),
        scaleY: Math.abs(curSy),
        alpha: currentAlpha,
        fontSize: parseFontPx(currentFont),
        rect: lastFilledRect,
      });
    },
    measureText(text: string) {
      return { width: estimateTextWidth(text, parseFontPx(currentFont)) };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      const stops: Array<{ readonly offset: number; readonly color: string }> = [];
      radialGradients.push({ stops });
      return {
        addColorStop(offset: number, color: string) {
          checkNum(offset);
          stops.push({ offset, color });
        },
      };
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    ops,
    texts,
    radialGradients,
    saveDepth: () => depth,
    nanDetected: () => nanDetected,
    mark: (tag: string): number => {
      const idx = ops.length;
      ops.push(tag);
      return idx;
    },
  };
}

class FakeEl {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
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
    this.tagName = tag.toUpperCase();
  }
  public appendChild(child: FakeEl): FakeEl {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }
  public replaceChildren(...nodes: FakeEl[]): void {
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public setAttribute(): void {}
  public getAttribute(): string | null {
    return null;
  }
  public removeAttribute(): void {}
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public focus(): void {}
  public getContext(): CanvasRenderingContext2D {
    return createStageRecorder().ctx;
  }
}

function enterFirstBattle(seed = 11): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    rollStarterAffixes: true,
    shrineChoiceMode: true,
  });
  const enc = state.dungeon.encounters.find((e) => !e.resolved)!;
  const dirs: ReadonlyArray<{ dir: Direction; dx: number; dy: number }> = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  const seen = new Set<string>([`${state.dungeon.playerPos.x},${state.dungeon.playerPos.y}`]);
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: state.dungeon.playerPos.x, y: state.dungeon.playerPos.y, path: [] },
  ];
  let bestPath: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      bestPath = cur.path;
      break;
    }
    for (const d of dirs) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      const key = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < state.dungeon.width &&
        ny < state.dungeon.height &&
        state.dungeon.tiles[ny * state.dungeon.width + nx] !== 'wall' &&
        !seen.has(key)
      ) {
        seen.add(key);
        q.push({ x: nx, y: ny, path: [...cur.path, d.dir] });
      }
    }
  }
  for (const dir of bestPath) {
    state = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (state.phase === 'battle') return state;
  }
  throw new Error('Failed to enter first battle');
}

function makeVfxEvent(overrides: Partial<BattleEventView> & { kind: BattleEventKind }): BattleEventView {
  return {
    id: overrides.id ?? 'ev',
    kind: overrides.kind,
    sourceId: overrides.sourceId ?? 'foe_front',
    targetId: overrides.targetId ?? 'ally_back_0',
    value: overrides.value ?? null,
    effectiveness: overrides.effectiveness ?? 'neutral',
    label: overrides.label ?? '',
  };
}

function boxesOverlap(
  a: { x: number; y: number; halfW: number; halfH: number },
  b: { x: number; y: number; halfW: number; halfH: number },
): boolean {
  return (
    Math.abs(a.x - b.x) < a.halfW + b.halfW - 2 &&
    Math.abs(a.y - b.y) < a.halfH + b.halfH - 2
  );
}

describe('R15 Stage UX Polish: Auto-Snipe Target Disambiguation, AoE Callout Anti-Overlap & 48-Species Readiness', () => {
  const savedGlobals = new Map<string, PropertyDescriptor | undefined>();

  function installFakeEnv(): void {
    const keys = [
      'window',
      'document',
      'localStorage',
      'HTMLElement',
      'HTMLButtonElement',
      'HTMLCanvasElement',
      'Element',
      'Node',
    ] as const;
    for (const key of keys) {
      if (!savedGlobals.has(key)) {
        savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      }
    }
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    };
    const fakeDocument = {
      activeElement: null,
      visibilityState: 'visible',
      body: new FakeEl('body'),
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

  it('disambiguates front target pill to `◎ 结契 / 主选` when `[J] 越排目标` auto-snipe is active, and keeps `◎ 攻击目标` otherwise', () => {
    installFakeEnv();
    const uiContainer = new FakeEl('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const battleRun = enterFirstBattle(11);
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
        renderBattleStage: (
          ctx: CanvasRenderingContext2D,
          battle: BattleView,
          width: number,
          height: number,
          hidePrimaryFoePlate?: boolean,
        ) => void;
      };

      // Case 1: Auto-snipe active (echo_eave active, un-tabbed front target + back foe)
      access.currentVm = vm;
      access.selectedTargetIndex = 0;
      access.hasManualTargetSelection = false;
      const snipeRec = createStageRecorder();
      access.renderBattleStage(snipeRec.ctx, vm.battle!, VIEWPORT.width, VIEWPORT.height, false);

      expect(snipeRec.texts.some((t) => t.text === '[J] 越排满伤')).toBe(true);
      const disambiguatedFront = snipeRec.texts.find((t) => t.text === '◎ 结契 / 主选');
      expect(disambiguatedFront, 'Front pill should distinguish pact/primary from [J] back-row snipe').toBeDefined();
      expect(snipeRec.texts.some((t) => t.text === '◎ 攻击目标')).toBe(false);
      expect(disambiguatedFront!.fontSize).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
      expect(disambiguatedFront!.rect).not.toBeNull();
      expect(disambiguatedFront!.rect!.x + disambiguatedFront!.rect!.w).toBeLessThan(860);

      // Case 2: Player manually targets front enemy (auto-snipe disabled) -> restores `◎ 攻击目标`
      access.hasManualTargetSelection = true;
      const manualRec = createStageRecorder();
      access.renderBattleStage(manualRec.ctx, vm.battle!, VIEWPORT.width, VIEWPORT.height, false);

      expect(manualRec.texts.some((t) => t.text === '[J] 越排满伤')).toBe(false);
      expect(manualRec.texts.some((t) => t.text === '◎ 攻击目标')).toBe(true);
      expect(manualRec.texts.some((t) => t.text === '◎ 结契 / 主选')).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('prevents pairwise bounding-box overlap during crowded AoE allyBack[0] multi-callout bursts (`4 阻▼ ×2` + `印 +2` + 弱/烬) in normal and reducedMotion', () => {
    for (const reducedMotion of [false, true]) {
      const vfx = new BattleVfxDirector({ reducedMotion });
      const allyBack0 = BATTLE_STAGE_SLOTS.allyBackSlots[0];
      const allyBack1 = BATTLE_STAGE_SLOTS.allyBackSlots[1];
      const allyFront = BATTLE_STAGE_SLOTS.allyFront;
      const foeFront = BATTLE_STAGE_SLOTS.foeFront;

      // Exact live AoE turn reproduction from after-07-hit-fire-25ms.png:
      // Existing callouts occupy the right-side ally lanes while a multi-hit + seal burst lands on allyBack[0]
      // (`4 阻▼ ×2` + `印 +2` + `弱+1` + `蚀 -2` simultaneously on the cramped top-left ally slot).
      vfx.trigger(
        makeVfxEvent({ id: 'weak-0', kind: 'weakness_add', sourceId: 'foe_0', targetId: 'ally_0', value: 1, label: '弱+1' }),
        { sourcePos: foeFront, targetPos: allyBack0, delayMs: 0 },
      );
      vfx.trigger(
        makeVfxEvent({ id: 'weak-1', kind: 'weakness_add', sourceId: 'foe_0', targetId: 'ally_1', value: 1, label: '弱+1' }),
        { sourcePos: foeFront, targetPos: allyBack1, delayMs: 0 },
      );
      vfx.trigger(
        makeVfxEvent({ id: 'weak-2', kind: 'weakness_add', sourceId: 'foe_0', targetId: 'ally_2', value: 2, label: '弱+2' }),
        { sourcePos: foeFront, targetPos: allyFront, delayMs: 0 },
      );
      vfx.trigger(
        makeVfxEvent({ id: 'ember-2', kind: 'weakness_add', sourceId: 'ally_2', targetId: 'ally_2', value: 2, label: '烬 +2' }),
        { sourcePos: allyFront, targetPos: allyFront, element: 'fire', delayMs: 0 },
      );
      vfx.trigger(
        makeVfxEvent({ id: 'aoe-1', kind: 'hit', sourceId: 'foe_0', targetId: 'ally_0', value: 4, effectiveness: 'disadvantage' }),
        { sourcePos: foeFront, targetPos: allyBack0, element: 'metal', delayMs: 0 },
      );
      vfx.trigger(
        makeVfxEvent({ id: 'aoe-2', kind: 'hit', sourceId: 'foe_0', targetId: 'ally_0', value: 4, effectiveness: 'disadvantage' }),
        { sourcePos: foeFront, targetPos: allyBack0, element: 'metal', delayMs: 0 },
      );
      vfx.trigger(
        makeVfxEvent({ id: 'seal-1', kind: 'weakness_add', sourceId: 'foe_0', targetId: 'ally_0', value: 1, label: '印 +1' }),
        { sourcePos: foeFront, targetPos: allyBack0, element: 'earth', delayMs: 0 },
      );
      vfx.trigger(
        makeVfxEvent({ id: 'seal-2', kind: 'weakness_add', sourceId: 'foe_0', targetId: 'ally_0', value: 1, label: '印 +1' }),
        { sourcePos: foeFront, targetPos: allyBack0, element: 'earth', delayMs: 0 },
      );
      vfx.trigger(
        makeVfxEvent({ id: 'corr-0', kind: 'corrode_tick', sourceId: 'foe_0', targetId: 'ally_0', value: 2, label: '蚀 -2' }),
        { sourcePos: foeFront, targetPos: allyBack0, element: 'wood', delayMs: 0 },
      );
      vfx.trigger(
        makeVfxEvent({ id: 'aoe-b1', kind: 'hit', sourceId: 'foe_0', targetId: 'ally_1', value: 5, effectiveness: 'disadvantage' }),
        { sourcePos: foeFront, targetPos: allyBack1, element: 'metal', delayMs: 0 },
      );
      vfx.trigger(
        makeVfxEvent({ id: 'heal-0', kind: 'heal', sourceId: 'ally_0', targetId: 'ally_0', value: 10 }),
        { sourcePos: allyBack0, targetPos: allyBack0, delayMs: 0 },
      );

      let maxDrawn = 0;
      for (const dtSec of [0.05, 0.05, 0.06, 0.08, 0.1, 0.12]) {
        vfx.update(dtSec);
        const rec = createStageRecorder();
        vfx.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(rec.saveDepth()).toBe(0);

        const drawn = rec.texts.map((t) => ({
          text: t.text,
          x: t.x,
          y: t.y,
          halfW: Math.max(16, Math.ceil(estimateTextWidth(t.text, t.fontSize) * 0.5) + 4),
          halfH: Math.ceil(t.fontSize * 0.55) + 3,
        }));
        maxDrawn = Math.max(maxDrawn, drawn.length);

        for (let i = 0; i < drawn.length; i += 1) {
          const a = drawn[i]!;
          expect(a.y - a.halfH, `reduced=${reducedMotion} "${a.text}" clipped top HUD`).toBeGreaterThanOrEqual(52);
          for (let j = i + 1; j < drawn.length; j += 1) {
            const b = drawn[j]!;
            expect(
              boxesOverlap(a, b),
              `reduced=${reducedMotion} overlap between "${a.text}" (${a.x.toFixed(1)},${a.y.toFixed(1)}) and "${b.text}" (${b.x.toFixed(1)},${b.y.toFixed(1)})`,
            ).toBe(false);
          }
        }
      }
      expect(maxDrawn).toBeGreaterThanOrEqual(6);
    }
  });

  it('adds graceful line-clamp on base .nc-skill-pop-desc while preserving 126px desktop and 106px 720p popover bounds', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    expect(css).toMatch(/\.nc-skill-popover\s*\{[^}]*max-height:\s*126px/);
    expect(css).toMatch(/\.nc-skill-pop-desc\s*\{[^}]*-webkit-line-clamp:\s*4/);
    expect(css).toMatch(/\.nc-skill-pop-desc\s*\{[^}]*overflow:\s*hidden/);
  });

  it('renders all CONTENT_PACK species deterministically with balanced Canvas2D state and zero NaN coordinates', () => {
    expect(CONTENT_PACK.species.length).toBeGreaterThanOrEqual(48);
    let renderedCount = 0;
    for (const sp of CONTENT_PACK.species) {
      const rec = createStageRecorder();
      drawCreature(
        rec.ctx,
        {
          speciesId: sp.id,
          clan: sp.clan,
          element: sp.element,
          facing: 'left',
          hitFlash: 0.4,
        },
        64,
        64,
        96,
        1.25,
      );
      expect(rec.saveDepth(), `Unbalanced save/restore for species ${sp.id}`).toBe(0);
      expect(rec.nanDetected(), `NaN detected when drawing species ${sp.id}`).toBe(false);
      expect(rec.ops.length, `No draw ops emitted for species ${sp.id}`).toBeGreaterThan(8);
      renderedCount += 1;
    }
    expect(renderedCount).toBe(CONTENT_PACK.species.length);
  });

  it('P2-1: keeps 16-event 2-foe elemental (fire/water/wood) AoE callouts pairwise non-overlapping (including element emblem width) and clear of .nc-binding-bar, foePrimaryPlate, and turnOrderRail', () => {
    const plate = BATTLE_FIXED_ANCHORS.foePrimaryPlate;
    const plateLeft = plate.cx - plate.width * 0.5;
    const plateRight = plate.cx + plate.width * 0.5;
    const rail = BATTLE_FIXED_ANCHORS.turnOrderRail;

    for (const reducedMotion of [false, true]) {
      const vfx = new BattleVfxDirector({ reducedMotion });
      const allyBack0 = BATTLE_STAGE_SLOTS.allyBackSlots[0];
      const allyBack1 = BATTLE_STAGE_SLOTS.allyBackSlots[1];
      const allyFront = BATTLE_STAGE_SLOTS.allyFront;
      const foeFront = BATTLE_STAGE_SLOTS.foeFront;
      const foeBack = BATTLE_STAGE_SLOTS.foeBackSlots[0];

      // 16 distinct simultaneous events across 2 foes + 3 allies with fire/water/wood emblems
      const burst: Array<{ ev: BattleEventView; sourcePos: typeof allyFront; targetPos: typeof foeFront; element?: 'fire' | 'water' | 'wood' }> = [
        { ev: makeVfxEvent({ id: 'p21-1', kind: 'hit', sourceId: 'ally_2', targetId: 'foe_front', value: 34, effectiveness: 'advantage' }), sourcePos: allyFront, targetPos: foeFront, element: 'fire' },
        { ev: makeVfxEvent({ id: 'p21-2', kind: 'crit', sourceId: 'ally_0', targetId: 'foe_front', value: 78, effectiveness: 'advantage' }), sourcePos: allyBack0, targetPos: foeFront, element: 'water' },
        { ev: makeVfxEvent({ id: 'p21-3', kind: 'hit', sourceId: 'ally_1', targetId: 'foe_front', value: 29, effectiveness: 'advantage' }), sourcePos: allyBack1, targetPos: foeFront, element: 'wood' },
        { ev: makeVfxEvent({ id: 'p21-4', kind: 'shield_break', sourceId: 'ally_2', targetId: 'foe_front', value: null }), sourcePos: allyFront, targetPos: foeFront },
        { ev: makeVfxEvent({ id: 'p21-5', kind: 'corrode_tick', sourceId: 'ally_1', targetId: 'foe_front', value: 6, label: '蚀 -6' }), sourcePos: allyBack1, targetPos: foeFront, element: 'wood' },
        { ev: makeVfxEvent({ id: 'p21-6', kind: 'weakness_add', sourceId: 'ally_2', targetId: 'foe_front', value: 2, label: '弱+2' }), sourcePos: allyFront, targetPos: foeFront },
        { ev: makeVfxEvent({ id: 'p21-7', kind: 'hit', sourceId: 'ally_2', targetId: 'foe_back', value: 31, effectiveness: 'advantage' }), sourcePos: allyFront, targetPos: foeBack, element: 'fire' },
        { ev: makeVfxEvent({ id: 'p21-8', kind: 'crit', sourceId: 'ally_1', targetId: 'foe_back', value: 68, effectiveness: 'advantage' }), sourcePos: allyBack1, targetPos: foeBack, element: 'wood' },
        { ev: makeVfxEvent({ id: 'p21-9', kind: 'hit', sourceId: 'ally_0', targetId: 'foe_back', value: 27, effectiveness: 'advantage' }), sourcePos: allyBack0, targetPos: foeBack, element: 'water' },
        { ev: makeVfxEvent({ id: 'p21-10', kind: 'echo_discharge', sourceId: 'ally_0', targetId: 'foe_back', value: 19, label: '回声 19' }), sourcePos: allyBack0, targetPos: foeBack },
        { ev: makeVfxEvent({ id: 'p21-11', kind: 'weakness_add', sourceId: 'ally_0', targetId: 'foe_back', value: 1, label: '印 +1' }), sourcePos: allyBack0, targetPos: foeBack },
        { ev: makeVfxEvent({ id: 'p21-12', kind: 'hit', sourceId: 'foe_front', targetId: 'ally_2', value: 24, effectiveness: 'advantage' }), sourcePos: foeFront, targetPos: allyFront, element: 'fire' },
        { ev: makeVfxEvent({ id: 'p21-13', kind: 'ember_recoil', sourceId: 'ally_2', targetId: 'ally_2', value: 5, label: '燃血 -5' }), sourcePos: allyFront, targetPos: allyFront },
        { ev: makeVfxEvent({ id: 'p21-14', kind: 'hit', sourceId: 'foe_back', targetId: 'ally_0', value: 21, effectiveness: 'advantage' }), sourcePos: foeBack, targetPos: allyBack0, element: 'water' },
        { ev: makeVfxEvent({ id: 'p21-15', kind: 'hit', sourceId: 'foe_back', targetId: 'ally_1', value: 18, effectiveness: 'advantage' }), sourcePos: foeBack, targetPos: allyBack1, element: 'wood' },
        { ev: makeVfxEvent({ id: 'p21-16', kind: 'heal', sourceId: 'ally_1', targetId: 'ally_1', value: 14 }), sourcePos: allyBack1, targetPos: allyBack1 },
      ];
      for (const item of burst) {
        vfx.trigger(item.ev, {
          sourcePos: item.sourcePos,
          targetPos: item.targetPos,
          ...(item.element !== undefined ? { element: item.element } : {}),
          delayMs: 0,
        });
      }

      let maxDrawn = 0;
      for (const dtSec of [0.055, 0.065, 0.1, 0.15]) {
        vfx.update(dtSec);
        const rec = createStageRecorder();
        vfx.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
        expect(rec.saveDepth()).toBe(0);
        expect(rec.nanDetected()).toBe(false);

        const drawn = rec.texts.map((t) => {
          const textW = estimateTextWidth(t.text, t.fontSize);
          // drawCallout offsets text right by (emblemSize + gap) / 2 when an element emblem is rendered
          const emblemPlusGap = t.localX > 0 ? t.localX * 2 : 0;
          const strokePad = Math.max(2.6, t.fontSize * 0.2);
          const halfW = ((textW + emblemPlusGap + strokePad) * 0.5) * t.scaleX;
          const emblemSize = t.localX > 0 ? Math.max(16, Math.round(t.fontSize * 0.78)) : 0;
          const halfH = ((Math.max(t.fontSize, emblemSize) + strokePad) * 0.5) * t.scaleY;
          return {
            text: t.text,
            hasElement: t.localX > 0,
            x: t.originX,
            y: t.originY,
            halfW,
            halfH,
          };
        });
        maxDrawn = Math.max(maxDrawn, drawn.length);

        for (let i = 0; i < drawn.length; i += 1) {
          const a = drawn[i]!;
          expect(a.y - a.halfH, `reduced=${reducedMotion} "${a.text}" clipped top HUD`).toBeGreaterThanOrEqual(48);

          // Must clear .nc-binding-bar (12..790, y >= 424)
          const hitsBindingBar = a.x - a.halfW < 790 && a.y + a.halfH > 424;
          expect(
            hitsBindingBar,
            `reduced=${reducedMotion} "${a.text}" (${a.x.toFixed(1)},${a.y.toFixed(1)}, hw=${a.halfW.toFixed(1)}, hh=${a.halfH.toFixed(1)}) overlapped .nc-binding-bar`,
          ).toBe(false);

          // Must clear foePrimaryPlate (cx=780, y=104, w=268, h=90)
          const hitsFoePlate =
            a.x + a.halfW > plateLeft &&
            a.x - a.halfW < plateRight &&
            a.y + a.halfH > plate.y &&
            a.y - a.halfH < plate.y + plate.height;
          expect(
            hitsFoePlate,
            `reduced=${reducedMotion} "${a.text}" (${a.x.toFixed(1)},${a.y.toFixed(1)}, hw=${a.halfW.toFixed(1)}, hh=${a.halfH.toFixed(1)}) overlapped foePrimaryPlate`,
          ).toBe(false);

          // Must clear turnOrderRail
          const hitsTurnRail =
            a.y - a.halfH < rail.y + 22 &&
            a.x + a.halfW > rail.x - 270 &&
            a.x - a.halfW < rail.x + 270;
          expect(
            hitsTurnRail,
            `reduced=${reducedMotion} "${a.text}" (${a.x.toFixed(1)},${a.y.toFixed(1)}) overlapped turnOrderRail`,
          ).toBe(false);

          for (let j = i + 1; j < drawn.length; j += 1) {
            const b = drawn[j]!;
            expect(
              boxesOverlap(a, b),
              `reduced=${reducedMotion} overlap between "${a.text}" (${a.x.toFixed(1)},${a.y.toFixed(1)}, hw=${a.halfW.toFixed(1)}) and "${b.text}" (${b.x.toFixed(1)},${b.y.toFixed(1)}, hw=${b.halfW.toFixed(1)})`,
            ).toBe(false);
          }
        }
      }
      expect(maxDrawn).toBe(16);
    }
  });

  it('P2-3: raises minor callout alpha to 0.90 for Protanopia contrast margin while preserving 13px size and non-bouncy scale', () => {
    for (const reducedMotion of [false, true]) {
      const vfx = new BattleVfxDirector({ reducedMotion });
      vfx.trigger(
        makeVfxEvent({ id: 'p23-minor', kind: 'weakness_add', sourceId: 'ally_2', targetId: 'foe_front', value: 1, label: '印 +1' }),
        { sourcePos: BATTLE_STAGE_SLOTS.allyFront, targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
      );
      vfx.update(0.18);
      const rec = createStageRecorder();
      vfx.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
      expect(rec.saveDepth()).toBe(0);

      const minor = rec.texts.find((t) => t.text === '印 +1');
      expect(minor).toBeDefined();
      expect(minor!.fontSize).toBe(13);
      expect(minor!.alpha).toBeCloseTo(0.9, 4);
      expect(minor!.scaleX).toBeLessThanOrEqual(1.0);
    }
  });

  it('P2-4: caches unit-alpha creature hit-flash radial gradient across repeated frames on the same ctx with balanced save/restore', () => {
    const rec = createStageRecorder();
    const spec = {
      speciesId: 'ember_candle',
      clan: 'ember' as const,
      element: 'fire' as const,
      facing: 'left' as const,
      hitFlash: 0.9,
    };

    const isFlashGrad = (g: RecordedRadialGradient): boolean =>
      g.stops.some((s) => s.color.includes('255, 246, 223') || s.color.includes('0.940'));

    // Frame 1: allocates exactly 1 cached flash radial gradient with warm ivory-gold stops
    drawCreature(rec.ctx, spec, 64, 64, 128, 0.25);
    expect(rec.saveDepth()).toBe(0);
    expect(rec.nanDetected()).toBe(false);
    const frame1FlashGrads = rec.radialGradients.filter(isFlashGrad);
    expect(frame1FlashGrads.length, 'Frame 1 should allocate exactly 1 cached flash radial gradient').toBe(1);

    // Frame 2 (same ctx, hitFlash: 0.9) & Frame 3 (decayed hitFlash: 0.45): strictly 0 new flash gradient allocations
    drawCreature(rec.ctx, spec, 64, 64, 128, 0.27);
    drawCreature(rec.ctx, { ...spec, hitFlash: 0.45 }, 64, 64, 128, 0.29);
    expect(rec.saveDepth()).toBe(0);
    expect(rec.nanDetected()).toBe(false);
    const totalFlashGrads = rec.radialGradients.filter(isFlashGrad);
    expect(totalFlashGrads.length, 'Repeated frames on same ctx must reuse the cached flash radial gradient').toBe(1);
    for (const stop of totalFlashGrads[0]!.stops) {
      expect(stop.color.toLowerCase()).not.toContain('255, 255, 255');
      expect(stop.color.toLowerCase()).not.toBe('#ffffff');
    }
  });
});
