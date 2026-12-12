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
import { BATTLE_FIXED_ANCHORS, VIEWPORT } from '../src/render/coords';
import { disposeCreatureCaches } from '../src/render/creatures';
import { PALETTE } from '../src/render/palette';
import { disposeTileCaches } from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, EnemyIntentView, TurnOrderSlotView, UiViewModel, UnitView } from '../src/ui/viewModel';

interface CanvasState {
  tx: number;
  ty: number;
  fill: string;
  stroke: string;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  miterLimit: number;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  alpha: number;
  clipCount: number;
}

interface DetailedCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: string[];
  readonly drawImageCalls: Array<{ readonly src: unknown; readonly x: number; readonly y: number }>;
  saveCount: number;
  restoreCount: number;
  strokeTextCount: number;
  fillTextCount: number;
  strokeCount: number;
  strokeRectCount: number;
  fillCount: number;
  fillRectCount: number;
  fontWriteCount: number;
  measureTextCount: number;
  nonFiniteCount: number;
  getSaveDepth(): number;
  reset(): void;
}

function fmt(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  const r = Math.round(v * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
}

function createDetailedRecorder(options?: { readonly omitDrawImage?: boolean }): DetailedCanvasRecorder {
  let saveDepth = 0;
  const st: CanvasState = {
    tx: 0,
    ty: 0,
    fill: PALETTE.inkDeep,
    stroke: PALETTE.inkDeep,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    alpha: 1,
    clipCount: 0,
  };
  const stack: CanvasState[] = [];
  let pathBuf = '';

  const rec: DetailedCanvasRecorder = {
    ctx: null as unknown as CanvasRenderingContext2D,
    ops: [],
    drawImageCalls: [],
    saveCount: 0,
    restoreCount: 0,
    strokeTextCount: 0,
    fillTextCount: 0,
    strokeCount: 0,
    strokeRectCount: 0,
    fillCount: 0,
    fillRectCount: 0,
    fontWriteCount: 0,
    measureTextCount: 0,
    nonFiniteCount: 0,
    getSaveDepth: () => saveDepth,
    reset: () => {
      rec.ops.length = 0;
      rec.drawImageCalls.length = 0;
      rec.saveCount = 0;
      rec.restoreCount = 0;
      rec.strokeTextCount = 0;
      rec.fillTextCount = 0;
      rec.strokeCount = 0;
      rec.strokeRectCount = 0;
      rec.fillCount = 0;
      rec.fillRectCount = 0;
      rec.fontWriteCount = 0;
      rec.measureTextCount = 0;
      rec.nonFiniteCount = 0;
      pathBuf = '';
    },
  };

  const check = (...nums: number[]): void => {
    for (let i = 0; i < nums.length; i += 1) {
      if (!Number.isFinite(nums[i]!)) rec.nonFiniteCount += 1;
    }
  };
  const wx = (x: number): string => fmt(x + st.tx);
  const wy = (y: number): string => fmt(y + st.ty);
  const strokeMeta = (): string =>
    `s=${st.stroke}|lw=${fmt(st.lineWidth)}|lc=${st.lineCap}|lj=${st.lineJoin}|ml=${fmt(st.miterLimit)}`;
  const textMeta = (): string => `f=${st.font}|ta=${st.textAlign}|tb=${st.textBaseline}`;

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
    setTransform: (_a: number, _b: number, _c: number, _d: number, e: number, f: number) => {
      check(e, f);
      st.tx = e;
      st.ty = f;
    },
    resetTransform: () => {
      st.tx = 0;
      st.ty = 0;
    },
    translate: (x: number, y: number) => {
      check(x, y);
      st.tx += x;
      st.ty += y;
    },
    scale: () => {},
    rotate: () => {},
    transform: () => {},
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: st.tx, f: st.ty }),
    setLineDash: () => {},
    getLineDash: () => [],
    beginPath: () => {
      pathBuf = '';
    },
    closePath: () => {
      pathBuf += 'Z;';
    },
    moveTo: (x: number, y: number) => {
      check(x, y);
      pathBuf += `M${wx(x)},${wy(y)};`;
    },
    lineTo: (x: number, y: number) => {
      check(x, y);
      pathBuf += `L${wx(x)},${wy(y)};`;
    },
    quadraticCurveTo: (cpx: number, cpy: number, x: number, y: number) => {
      check(cpx, cpy, x, y);
      pathBuf += `Q${wx(cpx)},${wy(cpy)},${wx(x)},${wy(y)};`;
    },
    bezierCurveTo: (cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) => {
      check(cp1x, cp1y, cp2x, cp2y, x, y);
      pathBuf += `C${wx(cp1x)},${wy(cp1y)},${wx(cp2x)},${wy(cp2y)},${wx(x)},${wy(y)};`;
    },
    arc: (x: number, y: number, r: number, sa: number, ea: number, ccw?: boolean) => {
      check(x, y, r, sa, ea);
      pathBuf += `A${wx(x)},${wy(y)},${fmt(r)},${fmt(sa)},${fmt(ea)},${ccw ? 1 : 0};`;
    },
    ellipse: (x: number, y: number, rx: number, ry: number, rot: number, sa: number, ea: number, ccw?: boolean) => {
      check(x, y, rx, ry, rot, sa, ea);
      pathBuf += `E${wx(x)},${wy(y)},${fmt(rx)},${fmt(ry)},${fmt(rot)},${fmt(sa)},${fmt(ea)},${ccw ? 1 : 0};`;
    },
    rect: (x: number, y: number, w: number, h: number) => {
      check(x, y, w, h);
      pathBuf += `R${wx(x)},${wy(y)},${fmt(w)},${fmt(h)};`;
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
      rec.fillRectCount += 1;
      rec.ops.push(`fillRect|fi=${st.fill}|${wx(x)},${wy(y)},${fmt(w)},${fmt(h)}`);
    },
    strokeRect: (x: number, y: number, w: number, h: number) => {
      check(x, y, w, h);
      rec.strokeRectCount += 1;
      rec.ops.push(`strokeRect|${strokeMeta()}|${wx(x)},${wy(y)},${fmt(w)},${fmt(h)}`);
    },
    fill: () => {
      rec.fillCount += 1;
      rec.ops.push(`fill|fi=${st.fill}|p=${pathBuf}`);
    },
    stroke: () => {
      rec.strokeCount += 1;
      rec.ops.push(`stroke|${strokeMeta()}|p=${pathBuf}`);
    },
    fillText: (text: string, x: number, y: number, maxWidth?: number) => {
      check(x, y);
      if (maxWidth !== undefined) check(maxWidth);
      rec.fillTextCount += 1;
      rec.ops.push(
        `fillText|fi=${st.fill}|${textMeta()}|${text}|${wx(x)},${wy(y)}${maxWidth !== undefined ? `,${fmt(maxWidth)}` : ''}`,
      );
    },
    strokeText: (text: string, x: number, y: number, maxWidth?: number) => {
      check(x, y);
      if (maxWidth !== undefined) check(maxWidth);
      rec.strokeTextCount += 1;
      rec.ops.push(
        `strokeText|${strokeMeta()}|${textMeta()}|${text}|${wx(x)},${wy(y)}${maxWidth !== undefined ? `,${fmt(maxWidth)}` : ''}`,
      );
    },
    measureText: (text: string) => {
      rec.measureTextCount += 1;
      return { width: text.length * 7.2 };
    },
    createLinearGradient: () => noopGrad,
    createRadialGradient: () => noopGrad,
  };

  if (!options?.omitDrawImage) {
    ctxObj.drawImage = (src: unknown, x = 0, y = 0) => {
      check(x, y);
      rec.drawImageCalls.push({ src, x, y });
      rec.ops.push(`drawImage|${wx(x)},${wy(y)}`);
    };
  }

  Object.defineProperties(ctxObj, {
    font: {
      get: () => st.font,
      set: (v: string) => {
        rec.fontWriteCount += 1;
        st.font = String(v);
      },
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
    textAlign: {
      get: () => st.textAlign,
      set: (v: CanvasTextAlign) => {
        st.textAlign = v;
      },
    },
    textBaseline: {
      get: () => st.textBaseline,
      set: (v: CanvasTextBaseline) => {
        st.textBaseline = v;
      },
    },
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
  public recorder: DetailedCanvasRecorder | null = null;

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
      this.recorder = createDetailedRecorder();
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

interface ScenePlateCacheAccess {
  currentVm: UiViewModel;
  stageCtx: CanvasRenderingContext2D | null;
  usingDirectGameCanvas: boolean;
  canonicalFontCtx: CanvasRenderingContext2D | null;
  canonicalFontByRaw: Map<string, string>;
  stageTextWidthCtx: CanvasRenderingContext2D | null;
  stageTextWidthCache: Map<string, Map<string, number>>;
  stageTextWidthCount: number;
  lastEncounterInitiatedBy: 'player' | 'enemy' | null;
  hasActiveFoeTrail: boolean;
  foeTrailHpByUid: Map<string, number>;
  foeTrailToneByUid: Map<string, 'corrode' | 'hit'>;
  railSpriteCache: Map<string, FakeCanvasElement>;
  turnOrderRailCanvas: FakeCanvasElement | null;
  turnOrderRailCtx: CanvasRenderingContext2D | null;
  turnOrderRailKey: string;
  turnOrderRailDrawX: number;
  turnOrderRailDrawY: number;
  enemyStatusPlateCanvas: FakeCanvasElement | null;
  enemyStatusPlateCtx: CanvasRenderingContext2D | null;
  enemyStatusPlateKey: string;
  enemyStatusPlateDrawX: number;
  enemyStatusPlateDrawY: number;
  drawStageFrame(ctx: CanvasRenderingContext2D, vm: UiViewModel, w: number, h: number): void;
  drawFixedTurnOrderRail(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    primaryFoe: UnitView | null,
    isWarmup?: boolean,
  ): void;
  drawEnemyStatusPlate(
    ctx: CanvasRenderingContext2D,
    foe: UnitView,
    intent: EnemyIntentView | null,
    enrageStacks: number,
    effectiveHostility: number,
    isSelectedTarget: boolean,
    baseFloorHostility?: number,
    isWarmup?: boolean,
  ): void;
  setCtxFont(ctx: CanvasRenderingContext2D, font: string): void;
  handleDirectCanvasContextRestored(): void;
  dispose(): void;
}

function buildRichBattleVm(): UiViewModel {
  const baseVm = createPreviewViewModelSource('battle').getSnapshot();
  const baseBattle = baseVm.battle!;
  const richFoe0: UnitView = {
    ...baseBattle.foes[0]!,
    hp: 64,
    maxHp: 100,
    shield: 18,
    weakness: 2,
    statuses: [
      { id: 'corrode', shortLabel: '蚀', stacks: 2, duration: 2, tone: 'corrode' },
      { id: 'seal', shortLabel: '印', stacks: 3, duration: 2, tone: 'seal' },
      { id: 'vulnerable', shortLabel: '易伤', stacks: 1, duration: 2, tone: 'debuff' },
    ],
    clanTelemetry: {
      corrodeStacks: 2,
      corrodeDefShred: 4,
      corrodeEotDamage: 24,
      sealStacks: 0,
      sealSlow: 0,
      echoStacks: 0,
      pendingEcho: 0,
      emberStacks: 1,
      emberBonusPct: 8,
    },
  };
  const fourSlots: readonly TurnOrderSlotView[] = [
    {
      instanceId: 'a0',
      speciesId: 'echo_eave',
      name: '檐鸣兽',
      side: 'ally',
      clan: 'echo',
      element: 'metal',
      isCurrent: true,
      spd: 16,
    },
    {
      instanceId: 'f0',
      speciesId: 'corrode_moss',
      name: '苔蚀兽',
      side: 'foe',
      clan: 'corrode',
      element: 'wood',
      isCurrent: false,
      spd: 14,
      sealSlow: 2,
    },
    {
      instanceId: 'f1',
      speciesId: 'ember_candle',
      name: '烛烬兽',
      side: 'foe',
      clan: 'ember',
      element: 'fire',
      isCurrent: false,
      spd: 12,
    },
    {
      instanceId: 'f2',
      speciesId: 'seal_stele',
      name: '碑印兽',
      side: 'foe',
      clan: 'seal',
      element: 'earth',
      isCurrent: false,
      spd: 10,
    },
  ];
  return {
    ...baseVm,
    battle: {
      ...baseBattle,
      foes: [richFoe0, ...baseBattle.foes.slice(1)],
      turnOrder: fourSlots,
    },
  };
}

let activeDom: InstalledMockDom | null = null;
const scenes: ExploreScene[] = [];

function createBoundScene(stageCtx: CanvasRenderingContext2D): ScenePlateCacheAccess {
  phaserMockState.nextStageCtx = stageCtx;
  const scene = new ExploreScene({});
  scenes.push(scene);
  const access = scene as unknown as ScenePlateCacheAccess;
  access.stageCtx = stageCtx;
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

describe('ExploreScene battle stage composite offscreen plate & turn-order rail caches', () => {
  it('cuts steady-frame strokeText/fillText/stroke/fill/save/restore/fontWrites to 0 and blits 1 drawImage per panel', () => {
    activeDom = installMockDom();
    const stageRec = createDetailedRecorder();
    const access = createBoundScene(stageRec.ctx);
    const vm = buildRichBattleVm();
    const battle = vm.battle!;
    const foe = battle.foes[0]!;
    const intent = battle.enemyIntents?.[0] ?? null;

    // Frame 1: turn rail populates railSpriteCache directly; plate bakes on first call
    access.drawFixedTurnOrderRail(stageRec.ctx, battle, foe, false);
    const railColdStrokeText = stageRec.strokeTextCount;
    const railColdFillText = stageRec.fillTextCount;
    const railColdStroke = stageRec.strokeCount;
    const railColdFill = stageRec.fillCount;
    expect(railColdStrokeText).toBeGreaterThanOrEqual(6);
    expect(railColdFillText).toBeGreaterThanOrEqual(13);
    expect(railColdStroke).toBeGreaterThanOrEqual(9);
    expect(railColdFill).toBeGreaterThanOrEqual(9);

    // Frame 2: turn rail bakes offscreen composite canvas and blits once
    stageRec.reset();
    access.drawFixedTurnOrderRail(stageRec.ctx, battle, foe, false);
    expect(access.turnOrderRailCanvas).not.toBeNull();
    expect(stageRec.drawImageCalls).toHaveLength(1);
    expect(stageRec.drawImageCalls[0]!.src).toBe(access.turnOrderRailCanvas);
    expect(stageRec.strokeTextCount).toBe(0);
    expect(stageRec.fillTextCount).toBe(0);

    // Frame 3 (warm hit): 0 offscreen bakes, 0 text/path/save/restore/font ops on stageCtx, 1 drawImage
    const railBakeRec = access.turnOrderRailCanvas!.recorder!;
    railBakeRec.reset();
    stageRec.reset();
    access.drawFixedTurnOrderRail(stageRec.ctx, battle, foe, false);
    expect(railBakeRec.ops).toHaveLength(0);
    expect(stageRec.drawImageCalls).toHaveLength(1);
    expect(stageRec.strokeTextCount).toBe(0);
    expect(stageRec.fillTextCount).toBe(0);
    expect(stageRec.strokeCount).toBe(0);
    expect(stageRec.strokeRectCount).toBe(0);
    expect(stageRec.fillCount).toBe(0);
    expect(stageRec.fillRectCount).toBe(0);
    expect(stageRec.saveCount).toBe(0);
    expect(stageRec.restoreCount).toBe(0);
    expect(stageRec.fontWriteCount).toBe(0);
    expect(stageRec.measureTextCount).toBe(0);
    expect(stageRec.getSaveDepth()).toBe(0);

    // Enemy status plate: Frame 1 bakes offscreen & blits; Frame 2 warm hit does 0 bake ops + 1 drawImage
    stageRec.reset();
    access.drawEnemyStatusPlate(stageRec.ctx, foe, intent, 1, 14, true, 4, false);
    expect(access.enemyStatusPlateCanvas).not.toBeNull();
    expect(stageRec.drawImageCalls).toHaveLength(1);
    expect(stageRec.drawImageCalls[0]!.src).toBe(access.enemyStatusPlateCanvas);

    const plateBakeRec = access.enemyStatusPlateCanvas!.recorder!;
    expect(plateBakeRec.strokeTextCount).toBeGreaterThanOrEqual(8);
    expect(plateBakeRec.fillTextCount).toBeGreaterThanOrEqual(9);
    // drawHaloTextInPlace reduces saveCount on plate bake to <= 8 (outer + 2 emblems + 2 bar clips + 2 status glyphs)
    expect(plateBakeRec.saveCount).toBeLessThanOrEqual(8);

    plateBakeRec.reset();
    stageRec.reset();
    access.drawEnemyStatusPlate(stageRec.ctx, foe, intent, 1, 14, true, 4, false);
    expect(plateBakeRec.ops).toHaveLength(0);
    expect(stageRec.drawImageCalls).toHaveLength(1);
    expect(stageRec.strokeTextCount).toBe(0);
    expect(stageRec.fillTextCount).toBe(0);
    expect(stageRec.strokeCount).toBe(0);
    expect(stageRec.strokeRectCount).toBe(0);
    expect(stageRec.fillCount).toBe(0);
    expect(stageRec.fillRectCount).toBe(0);
    expect(stageRec.saveCount).toBe(0);
    expect(stageRec.restoreCount).toBe(0);
    expect(stageRec.fontWriteCount).toBe(0);
    expect(stageRec.measureTextCount).toBe(0);
    expect(stageRec.getSaveDepth()).toBe(0);
  });

  it('invalidates turnOrderRailCanvas and enemyStatusPlateCanvas on EVERY visual input mutation', () => {
    activeDom = installMockDom();
    const stageRec = createDetailedRecorder();
    const access = createBoundScene(stageRec.ctx);
    const vm = buildRichBattleVm();
    const baseBattle = vm.battle!;
    const baseFoe = baseBattle.foes[0]!;
    const baseIntent = baseBattle.enemyIntents?.[0] ?? null;

    // Warm rail badges + composite canvas
    access.drawFixedTurnOrderRail(stageRec.ctx, baseBattle, baseFoe, false);
    access.drawFixedTurnOrderRail(stageRec.ctx, baseBattle, baseFoe, false);
    const railBakeRec = access.turnOrderRailCanvas!.recorder!;

    const expectRailRebakes = (label: string, mutBattle: BattleView, mutFoe: UnitView | null): void => {
      const prevKey = access.turnOrderRailKey;
      railBakeRec.reset();
      access.drawFixedTurnOrderRail(stageRec.ctx, mutBattle, mutFoe, false);
      expect(access.turnOrderRailKey, `rail key must change on ${label}`).not.toBe(prevKey);
      expect(railBakeRec.ops.length, `rail canvas must re-bake on ${label}`).toBeGreaterThan(0);
    };

    expectRailRebakes('turn advance', { ...baseBattle, turn: baseBattle.turn + 1 }, baseFoe);
    expectRailRebakes('enrageStacks change', { ...baseBattle, enemyEnrageStacks: 2 }, baseFoe);
    expectRailRebakes('isBoss toggle', { ...baseBattle, isBoss: true }, baseFoe);
    access.lastEncounterInitiatedBy = 'enemy';
    expectRailRebakes('lastEncounterInitiatedBy change', baseBattle, baseFoe);
    access.lastEncounterInitiatedBy = null;
    expectRailRebakes(
      'slot SPD change',
      {
        ...baseBattle,
        turnOrder: baseBattle.turnOrder!.map((s, idx) => (idx === 0 ? { ...s, spd: 22 } : s)),
      },
      baseFoe,
    );
    expectRailRebakes(
      'slot sealSlow toggle',
      {
        ...baseBattle,
        turnOrder: baseBattle.turnOrder!.map((s, idx) => (idx === 1 ? { ...s, sealSlow: 0 } : s)),
      },
      baseFoe,
    );
    expectRailRebakes(
      'slot isCurrent change',
      {
        ...baseBattle,
        turnOrder: baseBattle.turnOrder!.map((s, idx) => ({ ...s, isCurrent: idx === 1 })),
      },
      baseFoe,
    );
    const deferredBattle: BattleView = {
      ...baseBattle,
      bossStage: {
        archetypeId: 'f5_warden_brazier',
        bossName: '炉烬兽',
        bossTitle: '镇渊古炉',
        clan: 'ember',
        element: 'metal',
        hp: 120,
        maxHp: 200,
        shield: 0,
        phase: 1,
        maxPhases: 3,
        phaseTitle: '古炉初燃',
        phaseThresholdsBp: [6500, 3000],
        weakness: 0,
        enrageStacks: 0,
        effectiveHostility: 20,
        statuses: [],
        charge: {
          ultimateId: 'brazier_cataclysm',
          ultimateName: '熔炉绝焰',
          element: 'fire',
          remainingTurns: 2,
          interruptLabel: '水行打断',
          targetSummary: '全体',
        },
        intentSummary: null,
      },
      turnOrder: baseBattle.turnOrder!.map((s, idx) =>
        idx === 1 ? { ...s, isBossUltimateDeferred: true } : s,
      ),
    };
    expectRailRebakes('isBossUltimateDeferred + charge remainingTurns=2', deferredBattle, baseFoe);
    expectRailRebakes(
      'boss charge remainingTurns 2 -> 1',
      {
        ...deferredBattle,
        bossStage: {
          ...deferredBattle.bossStage!,
          charge: { ...deferredBattle.bossStage!.charge!, remainingTurns: 1 },
        },
      },
      baseFoe,
    );

    // Warm enemy status plate composite canvas
    access.drawEnemyStatusPlate(stageRec.ctx, baseFoe, baseIntent, 0, 12, false, 0, false);
    const plateBakeRec = access.enemyStatusPlateCanvas!.recorder!;

    const expectPlateRebakes = (
      label: string,
      foeArg: UnitView,
      intentArg: EnemyIntentView | null,
      enrageArg: number,
      hostilityArg: number,
      selectedArg: boolean,
      floorHostilityArg: number,
    ): void => {
      const prevKey = access.enemyStatusPlateKey;
      plateBakeRec.reset();
      access.drawEnemyStatusPlate(
        stageRec.ctx,
        foeArg,
        intentArg,
        enrageArg,
        hostilityArg,
        selectedArg,
        floorHostilityArg,
        false,
      );
      expect(access.enemyStatusPlateKey, `plate key must change on ${label}`).not.toBe(prevKey);
      expect(plateBakeRec.ops.length, `plate canvas must re-bake on ${label}`).toBeGreaterThan(0);
    };

    expectPlateRebakes('isSelectedTarget toggle', baseFoe, baseIntent, 0, 12, true, 0);
    expectPlateRebakes('HP change', { ...baseFoe, hp: 48 }, baseIntent, 0, 12, true, 0);
    expectPlateRebakes('shield change', { ...baseFoe, hp: 48, shield: 0 }, baseIntent, 0, 12, true, 0);
    expectPlateRebakes('weakness change', { ...baseFoe, hp: 48, shield: 0, weakness: 4 }, baseIntent, 0, 12, true, 0);
    expectPlateRebakes(
      'status chips change',
      { ...baseFoe, hp: 48, shield: 0, weakness: 4, statuses: [{ id: 'ember', shortLabel: '烬', stacks: 2, duration: 2, tone: 'ember' }] },
      baseIntent,
      0,
      12,
      true,
      0,
    );
    expectPlateRebakes(
      'corrodeEotDamage change',
      {
        ...baseFoe,
        hp: 48,
        shield: 0,
        weakness: 4,
        clanTelemetry: { ...baseFoe.clanTelemetry!, corrodeEotDamage: 0 },
      },
      baseIntent,
      0,
      12,
      true,
      0,
    );
    expectPlateRebakes('enrageStacks change', baseFoe, baseIntent, 2, 12, true, 0);
    expectPlateRebakes('effectiveHostility change', baseFoe, baseIntent, 2, 24, true, 0);
    expectPlateRebakes('baseFloorHostility change', baseFoe, baseIntent, 2, 24, true, 10);
    expectPlateRebakes(
      'intent change (shield)',
      baseFoe,
      {
        actorUid: baseFoe.instanceId,
        skillName: '甲壳守御',
        targetRow: 'front',
        estimatedDamage: 0,
        kind: 'shield',
        label: '叠盾',
      },
      2,
      24,
      true,
      10,
    );
    expectPlateRebakes('intent -> null (plateH 90 -> 74)', baseFoe, null, 2, 24, true, 10);
    expect(access.enemyStatusPlateCanvas!.height).toBe(74 + 8);
    expectPlateRebakes('dead foe (hp=0 -> 已退场, plateH 74 -> 90)', { ...baseFoe, hp: 0 }, null, 0, 24, false, 10);
    expect(access.enemyStatusPlateCanvas!.height).toBe(90 + 8);

    // Trail HP & tone changes (settled manual seed vs active animation bypass)
    access.hasActiveFoeTrail = false;
    access.foeTrailHpByUid.set(baseFoe.instanceId, 92);
    access.foeTrailToneByUid.set(baseFoe.instanceId, 'hit');
    expectPlateRebakes('foeTrailHpByUid change', baseFoe, baseIntent, 0, 12, false, 0);
    access.foeTrailToneByUid.set(baseFoe.instanceId, 'corrode');
    expectPlateRebakes('foeTrailToneByUid change', baseFoe, baseIntent, 0, 12, false, 0);

    // While hasActiveFoeTrail is true with active trail delta, bypasses offscreen bake (draws directly to stageCtx)
    access.hasActiveFoeTrail = true;
    access.foeTrailHpByUid.set(baseFoe.instanceId, 88);
    plateBakeRec.reset();
    stageRec.reset();
    access.drawEnemyStatusPlate(stageRec.ctx, baseFoe, baseIntent, 0, 12, false, 0, false);
    expect(plateBakeRec.ops).toHaveLength(0);
    expect(stageRec.drawImageCalls).toHaveLength(0);
    expect(stageRec.strokeTextCount).toBeGreaterThan(0);
  });

  it('never thrashes canonicalFontCtx or stageTextWidthCtx across offscreen bakes', () => {
    activeDom = installMockDom();
    const stageRec = createDetailedRecorder();
    const access = createBoundScene(stageRec.ctx);
    const vm = buildRichBattleVm();
    const battle = vm.battle!;
    const foe = battle.foes[0]!;
    const intent = battle.enemyIntents?.[0] ?? null;

    // Seed stageCtx font & text-width caches before baking
    access.setCtxFont(stageRec.ctx, '600 12px "JetBrains Mono", monospace');
    access.drawFixedTurnOrderRail(stageRec.ctx, battle, foe, false);
    expect(access.canonicalFontCtx).toBe(stageRec.ctx);
    expect(access.stageTextWidthCtx).toBe(stageRec.ctx);
    const fontEntriesBefore = access.canonicalFontByRaw.size;
    const widthCountBefore = access.stageTextWidthCount;
    expect(fontEntriesBefore).toBeGreaterThan(0);
    expect(widthCountBefore).toBeGreaterThan(0);

    // Bake BOTH offscreen composite canvases
    access.drawFixedTurnOrderRail(stageRec.ctx, battle, foe, false);
    access.drawEnemyStatusPlate(stageRec.ctx, foe, intent, 1, 18, true, 6, false);

    // Neither context reference nor existing cached entries may be cleared or switched to offscreen cacheCtx
    expect(access.canonicalFontCtx).toBe(stageRec.ctx);
    expect(access.stageTextWidthCtx).toBe(stageRec.ctx);
    expect(access.canonicalFontByRaw.size).toBeGreaterThanOrEqual(fontEntriesBefore);
    expect(access.stageTextWidthCount).toBeGreaterThanOrEqual(widthCountBefore);
  });

  it('preserves 100% Canvas2D command-stream parity between offscreen-baked cache and direct fallback path with tight padded integer bounds', () => {
    activeDom = installMockDom();
    const stageRec = createDetailedRecorder();
    const directRec = createDetailedRecorder();
    const access = createBoundScene(stageRec.ctx);
    const vm = buildRichBattleVm();
    const battle = vm.battle!;
    const foe = battle.foes[0]!;
    const intent = battle.enemyIntents?.[0] ?? null;

    // Warm railSpriteCache via stageRec frame 1
    access.drawFixedTurnOrderRail(stageRec.ctx, battle, foe, false);
    // Bake offscreen rail on frame 2
    stageRec.reset();
    access.drawFixedTurnOrderRail(stageRec.ctx, battle, foe, false);
    const railCanvas = access.turnOrderRailCanvas!;
    expect(railCanvas).not.toBeNull();
    expect(Number.isInteger(access.turnOrderRailDrawX)).toBe(true);
    expect(Number.isInteger(access.turnOrderRailDrawY)).toBe(true);
    expect(access.turnOrderRailDrawY).toBe(Math.round(BATTLE_FIXED_ANCHORS.turnOrderRail.y - 19) - 4);
    expect(railCanvas.height).toBe(38 + 8);
    expect(stageRec.drawImageCalls[0]).toEqual({
      src: railCanvas,
      x: access.turnOrderRailDrawX,
      y: access.turnOrderRailDrawY,
    });

    // Compare translated offscreen ops (+drawX, +drawY) against direct draw on foreign ctx (stageCtx !== directRec.ctx)
    // Re-translate by reading raw offscreen ops offset back to stage space:
    // Note: cacheCtx.translate(-drawX, -drawY) means op coordinates are shifted by (-drawX, -drawY).
    // Capture fresh bake with pre-offset (+drawX, +drawY) so world coords match stage space 1:1.
    access.turnOrderRailKey = '';
    const railBakeRec = railCanvas.recorder!;
    railBakeRec.reset();
    railBakeRec.ctx.save();
    railBakeRec.ctx.translate(access.turnOrderRailDrawX, access.turnOrderRailDrawY);
    access.drawFixedTurnOrderRail(stageRec.ctx, battle, foe, false);
    railBakeRec.ctx.restore();

    directRec.reset();
    access.drawFixedTurnOrderRail(directRec.ctx, battle, foe, false);
    expect(railBakeRec.ops).toEqual(directRec.ops);
    expect(railBakeRec.nonFiniteCount).toBe(0);

    // Same 1:1 parity check for drawEnemyStatusPlate
    access.drawEnemyStatusPlate(stageRec.ctx, foe, intent, 1, 18, true, 6, false);
    const plateCanvas = access.enemyStatusPlateCanvas!;
    expect(plateCanvas).not.toBeNull();
    const expectedPlateX = Math.round(BATTLE_FIXED_ANCHORS.foePrimaryPlate.cx - BATTLE_FIXED_ANCHORS.foePrimaryPlate.width * 0.5);
    expect(access.enemyStatusPlateDrawX).toBe(expectedPlateX - 4);
    expect(access.enemyStatusPlateDrawY).toBe(BATTLE_FIXED_ANCHORS.foePrimaryPlate.y - 4);
    expect(plateCanvas.width).toBe(BATTLE_FIXED_ANCHORS.foePrimaryPlate.width + 8);
    expect(plateCanvas.height).toBe(BATTLE_FIXED_ANCHORS.foePrimaryPlate.height + 8);

    access.enemyStatusPlateKey = '';
    const plateBakeRec = plateCanvas.recorder!;
    plateBakeRec.reset();
    plateBakeRec.ctx.save();
    plateBakeRec.ctx.translate(access.enemyStatusPlateDrawX, access.enemyStatusPlateDrawY);
    access.drawEnemyStatusPlate(stageRec.ctx, foe, intent, 1, 18, true, 6, false);
    plateBakeRec.ctx.restore();

    directRec.reset();
    access.drawEnemyStatusPlate(directRec.ctx, foe, intent, 1, 18, true, 6, false);
    expect(plateBakeRec.ops).toEqual(directRec.ops);
    expect(plateBakeRec.nonFiniteCount).toBe(0);
  });

  it('degrades safely across null/throwing DOM/getContext, missing drawImage, isWarmup bypass, contextrestored, and dispose()', () => {
    activeDom = installMockDom();
    const stageRec = createDetailedRecorder();
    const access = createBoundScene(stageRec.ctx);
    const vm = buildRichBattleVm();
    const battle = vm.battle!;
    const foe = battle.foes[0]!;
    const intent = battle.enemyIntents?.[0] ?? null;

    // 1. isWarmup = true MUST bypass and NEVER populate or pollute caches
    access.drawFixedTurnOrderRail(stageRec.ctx, battle, foe, true);
    access.drawEnemyStatusPlate(stageRec.ctx, foe, intent, 0, 12, true, 4, true);
    expect(access.turnOrderRailCanvas).toBeNull();
    expect(access.turnOrderRailKey).toBe('');
    expect(access.enemyStatusPlateCanvas).toBeNull();
    expect(access.enemyStatusPlateKey).toBe('');

    // Warm rail badges once so composite path is exercised for failure injection
    access.drawFixedTurnOrderRail(stageRec.ctx, battle, foe, false);
    expect(access.railSpriteCache.size).toBe(4);

    // 2. createElement returns null / throws / getContext returns null / getContext throws -> fallback direct draw, zero leaked canvases
    for (const mode of ['null', 'throw', 'null_ctx', 'throw_ctx'] as const) {
      activeDom.createElementMode = mode;
      const beforeCount = activeDom.createdCanvases.length;
      stageRec.reset();
      expect(() => access.drawFixedTurnOrderRail(stageRec.ctx, battle, foe, false)).not.toThrow();
      expect(() => access.drawEnemyStatusPlate(stageRec.ctx, foe, intent, 0, 12, true, 4, false)).not.toThrow();
      expect(access.turnOrderRailCanvas).toBeNull();
      expect(access.enemyStatusPlateCanvas).toBeNull();
      expect(stageRec.strokeTextCount).toBeGreaterThan(0);
      expect(stageRec.getSaveDepth()).toBe(0);
      for (const c of activeDom.createdCanvases.slice(beforeCount)) {
        expect(c.width).toBe(0);
        expect(c.height).toBe(0);
      }
    }
    activeDom.createElementMode = 'normal';

    // 3. document === null degrades cleanly to direct draw
    const savedDoc = globalThis.document;
    Object.defineProperty(globalThis, 'document', { value: null, configurable: true, writable: true });
    try {
      stageRec.reset();
      expect(() => access.drawFixedTurnOrderRail(stageRec.ctx, battle, foe, false)).not.toThrow();
      expect(() => access.drawEnemyStatusPlate(stageRec.ctx, foe, intent, 0, 12, true, 4, false)).not.toThrow();
      expect(access.turnOrderRailCanvas).toBeNull();
      expect(access.enemyStatusPlateCanvas).toBeNull();
      expect(stageRec.strokeTextCount).toBeGreaterThan(0);
    } finally {
      Object.defineProperty(globalThis, 'document', { value: savedDoc, configurable: true, writable: true });
    }

    // 4. Missing ctx.drawImage degrades cleanly to direct draw without allocating cache canvases
    const noDrawImageRec = createDetailedRecorder({ omitDrawImage: true });
    access.stageCtx = noDrawImageRec.ctx;
    expect(() => access.drawFixedTurnOrderRail(noDrawImageRec.ctx, battle, foe, false)).not.toThrow();
    expect(() => access.drawEnemyStatusPlate(noDrawImageRec.ctx, foe, intent, 0, 12, true, 4, false)).not.toThrow();
    expect(access.turnOrderRailCanvas).toBeNull();
    expect(access.enemyStatusPlateCanvas).toBeNull();
    expect(noDrawImageRec.strokeTextCount).toBeGreaterThan(0);

    // 5. handleDirectCanvasContextRestored() zeroes & clears both canvases and forces fresh re-bake
    access.stageCtx = stageRec.ctx;
    access.usingDirectGameCanvas = true;
    access.drawFixedTurnOrderRail(stageRec.ctx, battle, foe, false);
    access.drawEnemyStatusPlate(stageRec.ctx, foe, intent, 0, 12, true, 4, false);
    const oldRail = access.turnOrderRailCanvas!;
    const oldPlate = access.enemyStatusPlateCanvas!;
    expect(oldRail.width).toBeGreaterThan(0);
    expect(oldPlate.width).toBeGreaterThan(0);

    access.handleDirectCanvasContextRestored();
    expect(oldRail.width).toBe(0);
    expect(oldRail.height).toBe(0);
    expect(oldPlate.width).toBe(0);
    expect(oldPlate.height).toBe(0);
    expect(access.turnOrderRailCanvas).toBeNull();
    expect(access.turnOrderRailKey).toBe('');
    expect(access.enemyStatusPlateCanvas).toBeNull();
    expect(access.enemyStatusPlateKey).toBe('');

    // Re-bake fresh canvases after context restore (frame 1 warms badges, frame 2 bakes rail)
    access.currentVm = vm;
    access.drawStageFrame(stageRec.ctx, vm, VIEWPORT.width, VIEWPORT.height);
    access.drawStageFrame(stageRec.ctx, vm, VIEWPORT.width, VIEWPORT.height);
    const freshRail = access.turnOrderRailCanvas!;
    const freshPlate = access.enemyStatusPlateCanvas!;
    expect(freshRail).not.toBeNull();
    expect(freshRail).not.toBe(oldRail);
    expect(freshPlate).not.toBeNull();
    expect(freshPlate).not.toBe(oldPlate);

    // 6. dispose() zeroes & releases both canvases cleanly even when width=0 proxy throws
    freshRail.throwOnZeroWidth = true;
    freshPlate.throwOnZeroWidth = true;
    expect(() => access.dispose()).not.toThrow();
    expect(freshRail.height).toBe(0);
    expect(freshPlate.height).toBe(0);
    expect(access.turnOrderRailCanvas).toBeNull();
    expect(access.turnOrderRailKey).toBe('');
    expect(access.enemyStatusPlateCanvas).toBeNull();
    expect(access.enemyStatusPlateKey).toBe('');
  });

  it('[Audit-K1 & K3] survives undefined foe.name / slot.speciesId without TypeError and re-bakes when cached plate/rail canvas backing dims are zeroed', () => {
    activeDom = installMockDom();
    const stageRec = createDetailedRecorder();
    const access = createBoundScene(stageRec.ctx);
    const vm = buildRichBattleVm();
    const battle = vm.battle!;
    const baseFoe = battle.foes[0]!;
    const intent = battle.enemyIntents?.[0] ?? null;

    // [K1 + L1] Malformed foe.name = undefined must NOT throw AND must paint identical safeFoeName ("◎ ") matching key coercion
    const malformedFoe = {
      ...baseFoe,
      name: undefined as unknown as string,
    };
    expect(
      () => access.drawEnemyStatusPlate(stageRec.ctx, malformedFoe, intent, 0, 12, true, 4, false),
      '[K1] undefined foe.name must not throw TypeError on enemy plate cache key',
    ).not.toThrow();
    const malformedPlateOps = access.enemyStatusPlateCanvas?.recorder?.ops ?? [];
    expect(
      malformedPlateOps.some((op) => op.includes('undefined')),
      '[L1] malformed foe.name=undefined must coerce to "" in paintEnemyStatusPlateContents matching plateCacheKey',
    ).toBe(false);

    // [K1] Malformed slot.speciesId = undefined across Frames 1 & 2 (Frame 1 populates badge, Frame 2 hits key builder)
    const malformedBattle = {
      ...battle,
      turnOrder: (battle.turnOrder ?? []).map((slot, idx) =>
        idx === 0 ? { ...slot, speciesId: undefined as unknown as string } : slot,
      ),
    };
    expect(
      () => access.drawFixedTurnOrderRail(stageRec.ctx, malformedBattle, baseFoe, false),
      '[K1] Frame 1 with undefined slot.speciesId must not throw',
    ).not.toThrow();
    expect(
      () => access.drawFixedTurnOrderRail(stageRec.ctx, malformedBattle, baseFoe, false),
      '[K1] Frame 2 with undefined slot.speciesId must not throw TypeError on rail cache key',
    ).not.toThrow();
    expect(access.turnOrderRailCanvas).not.toBeNull();

    // [L1] Non-string slot.speciesId (e.g. 123) must render identical creature genome in cached badge & direct fallback
    const numericSpeciesBattle = {
      ...battle,
      turnOrder: (battle.turnOrder ?? []).map((slot, idx) =>
        idx === 0 ? { ...slot, speciesId: 123 as unknown as string } : slot,
      ),
    };
    const stringSpeciesBattle = {
      ...battle,
      turnOrder: (battle.turnOrder ?? []).map((slot, idx) =>
        idx === 0 ? { ...slot, speciesId: '123' } : slot,
      ),
    };
    const fallbackNumRec = createDetailedRecorder();
    const fallbackStrRec = createDetailedRecorder();
    access.drawFixedTurnOrderRail(fallbackNumRec.ctx, numericSpeciesBattle, baseFoe, true);
    access.drawFixedTurnOrderRail(fallbackStrRec.ctx, stringSpeciesBattle, baseFoe, true);
    expect(
      fallbackNumRec.ops,
      '[L1] direct/warmup fallback with numeric speciesId=123 must match coerced "123" genome used by railSpriteCache',
    ).toEqual(fallbackStrRec.ops);

    // [K3] Zeroed backing store on cached canvases must NOT fast-path drawImage(0x0 canvas); must re-bake to valid >0 dims
    access.drawFixedTurnOrderRail(stageRec.ctx, battle, baseFoe, false);
    access.drawFixedTurnOrderRail(stageRec.ctx, battle, baseFoe, false);
    access.drawEnemyStatusPlate(stageRec.ctx, baseFoe, intent, 0, 12, true, 4, false);
    const cachedRail = access.turnOrderRailCanvas!;
    const cachedPlate = access.enemyStatusPlateCanvas!;
    expect(cachedRail.width).toBeGreaterThan(0);
    expect(cachedPlate.height).toBeGreaterThan(0);

    // Externally zero backing store while leaving cache keys intact
    cachedRail.width = 0;
    cachedPlate.height = 0;

    access.drawFixedTurnOrderRail(stageRec.ctx, battle, baseFoe, false);
    access.drawEnemyStatusPlate(stageRec.ctx, baseFoe, intent, 0, 12, true, 4, false);
    expect(
      access.turnOrderRailCanvas?.width ?? 0,
      '[K3] zeroed turnOrderRailCanvas must re-bake instead of blitting 0-width canvas',
    ).toBeGreaterThan(0);
    expect(
      access.enemyStatusPlateCanvas?.height ?? 0,
      '[K3] zeroed enemyStatusPlateCanvas must re-bake instead of blitting 0-height canvas',
    ).toBeGreaterThan(0);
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
