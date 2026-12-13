import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const phaserMockState = vi.hoisted(() => ({
  nextStageCtx: null as CanvasRenderingContext2D | null,
}));

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => ({
          getContext: () => phaserMockState.nextStageCtx,
          refresh: () => {},
        }),
      };
      public readonly add = { image: () => ({ destroy: () => {} }) };
      public readonly input = { on: () => {}, off: () => {}, keyboard: { on: () => {}, off: () => {} } };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly scale = { on: () => {}, off: () => {} };
      public readonly game = { canvas: null, loop: { running: false } };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
    Scale: { Events: { RESIZE: 'resize' } },
  },
}));

import { findForbiddenTerm } from '../src/data/index';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type Point2D } from '../src/render/coords';
import { disposeCreatureCaches } from '../src/render/creatures';
import { PALETTE } from '../src/render/palette';
import { disposeTileCaches } from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel, UnitView } from '../src/ui/viewModel';

interface CanvasState {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  alpha: number;
  fill: string;
  stroke: string;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  miterLimit: number;
  dash: string;
  clipCount: number;
}

interface PedestalCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  readonly drawImageCalls: Array<{ readonly src: unknown; readonly x: number; readonly y: number }>;
  readonly translates: Array<{ readonly x: number; readonly y: number }>;
  readonly scales: Array<{ readonly x: number; readonly y: number }>;
  saveCount: number;
  restoreCount: number;
  translateCount: number;
  scaleCount: number;
  beginPathCount: number;
  lineToCount: number;
  fillCount: number;
  strokeCount: number;
  setLineDashCount: number;
  nonFiniteCount: number;
  getSaveDepth(): number;
  reset(): void;
}

function fmt(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
}

function createPedestalRecorder(options?: { readonly omitDrawImage?: boolean }): PedestalCanvasRecorder {
  let saveDepth = 0;
  const st: CanvasState = {
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    e: 0,
    f: 0,
    alpha: 1,
    fill: PALETTE.inkDeep,
    stroke: PALETTE.inkDeep,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    dash: '',
    clipCount: 0,
  };
  const stack: CanvasState[] = [];
  let currentDash: number[] = [];
  let pathBuf = '';

  const rec: PedestalCanvasRecorder = {
    ctx: null as unknown as CanvasRenderingContext2D,
    ops: [],
    drawImageCalls: [],
    translates: [],
    scales: [],
    saveCount: 0,
    restoreCount: 0,
    translateCount: 0,
    scaleCount: 0,
    beginPathCount: 0,
    lineToCount: 0,
    fillCount: 0,
    strokeCount: 0,
    setLineDashCount: 0,
    nonFiniteCount: 0,
    getSaveDepth: () => saveDepth,
    reset: () => {
      rec.ops.length = 0;
      rec.drawImageCalls.length = 0;
      rec.translates.length = 0;
      rec.scales.length = 0;
      rec.saveCount = 0;
      rec.restoreCount = 0;
      rec.translateCount = 0;
      rec.scaleCount = 0;
      rec.beginPathCount = 0;
      rec.lineToCount = 0;
      rec.fillCount = 0;
      rec.strokeCount = 0;
      rec.setLineDashCount = 0;
      rec.nonFiniteCount = 0;
      pathBuf = '';
    },
  };

  const check = (...nums: number[]): void => {
    for (let i = 0; i < nums.length; i += 1) {
      if (!Number.isFinite(nums[i]!)) rec.nonFiniteCount += 1;
    }
  };
  const tx = (x: number, y: number): string => fmt(st.a * x + st.c * y + st.e);
  const ty = (x: number, y: number): string => fmt(st.b * x + st.d * y + st.f);
  const pt = (x: number, y: number): string => `${tx(x, y)},${ty(x, y)}`;
  const strokeMeta = (): string =>
    `s=${st.stroke}|lw=${fmt(st.lineWidth)}|lc=${st.lineCap}|lj=${st.lineJoin}|ml=${fmt(st.miterLimit)}|d=${st.dash}`;

  const noopGrad = { addColorStop: () => {} } as unknown as CanvasGradient;
  const ctxObj: Record<string, unknown> = {
    save: () => {
      saveDepth += 1;
      rec.saveCount += 1;
      stack.push({ ...st });
    },
    restore: () => {
      saveDepth -= 1;
      rec.restoreCount += 1;
      const top = stack.pop();
      if (top !== undefined) Object.assign(st, top);
    },
    setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
      check(a, b, c, d, e, f);
      st.a = a;
      st.b = b;
      st.c = c;
      st.d = d;
      st.e = e;
      st.f = f;
    },
    resetTransform: () => {
      st.a = 1;
      st.b = 0;
      st.c = 0;
      st.d = 1;
      st.e = 0;
      st.f = 0;
    },
    translate: (x: number, y: number) => {
      check(x, y);
      rec.translateCount += 1;
      rec.translates.push({ x, y });
      st.e += st.a * x + st.c * y;
      st.f += st.b * x + st.d * y;
    },
    scale: (x: number, y: number) => {
      check(x, y);
      rec.scaleCount += 1;
      rec.scales.push({ x, y });
      st.a *= x;
      st.b *= x;
      st.c *= y;
      st.d *= y;
    },
    rotate: (rad: number) => {
      check(rad);
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const { a, b, c, d } = st;
      st.a = a * cos + c * sin;
      st.b = b * cos + d * sin;
      st.c = -a * sin + c * cos;
      st.d = -b * sin + d * cos;
    },
    transform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
      check(a, b, c, d, e, f);
      const { a: sa, b: sb, c: sc, d: sd } = st;
      st.a = sa * a + sc * b;
      st.b = sb * a + sd * b;
      st.c = sa * c + sc * d;
      st.d = sb * c + sd * d;
      st.e += sa * e + sc * f;
      st.f += sb * e + sd * f;
    },
    getTransform: () => ({ a: st.a, b: st.b, c: st.c, d: st.d, e: st.e, f: st.f }),
    setLineDash: (segments: number[]) => {
      rec.setLineDashCount += 1;
      for (let i = 0; i < segments.length; i += 1) {
        check(segments[i]!);
      }
      currentDash = segments.slice();
      st.dash = segments.map(fmt).join(',');
    },
    getLineDash: () => currentDash.slice(),
    beginPath: () => {
      rec.beginPathCount += 1;
      pathBuf = '';
    },
    closePath: () => {
      pathBuf += 'Z;';
    },
    moveTo: (x: number, y: number) => {
      check(x, y);
      pathBuf += `M${pt(x, y)};`;
    },
    lineTo: (x: number, y: number) => {
      check(x, y);
      rec.lineToCount += 1;
      pathBuf += `L${pt(x, y)};`;
    },
    quadraticCurveTo: (cpx: number, cpy: number, x: number, y: number) => {
      check(cpx, cpy, x, y);
      pathBuf += `Q${pt(cpx, cpy)},${pt(x, y)};`;
    },
    bezierCurveTo: (cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) => {
      check(cp1x, cp1y, cp2x, cp2y, x, y);
      pathBuf += `C${pt(cp1x, cp1y)},${pt(cp2x, cp2y)},${pt(x, y)};`;
    },
    arc: (x: number, y: number, r: number, sa: number, ea: number, ccw?: boolean) => {
      check(x, y, r, sa, ea);
      pathBuf += `A${pt(x, y)},${fmt(r)},${fmt(sa)},${fmt(ea)},${ccw ? 1 : 0};`;
    },
    ellipse: (x: number, y: number, rx: number, ry: number, rot: number, sa: number, ea: number, ccw?: boolean) => {
      check(x, y, rx, ry, rot, sa, ea);
      pathBuf += `E${pt(x, y)},${fmt(rx)},${fmt(ry)},${fmt(rot)},${fmt(sa)},${fmt(ea)},${ccw ? 1 : 0};`;
    },
    rect: (x: number, y: number, w: number, h: number) => {
      check(x, y, w, h);
      pathBuf += `R${pt(x, y)},${fmt(w)},${fmt(h)};`;
    },
    clip: () => {
      st.clipCount += 1;
      rec.ops.push(`clip|c=${st.clipCount}|p=${pathBuf}`);
    },
    clearRect: (x: number, y: number, w: number, h: number) => {
      check(x, y, w, h);
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      check(x, y, w, h);
      rec.ops.push(`fillRect|a=${fmt(st.alpha)}|fi=${st.fill}|${pt(x, y)},${fmt(w)},${fmt(h)}`);
    },
    strokeRect: (x: number, y: number, w: number, h: number) => {
      check(x, y, w, h);
      rec.ops.push(`strokeRect|a=${fmt(st.alpha)}|${strokeMeta()}|${pt(x, y)},${fmt(w)},${fmt(h)}`);
    },
    fill: () => {
      rec.fillCount += 1;
      rec.ops.push(`fill|a=${fmt(st.alpha)}|fi=${st.fill}|p=${pathBuf}`);
    },
    stroke: () => {
      rec.strokeCount += 1;
      rec.ops.push(`stroke|a=${fmt(st.alpha)}|${strokeMeta()}|p=${pathBuf}`);
    },
    fillText: () => {},
    strokeText: () => {},
    measureText: (text: string) => ({ width: text.length * 7.2 }),
    createLinearGradient: () => noopGrad,
    createRadialGradient: () => noopGrad,
  };

  if (!options?.omitDrawImage) {
    ctxObj.drawImage = (src: unknown, x = 0, y = 0) => {
      check(x, y);
      rec.drawImageCalls.push({ src, x, y });
      rec.ops.push(`drawImage|a=${fmt(st.alpha)}|${pt(x, y)}`);
    };
  }

  Object.defineProperties(ctxObj, {
    font: {
      get: () => '10px sans-serif',
      set: () => {},
      enumerable: true,
    },
    globalAlpha: {
      get: () => st.alpha,
      set: (v: number) => {
        check(v);
        st.alpha = v;
      },
    },
    fillStyle: {
      get: () => st.fill,
      set: (v: unknown) => {
        st.fill = String(v);
      },
    },
    strokeStyle: {
      get: () => st.stroke,
      set: (v: unknown) => {
        st.stroke = String(v);
      },
    },
    lineWidth: {
      get: () => st.lineWidth,
      set: (v: number) => {
        check(v);
        st.lineWidth = v;
      },
    },
    lineCap: {
      get: () => st.lineCap,
      set: (v: CanvasLineCap) => {
        st.lineCap = v;
      },
    },
    lineJoin: {
      get: () => st.lineJoin,
      set: (v: CanvasLineJoin) => {
        st.lineJoin = v;
      },
    },
    miterLimit: {
      get: () => st.miterLimit,
      set: (v: number) => {
        check(v);
        st.miterLimit = v;
      },
    },
    textAlign: { get: () => 'start', set: () => {} },
    textBaseline: { get: () => 'alphabetic', set: () => {} },
  });

  (rec as { ctx: CanvasRenderingContext2D }).ctx = ctxObj as unknown as CanvasRenderingContext2D;
  return rec;
}

class FakeCanvasElement {
  public readonly tagName = 'CANVAS';
  private _width = 0;
  private _height = 0;
  public throwOnZeroWidth = false;
  public throwOnZeroHeight = false;
  public forceNullContext = false;
  public throwOnGetContext = false;
  public recorder: PedestalCanvasRecorder | null = null;

  public get width(): number {
    return this._width;
  }
  public set width(val: number) {
    if (val === 0 && this.throwOnZeroWidth) {
      throw new Error('simulated zero width failure');
    }
    this._width = Number.isFinite(val) && val > 0 ? Math.trunc(val) : 0;
  }

  public get height(): number {
    return this._height;
  }
  public set height(val: number) {
    if (val === 0 && this.throwOnZeroHeight) {
      throw new Error('simulated zero height failure');
    }
    this._height = Number.isFinite(val) && val > 0 ? Math.trunc(val) : 0;
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== '2d') return null;
    if (this.throwOnGetContext) {
      throw new Error('simulated offscreen getContext failure');
    }
    if (this.forceNullContext) return null;
    if (this.recorder === null) {
      this.recorder = createPedestalRecorder();
    }
    return this.recorder.ctx;
  }
}

interface InstalledMockDom {
  readonly createdCanvases: FakeCanvasElement[];
  createElementMode: 'normal' | 'null' | 'throw' | 'null_ctx' | 'throw_ctx';
  restore(): void;
}

function installMockDom(): InstalledMockDom {
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const createdCanvases: FakeCanvasElement[] = [];
  const handle: InstalledMockDom = {
    createdCanvases,
    createElementMode: 'normal',
    restore: () => {
      if (prevDoc === undefined) {
        Reflect.deleteProperty(globalThis, 'document');
      } else {
        Object.defineProperty(globalThis, 'document', prevDoc);
      }
    },
  };
  const fakeDoc = {
    visibilityState: 'visible',
    createElement: (tag: string): FakeCanvasElement | null => {
      if (tag.toLowerCase() !== 'canvas') return null;
      if (handle.createElementMode === 'throw') {
        throw new Error('simulated createElement failure');
      }
      if (handle.createElementMode === 'null') {
        return null;
      }
      const el = new FakeCanvasElement();
      if (handle.createElementMode === 'null_ctx') {
        el.forceNullContext = true;
      } else if (handle.createElementMode === 'throw_ctx') {
        el.throwOnGetContext = true;
      }
      createdCanvases.push(el);
      return el;
    },
  };
  Object.defineProperty(globalThis, 'document', {
    value: fakeDoc,
    configurable: true,
    writable: true,
  });
  return handle;
}

interface PositionedBattleUnitStub {
  readonly unit: UnitView;
  readonly slotIndex: number;
  readonly pos: Point2D;
  readonly size: number;
  readonly isFront: boolean;
}

interface BattleEntranceSnapshotStub {
  readonly active: boolean;
  readonly renderScene: 'explore' | 'battle';
  readonly exploreZoom: number;
  readonly allySlideX: number;
  readonly allyBackSlideX: number;
  readonly foeSlideX: number;
  readonly foeBackSlideX: number;
  readonly unitAlpha: number;
  readonly plateAlpha: number;
}

interface CachedPlinthSpriteStub {
  readonly canvas: FakeCanvasElement;
  readonly anchorX: number;
  readonly anchorY: number;
}

interface UnitVfxTransformStub {
  offsetX: number;
  offsetY: number;
  scaleX: number;
  scaleY: number;
  hitFlash: number;
  alpha: number;
  isFainting: boolean;
}

interface ScenePedestalAccess {
  currentVm: UiViewModel;
  stageCtx: CanvasRenderingContext2D | null;
  usingDirectGameCanvas: boolean;
  elapsedSec: number;
  boundOutroUnitIds: Set<string>;
  boundOutroConvergeRemainingSec: number;
  battlePlinthSpriteCache: Map<string, CachedPlinthSpriteStub>;
  vfx: {
    getUnitTransformInto(unitId: string, out: UnitVfxTransformStub): UnitVfxTransformStub;
  };
  drawBattleUnitWithPedestal(
    ctx: CanvasRenderingContext2D,
    entry: PositionedBattleUnitStub,
    entrance?: BattleEntranceSnapshotStub | null,
    isWarmup?: boolean,
  ): void;
  drawStageFrame(ctx: CanvasRenderingContext2D, vm: UiViewModel, w: number, h: number): void;
  handleDirectCanvasContextRestored(): void;
  dispose(): void;
}

function buildRichBattleEntries(): readonly PositionedBattleUnitStub[] {
  const vm = createPreviewViewModelSource('battle').getSnapshot();
  const battle = vm.battle!;
  const ally0: UnitView = {
    ...battle.allies[0]!,
    instanceId: 'ally_front',
    shield: 16,
    clanTelemetry: {
      corrodeStacks: 1,
      corrodeDefShred: 2,
      corrodeEotDamage: 4,
      sealStacks: 2,
      sealSlow: 1,
      echoStacks: 1,
      pendingEcho: 6,
      emberStacks: 2,
      emberBonusPct: 16,
    },
  };
  const ally1: UnitView = { ...battle.allies[1]!, instanceId: 'ally_back_0', shield: 0 };
  const ally2: UnitView = {
    ...(battle.allies[2] ?? battle.allies[1]!),
    instanceId: 'ally_back_1',
    shield: 8,
  };
  const foe0: UnitView = {
    ...battle.foes[0]!,
    instanceId: 'foe_front_boss',
    isBoss: true,
    shield: 20,
    weakness: 2,
    statuses: [
      { id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' },
      { id: 'ember', shortLabel: '烬', stacks: 2, duration: 2, tone: 'ember' },
      { id: 'seal', shortLabel: '印', stacks: 3, duration: 2, tone: 'seal' },
    ],
    clanTelemetry: {
      corrodeStacks: 2,
      corrodeDefShred: 4,
      corrodeEotDamage: 8,
      sealStacks: 3,
      sealSlow: 2,
      echoStacks: 0,
      pendingEcho: 0,
      emberStacks: 2,
      emberBonusPct: 16,
    },
  };
  const foe1: UnitView = {
    ...battle.foes[1]!,
    instanceId: 'foe_back_0',
    isBoss: false,
    shield: 10,
    weakness: 1,
    statuses: [{ id: 'ember', shortLabel: '烬', stacks: 1, duration: 2, tone: 'ember' }],
  };
  const foe2: UnitView = {
    ...(battle.foes[2] ?? battle.foes[1]!),
    instanceId: 'foe_back_1',
    isBoss: false,
    shield: 0,
    statuses: [],
  };

  return [
    { unit: ally0, slotIndex: 0, pos: BATTLE_STAGE_SLOTS.allyFront, size: 128, isFront: true },
    { unit: ally1, slotIndex: 1, pos: BATTLE_STAGE_SLOTS.allyBackSlots[0]!, size: 84, isFront: false },
    { unit: ally2, slotIndex: 2, pos: BATTLE_STAGE_SLOTS.allyBackSlots[1]!, size: 84, isFront: false },
    { unit: foe0, slotIndex: 0, pos: BATTLE_STAGE_SLOTS.foeFront, size: 128, isFront: true },
    { unit: foe1, slotIndex: 1, pos: BATTLE_STAGE_SLOTS.foeBackSlots[0]!, size: 84, isFront: false },
    { unit: foe2, slotIndex: 2, pos: BATTLE_STAGE_SLOTS.foeBackSlots[1]!, size: 84, isFront: false },
  ];
}

let activeDom: InstalledMockDom | null = null;
const scenes: ExploreScene[] = [];

function createBoundScene(stageCtx: CanvasRenderingContext2D): ScenePedestalAccess {
  phaserMockState.nextStageCtx = stageCtx;
  const scene = new ExploreScene({});
  scenes.push(scene);
  const access = scene as unknown as ScenePedestalAccess;
  access.stageCtx = stageCtx;
  access.elapsedSec = 1.25;
  return access;
}

afterEach(() => {
  while (scenes.length > 0) scenes.pop()?.dispose();
  phaserMockState.nextStageCtx = null;
  disposeTileCaches();
  disposeCreatureCaches();
  vi.restoreAllMocks();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

describe('ExploreScene drawBattleUnitWithPedestal hotpath: plinth sprite cache, wrapper elision, parity & resilience', () => {
  it('cuts steady-frame pedestal vector ops to 0 (blitting 1 drawImage per pedestal) and eliminates redundant outer unit/aura save/restore/translate/scale', () => {
    activeDom = installMockDom();
    const stageRec = createPedestalRecorder();
    const access = createBoundScene(stageRec.ctx);
    const entries = buildRichBattleEntries();

    // 1. Isolate pure pedestal rendering via dissolved bound units (0 creature / 0 aura noise)
    access.boundOutroConvergeRemainingSec = 0;
    for (const entry of entries) {
      access.boundOutroUnitIds.add(entry.unit.instanceId);
    }

    // Frame 1 (cold): bakes 4 unique plinth sprites (oct front/back, dia front boss, dia back) and blits 6 drawImages
    for (const entry of entries) {
      access.drawBattleUnitWithPedestal(stageRec.ctx, entry, null, false);
    }
    expect(access.battlePlinthSpriteCache).toBeInstanceOf(Map);
    expect(access.battlePlinthSpriteCache.size).toBe(4);
    expect(stageRec.drawImageCalls).toHaveLength(6);
    expect(stageRec.fillCount).toBe(0);
    expect(stageRec.strokeCount).toBe(0);
    expect(stageRec.setLineDashCount).toBe(0);
    expect(stageRec.saveCount).toBe(0);
    expect(stageRec.restoreCount).toBe(0);

    // Frame 2 (warm): 0 bake ops on cached canvases, 0 pedestal vector/state ops on stageCtx, 1 drawImage per pedestal
    for (const cached of access.battlePlinthSpriteCache.values()) {
      cached.canvas.recorder!.reset();
    }
    stageRec.reset();
    for (const entry of entries) {
      access.drawBattleUnitWithPedestal(stageRec.ctx, entry, null, false);
    }
    for (const cached of access.battlePlinthSpriteCache.values()) {
      expect(cached.canvas.recorder!.ops).toHaveLength(0);
    }
    expect(stageRec.drawImageCalls).toHaveLength(6);
    expect(stageRec.saveCount).toBe(0);
    expect(stageRec.restoreCount).toBe(0);
    expect(stageRec.beginPathCount).toBe(0);
    expect(stageRec.lineToCount).toBe(0);
    expect(stageRec.fillCount).toBe(0);
    expect(stageRec.strokeCount).toBe(0);
    expect(stageRec.setLineDashCount).toBe(0);
    expect(stageRec.getSaveDepth()).toBe(0);
    expect(stageRec.nonFiniteCount).toBe(0);

    // 2. Full live unit (front boss foe with underlay + overlay status auras):
    // Steady frame (alpha=1, scaleX=1, scaleY=1) MUST eliminate all 3 outer save/restore pairs + 1 translate + 1 scale
    // compared against the non-unit-alpha path (alpha=0.85, scaleX=1, scaleY=1) on the exact same unit!
    access.boundOutroUnitIds.clear();
    const bossEntry = entries[3]!;
    const vfxSpy = vi.spyOn(access.vfx, 'getUnitTransformInto');

    // Warm steady render
    vfxSpy.mockImplementation((_id, out) => {
      out.offsetX = 4;
      out.offsetY = -3;
      out.scaleX = 1;
      out.scaleY = 1;
      out.hitFlash = 0;
      out.alpha = 1;
      out.isFainting = false;
      return out;
    });
    stageRec.reset();
    access.drawBattleUnitWithPedestal(stageRec.ctx, bossEntry, null, false);
    const steadySave = stageRec.saveCount;
    const steadyRestore = stageRec.restoreCount;
    const steadyTranslate = stageRec.translateCount;
    const steadyScale = stageRec.scaleCount;
    const steadyDrawImages = stageRec.drawImageCalls.length;
    expect(steadyDrawImages).toBe(1);
    expect(stageRec.getSaveDepth()).toBe(0);
    expect(stageRec.nonFiniteCount).toBe(0);

    // Non-unit alpha render (keeps scale=1,1 so ONLY outer wrappers differ)
    vfxSpy.mockImplementation((_id, out) => {
      out.offsetX = 4;
      out.offsetY = -3;
      out.scaleX = 1;
      out.scaleY = 1;
      out.hitFlash = 0;
      out.alpha = 0.85;
      out.isFainting = false;
      return out;
    });
    stageRec.reset();
    access.drawBattleUnitWithPedestal(stageRec.ctx, bossEntry, null, false);
    const fadedSave = stageRec.saveCount;
    const fadedRestore = stageRec.restoreCount;
    const fadedTranslate = stageRec.translateCount;
    const fadedScale = stageRec.scaleCount;
    expect(stageRec.getSaveDepth()).toBe(0);

    // Exact outer wrapper elimination: 1 underlay aura + 1 creature + 1 overlay aura = 3 save/restore, 1 translate, 1 scale
    expect(fadedSave - steadySave).toBe(3);
    expect(fadedRestore - steadyRestore).toBe(3);
    expect(fadedTranslate - steadyTranslate).toBe(1);
    expect(fadedScale - steadyScale).toBe(1);

    // 3. Compare full 6-unit steady battle frame on cached stageCtx vs direct foreignCtx:
    // Plinth cache alone drops 6 saves, 19 fills (4 front-oct + 2*3 back-oct + 3*3 dia), 13 strokes, 2 setLineDash!
    vfxSpy.mockRestore();
    const directRec = createPedestalRecorder();
    stageRec.reset();
    for (const entry of entries) {
      access.drawBattleUnitWithPedestal(stageRec.ctx, entry, null, false);
      access.drawBattleUnitWithPedestal(directRec.ctx, entry, null, false);
    }
    expect(stageRec.drawImageCalls).toHaveLength(6);
    expect(directRec.drawImageCalls).toHaveLength(0);
    expect(directRec.saveCount - stageRec.saveCount).toBe(6);
    expect(directRec.restoreCount - stageRec.restoreCount).toBe(6);
    expect(directRec.fillCount - stageRec.fillCount).toBe(19);
    expect(directRec.strokeCount - stageRec.strokeCount).toBe(13);
    expect(directRec.setLineDashCount - stageRec.setLineDashCount).toBe(2);
    expect(stageRec.getSaveDepth()).toBe(0);
    expect(directRec.getSaveDepth()).toBe(0);
  });

  it('preserves 100% Canvas2D command-stream parity between cached plinth bake and direct draw across all 6 pedestal archetypes', () => {
    activeDom = installMockDom();
    const stageRec = createPedestalRecorder();
    const directRec = createPedestalRecorder();
    const access = createBoundScene(stageRec.ctx);
    const baseEntries = buildRichBattleEntries();
    const allyFrontUnit = baseEntries[0]!.unit;
    const foeFrontUnit = baseEntries[3]!.unit;

    const archetypes: readonly {
      readonly label: string;
      readonly entry: PositionedBattleUnitStub;
      readonly expectedKey: string;
    }[] = [
      {
        label: 'oct front (128)',
        entry: { unit: allyFrontUnit, slotIndex: 0, pos: BATTLE_STAGE_SLOTS.allyFront, size: 128, isFront: true },
        expectedKey: `oct|${128 * 0.56}|${128 * 0.19}|1|0`,
      },
      {
        label: 'oct back (84)',
        entry: { unit: allyFrontUnit, slotIndex: 1, pos: BATTLE_STAGE_SLOTS.allyBackSlots[0]!, size: 84, isFront: false },
        expectedKey: `oct|${84 * 0.56}|${84 * 0.19}|0|0`,
      },
      {
        label: 'dia front normal (128)',
        entry: {
          unit: { ...foeFrontUnit, isBoss: false },
          slotIndex: 0,
          pos: BATTLE_STAGE_SLOTS.foeFront,
          size: 128,
          isFront: true,
        },
        expectedKey: `dia|${128 * 0.62}|${128 * 0.21}|1|0`,
      },
      {
        label: 'dia front boss (128)',
        entry: {
          unit: { ...foeFrontUnit, isBoss: true },
          slotIndex: 0,
          pos: BATTLE_STAGE_SLOTS.foeFront,
          size: 128,
          isFront: true,
        },
        expectedKey: `dia|${128 * 0.62}|${128 * 0.21}|1|1`,
      },
      {
        label: 'dia back normal (84)',
        entry: {
          unit: { ...foeFrontUnit, isBoss: false },
          slotIndex: 1,
          pos: BATTLE_STAGE_SLOTS.foeBackSlots[0]!,
          size: 84,
          isFront: false,
        },
        expectedKey: `dia|${84 * 0.62}|${84 * 0.21}|0|0`,
      },
      {
        label: 'dia back boss (84)',
        entry: {
          unit: { ...foeFrontUnit, isBoss: true },
          slotIndex: 2,
          pos: BATTLE_STAGE_SLOTS.foeBackSlots[1]!,
          size: 84,
          isFront: false,
        },
        expectedKey: `dia|${84 * 0.62}|${84 * 0.21}|0|1`,
      },
    ];

    access.boundOutroConvergeRemainingSec = 0;
    access.boundOutroUnitIds.add(allyFrontUnit.instanceId);
    access.boundOutroUnitIds.add(foeFrontUnit.instanceId);

    for (const item of archetypes) {
      stageRec.reset();
      access.drawBattleUnitWithPedestal(stageRec.ctx, item.entry, null, false);
      const cached = access.battlePlinthSpriteCache.get(item.expectedKey);
      expect(cached, `expected cache entry for ${item.label}`).toBeDefined();
      expect(Number.isInteger(cached!.canvas.width), `${item.label} integer width`).toBe(true);
      expect(Number.isInteger(cached!.canvas.height), `${item.label} integer height`).toBe(true);
      expect(cached!.canvas.width).toBeGreaterThan(0);
      expect(cached!.canvas.height).toBeGreaterThan(0);
      expect(Number.isInteger(cached!.anchorX), `${item.label} integer anchorX`).toBe(true);
      expect(Number.isInteger(cached!.anchorY), `${item.label} integer anchorY`).toBe(true);

      const plinthY = item.entry.pos.y + item.entry.size * 0.37;
      const drawX = item.entry.pos.x - cached!.anchorX;
      const drawY = plinthY - cached!.anchorY;
      expect(stageRec.drawImageCalls).toHaveLength(1);
      expect(stageRec.drawImageCalls[0]!.src).toBe(cached!.canvas);
      expect(stageRec.drawImageCalls[0]!.x).toBeCloseTo(drawX, 6);
      expect(stageRec.drawImageCalls[0]!.y).toBeCloseTo(drawY, 6);

      // Re-bake into a pre-translated fresh canvas to compare world-space ops 1:1 against direct fallback
      access.battlePlinthSpriteCache.delete(item.expectedKey);
      const prevCount = activeDom.createdCanvases.length;
      const origCreate = (globalThis.document as unknown as { createElement: (tag: string) => FakeCanvasElement | null }).createElement;
      const docObj = globalThis.document as unknown as { createElement: (tag: string) => FakeCanvasElement | null };
      docObj.createElement = (tag: string) => {
        const el = origCreate(tag);
        if (el !== null) {
          const origGetCtx = el.getContext.bind(el);
          el.getContext = (kind: string) => {
            const c = origGetCtx(kind);
            if (c !== null) {
              c.translate(drawX, drawY);
            }
            return c;
          };
        }
        return el;
      };
      try {
        access.drawBattleUnitWithPedestal(stageRec.ctx, item.entry, null, false);
      } finally {
        docObj.createElement = origCreate;
      }

      const parityCanvas = activeDom.createdCanvases[prevCount]!;
      expect(parityCanvas).toBeDefined();
      const bakedOps = parityCanvas.recorder!.ops;

      directRec.reset();
      access.drawBattleUnitWithPedestal(directRec.ctx, item.entry, null, false);
      expect(bakedOps, `100% Canvas2D op parity for ${item.label}`).toEqual(directRec.ops);
      expect(parityCanvas.recorder!.getSaveDepth()).toBe(0);
      expect(parityCanvas.recorder!.nonFiniteCount).toBe(0);
    }

    expect(access.battlePlinthSpriteCache.size).toBe(6);

    // Also verify live creature + status aura direct-translate fastpath matches transformed path identically
    access.boundOutroUnitIds.clear();
    const liveAlly = baseEntries[0]!;
    const liveBoss = baseEntries[3]!;
    const vfxSpy = vi.spyOn(access.vfx, 'getUnitTransformInto');
    for (const liveEntry of [liveAlly, liveBoss]) {
      const fastRec = createPedestalRecorder();
      const slowRec = createPedestalRecorder();

      vfxSpy.mockImplementation((_id, out) => {
        out.offsetX = 11;
        out.offsetY = -6;
        out.scaleX = 1;
        out.scaleY = 1;
        out.hitFlash = 0;
        out.alpha = 1;
        out.isFainting = false;
        return out;
      });
      access.drawBattleUnitWithPedestal(fastRec.ctx, liveEntry, null, false);

      // alpha = 0.99985 triggers outer save/translate/scale/restore branch (>1e-4 from 1) while rounding to 1.000 at 3 decimals
      vfxSpy.mockImplementation((_id, out) => {
        out.offsetX = 11;
        out.offsetY = -6;
        out.scaleX = 1;
        out.scaleY = 1;
        out.hitFlash = 0;
        out.alpha = 0.99985;
        out.isFainting = false;
        return out;
      });
      access.drawBattleUnitWithPedestal(slowRec.ctx, liveEntry, null, false);

      expect(fastRec.ops, `exact creature+aura op parity for ${liveEntry.unit.instanceId}`).toEqual(slowRec.ops);
      expect(fastRec.getSaveDepth()).toBe(0);
      expect(slowRec.getSaveDepth()).toBe(0);
      expect(fastRec.nonFiniteCount).toBe(0);
    }
  });

  it('bounds battlePlinthSpriteCache to <= 16 entries and zeroes evicted canvases cleanly even when width=0 throws', () => {
    activeDom = installMockDom();
    const stageRec = createPedestalRecorder();
    const access = createBoundScene(stageRec.ctx);
    const baseEntry = buildRichBattleEntries()[0]!;

    access.boundOutroConvergeRemainingSec = 0;
    access.boundOutroUnitIds.add(baseEntry.unit.instanceId);

    const createdOrder: FakeCanvasElement[] = [];
    for (let i = 0; i < 20; i += 1) {
      const size = 60 + i * 4;
      const before = activeDom.createdCanvases.length;
      access.drawBattleUnitWithPedestal(
        stageRec.ctx,
        { ...baseEntry, size },
        null,
        false,
      );
      const created = activeDom.createdCanvases[before]!;
      expect(created).toBeDefined();
      if (i === 0) {
        // First canvas throws on width=0 when later evicted; eviction must still zero height & succeed
        created.throwOnZeroWidth = true;
      }
      createdOrder.push(created);
      expect(access.battlePlinthSpriteCache.size).toBeLessThanOrEqual(16);
    }

    expect(access.battlePlinthSpriteCache.size).toBe(16);
    // First 4 canvases (indices 0..3) must have been evicted and zeroed
    expect(createdOrder[0]!.height).toBe(0);
    for (let i = 1; i < 4; i += 1) {
      expect(createdOrder[i]!.width).toBe(0);
      expect(createdOrder[i]!.height).toBe(0);
    }
    // Latest 16 canvases (indices 4..19) remain live
    for (let i = 4; i < 20; i += 1) {
      expect(createdOrder[i]!.width).toBeGreaterThan(0);
      expect(createdOrder[i]!.height).toBeGreaterThan(0);
    }
  });

  it('degrades cleanly across isWarmup, document === null, null/throwing DOM/getContext, missing drawImage, non-finite inputs, zeroed backing canvas, contextrestored, dispose(), and entrance/faint/hit-flash frames', () => {
    activeDom = installMockDom();
    const stageRec = createPedestalRecorder();
    const access = createBoundScene(stageRec.ctx);
    const entries = buildRichBattleEntries();
    const allyFront = entries[0]!;
    const bossFront = entries[3]!;

    // 1. isWarmup = true MUST bypass cache (never populate and never blit from cache)
    access.drawBattleUnitWithPedestal(stageRec.ctx, allyFront, null, true);
    access.drawBattleUnitWithPedestal(stageRec.ctx, bossFront, null, true);
    expect(access.battlePlinthSpriteCache.size).toBe(0);
    expect(stageRec.drawImageCalls).toHaveLength(0);
    expect(stageRec.getSaveDepth()).toBe(0);

    // 2. createElement null / throw / getContext null / getContext throw -> fallback direct draw, zero leaked canvases
    for (const mode of ['null', 'throw', 'null_ctx', 'throw_ctx'] as const) {
      activeDom.createElementMode = mode;
      const before = activeDom.createdCanvases.length;
      stageRec.reset();
      expect(() => access.drawBattleUnitWithPedestal(stageRec.ctx, allyFront, null, false)).not.toThrow();
      expect(() => access.drawBattleUnitWithPedestal(stageRec.ctx, bossFront, null, false)).not.toThrow();
      expect(access.battlePlinthSpriteCache.size).toBe(0);
      expect(stageRec.drawImageCalls).toHaveLength(0);
      expect(stageRec.fillCount).toBeGreaterThan(0);
      expect(stageRec.getSaveDepth()).toBe(0);
      for (const c of activeDom.createdCanvases.slice(before)) {
        expect(c.width).toBe(0);
        expect(c.height).toBe(0);
      }
    }
    activeDom.createElementMode = 'normal';

    // 3. document === null falls back cleanly to direct draw
    const savedDoc = globalThis.document;
    Object.defineProperty(globalThis, 'document', { value: null, configurable: true, writable: true });
    try {
      stageRec.reset();
      expect(() => access.drawBattleUnitWithPedestal(stageRec.ctx, bossFront, null, false)).not.toThrow();
      expect(access.battlePlinthSpriteCache.size).toBe(0);
      expect(stageRec.drawImageCalls).toHaveLength(0);
      expect(stageRec.fillCount).toBeGreaterThan(0);
      expect(stageRec.getSaveDepth()).toBe(0);
    } finally {
      Object.defineProperty(globalThis, 'document', { value: savedDoc, configurable: true, writable: true });
    }

    // 4. Missing ctx.drawImage falls back cleanly without allocating cache canvases
    const noDrawImageRec = createPedestalRecorder({ omitDrawImage: true });
    access.stageCtx = noDrawImageRec.ctx;
    expect(() => access.drawBattleUnitWithPedestal(noDrawImageRec.ctx, allyFront, null, false)).not.toThrow();
    expect(() => access.drawBattleUnitWithPedestal(noDrawImageRec.ctx, bossFront, null, false)).not.toThrow();
    expect(access.battlePlinthSpriteCache.size).toBe(0);
    expect(noDrawImageRec.fillCount).toBeGreaterThan(0);
    expect(noDrawImageRec.getSaveDepth()).toBe(0);

    // 5. Non-finite or non-positive geometry inputs bypass cache cleanly without polluting cache
    access.stageCtx = stageRec.ctx;
    for (const badEntry of [
      { ...allyFront, pos: { x: Number.NaN, y: 300 } },
      { ...allyFront, pos: { x: 400, y: Number.POSITIVE_INFINITY } },
      { ...bossFront, size: Number.NaN },
      { ...bossFront, size: Number.POSITIVE_INFINITY },
      { ...bossFront, size: 0 },
      { ...bossFront, size: -64 },
    ]) {
      expect(() => access.drawBattleUnitWithPedestal(stageRec.ctx, badEntry, null, false)).not.toThrow();
    }
    expect(access.battlePlinthSpriteCache.size).toBe(0);
    expect(stageRec.getSaveDepth()).toBe(0);

    // 6. Zeroed backing canvas (width=0 or height=0) re-bakes instead of blitting 0x0 canvas
    access.drawBattleUnitWithPedestal(stageRec.ctx, allyFront, null, false);
    access.drawBattleUnitWithPedestal(stageRec.ctx, bossFront, null, false);
    expect(access.battlePlinthSpriteCache.size).toBe(2);
    const allyKey = `oct|${128 * 0.56}|${128 * 0.19}|1|0`;
    const bossKey = `dia|${128 * 0.62}|${128 * 0.21}|1|1`;
    const staleAllyCanvas = access.battlePlinthSpriteCache.get(allyKey)!.canvas;
    const staleBossCanvas = access.battlePlinthSpriteCache.get(bossKey)!.canvas;
    staleAllyCanvas.width = 0;
    staleBossCanvas.height = 0;

    stageRec.reset();
    access.drawBattleUnitWithPedestal(stageRec.ctx, allyFront, null, false);
    access.drawBattleUnitWithPedestal(stageRec.ctx, bossFront, null, false);
    const freshAllyCanvas = access.battlePlinthSpriteCache.get(allyKey)!.canvas;
    const freshBossCanvas = access.battlePlinthSpriteCache.get(bossKey)!.canvas;
    expect(freshAllyCanvas).not.toBe(staleAllyCanvas);
    expect(freshBossCanvas).not.toBe(staleBossCanvas);
    expect(freshAllyCanvas.width).toBeGreaterThan(0);
    expect(freshAllyCanvas.height).toBeGreaterThan(0);
    expect(freshBossCanvas.width).toBeGreaterThan(0);
    expect(freshBossCanvas.height).toBeGreaterThan(0);
    expect(staleAllyCanvas.height).toBe(0);
    expect(staleBossCanvas.width).toBe(0);
    expect(stageRec.drawImageCalls).toHaveLength(2);
    expect(stageRec.drawImageCalls[0]!.src).toBe(freshAllyCanvas);
    expect(stageRec.drawImageCalls[1]!.src).toBe(freshBossCanvas);

    // Warm cache STILL bypassed when isWarmup = true
    stageRec.reset();
    access.drawBattleUnitWithPedestal(stageRec.ctx, bossFront, null, true);
    expect(stageRec.drawImageCalls).toHaveLength(0);
    expect(stageRec.setLineDashCount).toBeGreaterThan(0);

    // 7. Scaled / faded entrance, fainted resting pose, and hit-flash frames
    const entrance: BattleEntranceSnapshotStub = {
      active: true,
      renderScene: 'battle',
      exploreZoom: 1,
      allySlideX: -28,
      allyBackSlideX: -18,
      foeSlideX: 34,
      foeBackSlideX: 22,
      unitAlpha: 0.62,
      plateAlpha: 0.4,
    };
    stageRec.reset();
    access.drawBattleUnitWithPedestal(stageRec.ctx, allyFront, entrance, false);
    expect(stageRec.drawImageCalls).toHaveLength(1);
    expect(stageRec.translates.some((t) => t.x === allyFront.pos.x - 28 && t.y === allyFront.pos.y)).toBe(true);
    expect(stageRec.getSaveDepth()).toBe(0);

    const faintedEntry: PositionedBattleUnitStub = {
      ...bossFront,
      unit: { ...bossFront.unit, hp: 0 },
    };
    stageRec.reset();
    access.drawBattleUnitWithPedestal(stageRec.ctx, faintedEntry, null, false);
    expect(stageRec.scales.some((s) => Math.abs(s.x - 0.86) < 0.02 && Math.abs(s.y - 0.68) < 0.02)).toBe(true);
    expect(stageRec.getSaveDepth()).toBe(0);

    const vfxSpy = vi.spyOn(access.vfx, 'getUnitTransformInto').mockImplementation((_id, out) => {
      out.offsetX = -6;
      out.offsetY = 3;
      out.scaleX = 1.08;
      out.scaleY = 0.94;
      out.hitFlash = 0.75;
      out.alpha = 1;
      out.isFainting = false;
      return out;
    });
    stageRec.reset();
    access.drawBattleUnitWithPedestal(stageRec.ctx, bossFront, null, false);
    expect(stageRec.scales.some((s) => Math.abs(s.x - 1.08) < 1e-4 && Math.abs(s.y - 0.94) < 1e-4)).toBe(true);
    expect(stageRec.getSaveDepth()).toBe(0);
    vfxSpy.mockRestore();

    // 8. handleDirectCanvasContextRestored() clears & zeroes cached plinth canvases and forces fresh re-bake
    access.usingDirectGameCanvas = true;
    const preRestoreCanvases = [...access.battlePlinthSpriteCache.values()].map((e) => e.canvas);
    expect(preRestoreCanvases.length).toBe(2);
    access.handleDirectCanvasContextRestored();
    expect(access.battlePlinthSpriteCache.size).toBe(0);
    for (const oldCanvas of preRestoreCanvases) {
      expect(oldCanvas.width).toBe(0);
      expect(oldCanvas.height).toBe(0);
    }

    // Re-bake after context restore via full drawStageFrame
    const vm = createPreviewViewModelSource('battle').getSnapshot();
    access.currentVm = vm;
    access.drawStageFrame(stageRec.ctx, vm, VIEWPORT.width, VIEWPORT.height);
    expect(access.battlePlinthSpriteCache.size).toBeGreaterThanOrEqual(2);
    const postRestoreCanvases = [...access.battlePlinthSpriteCache.values()].map((e) => e.canvas);
    for (const c of postRestoreCanvases) {
      expect(preRestoreCanvases).not.toContain(c);
      expect(c.width).toBeGreaterThan(0);
      expect(c.height).toBeGreaterThan(0);
    }

    // 9. dispose() clears & zeroes cached plinth canvases cleanly even when width=0 throws
    postRestoreCanvases[0]!.throwOnZeroWidth = true;
    expect(() => access.dispose()).not.toThrow();
    expect(access.battlePlinthSpriteCache.size).toBe(0);
    for (const c of postRestoreCanvases) {
      expect(c.height).toBe(0);
    }
  });

  it('[Audit-N5 & N6] guards missing ctx.setLineDash on boss diamond plinths and enforces true LRU eviction preserving canonical sprites', () => {
    activeDom = installMockDom();
    const stageRec = createPedestalRecorder();
    const access = createBoundScene(stageRec.ctx);
    const entries = buildRichBattleEntries();
    const allyFront = entries[0]!;
    const bossFront = entries[3]!;

    // [N5] Boss diamond plinth degrades cleanly when ctx lacks setLineDash (both warmup & direct fallback)
    const noDashCtx = { ...stageRec.ctx } as Record<string, unknown>;
    delete noDashCtx.setLineDash;
    expect(
      () =>
        access.drawBattleUnitWithPedestal(
          noDashCtx as unknown as CanvasRenderingContext2D,
          bossFront,
          null,
          true,
        ),
      '[N5] boss diamond plinth must guard typeof ctx.setLineDash === function',
    ).not.toThrow();

    // [N6] True LRU eviction preserves recently-hit canonical battle plinth sprites under custom-size bursts
    const canonicalEntries = [entries[0]!, entries[1]!, entries[3]!, entries[4]!];
    for (const e of canonicalEntries) {
      access.drawBattleUnitWithPedestal(stageRec.ctx, e, null, false);
    }
    expect(access.battlePlinthSpriteCache.size).toBe(4);
    const canonicalCanvases = [...access.battlePlinthSpriteCache.values()].map((entry) => entry.canvas);

    for (let i = 0; i < 14; i += 1) {
      if (i === 7) {
        for (const e of canonicalEntries) {
          access.drawBattleUnitWithPedestal(stageRec.ctx, e, null, false);
        }
      }
      access.drawBattleUnitWithPedestal(
        stageRec.ctx,
        { ...allyFront, size: 40 + i * 3 },
        null,
        false,
      );
    }
    const survivingCanvases = new Set(
      [...access.battlePlinthSpriteCache.values()].map((entry) => entry.canvas),
    );
    for (const c of canonicalCanvases) {
      expect(
        survivingCanvases.has(c),
        '[N6] true LRU eviction must preserve recently-hit canonical plinth sprites instead of FIFO eviction',
      ).toBe(true);
    }
    access.dispose();
  });

  it('enforces static redlines across ExploreScene.ts and this test suite', () => {
    const anyRe = new RegExp(':\\s*an' + 'y\\b|\\bas\\s+an' + 'y\\b|<an' + 'y>');
    const explorePath = path.resolve(__dirname, '../src/scenes/ExploreScene.ts');
    const exploreSrc = fs.readFileSync(explorePath, 'utf8');
    expect(exploreSrc).toContain('this.eliteTrialModal?.update(');

    for (const filePath of [explorePath, __filename]) {
      const src = fs.readFileSync(filePath, 'utf8');
      expect(src).not.toContain('Math.' + 'random');
      expect(src).not.toMatch(/shadowBlur\s*=/);
      expect(src).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
      expect(src).not.toContain('@ts-' + 'ignore');
      expect(src).not.toContain('@ts-' + 'expect-error');
      expect(src).not.toContain('eslint-' + 'disable');
      expect(src).not.toMatch(anyRe);
      expect(findForbiddenTerm(src)).toBeNull();
    }
  });
});
