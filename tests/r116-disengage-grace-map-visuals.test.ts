import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const creatureDrawSpy = vi.hoisted(() => ({
  calls: [] as Array<{
    readonly speciesId: string;
    readonly isBoss: boolean;
    readonly globalAlpha: number;
  }>,
  throwOnSpeciesId: null as string | null,
}));

vi.mock('../src/render/creatures', async () => {
  const actual = await vi.importActual<typeof import('../src/render/creatures')>(
    '../src/render/creatures',
  );
  return {
    ...actual,
    drawCreature: (
      ctx: CanvasRenderingContext2D,
      spec: Parameters<typeof actual.drawCreature>[1],
      cx: number,
      cy: number,
      size: number,
      timeSec?: number,
    ) => {
      creatureDrawSpy.calls.push({
        speciesId: spec.speciesId,
        isBoss: Boolean(spec.isBoss),
        globalAlpha: ctx.globalAlpha,
      });
      if (
        creatureDrawSpy.throwOnSpeciesId !== null &&
        spec.speciesId === creatureDrawSpy.throwOnSpeciesId
      ) {
        throw new Error(`Synthetic creature draw failure: ${spec.speciesId}`);
      }
      return actual.drawCreature(ctx, spec, cx, cy, size, timeSec);
    },
  };
});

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
import { findForbiddenTerm } from '../src/data/index';
import type { BattleEntranceDirector } from '../src/render/battleEntrance';
import { VIEWPORT, type Point2D } from '../src/render/coords';
import * as paletteModule from '../src/render/palette';
import { PALETTE, withAlpha } from '../src/render/palette';
import type { DungeonRenderView } from '../src/render/tiles';
import {
  ENCOUNTER_STATUS_PILL_BOTTOM_MARGIN,
  ENCOUNTER_STATUS_PILL_HEIGHT,
  ENCOUNTER_STATUS_PILL_TOP_SAFE_Y,
  ENCOUNTER_STATUS_PILL_VERTICAL_GAP,
  ExploreScene,
} from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type DungeonFloor,
  type EncounterNode,
  type EncounterTier,
  type Point,
  type RunState,
  type TileKind,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Types & Helpers
// =============================================================================

interface StageEncounterSpriteView {
  readonly id: string;
  readonly speciesId: string;
  readonly pos: Point;
  readonly tier: EncounterTier;
  readonly chasing: boolean;
  readonly disengageGraceSteps?: number;
}

interface EncounterStatusBadgeSlotView {
  id: string;
  label: string;
  chasing: boolean;
  disengaged?: boolean;
  cx: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface ExploreSceneTestAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  stageDungeonView: DungeonRenderView;
  battleEntrance: BattleEntranceDirector;
  encounterStatusBadgeScratch: EncounterStatusBadgeSlotView[];
  collectVisibleEncounterSprites(vm: UiViewModel): readonly StageEncounterSpriteView[];
  renderExploreStage(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    width: number,
    height: number,
    entranceOpts?: {
      readonly dungeonView?: DungeonRenderView;
      readonly cameraOverride: Point2D;
      readonly spritesOverride: readonly StageEncounterSpriteView[];
    },
  ): void;
  drawEncounterFloorRing(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    tileSize: number,
    tier: EncounterTier,
    chasing: boolean,
    disengaged?: boolean,
  ): void;
  drawEncounterStatusPill(
    ctx: CanvasRenderingContext2D,
    cx: number,
    topY: number,
    label: string,
    chasing: boolean,
    viewportWidth: number,
    viewportHeight?: number,
    disengaged?: boolean,
  ): void;
  dispose(): void;
}

interface RecordedPill {
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fillStyle: string;
  readonly borderStrokeStyle: string;
  readonly textFillStyle: string;
}

interface RecordedRingOp {
  readonly kind: 'fill' | 'stroke';
  readonly style: string;
  readonly lineWidth: number;
  readonly dash: readonly number[];
  readonly radius: number;
}

type Rgb = readonly [number, number, number];

function parseColor(color: string): { readonly rgb: Rgb; readonly alpha: number } {
  const trimmed = color.trim();
  const hexMatch = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  if (hexMatch?.[1]) {
    const h = hexMatch[1];
    return {
      rgb: [
        Number.parseInt(h.slice(0, 2), 16),
        Number.parseInt(h.slice(2, 4), 16),
        Number.parseInt(h.slice(4, 6), 16),
      ],
      alpha: 1,
    };
  }
  const rgbaMatch =
    /^rgba\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\)$/.exec(
      trimmed,
    );
  if (rgbaMatch) {
    return {
      rgb: [Number(rgbaMatch[1]), Number(rgbaMatch[2]), Number(rgbaMatch[3])],
      alpha: Number(rgbaMatch[4]),
    };
  }
  throw new Error(`Unsupported color string: ${color}`);
}

function compositeRgba(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}

function linearizeChannel(c255: number): number {
  const s = c255 / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function delinearizeChannel(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function simulateProtanopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.152286 * rl + 1.052583 * gl - 0.204868 * bl),
    delinearizeChannel(0.114503 * rl + 0.786281 * gl + 0.099216 * bl),
    delinearizeChannel(-0.003882 * rl - 0.048116 * gl + 1.051998 * bl),
  ];
}

const CHAR_WIDTH_PX = 9;

function createCanvasSpy(options?: {
  readonly initialAlpha?: number;
  readonly restoreSnapshotsAlpha?: boolean;
  readonly omitSaveRestore?: boolean;
  readonly omitSetLineDash?: boolean;
  readonly throwOnStrokeAtCall?: number;
  readonly throwOnFillTextLabel?: string;
}): {
  readonly ctx: CanvasRenderingContext2D;
  readonly pills: RecordedPill[];
  readonly ringOps: RecordedRingOp[];
  getSaveDepth(): number;
  getLineDash(): readonly number[];
  getMeasureCount(): number;
  resetMeasureCount(): void;
  clear(): void;
} {
  const pills: RecordedPill[] = [];
  const ringOps: RecordedRingOp[] = [];
  let saveDepth = 0;
  let strokeCalls = 0;
  let measureCount = 0;
  let currentAlpha = options?.initialAlpha ?? 1;
  let currentFill = '#000000';
  let currentStroke = '#000000';
  let currentLineWidth = 1;
  let currentDash: number[] = [];
  let lastArcRadius = -1;
  let lastRoundedRectFill = '';
  let lastRoundedRectStroke = '';
  const alphaStack: number[] = [];
  const noop = () => {};
  const grad = { addColorStop: noop };

  const raw: Record<string, unknown> = {
    get fillStyle() {
      return currentFill;
    },
    set fillStyle(v: unknown) {
      currentFill = String(v);
    },
    get strokeStyle() {
      return currentStroke;
    },
    set strokeStyle(v: unknown) {
      currentStroke = String(v);
    },
    get lineWidth() {
      return currentLineWidth;
    },
    set lineWidth(v: number) {
      currentLineWidth = v;
    },
    get globalAlpha() {
      return currentAlpha;
    },
    set globalAlpha(v: number) {
      currentAlpha = v;
    },
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalCompositeOperation: 'source-over',
    font: '12px monospace',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    setTransform: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    beginPath: () => {
      lastArcRadius = -1;
    },
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: (_x: number, _y: number, r: number) => {
      lastArcRadius = r;
    },
    ellipse: noop,
    rect: noop,
    clip: noop,
    fill: () => {
      if (lastArcRadius >= 0) {
        ringOps.push({
          kind: 'fill',
          style: currentFill,
          lineWidth: currentLineWidth,
          dash: [...currentDash],
          radius: lastArcRadius,
        });
      } else {
        lastRoundedRectFill = currentFill;
      }
    },
    stroke: () => {
      strokeCalls += 1;
      if (options?.throwOnStrokeAtCall !== undefined && strokeCalls === options.throwOnStrokeAtCall) {
        throw new Error('Synthetic stroke failure');
      }
      if (lastArcRadius >= 0) {
        ringOps.push({
          kind: 'stroke',
          style: currentStroke,
          lineWidth: currentLineWidth,
          dash: [...currentDash],
          radius: lastArcRadius,
        });
      } else {
        lastRoundedRectStroke = currentStroke;
      }
    },
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    strokeText: noop,
    fillText: (text: string, x: number, y: number) => {
      if (options?.throwOnFillTextLabel && text.includes(options.throwOnFillTextLabel)) {
        throw new Error(`Synthetic fillText failure: ${text}`);
      }
      if (text.startsWith('脱战') || text.startsWith('追击') || text.startsWith('镇守')) {
        const textWidth = Math.ceil(text.length * CHAR_WIDTH_PX);
        const pillW = textWidth + 16;
        const pillX = Math.round(x - pillW * 0.5);
        const pillY = Math.round(y - 0.5 - ENCOUNTER_STATUS_PILL_HEIGHT * 0.5);
        pills.push({
          label: text,
          x: pillX,
          y: pillY,
          width: pillW,
          height: ENCOUNTER_STATUS_PILL_HEIGHT,
          fillStyle: lastRoundedRectFill,
          borderStrokeStyle: lastRoundedRectStroke,
          textFillStyle: currentFill,
        });
      }
    },
    measureText: (text: string) => {
      measureCount += 1;
      return { width: text.length * CHAR_WIDTH_PX };
    },
    drawImage: noop,
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
  };

  if (!options?.omitSaveRestore) {
    raw.save = () => {
      saveDepth += 1;
      if (options?.restoreSnapshotsAlpha) {
        alphaStack.push(currentAlpha);
      }
    };
    raw.restore = () => {
      saveDepth -= 1;
      if (options?.restoreSnapshotsAlpha && alphaStack.length > 0) {
        currentAlpha = alphaStack.pop()!;
      }
    };
  }

  if (!options?.omitSetLineDash) {
    raw.setLineDash = (segments: number[]) => {
      currentDash = Array.isArray(segments) ? [...segments] : [];
    };
    raw.getLineDash = () => [...currentDash];
  }

  return {
    ctx: raw as unknown as CanvasRenderingContext2D,
    pills,
    ringOps,
    getSaveDepth: () => saveDepth,
    getLineDash: () => [...currentDash],
    getMeasureCount: () => measureCount,
    resetMeasureCount: () => {
      measureCount = 0;
    },
    clear: () => {
      pills.length = 0;
      ringOps.length = 0;
      strokeCalls = 0;
    },
  };
}

function buildAlcoveRunState(options?: {
  readonly encounters?: readonly EncounterNode[];
  readonly playerPos?: Point;
}): RunState {
  const base = createRun(20270316, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });

  const width = 7;
  const height = 5;
  const tiles: TileKind[] = new Array<TileKind>(width * height).fill('wall');
  for (let y = 1; y <= 3; y += 1) {
    for (let x = 1; x <= 5; x += 1) {
      tiles[y * width + x] = x === 5 && y === 1 ? 'stairs_down' : 'floor';
    }
  }
  const visible = new Array<boolean>(width * height).fill(true);
  const explored = new Array<boolean>(width * height).fill(true);

  const defaultEncounter: EncounterNode = {
    id: 'enc-flee-1',
    speciesId: 'seal_inscribe',
    pos: { x: 2, y: 1 },
    tier: 'elite',
    aiState: 'chasing',
    aggroRadius: 6,
    resolved: false,
  };

  const dungeon: DungeonFloor = {
    width,
    height,
    floorIndex: 1,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms: [
      {
        id: 0,
        x: 1,
        y: 1,
        width: 5,
        height: 3,
        center: { x: 3, y: 2 },
        kind: 'spawn',
      },
    ],
    playerPos: options?.playerPos ?? { x: 1, y: 1 },
    stairsPos: { x: 5, y: 1 },
    encounters: options?.encounters ? [...options.encounters] : [defaultEncounter],
    shrines: [],
    visionRadius: 6,
    visible,
    explored,
  };

  return {
    ...base,
    dungeon,
  };
}

function syncSceneWithRunState(scene: ExploreSceneTestAccess, state: RunState): UiViewModel {
  const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
  scene.runState = state;
  scene.currentVm = vm;
  scene.stageDungeonView = {
    width: vm.dungeon.width,
    height: vm.dungeon.height,
    playerX: vm.dungeon.playerX,
    playerY: vm.dungeon.playerY,
    cells: vm.dungeon.cells,
  };
  return vm;
}

const activeScenes: ExploreSceneTestAccess[] = [];

function createScene(): ExploreSceneTestAccess {
  const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
  activeScenes.push(scene);
  return scene;
}

afterEach(() => {
  creatureDrawSpy.calls.length = 0;
  creatureDrawSpy.throwOnSpeciesId = null;
  vi.restoreAllMocks();
  while (activeScenes.length > 0) {
    activeScenes.pop()!.dispose();
  }
});

// =============================================================================
// [R112-Play-2][P2] Part 2 — Disengaged Enemy Map Visual Feedback
// =============================================================================

describe('[R112-Play-2][P2] Disengaged enemy map visuals (translucent sprite + calm ring + 脱战 · N步 pill)', () => {
  it('renders translucent sprite, calm teal dashed floor ring, and 脱战 · 3步 -> 2步 -> 1步 -> normal progression across real post-flee sim steps', () => {
    const initial = buildAlcoveRunState();
    const inBattle = step(initial, { type: 'move', dir: 'right' }, CONTENT_PACK);
    expect(inBattle.phase).toBe('battle');

    const afterFlee = step(inBattle, { type: 'flee' }, CONTENT_PACK);
    const step1 = step(afterFlee, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const step2 = step(step1, { type: 'move', dir: 'right' }, CONTENT_PACK);
    const step3 = step(step2, { type: 'move', dir: 'right' }, CONTENT_PACK);

    const scene = createScene();
    const ringSpy = vi.spyOn(scene, 'drawEncounterFloorRing');
    const stages: ReadonlyArray<{ readonly state: RunState; readonly expectedGrace: number }> = [
      { state: afterFlee, expectedGrace: 3 },
      { state: step1, expectedGrace: 2 },
      { state: step2, expectedGrace: 1 },
      { state: step3, expectedGrace: 0 },
    ];

    for (const { state, expectedGrace } of stages) {
      const vm = syncSceneWithRunState(scene, state);
      const sprites = scene.collectVisibleEncounterSprites(vm);
      expect(sprites).toHaveLength(1);
      expect(sprites[0]!.disengageGraceSteps).toBe(expectedGrace);

      const spy = createCanvasSpy({ initialAlpha: 1, restoreSnapshotsAlpha: false });
      creatureDrawSpy.calls.length = 0;
      ringSpy.mockClear();

      scene.renderExploreStage(spy.ctx, vm, VIEWPORT.width, VIEWPORT.height);

      expect(spy.getSaveDepth()).toBe(0);
      expect(spy.ctx.globalAlpha).toBeCloseTo(1, 5);
      expect(spy.getLineDash()).toEqual([]);

      // Creature draw call alpha matches translucent vs opaque state
      const foeDraw = creatureDrawSpy.calls.find((c) => c.speciesId === 'seal_inscribe');
      expect(foeDraw).toBeDefined();
      if (expectedGrace > 0) {
        expect(foeDraw!.globalAlpha).toBeGreaterThan(0.2);
        expect(foeDraw!.globalAlpha).toBeLessThanOrEqual(0.55);

        // Floor ring explicitly flagged disengaged=true with dashed calm teal stroke
        expect(ringSpy).toHaveBeenCalledWith(
          spy.ctx,
          expect.any(Number),
          expect.any(Number),
          expect.any(Number),
          'elite',
          false,
          true,
        );
        const tealStroke = spy.ringOps.find(
          (op) => op.kind === 'stroke' && op.style === withAlpha(PALETTE.allyTeal, 0.72),
        );
        expect(tealStroke).toBeDefined();
        expect(tealStroke!.dash.length).toBeGreaterThan(0);

        // Pill shows exact countdown label with disengaged cyan/teal colors & WCAG AA contrast
        const expectedLabel = `脱战 · ${expectedGrace}步`;
        expect(findForbiddenTerm(expectedLabel)).toBeNull();
        const pill = spy.pills.find((p) => p.label === expectedLabel);
        expect(pill).toBeDefined();
        expect(pill!.borderStrokeStyle).toBe(PALETTE.allyTeal);
        expect(pill!.textFillStyle).toBe(PALETTE.jadeBright);

        const bgParsed = parseColor(pill!.fillStyle);
        const fgParsed = parseColor(pill!.textFillStyle);
        const floorBg: Rgb = [34, 46, 74]; // PALETTE.bgElevated lit floor
        const compBg = compositeRgba(bgParsed.rgb, bgParsed.alpha, floorBg);
        expect(contrastRatio(fgParsed.rgb, compBg)).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(simulateProtanopia(fgParsed.rgb), simulateProtanopia(compBg)),
        ).toBeGreaterThanOrEqual(4.5);
      } else {
        // Grace expired: back to full opacity, non-disengaged ring, no 脱战 pill
        expect(foeDraw!.globalAlpha).toBeCloseTo(1, 5);
        expect(ringSpy).toHaveBeenCalledWith(
          spy.ctx,
          expect.any(Number),
          expect.any(Number),
          expect.any(Number),
          'elite',
          expect.any(Boolean),
          false,
        );
        expect(spy.pills.some((p) => p.label.startsWith('脱战'))).toBe(false);
      }
    }
  });

  it('multiplies pre-existing ctx.globalAlpha cleanly and restores ctx.globalAlpha + saveDepth even if drawCreature throws', () => {
    const state = buildAlcoveRunState({
      encounters: [
        {
          id: 'enc-throw',
          speciesId: 'corrode_moss',
          pos: { x: 2, y: 1 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 5,
          resolved: false,
          disengageGraceSteps: 2,
        },
      ],
    });
    const scene = createScene();
    const vm = syncSceneWithRunState(scene, state);

    // Non-1.0 incoming alpha without stack-restoring restore() still restores accurately
    const normalSpy = createCanvasSpy({ initialAlpha: 0.75, restoreSnapshotsAlpha: false });
    scene.renderExploreStage(normalSpy.ctx, vm, VIEWPORT.width, VIEWPORT.height);
    const drawCall = creatureDrawSpy.calls.find((c) => c.speciesId === 'corrode_moss');
    expect(drawCall).toBeDefined();
    expect(drawCall!.globalAlpha).toBeCloseTo(0.75 * 0.48, 3);
    expect(normalSpy.ctx.globalAlpha).toBeCloseTo(0.75, 5);
    expect(normalSpy.getSaveDepth()).toBe(0);

    // Mid-draw throw inside drawCreature STILL restores globalAlpha & saveDepth === 0
    creatureDrawSpy.calls.length = 0;
    creatureDrawSpy.throwOnSpeciesId = 'corrode_moss';
    const throwSpy = createCanvasSpy({ initialAlpha: 0.8, restoreSnapshotsAlpha: false });
    expect(() => {
      scene.renderExploreStage(throwSpy.ctx, vm, VIEWPORT.width, VIEWPORT.height);
    }).toThrow('Synthetic creature draw failure: corrode_moss');
    expect(throwSpy.ctx.globalAlpha).toBeCloseTo(0.8, 5);
    expect(throwSpy.getSaveDepth()).toBe(0);
  });

  it('gives disengaged visuals precedence over stale aiState=chasing on non-boss encounters', () => {
    const state = buildAlcoveRunState({
      encounters: [
        {
          id: 'enc-stale-chase',
          speciesId: 'echo_eave',
          pos: { x: 2, y: 1 },
          tier: 'common',
          aiState: 'chasing',
          aggroRadius: 6,
          resolved: false,
          disengageGraceSteps: 3,
        },
      ],
    });
    const scene = createScene();
    const vm = syncSceneWithRunState(scene, state);
    const spy = createCanvasSpy();

    scene.renderExploreStage(spy.ctx, vm, VIEWPORT.width, VIEWPORT.height);

    const foeDraw = creatureDrawSpy.calls.find((c) => c.speciesId === 'echo_eave');
    expect(foeDraw).toBeDefined();
    expect(foeDraw!.globalAlpha).toBeCloseTo(0.48, 3);

    // Disengaged pill takes precedence over 追击 · 距X
    expect(spy.pills.some((p) => p.label === '脱战 · 3步')).toBe(true);
    expect(spy.pills.some((p) => p.label.startsWith('追击'))).toBe(false);
    const disengagedPill = spy.pills.find((p) => p.label === '脱战 · 3步')!;
    expect(disengagedPill.borderStrokeStyle).toBe(PALETTE.allyTeal);
    expect(disengagedPill.textFillStyle).toBe(PALETTE.jadeBright);

    // Calm teal floor ring used instead of aggressive amber/ochre chasing ring
    expect(
      spy.ringOps.some(
        (op) => op.kind === 'stroke' && op.style === withAlpha(PALETTE.allyTeal, 0.72),
      ),
    ).toBe(true);
    expect(
      spy.ringOps.some(
        (op) => op.kind === 'stroke' && op.style === withAlpha(PALETTE.foeOchre, 0.92),
      ),
    ).toBe(false);
  });

  it('forces bosses with stale/corrupted disengageGraceSteps to 0 (full opacity, boss ring, 镇守/追击 pill)', () => {
    const state = buildAlcoveRunState({
      encounters: [
        {
          id: 'boss-corrupted',
          speciesId: 'seal_stele',
          pos: { x: 3, y: 1 },
          tier: 'boss',
          aiState: 'idle',
          aggroRadius: 6,
          resolved: false,
          disengageGraceSteps: 3,
        },
      ],
    });
    const scene = createScene();
    const vm = syncSceneWithRunState(scene, state);

    // Live collectVisibleEncounterSprites sanitizes boss grace to 0
    const sprites = scene.collectVisibleEncounterSprites(vm);
    expect(sprites).toHaveLength(1);
    expect(sprites[0]!.disengageGraceSteps).toBe(0);

    // Live render: full opacity, boss ring, 镇守 pill (never 脱战)
    const liveSpy = createCanvasSpy();
    scene.renderExploreStage(liveSpy.ctx, vm, VIEWPORT.width, VIEWPORT.height);
    const liveBossDraw = creatureDrawSpy.calls.find((c) => c.speciesId === 'seal_stele');
    expect(liveBossDraw?.globalAlpha).toBeCloseTo(1, 5);
    expect(liveSpy.pills.some((p) => p.label === '镇守 · 距2')).toBe(true);
    expect(liveSpy.pills.some((p) => p.label.startsWith('脱战'))).toBe(false);
    expect(liveSpy.pills.find((p) => p.label === '镇守 · 距2')?.borderStrokeStyle).toBe(
      PALETTE.amberPrimary,
    );

    // Even when passed via spritesOverride with corrupted boss grace=3 & chasing=true
    creatureDrawSpy.calls.length = 0;
    const overrideSpy = createCanvasSpy();
    scene.renderExploreStage(overrideSpy.ctx, vm, VIEWPORT.width, VIEWPORT.height, {
      dungeonView: scene.stageDungeonView,
      cameraOverride: { x: 1, y: 1 },
      spritesOverride: [
        {
          id: 'boss-override',
          speciesId: 'seal_stele',
          pos: { x: 3, y: 1 },
          tier: 'boss',
          chasing: true,
          disengageGraceSteps: 3,
        },
      ],
    });
    const overrideBossDraw = creatureDrawSpy.calls.find((c) => c.speciesId === 'seal_stele');
    expect(overrideBossDraw?.globalAlpha).toBeCloseTo(1, 5);
    expect(overrideSpy.pills.some((p) => p.label === '追击 · 距2')).toBe(true);
    expect(overrideSpy.pills.some((p) => p.label.startsWith('脱战'))).toBe(false);
  });

  it('sanitizes resolved, negative, NaN, Infinity, float, omitted, and >3 disengageGraceSteps and gives preview mode 0', () => {
    const state = buildAlcoveRunState({
      encounters: [
        {
          id: 'enc-resolved',
          speciesId: 'corrode_moss',
          pos: { x: 2, y: 1 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 5,
          resolved: true,
          disengageGraceSteps: 3,
        },
        {
          id: 'enc-neg',
          speciesId: 'corrode_moss',
          pos: { x: 2, y: 2 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 5,
          resolved: false,
          disengageGraceSteps: -2,
        },
        {
          id: 'enc-nan',
          speciesId: 'echo_eave',
          pos: { x: 3, y: 2 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 5,
          resolved: false,
          disengageGraceSteps: Number.NaN,
        },
        {
          id: 'enc-float',
          speciesId: 'ember_candle',
          pos: { x: 4, y: 2 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 5,
          resolved: false,
          disengageGraceSteps: 2.5,
        },
        {
          id: 'enc-high',
          speciesId: 'seal_inscribe',
          pos: { x: 3, y: 1 },
          tier: 'elite',
          aiState: 'idle',
          aggroRadius: 5,
          resolved: false,
          disengageGraceSteps: 99,
        },
      ],
    });
    const scene = createScene();
    const vm = syncSceneWithRunState(scene, state);

    const sprites = scene.collectVisibleEncounterSprites(vm);
    expect(sprites.find((s) => s.id === 'enc-resolved')).toBeUndefined();
    expect(sprites.find((s) => s.id === 'enc-neg')?.disengageGraceSteps).toBe(0);
    expect(sprites.find((s) => s.id === 'enc-nan')?.disengageGraceSteps).toBe(0);
    expect(sprites.find((s) => s.id === 'enc-float')?.disengageGraceSteps).toBe(0);
    expect(sprites.find((s) => s.id === 'enc-high')?.disengageGraceSteps).toBe(3);

    const spy = createCanvasSpy();
    scene.renderExploreStage(spy.ctx, vm, VIEWPORT.width, VIEWPORT.height);

    // Invalid grace values render at full opacity; clamped >3 renders translucent with 脱战 · 3步
    expect(creatureDrawSpy.calls.find((c) => c.speciesId === 'corrode_moss')?.globalAlpha).toBeCloseTo(1, 5);
    expect(creatureDrawSpy.calls.find((c) => c.speciesId === 'echo_eave')?.globalAlpha).toBeCloseTo(1, 5);
    expect(creatureDrawSpy.calls.find((c) => c.speciesId === 'ember_candle')?.globalAlpha).toBeCloseTo(1, 5);
    expect(creatureDrawSpy.calls.find((c) => c.speciesId === 'seal_inscribe')?.globalAlpha).toBeCloseTo(0.48, 3);
    expect(spy.pills.map((p) => p.label)).toEqual(['脱战 · 3步']);

    // Preview mode always assigns disengageGraceSteps === 0 for both encounter and boss markers
    const previewScene = createScene();
    previewScene.runState = null;
    const basePreviewVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const previewVm: UiViewModel = {
      ...basePreviewVm,
      dungeon: {
        ...basePreviewVm.dungeon,
        cells: [
          ...basePreviewVm.dungeon.cells,
          { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'encounter', chasing: true, hasLantern: false },
          { x: 2, y: 1, walkable: true, fog: 'visible', marker: 'boss', chasing: false, hasLantern: false },
        ],
      },
    };
    const previewSprites = previewScene.collectVisibleEncounterSprites(previewVm);
    expect(previewSprites.length).toBeGreaterThanOrEqual(2);
    for (const sp of previewSprites) {
      expect(sp.disengageGraceSteps).toBe(0);
    }
  });

  it('suppresses triggered battle-entrance enemy pill, de-overlaps mixed disengaged/chasing/boss pills, and resets slot.disengaged in finally', () => {
    const state = buildAlcoveRunState();
    const scene = createScene();
    const vm = syncSceneWithRunState(scene, state);
    const playerPos = { x: 1, y: 1 };
    const triggeredPos = { x: 2, y: 1 };

    // 1. Triggered entrance enemy suppresses its pill even when disengaged, while non-triggered disengaged pill stays
    scene.battleEntrance.start({
      isBoss: false,
      reducedMotion: false,
      enemyWorldPos: triggeredPos,
      playerWorldPos: playerPos,
      seed: 77,
    });
    const entranceSpy = createCanvasSpy();
    scene.renderExploreStage(entranceSpy.ctx, vm, VIEWPORT.width, VIEWPORT.height, {
      dungeonView: scene.stageDungeonView,
      cameraOverride: playerPos,
      spritesOverride: [
        {
          id: 'enc-triggered',
          speciesId: 'corrode_moss',
          pos: triggeredPos,
          tier: 'common',
          chasing: false,
          disengageGraceSteps: 2,
        },
        {
          id: 'enc-other-disengaged',
          speciesId: 'echo_eave',
          pos: { x: 3, y: 1 },
          tier: 'common',
          chasing: false,
          disengageGraceSteps: 1,
        },
      ],
    });
    expect(entranceSpy.pills.map((p) => p.label)).toEqual(['脱战 · 1步']);
    expect(scene.encounterStatusBadgeScratch[0]?.disengaged).toBe(false);
    expect(scene.encounterStatusBadgeScratch[0]?.id).toBe('');
    expect(scene.encounterStatusBadgeScratch[0]?.label).toBe('');

    // 2. Mixed badges (disengaged + chasing + boss) de-overlap cleanly with distinct colors & cleanup
    scene.battleEntrance.reset();
    const multiSpy = createCanvasSpy();
    const maxTopY = VIEWPORT.height - ENCOUNTER_STATUS_PILL_BOTTOM_MARGIN;
    scene.renderExploreStage(multiSpy.ctx, vm, VIEWPORT.width, VIEWPORT.height, {
      dungeonView: scene.stageDungeonView,
      cameraOverride: { x: 3, y: 2 },
      spritesOverride: [
        {
          id: 'enc-disengaged',
          speciesId: 'corrode_moss',
          pos: { x: 2, y: 2 },
          tier: 'common',
          chasing: false,
          disengageGraceSteps: 2,
        },
        {
          id: 'enc-chasing',
          speciesId: 'echo_eave',
          pos: { x: 3, y: 2 },
          tier: 'common',
          chasing: true,
        },
        {
          id: 'enc-boss',
          speciesId: 'seal_stele',
          pos: { x: 4, y: 2 },
          tier: 'boss',
          chasing: false,
        },
      ],
    });

    expect(multiSpy.pills).toHaveLength(3);
    const disengagedPill = multiSpy.pills.find((p) => p.label === '脱战 · 2步');
    const chasingPill = multiSpy.pills.find((p) => p.label.startsWith('追击'));
    const bossPill = multiSpy.pills.find((p) => p.label.startsWith('镇守'));
    expect(disengagedPill?.borderStrokeStyle).toBe(PALETTE.allyTeal);
    expect(disengagedPill?.textFillStyle).toBe(PALETTE.jadeBright);
    expect(chasingPill?.borderStrokeStyle).toBe(PALETTE.foeOchre);
    expect(chasingPill?.textFillStyle).toBe(PALETTE.amberBright);
    expect(bossPill?.borderStrokeStyle).toBe(PALETTE.amberPrimary);
    expect(bossPill?.textFillStyle).toBe(PALETTE.amberBright);

    // Verify zero pairwise overlap & bounds compliance
    for (let i = 0; i < multiSpy.pills.length; i += 1) {
      const a = multiSpy.pills[i]!;
      expect(a.y).toBeGreaterThanOrEqual(ENCOUNTER_STATUS_PILL_TOP_SAFE_Y);
      expect(a.y).toBeLessThanOrEqual(maxTopY);
      for (let j = i + 1; j < multiSpy.pills.length; j += 1) {
        const b = multiSpy.pills[j]!;
        const xOverlap = a.x < b.x + b.width && a.x + a.width > b.x;
        const yOverlap = a.y < b.y + b.height && a.y + a.height > b.y;
        expect(xOverlap && yOverlap).toBe(false);
        if (xOverlap) {
          expect(Math.abs(a.y - b.y)).toBeGreaterThanOrEqual(
            ENCOUNTER_STATUS_PILL_HEIGHT + ENCOUNTER_STATUS_PILL_VERTICAL_GAP,
          );
        }
      }
    }

    // All scratch slots reset cleanly in finally
    for (const slot of scene.encounterStatusBadgeScratch) {
      expect(slot.id).toBe('');
      expect(slot.label).toBe('');
      expect(slot.chasing).toBe(false);
      expect(slot.disengaged).toBe(false);
    }

    // Even when fillText throws mid-loop, finally resets every slot.disengaged = false
    const throwingPillSpy = createCanvasSpy({ throwOnFillTextLabel: '追击' });
    expect(() => {
      scene.renderExploreStage(throwingPillSpy.ctx, vm, VIEWPORT.width, VIEWPORT.height, {
        dungeonView: scene.stageDungeonView,
        cameraOverride: { x: 3, y: 2 },
        spritesOverride: [
          {
            id: 'enc-disengaged',
            speciesId: 'corrode_moss',
            pos: { x: 2, y: 2 },
            tier: 'common',
            chasing: false,
            disengageGraceSteps: 3,
          },
          {
            id: 'enc-chasing',
            speciesId: 'echo_eave',
            pos: { x: 3, y: 2 },
            tier: 'common',
            chasing: true,
          },
        ],
      });
    }).toThrow('Synthetic fillText failure');
    for (const slot of scene.encounterStatusBadgeScratch) {
      expect(slot.id).toBe('');
      expect(slot.label).toBe('');
      expect(slot.chasing).toBe(false);
      expect(slot.disengaged).toBe(false);
    }
  });

  it('handles partial canvas stubs (missing save/restore/setLineDash), mid-draw stroke throws, zero runtime withAlpha(), and steady-state measureText caching', () => {
    const state = buildAlcoveRunState({
      encounters: [
        {
          id: 'enc-partial',
          speciesId: 'corrode_moss',
          pos: { x: 2, y: 1 },
          tier: 'common',
          aiState: 'idle',
          aggroRadius: 5,
          resolved: false,
          disengageGraceSteps: 2,
        },
      ],
    });
    const scene = createScene();
    const vm = syncSceneWithRunState(scene, state);

    // 1. Partial canvas stub without save, restore, or setLineDash never throws & preserves globalAlpha
    const partialSpy = createCanvasSpy({
      initialAlpha: 0.9,
      omitSaveRestore: true,
      omitSetLineDash: true,
    });
    expect(() => {
      scene.drawEncounterFloorRing(partialSpy.ctx, 240, 192, 48, 'common', false, true);
      scene.drawEncounterStatusPill(
        partialSpy.ctx,
        240,
        140,
        '脱战 · 2步',
        false,
        VIEWPORT.width,
        VIEWPORT.height,
        true,
      );
      scene.renderExploreStage(partialSpy.ctx, vm, VIEWPORT.width, VIEWPORT.height);
    }).not.toThrow();
    expect(partialSpy.ctx.globalAlpha).toBeCloseTo(0.9, 5);
    const partialDisengagedPills = partialSpy.pills.filter((p) => p.label === '脱战 · 2步');
    expect(partialDisengagedPills).toHaveLength(2);
    for (const pill of partialDisengagedPills) {
      expect(pill.borderStrokeStyle).toBe(PALETTE.allyTeal);
      expect(pill.textFillStyle).toBe(PALETTE.jadeBright);
    }
    expect(
      partialSpy.ringOps.filter(
        (op) => op.kind === 'stroke' && op.style === withAlpha(PALETTE.allyTeal, 0.72),
      ).length,
    ).toBeGreaterThanOrEqual(2);

    // 2. Mid-draw stroke throw inside drawEncounterFloorRing(..., true) unwinds saveDepth & resets lineDash
    const strokeThrowSpy = createCanvasSpy({ throwOnStrokeAtCall: 1 });
    expect(() => {
      scene.drawEncounterFloorRing(strokeThrowSpy.ctx, 240, 192, 48, 'common', false, true);
    }).toThrow('Synthetic stroke failure');
    expect(strokeThrowSpy.getSaveDepth()).toBe(0);
    expect(strokeThrowSpy.getLineDash()).toEqual([]);

    // 3. Zero runtime withAlpha() allocations in disengaged floor ring and status pill + cached measureText
    const perfSpy = createCanvasSpy();
    const withAlphaSpy = vi.spyOn(paletteModule, 'withAlpha');
    scene.drawEncounterFloorRing(perfSpy.ctx, 240, 192, 48, 'common', false, true);
    scene.drawEncounterStatusPill(
      perfSpy.ctx,
      240,
      140,
      '脱战 · 3步',
      false,
      VIEWPORT.width,
      VIEWPORT.height,
      true,
    );
    expect(withAlphaSpy).not.toHaveBeenCalled();

    perfSpy.resetMeasureCount();
    for (let i = 0; i < 6; i += 1) {
      scene.drawEncounterStatusPill(
        perfSpy.ctx,
        240,
        140,
        '脱战 · 3步',
        false,
        VIEWPORT.width,
        VIEWPORT.height,
        true,
      );
    }
    expect(perfSpy.getMeasureCount()).toBe(0);

    // 4. Static guard: drawEncounterFloorRing stays rgba()-free (preserving R51-Fix-C invariant)
    const sceneSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    const ringStart = sceneSrc.indexOf('private drawEncounterFloorRing(');
    const ringEnd = sceneSrc.indexOf('private drawEncounterStatusPill(', ringStart);
    expect(sceneSrc.slice(ringStart, ringEnd)).not.toContain('rgba(');
  });

  it('lifts the adjacent roamer scout pill clear of 脱战 · 3步 when the player stands directly south of a disengaged encounter', () => {
    const state = buildAlcoveRunState({
      playerPos: { x: 2, y: 2 },
      encounters: [
        {
          id: 'enc-north-disengaged',
          speciesId: 'seal_inscribe',
          pos: { x: 2, y: 1 },
          tier: 'elite',
          aiState: 'idle',
          aggroRadius: 5,
          resolved: false,
          disengageGraceSteps: 3,
        },
      ],
    });
    const scene = createScene();
    const vm = syncSceneWithRunState(scene, state);
    const spy = createCanvasSpy();

    let scoutPillY = Number.NaN;
    const origFillText = spy.ctx.fillText.bind(spy.ctx);
    spy.ctx.fillText = ((text: string, x: number, y: number, maxWidth?: number) => {
      if (text.includes('·') && !text.startsWith('脱战') && !text.startsWith('追击') && !text.startsWith('镇守')) {
        scoutPillY = Math.round(y - 0.5 - 12);
      }
      return origFillText(text, x, y, maxWidth);
    }) as CanvasRenderingContext2D['fillText'];

    scene.renderExploreStage(spy.ctx, vm, VIEWPORT.width, VIEWPORT.height);

    const statusPill = spy.pills.find((p) => p.label === '脱战 · 3步');
    expect(statusPill).toBeDefined();
    expect(Number.isFinite(scoutPillY)).toBe(true);
    // Scout pill (height 24) stays strictly above the disengaged status pill (zero vertical collision)
    expect(scoutPillY + 24).toBeLessThanOrEqual(statusPill!.y);
  });
});
