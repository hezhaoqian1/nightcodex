import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const recordedViewportCalls: Array<{
  readonly width: number;
  readonly height: number;
  readonly options: { readonly skipPlayerToken?: boolean } | undefined;
}> = [];
let recordedPlayerTokenCalls = 0;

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

vi.mock('../src/render/tiles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/tiles')>();
  return {
    ...actual,
    drawDungeonViewport: vi.fn(
      (...args: Parameters<typeof actual.drawDungeonViewport>) => {
        recordedViewportCalls.push({
          width: args[2],
          height: args[3],
          options: args[5],
        });
        if (args[5]?.skipPlayerToken !== true) {
          recordedPlayerTokenCalls += 1;
        }
        return actual.drawDungeonViewport(...args);
      },
    ),
    drawPlayerToken: vi.fn((...args: Parameters<typeof actual.drawPlayerToken>) => {
      recordedPlayerTokenCalls += 1;
      return actual.drawPlayerToken(...args);
    }),
    disposeTileCaches: vi.fn((...args: Parameters<typeof actual.disposeTileCaches>) =>
      actual.disposeTileCaches(...args),
    ),
  };
});

vi.mock('../src/render/creatures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/creatures')>();
  return {
    ...actual,
    disposeCreatureCaches: vi.fn((...args: Parameters<typeof actual.disposeCreatureCaches>) =>
      actual.disposeCreatureCaches(...args),
    ),
  };
});

vi.mock('../src/render/emblems', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/render/emblems')>();
  return {
    ...actual,
    disposeEmblemCaches: vi.fn((...args: Parameters<typeof actual.disposeEmblemCaches>) =>
      actual.disposeEmblemCaches(...args),
    ),
  };
});

import {
  getFloorBattleAtmospherePalette,
} from '../src/render/battleStageAtmosphere';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import * as paletteModule from '../src/render/palette';
import { PALETTE, withAlpha } from '../src/render/palette';
import { disposeCreatureCaches } from '../src/render/creatures';
import { disposeEmblemCaches } from '../src/render/emblems';
import { disposeTileCaches } from '../src/render/tiles';
import { ExploreScene } from '../src/scenes/ExploreScene';
import type { NearbyRoamerScoutView } from '../src/scenes/sceneHelpers';
import {
  createRun,
  type DungeonFloor,
  type EncounterTier,
  type Point,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Recording Canvas2D Harness (supports missing ellipse & throwing setLineDash)
// =============================================================================

interface RecordedFill {
  readonly fillStyle: string;
  readonly globalAlpha: number;
  readonly ellipse: { readonly cx: number; readonly cy: number; readonly rx: number; readonly ry: number } | null;
  readonly arc: { readonly cx: number; readonly cy: number; readonly r: number } | null;
}

interface RecordedStroke {
  readonly strokeStyle: string;
  readonly lineWidth: number;
  readonly globalAlpha: number;
  readonly lineDash: readonly number[];
  readonly ellipse: {
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly start: number;
    readonly end: number;
  } | null;
  readonly arc: { readonly cx: number; readonly cy: number; readonly r: number } | null;
  readonly pathPoints: ReadonlyArray<{ readonly x: number; readonly y: number }>;
}

interface RecordedGradient {
  readonly kind: 'linear' | 'radial';
  readonly args: readonly number[];
  readonly stops: Array<{ readonly offset: number; readonly color: string }>;
}

interface CanvasRecorderOptions {
  readonly omitEllipse?: boolean;
  readonly omitSetLineDash?: boolean;
  readonly omitDrawImage?: boolean;
  readonly omitClearRect?: boolean;
  readonly omitMeasureText?: boolean;
  readonly omitTranslate?: boolean;
  readonly throwOnTranslate?: boolean;
  readonly measureTextImpl?: (text: string) => unknown;
  readonly nullLinearGradient?: boolean;
  readonly brokenRadialGradient?: boolean;
  readonly initialGlobalAlphaUndefined?: boolean;
  readonly nonStackingSaveRestore?: boolean;
  readonly throwOnDrawImage?: boolean | ((src: unknown) => boolean);
  readonly throwOnSetLineDash?: 'never' | 'always' | 'nonEmpty';
  readonly throwOnStrokeAtCall?: number;
  readonly throwOnStrokePredicate?: (info: {
    readonly strokeStyle: string;
    readonly lineWidth: number;
    readonly lineDash: readonly number[];
    readonly arc: { readonly cx: number; readonly cy: number; readonly r: number } | null;
    readonly pathPoints: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  }) => boolean;
  readonly throwOnDashedStroke?: boolean;
  readonly throwOnStrokeText?: boolean;
}

interface CanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly fills: RecordedFill[];
  readonly fillRects: Array<{ readonly fillStyle: string; readonly w: number; readonly h: number }>;
  readonly strokes: RecordedStroke[];
  readonly gradients: RecordedGradient[];
  readonly ellipseCalls: Array<{
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly start: number;
    readonly end: number;
  }>;
  readonly arcCalls: Array<{
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly start: number;
    readonly end: number;
  }>;
  readonly nonFinite: string[];
  readonly saveDepth: () => number;
  readonly maxShadowBlur: () => number;
  readonly currentLineDash: () => readonly number[];
  readonly bezierCalls: () => number;
  readonly measureTextCalls: () => number;
  readonly translateCalls: Array<{ readonly x: number; readonly y: number }>;
  readonly drawImageSources: unknown[];
  readonly reset: () => void;
}

function createCanvasRecorder(options?: CanvasRecorderOptions): CanvasRecorder {
  const fills: RecordedFill[] = [];
  const fillRects: Array<{ readonly fillStyle: string; readonly w: number; readonly h: number }> = [];
  const strokes: RecordedStroke[] = [];
  const gradients: RecordedGradient[] = [];
  const ellipseCalls: Array<{
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly start: number;
    readonly end: number;
  }> = [];
  const arcCalls: Array<{
    readonly cx: number;
    readonly cy: number;
    readonly r: number;
    readonly start: number;
    readonly end: number;
  }> = [];
  const nonFinite: string[] = [];

  let depth = 0;
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let lineWidth = 1;
  let globalAlpha: number | undefined = options?.initialGlobalAlphaUndefined ? undefined : 1;
  let shadowBlur = 0;
  let maxShadow = 0;
  let lineDash: number[] = [];
  let strokeAttemptCount = 0;
  let curveCount = 0;
  let measureTextCount = 0;
  const translateCalls: Array<{ readonly x: number; readonly y: number }> = [];
  const drawImageSources: unknown[] = [];
  let lastEllipse: {
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly start: number;
    readonly end: number;
  } | null = null;
  let lastArc: { readonly cx: number; readonly cy: number; readonly r: number } | null = null;
  let currentPathPoints: Array<{ readonly x: number; readonly y: number }> = [];
  const stack: Array<{ readonly alpha: number | undefined; readonly dash: number[] }> = [];

  const check = (op: string, vals: readonly number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        nonFinite.push(`${op}:${String(v)}`);
      }
    }
  };

  const ctxObj: Record<string, unknown> = {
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
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      check('lineWidth', [v]);
      lineWidth = v;
    },
    get globalAlpha(): number {
      return globalAlpha as number;
    },
    set globalAlpha(v: number) {
      check('globalAlpha', [v]);
      globalAlpha = v;
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      if (v > maxShadow) maxShadow = v;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '600 12px monospace',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalCompositeOperation: 'source-over',
    save() {
      depth += 1;
      if (options?.nonStackingSaveRestore !== true) {
        stack.push({ alpha: globalAlpha, dash: [...lineDash] });
      }
    },
    restore() {
      depth -= 1;
      if (options?.nonStackingSaveRestore !== true) {
        const prev = stack.pop();
        if (prev !== undefined) {
          globalAlpha = prev.alpha;
          lineDash = prev.dash;
        }
      }
    },
    setTransform() {},
    resetTransform() {},
    scale(x: number, y: number) {
      check('scale', [x, y]);
    },
    rotate(a: number) {
      check('rotate', [a]);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      check('fillRect', [x, y, w, h]);
      fillRects.push({ fillStyle, w, h });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      check('strokeRect', [x, y, w, h]);
    },
    beginPath() {
      lastEllipse = null;
      lastArc = null;
      currentPathPoints = [];
    },
    closePath() {},
    moveTo(x: number, y: number) {
      check('moveTo', [x, y]);
      currentPathPoints.push({ x, y });
    },
    lineTo(x: number, y: number) {
      check('lineTo', [x, y]);
      currentPathPoints.push({ x, y });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      check('quadraticCurveTo', [cpx, cpy, x, y]);
      curveCount += 1;
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      check('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
      curveCount += 1;
    },
    arc(x: number, y: number, r: number, start: number, end: number) {
      check('arc', [x, y, r, start, end]);
      lastArc = { cx: x, cy: y, r };
      arcCalls.push({ cx: x, cy: y, r, start, end });
    },
    rect(x: number, y: number, w: number, h: number) {
      check('rect', [x, y, w, h]);
    },
    roundRect(x: number, y: number, w: number, h: number) {
      check('roundRect', [x, y, w, h]);
    },
    clip() {},
    fill() {
      fills.push({
        fillStyle,
        globalAlpha: globalAlpha as number,
        ellipse: lastEllipse
          ? { cx: lastEllipse.cx, cy: lastEllipse.cy, rx: lastEllipse.rx, ry: lastEllipse.ry }
          : null,
        arc: lastArc ? { ...lastArc } : null,
      });
    },
    stroke() {
      strokeAttemptCount += 1;
      if (
        options?.throwOnDashedStroke === true &&
        lineDash.length > 0
      ) {
        throw new Error('Synthetic dashed stroke failure');
      }
      if (
        options?.throwOnStrokeAtCall !== undefined &&
        strokeAttemptCount === options.throwOnStrokeAtCall
      ) {
        throw new Error(`Synthetic stroke failure at call ${strokeAttemptCount}`);
      }
      if (
        options?.throwOnStrokePredicate !== undefined &&
        options.throwOnStrokePredicate({
          strokeStyle,
          lineWidth,
          lineDash: [...lineDash],
          arc: lastArc ? { ...lastArc } : null,
          pathPoints: [...currentPathPoints],
        })
      ) {
        throw new Error('Synthetic predicate stroke failure');
      }
      strokes.push({
        strokeStyle,
        lineWidth,
        globalAlpha: globalAlpha as number,
        lineDash: [...lineDash],
        ellipse: lastEllipse ? { ...lastEllipse } : null,
        arc: lastArc ? { ...lastArc } : null,
        pathPoints: [...currentPathPoints],
      });
    },
    fillText(_text: string, x: number, y: number) {
      check('fillText', [x, y]);
    },
    strokeText(_text: string, x: number, y: number) {
      check('strokeText', [x, y]);
      if (options?.throwOnStrokeText === true) {
        throw new Error('Synthetic strokeText failure');
      }
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      check('createLinearGradient', [x0, y0, x1, y1]);
      if (options?.nullLinearGradient === true) {
        return null;
      }
      const g: RecordedGradient = { kind: 'linear', args: [x0, y0, x1, y1], stops: [] };
      gradients.push(g);
      return {
        addColorStop(offset: number, color: string) {
          check('linearStop', [offset]);
          g.stops.push({ offset, color });
        },
      };
    },
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
      check('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      if (options?.brokenRadialGradient === true) {
        return {};
      }
      const g: RecordedGradient = { kind: 'radial', args: [x0, y0, r0, x1, y1, r1], stops: [] };
      gradients.push(g);
      return {
        addColorStop(offset: number, color: string) {
          check('radialStop', [offset]);
          g.stops.push({ offset, color });
        },
      };
    },
  };

  if (options?.omitTranslate !== true) {
    ctxObj.translate = (x: number, y: number) => {
      check('translate', [x, y]);
      if (options?.throwOnTranslate === true) {
        throw new Error('Synthetic translate failure');
      }
      translateCalls.push({ x, y });
    };
  }

  if (options?.omitMeasureText !== true) {
    ctxObj.measureText = (text: string) => {
      measureTextCount += 1;
      if (options?.measureTextImpl !== undefined) {
        return options.measureTextImpl(text);
      }
      return { width: String(text).length * 7.5 };
    };
  }

  if (options?.omitClearRect !== true) {
    ctxObj.clearRect = (x: number, y: number, w: number, h: number) => {
      check('clearRect', [x, y, w, h]);
    };
  }

  if (options?.omitDrawImage !== true) {
    ctxObj.drawImage = (src: unknown) => {
      const shouldThrow =
        typeof options?.throwOnDrawImage === 'function'
          ? options.throwOnDrawImage(src)
          : options?.throwOnDrawImage === true;
      if (shouldThrow) {
        throw new Error('Synthetic drawImage failure');
      }
      drawImageSources.push(src);
    };
  }

  if (options?.omitEllipse !== true) {
    ctxObj.ellipse = (
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      start: number,
      end: number,
    ) => {
      check('ellipse', [x, y, rx, ry, rot, start, end]);
      lastEllipse = { cx: x, cy: y, rx, ry, start, end };
      ellipseCalls.push(lastEllipse);
    };
  }

  if (options?.omitSetLineDash !== true) {
    ctxObj.setLineDash = (segments: number[]) => {
      if (options?.throwOnSetLineDash === 'always') {
        throw new Error('Synthetic setLineDash failure');
      }
      if (options?.throwOnSetLineDash === 'nonEmpty' && Array.isArray(segments) && segments.length > 0) {
        throw new Error('Synthetic non-empty setLineDash failure');
      }
      lineDash = Array.isArray(segments) ? [...segments] : [];
    };
    ctxObj.getLineDash = () => [...lineDash];
  }

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    fills,
    fillRects,
    strokes,
    gradients,
    ellipseCalls,
    arcCalls,
    nonFinite,
    saveDepth: () => depth,
    maxShadowBlur: () => maxShadow,
    currentLineDash: () => [...lineDash],
    bezierCalls: () => curveCount,
    measureTextCalls: () => measureTextCount,
    translateCalls,
    drawImageSources,
    reset: () => {
      fills.length = 0;
      fillRects.length = 0;
      strokes.length = 0;
      gradients.length = 0;
      ellipseCalls.length = 0;
      arcCalls.length = 0;
      nonFinite.length = 0;
      strokeAttemptCount = 0;
      curveCount = 0;
      measureTextCount = 0;
      translateCalls.length = 0;
      drawImageSources.length = 0;
    },
  };
}

// =============================================================================
// Minimal Headless DOM Harness
// =============================================================================

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public width = 0;
  public height = 0;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public recorder: CanvasRecorder | null = null;
  private readonly recorderOptions: CanvasRecorderOptions | undefined;

  public constructor(tag: string, recorderOptions?: CanvasRecorderOptions) {
    this.tagName = tag.toUpperCase();
    this.recorderOptions = recorderOptions;
  }

  public readonly classList = {
    add: () => {},
    remove: () => {},
    toggle: () => false,
    contains: () => false,
  };

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
  }
  public replaceChildren(...nodes: FakeElement[]): void {
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public remove(): void {}
  public setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  public getAttributeNames(): string[] {
    return [...this.attrs.keys()];
  }
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public focus(): void {}
  public blur(): void {}
  public contains(other: unknown): boolean {
    return other === this || this.children.some((c) => c.contains(other));
  }
  public closest(): FakeElement | null {
    return null;
  }
  public querySelector(): FakeElement | null {
    return null;
  }
  public querySelectorAll(): FakeElement[] {
    return [];
  }
  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 1280,
      bottom: 720,
      width: 1280,
      height: 720,
      toJSON: () => ({}),
    };
  }
  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (kind !== '2d') return null;
    if (this.recorder === null) {
      this.recorder = createCanvasRecorder(this.recorderOptions);
    }
    return this.recorder.ctx;
  }
}

const DOM_GLOBALS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface InstalledDom {
  readonly host: FakeElement;
  readonly createdCanvases: FakeElement[];
  readonly restore: () => void;
}

function installFakeDom(options?: {
  readonly search?: string;
  readonly canvasOptions?: CanvasRecorderOptions;
}): InstalledDom {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  const createdCanvases: FakeElement[] = [];

  const doc = {
    body: host,
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => {
      const el = new FakeElement(tag, tag.toLowerCase() === 'canvas' ? options?.canvasOptions : undefined);
      if (tag.toLowerCase() === 'canvas') {
        createdCanvases.push(el);
      }
      return el;
    },
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: options?.search ?? '?new=1&seed=9101' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    createdCanvases,
    restore() {
      for (const [k, desc] of prev.entries()) {
        if (desc === undefined) Reflect.deleteProperty(globalThis, k);
        else Object.defineProperty(globalThis, k, desc);
      }
    },
  };
}

interface SceneAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  elapsedSec: number;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  battleSpotlightCanvas: FakeElement | null;
  battleBackdropCanvas: FakeElement | null;
  battleBackdropKey: string;
  battleBackdropDungeonRef: UiViewModel['dungeon'] | null;
  battleBackdropSeed: number | string;
  battleBackdropWidth: number;
  battleBackdropHeight: number;
  battleBackdropSecretBits: number;
  settlementBackdropCanvas: FakeElement | null;
  settlementBackdropKey: string;
  stageTextWidthCache: Map<string, Map<string, number>>;
  stageTextWidthCtx: CanvasRenderingContext2D | null;
  settlementOverlay: unknown;
  gpuWarmupCanvas: FakeElement | null;
  gpuWarmupReleaseFrames: number;
  fontAtlasPrewarmed: boolean;
  prewarmedFloorTag: string;
  railSpriteCache: Map<string, FakeElement>;
  battleOutroView: BattleView | null;
  battleOutroRemainingSec: number;
  boundOutroConvergeRemainingSec: number;
  boundOutroUnitIds: Set<string>;
  bossStageDirector: {
    reset(): void;
    triggerUltimateUnleashed(payload: {
      readonly ultimateName?: string;
      readonly ultimateId?: string;
      readonly archetypeId: string;
      readonly element: string;
      readonly totalDamage: number;
      readonly targetsHit: number;
      readonly delayMs?: number;
      readonly targetRow?: string;
      readonly suppressFlash?: boolean;
    }): void;
  };
  vfx: {
    setBossHudActive(active: boolean): void;
    clear(dispose?: boolean): void;
    prewarm?(width?: number, height?: number): void;
    trigger(event: { readonly id?: string; readonly kind: string }, options?: { readonly delayMs?: number }): void;
    triggerUnitDefeat(
      unitId: string,
      pos: { readonly x: number; readonly y: number },
      delayMs?: number,
      options?: { readonly element?: string; readonly isBoss?: boolean },
    ): void;
  };
  audio: {
    dispose(): void;
    stopAmbience(): void;
    stopAllSfx?(): void;
    playBattleEvent(
      event: { readonly id?: string; readonly kind: string },
      element?: string,
      delaySec?: number,
    ): boolean;
    playCue(
      cue: string,
      options?: { readonly element?: string; readonly delaySec?: number },
    ): boolean;
    playElementalCombatSfx(params: {
      readonly element: string;
      readonly tier?: string;
      readonly delaySec?: number;
      readonly isAoe?: boolean;
    }): void;
  };
  stageDungeonView: unknown;
  baseCampOpen: boolean;
  secretRevealBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
  stageImage: { destroy(): void } | null;
  textures: { exists(key: string): boolean; remove(key: string): void };
  chasingTrails: Map<string, Point[]>;
  playerGlideFrom: { x: number; y: number } | null;
  playerGlideTo: Point | null;
  playerGlideElapsedSec: number;
  playerGlideDurationSec: number;
  shrineBurst: { x: number; y: number; elapsedSec: number; durationSec: number } | null;
  stageCtx: CanvasRenderingContext2D | null;
  stageTexture: { refresh(): void } | null;
  battleEntrance: {
    getSnapshot(): Record<string, unknown>;
    drawOverlay(ctx: CanvasRenderingContext2D, w: number, h: number): void;
    getFloor?(): number | null;
    start?(options: Record<string, unknown>): void;
  };
  redrawStage(): void;
  prewarmFloorAssets(): void;
  dispatch(input: { readonly type: string; readonly [k: string]: unknown }): void;
  ensureBattleSpotlightCanvas(width: number, height: number): FakeElement | null;
  bakeBattleBackdropCanvas(width: number, height: number): boolean;
  updatePresentationState(
    input: { readonly type: string; readonly [k: string]: unknown },
    prevState: RunState,
    nextState: RunState,
    prevBattleView: BattleView | null,
    glideCarryoverSec?: number,
  ): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
    isDeferredBattleStartFlush?: boolean,
  ): void;
  drawCachedBattleBackdrop(ctx: CanvasRenderingContext2D, width: number, height: number): void;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate?: boolean,
    entrance?: Record<string, unknown> | null,
    isWarmup?: boolean,
  ): void;
  renderExploreStage(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    width: number,
    height: number,
  ): void;
  renderSettlementStage(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    width: number,
    height: number,
  ): void;
  drawEncounterFloorRing(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    tileSize: number,
    tier: EncounterTier,
    chasing: boolean,
  ): void;
  drawChasingTrails(
    ctx: CanvasRenderingContext2D,
    dungeon: DungeonFloor,
    metrics: { readonly tileSize: number; readonly originX: number; readonly originY: number },
  ): void;
  drawBattleUnitWithPedestal(
    ctx: CanvasRenderingContext2D,
    entry: {
      readonly unit: UnitView;
      readonly slotIndex: number;
      readonly pos: { readonly x: number; readonly y: number };
      readonly size: number;
      readonly isFront: boolean;
    },
    entrance?: Record<string, unknown> | null,
  ): void;
  drawTargetLockReticle(
    ctx: CanvasRenderingContext2D,
    entry: {
      readonly unit: UnitView;
      readonly slotIndex: number;
      readonly pos: { readonly x: number; readonly y: number };
      readonly size: number;
      readonly isFront: boolean;
    },
  ): void;
  drawBackSnipeIndicator(
    ctx: CanvasRenderingContext2D,
    entry: {
      readonly unit: UnitView;
      readonly slotIndex: number;
      readonly pos: { readonly x: number; readonly y: number };
      readonly size: number;
      readonly isFront: boolean;
    },
  ): void;
  drawBackAllyHoverReticle(
    ctx: CanvasRenderingContext2D,
    entry: {
      readonly unit: UnitView;
      readonly slotIndex: number;
      readonly pos: { readonly x: number; readonly y: number };
      readonly size: number;
      readonly isFront: boolean;
    },
  ): void;
  drawFixedTurnOrderRail(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    primaryFoe: UnitView | null,
    isWarmup?: boolean,
  ): void;
  measureFontCeilWidth(ctx: CanvasRenderingContext2D, font: string, text: string): number;
  measureMono12CeilWidth(ctx: CanvasRenderingContext2D, text: string): number;
  drawSanctuaryPromptPill(ctx: CanvasRenderingContext2D, width: number): void;
  drawAltarPromptPill(ctx: CanvasRenderingContext2D, width: number): void;
  drawVaultPromptPill(ctx: CanvasRenderingContext2D, width: number): void;
  drawEncounterStatusPill(
    ctx: CanvasRenderingContext2D,
    cx: number,
    topY: number,
    label: string,
    chasing: boolean,
    viewportWidth: number,
  ): void;
  drawRoamerScoutPill(
    ctx: CanvasRenderingContext2D,
    scout: NearbyRoamerScoutView,
    playerPos: Point,
    roamerCenterX: number,
    roamerCenterY: number,
    tileSize: number,
    viewportWidth: number,
    viewportHeight: number,
    hasTopBanner: boolean,
    hasBottomPromptPill: boolean,
    hasRelicToast?: boolean,
  ): void;
  drawStairsPromptPill(ctx: CanvasRenderingContext2D, width: number, unlocked: boolean): void;
  releaseGpuWarmupCanvas(): void;
  releaseSettlementBackdropCanvas(): void;
  openBaseCampFromSettlement(): void;
  launchHubRun(options?: { readonly ensureMeta?: boolean; readonly seedOverride?: number }): void;
  teardownResources(disposeAudio: boolean): void;
  dispose(): void;
}

function makeUnit(overrides: Partial<UnitView>): UnitView {
  return {
    instanceId: 'u_test',
    speciesId: 'echo_eave',
    name: '檐鸣兽',
    clan: 'echo',
    element: 'metal',
    side: 'ally',
    row: 'front',
    isActive: true,
    isBoss: false,
    hp: 80,
    maxHp: 100,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 1,
    maxCharge: 3,
    spd: 12,
    statuses: [],
    affixes: [],
    ...overrides,
  };
}

function makeBattleView(overrides?: Partial<BattleView>): BattleView {
  const base = createPreviewViewModelSource('battle').getSnapshot().battle!;
  const allyFront = makeUnit({
    instanceId: 'ally_front',
    speciesId: 'echo_eave',
    clan: 'echo',
    element: 'metal',
    side: 'ally',
    row: 'front',
    isActive: true,
    hp: 76,
    maxHp: 90,
  });
  const allyBack = makeUnit({
    instanceId: 'ally_back',
    speciesId: 'corrode_moss',
    clan: 'corrode',
    element: 'wood',
    side: 'ally',
    row: 'back',
    isActive: false,
    hp: 68,
    maxHp: 84,
  });
  const foeFront = makeUnit({
    instanceId: 'foe_front',
    speciesId: 'ember_candle',
    name: '残烛兽',
    clan: 'ember',
    element: 'fire',
    side: 'foe',
    row: 'front',
    isActive: true,
    hp: 72,
    maxHp: 88,
  });
  const foeBack = makeUnit({
    instanceId: 'foe_back',
    speciesId: 'seal_stele',
    name: '碑印兽',
    clan: 'seal',
    element: 'earth',
    side: 'foe',
    row: 'back',
    isActive: false,
    hp: 60,
    maxHp: 74,
  });

  return {
    ...base,
    isBoss: false,
    bossStage: undefined,
    allies: [allyFront, allyBack],
    foes: [foeFront, foeBack],
    ...overrides,
  };
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  recordedViewportCalls.length = 0;
  recordedPlayerTokenCalls = 0;
  disposeTileCaches();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// 1. Eliminate Explore Player Token Bleed-Through Across All 5 Backdrop Paths
// =============================================================================

describe('Art R1 #1: Skip explore player token across all 5 battle & settlement backdrop paths', () => {
  it('passes frozen { skipPlayerToken: true } in bakeBattleBackdropCanvas, drawCachedBattleBackdrop fallback, renderBattleStage warmup, and settlementBackdropCanvas (cache & fallback) while preserving explore player token', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91011' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const battle = makeBattleView();
      const rec = createCanvasRecorder();

      // (a) bakeBattleBackdropCanvas
      access.battleBackdropKey = '';
      recordedViewportCalls.length = 0;
      recordedPlayerTokenCalls = 0;
      access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      expect(recordedViewportCalls).toHaveLength(1);
      expect(recordedViewportCalls[0]!.options?.skipPlayerToken).toBe(true);
      expect(Object.isFrozen(recordedViewportCalls[0]!.options)).toBe(true);
      expect(recordedPlayerTokenCalls).toBe(0);

      // (b) renderBattleStage warmup path
      recordedViewportCalls.length = 0;
      recordedPlayerTokenCalls = 0;
      access.renderBattleStage(rec.ctx, battle, VIEWPORT.width, VIEWPORT.height, false, null, true);
      expect(recordedViewportCalls).toHaveLength(1);
      expect(recordedViewportCalls[0]!.options?.skipPlayerToken).toBe(true);
      expect(recordedPlayerTokenCalls).toBe(0);

      // (c) settlementBackdropCanvas cached bake path
      access.settlementBackdropCanvas = null;
      access.settlementBackdropKey = '';
      recordedViewportCalls.length = 0;
      recordedPlayerTokenCalls = 0;
      access.renderSettlementStage(
        rec.ctx,
        { ...access.currentVm, phase: 'victory' },
        VIEWPORT.width,
        VIEWPORT.height,
      );
      expect(recordedViewportCalls).toHaveLength(1);
      expect(recordedViewportCalls[0]!.options?.skipPlayerToken).toBe(true);
      expect(recordedPlayerTokenCalls).toBe(0);

      // (d) Non-DOM fallback paths: drawCachedBattleBackdrop AND renderSettlementStage
      const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
      try {
        Object.defineProperty(globalThis, 'document', {
          value: undefined,
          configurable: true,
          writable: true,
        });

        access.battleBackdropCanvas = null;
        access.battleBackdropKey = '';
        recordedViewportCalls.length = 0;
        recordedPlayerTokenCalls = 0;
        access.drawCachedBattleBackdrop(rec.ctx, VIEWPORT.width, VIEWPORT.height);
        expect(recordedViewportCalls).toHaveLength(1);
        expect(recordedViewportCalls[0]!.options?.skipPlayerToken).toBe(true);
        expect(recordedPlayerTokenCalls).toBe(0);

        access.settlementBackdropCanvas = null;
        access.settlementBackdropKey = '';
        recordedViewportCalls.length = 0;
        recordedPlayerTokenCalls = 0;
        access.renderSettlementStage(
          rec.ctx,
          { ...access.currentVm, phase: 'gameover' },
          VIEWPORT.width,
          VIEWPORT.height,
        );
        expect(recordedViewportCalls).toHaveLength(1);
        expect(recordedViewportCalls[0]!.options?.skipPlayerToken).toBe(true);
        expect(recordedPlayerTokenCalls).toBe(0);
      } finally {
        if (savedDoc !== undefined) {
          Object.defineProperty(globalThis, 'document', savedDoc);
        }
      }

      // (e) Positive control: explore stage STILL draws the player token cleanly
      recordedViewportCalls.length = 0;
      recordedPlayerTokenCalls = 0;
      access.renderExploreStage(rec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
      expect(recordedPlayerTokenCalls).toBeGreaterThanOrEqual(1);
      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.maxShadowBlur()).toBe(0);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 2. Pre-Baked 3-Layer Night-Ruin Depth Veil & Stone-Court Horizon Tray
// =============================================================================

describe('Art R1 #2: ensureBattleSpotlightCanvas 3-layer night-ruin depth veil & safe ellipse degradation', () => {
  it('pre-bakes vertical depth veil, elliptical peripheral vignette, and 3-layer stone-court horizon tray once with zero shadowBlur, zero NaN, and zero withAlpha() churn', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91012' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      access.battleSpotlightCanvas = null;
      const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
      const mapSetSpy = vi.spyOn(Map.prototype, 'set');
      const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');

      const canvas = access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
      expect(canvas).not.toBeNull();
      expect(canvas!.width).toBe(VIEWPORT.width);
      expect(canvas!.height).toBe(VIEWPORT.height);
      expect(withAlphaSpy).not.toHaveBeenCalled();
      expect(mapSetSpy).not.toHaveBeenCalled();
      expect(mapDeleteSpy).not.toHaveBeenCalled();

      // Repeated call hits cache identically with zero re-bake work
      const cached = access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
      expect(cached).toBe(canvas);

      const rec = canvas!.recorder!;
      expect(rec.saveDepth()).toBe(0);
      expect(rec.maxShadowBlur()).toBe(0);
      expect(rec.nonFinite).toEqual([]);

      // (a) Vertical atmospheric depth veil stops
      const linearGrad = rec.gradients.find((g) => g.kind === 'linear');
      expect(linearGrad).toBeDefined();
      expect(linearGrad!.stops).toEqual([
        { offset: 0, color: withAlpha(PALETTE.bgAbyss, 0.88) },
        { offset: 0.28, color: withAlpha(PALETTE.bgAbyss, 0.84) },
        { offset: 0.52, color: withAlpha(PALETTE.bgAbyss, 0.76) },
        { offset: 1, color: withAlpha(PALETTE.bgAbyss, 0.85) },
      ]);

      // (b) Peripheral vignette containment radial gradient (no legacy inkWash@0.28 washout)
      const radialGrad = rec.gradients.find((g) => g.kind === 'radial');
      expect(radialGrad).toBeDefined();
      expect(radialGrad!.stops.some((s) => s.color === withAlpha(PALETTE.inkWash, 0.28))).toBe(false);
      expect(radialGrad!.stops[0]!.color).toBe(withAlpha(PALETTE.bgAbyss, 0));
      expect(radialGrad!.stops[radialGrad!.stops.length - 1]!.color).toBe(
        withAlpha(PALETTE.bgAbyss, 0.68),
      );

      // (c) Pre-baked mid-ground stone-court horizon tray ellipses centered on (605, 356)
      const trayOuterFill = rec.fills.find((f) => f.fillStyle === withAlpha(PALETTE.inkDeep, 0.54));
      const trayMidFill = rec.fills.find((f) => f.fillStyle === withAlpha(PALETTE.bgIndigo, 0.30));
      const trayInnerFill = rec.fills.find((f) => f.fillStyle === withAlpha(PALETTE.inkDeep, 0.28));
      expect(trayOuterFill?.ellipse?.cx).toBeCloseTo(605, 2);
      expect(trayMidFill?.ellipse?.cx).toBeCloseTo(605, 2);
      expect(trayInnerFill?.ellipse?.cx).toBeCloseTo(605, 2);
      expect(trayInnerFill?.ellipse?.cy).toBeCloseTo(356, 2);

      // Degenerate dimensions return null safely
      expect(access.ensureBattleSpotlightCanvas(0, 720)).toBeNull();
      expect(access.ensureBattleSpotlightCanvas(1280, -10)).toBeNull();
      expect(access.ensureBattleSpotlightCanvas(Number.NaN, 720)).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('degrades cleanly via scale+arc fallback when spotlight sCtx.ellipse is missing', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91013' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      // Supply a minimal canvas whose 2D context omits ellipse right before baking the spotlight overlay
      const noEllipseCanvas = new FakeElement('canvas', { omitEllipse: true });
      const origCreate = document.createElement.bind(document);
      vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
        tag.toLowerCase() === 'canvas'
          ? (noEllipseCanvas as unknown as HTMLElement)
          : origCreate(tag),
      );

      access.battleSpotlightCanvas = null;
      const canvas = access.ensureBattleSpotlightCanvas(1024, 640);
      expect(canvas).toBe(noEllipseCanvas);
      const rec = noEllipseCanvas.recorder!;
      expect(rec.saveDepth()).toBe(0);
      expect(rec.maxShadowBlur()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      expect(rec.ellipseCalls).toHaveLength(0);
      // 3 stone-court horizon tray ellipses traced cleanly via arc fallback
      expect(rec.arcCalls.length).toBeGreaterThanOrEqual(3);
      expect(rec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.inkDeep, 0.54))).toBe(true);
      expect(rec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.bgIndigo, 0.30))).toBe(true);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. Battle Stage Twin-Ring Dais, Boss Altar Crest, Faction Rim Backlight & Fainted Plinths
// =============================================================================

describe('Art R1 #3: renderBattleStage dais, boss ambient altar, faction rim backlight & dimmed fainted plinths', () => {
  it('renders twin-ring dueling dais, distinct boss altar states (normal vs Phase 1 vs Phase 2+ vs Charge, static in calm modes), faction rim backlight, and dimmed cracked-seal fainted plinths with zero WITH_ALPHA_CACHE growth', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91014' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      // --- 3A. Normal battle: twin-ring dais, side-rim accents, living faction backlights, NO boss crest ---
      const normalBattle = makeBattleView();
      const normalRec = createCanvasRecorder();
      access.renderBattleStage(normalRec.ctx, normalBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(normalRec.saveDepth()).toBe(0);
      expect(normalRec.maxShadowBlur()).toBe(0);
      expect(normalRec.nonFinite).toEqual([]);

      // Twin-ring carved stone dueling dais
      expect(
        normalRec.strokes.some(
          (s) =>
            s.strokeStyle === withAlpha(PALETTE.borderSubtle, 0.44) &&
            s.ellipse?.cx === 605 &&
            s.ellipse?.cy === 356 &&
            s.ellipse?.rx === 330 &&
            s.ellipse?.ry === 62,
        ),
      ).toBe(true);
      expect(
        normalRec.strokes.some(
          (s) =>
            s.strokeStyle === withAlpha(PALETTE.borderSubtle, 0.26) &&
            s.ellipse?.rx === 278 &&
            s.ellipse?.ry === 49,
        ),
      ).toBe(true);
      // 4 cardinal architectural notch ticks + ally/foe side-rim floor accents
      expect(
        normalRec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.borderStrong, 0.34)),
      ).toBe(true);
      expect(
        normalRec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.allyTeal, 0.12)),
      ).toBe(true);
      expect(
        normalRec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.foeOchre, 0.12)),
      ).toBe(true);
      // No boss altar inscription on normal battle
      expect(
        normalRec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.amberMuted, 0.28)),
      ).toBe(false);
      expect(
        normalRec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.dangerCoral, 0.14)),
      ).toBe(false);

      // Living front/back faction rim backlights + living front grounded ink contact shadow
      expect(normalRec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.allyTeal, 0.13))).toBe(true);
      expect(normalRec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.jadeBright, 0.08))).toBe(true);
      expect(normalRec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.allyTeal, 0.09))).toBe(true);
      expect(normalRec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.jadeBright, 0.05))).toBe(true);
      expect(normalRec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.foeOchre, 0.14))).toBe(true);
      expect(normalRec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.amberPrimary, 0.09))).toBe(true);
      expect(normalRec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.foeOchre, 0.09))).toBe(true);
      expect(normalRec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.amberPrimary, 0.05))).toBe(true);
      expect(normalRec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.inkDeep, 0.42))).toBe(true);

      // --- 3B. Boss Phase 1 calm vs Boss Phase 2+ vs Boss Charge (normal vs calm stimulus) ---
      const bossStageBase = {
        archetypeId: 'f3_abyss' as const,
        bossName: '渊蚀兽',
        bossTitle: '渊蚀守坛',
        clan: 'corrode' as const,
        element: 'water' as const,
        hp: 180,
        maxHp: 220,
        shield: 20,
        phase: 1,
        maxPhases: 2 as const,
        phaseTitle: '渊潮凝盾',
        phaseThresholdsBp: [5000],
        weakness: 0,
        enrageStacks: 0,
        effectiveHostility: 20,
        charge: null,
        intentSummary: null,
      };
      const bossFront = makeUnit({
        instanceId: 'foe_boss',
        speciesId: 'corrode_abyss',
        name: '渊蚀兽',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        isActive: true,
        isBoss: true,
        hp: 180,
        maxHp: 220,
      });

      const bossPhase1Battle = makeBattleView({
        isBoss: true,
        foes: [bossFront],
        bossStage: { ...bossStageBase, phase: 1, charge: null },
      });
      const bossP1Rec = createCanvasRecorder();
      access.renderBattleStage(bossP1Rec.ctx, bossPhase1Battle, VIEWPORT.width, VIEWPORT.height, false);
      expect(bossP1Rec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.amberMuted, 0.28))).toBe(true);
      expect(bossP1Rec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.amberPrimary, 0.22))).toBe(false);
      expect(bossP1Rec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.dangerCoral, 0.14))).toBe(false);

      const bossPhase2Battle = makeBattleView({
        isBoss: true,
        foes: [bossFront],
        bossStage: { ...bossStageBase, phase: 2, charge: null },
      });
      const bossP2Rec = createCanvasRecorder();
      access.renderBattleStage(bossP2Rec.ctx, bossPhase2Battle, VIEWPORT.width, VIEWPORT.height, false);
      expect(bossP2Rec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.amberMuted, 0.28))).toBe(true);
      expect(bossP2Rec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.amberPrimary, 0.22))).toBe(true);
      expect(bossP2Rec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.dangerCoral, 0.14))).toBe(false);

      const bossChargingBattle = makeBattleView({
        isBoss: true,
        foes: [bossFront],
        bossStage: {
          ...bossStageBase,
          phase: 2,
          charge: {
            ultimateId: 'abyss_deluge',
            ultimateName: '渊潮覆坛',
            element: 'water',
            remainingTurns: 1,
            interruptLabel: '打断：击破护盾',
            targetSummary: '全阵',
            estimatedPower: 26,
          },
        },
      });

      // Normal mode: charge halo breathes smoothly via globalAlpha (effective alpha strictly <= 0.14)
      access.reducedMotion = false;
      access.reducedStimulus = false;
      access.elapsedSec = 0;
      const chargeT0 = createCanvasRecorder();
      access.renderBattleStage(chargeT0.ctx, bossChargingBattle, VIEWPORT.width, VIEWPORT.height, false);
      access.elapsedSec = 0.7;
      const chargeT1 = createCanvasRecorder();
      access.renderBattleStage(chargeT1.ctx, bossChargingBattle, VIEWPORT.width, VIEWPORT.height, false);

      const haloT0 = chargeT0.strokes.find((s) => s.strokeStyle === withAlpha(PALETTE.dangerCoral, 0.14));
      const haloT1 = chargeT1.strokes.find((s) => s.strokeStyle === withAlpha(PALETTE.dangerCoral, 0.14));
      expect(haloT0).toBeDefined();
      expect(haloT1).toBeDefined();
      expect(haloT0!.globalAlpha).toBeLessThanOrEqual(1);
      expect(haloT1!.globalAlpha).toBeLessThanOrEqual(1);
      expect(haloT1!.globalAlpha).not.toBeCloseTo(haloT0!.globalAlpha, 3);

      // Static under reducedMotion AND under reducedStimulus
      for (const calmFlag of ['reducedMotion', 'reducedStimulus'] as const) {
        access.reducedMotion = calmFlag === 'reducedMotion';
        access.reducedStimulus = calmFlag === 'reducedStimulus';
        access.elapsedSec = 0.1;
        const calmA = createCanvasRecorder();
        access.renderBattleStage(calmA.ctx, bossChargingBattle, VIEWPORT.width, VIEWPORT.height, false);
        access.elapsedSec = 0.85;
        const calmB = createCanvasRecorder();
        access.renderBattleStage(calmB.ctx, bossChargingBattle, VIEWPORT.width, VIEWPORT.height, false);

        const haloA = calmA.strokes.find((s) => s.strokeStyle === withAlpha(PALETTE.dangerCoral, 0.14));
        const haloB = calmB.strokes.find((s) => s.strokeStyle === withAlpha(PALETTE.dangerCoral, 0.14));
        expect(haloA).toBeDefined();
        expect(haloB).toBeDefined();
        expect(haloA!.globalAlpha).toBe(1);
        expect(haloB!.globalAlpha).toBe(1);
      }

      // Steady-state zero WITH_ALPHA_CACHE churn on charging boss battle frames
      access.reducedMotion = false;
      access.reducedStimulus = false;
      const steadyRec = createCanvasRecorder();
      access.renderBattleStage(steadyRec.ctx, bossChargingBattle, VIEWPORT.width, VIEWPORT.height, false);
      const mapSetSpy = vi.spyOn(Map.prototype, 'set');
      const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
      const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');
      for (let f = 0; f < 5; f += 1) {
        access.elapsedSec = 1.0 + f * 0.05;
        access.renderBattleStage(steadyRec.ctx, bossChargingBattle, VIEWPORT.width, VIEWPORT.height, false);
      }
      expect(mapSetSpy).not.toHaveBeenCalled();
      expect(mapDeleteSpy).not.toHaveBeenCalled();
      expect(toFixedSpy).not.toHaveBeenCalled();
      expect(steadyRec.saveDepth()).toBe(0);
      expect(steadyRec.maxShadowBlur()).toBe(0);
      expect(steadyRec.nonFinite).toEqual([]);

      // --- 3C. Fainted units (hp <= 0): dimmed weathered stele + cracked-ink seal, NO faction rim backlight ---
      const faintedAlly = makeUnit({ instanceId: 'ally_dead', side: 'ally', row: 'front', hp: 0 });
      const faintedBoss = makeUnit({
        instanceId: 'foe_dead_boss',
        side: 'foe',
        row: 'front',
        isBoss: true,
        hp: 0,
      });
      const deadRec = createCanvasRecorder();
      access.drawBattleUnitWithPedestal(deadRec.ctx, {
        unit: faintedAlly,
        slotIndex: 0,
        pos: { x: 420, y: 312 },
        size: 112,
        isFront: true,
      });
      access.drawBattleUnitWithPedestal(deadRec.ctx, {
        unit: faintedBoss,
        slotIndex: 0,
        pos: { x: 790, y: 312 },
        size: 112,
        isFront: true,
      });
      expect(deadRec.saveDepth()).toBe(0);
      expect(deadRec.maxShadowBlur()).toBe(0);
      expect(deadRec.nonFinite).toEqual([]);

      // Dimmed weathered stele border + cracked-ink diagonal seal strokes present for BOTH fainted plinths
      expect(
        deadRec.strokes.filter((s) => s.strokeStyle === withAlpha(PALETTE.borderSubtle, 0.55)),
      ).toHaveLength(2);
      expect(
        deadRec.strokes.filter((s) => s.strokeStyle === withAlpha(PALETTE.inkDeep, 0.55)),
      ).toHaveLength(2);
      expect(
        deadRec.strokes.filter((s) => s.strokeStyle === withAlpha(PALETTE.borderStrong, 0.35)),
      ).toHaveLength(2);

      // Active plinth accents, boss dashed aura ring, front contact shadow & faction rim backlights OMITTED
      expect(deadRec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.amberPrimary, 0.42))).toBe(false);
      expect(deadRec.strokes.some((s) => s.strokeStyle === withAlpha(PALETTE.jadeMid, 0.66))).toBe(false);
      expect(deadRec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.allyTeal, 0.90))).toBe(false);
      expect(deadRec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.inkDeep, 0.42))).toBe(false);
      expect(deadRec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.allyTeal, 0.13))).toBe(false);
      expect(deadRec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.foeOchre, 0.14))).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 4. Explore Normal Roamer Warm Cushion & Ink Backing
// =============================================================================

describe('Art R1 #4: drawEncounterFloorRing normal roamer dark-ink backing & warm ochre cushion', () => {
  it('draws warm foeOchre@0.12 cushion and dark-ink inkDeep@0.82 backing strictly before foeOchre@0.78 outer ring with zero runtime withAlpha() calls', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91015' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const rec = createCanvasRecorder();
      const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
      const tileSize = 48;
      const expectedR = tileSize * 0.39;

      access.drawEncounterFloorRing(rec.ctx, 240, 192, tileSize, 'common', false);

      expect(withAlphaSpy).not.toHaveBeenCalled();
      expect(rec.saveDepth()).toBe(0);
      expect(rec.maxShadowBlur()).toBe(0);
      expect(rec.nonFinite).toEqual([]);

      // Warm ochre cushion fill lifts 32px dark-ink roamers off dark stone
      const cushionFill = rec.fills.find(
        (f) =>
          f.fillStyle === withAlpha(PALETTE.foeOchre, 0.12) &&
          f.arc !== null &&
          Math.abs(f.arc.r - expectedR) < 0.01,
      );
      expect(cushionFill).toBeDefined();

      // Dark-ink backing ring strictly precedes foeOchre@0.78 outer ring
      const backingIdx = rec.strokes.findIndex(
        (s) =>
          s.strokeStyle === withAlpha(PALETTE.inkDeep, 0.82) &&
          s.lineWidth === 2.6 &&
          s.arc !== null &&
          Math.abs(s.arc.r - expectedR) < 0.01,
      );
      const outerIdx = rec.strokes.findIndex(
        (s) =>
          s.strokeStyle === withAlpha(PALETTE.foeOchre, 0.78) &&
          s.lineWidth === 1.4 &&
          s.arc !== null &&
          Math.abs(s.arc.r - expectedR) < 0.01,
      );
      expect(backingIdx).toBeGreaterThanOrEqual(0);
      expect(outerIdx).toBeGreaterThan(backingIdx);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 5. Minimal Mock Ctx Resilience (Missing ellipse + Missing/Throwing setLineDash)
// =============================================================================

describe('Art R1 #5: Minimal mock ctx resilience (missing ellipse & throwing setLineDash -> saveDepth === 0)', () => {
  it('renders battle & explore stages without throwing and with saveDepth === 0 when ctx.ellipse is missing and setLineDash throws or is absent', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91016' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const bossBattle = makeBattleView({
        isBoss: true,
        foes: [
          makeUnit({
            instanceId: 'foe_boss',
            speciesId: 'corrode_abyss',
            clan: 'corrode',
            element: 'water',
            side: 'foe',
            row: 'front',
            isBoss: true,
            hp: 150,
            maxHp: 200,
          }),
          makeUnit({
            instanceId: 'foe_dead_back',
            side: 'foe',
            row: 'back',
            hp: 0,
            maxHp: 60,
          }),
        ],
        bossStage: {
          archetypeId: 'f3_abyss',
          bossName: '渊蚀兽',
          bossTitle: '渊蚀守坛',
          clan: 'corrode',
          element: 'water',
          hp: 150,
          maxHp: 200,
          shield: 12,
          phase: 2,
          maxPhases: 2,
          phaseTitle: '浊渊唤潮',
          phaseThresholdsBp: [5000],
          weakness: 1,
          enrageStacks: 0,
          effectiveHostility: 18,
          charge: {
            ultimateId: 'abyss_deluge',
            ultimateName: '渊潮覆坛',
            element: 'water',
            remainingTurns: 1,
            interruptLabel: '打断：击破护盾',
            targetSummary: '全阵',
            estimatedPower: 24,
          },
          intentSummary: null,
        },
      });

      // (a) Missing ellipse + missing setLineDash on FULL battle & explore stage renders
      const bareRec = createCanvasRecorder({ omitEllipse: true, omitSetLineDash: true });
      expect(() => {
        access.renderBattleStage(bareRec.ctx, bossBattle, VIEWPORT.width, VIEWPORT.height, false);
        access.renderExploreStage(bareRec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
      }).not.toThrow();
      expect(bareRec.saveDepth()).toBe(0);
      expect(bareRec.maxShadowBlur()).toBe(0);
      expect(bareRec.nonFinite).toEqual([]);

      // (b) Missing ellipse + throwing setLineDash on non-empty dash arrays during full battle & explore renders
      const nonEmptyThrowRec = createCanvasRecorder({
        omitEllipse: true,
        throwOnSetLineDash: 'nonEmpty',
      });
      expect(() => {
        access.renderBattleStage(nonEmptyThrowRec.ctx, bossBattle, VIEWPORT.width, VIEWPORT.height, false);
        access.renderExploreStage(nonEmptyThrowRec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
      }).not.toThrow();
      expect(nonEmptyThrowRec.saveDepth()).toBe(0);
      expect(nonEmptyThrowRec.maxShadowBlur()).toBe(0);
      expect(nonEmptyThrowRec.nonFinite).toEqual([]);

      // (c) Unconditionally throwing setLineDash + missing ellipse on ExploreScene safeSetLineDash paths
      //     (guarantees finally blocks always execute ctx.restore() -> closes Batch 1 P2-1!)
      const alwaysThrowRec = createCanvasRecorder({
        omitEllipse: true,
        throwOnSetLineDash: 'always',
      });
      const bossEntry = {
        unit: bossBattle.foes[0]!,
        slotIndex: 0,
        pos: { x: 790, y: 312 },
        size: 112,
        isFront: true,
      };
      const backAllyEntry = {
        unit: bossBattle.allies[1]!,
        slotIndex: 1,
        pos: { x: 256, y: 334 },
        size: 84,
        isFront: false,
      };

      const baseRun = createRun(91016, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const w = baseRun.dungeon.width;
      const h = baseRun.dungeon.height;
      const trailDungeon: DungeonFloor = {
        ...baseRun.dungeon,
        visible: new Array<boolean>(w * h).fill(true),
        explored: new Array<boolean>(w * h).fill(true),
        encounters: [
          {
            ...baseRun.dungeon.encounters[0]!,
            id: 'enc_throw_dash',
            resolved: false,
            aiState: 'chasing',
            pos: { x: 4, y: 2 },
          },
        ],
      };
      access.chasingTrails.set('enc_throw_dash', [
        { x: 2, y: 2 },
        { x: 3, y: 2 },
        { x: 4, y: 2 },
      ]);

      expect(() => {
        access.drawBattleUnitWithPedestal(alwaysThrowRec.ctx, bossEntry);
        access.drawTargetLockReticle(alwaysThrowRec.ctx, bossEntry);
        access.drawBackSnipeIndicator(alwaysThrowRec.ctx, bossEntry);
        access.drawBackAllyHoverReticle(alwaysThrowRec.ctx, backAllyEntry);
        access.drawChasingTrails(alwaysThrowRec.ctx, trailDungeon, {
          tileSize: 48,
          originX: 40,
          originY: 40,
        });
        access.renderBattleStage(alwaysThrowRec.ctx, bossBattle, VIEWPORT.width, VIEWPORT.height, true);
      }).not.toThrow();
      expect(alwaysThrowRec.saveDepth()).toBe(0);
      expect(alwaysThrowRec.maxShadowBlur()).toBe(0);
      expect(alwaysThrowRec.nonFinite).toEqual([]);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 6. Direct ExploreScene Battle Render with Malformed Allies & Foes (Batch 1 P2-2)
// =============================================================================

describe('Art R1 #6 (Batch 1 P2-2): Direct ExploreScene battle render with sparse/primitive/array/Infinity-hp allies & foes', () => {
  it('renders cleanly without throwing when both battle.allies and battle.foes contain sparse, primitive, array, and Infinity-hp entries', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91017' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const validAlly = makeUnit({ instanceId: 'ally_ok', side: 'ally', row: 'front', hp: 70, maxHp: 90 });
      const faintedAlly = makeUnit({ instanceId: 'ally_ko', side: 'ally', row: 'back', hp: 0, maxHp: 80 });
      const infHpAlly = makeUnit({
        instanceId: 'ally_inf',
        side: 'ally',
        row: 'back',
        isActive: false,
        hp: Number.POSITIVE_INFINITY,
        maxHp: 100,
      });

      const validFoe = makeUnit({
        instanceId: 'foe_ok',
        speciesId: 'ember_candle',
        clan: 'ember',
        element: 'fire',
        side: 'foe',
        row: 'front',
        hp: 65,
        maxHp: 80,
      });
      const faintedFoe = makeUnit({
        instanceId: 'foe_ko',
        speciesId: 'seal_stele',
        clan: 'seal',
        element: 'earth',
        side: 'foe',
        row: 'back',
        hp: 0,
        maxHp: 70,
      });
      const infHpFoe = makeUnit({
        instanceId: 'foe_inf',
        speciesId: 'corrode_moss',
        clan: 'corrode',
        element: 'wood',
        side: 'foe',
        row: 'back',
        isActive: false,
        hp: Number.POSITIVE_INFINITY,
        maxHp: 90,
      });

      const sparseAllies: unknown[] = [];
      sparseAllies[0] = null;
      sparseAllies[1] = undefined;
      sparseAllies[2] = 42;
      sparseAllies[3] = 'corrupted_ally';
      sparseAllies[4] = ['nested_array'];
      // index 5 intentionally left as an array hole (sparse)
      sparseAllies[6] = infHpAlly;
      sparseAllies[7] = validAlly;
      sparseAllies[8] = faintedAlly;

      const sparseFoes: unknown[] = [];
      sparseFoes[0] = undefined;
      sparseFoes[1] = null;
      sparseFoes[2] = 'corrupted_foe';
      sparseFoes[3] = 99;
      sparseFoes[4] = ['nested_foe_array'];
      // index 5 intentionally left as an array hole (sparse)
      sparseFoes[6] = infHpFoe;
      sparseFoes[7] = validFoe;
      sparseFoes[8] = faintedFoe;

      const mixedMalformedBattle = makeBattleView({
        allies: sparseAllies as unknown as readonly UnitView[],
        foes: sparseFoes as unknown as readonly UnitView[],
      });

      // Exercise live battle phase so livingFoeCount & target-reticle selection run end-to-end
      access.currentVm = { ...access.currentVm, phase: 'battle', battle: mixedMalformedBattle };
      const targetReticleSpy = vi.spyOn(access, 'drawTargetLockReticle');
      const backSnipeSpy = vi.spyOn(access, 'drawBackSnipeIndicator');

      const rec = createCanvasRecorder();
      expect(() => {
        access.renderBattleStage(rec.ctx, mixedMalformedBattle, VIEWPORT.width, VIEWPORT.height, false);
      }).not.toThrow();
      expect(rec.saveDepth()).toBe(0);
      expect(rec.maxShadowBlur()).toBe(0);
      expect(rec.nonFinite).toEqual([]);
      // livingFoeCount MUST exclude infHpFoe -> single finite living foe gets NO spurious dual-foe reticle
      expect(targetReticleSpy).not.toHaveBeenCalled();
      expect(backSnipeSpy).not.toHaveBeenCalled();
      // Valid living front units get faction rim backlights; infHp back-row units do NOT (treated as fainted)
      expect(rec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.allyTeal, 0.13))).toBe(true);
      expect(rec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.foeOchre, 0.14))).toBe(true);
      expect(rec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.allyTeal, 0.09))).toBe(false);
      expect(rec.fills.some((f) => f.fillStyle === withAlpha(PALETTE.foeOchre, 0.09))).toBe(false);
      // All 4 non-living units (infHpAlly, faintedAlly, infHpFoe, faintedFoe) render fainted plinths
      expect(
        rec.strokes.filter((s) => s.strokeStyle === withAlpha(PALETTE.borderSubtle, 0.55)),
      ).toHaveLength(4);

      // Positive control: adding a 2nd finite living foe DOES engage the dual-foe target reticle
      const secondLivingFoe = makeUnit({
        instanceId: 'foe_ok_back',
        speciesId: 'seal_stele',
        clan: 'seal',
        element: 'earth',
        side: 'foe',
        row: 'back',
        isActive: false,
        hp: 45,
        maxHp: 70,
      });
      const dualLivingBattle = makeBattleView({
        allies: sparseAllies as unknown as readonly UnitView[],
        foes: [...sparseFoes, secondLivingFoe] as unknown as readonly UnitView[],
      });
      access.currentVm = { ...access.currentVm, phase: 'battle', battle: dualLivingBattle };
      const recDual = createCanvasRecorder();
      access.renderBattleStage(recDual.ctx, dualLivingBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(targetReticleSpy).toHaveBeenCalledTimes(1);
      expect(recDual.saveDepth()).toBe(0);
      expect(recDual.nonFinite).toEqual([]);

      // Edge case: ONLY malformed / non-object entries in both allies & foes
      const allMalformedBattle = makeBattleView({
        allies: [null, undefined, 7, 'x', []] as unknown as readonly UnitView[],
        foes: [undefined, null, 'y', 0, ['z']] as unknown as readonly UnitView[],
      });
      access.currentVm = { ...access.currentVm, phase: 'battle', battle: allMalformedBattle };
      const recOnlyBad = createCanvasRecorder();
      expect(() => {
        access.renderBattleStage(recOnlyBad.ctx, allMalformedBattle, VIEWPORT.width, VIEWPORT.height, false);
      }).not.toThrow();
      expect(recOnlyBad.saveDepth()).toBe(0);
      expect(recOnlyBad.maxShadowBlur()).toBe(0);
      expect(recOnlyBad.nonFinite).toEqual([]);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 7. Spot-Check Hardening Regressions (d98432a6: P1-A/B/C, P2-A/B)
// =============================================================================

describe('Art R1 #7 (Spot-Check d98432a6): drawImage guards, resize invalidation, try/finally unwinding & unconditional ellipse-safe creatures', () => {
  it('[P1-A] handles omitDrawImage cleanly under fake DOM across bakeBattleBackdropCanvas, renderBattleStage (normal & warmup), and renderSettlementStage', () => {
    activeDom = installFakeDom({
      search: '?new=1&seed=91021',
      canvasOptions: { omitDrawImage: true },
    });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const battle = makeBattleView();

      // (a) Offscreen backdrop bake whose cacheCtx omits drawImage must fall back without throwing
      access.battleBackdropCanvas = null;
      access.battleBackdropKey = '';
      expect(() => {
        access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      }).not.toThrow();

      // (b) Target ctx omitting drawImage on normal battle render, warmup battle render, and settlement render
      const noDrawImgRec = createCanvasRecorder({ omitDrawImage: true });
      access.settlementOverlay = null;
      expect(() => {
        access.renderBattleStage(
          noDrawImgRec.ctx,
          battle,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          null,
          false,
        );
        access.renderBattleStage(
          noDrawImgRec.ctx,
          battle,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          null,
          true,
        );
        access.renderSettlementStage(
          noDrawImgRec.ctx,
          { ...access.currentVm, phase: 'victory' },
          VIEWPORT.width,
          VIEWPORT.height,
        );
      }).not.toThrow();
      expect(noDrawImgRec.saveDepth()).toBe(0);
      expect(noDrawImgRec.maxShadowBlur()).toBe(0);
      expect(noDrawImgRec.nonFinite).toEqual([]);

      // (c) Warmup path must NOT blit a mismatched-size battleSpotlightCanvas
      const normalRec = createCanvasRecorder();
      const mismatchedSpotlight = new FakeElement('canvas');
      mismatchedSpotlight.width = 640;
      mismatchedSpotlight.height = 360;
      access.battleSpotlightCanvas = mismatchedSpotlight;
      access.renderBattleStage(
        normalRec.ctx,
        battle,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        null,
        true,
      );
      expect(normalRec.drawImageSources).not.toContain(mismatchedSpotlight);
      expect(normalRec.saveDepth()).toBe(0);

      // (d) [P1-2] Throwing drawImage falls back cleanly across all 4 backdrop/spotlight sites
      //     (bakeBattleBackdropCanvas, drawCachedBattleBackdrop, renderBattleStage warmup, renderSettlementStage)
      access.battleSpotlightCanvas = null;
      const validSpotlight = access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
      expect(validSpotlight).not.toBeNull();

      // Offscreen backdrop canvas whose cacheCtx.drawImage throws when blitting spotlightOverlay
      const origCreate = document.createElement.bind(document);
      const throwingBackdropCanvas = new FakeElement('canvas', {
        throwOnDrawImage: (src) => src === validSpotlight,
      });
      const createSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
        tag.toLowerCase() === 'canvas'
          ? (throwingBackdropCanvas as unknown as HTMLElement)
          : origCreate(tag),
      );
      try {
        access.battleBackdropCanvas = null;
        access.battleBackdropKey = '';
        expect(() => {
          access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
        }).not.toThrow();
        expect(access.battleBackdropCanvas).toBe(throwingBackdropCanvas);
        expect(
          throwingBackdropCanvas.recorder!.fills.length +
            (throwingBackdropCanvas.recorder!.ctx.fillStyle === withAlpha(PALETTE.bgAbyss, 0.82) ? 1 : 0),
        ).toBeGreaterThan(0);
      } finally {
        createSpy.mockRestore();
      }

      // Pre-bake valid settlementBackdropCanvas so settlement blit attempts drawImage
      const seedRec = createCanvasRecorder();
      access.settlementBackdropCanvas = null;
      access.settlementBackdropKey = '';
      access.settlementOverlay = null;
      access.renderSettlementStage(
        seedRec.ctx,
        { ...access.currentVm, phase: 'victory' },
        VIEWPORT.width,
        VIEWPORT.height,
      );
      expect(access.settlementBackdropCanvas).not.toBeNull();

      const throwDrawImgRec = createCanvasRecorder({
        throwOnDrawImage: (src) =>
          src === access.battleBackdropCanvas ||
          src === access.battleSpotlightCanvas ||
          src === access.settlementBackdropCanvas,
      });
      expect(() => {
        access.drawCachedBattleBackdrop(throwDrawImgRec.ctx, VIEWPORT.width, VIEWPORT.height);
        access.renderBattleStage(
          throwDrawImgRec.ctx,
          battle,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          null,
          true,
        );
        access.renderSettlementStage(
          throwDrawImgRec.ctx,
          { ...access.currentVm, phase: 'victory' },
          VIEWPORT.width,
          VIEWPORT.height,
        );
      }).not.toThrow();
      expect(throwDrawImgRec.saveDepth()).toBe(0);
      expect(throwDrawImgRec.nonFinite).toEqual([]);
    } finally {
      scene.dispose();
    }
  });

  it('[P1-B] detaches & zeroes battleSpotlightCanvas and battleBackdropCanvas when resize getContext(2d) returns null so next call re-bakes instead of returning a blank canvas', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91022' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      // (a) ensureBattleSpotlightCanvas resize + null context invalidation
      access.battleSpotlightCanvas = null;
      const spot1 = access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
      expect(spot1).not.toBeNull();
      expect(spot1!.recorder!.fills.length).toBeGreaterThan(0);

      spot1!.getContext = () => null;
      const failedSpot = access.ensureBattleSpotlightCanvas(1024, 640);
      expect(failedSpot).toBeNull();
      expect(access.battleSpotlightCanvas).toBeNull();
      expect(spot1!.width).toBe(0);
      expect(spot1!.height).toBe(0);

      // Subsequent call at 1024x640 must allocate & bake a fresh non-blank spotlight canvas
      const recoveredSpot = access.ensureBattleSpotlightCanvas(1024, 640);
      expect(recoveredSpot).not.toBeNull();
      expect(recoveredSpot).not.toBe(spot1);
      expect(recoveredSpot!.width).toBe(1024);
      expect(recoveredSpot!.height).toBe(640);
      expect(recoveredSpot!.recorder!.fills.length).toBeGreaterThan(0);

      // (b) bakeBattleBackdropCanvas resize + null context invalidation
      const readBackdrop = (): FakeElement | null => access.battleBackdropCanvas;
      access.battleBackdropCanvas = null;
      access.battleBackdropKey = '';
      access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
      const bg1 = readBackdrop();
      expect(bg1).not.toBeNull();

      bg1!.getContext = () => null;
      access.bakeBattleBackdropCanvas(1024, 640);
      expect(readBackdrop()).toBeNull();
      expect(access.battleBackdropKey).toBe('');
      expect(bg1!.width).toBe(0);
      expect(bg1!.height).toBe(0);

      // Subsequent call at 1024x640 must allocate & bake a fresh non-blank backdrop canvas
      access.bakeBattleBackdropCanvas(1024, 640);
      const recoveredBg = readBackdrop();
      expect(recoveredBg).not.toBeNull();
      expect(recoveredBg).not.toBe(bg1);
      expect(recoveredBg!.width).toBe(1024);
      expect(recoveredBg!.height).toBe(640);

      // (c) [P2-1] Stale battleBackdropCanvas must NOT be blitted when document disappears & size differs
      const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
      try {
        Object.defineProperty(globalThis, 'document', {
          value: undefined,
          configurable: true,
          writable: true,
        });
        const staleRec = createCanvasRecorder();
        access.drawCachedBattleBackdrop(staleRec.ctx, VIEWPORT.width, VIEWPORT.height);
        expect(staleRec.drawImageSources).not.toContain(recoveredBg);
        expect(staleRec.saveDepth()).toBe(0);
      } finally {
        if (savedDoc !== undefined) {
          Object.defineProperty(globalThis, 'document', savedDoc);
        }
      }

      // (d) [P2-1] settlementBackdropCanvas resize + null-context + degenerate dimensions (0,0 / NaN,720)
      const readSettlement = (): FakeElement | null => access.settlementBackdropCanvas;
      const setRec = createCanvasRecorder();
      access.settlementOverlay = null;
      access.settlementBackdropCanvas = null;
      access.settlementBackdropKey = '';
      access.renderSettlementStage(
        setRec.ctx,
        { ...access.currentVm, phase: 'victory' },
        VIEWPORT.width,
        VIEWPORT.height,
      );
      const s1 = readSettlement();
      expect(s1).not.toBeNull();
      expect(s1!.width).toBe(VIEWPORT.width);
      expect(s1!.height).toBe(VIEWPORT.height);

      s1!.getContext = () => null;
      access.renderSettlementStage(
        setRec.ctx,
        { ...access.currentVm, phase: 'victory' },
        1024,
        640,
      );
      expect(readSettlement()).toBeNull();
      expect(access.settlementBackdropKey).toBe('');
      expect(s1!.width).toBe(0);
      expect(s1!.height).toBe(0);

      // Re-bake recovers cleanly at 1024x640
      access.renderSettlementStage(
        setRec.ctx,
        { ...access.currentVm, phase: 'victory' },
        1024,
        640,
      );
      const s2 = readSettlement();
      expect(s2).not.toBeNull();
      expect(s2).not.toBe(s1);
      expect(s2!.width).toBe(1024);
      expect(s2!.height).toBe(640);

      // Degenerate dimensions (0, 0) & (NaN, 720) must detach/zero cached canvas with zero non-finite ops
      const degSetRec = createCanvasRecorder();
      access.renderSettlementStage(
        degSetRec.ctx,
        { ...access.currentVm, phase: 'victory' },
        0,
        0,
      );
      expect(readSettlement()).toBeNull();
      expect(s2!.width).toBe(0);
      expect(s2!.height).toBe(0);
      access.renderSettlementStage(
        degSetRec.ctx,
        { ...access.currentVm, phase: 'victory' },
        Number.NaN,
        720,
      );
      expect(degSetRec.nonFinite).toEqual([]);
      expect(degSetRec.saveDepth()).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('[P1-C] unwinds saveDepth === 0 and resets lineDash === [] on mid-draw stroke() throws in reticles, drawEncounterFloorRing (plus tileSize <= 0 guard), and renderBattleStage', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91023' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const battle = makeBattleView();
      const foeEntry = {
        unit: battle.foes[0]!,
        slotIndex: 0,
        pos: { x: 790, y: 312 },
        size: 112,
        isFront: true,
      };
      const backAllyEntry = {
        unit: battle.allies[1]!,
        slotIndex: 1,
        pos: { x: 256, y: 334 },
        size: 84,
        isFront: false,
      };

      // (a) Reticles throw mid-stroke on solid stroke #1 (drawCornerBrackets) AND while dashed lineDash is active
      for (const invoke of [
        (ctx: CanvasRenderingContext2D) => access.drawTargetLockReticle(ctx, foeEntry),
        (ctx: CanvasRenderingContext2D) => access.drawBackAllyHoverReticle(ctx, backAllyEntry),
        (ctx: CanvasRenderingContext2D) => access.drawBackSnipeIndicator(ctx, foeEntry),
      ] as const) {
        const solidThrowRec = createCanvasRecorder({ throwOnStrokeAtCall: 1 });
        expect(() => invoke(solidThrowRec.ctx)).toThrow('Synthetic stroke failure');
        expect(solidThrowRec.saveDepth()).toBe(0);
        expect(solidThrowRec.currentLineDash()).toEqual([]);

        const dashThrowRec = createCanvasRecorder({ throwOnDashedStroke: true });
        expect(() => invoke(dashThrowRec.ctx)).toThrow('Synthetic dashed stroke failure');
        expect(dashThrowRec.saveDepth()).toBe(0);
        expect(dashThrowRec.currentLineDash()).toEqual([]);
      }

      // (b) drawEncounterFloorRing degenerate bounds (tileSize <= 0 / NaN) + mid-draw stroke throw
      const degRec = createCanvasRecorder();
      access.drawEncounterFloorRing(degRec.ctx, 240, 192, 0, 'common', false);
      access.drawEncounterFloorRing(degRec.ctx, 240, 192, -12, 'boss', true);
      access.drawEncounterFloorRing(degRec.ctx, Number.NaN, 192, 48, 'common', false);
      access.drawEncounterFloorRing(degRec.ctx, 240, Number.POSITIVE_INFINITY, 48, 'common', false);
      expect(degRec.fills).toHaveLength(0);
      expect(degRec.strokes).toHaveLength(0);
      expect(degRec.nonFinite).toEqual([]);
      expect(degRec.saveDepth()).toBe(0);

      const ringThrowRec = createCanvasRecorder({ throwOnStrokeAtCall: 1 });
      expect(() => {
        access.drawEncounterFloorRing(ringThrowRec.ctx, 240, 192, 48, 'common', false);
      }).toThrow('Synthetic stroke failure');
      expect(ringThrowRec.saveDepth()).toBe(0);

      // (c) renderBattleStage mid-draw throws across outer world & nested entrance-reticle/plate scopes
      access.currentVm = { ...access.currentVm, phase: 'battle', battle };
      const stageThrowRec = createCanvasRecorder({ throwOnStrokeAtCall: 1 });
      expect(() => {
        access.renderBattleStage(
          stageThrowRec.ctx,
          battle,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          null,
          false,
        );
      }).toThrow('Synthetic stroke failure');
      expect(stageThrowRec.saveDepth()).toBe(0);

      const activeEntrance = {
        active: true,
        phase: 'settle',
        allySlideX: 0,
        allyBackSlideX: 0,
        foeSlideX: 0,
        foeBackSlideX: 0,
        unitAlpha: 1,
        plateAlpha: 1,
        plateOffsetY: 0,
      };
      const entranceDashThrowRec = createCanvasRecorder({ throwOnDashedStroke: true });
      expect(() => {
        access.renderBattleStage(
          entranceDashThrowRec.ctx,
          battle,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          activeEntrance,
          false,
        );
      }).toThrow('Synthetic dashed stroke failure');
      expect(entranceDashThrowRec.saveDepth()).toBe(0);
      expect(entranceDashThrowRec.currentLineDash()).toEqual([]);

      // (d) [P1-1] Mid-stage throws inside drawFixedTurnOrderRail (outer + inner slot saves),
      //     pills / ribbon / halo text, and renderSettlementStage canvas tablet all unwind to saveDepth === 0
      const richBattle = makeBattleView({
        allies: [
          {
            ...battle.allies[0]!,
            clanTelemetry: {
              corrodeStacks: 0,
              corrodeDefShred: 0,
              corrodeEotDamage: 0,
              sealStacks: 0,
              sealSlow: 0,
              echoStacks: 1,
              pendingEcho: 12,
              emberStacks: 2,
              emberBonusPct: 16,
            },
          },
          battle.allies[1]!,
        ],
        foes: [
          {
            ...battle.foes[0]!,
            clanTelemetry: {
              corrodeStacks: 2,
              corrodeDefShred: 2,
              corrodeEotDamage: 14,
              sealStacks: 0,
              sealSlow: 0,
              echoStacks: 0,
              pendingEcho: 0,
              emberStacks: 0,
              emberBonusPct: 0,
            },
          },
          battle.foes[1]!,
        ],
      });
      access.currentVm = { ...access.currentVm, phase: 'battle', battle: richBattle };

      // Throws on stroke #1, #2, #3 inside drawFixedTurnOrderRail hit outer + both per-slot ctx.save() frames
      for (const callIdx of [1, 2, 3] as const) {
        const railThrowRec = createCanvasRecorder({ throwOnStrokeAtCall: callIdx });
        expect(() => {
          access.drawFixedTurnOrderRail(railThrowRec.ctx, richBattle, richBattle.foes[0]!, true);
        }).toThrow('Synthetic stroke failure');
        expect(railThrowRec.saveDepth()).toBe(0);
      }

      // Throw on strokeText hits drawHaloText inside back-ally key badge / pills / ribbon during renderBattleStage
      const haloThrowRec = createCanvasRecorder({ throwOnStrokeText: true });
      expect(() => {
        access.renderBattleStage(
          haloThrowRec.ctx,
          richBattle,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          null,
          false,
        );
      }).toThrow('Synthetic strokeText failure');
      expect(haloThrowRec.saveDepth()).toBe(0);

      // Throw on stroke inside renderSettlementStage canvas tablet fallback (pre-baked backdrop isolates tablet strokes)
      const warmSetRec = createCanvasRecorder();
      access.settlementOverlay = null;
      access.renderSettlementStage(
        warmSetRec.ctx,
        { ...access.currentVm, phase: 'gameover' },
        VIEWPORT.width,
        VIEWPORT.height,
      );
      const tabletThrowRec = createCanvasRecorder({ throwOnStrokeAtCall: 1 });
      expect(() => {
        access.renderSettlementStage(
          tabletThrowRec.ctx,
          { ...access.currentVm, phase: 'gameover' },
          VIEWPORT.width,
          VIEWPORT.height,
        );
      }).toThrow('Synthetic stroke failure');
      expect(tabletThrowRec.saveDepth()).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('[P2-A] renders full procedural creature geometry (not a single fallback ink oval) in drawBattleUnitWithPedestal when ctx.ellipse is omitted', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91024' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const battle = makeBattleView();
      const noEllipseRec = createCanvasRecorder({ omitEllipse: true });
      access.drawBattleUnitWithPedestal(noEllipseRec.ctx, {
        unit: battle.allies[0]!,
        slotIndex: 0,
        pos: { x: 420, y: 312 },
        size: 112,
        isFront: true,
      });

      expect(noEllipseRec.ellipseCalls).toHaveLength(0);
      expect(noEllipseRec.saveDepth()).toBe(0);
      expect(noEllipseRec.maxShadowBlur()).toBe(0);
      expect(noEllipseRec.nonFinite).toEqual([]);
      // Procedural creature renderer produces curved silhouette geometry & multi-part fills/strokes
      expect(noEllipseRec.bezierCalls()).toBeGreaterThan(0);
      expect(noEllipseRec.fills.length).toBeGreaterThanOrEqual(10);
      expect(noEllipseRec.strokes.length).toBeGreaterThanOrEqual(4);
    } finally {
      scene.dispose();
    }
  });

  it('[P1-1a] handles bossStage === null/primitive across renderBattleStage, drawBattleDuelingDais & redrawStage without throwing or drawing boss altar crest', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91025' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const bossAltarCrestStroke = withAlpha(PALETTE.amberMuted, 0.28);
      const bossChargeHaloStroke = withAlpha(PALETTE.dangerCoral, 0.14);

      for (const badBossStage of [null, 'none', 0, []] as const) {
        const badBossBattle = makeBattleView({
          isBoss: false,
          bossStage: badBossStage as unknown as BattleView['bossStage'],
        });
        const rec = createCanvasRecorder();
        expect(() => {
          access.renderBattleStage(rec.ctx, badBossBattle, VIEWPORT.width, VIEWPORT.height, false);
        }).not.toThrow();
        expect(rec.strokes.some((s) => s.strokeStyle === bossAltarCrestStroke)).toBe(false);
        expect(rec.strokes.some((s) => s.strokeStyle === bossChargeHaloStroke)).toBe(false);
        expect(rec.saveDepth()).toBe(0);
        expect(rec.nonFinite).toEqual([]);
      }

      // redrawStage with active 'arrive' entrance & bannerAlpha > 0.01 must NOT throw on bossStage: null
      const nullBossBattle = makeBattleView({
        isBoss: false,
        bossStage: null as unknown as BattleView['bossStage'],
      });
      const redrawRec = createCanvasRecorder();
      let refreshed = 0;
      const origEntrance = access.battleEntrance;
      access.stageCtx = redrawRec.ctx;
      access.stageTexture = {
        refresh() {
          refreshed += 1;
        },
      };
      access.currentVm = { ...access.currentVm, phase: 'battle', battle: nullBossBattle };
      access.battleEntrance = {
        getSnapshot: () => ({
          active: true,
          renderScene: 'battle',
          phase: 'arrive',
          bannerAlpha: 0.85,
          plateAlpha: 1,
          plateOffsetY: 0,
          unitAlpha: 1,
          allySlideX: 0,
          allyBackSlideX: 0,
          foeSlideX: 0,
          foeBackSlideX: 0,
          cameraZoom: 1,
          cameraFocusX: 0,
          cameraFocusY: 0,
          enemyWorldPos: { x: 0, y: 0 },
        }),
        drawOverlay: () => {},
      };
      try {
        expect(() => access.redrawStage()).not.toThrow();
      } finally {
        access.battleEntrance = origEntrance;
      }
      expect(refreshed).toBe(1);
      expect(redrawRec.strokes.some((s) => s.strokeStyle === bossAltarCrestStroke)).toBe(false);
      expect(redrawRec.saveDepth()).toBe(0);
      expect(redrawRec.nonFinite).toEqual([]);
    } finally {
      scene.dispose();
    }
  });

  it('[P1-1b] rejects charging bossStage.hp === Infinity/NaN for dais charge halo and sanitizes non-finite animTimeSec without NaN globalAlpha', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91027' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const bossChargeHaloStroke = withAlpha(PALETTE.dangerCoral, 0.14);
      const bossFront = makeUnit({
        instanceId: 'foe_boss_p1_1',
        speciesId: 'corrode_abyss',
        name: '渊蚀兽',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        isActive: true,
        isBoss: true,
        hp: 180,
        maxHp: 220,
      });
      const chargingBossStageBase = {
        archetypeId: 'f3_abyss' as const,
        bossName: '渊蚀兽',
        bossTitle: '渊蚀守坛',
        clan: 'corrode' as const,
        element: 'water' as const,
        hp: 180,
        maxHp: 220,
        shield: 10,
        phase: 2 as const,
        maxPhases: 2 as const,
        phaseTitle: '渊潮凝盾',
        phaseThresholdsBp: [5000],
        weakness: 0,
        enrageStacks: 0,
        effectiveHostility: 20,
        charge: {
          ultimateId: 'abyss_deluge',
          ultimateName: '渊潮覆坛',
          element: 'water' as const,
          remainingTurns: 1,
          interruptLabel: '打断：击破护盾',
          targetSummary: '全阵',
          estimatedPower: 26,
        },
        intentSummary: null,
      };

      const controlChargingBattle = makeBattleView({
        isBoss: true,
        foes: [bossFront],
        bossStage: chargingBossStageBase,
      });
      access.reducedMotion = false;
      access.reducedStimulus = false;
      access.elapsedSec = 0.5;
      const controlRec = createCanvasRecorder();
      access.renderBattleStage(controlRec.ctx, controlChargingBattle, VIEWPORT.width, VIEWPORT.height, false);
      expect(controlRec.strokes.some((s) => s.strokeStyle === bossChargeHaloStroke)).toBe(true);

      for (const nonFiniteHp of [Number.POSITIVE_INFINITY, Number.NaN, Number.NEGATIVE_INFINITY]) {
        const badHpBattle = makeBattleView({
          isBoss: true,
          foes: [bossFront],
          bossStage: { ...chargingBossStageBase, hp: nonFiniteHp },
        });
        const badHpRec = createCanvasRecorder();
        access.renderBattleStage(badHpRec.ctx, badHpBattle, VIEWPORT.width, VIEWPORT.height, false);
        expect(badHpRec.strokes.some((s) => s.strokeStyle === bossChargeHaloStroke)).toBe(false);
        expect(badHpRec.saveDepth()).toBe(0);
        expect(badHpRec.nonFinite).toEqual([]);
      }

      for (const badTime of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        access.reducedMotion = false;
        access.reducedStimulus = false;
        access.elapsedSec = badTime;
        const badTimeRec = createCanvasRecorder();
        access.renderBattleStage(badTimeRec.ctx, controlChargingBattle, VIEWPORT.width, VIEWPORT.height, false);
        const haloStroke = badTimeRec.strokes.find((s) => s.strokeStyle === bossChargeHaloStroke);
        expect(haloStroke).toBeDefined();
        expect(Number.isFinite(haloStroke!.globalAlpha)).toBe(true);
        expect(haloStroke!.globalAlpha).toBeGreaterThan(0);
        expect(haloStroke!.globalAlpha).toBeLessThanOrEqual(1);
        expect(badTimeRec.saveDepth()).toBe(0);
        expect(badTimeRec.nonFinite).toEqual([]);
      }
    } finally {
      scene.dispose();
    }
  });

  it('[P1-1c] composes finite baseAlpha=1 without NaN in drawBattleDuelingDais & renderBattleStage entrance plates when ctx.globalAlpha === undefined (even on non-stacking mocks)', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91028' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const bossChargeHaloStroke = withAlpha(PALETTE.dangerCoral, 0.14);
      const bossFront = makeUnit({
        instanceId: 'foe_boss_p1_1c',
        speciesId: 'corrode_abyss',
        name: '渊蚀兽',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        isActive: true,
        isBoss: true,
        hp: 180,
        maxHp: 220,
      });
      const chargingBattle = makeBattleView({
        isBoss: true,
        foes: [bossFront],
        bossStage: {
          archetypeId: 'f3_abyss' as const,
          bossName: '渊蚀兽',
          bossTitle: '渊蚀守坛',
          clan: 'corrode' as const,
          element: 'water' as const,
          hp: 180,
          maxHp: 220,
          shield: 10,
          phase: 2 as const,
          maxPhases: 2 as const,
          phaseTitle: '渊潮凝盾',
          phaseThresholdsBp: [5000],
          weakness: 0,
          enrageStacks: 0,
          effectiveHostility: 20,
          charge: {
            ultimateId: 'abyss_deluge',
            ultimateName: '渊潮覆坛',
            element: 'water' as const,
            remainingTurns: 1,
            interruptLabel: '打断：击破护盾',
            targetSummary: '全阵',
            estimatedPower: 26,
          },
          intentSummary: null,
        },
      });
      access.reducedMotion = false;
      access.reducedStimulus = false;
      access.elapsedSec = 0.4;
      const undefAlphaRec = createCanvasRecorder({
        initialGlobalAlphaUndefined: true,
        nonStackingSaveRestore: true,
      });
      const activeEntrance = {
        active: true,
        phase: 'settle',
        allySlideX: 0,
        allyBackSlideX: 0,
        foeSlideX: 0,
        foeBackSlideX: 0,
        unitAlpha: 0.8,
        plateAlpha: 0.65,
        plateOffsetY: 6,
      };
      access.renderBattleStage(
        undefAlphaRec.ctx,
        chargingBattle,
        VIEWPORT.width,
        VIEWPORT.height,
        false,
        activeEntrance,
        false,
      );
      const haloUndef = undefAlphaRec.strokes.find((s) => s.strokeStyle === bossChargeHaloStroke);
      expect(haloUndef).toBeDefined();
      expect(Number.isFinite(haloUndef!.globalAlpha)).toBe(true);
      expect(undefAlphaRec.nonFinite).toEqual([]);
      expect(undefAlphaRec.saveDepth()).toBe(0);
      expect(undefAlphaRec.ctx.globalAlpha).toBe(1);
    } finally {
      scene.dispose();
    }
  });

  it('[P2-1a] guards drawBattleUnitWithPedestal against size <= 0, NaN, non-finite pos, and malformed unit/entry with zero draw ops & zero NaN', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91026' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const battle = makeBattleView();
      const validUnit = makeUnit({
        ...battle.allies[0]!,
        shield: 18,
      });

      const invalidEntries: ReadonlyArray<unknown> = [
        null,
        undefined,
        { unit: null, slotIndex: 0, pos: { x: 420, y: 312 }, size: 112, isFront: true },
        { unit: 'bad-unit', slotIndex: 0, pos: { x: 420, y: 312 }, size: 112, isFront: true },
        { unit: [], slotIndex: 0, pos: { x: 420, y: 312 }, size: 112, isFront: true },
        { unit: validUnit, slotIndex: 0, pos: null, size: 112, isFront: true },
        { unit: validUnit, slotIndex: 0, pos: { x: Number.NaN, y: 312 }, size: 112, isFront: true },
        { unit: validUnit, slotIndex: 0, pos: { x: 420, y: Number.POSITIVE_INFINITY }, size: 112, isFront: true },
        { unit: validUnit, slotIndex: 0, pos: { x: 420, y: 312 }, size: 0, isFront: true },
        { unit: validUnit, slotIndex: 0, pos: { x: 420, y: 312 }, size: -32, isFront: true },
        { unit: validUnit, slotIndex: 0, pos: { x: 420, y: 312 }, size: Number.NaN, isFront: true },
        { unit: validUnit, slotIndex: 0, pos: { x: 420, y: 312 }, size: Number.POSITIVE_INFINITY, isFront: true },
      ];

      for (const badEntry of invalidEntries) {
        const rec = createCanvasRecorder();
        expect(() => {
          access.drawBattleUnitWithPedestal(
            rec.ctx,
            badEntry as Parameters<SceneAccess['drawBattleUnitWithPedestal']>[1],
          );
        }).not.toThrow();
        expect(rec.fills).toHaveLength(0);
        expect(rec.strokes).toHaveLength(0);
        expect(rec.nonFinite).toEqual([]);
        expect(rec.saveDepth()).toBe(0);
      }
    } finally {
      scene.dispose();
    }
  });

  it('[P2-1b] composes finite baseAlpha=1 in drawBattleUnitWithPedestal across underlay aura, body & overlay aura when ctx.globalAlpha === undefined', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91029' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const battle = makeBattleView();
      const shieldedUnit = makeUnit({
        ...battle.allies[0]!,
        shield: 18,
      });

      const undefAlphaRec = createCanvasRecorder({
        initialGlobalAlphaUndefined: true,
        nonStackingSaveRestore: true,
      });
      access.drawBattleUnitWithPedestal(undefAlphaRec.ctx, {
        unit: shieldedUnit,
        slotIndex: 0,
        pos: { x: 420, y: 312 },
        size: 112,
        isFront: true,
      });
      expect(undefAlphaRec.nonFinite).toEqual([]);
      expect(undefAlphaRec.saveDepth()).toBe(0);
      expect(undefAlphaRec.fills.length).toBeGreaterThan(0);
      expect(undefAlphaRec.strokes.length).toBeGreaterThan(0);
      expect(undefAlphaRec.ctx.globalAlpha).toBe(1);
    } finally {
      scene.dispose();
    }
  });

  it('[62ab881f P2-1] handles undefined/throwing getContext, null createElement & degraded spotlight gradients across all 5 cache helpers', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91030' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const battle = makeBattleView();
      const origCreate = document.createElement.bind(document);

      // (a) ensureBattleSpotlightCanvas: undefined getContext, throwing getContext, & degraded ctx (no clearRect, null linear, broken radial)
      for (const mode of ['undef', 'throw'] as const) {
        const badSpot = new FakeElement('canvas');
        badSpot.getContext = (
          mode === 'undef'
            ? () => undefined
            : () => {
                throw new Error('Synthetic spotlight getContext failure');
              }
        ) as unknown as FakeElement['getContext'];
        const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
          tag.toLowerCase() === 'canvas' ? (badSpot as unknown as HTMLElement) : origCreate(tag),
        );
        try {
          access.battleSpotlightCanvas = null;
          let result: FakeElement | null = badSpot;
          expect(() => {
            result = access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
          }).not.toThrow();
          expect(result).toBeNull();
          expect(access.battleSpotlightCanvas).toBeNull();
          expect(badSpot.width).toBe(0);
          expect(badSpot.height).toBe(0);
        } finally {
          spy.mockRestore();
        }
      }

      const degradedSpot = new FakeElement('canvas', {
        omitClearRect: true,
        nullLinearGradient: true,
        brokenRadialGradient: true,
      });
      const degradedSpotSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
        tag.toLowerCase() === 'canvas' ? (degradedSpot as unknown as HTMLElement) : origCreate(tag),
      );
      try {
        access.battleSpotlightCanvas = null;
        let result: FakeElement | null = null;
        expect(() => {
          result = access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
        }).not.toThrow();
        expect(result).toBe(degradedSpot);
        expect(degradedSpot.recorder!.saveDepth()).toBe(0);
        expect(
          degradedSpot.recorder!.fillRects.some(
            (r) => r.fillStyle === withAlpha(PALETTE.bgAbyss, 0.82),
          ),
        ).toBe(true);
      } finally {
        degradedSpotSpy.mockRestore();
      }

      // Hostile width setter throwing on 0 during cleanup must still zero height via independent try/catch
      const hostileSpot = new FakeElement('canvas');
      let hostileW = 0;
      Object.defineProperty(hostileSpot, 'width', {
        get: () => hostileW,
        set: (v: number) => {
          if (v === 0) throw new Error('Hostile width=0 setter');
          hostileW = v;
        },
        configurable: true,
      });
      hostileSpot.getContext = (() => undefined) as unknown as FakeElement['getContext'];
      const hostileSpotSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
        tag.toLowerCase() === 'canvas' ? (hostileSpot as unknown as HTMLElement) : origCreate(tag),
      );
      try {
        access.battleSpotlightCanvas = null;
        expect(() => access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).not.toThrow();
        expect(hostileSpot.height).toBe(0);
      } finally {
        hostileSpotSpy.mockRestore();
      }

      // (b) prewarmFloorAssets: undefined getContext, throwing getContext, & null createElement (with prewarmedFloorTag reset so Steps 3 & 4 execute)
      for (const mode of ['undef', 'throw', 'nullEl'] as const) {
        const madeCanvases: FakeElement[] = [];
        const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
          if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
          if (mode === 'nullEl') return null as unknown as HTMLElement;
          const el = new FakeElement('canvas');
          el.getContext = (
            mode === 'undef'
              ? () => undefined
              : () => {
                  throw new Error('Synthetic prewarm getContext failure');
                }
          ) as unknown as FakeElement['getContext'];
          madeCanvases.push(el);
          return el as unknown as HTMLElement;
        });
        try {
          access.stageCtx = null;
          access.battleSpotlightCanvas = null;
          access.battleBackdropCanvas = null;
          access.battleBackdropKey = '';
          access.gpuWarmupCanvas = null;
          access.fontAtlasPrewarmed = false;
          access.prewarmedFloorTag = '';
          access.railSpriteCache.clear();
          expect(() => access.prewarmFloorAssets()).not.toThrow();
          expect(access.battleBackdropCanvas).toBeNull();
          expect(access.fontAtlasPrewarmed).toBe(true);
          if (mode !== 'nullEl') {
            expect(madeCanvases.length).toBeGreaterThanOrEqual(4);
          }
          for (const el of madeCanvases) {
            expect(el.width).toBe(0);
            expect(el.height).toBe(0);
          }
        } finally {
          spy.mockRestore();
        }
      }

      // (c) bakeBattleBackdropCanvas + drawCachedBattleBackdrop fallback on undefined / throwing getContext
      for (const mode of ['undef', 'throw'] as const) {
        const badBg = new FakeElement('canvas');
        badBg.getContext = (
          mode === 'undef'
            ? () => undefined
            : () => {
                throw new Error('Synthetic backdrop getContext failure');
              }
        ) as unknown as FakeElement['getContext'];
        const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
          tag.toLowerCase() === 'canvas' ? (badBg as unknown as HTMLElement) : origCreate(tag),
        );
        try {
          access.battleBackdropCanvas = null;
          access.battleBackdropKey = '';
          let baked = true;
          expect(() => {
            baked = access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
          }).not.toThrow();
          expect(baked).toBe(false);
          expect(access.battleBackdropCanvas).toBeNull();
          expect(badBg.width).toBe(0);
          expect(badBg.height).toBe(0);

          const fallbackRec = createCanvasRecorder();
          expect(() => {
            access.drawCachedBattleBackdrop(fallbackRec.ctx, VIEWPORT.width, VIEWPORT.height);
          }).not.toThrow();
          expect(
            fallbackRec.fillRects.some((r) => r.fillStyle === withAlpha(PALETTE.bgAbyss, 0.82)),
          ).toBe(true);
        } finally {
          spy.mockRestore();
        }
      }

      // (d) drawFixedTurnOrderRail: null createElement, undefined getContext, & throwing getContext zero badgeCanvas & fall back to direct drawCreatureScratch
      for (const mode of ['nullEl', 'undef', 'throw'] as const) {
        const madeBadges: FakeElement[] = [];
        const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
          if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
          if (mode === 'nullEl') return null as unknown as HTMLElement;
          const badge = new FakeElement('canvas');
          badge.getContext = (
            mode === 'undef'
              ? () => undefined
              : () => {
                  throw new Error('Synthetic rail badge getContext failure');
                }
          ) as unknown as FakeElement['getContext'];
          madeBadges.push(badge);
          return badge as unknown as HTMLElement;
        });
        try {
          access.railSpriteCache.clear();
          const railRec = createCanvasRecorder();
          expect(() => {
            access.drawFixedTurnOrderRail(railRec.ctx, battle, battle.foes[0]!, false);
          }).not.toThrow();
          expect(access.railSpriteCache.size).toBe(0);
          expect(railRec.bezierCalls()).toBeGreaterThan(0);
          expect(railRec.saveDepth()).toBe(0);
          for (const badge of madeBadges) {
            expect(badge.width).toBe(0);
            expect(badge.height).toBe(0);
          }
        } finally {
          spy.mockRestore();
        }
      }

      // (e) renderSettlementStage: undefined & throwing getContext zero offscreen cache & fall back to direct viewport + SETTLEMENT_VEIL_FILL
      const settlementVeilFill = withAlpha(PALETTE.bgAbyss, 0.78);
      for (const mode of ['undef', 'throw'] as const) {
        const badSet = new FakeElement('canvas');
        badSet.getContext = (
          mode === 'undef'
            ? () => undefined
            : () => {
                throw new Error('Synthetic settlement getContext failure');
              }
        ) as unknown as FakeElement['getContext'];
        const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string) =>
          tag.toLowerCase() === 'canvas' ? (badSet as unknown as HTMLElement) : origCreate(tag),
        );
        try {
          access.settlementOverlay = null;
          access.settlementBackdropCanvas = null;
          access.settlementBackdropKey = '';
          const setRec = createCanvasRecorder();
          expect(() => {
            access.renderSettlementStage(
              setRec.ctx,
              { ...access.currentVm, phase: 'victory' },
              VIEWPORT.width,
              VIEWPORT.height,
            );
          }).not.toThrow();
          expect(access.settlementBackdropCanvas).toBeNull();
          expect(badSet.width).toBe(0);
          expect(badSet.height).toBe(0);
          expect(setRec.fillRects.some((r) => r.fillStyle === settlementVeilFill)).toBe(true);
          expect(setRec.saveDepth()).toBe(0);
        } finally {
          spy.mockRestore();
        }
      }
    } finally {
      scene.dispose();
    }
  });

  it('[62ab881f P2-3] unwinds redrawStage outer & GPU-warmup ctx.save() blocks and contains throwing warmup drawImage without leaking globalAlpha or saveDepth', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91031' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const battle = makeBattleView();
      const warmCanvas = new FakeElement('canvas');
      warmCanvas.width = 640;
      warmCanvas.height = 360;
      const bgCanvas = new FakeElement('canvas');
      bgCanvas.width = VIEWPORT.width;
      bgCanvas.height = VIEWPORT.height;
      const spotCanvas = new FakeElement('canvas');
      spotCanvas.width = VIEWPORT.width;
      spotCanvas.height = VIEWPORT.height;

      // (a) Throwing drawImage during gpuWarmupReleaseFrames > 0 must not abort frame, leak saveDepth, or leak globalAlpha=0.01
      for (const nonStacking of [false, true] as const) {
        const warmupThrowRec = createCanvasRecorder({
          nonStackingSaveRestore: nonStacking,
          throwOnDrawImage: (src) => src === warmCanvas || src === bgCanvas || src === spotCanvas,
        });
        let refreshed = 0;
        access.stageCtx = warmupThrowRec.ctx;
        access.stageTexture = {
          refresh() {
            refreshed += 1;
          },
        };
        access.gpuWarmupCanvas = warmCanvas;
        access.battleBackdropCanvas = bgCanvas;
        access.battleSpotlightCanvas = spotCanvas;
        access.gpuWarmupReleaseFrames = 2;
        access.currentVm = { ...access.currentVm, phase: 'explore' };

        let alphaAtExploreEntry = -1;
        const origRenderExplore = access.renderExploreStage.bind(scene);
        const exploreSpy = vi
          .spyOn(access, 'renderExploreStage')
          .mockImplementation((ctx, vm, w, h) => {
            alphaAtExploreEntry = ctx.globalAlpha;
            origRenderExplore(ctx, vm, w, h);
          });
        try {
          expect(() => access.redrawStage()).not.toThrow();
        } finally {
          exploreSpy.mockRestore();
        }
        expect(refreshed).toBe(1);
        expect(warmupThrowRec.saveDepth()).toBe(0);
        expect(alphaAtExploreEntry).toBe(1);
        if (!nonStacking) {
          expect(warmupThrowRec.ctx.globalAlpha).toBe(1);
        }
      }

      // (b) Mid-stage throw inside renderBattleStage unwinds outer redrawStage ctx.save() to saveDepth === 0
      const outerThrowRec = createCanvasRecorder({ throwOnStrokeAtCall: 1 });
      access.stageCtx = outerThrowRec.ctx;
      access.stageTexture = { refresh() {} };
      access.gpuWarmupReleaseFrames = 0;
      access.currentVm = { ...access.currentVm, phase: 'battle', battle };

      expect(() => access.redrawStage()).toThrow('Synthetic stroke failure');
      expect(outerThrowRec.saveDepth()).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('[74b47c4e] maintains bossStage: null/malformed parity in updatePresentationState outro view and triggerFeedbackForStep', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91032' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const baseRun =
        access.runState ??
        createRun(91032, {
          starterParty: [{ speciesId: 'echo_eave' }],
          content: CONTENT_PACK,
        });

      // (a) updatePresentationState outro view with prevBattleView.bossStage === null / 'none' & fainted foe
      for (const badBossStage of [null, 'none', []] as const) {
        const prevBattleView = makeBattleView({
          isBoss: false,
          bossStage: badBossStage as unknown as BattleView['bossStage'],
        });
        const prevState: RunState = {
          ...baseRun,
          phase: 'battle',
        };
        const nextState: RunState = {
          ...baseRun,
          phase: 'explore',
          pendingBattleReward: undefined,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'ally_front',
              targetUid: 'foe_front',
              skillId: 'strike',
              damage: 72,
              relation: 'neutral',
              isCrit: false,
              blockedByShield: 0,
            },
            {
              type: 'unit_fainted',
              uid: 'foe_front',
              side: 'enemy',
            },
          ],
        };

        access.battleOutroView = null;
        expect(() => {
          access.updatePresentationState(
            { type: 'use_skill', skillIndex: 0 },
            prevState,
            nextState,
            prevBattleView,
          );
        }).not.toThrow();
        expect(access.battleOutroView).not.toBeNull();
        expect(access.battleOutroView!.bossStage).toBeUndefined();
      }

      // (b) triggerFeedbackForStep with bossStage === null / 'none' / non-finite hp must not throw and sets bossHudActive === false
      const bossHudSpy = vi.spyOn(access.vfx, 'setBossHudActive');
      try {
        for (const badBossStage of [null, 'none', []] as const) {
          bossHudSpy.mockClear();
          const badBattle = makeBattleView({
            isBoss: false,
            bossStage: badBossStage as unknown as BattleView['bossStage'],
          });
          const stepVm: UiViewModel = {
            ...access.currentVm,
            phase: 'battle',
            battle: badBattle,
          };
          expect(() => {
            access.triggerFeedbackForStep(
              { ...baseRun, phase: 'battle', lastEvents: [] },
              stepVm,
              null,
            );
          }).not.toThrow();
          expect(bossHudSpy).toHaveBeenCalledWith(false);
        }

        // Non-finite bossStage.hp with non-boss primaryFoe matches renderBattleStage showBossHudBar === false
        bossHudSpy.mockClear();
        const nonFiniteHpBattle = makeBattleView({
          isBoss: false,
          bossStage: {
            archetypeId: 'f3_abyss',
            bossName: '渊蚀兽',
            bossTitle: '渊蚀守坛',
            clan: 'corrode',
            element: 'water',
            hp: Number.POSITIVE_INFINITY,
            maxHp: 220,
            shield: 0,
            phase: 1,
            maxPhases: 2,
            phaseTitle: '渊潮凝盾',
            phaseThresholdsBp: [5000],
            weakness: 0,
            enrageStacks: 0,
            effectiveHostility: 0,
            charge: null,
            intentSummary: null,
          },
        });
        expect(() => {
          access.triggerFeedbackForStep(
            { ...baseRun, phase: 'battle', lastEvents: [] },
            { ...access.currentVm, phase: 'battle', battle: nonFiniteHpBattle },
            null,
          );
        }).not.toThrow();
        expect(bossHudSpy).toHaveBeenCalledWith(false);
      } finally {
        bossHudSpy.mockRestore();
      }

      // (c) dispatch() preserveBossVictoryOutro treats malformed battleOutroView.bossStage (null/'none') as non-boss and resets bossStageDirector
      const resetSpy = vi.spyOn(access.bossStageDirector, 'reset');
      try {
        for (const badBossStage of [null, 'none'] as const) {
          resetSpy.mockClear();
          access.runState = { ...baseRun, phase: 'explore', lastEvents: [] };
          access.battleOutroView = makeBattleView({
            isBoss: false,
            bossStage: badBossStage as unknown as BattleView['bossStage'],
          });
          access.battleOutroRemainingSec = 0.5;
          expect(() => access.dispatch({ type: 'move', dir: 'right' })).not.toThrow();
          expect(resetSpy).toHaveBeenCalled();
        }
      } finally {
        resetSpy.mockRestore();
      }
    } finally {
      scene.dispose();
    }
  });

  it('[83b670dd P2-1a] hardens measureFontCeilWidth against empty strings, missing/throwing/null/non-finite/non-positive measureText without leaking ctx.font or caching 0', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91033' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      // (a) Empty string returns 0 immediately BEFORE touching ctx.measureText (even if measureText throws)
      const emptyThrowRec = createCanvasRecorder({
        measureTextImpl: () => {
          throw new Error('Should not invoke measureText on empty string');
        },
      });
      emptyThrowRec.ctx.font = '700 22px serif';
      expect(access.measureFontCeilWidth(emptyThrowRec.ctx, '600 13px monospace', '')).toBe(0);
      expect(access.measureMono12CeilWidth(emptyThrowRec.ctx, '')).toBe(0);
      expect(emptyThrowRec.measureTextCalls()).toBe(0);
      expect(emptyThrowRec.ctx.font).toBe('700 22px serif');

      // (b) Throwing measureText degrades cleanly to positive fallback (text.length * 10), restores ctx.font, and lets prompt pills draw cleanly
      const throwingRec = createCanvasRecorder({
        measureTextImpl: () => {
          throw new Error('Synthetic measureText throw');
        },
      });
      throwingRec.ctx.font = '700 22px serif';
      const label = '镇守封印';
      expect(() => {
        const w = access.measureFontCeilWidth(throwingRec.ctx, '600 13px monospace', label);
        expect(w).toBe(label.length * 10);
      }).not.toThrow();
      expect(throwingRec.ctx.font).toBe('700 22px serif');

      expect(() => {
        access.drawStairsPromptPill(throwingRec.ctx, VIEWPORT.width, true);
        access.drawSanctuaryPromptPill(throwingRec.ctx, VIEWPORT.width);
      }).not.toThrow();
      expect(throwingRec.nonFinite).toEqual([]);
      expect(throwingRec.saveDepth()).toBe(0);

      // (c) Missing or non-function measureText degrades cleanly to positive fallback
      const omittedRec = createCanvasRecorder({ omitMeasureText: true });
      const omitText = '启炉休整';
      expect(access.measureFontCeilWidth(omittedRec.ctx, '600 13px monospace', omitText)).toBe(
        omitText.length * 10,
      );
      const nonFnMeasureCtx = {
        font: '600 13px monospace',
        measureText: 42,
      } as unknown as CanvasRenderingContext2D;
      expect(access.measureFontCeilWidth(nonFnMeasureCtx, '600 13px monospace', omitText)).toBe(
        omitText.length * 10,
      );
      expect(() => {
        access.drawVaultPromptPill(omittedRec.ctx, VIEWPORT.width);
      }).not.toThrow();
      expect(omittedRec.nonFinite).toEqual([]);
      expect(omittedRec.saveDepth()).toBe(0);

      // (d) Null / undefined / missing-width / zero / negative / non-finite measureText results for non-empty strings fall back to positive width and never cache 0
      const degenerateCases: ReadonlyArray<{ readonly label: string; readonly result: unknown }> = [
        { label: 'null', result: null },
        { label: 'undefined', result: undefined },
        { label: 'missing-width', result: {} },
        { label: 'zero-width', result: { width: 0 } },
        { label: 'negative-width', result: { width: -4 } },
        { label: 'nan-width', result: { width: Number.NaN } },
        { label: 'neg-inf-width', result: { width: Number.NEGATIVE_INFINITY } },
      ];
      for (const cfg of degenerateCases) {
        const rec = createCanvasRecorder({
          measureTextImpl: () => cfg.result,
        });
        rec.ctx.font = '500 14px sans-serif';
        const sample = '破开暗室';
        const first = access.measureFontCeilWidth(rec.ctx, '600 13px monospace', sample);
        expect(first, cfg.label).toBe(sample.length * 10);
        expect(first, cfg.label).toBeGreaterThan(0);
        expect(rec.ctx.font, `${cfg.label} font restored`).toBe('500 14px sans-serif');
        // Repeat lookup on same ctx must never return a cached 0/invalid width
        const second = access.measureFontCeilWidth(rec.ctx, '600 13px monospace', sample);
        expect(second, `${cfg.label} cached`).toBe(sample.length * 10);
      }

      // (e) Transient-failure recovery: throwing or zero-width call 1 must NOT poison cache so call 2 recovers & caches real width for call 3
      for (const mode of ['throw', 'zero'] as const) {
        let attempt = 0;
        const recoveryRec = createCanvasRecorder({
          measureTextImpl: () => {
            attempt += 1;
            if (attempt === 1) {
              if (mode === 'throw') {
                throw new Error('Transient measureText failure');
              }
              return { width: 0 };
            }
            return { width: 52.2 };
          },
        });
        const sample = '启封宝匣';
        const w1 = access.measureFontCeilWidth(recoveryRec.ctx, '600 13px monospace', sample);
        expect(w1, `${mode} call 1 fallback`).toBe(sample.length * 10);
        expect(recoveryRec.measureTextCalls(), `${mode} call 1 count`).toBe(1);

        const w2 = access.measureFontCeilWidth(recoveryRec.ctx, '600 13px monospace', sample);
        expect(w2, `${mode} call 2 recovered`).toBe(53);
        expect(recoveryRec.measureTextCalls(), `${mode} call 2 count`).toBe(2);

        const w3 = access.measureFontCeilWidth(recoveryRec.ctx, '600 13px monospace', sample);
        expect(w3, `${mode} call 3 cached`).toBe(53);
        expect(recoveryRec.measureTextCalls(), `${mode} call 3 cache hit`).toBe(2);
      }

      // (f) Null/undefined ctx returns fallback width and measureText-less mocks must NOT evict an existing valid ctx's cached entry
      const validRec = createCanvasRecorder({
        measureTextImpl: () => ({ width: 61.4 }),
      });
      const cachedLabel = '镇守封印';
      expect(access.measureFontCeilWidth(validRec.ctx, '600 13px monospace', cachedLabel)).toBe(62);
      expect(validRec.measureTextCalls()).toBe(1);

      expect(
        access.measureFontCeilWidth(
          null as unknown as CanvasRenderingContext2D,
          '600 13px monospace',
          cachedLabel,
        ),
      ).toBe(cachedLabel.length * 10);
      expect(
        access.measureFontCeilWidth(
          undefined as unknown as CanvasRenderingContext2D,
          '600 13px monospace',
          cachedLabel,
        ),
      ).toBe(cachedLabel.length * 10);
      expect(access.measureFontCeilWidth(omittedRec.ctx, '600 13px monospace', cachedLabel)).toBe(
        cachedLabel.length * 10,
      );
      expect(access.measureFontCeilWidth(nonFnMeasureCtx, '600 13px monospace', cachedLabel)).toBe(
        cachedLabel.length * 10,
      );

      // Valid ctx's cached entry must still be intact with zero extra measureText calls
      expect(access.measureFontCeilWidth(validRec.ctx, '600 13px monospace', cachedLabel)).toBe(62);
      expect(validRec.measureTextCalls()).toBe(1);
    } finally {
      scene.dispose();
    }
  });

  it('[83b670dd P2-1b] unwinds ctx.save()/ctx.restore() to saveDepth === 0 when draw ops throw inside locked-stairs ward ring, Pass C, Pass C2, and all 6 explore prompt/status pills', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91034' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const run = access.runState!;
      const dungeon = run.dungeon;
      const playerX = dungeon.playerPos.x;
      const playerY = dungeon.playerPos.y;
      const stairsIdx = dungeon.stairsPos.y * dungeon.width + dungeon.stairsPos.x;

      // (a) Locked-stairs ward ring (renderExploreStage L15115-L15122): must unwind saveDepth & reset lineDash on throw
      const visibleWithStairs = [...dungeon.visible];
      visibleWithStairs[stairsIdx] = true;
      access.runState = {
        ...run,
        dungeon: {
          ...dungeon,
          stairsUnlocked: false,
          visible: visibleWithStairs,
        },
      };
      const lockedStairsStroke = withAlpha(PALETTE.dangerCoral, 0.85);
      const stairsRingRec = createCanvasRecorder({
        nonStackingSaveRestore: true,
        throwOnStrokePredicate: (info) =>
          info.arc !== null &&
          info.lineDash.length > 0 &&
          info.strokeStyle === lockedStairsStroke,
      });
      expect(() => {
        access.renderExploreStage(stairsRingRec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
      }).toThrow('Synthetic predicate stroke failure');
      expect(stairsRingRec.saveDepth()).toBe(0);
      expect(stairsRingRec.currentLineDash()).toEqual([]);

      // Unlock stairs on snapshot so subsequent Pass C / Pass C2 renders reach Pass C/C2 cleanly
      access.runState = {
        ...run,
        dungeon: {
          ...dungeon,
          stairsUnlocked: true,
        },
      };

      // (b) Pass C: player step-glide wake (L15523-L15531)
      access.reducedMotion = false;
      access.reducedStimulus = false;
      access.shrineBurst = null;
      access.playerGlideFrom = { x: playerX - 1, y: playerY };
      access.playerGlideTo = { x: playerX, y: playerY };
      access.playerGlideElapsedSec = 0.01;
      access.playerGlideDurationSec = 0.2;
      const expectedWakeAlpha = 0.34 * (1 - 0.01 / 0.2);
      const expectedWakeStroke = withAlpha(PALETTE.amberBright, expectedWakeAlpha);
      const passCRec = createCanvasRecorder({
        throwOnStrokePredicate: (info) =>
          info.arc === null &&
          info.pathPoints.length === 2 &&
          info.strokeStyle === expectedWakeStroke,
      });
      expect(() => {
        access.renderExploreStage(passCRec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
      }).toThrow('Synthetic predicate stroke failure');
      expect(passCRec.saveDepth()).toBe(0);

      // (c) Pass C2: shrine burst — both reducedStimulus (L15543-L15554) and animated (L15560-L15571)
      access.playerGlideFrom = null;
      access.playerGlideTo = null;
      access.shrineBurst = { x: playerX, y: playerY, elapsedSec: 0.05, durationSec: 0.5 };

      access.reducedMotion = false;
      access.reducedStimulus = true;
      const calmShrineStroke = withAlpha(PALETTE.jadeBright, 0.62);
      const passC2CalmRec = createCanvasRecorder({
        throwOnStrokePredicate: (info) =>
          info.arc !== null && info.strokeStyle === calmShrineStroke,
      });
      expect(() => {
        access.renderExploreStage(passC2CalmRec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
      }).toThrow('Synthetic predicate stroke failure');
      expect(passC2CalmRec.saveDepth()).toBe(0);

      access.reducedStimulus = false;
      const animShrineAlpha = (1 - 0.05 / 0.5) * 0.88;
      const animShrineStroke = withAlpha(PALETTE.jadeBright, animShrineAlpha);
      const passC2AnimRec = createCanvasRecorder({
        throwOnStrokePredicate: (info) =>
          info.arc !== null && info.strokeStyle === animShrineStroke,
      });
      expect(() => {
        access.renderExploreStage(passC2AnimRec.ctx, access.currentVm, VIEWPORT.width, VIEWPORT.height);
      }).toThrow('Synthetic predicate stroke failure');
      expect(passC2AnimRec.saveDepth()).toBe(0);

      // Restore original runState snapshot
      access.shrineBurst = null;
      access.runState = run;

      // (d) All 6 explore prompt/status pill draw helpers must unwind ctx.save() when stroke() or strokeText() throws
      const sampleScout: NearbyRoamerScoutView = {
        encounterId: 'enc_scout_test',
        speciesId: 'corrode_moss',
        pos: { x: playerX + 1, y: playerY },
        distance: 1,
        tier: 'common',
        isBoss: false,
        isChasing: true,
        discovered: true,
        displayName: '蚀苔兽',
        element: 'water',
        elementLabel: '水',
        matchup: 'advantage',
        tone: 'advantage',
        counterSlotNumber: null,
        matchupTag: '克制',
        label: '蚀苔兽 · 水 · 克制',
      };

      const pillInvokers: ReadonlyArray<{
        readonly name: string;
        readonly draw: (ctx: CanvasRenderingContext2D) => void;
      }> = [
        {
          name: 'drawSanctuaryPromptPill',
          draw: (ctx) => access.drawSanctuaryPromptPill(ctx, VIEWPORT.width),
        },
        {
          name: 'drawAltarPromptPill',
          draw: (ctx) => access.drawAltarPromptPill(ctx, VIEWPORT.width),
        },
        {
          name: 'drawVaultPromptPill',
          draw: (ctx) => access.drawVaultPromptPill(ctx, VIEWPORT.width),
        },
        {
          name: 'drawEncounterStatusPill',
          draw: (ctx) => access.drawEncounterStatusPill(ctx, 420, 200, '追击 · 距2', true, VIEWPORT.width),
        },
        {
          name: 'drawRoamerScoutPill',
          draw: (ctx) =>
            access.drawRoamerScoutPill(
              ctx,
              sampleScout,
              { x: playerX, y: playerY },
              420,
              260,
              48,
              VIEWPORT.width,
              VIEWPORT.height,
              false,
              false,
              false,
            ),
        },
        {
          name: 'drawStairsPromptPill',
          draw: (ctx) => access.drawStairsPromptPill(ctx, VIEWPORT.width, true),
        },
      ];

      for (const pill of pillInvokers) {
        const strokeThrowRec = createCanvasRecorder({ throwOnStrokeAtCall: 1 });
        expect(() => pill.draw(strokeThrowRec.ctx), `${pill.name} throw on stroke`).toThrow(
          'Synthetic stroke failure',
        );
        expect(strokeThrowRec.saveDepth(), `${pill.name} saveDepth after stroke throw`).toBe(0);

        const textThrowRec = createCanvasRecorder({ throwOnStrokeText: true });
        expect(() => pill.draw(textThrowRec.ctx), `${pill.name} throw on strokeText`).toThrow(
          'Synthetic strokeText failure',
        );
        expect(textThrowRec.saveDepth(), `${pill.name} saveDepth after strokeText throw`).toBe(0);
      }
    } finally {
      scene.dispose();
    }
  });

  it('[e72b-P1-1] routes all 6 canvas cleanup paths through zeroCanvasSafe so hostile throwing setters never abort teardown or leave dangling refs', () => {
    const createHostileCanvas = (label: string, mode: 'both' | 'widthOnly' = 'both') => {
      const tracker = { widthSetCalls: 0, heightSetCalls: 0, heightValue: 64 };
      const canvas: Record<string, unknown> = {
        getContext: () => null,
      };
      Object.defineProperty(canvas, 'width', {
        configurable: true,
        get: () => 64,
        set: () => {
          tracker.widthSetCalls += 1;
          throw new Error(`Hostile width setter (${label})`);
        },
      });
      Object.defineProperty(canvas, 'height', {
        configurable: true,
        get: () => tracker.heightValue,
        set: (value: number) => {
          tracker.heightSetCalls += 1;
          if (mode === 'both') {
            throw new Error(`Hostile height setter (${label})`);
          }
          tracker.heightValue = value;
        },
      });
      return {
        canvas: canvas as unknown as FakeElement,
        tracker,
      };
    };

    const createValidCanvas = (w = 28, h = 28): FakeElement => {
      const el = new FakeElement('canvas');
      el.width = w;
      el.height = h;
      return el;
    };

    activeDom = installFakeDom({ search: '?new=1&seed=91035' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      // (a) releaseGpuWarmupCanvas: hostile .width/.height setters must not throw and must null field & reset frame counter
      const hostileWarmup = createHostileCanvas('gpuWarmup-direct', 'widthOnly');
      access.gpuWarmupCanvas = hostileWarmup.canvas;
      access.gpuWarmupReleaseFrames = 3;
      expect(() => access.releaseGpuWarmupCanvas()).not.toThrow();
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(access.gpuWarmupReleaseFrames).toBe(0);
      expect(hostileWarmup.tracker.widthSetCalls).toBe(1);
      expect(hostileWarmup.tracker.heightSetCalls).toBe(1);
      expect(hostileWarmup.tracker.heightValue).toBe(0);

      // (b) releaseSettlementBackdropCanvas: hostile .width/.height setters must not throw and must null field & key
      const hostileSettlementDirect = createHostileCanvas('settlement-direct', 'both');
      access.settlementBackdropCanvas = hostileSettlementDirect.canvas;
      access.settlementBackdropKey = 'settlement-key-1';
      expect(() => access.releaseSettlementBackdropCanvas()).not.toThrow();
      expect(access.settlementBackdropCanvas).toBeNull();
      expect(access.settlementBackdropKey).toBe('');
      expect(hostileSettlementDirect.tracker.widthSetCalls).toBe(1);
      expect(hostileSettlementDirect.tracker.heightSetCalls).toBe(1);

      // (c) openBaseCampFromSettlement: hostile railSpriteCache + settlementBackdropCanvas must not throw, clear map, zero sibling valid badge, and open base camp
      const hostileBaseCampBadge = createHostileCanvas('basecamp-rail', 'both');
      const validBaseCampBadge = createValidCanvas(28, 28);
      const hostileBaseCampSettlement = createHostileCanvas('basecamp-settlement', 'both');
      access.railSpriteCache.clear();
      access.railSpriteCache.set('hostile_basecamp_key', hostileBaseCampBadge.canvas);
      access.railSpriteCache.set('valid_basecamp_key', validBaseCampBadge);
      access.settlementBackdropCanvas = hostileBaseCampSettlement.canvas;
      access.settlementBackdropKey = 'settlement-basecamp';
      access.baseCampOpen = false;
      expect(() => access.openBaseCampFromSettlement()).not.toThrow();
      expect(access.railSpriteCache.size).toBe(0);
      expect(validBaseCampBadge.width).toBe(0);
      expect(validBaseCampBadge.height).toBe(0);
      expect(access.settlementBackdropCanvas).toBeNull();
      expect(access.settlementBackdropKey).toBe('');
      expect(access.baseCampOpen).toBe(true);

      // (d) launchHubRun: hostile railSpriteCache + settlementBackdropCanvas must not throw, evict hostile entry, zero sibling valid badge, and start new run
      const hostileLaunchBadge = createHostileCanvas('launch-rail', 'both');
      const validLaunchBadge = createValidCanvas(28, 28);
      const hostileLaunchSettlement = createHostileCanvas('launch-settlement', 'both');
      access.railSpriteCache.clear();
      access.railSpriteCache.set('hostile_launch_key', hostileLaunchBadge.canvas);
      access.railSpriteCache.set('valid_launch_key', validLaunchBadge);
      access.settlementBackdropCanvas = hostileLaunchSettlement.canvas;
      access.settlementBackdropKey = 'settlement-launch';
      expect(() => access.launchHubRun({ seedOverride: 91036 })).not.toThrow();
      expect(access.railSpriteCache.has('hostile_launch_key')).toBe(false);
      expect(access.railSpriteCache.has('valid_launch_key')).toBe(false);
      expect(validLaunchBadge.width).toBe(0);
      expect(validLaunchBadge.height).toBe(0);
      expect(access.settlementBackdropCanvas).toBeNull();
      expect(access.runState?.seed).toBe(91036);

      // (e) updatePresentationState (floor_descended): hostile railSpriteCache + settlementBackdropCanvas must not throw, clear hostile entry, and zero sibling valid badge
      const prevRun = access.runState!;
      const nextRun: RunState = {
        ...prevRun,
        floor: prevRun.floor + 1,
        lastEvents: [
          {
            type: 'floor_descended',
            floor: prevRun.floor + 1,
            isBossFloor: false,
          },
        ],
      };
      const hostileDescendBadge = createHostileCanvas('descend-rail', 'both');
      const validDescendBadge = createValidCanvas(28, 28);
      const hostileDescendSettlement = createHostileCanvas('descend-settlement', 'both');
      access.railSpriteCache.clear();
      access.railSpriteCache.set('hostile_descend_key', hostileDescendBadge.canvas);
      access.railSpriteCache.set('valid_descend_key', validDescendBadge);
      access.settlementBackdropCanvas = hostileDescendSettlement.canvas;
      access.settlementBackdropKey = 'settlement-descend';
      access.secretRevealBurst = { x: 1, y: 1, elapsedSec: 0.02, durationSec: 0.4 };
      expect(() =>
        access.updatePresentationState({ type: 'descend' }, prevRun, nextRun, null),
      ).not.toThrow();
      expect(access.railSpriteCache.has('hostile_descend_key')).toBe(false);
      expect(access.railSpriteCache.has('valid_descend_key')).toBe(false);
      expect(validDescendBadge.width).toBe(0);
      expect(validDescendBadge.height).toBe(0);
      expect(access.settlementBackdropCanvas).toBeNull();
      expect(access.secretRevealBurst).toBeNull();

      // (f) teardownResources(true): hostile canvases on ALL 5 fields must never throw and MUST reach audio.dispose, dispose*Caches, vfx.clear(true), stageImage.destroy, and textures.remove
      const hostileTeardownBadge = createHostileCanvas('teardown-rail', 'both');
      const validTeardownBadge = createValidCanvas(28, 28);
      const hostileBackdrop = createHostileCanvas('teardown-backdrop', 'both');
      const hostileSpotlight = createHostileCanvas('teardown-spotlight', 'both');
      const hostileTeardownWarmup = createHostileCanvas('teardown-warmup', 'both');
      const hostileTeardownSettlement = createHostileCanvas('teardown-settlement', 'both');

      access.railSpriteCache.clear();
      access.railSpriteCache.set('hostile_teardown_key', hostileTeardownBadge.canvas);
      access.railSpriteCache.set('valid_teardown_key', validTeardownBadge);
      access.battleBackdropCanvas = hostileBackdrop.canvas;
      access.battleBackdropKey = 'battle-bg-teardown';
      access.battleSpotlightCanvas = hostileSpotlight.canvas;
      access.gpuWarmupCanvas = hostileTeardownWarmup.canvas;
      access.gpuWarmupReleaseFrames = 2;
      access.settlementBackdropCanvas = hostileTeardownSettlement.canvas;
      access.settlementBackdropKey = 'settlement-bg-teardown';

      const stageImageDestroySpy = vi.fn();
      access.stageImage = { destroy: stageImageDestroySpy };
      const texturesExistsSpy = vi.spyOn(access.textures, 'exists').mockReturnValue(true);
      const texturesRemoveSpy = vi.spyOn(access.textures, 'remove');
      const audioDisposeSpy = vi.spyOn(access.audio, 'dispose');
      const vfxClearSpy = vi.spyOn(access.vfx, 'clear');

      const tileDisposeMock = vi.mocked(disposeTileCaches);
      const creatureDisposeMock = vi.mocked(disposeCreatureCaches);
      const emblemDisposeMock = vi.mocked(disposeEmblemCaches);
      tileDisposeMock.mockClear();
      creatureDisposeMock.mockClear();
      emblemDisposeMock.mockClear();

      expect(() => access.teardownResources(true)).not.toThrow();

      // All 5 canvas caches detached/cleared and valid sibling badge zeroed
      expect(access.railSpriteCache.size).toBe(0);
      expect(validTeardownBadge.width).toBe(0);
      expect(validTeardownBadge.height).toBe(0);
      expect(access.battleBackdropCanvas).toBeNull();
      expect(access.battleBackdropKey).toBe('');
      expect(access.battleSpotlightCanvas).toBeNull();
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(access.gpuWarmupReleaseFrames).toBe(0);
      expect(access.settlementBackdropCanvas).toBeNull();
      expect(access.settlementBackdropKey).toBe('');

      // Downstream resource teardown MUST have executed completely
      expect(audioDisposeSpy).toHaveBeenCalledTimes(1);
      expect(tileDisposeMock).toHaveBeenCalledTimes(1);
      expect(creatureDisposeMock).toHaveBeenCalledTimes(1);
      expect(emblemDisposeMock).toHaveBeenCalledTimes(1);
      expect(vfxClearSpy).toHaveBeenCalledWith(true);
      expect(stageImageDestroySpy).toHaveBeenCalledTimes(1);
      expect(access.stageImage).toBeNull();
      expect(texturesExistsSpy).toHaveBeenCalledWith('nightcodex-stage');
      expect(texturesRemoveSpy).toHaveBeenCalledWith('nightcodex-stage');

      // (g) Static guard: zero raw canvas .width = 0 or .height = 0 outside zeroCanvasSafe in ExploreScene.ts
      // (exclude non-canvas EncounterStatusBadgeSlot `slot.width = 0` layout resets from [R75-Play-7])
      const sceneSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
        'utf8',
      );
      const rawWidthZeroMatches = sceneSrc.match(/(?<!\bslot)\.width\s*=\s*0\b/g) ?? [];
      const rawHeightZeroMatches = sceneSrc.match(/(?<!\bslot)\.height\s*=\s*0\b/g) ?? [];
      expect(rawWidthZeroMatches).toHaveLength(1);
      expect(rawHeightZeroMatches).toHaveLength(1);
    } finally {
      scene.dispose();
    }
  });

  it('[e72b-P2-6] unwinds renderExploreStage secretRevealBurst ctx.save()/ctx.restore() to saveDepth === 0 when ctx.translate throws or is missing', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91037' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const dungeon = access.runState!.dungeon;
      const playerX = dungeon.playerPos.x;
      const playerY = dungeon.playerPos.y;

      access.reducedMotion = false;
      access.reducedStimulus = false;
      access.secretRevealBurst = {
        x: playerX,
        y: playerY,
        elapsedSec: 0.04,
        durationSec: 0.4,
      };

      // (a) Throwing ctx.translate must still execute finally { ctx.restore(); } so saveDepth === 0
      recordedViewportCalls.length = 0;
      const throwingTranslateRec = createCanvasRecorder({ throwOnTranslate: true });
      expect(() => {
        access.renderExploreStage(
          throwingTranslateRec.ctx,
          access.currentVm,
          VIEWPORT.width,
          VIEWPORT.height,
        );
      }).toThrow('Synthetic translate failure');
      expect(recordedViewportCalls).toHaveLength(0);
      expect(throwingTranslateRec.saveDepth()).toBe(0);

      // (b) Missing ctx.translate must skip the shake translate cleanly (reaching drawDungeonViewport) and keep saveDepth === 0 even if downstream throws
      recordedViewportCalls.length = 0;
      const omittedTranslateRec = createCanvasRecorder({ omitTranslate: true });
      try {
        access.renderExploreStage(
          omittedTranslateRec.ctx,
          access.currentVm,
          VIEWPORT.width,
          VIEWPORT.height,
        );
      } catch {
        // Downstream tile/creature renderers may require ctx.translate; outer shake save must still unwind
      }
      expect(recordedViewportCalls.length).toBeGreaterThanOrEqual(1);
      expect(omittedTranslateRec.saveDepth()).toBe(0);
      expect(omittedTranslateRec.nonFinite).toEqual([]);

      // (c) Normal ctx.translate receives finite shake offsets and balances save/restore
      const normalTranslateRec = createCanvasRecorder();
      expect(() => {
        access.renderExploreStage(
          normalTranslateRec.ctx,
          access.currentVm,
          VIEWPORT.width,
          VIEWPORT.height,
        );
      }).not.toThrow();
      expect(normalTranslateRec.saveDepth()).toBe(0);
      expect(normalTranslateRec.nonFinite).toEqual([]);
      const firstTranslate = normalTranslateRec.translateCalls[0];
      expect(firstTranslate).toBeDefined();
      expect(
        Math.abs(firstTranslate?.x ?? 0) + Math.abs(firstTranslate?.y ?? 0),
      ).toBeGreaterThan(0);
    } finally {
      scene.dispose();
    }
  });

  it('[5f42-P1-2] trips 5-failure offscreen circuit breakers across all 4 runtime cache sites, preserves 1-4 transient recovery, and resets on factory change and teardownResources', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91038' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const battle = makeBattleView();
      const origCreate = document.createElement.bind(document);
      const battleVeilFill = withAlpha(PALETTE.bgAbyss, 0.82);
      const settlementVeilFill = withAlpha(PALETTE.bgAbyss, 0.78);

      // (a) Permanently degraded getContext('2d') => null / throwing / missing getContext across 15 frames on all 4 sites:
      //     strictly <= 5 allocations (exact 5), 0 allocations after trip, all failed canvases zeroed.
      for (const failMode of ['nullCtx', 'throwCtx', 'missingGetContext'] as const) {
        let canvasAllocCount = 0;
        const allocated: FakeElement[] = [];
        const degradedFactory = (tag: string): HTMLElement => {
          if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
          canvasAllocCount += 1;
          const el = new FakeElement('canvas');
          if (failMode === 'nullCtx') {
            el.getContext = () => null;
          } else if (failMode === 'throwCtx') {
            el.getContext = () => {
              throw new Error(`Synthetic degraded ${failMode}`);
            };
          } else {
            (el as unknown as { getContext: unknown }).getContext = undefined;
          }
          allocated.push(el);
          return el as unknown as HTMLElement;
        };
        const spy = vi.spyOn(document, 'createElement').mockImplementation(degradedFactory);

        try {
          // Site 1: ensureBattleSpotlightCanvas
          canvasAllocCount = 0;
          allocated.length = 0;
          access.battleSpotlightCanvas = null;
          for (let frame = 0; frame < 15; frame += 1) {
            expect(access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).toBeNull();
          }
          expect(canvasAllocCount, `spotlight ${failMode} bounded allocs`).toBeLessThanOrEqual(5);
          expect(canvasAllocCount, `spotlight ${failMode} exact threshold`).toBe(5);
          for (const el of allocated) {
            expect(el.width).toBe(0);
            expect(el.height).toBe(0);
          }

          // Site 2: bakeBattleBackdropCanvas / drawCachedBattleBackdrop
          canvasAllocCount = 0;
          allocated.length = 0;
          access.battleBackdropCanvas = null;
          access.battleBackdropKey = '';
          const backdropRec = createCanvasRecorder();
          for (let frame = 0; frame < 15; frame += 1) {
            access.drawCachedBattleBackdrop(backdropRec.ctx, VIEWPORT.width, VIEWPORT.height);
          }
          expect(canvasAllocCount, `backdrop ${failMode} bounded allocs`).toBeLessThanOrEqual(5);
          expect(canvasAllocCount, `backdrop ${failMode} exact threshold`).toBe(5);
          expect(backdropRec.saveDepth()).toBe(0);
          expect(backdropRec.fillRects.filter((r) => r.fillStyle === battleVeilFill).length).toBe(15);
          for (const el of allocated) {
            expect(el.width).toBe(0);
            expect(el.height).toBe(0);
          }

          // Site 3: drawFixedTurnOrderRail
          canvasAllocCount = 0;
          allocated.length = 0;
          access.railSpriteCache.clear();
          const railRec = createCanvasRecorder();
          for (let frame = 0; frame < 15; frame += 1) {
            access.drawFixedTurnOrderRail(railRec.ctx, battle, battle.foes[0]!, false);
          }
          expect(canvasAllocCount, `rail ${failMode} bounded allocs`).toBeLessThanOrEqual(5);
          expect(canvasAllocCount, `rail ${failMode} exact threshold`).toBe(5);
          expect(access.railSpriteCache.size).toBe(0);
          expect(railRec.bezierCalls()).toBeGreaterThan(0);
          expect(railRec.saveDepth()).toBe(0);
          for (const el of allocated) {
            expect(el.width).toBe(0);
            expect(el.height).toBe(0);
          }

          // Site 4: renderSettlementStage
          canvasAllocCount = 0;
          allocated.length = 0;
          access.settlementOverlay = null;
          access.settlementBackdropCanvas = null;
          access.settlementBackdropKey = '';
          const setRec = createCanvasRecorder();
          const victoryVm: UiViewModel = { ...access.currentVm, phase: 'victory' };
          for (let frame = 0; frame < 15; frame += 1) {
            access.renderSettlementStage(setRec.ctx, victoryVm, VIEWPORT.width, VIEWPORT.height);
          }
          expect(canvasAllocCount, `settlement ${failMode} bounded allocs`).toBeLessThanOrEqual(5);
          expect(canvasAllocCount, `settlement ${failMode} exact threshold`).toBe(5);
          expect(access.settlementBackdropCanvas).toBeNull();
          expect(setRec.saveDepth()).toBe(0);
          expect(setRec.fillRects.filter((r) => r.fillStyle === settlementVeilFill).length).toBe(15);
          for (const el of allocated) {
            expect(el.width).toBe(0);
            expect(el.height).toBe(0);
          }
        } finally {
          spy.mockRestore();
        }
      }

      // (b) Transient 1-4 failure recovery WITHOUT teardownResources() and on the SAME createElement factory ref:
      //     4 consecutive failures followed by 1 healthy canvas must recover, cache, AND reset consecutive failure counter.
      {
        let remainingFailures = 0;
        const transientFactory = (tag: string): HTMLElement => {
          if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
          const el = new FakeElement('canvas');
          if (remainingFailures > 0) {
            remainingFailures -= 1;
            el.getContext = () => null;
          }
          return el as unknown as HTMLElement;
        };
        const spy = vi.spyOn(document, 'createElement').mockImplementation(transientFactory);
        try {
          // Site 1: ensureBattleSpotlightCanvas
          remainingFailures = 4;
          access.battleSpotlightCanvas = null;
          for (let i = 0; i < 4; i += 1) {
            expect(access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).toBeNull();
          }
          const recoveredSpot = access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
          expect(recoveredSpot).not.toBeNull();
          expect(access.battleSpotlightCanvas).toBe(recoveredSpot);
          // Counter must have reset on success: another 4 transient failures still recover on attempt 5
          remainingFailures = 4;
          access.battleSpotlightCanvas = null;
          for (let i = 0; i < 4; i += 1) {
            expect(access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).toBeNull();
          }
          expect(access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).not.toBeNull();

          // Site 2: bakeBattleBackdropCanvas
          remainingFailures = 4;
          access.battleBackdropCanvas = null;
          access.battleBackdropKey = '';
          for (let i = 0; i < 4; i += 1) {
            expect(access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).toBe(false);
          }
          expect(access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).toBe(true);
          expect(access.battleBackdropCanvas).not.toBeNull();

          // Site 3: drawFixedTurnOrderRail (4 transient badge failures then healthy badges cache cleanly)
          remainingFailures = 4;
          access.railSpriteCache.clear();
          const transientRailRec = createCanvasRecorder();
          access.drawFixedTurnOrderRail(transientRailRec.ctx, battle, battle.foes[0]!, false);
          access.drawFixedTurnOrderRail(transientRailRec.ctx, battle, battle.foes[0]!, false);
          expect(access.railSpriteCache.size).toBeGreaterThan(0);

          // Site 4: renderSettlementStage
          remainingFailures = 4;
          access.settlementOverlay = null;
          access.settlementBackdropCanvas = null;
          access.settlementBackdropKey = '';
          const transientSetRec = createCanvasRecorder();
          const victoryVm: UiViewModel = { ...access.currentVm, phase: 'victory' };
          for (let i = 0; i < 4; i += 1) {
            access.renderSettlementStage(transientSetRec.ctx, victoryVm, VIEWPORT.width, VIEWPORT.height);
            expect(access.settlementBackdropCanvas).toBeNull();
          }
          access.renderSettlementStage(transientSetRec.ctx, victoryVm, VIEWPORT.width, VIEWPORT.height);
          expect(access.settlementBackdropCanvas).not.toBeNull();
        } finally {
          spy.mockRestore();
        }
      }

      // (c) Factory change AND teardownResources() reset tripped breakers:
      //     Use a single stable toggleable factory reference so recovery AFTER teardownResources(false)
      //     proves teardownResources explicitly cleared all 4 breakers (not just a factory ref swap).
      {
        let degraded = true;
        let allocs = 0;
        const toggleFactory = (tag: string): HTMLElement => {
          if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
          allocs += 1;
          const el = new FakeElement('canvas');
          if (degraded) {
            el.getContext = () => null;
          }
          return el as unknown as HTMLElement;
        };
        const spy = vi.spyOn(document, 'createElement').mockImplementation(toggleFactory);
        try {
          const rec = createCanvasRecorder();
          const victoryVm: UiViewModel = { ...access.currentVm, phase: 'victory' };

          // Trip all 4 breakers while degraded === true
          access.battleSpotlightCanvas = null;
          access.battleBackdropCanvas = null;
          access.battleBackdropKey = '';
          access.railSpriteCache.clear();
          access.settlementOverlay = null;
          access.settlementBackdropCanvas = null;
          access.settlementBackdropKey = '';

          for (let i = 0; i < 6; i += 1) {
            access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
            access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
            access.drawFixedTurnOrderRail(rec.ctx, battle, battle.foes[0]!, false);
            access.renderSettlementStage(rec.ctx, victoryVm, VIEWPORT.width, VIEWPORT.height);
          }

          // Flip degraded -> false WITHOUT swapping factory ref: all 4 breakers remain tripped (0 allocs)
          degraded = false;
          allocs = 0;
          expect(access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).toBeNull();
          expect(access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).toBe(false);
          access.drawFixedTurnOrderRail(rec.ctx, battle, battle.foes[0]!, false);
          access.renderSettlementStage(rec.ctx, victoryVm, VIEWPORT.width, VIEWPORT.height);
          expect(allocs).toBe(0);
          expect(access.railSpriteCache.size).toBe(0);
          expect(access.settlementBackdropCanvas).toBeNull();

          // Calling teardownResources(false) MUST reset all 4 breakers so the SAME factory ref recovers immediately
          access.teardownResources(false);
          allocs = 0;
          expect(access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).not.toBeNull();
          expect(access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).toBe(true);
          access.drawFixedTurnOrderRail(rec.ctx, battle, battle.foes[0]!, false);
          access.renderSettlementStage(rec.ctx, victoryVm, VIEWPORT.width, VIEWPORT.height);
          expect(allocs).toBeGreaterThanOrEqual(4);
          expect(access.battleSpotlightCanvas).not.toBeNull();
          expect(access.battleBackdropCanvas).not.toBeNull();
          expect(access.railSpriteCache.size).toBeGreaterThan(0);
          expect(access.settlementBackdropCanvas).not.toBeNull();

          // Re-trip all 4 breakers on toggleFactory, then swap to a fresh healthy factory WITHOUT teardownResources():
          // factory-ref change alone MUST reset all 4 breakers immediately.
          degraded = true;
          access.battleSpotlightCanvas = null;
          access.battleBackdropCanvas = null;
          access.battleBackdropKey = '';
          access.railSpriteCache.clear();
          access.settlementBackdropCanvas = null;
          access.settlementBackdropKey = '';
          for (let i = 0; i < 6; i += 1) {
            access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
            access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
            access.drawFixedTurnOrderRail(rec.ctx, battle, battle.foes[0]!, false);
            access.renderSettlementStage(rec.ctx, victoryVm, VIEWPORT.width, VIEWPORT.height);
          }
        } finally {
          spy.mockRestore();
        }

        // Restored original document.createElement is a distinct healthy factory ref -> recovers without teardown
        const swapRec = createCanvasRecorder();
        const victoryVm: UiViewModel = { ...access.currentVm, phase: 'victory' };
        expect(access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).not.toBeNull();
        expect(access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).toBe(true);
        access.drawFixedTurnOrderRail(swapRec.ctx, battle, battle.foes[0]!, false);
        access.renderSettlementStage(swapRec.ctx, victoryVm, VIEWPORT.width, VIEWPORT.height);
        expect(access.railSpriteCache.size).toBeGreaterThan(0);
        expect(access.settlementBackdropCanvas).not.toBeNull();
      }
    } finally {
      scene.dispose();
    }
  });

  it('[5f42-P2-4] guards measureFontCeilWidth with fontReady so read-only/throwing ctx.font never invokes measureText or poisons stageTextWidthCache, and recovers when writable', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91039' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const sample = '镇守大印';
      const smallFont = '500 10px sans-serif';
      const largeFont = '700 24px serif';

      // (a) Read-only throwing ctx.font locked at 10px with font-dependent measureText:
      //     - matching 10px font succeeds and caches 10px width
      //     - mismatched 24px font skips measureText, returns uncached fallback (len * 10), and does NOT poison cache
      //     - once ctx.font becomes writable on the same ctx, 24px call measures true 24px width & caches it
      let fontValue = smallFont;
      let fontWritable = false;
      let measureCalls = 0;
      const measuredFonts: string[] = [];

      const toggleFontCtx: Record<string, unknown> = {
        measureText(text: string) {
          measureCalls += 1;
          measuredFonts.push(fontValue);
          const scale = fontValue.includes('24px') ? 16 : 5;
          return { width: text.length * scale };
        },
      };
      Object.defineProperty(toggleFontCtx, 'font', {
        configurable: true,
        get: () => fontValue,
        set: (next: string) => {
          if (!fontWritable) {
            throw new Error('Read-only ctx.font');
          }
          fontValue = next;
        },
      });
      const ctx = toggleFontCtx as unknown as CanvasRenderingContext2D;

      // Matching currentFont (10px) is already ready -> measures & caches 10px metric
      expect(access.measureFontCeilWidth(ctx, smallFont, sample)).toBe(sample.length * 5);
      expect(measureCalls).toBe(1);
      expect(access.stageTextWidthCache.get(smallFont)?.get(sample)).toBe(sample.length * 5);

      // Mismatched 24px font while read-only -> MUST NOT invoke measureText, returns fallbackWidth, MUST NOT populate 24px cache
      measureCalls = 0;
      const fallback24 = access.measureFontCeilWidth(ctx, largeFont, sample);
      expect(fallback24).toBe(sample.length * 10);
      expect(measureCalls).toBe(0);
      expect(access.stageTextWidthCache.get(largeFont)).toBeUndefined();

      // Now make ctx.font writable on the exact same ctx -> MUST measure true 24px width, restore 10px font, and cache cleanly
      fontWritable = true;
      const real24 = access.measureFontCeilWidth(ctx, largeFont, sample);
      expect(real24).toBe(sample.length * 16);
      expect(measureCalls).toBe(1);
      expect(measuredFonts[measuredFonts.length - 1]).toBe(largeFont);
      expect(fontValue).toBe(smallFont);
      expect(access.stageTextWidthCache.get(largeFont)?.get(sample)).toBe(sample.length * 16);

      // Repeat 24px lookup hits cache with 0 extra measureText calls
      measureCalls = 0;
      expect(access.measureFontCeilWidth(ctx, largeFont, sample)).toBe(sample.length * 16);
      expect(measureCalls).toBe(0);

      // (b) Strict getter-only (no setter) ctx.font & throwing ctx.font getter also skip measureText and stay uncached
      let getterOnlyCalls = 0;
      const getterOnlyCtx: Record<string, unknown> = {
        measureText(text: string) {
          getterOnlyCalls += 1;
          return { width: text.length * 4 };
        },
      };
      Object.defineProperty(getterOnlyCtx, 'font', {
        configurable: true,
        get: () => smallFont,
      });
      expect(
        access.measureFontCeilWidth(
          getterOnlyCtx as unknown as CanvasRenderingContext2D,
          largeFont,
          sample,
        ),
      ).toBe(sample.length * 10);
      expect(getterOnlyCalls).toBe(0);
      expect(access.stageTextWidthCache.get(largeFont)).toBeUndefined();

      let throwingGetterCalls = 0;
      const throwingGetterCtx: Record<string, unknown> = {
        measureText(text: string) {
          throwingGetterCalls += 1;
          return { width: text.length * 4 };
        },
      };
      Object.defineProperty(throwingGetterCtx, 'font', {
        configurable: true,
        get: () => {
          throw new Error('Blocked ctx.font getter');
        },
      });
      expect(
        access.measureFontCeilWidth(
          throwingGetterCtx as unknown as CanvasRenderingContext2D,
          largeFont,
          sample,
        ),
      ).toBe(sample.length * 10);
      expect(throwingGetterCalls).toBe(0);
      expect(access.stageTextWidthCache.get(largeFont)).toBeUndefined();
    } finally {
      scene.dispose();
    }
  });

  it('[5f42-P2-5] zeroes detached reused 1280x720 canvases missing getContext across all 4 sites and zeroes stale battleBackdropCanvas on document == null invalidation', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91040' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    const makeDetachedBrokenCanvas = (
      w: number = VIEWPORT.width,
      h: number = VIEWPORT.height,
    ): FakeElement => {
      const el = new FakeElement('canvas');
      el.width = w;
      el.height = h;
      (el as unknown as { getContext: unknown }).getContext = undefined;
      return el;
    };

    try {
      // (a) ensureBattleSpotlightCanvas: detached reused 1280x720 canvas with getContext = undefined
      const brokenSpot = makeDetachedBrokenCanvas(VIEWPORT.width, VIEWPORT.height);
      access.battleSpotlightCanvas = brokenSpot;
      expect(access.ensureBattleSpotlightCanvas(1024, 640)).toBeNull();
      expect(access.battleSpotlightCanvas).toBeNull();
      expect(brokenSpot.width).toBe(0);
      expect(brokenSpot.height).toBe(0);

      // (b) prewarmFloorAssets: detached reused mismatched battleBackdropCanvas with getContext = undefined
      const brokenPrewarmBg = makeDetachedBrokenCanvas(VIEWPORT.width, VIEWPORT.height - 1);
      access.battleBackdropCanvas = brokenPrewarmBg;
      access.battleBackdropKey = 'stale-prewarm-key';
      expect(() => access.prewarmFloorAssets()).not.toThrow();
      expect(access.battleBackdropCanvas).toBeNull();
      expect(brokenPrewarmBg.width).toBe(0);
      expect(brokenPrewarmBg.height).toBe(0);

      // (c) bakeBattleBackdropCanvas: detached reused 1280x720 canvas with getContext = undefined
      const brokenBackdrop = makeDetachedBrokenCanvas(VIEWPORT.width, VIEWPORT.height);
      access.battleBackdropCanvas = brokenBackdrop;
      access.battleBackdropKey = 'stale-backdrop-key';
      expect(access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).toBe(false);
      expect(access.battleBackdropCanvas).toBeNull();
      expect(access.battleBackdropKey).toBe('');
      expect(brokenBackdrop.width).toBe(0);
      expect(brokenBackdrop.height).toBe(0);

      // (d) renderSettlementStage: detached reused 1280x720 canvas with getContext = undefined
      const brokenSettlement = makeDetachedBrokenCanvas(VIEWPORT.width, VIEWPORT.height);
      access.settlementOverlay = null;
      access.settlementBackdropCanvas = brokenSettlement;
      access.settlementBackdropKey = 'stale-settlement-key';
      const setRec = createCanvasRecorder();
      expect(() => {
        access.renderSettlementStage(
          setRec.ctx,
          { ...access.currentVm, phase: 'victory' },
          VIEWPORT.width,
          VIEWPORT.height,
        );
      }).not.toThrow();
      expect(access.settlementBackdropCanvas).toBeNull();
      expect(access.settlementBackdropKey).toBe('');
      expect(brokenSettlement.width).toBe(0);
      expect(brokenSettlement.height).toBe(0);
      expect(setRec.saveDepth()).toBe(0);

      // (e) Hostile throwing .width setter on detached reused getContext = undefined canvas still zeroes .height via zeroCanvasSafe
      const hostileBroken = makeDetachedBrokenCanvas(VIEWPORT.width, VIEWPORT.height);
      let hostileH: number = VIEWPORT.height;
      Object.defineProperty(hostileBroken, 'width', {
        configurable: true,
        get: () => VIEWPORT.width,
        set: () => {
          throw new Error('Hostile width setter on detached canvas');
        },
      });
      Object.defineProperty(hostileBroken, 'height', {
        configurable: true,
        get: () => hostileH,
        set: (v: number) => {
          hostileH = v;
        },
      });
      access.battleBackdropCanvas = hostileBroken;
      access.battleBackdropKey = 'stale-hostile-key';
      expect(() => access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).not.toThrow();
      expect(access.battleBackdropCanvas).toBeNull();
      expect(hostileH).toBe(0);

      // (f) bakeBattleBackdropCanvas: document == null AND non-function document.createElement invalidate & zero stale cached 1280x720 backdrop
      const savedDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
      const nullDocCases: ReadonlyArray<{
        readonly label: string;
        readonly badDoc: unknown;
        readonly reqWidth: number;
        readonly reqHeight: number;
        readonly invalidateFloorRef: boolean;
      }> = [
        {
          label: 'document === null on floor change',
          badDoc: null,
          reqWidth: VIEWPORT.width,
          reqHeight: VIEWPORT.height,
          invalidateFloorRef: true,
        },
        {
          label: 'missing createElement on resize',
          badDoc: { createElement: undefined },
          reqWidth: 1024,
          reqHeight: 640,
          invalidateFloorRef: false,
        },
      ];
      for (const cfg of nullDocCases) {
        // First bake a real 1280x720 backdrop while document is healthy
        if (savedDoc !== undefined) {
          Object.defineProperty(globalThis, 'document', savedDoc);
        }
        access.battleBackdropCanvas = null;
        access.battleBackdropKey = '';
        expect(access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).toBe(true);
        const staleCanvas = access.battleBackdropCanvas!;
        expect(staleCanvas).not.toBeNull();
        expect(staleCanvas.width).toBe(VIEWPORT.width);
        expect(staleCanvas.height).toBe(VIEWPORT.height);

        // Simulate either floor/dungeon change or viewport resize, then drop document to null / missing createElement
        if (cfg.invalidateFloorRef) {
          access.battleBackdropDungeonRef = null;
          access.battleBackdropKey = 'stale-key-before-null-doc';
        }
        try {
          Object.defineProperty(globalThis, 'document', {
            value: cfg.badDoc,
            configurable: true,
            writable: true,
          });
          expect(access.bakeBattleBackdropCanvas(cfg.reqWidth, cfg.reqHeight), cfg.label).toBe(false);
          expect(access.battleBackdropCanvas, cfg.label).toBeNull();
          expect(access.battleBackdropKey, cfg.label).toBe('');
          expect(access.battleBackdropDungeonRef, cfg.label).toBeNull();
          expect(access.battleBackdropSeed, cfg.label).toBe('');
          expect(access.battleBackdropWidth, cfg.label).toBe(0);
          expect(access.battleBackdropHeight, cfg.label).toBe(0);
          expect(access.battleBackdropSecretBits, cfg.label).toBe(0);
          expect(staleCanvas.width, cfg.label).toBe(0);
          expect(staleCanvas.height, cfg.label).toBe(0);
        } finally {
          if (savedDoc !== undefined) {
            Object.defineProperty(globalThis, 'document', savedDoc);
          }
        }
      }
    } finally {
      scene.dispose();
    }
  });

  it('[A9B-1][R91-3b] rejects partial-stub 2D contexts across 15 frames on backdrop, settlement, rail, and prewarm with bounded 5 allocs, zero blank caches, zeroed canvases, and direct fallback', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91041' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const battle = makeBattleView();
      const origCreate = document.createElement.bind(document);
      const battleVeilFill = withAlpha(PALETTE.bgAbyss, 0.82);
      const settlementVeilFill = withAlpha(PALETTE.bgAbyss, 0.78);
      const victoryVm: UiViewModel = { ...access.currentVm, phase: 'victory' };

      const stubKinds: ReadonlyArray<{
        readonly label: string;
        readonly makeStub: () => unknown;
      }> = [
        { label: 'fillOnlyStub', makeStub: () => ({ fillStyle: '', fillRect() {} }) },
        { label: 'emptyStub', makeStub: () => ({}) },
      ];

      for (const { label, makeStub } of stubKinds) {
        let canvasAllocCount = 0;
        const allocated: FakeElement[] = [];
        const stubFactory = (tag: string): HTMLElement => {
          if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
          canvasAllocCount += 1;
          const el = new FakeElement('canvas');
          el.getContext = (kind: string) =>
            (kind === '2d' ? makeStub() : null) as unknown as CanvasRenderingContext2D | null;
          allocated.push(el);
          return el as unknown as HTMLElement;
        };
        const spy = vi.spyOn(document, 'createElement').mockImplementation(stubFactory);

        try {
          // Site 1: drawCachedBattleBackdrop (15 frames)
          canvasAllocCount = 0;
          allocated.length = 0;
          recordedViewportCalls.length = 0;
          access.battleBackdropCanvas = null;
          access.battleBackdropKey = '';
          const backdropRec = createCanvasRecorder();
          for (let frame = 0; frame < 15; frame += 1) {
            access.drawCachedBattleBackdrop(backdropRec.ctx, VIEWPORT.width, VIEWPORT.height);
          }
          expect(canvasAllocCount, `backdrop ${label} bounded allocs`).toBe(5);
          expect(access.battleBackdropCanvas, `backdrop ${label} no blank cache`).toBeNull();
          expect(access.battleBackdropKey, `backdrop ${label} empty key`).toBe('');
          expect(
            backdropRec.fillRects.filter((r) => r.fillStyle === battleVeilFill).length,
            `backdrop ${label} direct veil fallback all 15 frames`,
          ).toBe(15);
          expect(recordedViewportCalls.length, `backdrop ${label} direct viewport all 15 frames`).toBe(15);
          expect(backdropRec.saveDepth()).toBe(0);
          for (const el of allocated) {
            expect(backdropRec.drawImageSources, `backdrop ${label} no blank blit`).not.toContain(el);
            expect(el.width, `backdrop ${label} zeroed width`).toBe(0);
            expect(el.height, `backdrop ${label} zeroed height`).toBe(0);
          }

          // Site 2: renderSettlementStage (15 frames)
          canvasAllocCount = 0;
          allocated.length = 0;
          recordedViewportCalls.length = 0;
          access.settlementOverlay = null;
          access.settlementBackdropCanvas = null;
          access.settlementBackdropKey = '';
          const setRec = createCanvasRecorder();
          for (let frame = 0; frame < 15; frame += 1) {
            access.renderSettlementStage(setRec.ctx, victoryVm, VIEWPORT.width, VIEWPORT.height);
          }
          expect(canvasAllocCount, `settlement ${label} bounded allocs`).toBe(5);
          expect(access.settlementBackdropCanvas, `settlement ${label} no blank cache`).toBeNull();
          expect(access.settlementBackdropKey, `settlement ${label} empty key`).toBe('');
          expect(
            setRec.fillRects.filter((r) => r.fillStyle === settlementVeilFill).length,
            `settlement ${label} direct veil fallback all 15 frames`,
          ).toBe(15);
          expect(recordedViewportCalls.length, `settlement ${label} direct viewport all 15 frames`).toBe(15);
          expect(setRec.saveDepth()).toBe(0);
          for (const el of allocated) {
            expect(setRec.drawImageSources, `settlement ${label} no blank blit`).not.toContain(el);
            expect(el.width, `settlement ${label} zeroed width`).toBe(0);
            expect(el.height, `settlement ${label} zeroed height`).toBe(0);
          }

          // Site 3: drawFixedTurnOrderRail (15 frames)
          canvasAllocCount = 0;
          allocated.length = 0;
          access.railSpriteCache.clear();
          const railRec = createCanvasRecorder();
          for (let frame = 0; frame < 15; frame += 1) {
            const prevBeziers = railRec.bezierCalls();
            access.drawFixedTurnOrderRail(railRec.ctx, battle, battle.foes[0]!, false);
            expect(
              railRec.bezierCalls(),
              `rail ${label} direct creature draw on frame ${frame}`,
            ).toBeGreaterThan(prevBeziers);
          }
          expect(canvasAllocCount, `rail ${label} bounded allocs`).toBe(5);
          expect(access.railSpriteCache.size, `rail ${label} no blank cache`).toBe(0);
          expect(railRec.drawImageSources.length, `rail ${label} no blank blit`).toBe(0);
          expect(railRec.saveDepth()).toBe(0);
          for (const el of allocated) {
            expect(el.width, `rail ${label} zeroed width`).toBe(0);
            expect(el.height, `rail ${label} zeroed height`).toBe(0);
          }
        } finally {
          spy.mockRestore();
        }

        // Site 4: prewarmFloorAssets (15 frames, fresh factory so Step 2 & Step 3 breakers start clean)
        // Keep battleSpotlightCanvas, vfx & stageCtx populated so allocations isolate Step 2 backdrop & Step 3 rail badges.
        access.stageCtx = createCanvasRecorder().ctx;
        access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
        access.vfx.prewarm?.(VIEWPORT.width, VIEWPORT.height);
        access.fontAtlasPrewarmed = true;
        access.battleBackdropCanvas = null;
        access.battleBackdropKey = '';
        access.railSpriteCache.clear();

        const prewarmAllocated: Array<{ readonly el: FakeElement; peakWidth: number; peakHeight: number }> = [];
        const prewarmStubFactory = (tag: string): HTMLElement => {
          if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
          const el = new FakeElement('canvas');
          const rec = { el, peakWidth: 0, peakHeight: 0 };
          let w = 0;
          let h = 0;
          Object.defineProperty(el, 'width', {
            configurable: true,
            get: () => w,
            set: (v: number) => {
              w = v;
              if (v > rec.peakWidth) rec.peakWidth = v;
            },
          });
          Object.defineProperty(el, 'height', {
            configurable: true,
            get: () => h,
            set: (v: number) => {
              h = v;
              if (v > rec.peakHeight) rec.peakHeight = v;
            },
          });
          el.getContext = (kind: string) =>
            (kind === '2d' ? makeStub() : null) as unknown as CanvasRenderingContext2D | null;
          prewarmAllocated.push(rec);
          return el as unknown as HTMLElement;
        };
        const prewarmSpy = vi.spyOn(document, 'createElement').mockImplementation(prewarmStubFactory);
        try {
          let allocsAfterFrame5 = 0;
          for (let frame = 0; frame < 15; frame += 1) {
            access.prewarmedFloorTag = '';
            access.prewarmFloorAssets();
            if (frame === 4) {
              allocsAfterFrame5 = prewarmAllocated.length;
            }
          }
          const backdropAllocs = prewarmAllocated.filter((r) => r.peakWidth === VIEWPORT.width);
          const railAllocs = prewarmAllocated.filter((r) => r.peakWidth === 28);
          expect(backdropAllocs.length, `prewarm Step 2 ${label} bounded allocs`).toBe(5);
          expect(railAllocs.length, `prewarm Step 3 ${label} bounded allocs`).toBe(5);
          expect(prewarmAllocated.length, `prewarm ${label} 0 allocs on frames 6-15`).toBe(allocsAfterFrame5);
          expect(access.battleBackdropCanvas, `prewarm ${label} no blank backdrop cache`).toBeNull();
          expect(access.railSpriteCache.size, `prewarm ${label} no blank rail badge cache`).toBe(0);
          for (const entry of prewarmAllocated) {
            expect(entry.el.width, `prewarm ${label} zeroed width`).toBe(0);
            expect(entry.el.height, `prewarm ${label} zeroed height`).toBe(0);
          }
        } finally {
          prewarmSpy.mockRestore();
        }
      }

      // Single-missing-primitive checks matching tiles.ts (strokeRect) & creatures.ts (rotate)
      {
        const noop = (): void => {};
        const missingStrokeRectCtx = {
          fillStyle: '',
          strokeStyle: '',
          save: noop,
          restore: noop,
          beginPath: noop,
          moveTo: noop,
          lineTo: noop,
          closePath: noop,
          arc: noop,
          stroke: noop,
          fill: noop,
          fillRect: noop,
          translate: noop,
          scale: noop,
        };
        const missingRotateCtx = {
          fillStyle: '',
          strokeStyle: '',
          save: noop,
          restore: noop,
          beginPath: noop,
          moveTo: noop,
          lineTo: noop,
          closePath: noop,
          arc: noop,
          stroke: noop,
          fill: noop,
          translate: noop,
          scale: noop,
        };
        const singleMissingAllocated: FakeElement[] = [];
        let activeSingleMissingCtx: unknown = missingStrokeRectCtx;
        const singleMissingSpy = vi
          .spyOn(document, 'createElement')
          .mockImplementation((tag: string): HTMLElement => {
            if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
            const el = new FakeElement('canvas');
            el.getContext = (kind: string) =>
              (kind === '2d' ? activeSingleMissingCtx : null) as unknown as CanvasRenderingContext2D | null;
            singleMissingAllocated.push(el);
            return el as unknown as HTMLElement;
          });
        try {
          access.battleBackdropCanvas = null;
          access.battleBackdropKey = '';
          expect(access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).toBe(false);
          expect(access.battleBackdropCanvas).toBeNull();

          access.settlementOverlay = null;
          access.settlementBackdropCanvas = null;
          access.settlementBackdropKey = '';
          const setRec = createCanvasRecorder();
          access.renderSettlementStage(setRec.ctx, victoryVm, VIEWPORT.width, VIEWPORT.height);
          expect(access.settlementBackdropCanvas).toBeNull();

          activeSingleMissingCtx = missingRotateCtx;
          access.railSpriteCache.clear();
          const railRec = createCanvasRecorder();
          access.drawFixedTurnOrderRail(railRec.ctx, battle, battle.foes[0]!, false);
          expect(access.railSpriteCache.size).toBe(0);

          for (const el of singleMissingAllocated) {
            expect(el.width).toBe(0);
            expect(el.height).toBe(0);
          }
        } finally {
          singleMissingSpy.mockRestore();
        }
      }
    } finally {
      scene.dispose();
    }
  });

  it('[A9B-3a] zeroes warmVfx 1280x720 vignette canvas via try/finally when wCtx.arc throws during prewarmFloorAssets Step 4d', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91042' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      // Ensure Step 2 & Step 3 caches are already warm so Step 4 creates only warmCanvas (640x360) + warmVfx vignette (1280x720)
      const origCreate = document.createElement.bind(document);
      let warmCanvas: FakeElement | null = null;
      let warmVfxCanvas: FakeElement | null = null;
      let armWarmArcThrow = false;
      let arcThrowTriggered = false;

      const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string): HTMLElement => {
        if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
        const el = new FakeElement('canvas');
        const origGetContext = el.getContext.bind(el);
        el.getContext = (kind: string) => {
          const ctx = origGetContext(kind);
          if (ctx !== null && kind === '2d') {
            if (el.width === 640 && el.height === 360 && warmCanvas === null) {
              warmCanvas = el;
              const origArc = ctx.arc.bind(ctx);
              ctx.arc = ((...args: Parameters<CanvasRenderingContext2D['arc']>) => {
                if (armWarmArcThrow) {
                  arcThrowTriggered = true;
                  throw new Error('Synthetic Step 4d wCtx.arc failure');
                }
                return origArc(...args);
              }) as CanvasRenderingContext2D['arc'];
            } else if (
              warmCanvas !== null &&
              el.width === VIEWPORT.width &&
              el.height === VIEWPORT.height
            ) {
              const origRadial = ctx.createRadialGradient.bind(ctx);
              ctx.createRadialGradient = ((
                ...args: Parameters<CanvasRenderingContext2D['createRadialGradient']>
              ) => {
                warmVfxCanvas = el;
                armWarmArcThrow = true;
                return origRadial(...args);
              }) as CanvasRenderingContext2D['createRadialGradient'];
            }
          }
          return ctx;
        };
        return el as unknown as HTMLElement;
      });

      try {
        access.fontAtlasPrewarmed = false;
        access.prewarmedFloorTag = '';
        access.gpuWarmupCanvas = null;
        expect(() => access.prewarmFloorAssets()).not.toThrow();
      } finally {
        spy.mockRestore();
      }

      expect(warmCanvas, 'warmCanvas created in Step 4').not.toBeNull();
      expect(warmVfxCanvas, 'warmVfx 1280x720 vignette canvas created in Step 4d').not.toBeNull();
      expect(arcThrowTriggered, 'wCtx.arc threw during Step 4d draw').toBe(true);
      expect(warmVfxCanvas!.width, 'warmVfx vignette canvas width zeroed in finally').toBe(0);
      expect(warmVfxCanvas!.height, 'warmVfx vignette canvas height zeroed in finally').toBe(0);
      expect(warmCanvas!.width, 'warmCanvas width zeroed after throw').toBe(0);
      expect(warmCanvas!.height, 'warmCanvas height zeroed after throw').toBe(0);
      expect(access.gpuWarmupCanvas).toBeNull();
      expect(warmCanvas!.recorder?.saveDepth()).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('[A9B-3b] gates prewarmFloorAssets Step 2 & Step 3 with shared battleBackdropBreaker and railSpriteBreaker', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91043' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const battle = makeBattleView();
      const origCreate = document.createElement.bind(document);
      let degraded = true;
      let canvasAllocs = 0;

      const toggleFactory = (tag: string): HTMLElement => {
        if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
        canvasAllocs += 1;
        const el = new FakeElement('canvas');
        if (degraded) {
          el.getContext = () => null;
        }
        return el as unknown as HTMLElement;
      };
      const spy = vi.spyOn(document, 'createElement').mockImplementation(toggleFactory);

      try {
        const rec = createCanvasRecorder();
        access.stageCtx = rec.ctx;

        // (a) Trip battleBackdropBreaker & railSpriteBreaker via runtime paths, then verify prewarmFloorAssets allocates 0 canvases
        access.fontAtlasPrewarmed = true;
        access.battleBackdropCanvas = null;
        access.battleBackdropKey = '';
        access.railSpriteCache.clear();
        for (let i = 0; i < 6; i += 1) {
          access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
          access.drawFixedTurnOrderRail(rec.ctx, battle, battle.foes[0]!, false);
        }

        // Keep spotlight & vfx caches warm; plant a stale mismatched battleBackdropCanvas to confirm clearBattleBackdropCache zeroes it without allocating
        const staleBackdrop = new FakeElement('canvas');
        staleBackdrop.width = VIEWPORT.width;
        staleBackdrop.height = VIEWPORT.height - 1;
        access.battleBackdropCanvas = staleBackdrop;
        access.battleBackdropKey = 'stale-tripped-key';
        access.prewarmedFloorTag = '';

        degraded = false;
        canvasAllocs = 0;
        access.prewarmFloorAssets();
        expect(canvasAllocs, 'prewarmFloorAssets allocates 0 when breakers already tripped').toBe(0);
        expect(staleBackdrop.width, 'stale mismatched backdrop zeroed when tripped').toBe(0);
        expect(staleBackdrop.height, 'stale mismatched backdrop zeroed when tripped').toBe(0);
        expect(access.battleBackdropCanvas).toBeNull();
        expect(access.railSpriteCache.size).toBe(0);

        // (b) Reset breakers via teardownResources(false), trip BOTH breakers via prewarmFloorAssets itself,
        //     and verify subsequent prewarmFloorAssets + runtime bakeBattleBackdropCanvas + drawFixedTurnOrderRail allocate 0 canvases
        access.teardownResources(false);
        access.stageCtx = rec.ctx;
        degraded = false;
        access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
        access.vfx.prewarm?.(VIEWPORT.width, VIEWPORT.height);
        access.fontAtlasPrewarmed = true;

        degraded = true;
        access.battleBackdropCanvas = null;
        access.battleBackdropKey = '';
        access.railSpriteCache.clear();
        for (let i = 0; i < 5; i += 1) {
          access.prewarmedFloorTag = '';
          access.prewarmFloorAssets();
        }

        degraded = false;
        canvasAllocs = 0;
        access.prewarmedFloorTag = '';
        access.prewarmFloorAssets();
        expect(access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).toBe(false);
        access.drawFixedTurnOrderRail(rec.ctx, battle, battle.foes[0]!, false);
        expect(
          canvasAllocs,
          'prewarmFloorAssets-tripped breakers block both prewarm and runtime allocs',
        ).toBe(0);
        expect(access.battleBackdropCanvas).toBeNull();
        expect(access.railSpriteCache.size).toBe(0);

        // (c) Transient 4 failures followed by recovery in prewarmFloorAssets succeeds & caches cleanly
        access.teardownResources(false);
        access.stageCtx = rec.ctx;
        degraded = false;
        access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
        access.vfx.prewarm?.(VIEWPORT.width, VIEWPORT.height);
        access.fontAtlasPrewarmed = true;

        degraded = true;
        access.battleBackdropCanvas = null;
        access.battleBackdropKey = '';
        access.railSpriteCache.clear();
        for (let i = 0; i < 4; i += 1) {
          access.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height);
        }
        degraded = false;
        access.prewarmedFloorTag = '';
        access.prewarmFloorAssets();
        expect(access.battleBackdropCanvas, 'recovered backdrop on attempt 5').not.toBeNull();
        expect(access.railSpriteCache.size, 'prewarmed rail sprites after recovery').toBeGreaterThan(0);
      } finally {
        spy.mockRestore();
      }
    } finally {
      scene.dispose();
    }
  });

  it('[A9B-3c] preserves all 32 healthy cached rail badges when 33rd badge bake fails, and allocates 0 offscreen badges on drawImage-less ctx', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91044' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const battle = makeBattleView();
      const origCreate = document.createElement.bind(document);

      // (a) Seed 32 healthy 28x28 cached rail badges with keys distinct from battle turn-order slots
      const seededEntries = new Map<string, FakeElement>();
      access.railSpriteCache.clear();
      for (let i = 0; i < 32; i += 1) {
        const key = `seed_species_${i}|echo|metal|right`;
        const el = new FakeElement('canvas');
        el.width = 28;
        el.height = 28;
        seededEntries.set(key, el);
        access.railSpriteCache.set(key, el);
      }
      expect(access.railSpriteCache.size).toBe(32);

      // Verify all 4 failure modes on the 33rd badge bake preserve all 32 cached entries intact
      for (const failMode of ['throwCreate', 'nullCtx', 'partialStubCtx', 'throwMidDraw'] as const) {
        const failedAllocs: FakeElement[] = [];
        const failingFactory = (tag: string): HTMLElement => {
          if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
          if (failMode === 'throwCreate') {
            throw new Error('Synthetic 33rd badge createElement failure');
          }
          const el = new FakeElement('canvas', failMode === 'throwMidDraw' ? { throwOnStrokeAtCall: 1 } : undefined);
          if (failMode === 'nullCtx') {
            el.getContext = () => null;
          } else if (failMode === 'partialStubCtx') {
            el.getContext = () =>
              ({ fillStyle: '', fillRect() {} }) as unknown as CanvasRenderingContext2D;
          }
          failedAllocs.push(el);
          return el as unknown as HTMLElement;
        };
        const spy = vi.spyOn(document, 'createElement').mockImplementation(failingFactory);
        try {
          const railRec = createCanvasRecorder();
          access.drawFixedTurnOrderRail(railRec.ctx, battle, battle.foes[0]!, false);

          expect(access.railSpriteCache.size, `${failMode} preserves cache size 32`).toBe(32);
          for (const [key, expectedEl] of seededEntries.entries()) {
            const actualEl = access.railSpriteCache.get(key);
            expect(actualEl, `${failMode} preserves key ${key}`).toBe(expectedEl);
            expect(actualEl?.width, `${failMode} preserves 28px width`).toBe(28);
            expect(actualEl?.height, `${failMode} preserves 28px height`).toBe(28);
          }
          for (const bad of failedAllocs) {
            expect(bad.width, `${failMode} zeroes failed 33rd canvas width`).toBe(0);
            expect(bad.height, `${failMode} zeroes failed 33rd canvas height`).toBe(0);
          }
          expect(railRec.bezierCalls(), `${failMode} falls back to direct draw`).toBeGreaterThan(0);
          expect(railRec.saveDepth()).toBe(0);
        } finally {
          spy.mockRestore();
        }
      }

      // Healthy 33rd badge bake succeeds, evicts & zeroes the 32 old entries AFTER bake, and caches the new badges
      const healthyRec = createCanvasRecorder();
      access.drawFixedTurnOrderRail(healthyRec.ctx, battle, battle.foes[0]!, false);
      for (const oldEl of seededEntries.values()) {
        expect(oldEl.width, 'evicted old badge width zeroed on successful 33rd bake').toBe(0);
        expect(oldEl.height, 'evicted old badge height zeroed on successful 33rd bake').toBe(0);
      }
      expect(access.railSpriteCache.size).toBeGreaterThan(0);
      expect(access.railSpriteCache.size).toBeLessThanOrEqual(battle.turnOrder?.length ?? 6);
      expect(healthyRec.drawImageSources.length).toBeGreaterThan(0);

      // (b) drawImage-less main ctx allocates 0 offscreen 28x28 rail badges across 5 frames
      access.railSpriteCache.clear();
      let noDrawImgAllocs = 0;
      const countSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string): HTMLElement => {
        if (tag.toLowerCase() === 'canvas') {
          noDrawImgAllocs += 1;
        }
        return origCreate(tag);
      });
      try {
        const noDrawImgRec = createCanvasRecorder({ omitDrawImage: true });
        for (let frame = 0; frame < 5; frame += 1) {
          const prevBeziers = noDrawImgRec.bezierCalls();
          access.drawFixedTurnOrderRail(noDrawImgRec.ctx, battle, battle.foes[0]!, false);
          expect(noDrawImgRec.bezierCalls()).toBeGreaterThan(prevBeziers);
        }
        expect(noDrawImgAllocs, 'drawImage-less ctx allocates 0 offscreen rail badges').toBe(0);
        expect(access.railSpriteCache.size, 'drawImage-less ctx populates 0 railSpriteCache entries').toBe(0);
        expect(noDrawImgRec.saveDepth()).toBe(0);
        expect(noDrawImgRec.nonFinite).toEqual([]);
      } finally {
        countSpy.mockRestore();
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 8. Stage 6 R8-B: 5-Floor Battle Dais Atmosphere Integration in ExploreScene
// =============================================================================

describe('Art R8-B: ExploreScene drawBattleDuelingDais 5-floor procedural atmosphere wiring', () => {
  it('renders distinct floor-themed dais atmosphere for Floors 1F-5F strictly beneath twin stone rings, with boss ceremonial elevation, calm-mode determinism, and zero steady-state Map.set churn', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=91088' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const normalBattle = makeBattleView();
      const bossFront = makeUnit({
        instanceId: 'foe_boss_r8b',
        speciesId: 'corrode_abyss',
        name: '渊蚀兽',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        isActive: true,
        isBoss: true,
        hp: 180,
        maxHp: 220,
      });
      const bossBattle = makeBattleView({
        isBoss: true,
        foes: [bossFront],
        bossStage: {
          archetypeId: 'f3_abyss',
          bossName: '渊蚀兽',
          bossTitle: '渊蚀守坛',
          clan: 'corrode',
          element: 'water',
          hp: 180,
          maxHp: 220,
          shield: 20,
          phase: 1,
          maxPhases: 2,
          phaseTitle: '渊潮凝盾',
          phaseThresholdsBp: [5000],
          weakness: 0,
          enrageStacks: 0,
          effectiveHostility: 20,
          charge: null,
          intentSummary: null,
        },
      });

      const outerRingStroke = withAlpha(PALETTE.borderSubtle, 0.44);
      const daisFloorFill = withAlpha(PALETTE.inkDeep, 0.24);
      const allyRimStroke = withAlpha(PALETTE.allyTeal, 0.12);
      const foeRimStroke = withAlpha(PALETTE.foeOchre, 0.12);
      const floors = [1, 2, 3, 4, 5] as const;

      const sliceDaisDrawOps = (rec: CanvasRecorder) => {
        const outerRingIdx = rec.strokes.findIndex(
          (s) =>
            s.strokeStyle === outerRingStroke &&
            s.ellipse?.cx === 605 &&
            s.ellipse?.cy === 356 &&
            s.ellipse?.rx === 330 &&
            s.ellipse?.ry === 62,
        );
        const allyRimIdx = rec.strokes.findIndex((s) => s.strokeStyle === allyRimStroke);
        const foeRimIdx = rec.strokes.findIndex((s) => s.strokeStyle === foeRimStroke);
        const daisFillIdx = rec.fills.findIndex(
          (f) =>
            f.fillStyle === daisFloorFill &&
            f.ellipse?.cx === 605 &&
            f.ellipse?.cy === 356 &&
            f.ellipse?.rx === 330 &&
            f.ellipse?.ry === 62,
        );
        const preRingStrokes = outerRingIdx >= 0 ? rec.strokes.slice(0, outerRingIdx) : [];
        const radialGrads = rec.gradients.filter((g) => g.kind === 'radial');
        return { outerRingIdx, allyRimIdx, foeRimIdx, daisFillIdx, preRingStrokes, radialGrads };
      };

      // (a) Floors 1F-5F each emit distinct floor-themed dais atmosphere beneath the twin stone rings
      access.reducedMotion = false;
      access.reducedStimulus = false;
      access.elapsedSec = 0.5;
      const floorSignatures: string[] = [];

      for (const floor of floors) {
        const pal = getFloorBattleAtmospherePalette(floor);
        access.currentVm = {
          ...access.currentVm,
          phase: 'battle',
          battle: normalBattle,
          dungeon: { ...access.currentVm.dungeon, floor },
        };
        const rec = createCanvasRecorder();
        access.renderBattleStage(rec.ctx, normalBattle, VIEWPORT.width, VIEWPORT.height, false);

        expect(rec.saveDepth(), `floor ${floor} saveDepth`).toBe(0);
        expect(rec.maxShadowBlur(), `floor ${floor} maxShadowBlur`).toBe(0);
        expect(rec.nonFinite, `floor ${floor} nonFinite`).toEqual([]);

        const dais = sliceDaisDrawOps(rec);
        expect(dais.daisFillIdx, `floor ${floor} dais floor fill`).toBeGreaterThanOrEqual(0);
        expect(dais.outerRingIdx, `floor ${floor} outer ring stroke`).toBeGreaterThan(0);
        expect(dais.allyRimIdx, `floor ${floor} ally rim after outer ring`).toBeGreaterThan(dais.outerRingIdx);
        expect(dais.foeRimIdx, `floor ${floor} foe rim after outer ring`).toBeGreaterThan(dais.outerRingIdx);

        // Floor ambient radial wash gradient uses floor-specific stops
        expect(
          dais.radialGrads.some(
            (g) =>
              g.stops.some((st) => st.color === pal.ambientInnerFill) &&
              g.stops.some((st) => st.color === pal.ambientMidFill) &&
              g.stops.some((st) => st.color === pal.ambientEdgeClear),
          ),
          `floor ${floor} radial ambient wash gradient stops`,
        ).toBe(true);

        // Floor architectural strokes strictly precede the twin stone outer ring
        expect(
          dais.preRingStrokes.some((s) => s.strokeStyle === pal.primaryStroke),
          `floor ${floor} primaryStroke beneath outer ring`,
        ).toBe(true);
        expect(
          dais.preRingStrokes.some((s) => s.strokeStyle === pal.secondaryStroke),
          `floor ${floor} secondaryStroke beneath outer ring`,
        ).toBe(true);
        expect(
          dais.preRingStrokes.some((s) => s.strokeStyle === pal.accentStroke),
          `floor ${floor} accentStroke beneath outer ring`,
        ).toBe(true);
        expect(
          dais.preRingStrokes.some((s) => s.strokeStyle === pal.ambientRimStroke),
          `floor ${floor} ambientRimStroke beneath outer ring`,
        ).toBe(true);

        // Non-boss battle omits boss ceremonial atmosphere accents
        expect(
          dais.preRingStrokes.some((s) => s.strokeStyle === pal.bossOuterRim),
          `floor ${floor} non-boss omits bossOuterRim`,
        ).toBe(false);
        expect(
          rec.fills.some((f) => f.fillStyle === pal.bossFinialFill),
          `floor ${floor} non-boss omits bossFinialFill`,
        ).toBe(false);

        floorSignatures.push(
          JSON.stringify({
            strokes: dais.preRingStrokes.map((s) => ({
              style: s.strokeStyle,
              lw: s.lineWidth,
              dash: s.lineDash,
              ellipse: s.ellipse,
              pts: s.pathPoints.length,
            })),
            grads: dais.radialGrads.map((g) => g.stops),
          }),
        );
      }

      // All 5 floors produce pairwise distinct dais colors/geometry
      expect(new Set(floorSignatures).size).toBe(5);

      // (b) Boss battle emits boss ceremonial atmosphere accents distinct from non-boss on every floor
      for (const floor of floors) {
        const pal = getFloorBattleAtmospherePalette(floor);
        access.currentVm = {
          ...access.currentVm,
          phase: 'battle',
          battle: bossBattle,
          dungeon: { ...access.currentVm.dungeon, floor },
        };
        const bossRec = createCanvasRecorder();
        access.renderBattleStage(bossRec.ctx, bossBattle, VIEWPORT.width, VIEWPORT.height, false);

        expect(bossRec.saveDepth(), `boss floor ${floor} saveDepth`).toBe(0);
        expect(bossRec.maxShadowBlur(), `boss floor ${floor} maxShadowBlur`).toBe(0);
        expect(bossRec.nonFinite, `boss floor ${floor} nonFinite`).toEqual([]);

        const bossDais = sliceDaisDrawOps(bossRec);
        expect(bossDais.outerRingIdx, `boss floor ${floor} outer ring`).toBeGreaterThan(0);
        expect(
          bossDais.preRingStrokes.some(
            (s) =>
              s.strokeStyle === pal.bossOuterRim &&
              s.ellipse !== null &&
              Math.abs(s.ellipse.rx - 330 * 1.12) < 0.1,
          ),
          `boss floor ${floor} emits ceremonial bossOuterRim aura ellipse beneath outer ring`,
        ).toBe(true);
        expect(
          bossDais.preRingStrokes.some(
            (s) =>
              s.strokeStyle === pal.bossInnerAccent &&
              s.ellipse !== null &&
              Math.abs(s.ellipse.rx - 330 * 1.085) < 0.1,
          ),
          `boss floor ${floor} emits ceremonial bossInnerAccent companion ring beneath outer ring`,
        ).toBe(true);
        expect(
          bossRec.fills.filter((f) => f.fillStyle === pal.bossFinialFill),
          `boss floor ${floor} emits 4 cardinal boss finial diamonds`,
        ).toHaveLength(4);
      }

      // (c) reducedMotion & reducedStimulus produce byte-identical dais draw ops across elapsedSec 0 vs 3.7
      //     (while active motion on Floor 4 aqueduct animates caustic shift & ambient breath)
      access.currentVm = {
        ...access.currentVm,
        phase: 'battle',
        battle: bossBattle,
        dungeon: { ...access.currentVm.dungeon, floor: 4 },
      };

      const snapshotDaisOps = (elapsedSec: number) => {
        access.elapsedSec = elapsedSec;
        const rec = createCanvasRecorder();
        access.renderBattleStage(rec.ctx, bossBattle, VIEWPORT.width, VIEWPORT.height, false);
        expect(rec.saveDepth()).toBe(0);
        expect(rec.nonFinite).toEqual([]);
        const dais = sliceDaisDrawOps(rec);
        const daisEndFillIdx = rec.fills.findIndex((f) => f.fillStyle === withAlpha(PALETTE.allyTeal, 0.13));
        return JSON.stringify({
          preRingStrokes: dais.preRingStrokes,
          daisFills: daisEndFillIdx >= 0 ? rec.fills.slice(0, daisEndFillIdx) : rec.fills,
          radialGrads: dais.radialGrads,
        });
      };

      access.reducedMotion = false;
      access.reducedStimulus = false;
      expect(snapshotDaisOps(0)).not.toBe(snapshotDaisOps(3.7));

      for (const mode of ['reducedMotion', 'reducedStimulus'] as const) {
        access.reducedMotion = mode === 'reducedMotion';
        access.reducedStimulus = mode === 'reducedStimulus';
        const snapT0 = snapshotDaisOps(0);
        const snapT1 = snapshotDaisOps(3.7);
        expect(snapT1, `${mode} dais draw ops byte-identical at t=0 vs t=3.7`).toBe(snapT0);
      }

      // (d) Zero Map.prototype.set (WITH_ALPHA_CACHE) churn & saveDepth === 0 across all 5 floors
      access.reducedMotion = false;
      access.reducedStimulus = false;
      for (const floor of floors) {
        access.currentVm = {
          ...access.currentVm,
          phase: 'battle',
          battle: bossBattle,
          dungeon: { ...access.currentVm.dungeon, floor },
        };
        const steadyRec = createCanvasRecorder();
        // Warm backdrop/rail caches for this floor
        access.elapsedSec = 0.25;
        access.renderBattleStage(steadyRec.ctx, bossBattle, VIEWPORT.width, VIEWPORT.height, false);

        const mapSetSpy = vi.spyOn(Map.prototype, 'set');
        const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
        const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');
        try {
          for (let frame = 0; frame < 3; frame += 1) {
            access.elapsedSec = 1.0 + frame * 0.65;
            access.renderBattleStage(steadyRec.ctx, bossBattle, VIEWPORT.width, VIEWPORT.height, false);
          }
          expect(mapSetSpy, `floor ${floor} steady-state Map.set`).not.toHaveBeenCalled();
          expect(mapDeleteSpy, `floor ${floor} steady-state Map.delete`).not.toHaveBeenCalled();
          expect(toFixedSpy, `floor ${floor} steady-state toFixed`).not.toHaveBeenCalled();
          expect(steadyRec.saveDepth(), `floor ${floor} steady-state saveDepth`).toBe(0);
          expect(steadyRec.maxShadowBlur(), `floor ${floor} steady-state shadowBlur`).toBe(0);
          expect(steadyRec.nonFinite, `floor ${floor} steady-state nonFinite`).toEqual([]);
        } finally {
          mapSetSpy.mockRestore();
          mapDeleteSpy.mockRestore();
          toFixedSpy.mockRestore();
        }
      }
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 9. Red-Team Audit 7111aad3 Fixes — [F6D-1], [F6D-2a/2b], [F6D-4]
// =============================================================================

describe('Red-Team Audit 7111aad3: ExploreScene [F6D-1] breaker null-safety, [F6D-2] spotlight ctx guard, & [F6D-4] reducedStimulus ult lockstep', () => {
  it('[F6D-1][P1] tolerates undefined offscreen circuit breakers on Object.create(ExploreScene.prototype) across all 6 methods', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=71111' });
    const booted = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    booted.create();
    const bootedAccess = booted as unknown as SceneAccess;
    const sampleRunState = bootedAccess.runState;
    const sampleVm = bootedAccess.currentVm;
    const sampleStageDungeonView = bootedAccess.stageDungeonView;
    booted.dispose();

    const battle = makeBattleView();
    const victoryVm: UiViewModel = { ...sampleVm, phase: 'victory' };

    const stub = Object.create(ExploreScene.prototype) as unknown as SceneAccess &
      Record<string, unknown>;
    // Confirm all 4 private circuit breakers are strictly undefined (uninitialized prototype stub)
    expect(stub.battleSpotlightBreaker).toBeUndefined();
    expect(stub.battleBackdropBreaker).toBeUndefined();
    expect(stub.railSpriteBreaker).toBeUndefined();
    expect(stub.settlementBackdropBreaker).toBeUndefined();

    // Populate only non-breaker operational fields needed for the 6 methods to reach breaker helpers
    const stageRec = createCanvasRecorder();
    stub.isPreview = true;
    stub.audioDisposed = true;
    stub.runState = sampleRunState;
    stub.currentVm = sampleVm;
    stub.stageDungeonView = sampleStageDungeonView;
    stub.stageCtx = stageRec.ctx;
    stub.vfx = {
      setBossHudActive() {},
      clear() {},
      prewarm() {},
      trigger() {},
      triggerUnitDefeat() {},
    };
    stub.battleSpotlightCanvas = null;
    stub.battleBackdropCanvas = null;
    stub.battleBackdropKey = '';
    stub.battleBackdropDungeonRef = null;
    stub.battleBackdropSeed = '';
    stub.battleBackdropWidth = 0;
    stub.battleBackdropHeight = 0;
    stub.battleBackdropSecretBits = 0;
    stub.settlementBackdropCanvas = null;
    stub.settlementBackdropKey = '';
    stub.settlementOverlay = {};
    stub.railSpriteCache = new Map();
    stub.stageTextWidthCache = new Map();
    stub.stageTextWidthCtx = null;
    stub.prewarmedFloorTag = '';
    stub.fontAtlasPrewarmed = true;
    stub.reducedMotion = false;
    stub.reducedStimulus = false;
    stub.elapsedSec = 0;
    stub.cleanedUp = true;
    stub.runSaveDirty = false;
    stub.pendingRunSaveTimer = null;
    stub.events = { off() {} };

    // (a) Healthy canvas path: exercises isOffscreenBreakerTripped + recordOffscreenBreakerSuccess across all 5 bake/render methods
    expect(() => stub.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    expect(stub.battleSpotlightCanvas).not.toBeNull();

    stub.battleSpotlightCanvas = null;
    stub.battleBackdropCanvas = null;
    stub.railSpriteCache.clear();
    stub.prewarmedFloorTag = '';
    expect(() => stub.prewarmFloorAssets()).not.toThrow();
    expect(stub.battleSpotlightCanvas).not.toBeNull();
    expect(stub.battleBackdropCanvas).not.toBeNull();

    stub.battleBackdropCanvas = null;
    stub.battleBackdropKey = '';
    expect(() => stub.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    expect(stub.battleBackdropCanvas).not.toBeNull();

    const railRec = createCanvasRecorder();
    stub.railSpriteCache.clear();
    expect(() => stub.drawFixedTurnOrderRail(railRec.ctx, battle, battle.foes[0]!, false)).not.toThrow();
    expect(stub.railSpriteCache.size).toBeGreaterThan(0);

    const setRec = createCanvasRecorder();
    stub.settlementBackdropCanvas = null;
    stub.settlementBackdropKey = '';
    expect(() => stub.renderSettlementStage(setRec.ctx, victoryVm, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    expect(stub.settlementBackdropCanvas).not.toBeNull();

    // (b) Degraded null-ctx path: exercises isOffscreenBreakerTripped + recordOffscreenBreakerFailure across all 5 methods
    const origCreate = document.createElement.bind(document);
    const nullCtxSpy = vi.spyOn(document, 'createElement').mockImplementation((tag: string): HTMLElement => {
      if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
      const el = new FakeElement('canvas');
      el.getContext = () => null;
      return el as unknown as HTMLElement;
    });
    try {
      stub.battleSpotlightCanvas = null;
      expect(stub.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).toBeNull();

      stub.battleBackdropCanvas = null;
      stub.battleBackdropKey = '';
      stub.railSpriteCache.clear();
      stub.prewarmedFloorTag = '';
      expect(() => stub.prewarmFloorAssets()).not.toThrow();

      stub.battleBackdropCanvas = null;
      stub.battleBackdropKey = '';
      expect(stub.bakeBattleBackdropCanvas(VIEWPORT.width, VIEWPORT.height)).toBe(false);

      stub.railSpriteCache.clear();
      expect(() => stub.drawFixedTurnOrderRail(railRec.ctx, battle, battle.foes[0]!, false)).not.toThrow();

      stub.settlementBackdropCanvas = null;
      stub.settlementBackdropKey = '';
      expect(() => stub.renderSettlementStage(setRec.ctx, victoryVm, VIEWPORT.width, VIEWPORT.height)).not.toThrow();
    } finally {
      nullCtxSpy.mockRestore();
    }

    // (c) Teardown path: exercises resetOffscreenBreaker on all 4 undefined breakers
    expect(() => stub.teardownResources(false)).not.toThrow();
  });

  it('[F6D-2a][P1] rejects partial { save, fillRect } spotlight ctx BEFORE save()/fillRect(), zeroes canvas, and trips spotlight breaker', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=71112' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const origCreate = document.createElement.bind(document);
      let saveCalls = 0;
      let fillRectCalls = 0;
      const allocated: FakeElement[] = [];

      const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string): HTMLElement => {
        if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
        const el = new FakeElement('canvas');
        el.getContext = (kind: string) => {
          if (kind !== '2d') return null;
          return {
            fillStyle: '',
            save() {
              saveCalls += 1;
            },
            fillRect() {
              fillRectCalls += 1;
            },
          } as unknown as CanvasRenderingContext2D;
        };
        allocated.push(el);
        return el as unknown as HTMLElement;
      });

      try {
        access.battleSpotlightCanvas = null;
        // 5 consecutive partial-stub failures -> 0 saves, 0 fillRects, every canvas zeroed, breaker trips
        for (let i = 0; i < 5; i += 1) {
          expect(access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).toBeNull();
        }
        expect(saveCalls, 'incomplete spotlight stub must incur 0 save() calls').toBe(0);
        expect(fillRectCalls, 'incomplete spotlight stub must incur 0 fillRect() calls').toBe(0);
        expect(allocated).toHaveLength(5);
        for (const el of allocated) {
          expect(el.width).toBe(0);
          expect(el.height).toBe(0);
        }

        // 6th call sees tripped breaker -> 0 additional canvas allocations
        expect(access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height)).toBeNull();
        expect(allocated, 'tripped spotlight breaker stops further canvas allocations').toHaveLength(5);
      } finally {
        spy.mockRestore();
      }
    } finally {
      scene.dispose();
    }
  });

  it('[F6D-2b][P1] bakes Layers 1 & 3 cleanly on ellipse-only + createRadialGradient ctx lacking translate/scale (3 fills + 1 stroke)', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=71113' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const origCreate = document.createElement.bind(document);
      let saveDepth = 0;
      let fillRectCalls = 0;
      let fillCalls = 0;
      let strokeCalls = 0;
      let ellipseCalls = 0;
      let radialGradientCalls = 0;

      const spy = vi.spyOn(document, 'createElement').mockImplementation((tag: string): HTMLElement => {
        if (tag.toLowerCase() !== 'canvas') return origCreate(tag);
        const el = new FakeElement('canvas');
        el.getContext = (kind: string) => {
          if (kind !== '2d') return null;
          return {
            fillStyle: '',
            strokeStyle: '',
            lineWidth: 1,
            save() {
              saveDepth += 1;
            },
            restore() {
              saveDepth -= 1;
            },
            fillRect() {
              fillRectCalls += 1;
            },
            beginPath() {},
            ellipse() {
              ellipseCalls += 1;
            },
            fill() {
              fillCalls += 1;
            },
            stroke() {
              strokeCalls += 1;
            },
            createRadialGradient() {
              radialGradientCalls += 1;
              return { addColorStop() {} };
            },
          } as unknown as CanvasRenderingContext2D;
        };
        return el as unknown as HTMLElement;
      });

      try {
        access.battleSpotlightCanvas = null;
        const baked = access.ensureBattleSpotlightCanvas(VIEWPORT.width, VIEWPORT.height);
        expect(baked, 'ellipse-only ctx without translate/scale must still return a non-null baked canvas').not.toBeNull();
        expect(baked?.width).toBe(VIEWPORT.width);
        expect(baked?.height).toBe(VIEWPORT.height);
        expect(saveDepth, 'ctx save/restore depth must stay balanced').toBe(0);
        expect(fillRectCalls, 'Layer 1 atmospheric veil fillRect executed once').toBe(1);
        expect(radialGradientCalls, 'Layer 2 skipped cleanly when translate/scale are absent').toBe(0);
        expect(ellipseCalls, 'Layer 3 traced all 3 stone-court tray ellipses').toBe(3);
        expect(fillCalls, 'Layer 3 executed 3 ellipse fills').toBe(3);
        expect(strokeCalls, 'Layer 3 executed 1 mid-tray rim stroke').toBe(1);
      } finally {
        spy.mockRestore();
      }
    } finally {
      scene.dispose();
    }
  });

  it('[F6D-4][P2] caps reducedStimulus (non-reducedMotion) boss ultimate banner, ultimate SFX, and child-hit VFX in lockstep <= 280ms', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=71114' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const ultVisSpy = vi.spyOn(access.bossStageDirector, 'triggerUltimateUnleashed');
      const elemSfxSpy = vi.spyOn(access.audio, 'playElementalCombatSfx');
      const vfxSpy = vi.spyOn(access.vfx, 'trigger');
      const runBase = createRun(71114, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      const bossUnit = makeUnit({
        instanceId: 'boss_0',
        speciesId: 'corrode_abyss',
        name: '渊蚀兽',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        isActive: true,
        isBoss: true,
        hp: 150,
        maxHp: 220,
      });
      const ally0 = makeUnit({ instanceId: 'a0', element: 'metal', row: 'front', isActive: true });
      const ally1 = makeUnit({
        instanceId: 'a1',
        speciesId: 'ember_candle',
        name: '烛烬兽',
        clan: 'ember',
        element: 'fire',
        row: 'back',
        isActive: false,
      });
      const bossStage = {
        archetypeId: 'f3_abyss' as const,
        bossName: '渊蚀兽',
        bossTitle: '渊蚀守坛',
        clan: 'corrode' as const,
        element: 'water' as const,
        hp: 150,
        maxHp: 220,
        shield: 0,
        phase: 1 as const,
        maxPhases: 2 as const,
        phaseTitle: '渊潮凝盾',
        phaseThresholdsBp: [5000],
        weakness: 0,
        enrageStacks: 0,
        effectiveHostility: 20,
        statuses: [],
        charge: null,
        intentSummary: null,
      };

      // Case A: Beat-2 boss ultimate (rawUltDelayMs = 400ms >= 400ms) under reducedMotion=false, reducedStimulus=true
      access.reducedMotion = false;
      access.reducedStimulus = true;
      const beat2Battle = makeBattleView({
        isBoss: true,
        allies: [ally0, ally1],
        foes: [bossUnit],
        bossStage,
        recentEvents: [
          { id: 'sim_50_0', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_50_1', kind: 'hit', sourceId: 'a0', targetId: 'boss_0', value: 16, effectiveness: 'neutral', label: '16' },
          { id: 'sim_50_2', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 30, effectiveness: 'neutral', label: '30' },
          { id: 'sim_50_3', kind: 'hit', sourceId: 'boss_0', targetId: 'a1', value: 26, effectiveness: 'neutral', label: '26' },
        ],
      });
      const beat2SimEvents: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'corrode_seep', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'boss_0', skillId: 'echo_bell', damage: 16, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'abyss_deluge', damage: 30, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a1', skillId: 'abyss_deluge', damage: 26, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'boss_0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 56,
          targetsHit: 2,
          phase: 1,
          targetRow: 'all',
        },
      ];

      access.triggerFeedbackForStep(
        { ...runBase, tick: 50, phase: 'battle', lastEvents: beat2SimEvents },
        { ...access.currentVm, phase: 'battle', battle: beat2Battle },
        beat2Battle,
      );

      expect(ultVisSpy).toHaveBeenCalledTimes(1);
      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs).toBe(280);
      expect(ultVisSpy.mock.calls[0]?.[0]?.suppressFlash).toBe(true);

      const beat2UltSfx = elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate');
      expect(beat2UltSfx).toBeDefined();
      expect(beat2UltSfx?.[0]?.delaySec).toBeCloseTo(0.28, 5);
      expect(beat2UltSfx?.[0]?.delaySec ?? 0).toBeLessThanOrEqual(0.28);

      const childHitVfx0 = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_50_2');
      const childHitVfx1 = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_50_3');
      expect(childHitVfx0?.[1]?.delayMs, 'child hit 0 VFX aligned to 280ms cap').toBe(280);
      expect(childHitVfx1?.[1]?.delayMs, 'child hit 1 VFX aligned to 280ms cap').toBe(280);

      // Case B: Post-failed-pact boss ultimate (rawUltDelayMs = 600ms >= 400ms) also aligns at 280ms / 0.28s
      ultVisSpy.mockClear();
      elemSfxSpy.mockClear();
      vfxSpy.mockClear();
      const pactBattle = makeBattleView({
        isBoss: true,
        allies: [ally0, ally1],
        foes: [bossUnit],
        bossStage,
        recentEvents: [
          { id: 'sim_51_0', kind: 'bind_attempt', sourceId: null, targetId: 'boss_0', value: null, effectiveness: null, label: '结契' },
          { id: 'sim_51_1', kind: 'bind_fail_rage', sourceId: null, targetId: 'boss_0', value: 1, effectiveness: null, label: '结契失败' },
          { id: 'sim_51_2', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 32, effectiveness: 'neutral', label: '32' },
        ],
      });
      const pactSimEvents: SimEvent[] = [
        { type: 'pact_attempted', speciesId: 'corrode_abyss', targetUid: 'boss_0', chanceBp: 4000 },
        { type: 'pact_resolved', speciesId: 'corrode_abyss', succeeded: false, chanceBp: 4000, enraged: true },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'abyss_deluge', damage: 32, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'boss_0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 32,
          targetsHit: 1,
          phase: 1,
          targetRow: 'all',
        },
      ];

      access.triggerFeedbackForStep(
        { ...runBase, tick: 51, phase: 'battle', lastEvents: pactSimEvents },
        { ...access.currentVm, phase: 'battle', battle: pactBattle },
        pactBattle,
      );

      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs).toBe(280);
      const pactUltSfx = elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate');
      expect(pactUltSfx?.[0]?.delaySec).toBeCloseTo(0.28, 5);
      const pactChildVfx = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_51_2');
      expect(pactChildVfx?.[1]?.delayMs).toBe(280);

      // Case C: Shorter Beat-1 boss ultimate (200ms <= 280ms) stays 200ms / 0.20s (never inflated)
      ultVisSpy.mockClear();
      elemSfxSpy.mockClear();
      vfxSpy.mockClear();
      const beat1Battle = makeBattleView({
        isBoss: true,
        allies: [ally0, ally1],
        foes: [bossUnit],
        bossStage,
        recentEvents: [
          { id: 'sim_52_0', kind: 'hit', sourceId: 'a0', targetId: 'boss_0', value: 14, effectiveness: 'neutral', label: '14' },
          { id: 'sim_52_1', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 28, effectiveness: 'neutral', label: '28' },
        ],
      });
      const beat1SimEvents: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'boss_0', skillId: 'echo_bell', damage: 14, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'abyss_deluge', damage: 28, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'boss_0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 28,
          targetsHit: 1,
          phase: 1,
          targetRow: 'all',
        },
      ];

      access.triggerFeedbackForStep(
        { ...runBase, tick: 52, phase: 'battle', lastEvents: beat1SimEvents },
        { ...access.currentVm, phase: 'battle', battle: beat1Battle },
        beat1Battle,
      );

      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs).toBe(200);
      const beat1UltSfx = elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate');
      expect(beat1UltSfx?.[0]?.delaySec).toBeCloseTo(0.2, 5);
      const beat1ChildVfx = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_52_1');
      expect(beat1ChildVfx?.[1]?.delayMs).toBe(200);

      // Case D: Full mode (reducedMotion=false, reducedStimulus=false) keeps full 400ms / 0.40s / 400ms alignment
      ultVisSpy.mockClear();
      elemSfxSpy.mockClear();
      vfxSpy.mockClear();
      access.reducedStimulus = false;
      access.triggerFeedbackForStep(
        { ...runBase, tick: 50, phase: 'battle', lastEvents: beat2SimEvents },
        { ...access.currentVm, phase: 'battle', battle: beat2Battle },
        beat2Battle,
      );

      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs).toBe(400);
      const fullUltSfx = elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate');
      expect(fullUltSfx?.[0]?.delaySec).toBeCloseTo(0.4, 5);
      const fullChildVfx = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_50_2');
      expect(fullChildVfx?.[1]?.delayMs).toBe(400);
    } finally {
      scene.dispose();
    }
  });

  it('[F6D-4][P1] keeps boss-ult-triggered shield_break (VFX+SFX) and unit_fainted (VFX+SFX) in lockstep with the 280ms cap under reducedStimulus && !reducedMotion while preserving full & reducedMotion timelines', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=71115' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const ultVisSpy = vi.spyOn(access.bossStageDirector, 'triggerUltimateUnleashed');
      const elemSfxSpy = vi.spyOn(access.audio, 'playElementalCombatSfx');
      const battleAudioSpy = vi.spyOn(access.audio, 'playBattleEvent');
      const cueSpy = vi.spyOn(access.audio, 'playCue');
      const vfxSpy = vi.spyOn(access.vfx, 'trigger');
      const defeatSpy = vi.spyOn(access.vfx, 'triggerUnitDefeat');
      const runBase = createRun(71115, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      const bossUnit = makeUnit({
        instanceId: 'boss_0',
        speciesId: 'corrode_abyss',
        name: '渊蚀兽',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        isActive: true,
        isBoss: true,
        hp: 150,
        maxHp: 220,
      });
      const ally0 = makeUnit({
        instanceId: 'a0',
        element: 'metal',
        row: 'front',
        isActive: true,
        shield: 12,
      });
      const ally1 = makeUnit({
        instanceId: 'a1',
        speciesId: 'ember_candle',
        name: '烛烬兽',
        clan: 'ember',
        element: 'fire',
        row: 'back',
        isActive: false,
        hp: 20,
      });
      const bossStage = {
        archetypeId: 'f3_abyss' as const,
        bossName: '渊蚀兽',
        bossTitle: '渊蚀守坛',
        clan: 'corrode' as const,
        element: 'water' as const,
        hp: 150,
        maxHp: 220,
        shield: 0,
        phase: 1 as const,
        maxPhases: 2 as const,
        phaseTitle: '渊潮凝盾',
        phaseThresholdsBp: [5000],
        weakness: 0,
        enrageStacks: 0,
        effectiveHostility: 20,
        statuses: [],
        charge: null,
        intentSummary: null,
      };

      const beat2BreakDefeatBattle = makeBattleView({
        isBoss: true,
        allies: [
          { ...ally0, shield: 0 },
          { ...ally1, hp: 0 },
        ],
        foes: [bossUnit],
        bossStage,
        recentEvents: [
          { id: 'sim_60_0', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_60_1', kind: 'hit', sourceId: 'a0', targetId: 'boss_0', value: 16, effectiveness: 'neutral', label: '16' },
          { id: 'sim_60_2', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 18, effectiveness: 'neutral', label: '18' },
          { id: 'sim_60_3', kind: 'shield_break', sourceId: null, targetId: 'a0', value: null, effectiveness: null, label: '破盾' },
          { id: 'sim_60_4', kind: 'hit', sourceId: 'boss_0', targetId: 'a1', value: 26, effectiveness: 'neutral', label: '26' },
        ],
      });
      const beat2BreakDefeatSimEvents: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'corrode_seep', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'boss_0', skillId: 'echo_bell', damage: 16, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'abyss_deluge', damage: 18, relation: 'neutral', isCrit: false, blockedByShield: 12 },
        { type: 'shield_broken', targetUid: 'a0' },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a1', skillId: 'abyss_deluge', damage: 26, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'unit_fainted', uid: 'a1', side: 'player' },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'boss_0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 44,
          targetsHit: 2,
          phase: 1,
          targetRow: 'all',
        },
      ];

      // 1) Beat-2 boss ult under reducedStimulus && !reducedMotion: shield_break at 280ms/0.28s, unit_fainted at 315ms/0.315s
      access.reducedMotion = false;
      access.reducedStimulus = true;
      access.triggerFeedbackForStep(
        { ...runBase, tick: 60, phase: 'battle', lastEvents: beat2BreakDefeatSimEvents },
        { ...access.currentVm, phase: 'battle', battle: beat2BreakDefeatBattle },
        makeBattleView({ isBoss: true, allies: [ally0, ally1], foes: [bossUnit], bossStage }),
      );

      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs).toBe(280);
      expect(elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate')?.[0]?.delaySec).toBeCloseTo(0.28, 5);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_60_2')?.[1]?.delayMs).toBe(280);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_60_4')?.[1]?.delayMs).toBe(280);

      const rsBreakVfx = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_60_3');
      expect(rsBreakVfx?.[1]?.delayMs, 'Beat-2 boss-ult shield_break VFX must lockstep at 280ms').toBe(280);
      const rsBreakAudio = battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_60_3');
      expect(rsBreakAudio?.[2], 'Beat-2 boss-ult shield_break SFX must lockstep at 0.28s').toBeCloseTo(0.28, 5);
      const rsBreakCue = cueSpy.mock.calls.find(([cue]) => cue === 'shield-break');
      expect(rsBreakCue?.[1]?.delaySec, 'shield-break cue must lockstep at 0.28s').toBeCloseTo(0.28, 5);

      const rsDefeatVfx = defeatSpy.mock.calls.find(([uid]) => uid === 'a1');
      expect(rsDefeatVfx?.[2], 'Beat-2 boss-ult unit_fainted VFX must fire at 280 + 35 = 315ms').toBe(315);
      const rsDefeatCue = cueSpy.mock.calls.find(([cue]) => cue === 'unit-defeat');
      expect(rsDefeatCue?.[1]?.delaySec, 'Beat-2 boss-ult unit-defeat SFX must fire at 0.315s').toBeCloseTo(0.315, 5);

      // 2) Post-failed-pact boss ult under reducedStimulus && !reducedMotion: shield_break at 280ms/0.28s, unit_fainted at 315ms/0.315s
      ultVisSpy.mockClear();
      elemSfxSpy.mockClear();
      battleAudioSpy.mockClear();
      cueSpy.mockClear();
      vfxSpy.mockClear();
      defeatSpy.mockClear();

      const pactBreakDefeatBattle = makeBattleView({
        isBoss: true,
        allies: [{ ...ally0, shield: 0, hp: 0 }, ally1],
        foes: [bossUnit],
        bossStage,
        recentEvents: [
          { id: 'sim_61_0', kind: 'bind_attempt', sourceId: null, targetId: 'boss_0', value: null, effectiveness: null, label: '结契' },
          { id: 'sim_61_1', kind: 'bind_fail_rage', sourceId: null, targetId: 'boss_0', value: 1, effectiveness: null, label: '结契失败' },
          { id: 'sim_61_2', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 32, effectiveness: 'neutral', label: '32' },
          { id: 'sim_61_3', kind: 'shield_break', sourceId: null, targetId: 'a0', value: null, effectiveness: null, label: '破盾' },
        ],
      });
      const pactBreakDefeatSimEvents: SimEvent[] = [
        { type: 'pact_attempted', speciesId: 'corrode_abyss', targetUid: 'boss_0', chanceBp: 4000 },
        { type: 'pact_resolved', speciesId: 'corrode_abyss', succeeded: false, chanceBp: 4000, enraged: true },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'abyss_deluge', damage: 32, relation: 'neutral', isCrit: false, blockedByShield: 12 },
        { type: 'shield_broken', targetUid: 'a0' },
        { type: 'unit_fainted', uid: 'a0', side: 'player' },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'boss_0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 32,
          targetsHit: 1,
          phase: 1,
          targetRow: 'all',
        },
      ];

      access.triggerFeedbackForStep(
        { ...runBase, tick: 61, phase: 'battle', lastEvents: pactBreakDefeatSimEvents },
        { ...access.currentVm, phase: 'battle', battle: pactBreakDefeatBattle },
        makeBattleView({ isBoss: true, allies: [ally0, ally1], foes: [bossUnit], bossStage }),
      );

      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs).toBe(280);
      expect(elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate')?.[0]?.delaySec).toBeCloseTo(0.28, 5);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_61_2')?.[1]?.delayMs).toBe(280);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_61_3')?.[1]?.delayMs, 'post-pact shield_break VFX locksteps at 280ms').toBe(280);
      expect(battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_61_3')?.[2], 'post-pact shield_break SFX locksteps at 0.28s').toBeCloseTo(0.28, 5);
      expect(defeatSpy.mock.calls.find(([uid]) => uid === 'a0')?.[2], 'post-pact unit_fainted VFX fires at 315ms').toBe(315);
      expect(cueSpy.mock.calls.find(([cue]) => cue === 'unit-defeat')?.[1]?.delaySec, 'post-pact unit-defeat SFX fires at 0.315s').toBeCloseTo(0.315, 5);

      // 3) Full mode regression (reducedMotion=false, reducedStimulus=false): Beat-2 stays 400ms / 435ms, post-pact stays 440ms / 600ms / 635ms
      ultVisSpy.mockClear();
      elemSfxSpy.mockClear();
      battleAudioSpy.mockClear();
      cueSpy.mockClear();
      vfxSpy.mockClear();
      defeatSpy.mockClear();
      access.reducedMotion = false;
      access.reducedStimulus = false;

      access.triggerFeedbackForStep(
        { ...runBase, tick: 60, phase: 'battle', lastEvents: beat2BreakDefeatSimEvents },
        { ...access.currentVm, phase: 'battle', battle: beat2BreakDefeatBattle },
        makeBattleView({ isBoss: true, allies: [ally0, ally1], foes: [bossUnit], bossStage }),
      );

      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs).toBe(400);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_60_3')?.[1]?.delayMs, 'full-mode Beat-2 shield_break stays 400ms').toBe(400);
      expect(battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_60_3')?.[2]).toBeCloseTo(0.4, 5);
      expect(defeatSpy.mock.calls.find(([uid]) => uid === 'a1')?.[2], 'full-mode Beat-2 unit_fainted stays 435ms').toBe(435);
      expect(cueSpy.mock.calls.find(([cue]) => cue === 'unit-defeat')?.[1]?.delaySec).toBeCloseTo(0.435, 5);

      ultVisSpy.mockClear();
      elemSfxSpy.mockClear();
      battleAudioSpy.mockClear();
      cueSpy.mockClear();
      vfxSpy.mockClear();
      defeatSpy.mockClear();
      access.triggerFeedbackForStep(
        { ...runBase, tick: 61, phase: 'battle', lastEvents: pactBreakDefeatSimEvents },
        { ...access.currentVm, phase: 'battle', battle: pactBreakDefeatBattle },
        makeBattleView({ isBoss: true, allies: [ally0, ally1], foes: [bossUnit], bossStage }),
      );

      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_61_1')?.[1]?.delayMs, 'full-mode bind_fail_rage stays 440ms').toBe(440);
      expect(battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_61_1')?.[2]).toBeCloseTo(0.44, 5);
      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs, 'full-mode post-pact boss ult stays 600ms').toBe(600);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_61_3')?.[1]?.delayMs, 'full-mode post-pact shield_break stays 600ms').toBe(600);
      expect(defeatSpy.mock.calls.find(([uid]) => uid === 'a0')?.[2], 'full-mode post-pact unit_fainted stays 635ms').toBe(635);

      // 4) reducedMotion=true regression: bind_fail_rage stays 160ms, post-pact hit/shield_break 260ms, defeat 295ms
      ultVisSpy.mockClear();
      elemSfxSpy.mockClear();
      battleAudioSpy.mockClear();
      cueSpy.mockClear();
      vfxSpy.mockClear();
      defeatSpy.mockClear();
      access.reducedMotion = true;
      access.reducedStimulus = true;

      access.triggerFeedbackForStep(
        { ...runBase, tick: 61, phase: 'battle', lastEvents: pactBreakDefeatSimEvents },
        { ...access.currentVm, phase: 'battle', battle: pactBreakDefeatBattle },
        makeBattleView({ isBoss: true, allies: [ally0, ally1], foes: [bossUnit], bossStage }),
      );

      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_61_1')?.[1]?.delayMs).toBe(160);
      expect(battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_61_1')?.[2]).toBeCloseTo(0.16, 5);
      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs).toBeUndefined();
      expect(elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate')?.[0]?.delaySec).toBeCloseTo(0.26, 5);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_61_2')?.[1]?.delayMs).toBe(260);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_61_3')?.[1]?.delayMs).toBe(260);
      expect(defeatSpy.mock.calls.find(([uid]) => uid === 'a0')?.[2]).toBe(295);
      expect(cueSpy.mock.calls.find(([cue]) => cue === 'unit-defeat')?.[1]?.delaySec).toBeCloseTo(0.295, 5);
    } finally {
      scene.dispose();
    }
  });

  it('[F6D-4][P2] preserves strict bind_fail_rage < boss_ult causality on both VFX & SFX under reducedStimulus && !reducedMotion without regressing non-ult failed pacts or prior-hit monotonicity', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=71116' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const ultVisSpy = vi.spyOn(access.bossStageDirector, 'triggerUltimateUnleashed');
      const elemSfxSpy = vi.spyOn(access.audio, 'playElementalCombatSfx');
      const battleAudioSpy = vi.spyOn(access.audio, 'playBattleEvent');
      const cueSpy = vi.spyOn(access.audio, 'playCue');
      const vfxSpy = vi.spyOn(access.vfx, 'trigger');
      const defeatSpy = vi.spyOn(access.vfx, 'triggerUnitDefeat');
      const runBase = createRun(71116, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      const bossUnit = makeUnit({
        instanceId: 'boss_0',
        speciesId: 'corrode_abyss',
        name: '渊蚀兽',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        isActive: true,
        isBoss: true,
        hp: 150,
        maxHp: 220,
      });
      const addUnit = makeUnit({
        instanceId: 'f1',
        speciesId: 'corrode_newt',
        name: '蚀螈',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'back',
        isActive: false,
        hp: 60,
        maxHp: 60,
      });
      const ally0 = makeUnit({ instanceId: 'a0', element: 'metal', row: 'front', isActive: true });
      const ally1 = makeUnit({
        instanceId: 'a1',
        speciesId: 'ember_candle',
        name: '烛烬兽',
        clan: 'ember',
        element: 'fire',
        row: 'back',
        isActive: false,
      });
      const bossStage = {
        archetypeId: 'f3_abyss' as const,
        bossName: '渊蚀兽',
        bossTitle: '渊蚀守坛',
        clan: 'corrode' as const,
        element: 'water' as const,
        hp: 150,
        maxHp: 220,
        shield: 0,
        phase: 1 as const,
        maxPhases: 2 as const,
        phaseTitle: '渊潮凝盾',
        phaseThresholdsBp: [5000],
        weakness: 0,
        enrageStacks: 0,
        effectiveHostility: 20,
        statuses: [],
        charge: null,
        intentSummary: null,
      };

      // A) Post-failed-pact boss ultimate under reducedStimulus && !reducedMotion:
      //    bind_fail_rage resolves at 160ms / 0.16s STRICTLY BEFORE boss ultimate at 280ms / 0.28s
      access.reducedMotion = false;
      access.reducedStimulus = true;
      const pactUltBattle = makeBattleView({
        isBoss: true,
        allies: [ally0, ally1],
        foes: [bossUnit],
        bossStage,
        recentEvents: [
          { id: 'sim_62_0', kind: 'bind_attempt', sourceId: null, targetId: 'boss_0', value: null, effectiveness: null, label: '结契' },
          { id: 'sim_62_1', kind: 'bind_fail_rage', sourceId: null, targetId: 'boss_0', value: 1, effectiveness: null, label: '结契失败' },
          { id: 'sim_62_2', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 32, effectiveness: 'neutral', label: '32' },
        ],
      });
      const pactUltSimEvents: SimEvent[] = [
        { type: 'pact_attempted', speciesId: 'corrode_abyss', targetUid: 'boss_0', chanceBp: 4000 },
        { type: 'pact_resolved', speciesId: 'corrode_abyss', succeeded: false, chanceBp: 4000, enraged: true },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'abyss_deluge', damage: 32, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'boss_0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 32,
          targetsHit: 1,
          phase: 1,
          targetRow: 'all',
        },
      ];

      access.triggerFeedbackForStep(
        { ...runBase, tick: 62, phase: 'battle', lastEvents: pactUltSimEvents },
        { ...access.currentVm, phase: 'battle', battle: pactUltBattle },
        pactUltBattle,
      );

      const bindFailVfxMs = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_62_1')?.[1]?.delayMs ?? -1;
      const bindFailAudioSec = battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_62_1')?.[2] ?? -1;
      const bindFailCueSec = cueSpy.mock.calls.find(([cue]) => cue === 'bind-fail')?.[1]?.delaySec ?? -1;
      const ultBannerMs = ultVisSpy.mock.calls[0]?.[0]?.delayMs ?? -1;
      const ultHitVfxMs = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_62_2')?.[1]?.delayMs ?? -1;
      const ultSfxSec = elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate')?.[0]?.delaySec ?? -1;

      expect(bindFailVfxMs, 'compact boss-ult bind_fail_rage VFX resolves at 160ms').toBe(160);
      expect(bindFailAudioSec, 'compact boss-ult bind-fail battle SFX resolves at 0.16s').toBeCloseTo(0.16, 5);
      expect(bindFailCueSec, 'compact boss-ult bind-fail cue resolves at 0.16s').toBeCloseTo(0.16, 5);
      expect(ultBannerMs).toBe(280);
      expect(ultHitVfxMs).toBe(280);
      expect(ultSfxSec).toBeCloseTo(0.28, 5);
      expect(bindFailVfxMs, 'bind_fail_rage VFX must strictly precede boss ult banner').toBeLessThan(ultBannerMs);
      expect(bindFailVfxMs, 'bind_fail_rage VFX must strictly precede boss ult hit VFX').toBeLessThan(ultHitVfxMs);
      expect(bindFailCueSec, 'bind-fail SFX must strictly precede boss ult SFX').toBeLessThan(ultSfxSec);

      // B) Non-boss-ult failed pact under reducedStimulus && !reducedMotion keeps full 440ms -> 600ms pacing
      ultVisSpy.mockClear();
      elemSfxSpy.mockClear();
      battleAudioSpy.mockClear();
      cueSpy.mockClear();
      vfxSpy.mockClear();

      const nonUltPactBattle = makeBattleView({
        isBoss: true,
        allies: [ally0, ally1],
        foes: [bossUnit],
        bossStage,
        recentEvents: [
          { id: 'sim_63_0', kind: 'bind_attempt', sourceId: null, targetId: 'boss_0', value: null, effectiveness: null, label: '结契' },
          { id: 'sim_63_1', kind: 'bind_fail_rage', sourceId: null, targetId: 'boss_0', value: 1, effectiveness: null, label: '结契失败' },
          { id: 'sim_63_2', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 14, effectiveness: 'neutral', label: '14' },
        ],
      });
      const nonUltPactSimEvents: SimEvent[] = [
        { type: 'pact_attempted', speciesId: 'corrode_abyss', targetUid: 'boss_0', chanceBp: 4000 },
        { type: 'pact_resolved', speciesId: 'corrode_abyss', succeeded: false, chanceBp: 4000, enraged: true },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'corrode_seep', damage: 14, relation: 'neutral', isCrit: false, blockedByShield: 0 },
      ];

      access.triggerFeedbackForStep(
        { ...runBase, tick: 63, phase: 'battle', lastEvents: nonUltPactSimEvents },
        { ...access.currentVm, phase: 'battle', battle: nonUltPactBattle },
        nonUltPactBattle,
      );

      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_63_1')?.[1]?.delayMs, 'non-ult failed pact keeps 440ms bind_fail_rage').toBe(440);
      expect(battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_63_1')?.[2]).toBeCloseTo(0.44, 5);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_63_2')?.[1]?.delayMs, 'non-ult enraged hit keeps 600ms').toBe(600);

      // C) Strict monotonic beat compression on 4-beat step under reducedStimulus && !reducedMotion:
      //    Beat 0 (0ms) < Beat 1 (93ms) < Beat 2 (187ms) < Beat 3 boss ult (280ms) < unit_fainted (315ms).
      ultVisSpy.mockClear();
      elemSfxSpy.mockClear();
      battleAudioSpy.mockClear();
      cueSpy.mockClear();
      vfxSpy.mockClear();
      defeatSpy.mockClear();

      const multiBeatKillBattle = makeBattleView({
        isBoss: true,
        allies: [{ ...ally0, hp: 0 }, ally1],
        foes: [bossUnit, addUnit],
        bossStage,
        recentEvents: [
          { id: 'sim_64_0', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'sim_64_1', kind: 'hit', sourceId: 'a1', targetId: 'f1', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'sim_64_2', kind: 'hit', sourceId: 'f1', targetId: 'a0', value: 12, effectiveness: 'neutral', label: '12' },
          { id: 'sim_64_3', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 30, effectiveness: 'neutral', label: '30' },
        ],
      });
      const multiBeatKillSimEvents: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_bell', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a1', targetUid: 'f1', skillId: 'ember_flick', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'f1', targetUid: 'a0', skillId: 'corrode_seep', damage: 12, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'abyss_deluge', damage: 30, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'unit_fainted', uid: 'a0', side: 'player' },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'boss_0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 30,
          targetsHit: 1,
          phase: 1,
          targetRow: 'all',
        },
      ];

      access.triggerFeedbackForStep(
        { ...runBase, tick: 64, phase: 'battle', lastEvents: multiBeatKillSimEvents },
        { ...access.currentVm, phase: 'battle', battle: multiBeatKillBattle },
        makeBattleView({ isBoss: true, allies: [ally0, ally1], foes: [bossUnit, addUnit], bossStage }),
      );

      const d64_0 = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_64_0')?.[1]?.delayMs ?? 0;
      const d64_1 = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_64_1')?.[1]?.delayMs ?? -1;
      const d64_2 = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_64_2')?.[1]?.delayMs ?? -1;
      const d64_3 = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_64_3')?.[1]?.delayMs ?? -1;
      const defeat64 = defeatSpy.mock.calls.find(([uid]) => uid === 'a0')?.[2] ?? -1;
      expect(d64_0, 'Beat 0 compresses to 0ms').toBe(0);
      expect(d64_1, 'Beat 1 compresses to 93ms').toBe(93);
      expect(d64_2, 'Beat 2 compresses to 187ms (< Beat 3 boss ult 280ms)').toBe(187);
      expect(d64_3, 'Beat 3 boss ult lands at 280ms').toBe(280);
      expect(d64_0).toBeLessThan(d64_1);
      expect(d64_1).toBeLessThan(d64_2);
      expect(d64_2).toBeLessThan(d64_3);
      expect(d64_3).toBeLessThan(defeat64);
      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs).toBe(280);
      expect(elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate')?.[0]?.delaySec).toBeCloseTo(0.28, 5);
      expect(defeat64, 'unit_fainted fires strictly after Beat-3 boss ult at 280 + 35 = 315ms').toBe(315);
      expect(cueSpy.mock.calls.find(([cue]) => cue === 'unit-defeat')?.[1]?.delaySec).toBeCloseTo(0.315, 5);
    } finally {
      scene.dispose();
    }
  });

  it('[Audit-F3][P1] keeps Beat-3 boss-ult shield_break VFX+SFX locked to 280ms/0.28s after Beat-2 hit on same target and preserves Beat-2 boss-ult weakness_add causality (< unit_fainted)', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=71117' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const ultVisSpy = vi.spyOn(access.bossStageDirector, 'triggerUltimateUnleashed');
      const elemSfxSpy = vi.spyOn(access.audio, 'playElementalCombatSfx');
      const battleAudioSpy = vi.spyOn(access.audio, 'playBattleEvent');
      const cueSpy = vi.spyOn(access.audio, 'playCue');
      const vfxSpy = vi.spyOn(access.vfx, 'trigger');
      const defeatSpy = vi.spyOn(access.vfx, 'triggerUnitDefeat');
      const runBase = createRun(71117, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      const bossUnit = makeUnit({
        instanceId: 'boss_0',
        speciesId: 'corrode_abyss',
        name: '渊蚀兽',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        isActive: true,
        isBoss: true,
        hp: 150,
        maxHp: 220,
      });
      const addUnit = makeUnit({
        instanceId: 'f1',
        speciesId: 'corrode_newt',
        name: '蚀螈',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'back',
        isActive: false,
        hp: 60,
        maxHp: 60,
      });
      const ally0 = makeUnit({
        instanceId: 'a0',
        element: 'metal',
        row: 'front',
        isActive: true,
        shield: 12,
      });
      const ally1 = makeUnit({
        instanceId: 'a1',
        speciesId: 'ember_candle',
        name: '烛烬兽',
        clan: 'ember',
        element: 'fire',
        row: 'back',
        isActive: false,
        hp: 20,
      });
      const bossStage = {
        archetypeId: 'f3_abyss' as const,
        bossName: '渊蚀兽',
        bossTitle: '渊蚀守坛',
        clan: 'corrode' as const,
        element: 'water' as const,
        hp: 150,
        maxHp: 220,
        shield: 0,
        phase: 1 as const,
        maxPhases: 2 as const,
        phaseTitle: '渊潮凝盾',
        phaseThresholdsBp: [5000],
        weakness: 0,
        enrageStacks: 0,
        effectiveHostility: 20,
        statuses: [],
        charge: null,
        intentSummary: null,
      };

      // (1) Beat-3 boss-ult shield_break after Beat-2 hit on a0 under reducedStimulus && !reducedMotion
      access.reducedMotion = false;
      access.reducedStimulus = true;
      const beat3ShieldBreakBattle = makeBattleView({
        isBoss: true,
        allies: [{ ...ally0, shield: 0, hp: 0 }, ally1],
        foes: [bossUnit, addUnit],
        bossStage,
        recentEvents: [
          { id: 'sim_65_0', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'sim_65_1', kind: 'hit', sourceId: 'a1', targetId: 'f1', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'sim_65_2', kind: 'hit', sourceId: 'f1', targetId: 'a0', value: 0, effectiveness: 'neutral', label: '0' },
          { id: 'sim_65_3', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 28, effectiveness: 'neutral', label: '28' },
          { id: 'sim_65_4', kind: 'shield_break', sourceId: null, targetId: 'a0', value: null, effectiveness: null, label: '破盾' },
        ],
      });
      const beat3ShieldBreakSimEvents: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'echo_bell', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a1', targetUid: 'f1', skillId: 'ember_flick', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'f1', targetUid: 'a0', skillId: 'corrode_seep', damage: 0, relation: 'neutral', isCrit: false, blockedByShield: 6 },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'abyss_deluge', damage: 28, relation: 'neutral', isCrit: false, blockedByShield: 6 },
        { type: 'shield_broken', targetUid: 'a0' },
        { type: 'unit_fainted', uid: 'a0', side: 'player' },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'boss_0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 28,
          targetsHit: 1,
          phase: 1,
          targetRow: 'all',
        },
      ];

      access.triggerFeedbackForStep(
        { ...runBase, tick: 65, phase: 'battle', lastEvents: beat3ShieldBreakSimEvents },
        { ...access.currentVm, phase: 'battle', battle: beat3ShieldBreakBattle },
        makeBattleView({ isBoss: true, allies: [ally0, ally1], foes: [bossUnit, addUnit], bossStage }),
      );

      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_65_0')?.[1]?.delayMs ?? 0).toBe(0);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_65_1')?.[1]?.delayMs).toBe(93);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_65_2')?.[1]?.delayMs).toBe(187);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_65_3')?.[1]?.delayMs).toBe(280);
      expect(
        vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_65_4')?.[1]?.delayMs,
        'Beat-3 boss-ult shield_break VFX must stay locked to 280ms after Beat-2 hit on a0',
      ).toBe(280);
      expect(
        battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_65_4')?.[2],
        'Beat-3 boss-ult shield_break SFX must stay locked to 0.28s after Beat-2 hit on a0',
      ).toBeCloseTo(0.28, 5);
      expect(
        cueSpy.mock.calls.find(([cue]) => cue === 'shield-break')?.[1]?.delaySec,
        'Beat-3 shield-break cue must lockstep at 0.28s',
      ).toBeCloseTo(0.28, 5);
      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs).toBe(280);
      expect(elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate')?.[0]?.delaySec).toBeCloseTo(0.28, 5);
      expect(defeatSpy.mock.calls.find(([uid]) => uid === 'a0')?.[2]).toBe(315);
      expect(cueSpy.mock.calls.find(([cue]) => cue === 'unit-defeat')?.[1]?.delaySec).toBeCloseTo(0.315, 5);

      // (2) Beat-2 boss-ult weakness_add (weakness_applied, skillId === null) + unit_fainted under reducedStimulus && !reducedMotion:
      //     weakness_add VFX+SFX must fire at 280ms / 0.28s, strictly before unit_fainted at 315ms / 0.315s.
      ultVisSpy.mockClear();
      elemSfxSpy.mockClear();
      battleAudioSpy.mockClear();
      cueSpy.mockClear();
      vfxSpy.mockClear();
      defeatSpy.mockClear();

      const beat2WeaknessBattle = makeBattleView({
        isBoss: true,
        allies: [ally0, { ...ally1, hp: 0 }],
        foes: [bossUnit],
        bossStage,
        recentEvents: [
          { id: 'sim_66_0', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 6, effectiveness: 'neutral', label: '6' },
          { id: 'sim_66_1', kind: 'hit', sourceId: 'a0', targetId: 'boss_0', value: 16, effectiveness: 'neutral', label: '16' },
          { id: 'sim_66_2', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 20, effectiveness: 'neutral', label: '20' },
          { id: 'sim_66_3', kind: 'weakness_add', sourceId: null, targetId: 'a0', value: 1, effectiveness: null, label: '虚弱 +1' },
          { id: 'sim_66_4', kind: 'hit', sourceId: 'boss_0', targetId: 'a1', value: 26, effectiveness: 'neutral', label: '26' },
        ],
      });
      const beat2WeaknessSimEvents: SimEvent[] = [
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'corrode_seep', damage: 6, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'a0', targetUid: 'boss_0', skillId: 'echo_bell', damage: 16, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'abyss_deluge', damage: 20, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'weakness_applied', targetUid: 'a0', stacks: 1, totalWeakness: 1 },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a1', skillId: 'abyss_deluge', damage: 26, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'unit_fainted', uid: 'a1', side: 'player' },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'boss_0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 46,
          targetsHit: 2,
          phase: 1,
          targetRow: 'all',
        },
      ];

      access.triggerFeedbackForStep(
        { ...runBase, tick: 66, phase: 'battle', lastEvents: beat2WeaknessSimEvents },
        { ...access.currentVm, phase: 'battle', battle: beat2WeaknessBattle },
        makeBattleView({ isBoss: true, allies: [ally0, ally1], foes: [bossUnit], bossStage }),
      );

      const weakVfxMs = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_66_3')?.[1]?.delayMs ?? -1;
      const weakAudioSec = battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_66_3')?.[2] ?? -1;
      const weakCueSec = cueSpy.mock.calls.find(([cue]) => cue === 'weakness-add')?.[1]?.delaySec ?? -1;
      const weakDefeatMs = defeatSpy.mock.calls.find(([uid]) => uid === 'a1')?.[2] ?? -1;
      const weakDefeatSec = cueSpy.mock.calls.find(([cue]) => cue === 'unit-defeat')?.[1]?.delaySec ?? -1;

      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_66_0')?.[1]?.delayMs ?? 0).toBe(0);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_66_1')?.[1]?.delayMs).toBe(140);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_66_2')?.[1]?.delayMs).toBe(280);
      expect(weakVfxMs, 'Beat-2 boss-ult weakness_add VFX must align to 280ms').toBe(280);
      expect(weakAudioSec, 'Beat-2 boss-ult weakness_add battle SFX must align to 0.28s').toBeCloseTo(0.28, 5);
      expect(weakCueSec, 'Beat-2 boss-ult weakness-add cue must align to 0.28s').toBeCloseTo(0.28, 5);
      expect(weakDefeatMs, 'Beat-2 boss-ult unit_fainted VFX must fire at 315ms').toBe(315);
      expect(weakDefeatSec, 'Beat-2 boss-ult unit-defeat SFX must fire at 0.315s').toBeCloseTo(0.315, 5);
      expect(weakVfxMs, 'weakness_add VFX must fire strictly before unit_fainted').toBeLessThan(weakDefeatMs);
      expect(weakCueSec, 'weakness_add SFX must fire strictly before unit-defeat SFX').toBeLessThan(weakDefeatSec);

      // (3) Full-mode regression check: reducedStimulus=false keeps Beat-2 weakness_add at 400ms and unit_fainted at 435ms
      ultVisSpy.mockClear();
      elemSfxSpy.mockClear();
      battleAudioSpy.mockClear();
      cueSpy.mockClear();
      vfxSpy.mockClear();
      defeatSpy.mockClear();
      access.reducedStimulus = false;

      access.triggerFeedbackForStep(
        { ...runBase, tick: 66, phase: 'battle', lastEvents: beat2WeaknessSimEvents },
        { ...access.currentVm, phase: 'battle', battle: beat2WeaknessBattle },
        makeBattleView({ isBoss: true, allies: [ally0, ally1], foes: [bossUnit], bossStage }),
      );

      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_66_1')?.[1]?.delayMs).toBe(200);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_66_3')?.[1]?.delayMs).toBe(400);
      expect(battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_66_3')?.[2]).toBeCloseTo(0.4, 5);
      expect(defeatSpy.mock.calls.find(([uid]) => uid === 'a1')?.[2]).toBe(435);
    } finally {
      scene.dispose();
    }
  });

  it('[Audit-F5][P2] wires active floor into battleEntrance.start() on explore->battle transitions for Floor 3 and Floor 5', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=71118' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const baseRun =
        access.runState ??
        createRun(71118, {
          starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
          content: CONTENT_PACK,
        });
      const startSpy = vi.spyOn(
        access.battleEntrance as unknown as { start: (opts: Record<string, unknown>) => void },
        'start',
      );

      for (const targetFloor of [3, 5] as const) {
        startSpy.mockClear();
        const prevState: RunState = {
          ...baseRun,
          phase: 'explore',
          floor: targetFloor,
          battle: null,
          lastEvents: [],
        };
        const encounterId = `enc_floor_${targetFloor}`;
        const nextState: RunState = {
          ...baseRun,
          phase: 'battle',
          floor: targetFloor,
          tick: baseRun.tick + targetFloor,
          battle: {
            encounterId,
            isBoss: targetFloor === 5,
            enemies: [
              {
                uid: `foe_f${targetFloor}`,
                speciesId: targetFloor === 5 ? 'corrode_abyss' : 'corrode_newt',
                level: targetFloor + 2,
                hp: 80,
                maxHp: 80,
                shield: 0,
                maxShield: 0,
                atk: 14,
                def: 8,
                spd: 10,
                weakness: 0,
                enrageStacks: 0,
                statuses: [],
                skillIds: ['corrode_seep'],
                isBoss: targetFloor === 5,
                row: 'front',
              },
            ],
            turn: 1,
            activePartyIndex: 0,
            selectedTargetIndex: 0,
            fleeAttempts: 0,
            pactAttempted: false,
          } as unknown as NonNullable<RunState['battle']>,
          lastEvents: [],
        };

        access.updatePresentationState({ type: 'move', dir: 'right' }, prevState, nextState, null);

        expect(startSpy, `Floor ${targetFloor} transition must call battleEntrance.start`).toHaveBeenCalledTimes(1);
        expect(startSpy.mock.calls[0]?.[0], `Floor ${targetFloor} must pass floor into battleEntrance.start`).toMatchObject({
          floor: targetFloor,
        });
        expect(
          access.battleEntrance.getFloor?.(),
          `battleEntrance.getFloor() must return ${targetFloor} after Floor ${targetFloor} transition`,
        ).toBe(targetFloor);
      }
    } finally {
      scene.dispose();
    }
  });

  it('[Audit-3c8df7e6][P1] compacts bind_success symmetrically to 160ms on reducedStimulus boss-ult turns so add hit, boss ult, weakness_add, and unit_fainted stay causally ordered while preserving full, non-ult, and reducedMotion pacing', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=71119' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const ultVisSpy = vi.spyOn(access.bossStageDirector, 'triggerUltimateUnleashed');
      const elemSfxSpy = vi.spyOn(access.audio, 'playElementalCombatSfx');
      const battleAudioSpy = vi.spyOn(access.audio, 'playBattleEvent');
      const cueSpy = vi.spyOn(access.audio, 'playCue');
      const vfxSpy = vi.spyOn(access.vfx, 'trigger');
      const defeatSpy = vi.spyOn(access.vfx, 'triggerUnitDefeat');
      const runBase = createRun(71119, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      const bossUnit = makeUnit({
        instanceId: 'boss_0',
        speciesId: 'corrode_abyss',
        name: '渊蚀兽',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        isActive: true,
        isBoss: true,
        hp: 150,
        maxHp: 220,
      });
      const add1Unit = makeUnit({
        instanceId: 'add_1',
        speciesId: 'corrode_newt',
        name: '蚀螈甲',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'back',
        isActive: false,
        hp: 18,
        maxHp: 60,
      });
      const add2Unit = makeUnit({
        instanceId: 'add_2',
        speciesId: 'corrode_newt',
        name: '蚀螈乙',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'back',
        isActive: false,
        hp: 60,
        maxHp: 60,
      });
      const ally0 = makeUnit({ instanceId: 'a0', element: 'metal', row: 'front', isActive: true, hp: 36 });
      const ally1 = makeUnit({
        instanceId: 'a1',
        speciesId: 'ember_candle',
        name: '烛烬兽',
        clan: 'ember',
        element: 'fire',
        row: 'back',
        isActive: false,
      });
      const bossStage = {
        archetypeId: 'f3_abyss' as const,
        bossName: '渊蚀兽',
        bossTitle: '渊蚀守坛',
        clan: 'corrode' as const,
        element: 'water' as const,
        hp: 150,
        maxHp: 220,
        shield: 0,
        phase: 1 as const,
        maxPhases: 2 as const,
        phaseTitle: '渊潮凝盾',
        phaseThresholdsBp: [5000],
        weakness: 0,
        enrageStacks: 0,
        effectiveHostility: 20,
        statuses: [],
        charge: null,
        intentSummary: null,
      };

      const prevBossAddBattle = makeBattleView({
        isBoss: true,
        allies: [ally0, ally1],
        foes: [bossUnit, add1Unit, add2Unit],
        bossStage,
      });

      const bindSuccessBossUltBattle = makeBattleView({
        isBoss: true,
        allies: [{ ...ally0, hp: 0 }, ally1],
        foes: [bossUnit, add2Unit],
        bossStage,
        recentEvents: [
          { id: 'sim_67_0', kind: 'bind_attempt', sourceId: null, targetId: 'add_1', value: 80, effectiveness: null, label: '结契 80%' },
          { id: 'sim_67_1', kind: 'bind_success', sourceId: null, targetId: 'add_1', value: 80, effectiveness: null, label: '结契成功' },
          { id: 'sim_67_2', kind: 'hit', sourceId: 'add_2', targetId: 'a0', value: 10, effectiveness: 'neutral', label: '10' },
          { id: 'sim_67_3', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 28, effectiveness: 'neutral', label: '28' },
          { id: 'sim_67_4', kind: 'weakness_add', sourceId: null, targetId: 'a0', value: 1, effectiveness: null, label: '虚弱 +1' },
        ],
      });
      const bindSuccessBossUltSimEvents: SimEvent[] = [
        { type: 'pact_attempted', speciesId: 'corrode_newt', targetUid: 'add_1', chanceBp: 8000 },
        { type: 'pact_resolved', speciesId: 'corrode_newt', succeeded: true, chanceBp: 8000, enraged: false },
        { type: 'attack_resolved', actorUid: 'add_2', targetUid: 'a0', skillId: 'corrode_seep', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'abyss_deluge', damage: 28, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'weakness_applied', targetUid: 'a0', stacks: 1, totalWeakness: 1 },
        { type: 'unit_fainted', uid: 'a0', side: 'player' },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'boss_0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 28,
          targetsHit: 1,
          phase: 1,
          targetRow: 'all',
        },
      ];

      // 1) reducedStimulus = true, reducedMotion = false:
      //    bind_attempt(0) < bind_success(160) < add_2 Beat-0 hit(280) <= boss_0 ult(280) == weakness_add(280) < unit_fainted(315)
      access.reducedMotion = false;
      access.reducedStimulus = true;
      access.triggerFeedbackForStep(
        { ...runBase, tick: 67, phase: 'battle', lastEvents: bindSuccessBossUltSimEvents },
        { ...access.currentVm, phase: 'battle', battle: bindSuccessBossUltBattle },
        prevBossAddBattle,
      );

      const rsBindAttemptMs = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_0')?.[1]?.delayMs ?? 0;
      const rsBindSuccessMs = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_1')?.[1]?.delayMs ?? -1;
      const rsBindSuccessAudioSec = battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_1')?.[2] ?? -1;
      const rsBindSuccessCueSec = cueSpy.mock.calls.find(([cue]) => cue === 'bind-success')?.[1]?.delaySec ?? -1;
      const rsAdd2HitMs = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_2')?.[1]?.delayMs ?? -1;
      const rsBossUltHitMs = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_3')?.[1]?.delayMs ?? -1;
      const rsBossUltBannerMs = ultVisSpy.mock.calls[0]?.[0]?.delayMs ?? -1;
      const rsBossUltSfxSec = elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate')?.[0]?.delaySec ?? -1;
      const rsWeaknessMs = vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_4')?.[1]?.delayMs ?? -1;
      const rsWeaknessAudioSec = battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_4')?.[2] ?? -1;
      const rsWeaknessCueSec = cueSpy.mock.calls.find(([cue]) => cue === 'weakness-add')?.[1]?.delaySec ?? -1;
      const rsDefeatMs = defeatSpy.mock.calls.find(([uid]) => uid === 'a0')?.[2] ?? -1;
      const rsDefeatCueSec = cueSpy.mock.calls.find(([cue]) => cue === 'unit-defeat')?.[1]?.delaySec ?? -1;

      expect(rsBindAttemptMs, 'bind_attempt VFX fires at 0ms').toBe(0);
      expect(rsBindSuccessMs, 'compact boss-ult bind_success VFX fires at 160ms').toBe(160);
      expect(rsBindSuccessAudioSec, 'compact boss-ult bind_success battle SFX fires at 0.16s').toBeCloseTo(0.16, 5);
      expect(rsBindSuccessCueSec, 'compact boss-ult bind-success cue fires at 0.16s').toBeCloseTo(0.16, 5);
      expect(rsAdd2HitMs, 'add_2 Beat-0 hit aligns to 280ms floor').toBe(280);
      expect(rsBossUltHitMs, 'boss_0 ult hit VFX aligns to 280ms').toBe(280);
      expect(rsBossUltBannerMs, 'boss_0 ult banner aligns to 280ms').toBe(280);
      expect(rsBossUltSfxSec, 'boss_0 ult SFX aligns to 0.28s').toBeCloseTo(0.28, 5);
      expect(rsWeaknessMs, 'weakness_add VFX aligns to 280ms').toBe(280);
      expect(rsWeaknessAudioSec, 'weakness_add battle SFX aligns to 0.28s').toBeCloseTo(0.28, 5);
      expect(rsWeaknessCueSec, 'weakness-add cue aligns to 0.28s').toBeCloseTo(0.28, 5);
      expect(rsDefeatMs, 'unit_fainted(a0) VFX fires at 315ms').toBe(315);
      expect(rsDefeatCueSec, 'unit-defeat SFX fires at 0.315s').toBeCloseTo(0.315, 5);
      expect(rsBindAttemptMs).toBeLessThan(rsBindSuccessMs);
      expect(rsBindSuccessMs).toBeLessThan(rsAdd2HitMs);
      expect(rsAdd2HitMs).toBeLessThanOrEqual(rsBossUltHitMs);
      expect(rsBossUltHitMs).toBeLessThan(rsDefeatMs);
      expect(rsWeaknessMs).toBeLessThan(rsDefeatMs);
      expect(rsBindSuccessCueSec).toBeLessThan(rsBossUltSfxSec);
      expect(rsWeaknessCueSec).toBeLessThan(rsDefeatCueSec);

      // 2) Full-mode control (reducedStimulus = false, reducedMotion = false):
      //    bind_success = 440, add_2 / boss ult / weakness_add = 560, unit_fainted = 595
      ultVisSpy.mockClear();
      elemSfxSpy.mockClear();
      battleAudioSpy.mockClear();
      cueSpy.mockClear();
      vfxSpy.mockClear();
      defeatSpy.mockClear();
      access.reducedMotion = false;
      access.reducedStimulus = false;

      access.triggerFeedbackForStep(
        { ...runBase, tick: 68, phase: 'battle', lastEvents: bindSuccessBossUltSimEvents },
        { ...access.currentVm, phase: 'battle', battle: bindSuccessBossUltBattle },
        prevBossAddBattle,
      );

      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_1')?.[1]?.delayMs, 'full-mode bind_success stays 440ms').toBe(440);
      expect(battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_1')?.[2]).toBeCloseTo(0.44, 5);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_2')?.[1]?.delayMs, 'full-mode add_2 hit stays 560ms').toBe(560);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_3')?.[1]?.delayMs, 'full-mode boss ult hit stays 560ms').toBe(560);
      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs, 'full-mode boss ult banner stays 560ms').toBe(560);
      expect(elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate')?.[0]?.delaySec).toBeCloseTo(0.56, 5);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_4')?.[1]?.delayMs, 'full-mode weakness_add stays 560ms').toBe(560);
      expect(battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_4')?.[2]).toBeCloseTo(0.56, 5);
      expect(defeatSpy.mock.calls.find(([uid]) => uid === 'a0')?.[2], 'full-mode unit_fainted stays 595ms').toBe(595);
      expect(cueSpy.mock.calls.find(([cue]) => cue === 'unit-defeat')?.[1]?.delaySec).toBeCloseTo(0.595, 5);

      // 3) Non-boss-ult reducedStimulus control (reducedStimulus = true, reducedMotion = false, no boss_ultimate_unleashed):
      //    bind_success stays 440ms -> post-bind hits stay 560ms
      ultVisSpy.mockClear();
      elemSfxSpy.mockClear();
      battleAudioSpy.mockClear();
      cueSpy.mockClear();
      vfxSpy.mockClear();
      defeatSpy.mockClear();
      access.reducedMotion = false;
      access.reducedStimulus = true;

      const nonUltBindSuccessBattle = makeBattleView({
        isBoss: true,
        allies: [ally0, ally1],
        foes: [bossUnit, add2Unit],
        bossStage,
        recentEvents: [
          { id: 'sim_69_0', kind: 'bind_attempt', sourceId: null, targetId: 'add_1', value: 80, effectiveness: null, label: '结契 80%' },
          { id: 'sim_69_1', kind: 'bind_success', sourceId: null, targetId: 'add_1', value: 80, effectiveness: null, label: '结契成功' },
          { id: 'sim_69_2', kind: 'hit', sourceId: 'add_2', targetId: 'a0', value: 8, effectiveness: 'neutral', label: '8' },
          { id: 'sim_69_3', kind: 'hit', sourceId: 'boss_0', targetId: 'a0', value: 12, effectiveness: 'neutral', label: '12' },
        ],
      });
      const nonUltBindSuccessSimEvents: SimEvent[] = [
        { type: 'pact_attempted', speciesId: 'corrode_newt', targetUid: 'add_1', chanceBp: 8000 },
        { type: 'pact_resolved', speciesId: 'corrode_newt', succeeded: true, chanceBp: 8000, enraged: false },
        { type: 'attack_resolved', actorUid: 'add_2', targetUid: 'a0', skillId: 'corrode_seep', damage: 8, relation: 'neutral', isCrit: false, blockedByShield: 0 },
        { type: 'attack_resolved', actorUid: 'boss_0', targetUid: 'a0', skillId: 'corrode_seep', damage: 12, relation: 'neutral', isCrit: false, blockedByShield: 0 },
      ];

      access.triggerFeedbackForStep(
        { ...runBase, tick: 69, phase: 'battle', lastEvents: nonUltBindSuccessSimEvents },
        { ...access.currentVm, phase: 'battle', battle: nonUltBindSuccessBattle },
        prevBossAddBattle,
      );

      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_69_1')?.[1]?.delayMs, 'non-ult reducedStimulus bind_success stays 440ms').toBe(440);
      expect(battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_69_1')?.[2]).toBeCloseTo(0.44, 5);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_69_2')?.[1]?.delayMs, 'non-ult reducedStimulus add_2 hit stays 560ms').toBe(560);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_69_3')?.[1]?.delayMs, 'non-ult reducedStimulus boss hit stays 560ms').toBe(560);

      // 4) reducedMotion = true control on bind_success boss-ult step:
      //    bind_success stays 160ms, post-bind floor stays 240ms, unit_fainted stays 275ms
      ultVisSpy.mockClear();
      elemSfxSpy.mockClear();
      battleAudioSpy.mockClear();
      cueSpy.mockClear();
      vfxSpy.mockClear();
      defeatSpy.mockClear();
      access.reducedMotion = true;
      access.reducedStimulus = true;

      access.triggerFeedbackForStep(
        { ...runBase, tick: 70, phase: 'battle', lastEvents: bindSuccessBossUltSimEvents },
        { ...access.currentVm, phase: 'battle', battle: bindSuccessBossUltBattle },
        prevBossAddBattle,
      );

      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_1')?.[1]?.delayMs, 'reducedMotion bind_success stays 160ms').toBe(160);
      expect(battleAudioSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_1')?.[2]).toBeCloseTo(0.16, 5);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_2')?.[1]?.delayMs).toBe(240);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_3')?.[1]?.delayMs).toBe(240);
      expect(ultVisSpy.mock.calls[0]?.[0]?.delayMs).toBeUndefined();
      expect(elemSfxSpy.mock.calls.find(([p]) => p.tier === 'ultimate')?.[0]?.delaySec).toBeCloseTo(0.24, 5);
      expect(vfxSpy.mock.calls.find(([ev]) => ev.id === 'sim_67_4')?.[1]?.delayMs).toBe(240);
      expect(defeatSpy.mock.calls.find(([uid]) => uid === 'a0')?.[2]).toBe(275);
      expect(cueSpy.mock.calls.find(([cue]) => cue === 'unit-defeat')?.[1]?.delaySec).toBeCloseTo(0.275, 5);
    } finally {
      scene.dispose();
    }
  });

  it('[Audit-5e0d2c63][P2-2] sets boundOutroConvergeRemainingSec via compactBossUltOutro across all 4 modes on battle-ending staged pact outro transitions', () => {
    activeDom = installFakeDom({ search: '?new=1&seed=71120' });
    const scene = new ExploreScene({
      uiContainer: activeDom.host as unknown as HTMLElement,
    });
    scene.create();
    const access = scene as unknown as SceneAccess;

    try {
      const runBase = createRun(71120, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }],
        content: CONTENT_PACK,
      });

      const bossUnit = makeUnit({
        instanceId: 'boss_0',
        speciesId: 'corrode_abyss',
        name: '渊蚀兽',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        isActive: true,
        isBoss: true,
        hp: 120,
        maxHp: 220,
      });
      const addUnit = makeUnit({
        instanceId: 'add_1',
        speciesId: 'corrode_newt',
        name: '蚀螈甲',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'back',
        isActive: false,
        hp: 16,
        maxHp: 60,
      });
      const ally0 = makeUnit({ instanceId: 'a0', element: 'metal', row: 'front', isActive: true, hp: 50 });
      const bossStage = {
        archetypeId: 'f3_abyss' as const,
        bossName: '渊蚀兽',
        bossTitle: '渊蚀守坛',
        clan: 'corrode' as const,
        element: 'water' as const,
        hp: 120,
        maxHp: 220,
        shield: 0,
        phase: 1 as const,
        maxPhases: 2 as const,
        phaseTitle: '渊潮凝盾',
        phaseThresholdsBp: [5000],
        weakness: 0,
        enrageStacks: 0,
        effectiveHostility: 20,
        statuses: [],
        charge: null,
        intentSummary: null,
      };
      const prevBattleView = makeBattleView({
        isBoss: true,
        allies: [ally0],
        foes: [bossUnit, addUnit],
        bossStage,
      });
      const prevBattleState: RunState = {
        ...runBase,
        phase: 'battle',
        tick: 70,
        lastEvents: [],
      };

      const pactAttemptEv: SimEvent = {
        type: 'pact_attempted',
        speciesId: 'corrode_newt',
        targetUid: 'add_1',
        chanceBp: 8000,
      };
      const pactSuccessEv: SimEvent = {
        type: 'pact_resolved',
        speciesId: 'corrode_newt',
        succeeded: true,
        chanceBp: 8000,
        enraged: false,
      };
      const bossUltEv: SimEvent = {
        type: 'boss_ultimate_unleashed',
        bossUid: 'boss_0',
        ultimateId: 'abyss_deluge',
        element: 'water',
        totalDamage: 28,
        targetsHit: 1,
        phase: 1,
        targetRow: 'all',
      };
      const emptyIdBossUltEv: SimEvent = {
        ...bossUltEv,
        ultimateId: '',
      };

      const runTransition = (
        opts: {
          readonly reducedStimulus: boolean;
          readonly reducedMotion: boolean;
          readonly lastEvents: SimEvent[];
          readonly tick: number;
        },
      ): void => {
        access.reducedStimulus = opts.reducedStimulus;
        access.reducedMotion = opts.reducedMotion;
        access.battleOutroView = null;
        access.boundOutroConvergeRemainingSec = -1;
        access.battleOutroRemainingSec = -1;
        const { pendingBattleReward: _pendingReward, ...runWithoutReward } = runBase;
        const nextExploreState: RunState = {
          ...runWithoutReward,
          phase: 'explore',
          battle: null,
          tick: opts.tick,
          lastEvents: opts.lastEvents,
        };
        access.updatePresentationState(
          { type: 'attempt_pact', targetIndex: 1 },
          prevBattleState,
          nextExploreState,
          prevBattleView,
        );
      };

      // Mode 1: reducedStimulus=true, reducedMotion=false + boss_ultimate_unleashed -> 0.16s
      runTransition({
        reducedStimulus: true,
        reducedMotion: false,
        lastEvents: [pactAttemptEv, pactSuccessEv, bossUltEv],
        tick: 71,
      });
      expect(access.battleOutroView).not.toBeNull();
      expect(access.boundOutroUnitIds.has('add_1')).toBe(true);
      expect(
        access.boundOutroConvergeRemainingSec,
        'reducedStimulus && !reducedMotion with boss_ultimate_unleashed compacts bind converge to 0.16s',
      ).toBe(0.16);
      expect(access.battleOutroRemainingSec).toBe(0.96);

      // Mode 2: reducedStimulus=true, reducedMotion=false WITHOUT boss_ultimate_unleashed -> 0.44s
      runTransition({
        reducedStimulus: true,
        reducedMotion: false,
        lastEvents: [pactAttemptEv, pactSuccessEv],
        tick: 72,
      });
      expect(access.battleOutroView).not.toBeNull();
      expect(access.boundOutroUnitIds.has('add_1')).toBe(true);
      expect(
        access.boundOutroConvergeRemainingSec,
        'reducedStimulus && !reducedMotion without boss_ultimate_unleashed preserves 0.44s',
      ).toBe(0.44);
      expect(access.battleOutroRemainingSec).toBe(0.96);

      // Guard check: empty ultimateId does not trigger compactBossUltOutro
      runTransition({
        reducedStimulus: true,
        reducedMotion: false,
        lastEvents: [pactAttemptEv, pactSuccessEv, emptyIdBossUltEv],
        tick: 73,
      });
      expect(access.boundOutroConvergeRemainingSec).toBe(0.44);

      // Mode 3: reducedStimulus=false, reducedMotion=false WITH boss_ultimate_unleashed -> 0.44s
      runTransition({
        reducedStimulus: false,
        reducedMotion: false,
        lastEvents: [pactAttemptEv, pactSuccessEv, bossUltEv],
        tick: 74,
      });
      expect(access.battleOutroView).not.toBeNull();
      expect(access.boundOutroUnitIds.has('add_1')).toBe(true);
      expect(
        access.boundOutroConvergeRemainingSec,
        'full mode (!reducedStimulus && !reducedMotion) with boss_ultimate_unleashed preserves 0.44s',
      ).toBe(0.44);
      expect(access.battleOutroRemainingSec).toBe(1.18);

      // Mode 4a: reducedMotion=true (reducedStimulus=false, without boss_ultimate_unleashed) -> 0.16s
      runTransition({
        reducedStimulus: false,
        reducedMotion: true,
        lastEvents: [pactAttemptEv, pactSuccessEv],
        tick: 75,
      });
      expect(access.battleOutroView).not.toBeNull();
      expect(access.boundOutroUnitIds.has('add_1')).toBe(true);
      expect(
        access.boundOutroConvergeRemainingSec,
        'reducedMotion=true without boss_ultimate_unleashed compacts bind converge to 0.16s',
      ).toBe(0.16);
      expect(access.battleOutroRemainingSec).toBe(0.62);

      // Mode 4b: reducedMotion=true (reducedStimulus=true, with boss_ultimate_unleashed) -> 0.16s
      runTransition({
        reducedStimulus: true,
        reducedMotion: true,
        lastEvents: [pactAttemptEv, pactSuccessEv, bossUltEv],
        tick: 76,
      });
      expect(access.battleOutroView).not.toBeNull();
      expect(access.boundOutroUnitIds.has('add_1')).toBe(true);
      expect(
        access.boundOutroConvergeRemainingSec,
        'reducedMotion=true with boss_ultimate_unleashed compacts bind converge to 0.16s',
      ).toBe(0.16);
      expect(access.battleOutroRemainingSec).toBe(0.62);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 10. Static Art-Direction Redlines
// =============================================================================

describe('Art R1 #8: Static redlines across ExploreScene.ts & new test suite', () => {
  it('maintains zero shadowBlur, zero Math.random, zero pure black/white hex, and zero forbidden terms', () => {
    const sceneSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const testSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'tests/art-r1-battle-stage-layering.test.ts'),
      'utf8',
    );

    expect(findForbiddenTerm(sceneSrc)).toBeNull();
    expect(findForbiddenTerm(testSrc)).toBeNull();
    expect(sceneSrc).not.toContain('shadow' + 'Blur');
    expect(sceneSrc).not.toContain('Math.' + 'random');
    expect(sceneSrc).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
  });
});
